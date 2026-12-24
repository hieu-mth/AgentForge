"""Owner corrections to AI-proposed per-shot cast and pinned image conditioning."""
import copy
import hashlib
import unittest
from contextlib import nullcontext
from unittest.mock import patch

from agentforge.features.film_studio import draft_motion, draft_pipeline as draft


class ShotCastTests(unittest.TestCase):
    BAP = "a"*32
    LAN = "b"*32
    PORTRAIT = b"fixture reference bytes"
    SCRIPT = ("Cảnh 1 (0–2 giây): Bắp nằm cạnh ghế.\n"
              "Cảnh 2 (2–4 giây): Bắp đứng dậy trước ống kính.\n"
              "Cảnh 3 (4–6 giây): Lan cầm túi và gọi Bắp khi Bắp ở ngoài khung hình.\n"
              "Cảnh 4 (6–8 giây): Chiếc túi nằm yên trên bàn.")

    def setUp(self):
        from tests.owner_http_fixture import OwnerHttpFixture
        from tests.test_draft_pipeline import DraftTests, flux_profile

        fixture = DraftTests()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        self.owner = OwnerHttpFixture()
        self.owner.setUp()
        self.addCleanup(self.owner.doCleanups)
        self.motion = {**fixture.motion_profile(), "enabled": True}
        self.image = flux_profile()
        fixture.seed_registry(self.image, self.motion)
        self.dispatch = self.enterContext(patch.object(draft, "_dispatch"))
        self.bind = self.enterContext(patch.object(draft_motion, "bind"))
        self.motion_request = self.enterContext(patch.object(draft_motion, "run_shot"))
        rows = [{"id": self.BAP, "name": "Bắp", "kind": "animal", "appearance": "Orange tabby with white paw"},
                {"id": self.LAN, "name": "Lan", "kind": "human", "appearance": "Woman in red"}]
        self.pin = dict(character_id=self.BAP, revision=1, mode="angle", images=[
            dict(role="primary", sha256=hashlib.sha256(self.PORTRAIT).hexdigest())])
        self.enterContext(patch.object(draft.characters, "list_characters", return_value={"characters": rows}))
        self.enterContext(patch.object(draft.character_references, "production_pin", return_value=self.pin))
        self.read_ref = self.enterContext(patch.object(
            draft.character_references, "image_bytes", return_value=(self.PORTRAIT, "image/png")))
        self.ident = "c"*32
        self.endpoint = "/api/film/drafts/" + self.ident
        job = draft.submit({**fixture.submission, "id": self.ident, "idea": self.SCRIPT, "seconds": 8,
                            "mode": "motion", "review_images": True, "character_ids": [self.BAP, self.LAN],
                            "character_reference_id": self.BAP, "character_reference_revision": 1,
                            "character_reference_mode": "angle"})
        with (patch.object(draft, "_ask", side_effect=self.fake_ai),
              patch.object(draft, "_measured", return_value=nullcontext())):
            draft._work(job, nullcontext())
        self.job = draft._read(self.ident)
        self.assertEqual(self.job["status"], "STORYBOARD_REVIEW", self.job.get("error"))
        self.dispatch.reset_mock()
        self.owner.login()

    def fake_ai(self, _profile, instructions, context, *_args, **_kwargs):
        if instructions.startswith("Direct this scene"):
            return {"shots": [{"actions": list(context["scene"]["actions"]), "seconds": context["seconds"],
                               "camera": "Fixed", "intent": "Keep authored action"}]}
        self.assertTrue(instructions.startswith("Adapt only"), instructions)
        i = context["content_scene"] - 1
        return {"title": "Bắp", "continuity": "Same room", "audio": "Quiet",
                "description": ["Bắp nằm cạnh ghế", "Bắp đứng dậy", "Lan gọi Bắp ngoài khung hình", "Túi nằm"][i],
                "image_prompt": ["Cat beside a seat", "House cat faces camera", "Woman calls outside frame",
                                 "Pouch on table"][i],
                "motion_prompt": ["Cat rests", "Cat rises", "Woman calls", "Pouch stays still"][i],
                "character_ids": [[self.BAP], [], [self.LAN], []][i]}

    def edit(self, job, ids, *, index=1, **extra):
        scene = job["board"]["scenes"][index]
        return {"sha256": job["storyboard_sha"], "index": index, "description": scene["description"],
                "image_prompt": scene["image_prompt"], "motion_prompt": scene["motion_prompt"],
                "character_ids": ids, **extra}

    def post(self, action, fields, **kw):
        return self.owner.req("POST", self.endpoint + "/" + action, fields, **kw)[:2]

    def test_fault_correction_noop_stale_and_explicit_reapproval(self):
        self.assertEqual([s["character_ids"] for s in self.job["board"]["scenes"]],
                         [[self.BAP], [], [self.LAN], []])
        self.assertIsNone(draft._reference_for_shot(self.job, self.job["board"]["scenes"][1]))
        self.assertEqual(self.post("storyboard-edit", self.edit(self.job, [self.BAP]), cookie=False)[0], 401)
        for invalid in ([self.BAP, self.BAP], [self.BAP, "missing"], [None], [self.BAP]*3, "not a list"):
            self.assertEqual(self.post("storyboard-edit", self.edit(self.job, invalid))[0], 400)
        self.assertEqual(self.post("storyboard-edit", self.edit(self.job, []))[0], 200)
        self.assertEqual(draft._read(self.ident), self.job)
        status, corrected = self.post("storyboard-edit", self.edit(self.job, [self.BAP]))
        self.assertEqual(status, 200, corrected)
        self.assertNotEqual(corrected["storyboard_sha"], self.job["storyboard_sha"])
        self.assertEqual(corrected["status"], "STORYBOARD_REVIEW")
        self.assertEqual(corrected["board"]["scenes"][1]["reference_image"], self.pin["images"][0])
        self.assertEqual(corrected["board"]["scenes"][2], self.job["board"]["scenes"][2])
        self.assertEqual(self.post("storyboard-edit", self.edit(self.job, []))[0], 409)
        self.assertEqual(draft._read(self.ident)["storyboard_sha"], corrected["storyboard_sha"])
        self.dispatch.assert_not_called()
        self.bind.assert_not_called()
        self.read_ref.assert_not_called()
        self.owner.server.allow_external_actions = True
        fit_status, fit, _ = self.owner.req("GET", self.endpoint + "/motion-fit")
        self.assertEqual(fit_status, 200, fit)
        self.assertEqual(fit["reference_check"]["status"], "BLOCKED")
        self.assertNotIn("fit_sha", fit)
        self.read_ref.assert_not_called()
        with patch.object(draft.studio_runtime, "image_adapter") as adapter:
            adapter.return_value.output_limits.return_value = {"reference_probe_max_images": 1}
            fit_status, fit, _ = self.owner.req("GET", self.endpoint + "/motion-fit")
            self.assertEqual(fit_status, 200, fit)
            self.assertEqual(fit["reference_check"]["status"], "MATCH")
            approve = {"sha256": corrected["storyboard_sha"], "fit_sha": fit["fit_sha"]}
            self.assertEqual(self.post("storyboard-approve", {**approve, "sha256": self.job["storyboard_sha"]})[0], 409)
            status, queued = self.post("storyboard-approve", approve)
            self.assertEqual(status, 200, queued)
            self.assertEqual(queued["status"], "QUEUED")
            adapter.return_value.generate.assert_not_called()
            adapter.return_value.generate.side_effect = draft.DraftCancelled
            for i, scene in enumerate(queued["board"]["scenes"]):
                with self.assertRaises(draft.DraftCancelled):
                    draft._image(queued, i, scene, queued["motion_revision"], self.image)
            requests = [call.args[1] for call in adapter.return_value.generate.call_args_list]
        self.assertEqual([r.reference_images for r in requests],
                         [((self.PORTRAIT, "image/png"),)]*2 + [(), ()])
        self.assertIn("Orange tabby with white paw", requests[1].prompt)
        self.assertNotIn("Orange tabby", requests[2].prompt)
        self.dispatch.assert_called_once()
        self.bind.assert_called_once()
        self.motion_request.assert_not_called()

    def test_clear_last_pin_refuses_production_without_discarding_policy(self):
        status, cleared = self.post("storyboard-edit", self.edit(self.job, [], index=0))
        self.assertEqual(status, 200, cleared)
        self.assertEqual(cleared["character_reference"], self.pin)
        self.assertTrue(all(s.get("reference_image") is None for s in cleared["board"]["scenes"]))
        self.owner.server.allow_external_actions = True
        with patch.object(draft.studio_runtime, "image_adapter") as adapter:
            adapter.return_value.output_limits.return_value = {"reference_probe_max_images": 1}
            status, rejected = self.post("storyboard-approve", {"sha256": cleared["storyboard_sha"]})
        self.assertEqual(status, 400)
        self.assertIn("Storyboard chưa có shot chứa nhân vật tham chiếu", rejected["message"])
        self.assertEqual(draft._read(self.ident)["character_reference"], self.pin)
        self.assertEqual(draft._read(self.ident)["status"], "STORYBOARD_REVIEW")
        self.dispatch.assert_not_called()
        self.bind.assert_not_called()
        self.read_ref.assert_not_called()

    def test_clear_restore_and_invalidate_only_dependent_checkpoints(self):
        job = copy.deepcopy(self.job)
        scenes = job["board"]["scenes"]
        for i, scene in enumerate(scenes):
            scene.update(asset=f"still-{i}", job_id=f"image-{i}", motion_job=f"motion-{i}", motion_sha=f"clip-{i}",
                         continuity_plan={"transition": "CONTINUE" if i == 2 else "CUT", "start_state": "Ready",
                                          "end_state": "Done", "previous_shot_id": scenes[i-1]["shot_id"] if i else None})
        draft._stamp_storyboard(job)
        draft._save(job)
        status, edited = self.post("storyboard-edit", self.edit(job, [self.BAP, self.LAN]))
        self.assertEqual(status, 200, edited)
        result = edited["board"]["scenes"]
        self.assertIsNone(result[1]["asset"])
        self.assertNotIn("motion_sha", result[1])
        self.assertNotIn("motion_sha", result[2])
        self.assertEqual(result[2]["asset"], "still-2")
        self.assertEqual(result[0], scenes[0])
        self.assertEqual(result[3], scenes[3])
        self.assertEqual(edited["storyboard_history"][-1]["checkpoints"][1]["asset"], "still-1")
        status, cleared = self.post("storyboard-edit", self.edit(edited, []))
        self.assertEqual(status, 200, cleared)
        self.assertEqual(cleared["board"]["scenes"][1]["character_ids"], [])
        self.assertNotIn("reference_image", cleared["board"]["scenes"][1])
        status, restored = self.post("storyboard-edit", self.edit(cleared, [self.BAP]))
        self.assertEqual(status, 200, restored)
        self.assertEqual(restored["board"]["scenes"][1]["reference_image"], self.pin["images"][0])
        self.dispatch.assert_not_called()
        self.bind.assert_not_called()
        self.motion_request.assert_not_called()
