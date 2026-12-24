"""Owner-triggered identity advice is exact, bounded and never dispatches motion."""
import copy
import io
import unittest
from contextlib import nullcontext
from unittest.mock import patch

from PIL import Image

from agentforge.features.film_studio import character_references as refs, draft_pipeline as draft
from agentforge.features.film_studio import draft_still_quality as still, draft_timeline, studio_vision
from tests import owner_http_fixture


def image(color):
    data = io.BytesIO()
    Image.new("RGB", (128, 192), color).save(data, "PNG")
    return data.getvalue()


class StillIdentityTests(unittest.TestCase):
    def setUp(self):
        owner = self.owner = owner_http_fixture.OwnerHttpFixture()
        owner.setUp()
        self.addCleanup(owner.doCleanups)
        owner.login()
        owner.server.allow_external_actions = True
        self.enterContext(patch.object(draft, "DB", owner.root / "draft.db"))
        self.enterContext(patch.object(draft, "WORKSPACE_DIR", owner.root))
        self.enterContext(patch.object(draft, "_studio_bindings", return_value=(1, {
            "image.generate": {"provider": "agnes", "model": "fixture"}}, 1)))
        self.enterContext(patch.object(draft.ops_control, "require_active"))
        self.enterContext(patch.object(still.model_hub, "local_inference_slot", return_value=nullcontext()))
        self.guard = self.enterContext(patch.object(still.model_hub, "media_probe_dispatch",
                                                    side_effect=lambda *_: nullcontext()))
        self.profile = {"id": "vision", "model": "fixture", "provider": "ollama"}
        self.vision = self.enterContext(patch.object(still.model_hub, "vision_binding",
                                                     return_value=(1, self.profile, 1)))
        self.infer = self.enterContext(patch.object(studio_vision, "compare_source_identity",
            return_value={"verdict": "FAIL", "summary": "Wrong species", "issues": ["Dog"], "repair_hint": "Use cat"}))
        self.dispatch = self.enterContext(patch.object(draft, "_dispatch"))
        self.ident, char = "a"*32, "b"*32
        self.ref, self.source = image("blue"), image("red")
        self.read_ref = self.enterContext(patch.object(refs, "image_bytes", return_value=(self.ref, "image/png")))
        primary = {"role": "primary", "sha256": draft._sha(self.ref)}
        pin = {"character_id": char, "mode": "angle", "revision": 2, "images": [
            primary, {"role": "left", "sha256": "f"*64}]}
        scenes = [{"shot_id": "c"*32, "description": "Bắp", "character_ids": [char],
                   "reference_image": primary, "asset": draft._sha(self.source), "image_key": "e"*32},
                  {"shot_id": "d"*32, "description": "Continue", "character_ids": [char],
                   "reference_image": primary, "asset": None, "continuity_plan": {"transition": "CONTINUE"}}]
        job = {"id": self.ident, "status": "IMAGE_REVIEW", "storyboard_version": 1,
               "brief": {"mode": "motion", "ratio": "16:9", "seconds": 4, "review_images": True},
               "board": {"title": "Bắp", "continuity": "Room", "scenes": scenes},
               "cast": {char: {"name": "Bắp"}}, "character_reference": pin}
        job["storyboard_sha"] = job["approved_storyboard_sha"] = draft_timeline.digest(job)
        job["image_review_sha"], job["image_review_shots"] = draft._image_review_receipt(job)
        draft._save(job)
        self.job = job
        self.path = draft._scene_path(job, 0)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_bytes(self.source)
        self.data = {"sha256": job["image_review_sha"], "index": 0, "allow_cloud": False}

    def post(self, **changes):
        return self.owner.req("POST", f"/api/film/drafts/{self.ident}/still-identity-review",
                              {**self.data, **changes})[:2]

    def test_exact_still_and_selected_reference_not_other_roles(self):
        status, out = self.post()
        self.assertEqual(status, 200, out)
        self.assertEqual(out["status"], "IMAGE_REVIEW")
        self.assertEqual(out["board"], self.job["board"])
        self.assertNotIn("cloud_calls", out)
        report = out["still_identity_reviews"]["c"*32]
        self.assertEqual(report["verdict"], "FAIL")
        self.assertEqual(report["reference"]["images"], [self.job["character_reference"]["images"][0]])
        self.read_ref.assert_called_once_with("b"*32, 2, "primary")
        _, context, sheet = self.infer.call_args.args
        self.assertEqual(context["subject"], "Bắp")
        self.assertLessEqual(len(sheet), studio_vision.MAX_SHEET_BYTES)
        with Image.open(io.BytesIO(sheet)) as jpeg:
            r, g, b = jpeg.getpixel((160, 180))
            self.assertGreater(r, b+100)
            r, g, b = jpeg.getpixel((480, 180))
            self.assertGreater(b, r+100)
        self.assertEqual(draft._sha(sheet), report["contact_sheet_sha"])
        self.assertEqual(draft._read(self.ident)["still_identity_reviews"], out["still_identity_reviews"])
        self.assertEqual(self.path.read_bytes(), self.source)
        self.dispatch.assert_not_called()
        changed = copy.deepcopy(out)
        changed["image_review_sha"] = "f"*64
        self.assertEqual(still.current_reviews(changed), {})
        changed = copy.deepcopy(out)
        changed["board"]["scenes"][0]["asset"] = "f"*64
        self.assertEqual(still.current_reviews(changed), {})

    def test_permission_stale_tampered_and_continuation_never_infer(self):
        self.assertEqual(self.owner.req("POST", f"/api/film/drafts/{self.ident}/still-identity-review",
                                        self.data, csrf=False)[0], 403)
        self.assertEqual(self.post(sha256="f"*64)[0], 409)
        self.assertEqual(self.post(index=1)[0], 400)
        self.path.write_bytes(b"damaged")
        self.assertEqual(self.post()[0], 400)
        self.path.write_bytes(self.source)
        self.read_ref.return_value = (b"damaged reference", "image/png")
        self.assertEqual(self.post()[0], 400)
        self.infer.assert_not_called()
        self.dispatch.assert_not_called()

    def test_cloud_consent_and_budget_before_dispatch(self):
        self.profile["provider"] = "openai"
        status, refused = self.post()
        self.assertEqual(status, 400, refused)
        self.assertEqual(refused["error"], "PermissionError")
        self.infer.assert_not_called()
        status, out = self.post(allow_cloud=True)
        self.assertEqual(status, 200, out)
        self.assertEqual(out["cloud_calls"], 1)
        self.assertEqual(self.post(allow_cloud=True)[0], 400)
        self.infer.assert_called_once()
        self.dispatch.assert_not_called()

    def test_cancel_during_inference_does_not_resurrect_draft(self):
        result = self.infer.return_value
        def cancel(*_):
            current = draft._read(self.ident)
            current["status"] = "CANCELLED"
            draft._cancellation(self.ident, mark=True)
            draft._save(current)
            return result
        self.infer.side_effect = cancel
        self.assertEqual(self.post()[0], 409)
        self.assertEqual(draft._read(self.ident)["status"], "CANCELLED")
        self.assertNotIn("still_identity_reviews", draft._read(self.ident))
