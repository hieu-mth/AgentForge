"""Local fixture proofs that unreviewed images never reach the motion worker."""
from contextlib import nullcontext
from pathlib import Path
import tempfile
import unittest
from unittest.mock import MagicMock, patch

from agentforge.features.film_studio import draft_pipeline as draft
from agentforge.features.film_studio import draft_timeline

ID = "a" * 32
WORKFLOW = "fixture-workflow"
FIXTURE = b"fixture image bytes"


class ImageReviewTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(draft, "DB", self.root / "draft.sqlite3"))
        self.enterContext(patch.object(draft, "WORKSPACE_DIR", self.root))
        self.enterContext(patch.object(draft, "_dispatch"))
        self.enterContext(patch.object(draft.ops_control, "require_active"))
        self.enterContext(patch.object(draft, "_require_current_planner"))
        self.enterContext(patch.object(draft, "_validate_creative_frames"))
        self.enterContext(patch.object(draft, "_validate_character_reference"))
        self.enterContext(patch.object(draft, "_measured", side_effect=lambda *a, **k: nullcontext()))
        self.enterContext(patch.object(draft.draft_continuity, "validate"))
        self.motion = MagicMock()
        self.motion.bind.side_effect = lambda profile: profile
        self.motion.prepare.return_value = (None, None, None, WORKFLOW)
        self.enterContext(patch.object(draft, "_resolve_job_motion", return_value=(self.motion, {"workflow_sha": WORKFLOW, "encoder_path_sha": None, "output": {"fps": 24, "max_frames": 120, "resolution": [1280, 720]}})))
        self.studio_bindings = self.enterContext(patch.object(draft, "_studio_bindings", return_value=(1, {
            "image.generate": {"provider": "agnes", "model": "fixture-image"},
            "film.motion": {"provider": "bigmodel", "model": "fixture-motion"},
        }, 1)))
        self.render = self.enterContext(patch.object(draft, "_render", return_value="verified fixture"))
        self.gen = self.enterContext(patch.object(draft, "_image", side_effect=self.generate_fixture))

    def generate_fixture(self, job, index, scene, *_):
        if scene["asset"]:
            draft.image(job, index)
        else:
            path = draft._scene_path(job, index)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(FIXTURE + bytes([index]))
            scene["asset"] = draft._sha(path.read_bytes())

    def make_job(self, *, enabled=True):
        shots = [{"shot_id": str(i)*32, "description": "Bắp quay đầu", "image_prompt": "Bắp và túi xanh",
                  "motion_prompt": "Bắp quay nhanh", "asset": None, "job_id": None, "attempts": 0,
                  "frames": 48, "seconds": 2, "character_ids": [], "audio": ""}
                 for i in (1, 2)]
        job = {"id": ID, "storyboard_version": 1, "status": "RUNNING", "stage": "QUEUED", "video_sha": None,
               "brief": {"mode": "motion", "ratio": "16:9", "idea": "Bắp nghe túi snack", "seconds": 4,
                         **({"review_images": True} if enabled else {})},
               "board": {"title": "Bắp", "continuity": "Cùng phòng khách", "scenes": shots}}
        job["storyboard_sha"] = job["approved_storyboard_sha"] = draft_timeline.digest(job)
        draft._save(job)
        return job

    def test_motion_waits_for_exact_current_images_then_reuses_them(self):
        job = self.make_job()
        draft._work(job, nullcontext())
        waiting = draft._read(ID)
        self.assertEqual(waiting["status"], "IMAGE_REVIEW", waiting.get("error"))
        self.assertEqual(waiting["image_review_shots"], [0, 1])
        self.assertFalse(draft.jobs_pending())
        self.motion.prepare.assert_not_called()
        self.motion.run_shot.assert_not_called()
        with self.assertRaisesRegex(ValueError, "cannot be resumed"):
            draft.act(ID, "resume", {})
        with self.assertRaises(draft.StoryboardConflict):
            draft.act(ID, "images-approve", {"sha256": "b" * 64})
        path = draft._scene_path(waiting, 0)
        before = path.read_bytes()
        path.write_bytes(b"tampered")
        with self.assertRaisesRegex(ValueError, "hash mismatch"):
            draft.act(ID, "images-approve", {"sha256": waiting["image_review_sha"]})
        self.assertEqual(draft._read(ID)["status"], "IMAGE_REVIEW")
        path.write_bytes(before)
        queued = draft.act(ID, "images-approve", {"sha256": waiting["image_review_sha"]})
        self.assertEqual(queued["status"], "QUEUED")
        self.assertEqual(queued["approved_image_review_sha"], waiting["image_review_sha"])
        self.motion.prepare.assert_not_called()
        draft._work(queued, nullcontext())
        self.motion.prepare.assert_called_once()
        self.assertEqual(self.motion.run_shot.call_count, 2)
        self.assertEqual(draft._read(ID)["status"], "REVIEW")
        self.assertEqual(path.read_bytes(), before)

    def test_preflight_opt_out_and_text_to_video_keep_prior_behavior(self):
        draft._work(self.make_job(enabled=False), nullcontext())
        self.assertEqual(draft._read(ID)["status"], "REVIEW")
        self.motion.prepare.reset_mock()
        self.studio_bindings.return_value[1].pop("image.generate")
        draft._work(self.make_job(), nullcontext())
        self.assertEqual(draft._read(ID)["status"], "REVIEW")
        self.motion.prepare.assert_called_once()

    def test_continuation_does_not_pin_unused_still(self):
        job = self.make_job()
        scenes = job["board"]["scenes"]
        scenes[0]["asset"] = "a" * 64
        scenes[1]["continuity_plan"] = {"transition": "CONTINUE"}
        job["approved_storyboard_sha"] = draft_timeline.digest(job)
        digest, indexes = draft._image_review_receipt(job)
        self.assertEqual(indexes, [0])
        scenes[1]["asset"] = "b" * 64
        self.assertEqual(draft._image_review_receipt(job), (digest, [0]))

    def test_regenerate_one_bad_still_keeps_other_asset_but_invalidates_image_approval(self):
        job = self.make_job()
        draft._work(job, nullcontext())
        waiting = draft._read(ID)
        new = draft.act(ID, "storyboard-regenerate", {
            "sha256": waiting["storyboard_sha"], "index": 0, "scope": "image",
        })
        self.assertEqual(new["status"], "STORYBOARD_REVIEW")
        self.assertIsNone(new["board"]["scenes"][0]["asset"])
        self.assertEqual(new["board"]["scenes"][1]["asset"], waiting["board"]["scenes"][1]["asset"])
        self.assertNotIn("image_review_sha", new)
        with self.assertRaises(draft.StoryboardConflict):
            draft.act(ID, "images-approve", {"sha256": waiting["image_review_sha"]})
        self.motion.prepare.assert_not_called()
