"""A missing required native audio track is diagnosable; silence is not failure."""
import hashlib
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from agentforge.features.film_studio import draft_motion_cloud, draft_sound_check, studio_ltx_cloud
from agentforge.features.media import mp4, render


class NativeMotionTrackTests(unittest.TestCase):
    def setUp(self):
        if not all(render.find_media_tool(tool) for tool in ("ffmpeg", "ffprobe")):
            self.skipTest("Requires FFmpeg and ffprobe")
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.missing = self.folder / "missing.mp4"
        self.silent = self.folder / "silence.mp4"
        base = [render._ffmpeg(), "-nostdin", "-v", "error", "-f", "lavfi",
                "-i", "color=c=blue:s=1280x720:r=24:d=2"]
        video = ["-t", "2", "-c:v", "libx264", "-threads", "1", "-preset", "ultrafast", "-pix_fmt", "yuv420p"]
        render._run_process(base + video + [str(self.missing)], cwd=self.folder, timeout=45)
        render._run_process(base + ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"]
                            + video + ["-c:a", "aac", str(self.silent)], cwd=self.folder, timeout=45)

    def test_both_cloud_endpoints_report_missing_native_track_without_extra_probe(self):
        target = self.folder / "normalized.mp4"
        profile = {"provider": "ltx_cloud", "model": "ltx-2-3-fast"}
        for endpoint in ("text-to-video", "image-to-video"):
            with (self.subTest(endpoint=endpoint),
                  patch.object(draft_motion_cloud, "_path", return_value=target),
                  patch.object(studio_ltx_cloud, "_download", side_effect=lambda _, path: shutil.copyfile(self.missing, path)),
                  patch.object(render, "_run_process", wraps=render._run_process) as process):
                with self.assertRaisesRegex(draft_motion_cloud.CloudOutputError, "không trả track âm thanh gốc") as error:
                    draft_motion_cloud.collect_output({"id": "a"*32, "endpoint": endpoint, "seconds": 2},
                        {"status": "completed", "result": {"video_url": "fixture://video"}}, profile)
                self.assertFalse(error.exception.retryable)
                self.assertIn("Resume the existing job; do not resubmit", str(error.exception))
                commands = [call.args[0] for call in process.call_args_list]
                self.assertEqual(len(commands), 2)  # One metadata probe and actual video decode.
                self.assertIn("stream=codec_type,width,height,avg_frame_rate", commands[0])
                self.assertIn("0:v:0", commands[1])
                self.assertFalse(target.exists())
                self.assertEqual(list(self.folder.glob("*.part.mp4")), [])

    def test_silent_aac_remains_decodable_and_optional_audio_keeps_existing_probe(self):
        with patch.object(render, "_run_process", wraps=render._run_process) as process:
            digest = mp4.verify_video(self.silent, 2, fps=24, resolution=(1280, 720), require_audio=True)
        self.assertEqual(digest, hashlib.sha256(self.silent.read_bytes()).hexdigest())
        commands = [call.args[0] for call in process.call_args_list]
        self.assertEqual(len(commands), 3)  # Same single metadata probe, video decode, audio decode.
        self.assertIn("0:a:0", commands[2])
        self.assertEqual(draft_sound_check._signal(self.silent), "BELOW_THRESHOLD")
        with patch.object(render, "_run_process", wraps=render._run_process) as process:
            self.assertEqual(mp4.verify_video(self.missing, 2, fps=24, resolution=(1280, 720)),
                             hashlib.sha256(self.missing.read_bytes()).hexdigest())
        commands = [call.args[0] for call in process.call_args_list]
        self.assertEqual(len(commands), 2)
        self.assertIn("-select_streams", commands[0])
        self.assertIn("v:0", commands[0])
        self.assertEqual(draft_sound_check._signal(self.missing), "NO_TRACK")
