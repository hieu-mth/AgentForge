"""Editorial windows preserve source identity, duration and continuation."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from agentforge.features.film_studio import draft_continuity, draft_edit
from agentforge.features.media import render


class DraftEditTests(unittest.TestCase):
    def test_edit_window_validation_and_identity(self):
        value = {"start_frame": 12, "end_frame": 108, "reason": "Use action"}
        self.assertEqual(draft_edit.validate_window(value, 120, 36), value)
        for invalid in ({"start_frame": True}, {"end_frame": 121}, {"end_frame": 30}, {"reason": ""}):
            with self.assertRaises(ValueError):
                draft_edit.validate_window({**value, **invalid}, 120, 36)
        scene = {"frames": 36, "motion_sha": "a"*64,
                 "edit_window": {**value, "motion_sha": "a"*64, "source_frames": 120, "target_frames": 36}}
        job = {"brief": {"mode": "motion"}, "production_plan": {"method": "hybrid", "native_audio": False},
               "motion_plan": {"output": {"fps": 24, "max_frames": 120, "resolution": [1280, 720]}},
               "board": {"scenes": [scene]}}
        self.assertEqual(draft_edit.current(job, 0), scene["edit_window"])
        scene["frames"] = 48
        self.assertIsNone(draft_edit.current(job, 0))
        scene["frames"] = 36
        job["board"]["scenes"].append({"continuity_plan": {"transition": "CONTINUE"}})
        self.assertIsNone(draft_edit.current(job, 0))
        draft_continuity.clear_motion(scene)
        self.assertNotIn("edit_window", scene)

    def test_filter_exact_frame_count_with_real_ffmpeg(self):
        ffmpeg = render.find_media_tool("ffmpeg")
        ffprobe = render.find_media_tool("ffprobe")
        if not ffmpeg or not ffprobe:
            self.skipTest("FFmpeg tools unavailable")
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            path = folder / "edit.mp4"
            filters = draft_edit.video_filter({"start_frame": 12, "end_frame": 108}, 36, 24)
            render._run_process([ffmpeg, "-nostdin", "-v", "error", "-f", "lavfi", "-i",
                "testsrc2=size=320x180:rate=24:duration=5", "-vf", filters, "-an",
                "-c:v", "libx264", "-threads", "1", str(path)], cwd=folder, timeout=90)
            self.assertEqual(draft_edit.source_count(path, folder, 120), 36)

    def test_invalid_source_count_is_not_accepted(self):
        with patch.object(render, "find_media_tool", return_value="ffprobe"), \
                patch.object(render, "_run_process") as run:
            run.return_value.stdout = '{"streams":[{"nb_read_frames":"121"}]}'
            with self.assertRaises(ValueError):
                draft_edit.source_count(Path("clip.mp4"), Path("."), 120)


if __name__ == "__main__":
    unittest.main()
