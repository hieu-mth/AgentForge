"""Verify deferred timing fit through authenticated Studio routes with synthetic text."""
import re
import unittest
from contextlib import ExitStack, nullcontext
from pathlib import Path
from unittest.mock import patch

from agentforge.features.film_studio import draft_motion, draft_motion_fit, draft_pipeline as draft, studio_runtime


class DeferredMotionFitTests(unittest.TestCase):
    def setUp(self):
        from tests.test_draft_pipeline import DraftTests, flux_profile
        from tests.owner_http_fixture import OwnerHttpFixture

        self.fixture = DraftTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.owner = OwnerHttpFixture()
        self.owner.setUp()
        self.addCleanup(self.owner.doCleanups)
        text = {"id": "owner_writer", "provider": "ollama", "enabled": True,
                "model": "writer:8b", "base_url": "http://127.0.0.1:11434"}
        self.fixture.registry_change("SAVE_MODEL_PROFILE", profile=text)
        for task in ("general.text", "film.storyboard"):
            self.fixture.registry_change("SET_MODEL_ROUTE", task_id=task, model_ref=text["id"])
        policy = draft.model_hub.orchestrator_policy.defaults()
        policy.update(permissions=dict.fromkeys(policy["permissions"], True), tools=["ffmpeg"])
        self.fixture.registry_change("SAVE_ORCHESTRATOR", policy=policy)
        self.motion = {**self.fixture.motion_profile(), "enabled": True}
        self.image = flux_profile()
        templates = (Path(__file__).resolve().parents[1] / "dashboard/src/features/studioBriefPresets.js").read_text(
            encoding="utf-8").split("`")
        self.source, self.reaction_source = templates[1], templates[3]
        self.dispatch = self.enterContext(patch.object(draft, "_dispatch"))
        self.bind = self.enterContext(patch.object(draft_motion, "bind", return_value=self.motion))
        self.enterContext(patch.object(draft, "_image", side_effect=AssertionError("Image generation ran")))
        self.enterContext(patch.object(draft_motion, "run_shot", side_effect=AssertionError("Motion generation ran")))

    def create(self, ident, length, *, use_assigned_strategy=True, reaction=False):
        src = self.reaction_source if reaction else self.source
        if length != 5 and not reaction:
            src = re.sub(r"Cảnh ([1-6]) \(\d+–\d+ giây\)",
                         lambda m: f"Cảnh {m[1]} ({(int(m[1])-1)*length}–{int(m[1])*length} giây)", src)
        brief = {**self.fixture.submission, "id": ident, "idea": src, "seconds": 4 if reaction else length*6,
                 "mode": "motion", "review_images": True}
        if use_assigned_strategy:
            brief["route_strategy"] = "assigned"
        job = draft.submit(brief)
        def creative_reply(_profile, instructions, context, *_args, **_kwargs):
            self.assertTrue(instructions.startswith("Direct this scene"), instructions)
            return {"shots": [{"actions": list(context["scene"]["actions"]), "seconds": context["seconds"],
                               "camera": "Góc cố định", "intent": "Giữ hành động gốc"}]}
        with ExitStack() as stack:
            stack.enter_context(patch.object(draft, "_ask", side_effect=creative_reply))
            stack.enter_context(patch.object(draft, "_select_cast", return_value={}))
            stack.enter_context(patch.object(draft, "_measured", return_value=nullcontext()))
            stack.enter_context(patch.object(draft, "_script_scene", side_effect=lambda *a, **kw: {
                "title": "Bắp", "continuity": "Cùng ghế", "audio": "Yên lặng",
                "description": f"Hành động {a[5]}", "motion_prompt": f"Chuyển động {a[5]}", "image_prompt": "Cat",
            }))
            draft._work(job, nullcontext())
        return draft._read(ident)

    def assign(self, profile, task):
        self.fixture.registry_change("SAVE_MODEL_PROFILE", profile=profile)
        self.fixture.registry_change("SET_MODEL_ROUTE", task_id=task, model_ref=profile["id"])

    def endpoint(self, job, action=""):
        return "/api/film/drafts/" + job["id"] + action

    def check(self, job):
        status, result, _ = self.owner.req("GET", self.endpoint(job, "/motion-fit"))
        self.assertEqual(status, 200, result)
        return result

    def approve(self, job, fit_sha=None):
        data = {"sha256": job["storyboard_sha"]}
        if fit_sha is not None:
            data["fit_sha"] = fit_sha
        return self.owner.req("POST", self.endpoint(job, "/storyboard-approve"), data)[:2]

    def test_exact_30_seconds_and_current_12_seconds_through_owner_routes(self):
        long = self.create("a"*32, 5)
        short = self.create("b"*32, 2)
        self.dispatch.reset_mock()
        for job, frames in ((long, [120]*6), (short, [48]*6)):
            self.assertEqual(job["planning_output"], studio_runtime.planning_output())
            self.assertEqual(job["status"], "STORYBOARD_REVIEW")
            self.assertEqual([s["frames"] for s in job["board"]["scenes"]], frames)
        self.assertEqual(self.owner.req("GET", self.endpoint(long, "/motion-fit"), cookie=False)[0], 401)
        self.owner.login()
        self.assertFalse(self.owner.server.allow_external_actions)
        self.assertEqual(self.check(long)["status"], "NO_MODEL")
        self.assign(self.image, "image.generate")
        self.assign(self.motion, "film.motion")
        with patch.object(draft.model_hub, "assigned_motion_profile",
                          wraps=draft.model_hub.assigned_motion_profile) as lookup:
            listed = self.owner.req("GET", "/api/film/drafts")
            self.assertEqual(listed[0], 200)
            lookup.assert_not_called()  # No per-row Model Hub reads.
            fit = self.check(long)
            lookup.assert_called_once()
        self.assertEqual((fit["status"], fit["min_segments"], fit["max_segments"], fit["fps"], fit["max_frames"]),
                         ("OVER_BUDGET", 18, 16, 24, 49))
        self.assertFalse(self.owner.server.allow_external_actions)
        self.owner.server.allow_external_actions = True
        status, refusal = self.approve(long)
        self.assertEqual(status, 400)
        self.assertEqual(refusal["message"], fit["message"])
        self.assertEqual(draft._read(long["id"]), long)
        self.bind.assert_not_called()
        self.dispatch.assert_not_called()
        original = self.check(short)
        self.assertEqual(original["status"], "MATCH")
        self.assertEqual(self.approve(short)[0], 409)  # No fit proof for this eligible review.
        self.assign({**self.motion, "id": "other_local_ltx"}, "film.motion")
        self.assertEqual(self.approve(short, original["fit_sha"])[0], 409)
        self.assertEqual(draft._read(short["id"]), short)
        self.bind.assert_not_called()
        self.dispatch.assert_not_called()
        current = self.check(short)
        self.assertEqual(current["status"], "MATCH")
        self.assertNotEqual(current["fit_sha"], original["fit_sha"])
        status, queued = self.approve(short, current["fit_sha"])
        self.assertEqual(status, 200, queued)
        self.assertEqual(queued["status"], "QUEUED")
        self.assertEqual(queued["board"], short["board"])
        self.assertEqual(queued["brief"]["idea"], short["brief"]["idea"])
        self.bind.assert_called_once()
        self.dispatch.assert_called_once()

    def test_count_honors_creative_boundaries_and_never_claims_runtime_readiness(self):
        job = {"board": {"scenes": [{"content_scene": 1, "creative_shot": 1},
                                    {"content_scene": 1, "creative_shot": 2},
                                    *[{"content_scene": i, "creative_shot": 1} for i in range(2, 7)]]},
               "duration_plan": {"content_scene_count": 6, "creative_plan": {"scenes": []}}}
        frames = [70, 50, 120, 120, 120, 120, 120]
        self.assertEqual(draft_motion_fit._minimum_segments(job, frames, 49), 19)
        job["duration_plan"].pop("creative_plan")
        self.assertEqual(draft_motion_fit._minimum_segments(job, frames, 49), 18)

    def test_reference_fit_blocks_missing_capability_and_binds_image_profile(self):
        job=self.create("c"*32, 2)
        self.dispatch.reset_mock()
        cat="d"*32
        job["cast"]={cat:{"name":"Bắp","appearance":"Mèo nhà"}}
        job["character_reference"]={"character_id":cat,"revision":1,"mode":"standard",
                                    "images":[{"role":"primary","sha256":"e"*64}]}
        job["board"]["scenes"][0]["character_ids"]=[cat]
        job["storyboard_sha"]=draft.draft_timeline.digest(job)
        draft._save(job)
        self.owner.login()
        self.assign(self.motion,"film.motion")
        missing=self.check(job)
        self.assertEqual(missing["status"],"MATCH")
        self.assertEqual(missing["reference_check"]["status"],"BLOCKED")
        self.assertNotIn("fit_sha",missing)
        self.assign(self.image,"image.generate")
        with patch.object(draft.studio_runtime,"image_adapter") as adapter,                 patch.object(draft.character_references,"production_images",return_value=[(b"fixture","image/png")]) as photos:
            adapter.return_value.output_limits.return_value={"reference_probe_max_images":0}
            wrong=self.check(job)
            self.assertEqual(wrong["reference_check"]["status"],"BLOCKED")
            self.assertIn("không hỗ trợ",wrong["reference_check"]["message"])
            photos.assert_not_called()
            adapter.return_value.output_limits.return_value={"reference_probe_max_images":1}
            match=self.check(job)
            self.assertEqual(match["reference_check"]["status"],"MATCH")
            photos.assert_called_once()
            # Same motion profile, different reference-compatible image assignment.
            self.assign({**self.image,"id":"second_image"},"image.generate")
            changed=self.check(job)
            self.assertEqual(changed["reference_check"]["status"],"MATCH")
            self.assertNotEqual(match["fit_sha"],changed["fit_sha"])
            self.owner.server.allow_external_actions=True
            self.assertEqual(self.approve(job,match["fit_sha"])[0],409)
            self.dispatch.assert_not_called()
            photos.side_effect=KeyError("missing pin")
            stale=self.check(job)
            self.assertEqual(stale["reference_check"]["status"],"BLOCKED")
            self.assertNotIn("fit_sha",stale)
        self.assertEqual(draft._read(job["id"]),job)

    def test_short_local_reaction_probe_retains_two_native_slots(self):
        probe=self.create("f"*32,2,reaction=True)
        self.assertEqual(probe["status"],"STORYBOARD_REVIEW")
        self.assertEqual(probe["brief"]["seconds"],4)
        self.assertEqual([shot["frames"] for shot in probe["board"]["scenes"]],[48,48])
        self.assign(self.motion,"film.motion")
        self.owner.login()
        fit=self.check(probe)
        self.assertEqual((fit["status"],fit["min_segments"],fit["max_frames"]),("MATCH",2,49))
        self.assertFalse(self.owner.server.allow_external_actions)
