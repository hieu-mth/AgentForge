"""Real local frames exercise continuity QA without a model or owner media."""
import copy
import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from agentforge.features.film_studio import draft_pipeline, draft_quality, draft_timeline
from agentforge.features.media import render


class ContinuationReviewTests(unittest.TestCase):
    def test_unused_still_not_sampled_but_independent_cut_still_is(self):
        try:
            from PIL import Image
            ffmpeg = render._ffmpeg()
        except (ImportError, RuntimeError):
            self.skipTest("Pillow and FFmpeg required")
        with tempfile.TemporaryDirectory() as tmp, patch.object(draft_pipeline, "WORKSPACE_DIR", Path(tmp)):
            scenes = [{"shot_id": "b"*32, "frames": 48, "asset": None},
                      {"shot_id": "c"*32, "frames": 48,
                       "continuity_plan": {"transition": "CONTINUE", "previous_shot_id": "b"*32,
                                           "start_state": "same cat", "end_state": "same cat"}}]
            job = {"id": "a"*32, "storyboard_version": 1, "video_sha": "pending", "board": {"scenes": scenes}}
            video = draft_pipeline.video_path(job)
            video.parent.mkdir(parents=True)
            render._run_process([ffmpeg, "-nostdin", "-v", "error",
                "-f", "lavfi", "-i", "color=blue:s=320x180:r=24:d=2",
                "-f", "lavfi", "-i", "color=green:s=320x180:r=24:d=2",
                "-filter_complex_threads", "1", "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v]",
                "-map", "[v]", "-c:v", "libx264", "-threads", "1", str(video)], cwd=video.parent)
            job["video_sha"] = draft_pipeline._sha(video.read_bytes())
            receipt = video.with_suffix(".receipt.json")
            receipt.write_bytes(b'{"fixture":"technical"}')
            job["receipt_sha"] = draft_pipeline._sha(receipt.read_bytes())
            still = draft_pipeline._scene_path(job, 1)
            Image.new("RGB", (320, 180), "red").save(still)
            scenes[1]["asset"] = draft_pipeline._sha(still.read_bytes())
            with patch.object(draft_pipeline, "image", wraps=draft_pipeline.image) as read_still:
                sheet, indices = draft_quality.build_sheet(job, 1)
                read_still.assert_not_called()
            self.assertEqual(indices, [47, 48, 72, 95])
            with Image.open(io.BytesIO(sheet)) as sampled:
                self.assertEqual(sampled.size, (640, 408))
                r, g, b = sampled.getpixel((160, 110))
                self.assertGreater(b, max(r, g) + 70)  # verified predecessor end, not red planned still
                r, g, b = sampled.getpixel((480, 110))
                self.assertGreater(g, max(r, b) + 70)  # first child frame

            scenes[1]["continuity_plan"]["transition"] = "CUT"
            with patch.object(draft_pipeline, "image", wraps=draft_pipeline.image) as read_still:
                sheet, indices = draft_quality.build_sheet(job, 1)
                read_still.assert_called_once_with(job, 1)
            self.assertEqual(indices, [47, 48, 72, 95])
            with Image.open(io.BytesIO(sheet)) as sampled:
                self.assertEqual(sampled.size, (640, 612))
                r, g, b = sampled.getpixel((160, 110))
                self.assertGreater(r, max(g, b) + 70)  # independent still preserved
            video.write_bytes(b"invalid")
            with self.assertRaisesRegex(ValueError, "hash mismatch"):
                draft_quality.build_sheet(job, 1)

    def test_old_continuation_reports_do_not_drive_repair_or_display(self):
        scenes = [{"shot_id": "p", "asset": "parent", "motion_sha": "p-motion"},
                  {"shot_id": "c", "asset": "unused", "motion_sha": "c-motion",
                   "continuity_plan": {"transition": "CONTINUE"}}]
        job = {"status": "REVIEW", "video_sha": "v", "brief": {"mode": "motion"},
               "storyboard_sha": "s", "approved_storyboard_sha": "s", "board": {"scenes": scenes}}
        job["visual_reviews"] = {scene["shot_id"]: {
            "shot_id": scene["shot_id"], "asset_sha": scene["asset"], "motion_sha": scene["motion_sha"],
            "video_sha": "v", "storyboard_sha": "s", "verdict": "FAIL"
        } for scene in scenes}
        original = copy.deepcopy(job)
        data = {"sha256": "s", "video_sha": "v", "max_repairs": 2}
        with patch.object(draft_timeline, "digest", return_value="s"):
            self.assertEqual([index for index, _ in draft_quality.repair_targets(job, data)], [0])
            self.assertEqual(set(draft_pipeline.public_view(job)["visual_reviews"]), {"p"})
        self.assertEqual(job, original)  # projection does not rewrite review history
        job["visual_reviews"]["c"]["still_evidence"] = "PREVIOUS_DISPLAYED_FRAME"
        with patch.object(draft_timeline, "digest", return_value="s"):
            self.assertEqual([index for index, _ in draft_quality.repair_targets(job, data)], [0, 1])
            self.assertEqual(set(draft_pipeline.public_view(job)["visual_reviews"]), {"p", "c"})
        job["visual_reviews"]["c"]["motion_sha"] = "stale"
        self.assertIsNone(draft_quality.current_review(job, scenes[1]))
        self.assertEqual(set(draft_pipeline.public_view(job)["visual_reviews"]), {"p"})
