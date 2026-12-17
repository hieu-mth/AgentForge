"""Authenticated exact-file sound check using synthetic media, never Owner footage."""
import unittest
from unittest.mock import patch

from agentforge.features.film_studio import draft_pipeline as draft, draft_portrait as portrait, draft_sound_check as check
from agentforge.features.media import render


class DraftSoundCheckTests(unittest.TestCase):
    def test_exact_master_and_portrait_audio_checks_distinguish_missing_quiet_and_signal(self):
        if not render.find_media_tool("ffprobe") or not render.find_media_tool("ffmpeg"):
            self.skipTest("FFmpeg/ffprobe unavailable")
        from tests.owner_http_fixture import OwnerHttpFixture

        owner = OwnerHttpFixture()
        owner.setUp()
        self.addCleanup(owner.doCleanups)
        root = owner.root
        job = {"id": "e"*32, "status": "REVIEW", "brief": {"ratio": "16:9"}}
        endpoint = f"/api/film/drafts/{job['id']}/audio-check"

        def clip(path, sound=None):
            ffmpeg = render._ffmpeg()
            audio = ["-f", "lavfi", "-i", sound, "-c:a", "aac"] if sound else ["-an"]
            render._run_process([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=blue:s=320x180:r=24:d=1",
                *audio, "-threads", "1", "-c:v", "libx264", "-t", "1", str(path)], cwd=root, timeout=30)
            return portrait.short_export._sha(path)

        with (patch.object(draft, "WORKSPACE_DIR", root), patch.object(draft, "_read", return_value=job),
              patch.object(check.ops_control, "require_active")):
            master = draft._video_file(job)
            master.parent.mkdir(parents=True)
            job["video_sha"] = clip(master)
            receipt = master.with_suffix(".receipt.json")
            receipt.write_bytes(b'{}')
            job["receipt_sha"] = draft._sha(receipt.read_bytes())
            base = {"ack": "CHECK_LOCAL_SOUND", "video_sha": job["video_sha"], "receipt_sha": job["receipt_sha"]}
            self.assertEqual(owner.req("POST", endpoint, base, cookie=False)[0], 401)
            owner.login()
            self.assertEqual(owner.req("POST", endpoint, base, csrf=False)[0], 403)
            self.assertNotEqual(owner.req("POST", endpoint, base)[0], 200)  # Local-tools permission.
            owner.server.allow_external_actions = True
            self.assertEqual(owner.req("POST", endpoint, base)[:2],
                             (200, {"status": "NO_TRACK", "video_sha": job["video_sha"], "threshold_dbfs": -50}))
            self.assertEqual(owner.req("POST", endpoint, dict(base, receipt_sha="a"*64))[0], 400)
            self.assertEqual(owner.req("POST", endpoint, dict(base, video_sha="a"*64))[0], 400)
            self.assertEqual(owner.req("POST", endpoint, dict(base, path=str(master)))[0], 400)

            directory = portrait._directory(job)
            directory.mkdir(parents=True)
            cases = [("anullsrc=r=48000:cl=stereo:d=1", "BELOW_THRESHOLD"),
                     ("sine=frequency=500:duration=1,volume=0.001", "BELOW_THRESHOLD"),
                     # Brief late stereo antiphase cue: don't downmix it away
                     # or mistake generous leading silence for a quiet clip.
                     ("aevalsrc='0.5*sin(2*PI*500*t)*gt(t,0.9)|-0.5*sin(2*PI*500*t)*gt(t,0.9)':d=1", "SIGNAL")]
            for i, (sound, expected) in enumerate(cases):
                tmp = directory / f"fixture-{i}.mp4"
                digest = clip(tmp, sound)
                asset = str(i)*24 + "-" + digest
                final = tmp.rename(directory / (asset + ".mp4"))
                request = dict(base, video_sha=digest, portrait_asset=asset)
                self.assertEqual(owner.req("POST", endpoint, request)[:2],
                                 (200, {"status": expected, "video_sha": digest, "threshold_dbfs": -50}))
                self.assertEqual(owner.req("POST", endpoint, dict(request, video_sha=job["video_sha"]))[0], 400)
                self.assertEqual(portrait.short_export._sha(final), digest)
                final.write_bytes(b"bad")
                self.assertEqual(owner.req("POST", endpoint, request)[0], 400)

            self.assertEqual(portrait.short_export._sha(master), job["video_sha"])
            self.assertEqual(draft._sha(receipt.read_bytes()), job["receipt_sha"])
            with patch.object(check.render, "find_media_tool", return_value=None):
                status, data, _ = owner.req("POST", endpoint, base)
                self.assertEqual(status, 400)
                self.assertIn("ffprobe", data["message"])
