"""Retire the failed source editor without rewriting historical receipts."""
import copy
import unittest
from unittest.mock import patch

from agentforge.features.film_studio import draft_pipeline as draft, draft_timeline


def edited_job():
    scenes = [
        {"shot_id": "a"*32, "frames": 48, "seconds": 2, "description": "Cat approaches",
         "motion_prompt": "Cat walks", "motion_job": "b"*32, "motion_sha": "c"*64,
         "job_id": "d"*32, "asset": "e"*64, "suggested_seconds": 2,
         "edit_window": {"start_frame": 12, "end_frame": 96, "reason": "Trial"}},
        {"shot_id": "f"*32, "frames": 48, "seconds": 2, "description": "Cat sits",
         "motion_prompt": "Cat sits", "motion_job": "1"*32, "motion_sha": "2"*64,
         "job_id": "3"*32, "asset": "4"*64, "suggested_seconds": 2},
    ]
    job = {"id": "5"*32, "status": "REVIEW", "storyboard_version": 2,
           "brief": {"mode": "motion", "ratio": "16:9", "seconds": 4, "scene_count": 2,
                     "duration_mode": "auto"},
           "board": {"title": "Cat", "continuity": "Room", "scenes": scenes},
           "motion_plan": {"adapter": "cloud-motion-720p", "model": "cogvideox-flash",
                           "encoder_path_sha": None,
                           "output": {"fps": 24, "max_frames": 120, "resolution": [1280, 720]}},
           "production_plan": {"method": "hybrid", "native_audio": False, "max_cloud_seconds": 10},
           "cloud_calls": 6, "cloud_motion_seconds": 10,
           "video_sha": "6"*64, "receipt_sha": "7"*64}
    job["storyboard_sha"] = job["approved_storyboard_sha"] = draft_timeline.digest(job)
    return job


class RetiredEditorTests(unittest.TestCase):
    def test_restore_preserves_old_digest_assets_and_budget(self):
        job = edited_job()
        original = copy.deepcopy(job)
        with (patch.object(draft.studio_runtime, "motion_artifacts") as adapter,
              patch.object(draft, "_save") as save,
              patch.object(draft, "_ask") as ask):
            result = draft._storyboard_action(job, "storyboard-restore-edit",
                                              {"sha256": original["storyboard_sha"]})
        save.assert_called_once_with(result)
        ask.assert_not_called()
        adapter.return_value.require_resolved_ledger.assert_called_once()
        self.assertEqual(result["status"], "STORYBOARD_REVIEW")
        self.assertEqual(result["storyboard_version"], 3)
        self.assertEqual(result["cloud_calls"], original["cloud_calls"])
        self.assertEqual(result["cloud_motion_seconds"], original["cloud_motion_seconds"])
        self.assertEqual(result["production_plan"], original["production_plan"])
        self.assertIsNone(result["video_sha"])
        self.assertNotIn("approved_storyboard_sha", result)
        history = result["storyboard_history"][0]
        self.assertEqual(history["sha256"], original["storyboard_sha"])
        self.assertEqual(history["storyboard"], draft_timeline.snapshot(original))
        self.assertEqual(history["video_sha"], original["video_sha"])
        self.assertEqual(history["receipt_sha"], original["receipt_sha"])
        for scene, old in zip(result["board"]["scenes"], original["board"]["scenes"]):
            self.assertEqual(scene, {key: value for key, value in old.items() if key != "edit_window"})
        self.assertEqual(result["storyboard_sha"], draft_timeline.digest(result))

    def test_edited_version_cannot_silently_render_or_approve(self):
        job = edited_job()
        with self.assertRaisesRegex(ValueError, "Khôi phục"):
            draft._render(job)
        job["status"] = "STORYBOARD_REVIEW"
        with self.assertRaisesRegex(ValueError, "Khôi phục"):
            draft._approve_storyboard(job)

    def test_standard_job_cannot_use_restore_action(self):
        job = edited_job()
        job["board"]["scenes"][0].pop("edit_window")
        job["storyboard_sha"] = draft_timeline.digest(job)
        with self.assertRaisesRegex(ValueError, "Không có phương án"):
            draft._storyboard_action(job, "storyboard-restore-edit", {"sha256": job["storyboard_sha"]})


if __name__ == "__main__":
    unittest.main()
