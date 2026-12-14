"""Real FFmpeg only; source render records are fixture metadata, not AI footage."""
from array import array
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from agentforge.features.film_studio import film_sequence, production


class FilmSequenceRenderTests(unittest.TestCase):
    def test_refuses_unconfirmed_and_stale_requests(self):
        with patch.object(film_sequence, "build", return_value={"sequence_sha256": "a"*64}) as build:
            with self.assertRaises(PermissionError):
                film_sequence.render("cat-film", ("first", "second"), "a"*64)
            build.assert_not_called()
            with patch.object(production.ops_control, "require_active"), self.assertRaisesRegex(
                PermissionError, "SHA changed"
            ):
                film_sequence.render("cat-film", ("first", "second"), "b"*64, confirmed=True)

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "trusted FFmpeg pair unavailable")
    def test_real_122s_master_preserves_join_audio_and_subtitle_clock(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            rev = "a" * 64
            sequence = {
                "fps": 12, "total_frames": 1470, "runtime_seconds": 122.5, "sequence_sha256": rev,
                "segments": [{"episode_id": episode, "episode_sha256": episode, "frames": 735}
                             for episode in ("first", "second")],
            }
            for episode, color, frequency in (("first", "red", 440), ("second", "blue", 880)):
                folder = production._folder("cat-film", episode, root)
                folder.mkdir(parents=True)
                production._run([
                    "-hide_banner", "-nostdin", "-v", "error",
                    "-f", "lavfi", "-i", f"color=c={color}:s=640x352:r=12",
                    "-f", "lavfi", "-i", f"sine=frequency={frequency}:sample_rate=16000",
                    "-t", "61.25", "-c:v", "libx264", "-threads", "1", "-c:a", "aac", str(folder / "episode.mp4"),
                ], timeout=90)
            with (patch.object(film_sequence, "build", return_value=sequence),
                  patch.object(production.ops_control, "require_active"),
                  patch.object(production, "inspect", side_effect=lambda episode, *_a, **_k: {
                      "episode_sha256": episode, "shots": [{"caption": episode}] * 15,
                  })):
                outcome = film_sequence.render("cat-film", ["first", "second"], rev, confirmed=True, film_root=root)
                with self.assertRaises(FileExistsError):
                    film_sequence.render("cat-film", ["first", "second"], rev, confirmed=True, film_root=root)
            folder = root / "cat-film" / "sequences" / rev
            master = folder / "master.mp4"
            self.assertEqual(outcome["video_sha256"], production._file_hash(master))
            self.assertEqual(outcome["technical"]["frames_decoded"], 1470)
            self.assertEqual(outcome["technical"]["audio_duration_samples_48000"], 5_880_000)
            self.assertEqual(outcome["creative_quality"], "NOT_VERIFIED")
            self.assertIn("16\n00:01:01,250 --> 00:01:05,333\nsecond", (folder / "captions.srt").read_text("utf-8"))

            ffmpeg = shutil.which("ffmpeg")
            rgb = subprocess.check_output([
                ffmpeg, "-nostdin", "-v", "error", "-i", str(master),
                "-vf", r"select=eq(n\,734)+eq(n\,735),scale=1:1", "-fps_mode", "passthrough", "-frames:v", "2", "-pix_fmt", "rgb24", "-f", "rawvideo", "-",
            ], timeout=90)
            self.assertEqual(len(rgb), 6)
            self.assertGreater(rgb[0], rgb[2] + 100)  # last frame of red segment
            self.assertGreater(rgb[5], rgb[3] + 100)  # first frame of blue segment
            crossings = []
            for start in ("61.15", "61.30"):
                pcm = subprocess.check_output([
                    ffmpeg, "-nostdin", "-v", "error", "-ss", start, "-i", str(master),
                    "-t", "0.05", "-map", "0:a:0", "-f", "s16le", "-",
                ], timeout=30)
                values = array("h", pcm)
                self.assertEqual(len(values), 2400)
                crossings.append(sum(a <= 0 < b for a, b in zip(values, values[1:])))
            self.assertAlmostEqual(crossings[0], 22, delta=2)
            self.assertAlmostEqual(crossings[1], 44, delta=2)
