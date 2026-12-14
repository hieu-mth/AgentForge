"""Real local FFmpeg fixture for the portrait export; no inference or upload."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from agentforge.features.film_studio import short_export
from agentforge.features.media import render


class ShortExportTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.source = self.root / "master.mp4"
        self.target = self.root / "short.mp4"

    def _handoff(self, digest):
        return {"release_sha256": "a" * 64, "video_sha256": digest, "video_file": str(self.source)}

    def test_requires_confirmation_exact_release_and_current_master(self):
        self.source.write_bytes(b"fixture")
        with patch.object(short_export.publishing, "handoff", return_value=self._handoff("b" * 64)) as handoff:
            with self.assertRaises(PermissionError):
                short_export.export("id", "a" * 64, self.target)
            handoff.assert_not_called()
            with self.assertRaisesRegex(PermissionError, "Release SHA"):
                short_export.export("id", "c" * 64, self.target, confirmed=True)
            with self.assertRaisesRegex(PermissionError, "Source MP4 changed"):
                short_export.export("id", "a" * 64, self.target, confirmed=True)
        self.assertFalse(self.target.exists())

    def test_real_portrait_preserves_frames_and_optional_audio(self):
        if not render.find_media_tool("ffprobe"):
            self.skipTest("ffprobe unavailable")
        try:
            ffmpeg = render._ffmpeg()
        except RuntimeError:
            self.skipTest("ffmpeg unavailable")
        for audio in (True, False):
            with self.subTest(audio=audio):
                source = self.root / f"master-{audio}.mp4"
                target = self.root / f"short-{audio}.mp4"
                audio_args = ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
                              "-c:a", "aac"] if audio else []
                render._run_process(
                    [ffmpeg, "-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=24",
                     *audio_args, "-t", "0.5", "-c:v", "libx264", "-threads", "1",
                     str(source)], cwd=self.root)
                digest = short_export._sha(source)
                self.source = source
                with patch.object(short_export.publishing, "handoff", return_value=self._handoff(digest)):
                    report = short_export.export("id", "a" * 64, target, confirmed=True)
                    with self.assertRaises(FileExistsError):
                        short_export.export("id", "a" * 64, target, confirmed=True)
                self.assertEqual((report["width"], report["height"], report["frames"]), (1080, 1920, 12))
                self.assertIs(report["audio"], audio)
                self.assertEqual(short_export._sha(source), digest)
                self.assertEqual(short_export._sha(target), report["video_sha256"])
                self.assertFalse(report["automatic_publication"])
