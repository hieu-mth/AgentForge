"""A proposed motion repair cannot silently unselect an Owner keyframe."""
import copy
import unittest
from contextlib import nullcontext
from unittest.mock import MagicMock, patch

from agentforge.features.film_studio import draft_pipeline as draft


class QualityOwnerStillTests(unittest.TestCase):
    def setUp(self):
        from tests.owner_http_fixture import OwnerHttpFixture
        from tests.test_draft_pipeline import DraftTests

        fixture = DraftTests()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        self.owner = OwnerHttpFixture()
        self.owner.setUp()
        self.addCleanup(self.owner.doCleanups)
        self.owner.login()
        self.owner.server.allow_external_actions = True
        writer = {"id": "writer", "provider": "ollama", "model": "fixture"}
        self.enterContext(patch.object(draft.studio_runtime, "motion_artifacts", return_value=MagicMock()))
        self.enterContext(patch.object(draft, "_studio_bindings", return_value=(1, {"film.storyboard": writer}, 1)))
        self.enterContext(patch.object(draft, "_measured", side_effect=lambda *_args: nullcontext()))
        self.enterContext(patch.object(draft.ops_control, "require_active"))
        self.dispatch = self.enterContext(patch.object(draft, "_dispatch"))
        self.image = self.enterContext(patch.object(draft, "_image"))
        self.render = self.enterContext(patch.object(draft, "_render"))
        self.ident = "a"*32
        self.payload = b"immutable owner image fixture"

    def draft(self, *, moving=True):
        scenes = []
        for i in range(4):
            scene = {"shot_id": str(i+1)*32, "description": "Cảnh "+str(i+1), "image_prompt": "Image "+str(i+1),
                     "motion_prompt": "Original motion "+str(i+1), "character_ids": [], "job_id": None,
                     "image_key": str(i+5)*32, "attempts": 0, "asset": str(i+1)*64,
                     "motion_job": str(i+1)*32, "motion_sha": str(i+1)*64}
            if i in (0, 3):
                scene["asset"] = scene["owner_image_sha"] = draft._sha(self.payload + bytes([i]))
            if i == 2:
                scene["owner_image_sha"] = "b"*64  # Historical owner marker differs from current asset.
            if moving and i == 1:
                scene["continuity_plan"] = {"transition": "CONTINUE", "start_state": "Ready", "end_state": "Done",
                                            "previous_shot_id": scenes[0]["shot_id"]}
            scenes.append(scene)
        job = {"id": self.ident, "video_sha": "d"*64, "storyboard_version": 1,
               "brief": {"mode": "motion" if moving else "still", "seconds": 8, "ratio": "16:9", "scene_count": 4},
               "board": {"title": "Fixture", "continuity": "Room", "scenes": scenes}}
        if moving:
            job["brief"]["duration_mode"] = "manual"
            job["motion_plan"] = {"encoder_path_sha": "fixture", "output": {
                "fps": 24, "max_frames": 49, "resolution": [512, 288]}}
        draft._stamp_storyboard(job)
        job.update(status="REVIEW", approved_storyboard_sha=job["storyboard_sha"])
        job["visual_reviews"] = {scene["shot_id"]: {
            "shot_id": scene["shot_id"], "storyboard_sha": job["storyboard_sha"], "video_sha": job["video_sha"],
            "asset_sha": scene["asset"], "motion_sha": scene["motion_sha"], "verdict": "FAIL",
            "issues": ["A sampled defect"], "repair_hint": "Changing the source must be explicit"}
            for scene in (scenes[0], scenes[2])}
        draft._save(job)
        path = draft._scene_path(job, 0)
        path.parent.mkdir(parents=True)
        path.write_bytes(self.payload + b"\x00")
        return job, path

    def post(self, action, data):
        return self.owner.req("POST", f"/api/film/drafts/{self.ident}/storyboard-{action}", data)[:2]

    def assert_no_media(self):
        self.dispatch.assert_not_called()
        self.image.assert_not_called()
        self.render.assert_not_called()

    def test_motion_repair_keeps_owner_source_but_generated_repair_unchanged(self):
        job, path = self.draft()
        before = copy.deepcopy(job["board"]["scenes"])
        proposed = {"image_prompt": "Attempt to replace source", "motion_prompt": "Improved motion"}
        with patch.object(draft, "_ask", return_value=proposed) as writer:
            status, out = self.post("quality-repair", {"sha256": job["storyboard_sha"],
                "video_sha": job["video_sha"], "max_repairs": 2, "allow_cloud": False})
        self.assertEqual(status, 200, out)
        self.assertEqual(out["status"], "STORYBOARD_REVIEW")
        self.assertNotIn("approved_storyboard_sha", out)
        self.assertNotEqual(out["storyboard_sha"], job["storyboard_sha"])
        self.assertEqual(out["qa_repairs"], 2)
        self.assertIn("owner chose this still", writer.call_args_list[0].args[1])
        self.assertNotIn("owner chose this still", writer.call_args_list[1].args[1])
        kept, child, generated, unrelated = out["board"]["scenes"]
        for field in ("asset", "owner_image_sha", "image_prompt", "image_key", "job_id"):
            self.assertEqual(kept[field], before[0][field])
        self.assertEqual(draft._scene_path(out, 0), path)
        self.assertEqual(draft.image(out, 0), self.payload + b"\x00")
        self.assertEqual(kept["motion_prompt"], proposed["motion_prompt"])
        self.assertNotIn("motion_sha", kept)
        self.assertNotIn("motion_sha", child)
        self.assertEqual(child["asset"], before[1]["asset"])
        self.assertIsNone(generated["asset"])
        self.assertEqual(generated["image_prompt"], proposed["image_prompt"])
        self.assertEqual(unrelated, before[3])
        self.assertEqual(out["storyboard_history"][-1]["checkpoints"][0]["asset"], before[0]["asset"])
        self.assertEqual(self.post("quality-repair", {"sha256": job["storyboard_sha"],
            "video_sha": job["video_sha"], "max_repairs": 2, "allow_cloud": False})[0], 409)
        self.assert_no_media()

    def test_unchanged_motion_proposal_changes_seed_but_does_not_queue(self):
        job, _ = self.draft()
        source = job["board"]["scenes"][0]
        proposed = {"image_prompt": source["image_prompt"], "motion_prompt": source["motion_prompt"]}
        with patch.object(draft, "_ask", return_value=proposed):
            status, out = self.post("quality-repair", {"sha256": job["storyboard_sha"],
                "video_sha": job["video_sha"], "max_repairs": 1, "allow_cloud": False})
        self.assertEqual(status, 200, out)
        repaired = out["board"]["scenes"][0]
        self.assertEqual(out["status"], "STORYBOARD_REVIEW")
        self.assertNotEqual(out["storyboard_sha"], job["storyboard_sha"])
        self.assertEqual(repaired["motion_seed"], 1042)
        self.assertEqual(repaired["motion_prompt"], source["motion_prompt"])
        self.assertEqual(repaired["asset"], source["owner_image_sha"])
        self.assertNotIn("motion_sha", repaired)
        self.assertEqual(out["qa_repairs"], 1)
        self.assert_no_media()

    def test_manual_regenerate_still_allows_explicit_owner_replacement(self):
        job, path = self.draft()
        status, out = self.post("regenerate", {"sha256": job["storyboard_sha"], "index": 0, "scope": "image"})
        self.assertEqual(status, 200, out)
        self.assertEqual(out["status"], "STORYBOARD_REVIEW")
        self.assertIsNone(out["board"]["scenes"][0]["asset"])
        self.assertEqual(path.read_bytes(), self.payload + b"\x00")
        self.assert_no_media()

    def test_legacy_still_only_repair_retains_existing_semantics(self):
        job, path = self.draft(moving=False)
        proposed = {"image_prompt": "New still prompt", "motion_prompt": "Unused"}
        with patch.object(draft, "_ask", return_value=proposed):
            status, out = self.post("quality-repair", {"sha256": job["storyboard_sha"],
                "video_sha": job["video_sha"], "max_repairs": 1, "allow_cloud": False})
        self.assertEqual(status, 200, out)
        self.assertIsNone(out["board"]["scenes"][0]["asset"])
        self.assertEqual(out["board"]["scenes"][0]["image_prompt"], "New still prompt")
        self.assertEqual(path.read_bytes(), self.payload + b"\x00")
        self.assert_no_media()
