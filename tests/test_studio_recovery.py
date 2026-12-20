"""Recovery boundaries with no network or GPU."""
import unittest
from unittest.mock import patch

from agentforge.features.film_studio import draft_motion_cloud as cloud, draft_pipeline as draft, script_analysis


class RecoveryTests(unittest.TestCase):
    def test_retry_preserves_the_last_shot_budget(self):
        scenes = [{"frames": 48} for _ in range(6)]
        scenes[0]["motion_job"] = "failed"
        plan = dict(max_cloud_seconds=30, cloud_budget_mode="timeline", billable_durations_seconds=[5])
        job = dict(id="draft", board={"scenes": scenes}, production_plan=plan, cloud_motion_seconds=5)
        row = dict(production="draft", seconds=5, state="FAILED")
        with patch.object(cloud, "_row", return_value=row):
            for amount in (None, True, 4, 6):
                with self.assertRaises(ValueError):
                    cloud.approve_retry(job, "failed", amount)
            self.assertEqual(scenes[0]["motion_job"], "failed")
            self.assertEqual(cloud.seconds_limit(job), 30)
            job["cloud_call_limit"] = 5
            with self.assertRaises(ValueError):
                cloud.approve_retry(job, "failed", 5)
            job["cloud_call_limit"] = 6
            cloud.approve_retry(job, "failed", 5)
            self.assertEqual(cloud.seconds_limit(job), 35)
            self.assertEqual(plan["max_cloud_seconds"], 30)
            self.assertEqual(cloud.retry_budget(job, "failed"), 0)
            row["state"] = "SUBMITTING"
            with self.assertRaises(ValueError):
                cloud.approve_retry(job, "failed", 5)

    def test_stop_uncertain_image_preserves_checkpoint(self):
        job = dict(id="draft", status="NEEDS_RECONCILIATION", stage="IMAGES",
                   board={"scenes": [{"job_id": "image"}]}, cloud_calls=1)
        with (patch.object(draft, "_read", return_value=job), patch.object(draft, "_save"),
              patch.object(draft, "_dispatch"), patch.object(draft, "_cancellation")):
            result = draft.act("draft", "cancel", {})
        self.assertEqual(result["status"], "CANCELLED")
        self.assertEqual(result["board"]["scenes"][0]["job_id"], "image")
        self.assertEqual(result["cloud_calls"], 1)

    def test_camera_preserves_attached_action(self):
        beats = script_analysis.scene_beats(
            "Cảnh 2 (2–4 giây): Góc thấp cố định. Cận mặt mèo, Bắp quay đầu. Túi đứng yên.", last=False)
        self.assertEqual(beats["actions"], ["Bắp quay đầu."])
        self.assertEqual(len(beats["camera"]), 2)
        self.assertEqual(beats["constraints"], ["Túi đứng yên."])
