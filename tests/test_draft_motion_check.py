"""Exact local master motion diagnostic: real synthetic media, no inference."""
import json
import unittest
from unittest.mock import patch

from agentforge.features.film_studio import draft_pipeline as draft, draft_motion_check as check
from agentforge.features.media import render


class DraftMotionCheckTests(unittest.TestCase):
    def test_range_parser_splits_on_changes_and_closes_tail_at_verified_frame_count(self):
        log = ("lavfi.freezedetect.freeze_start: 0\n"
               "lavfi.freezedetect.freeze_end: 1\n"
               "lavfi.freezedetect.freeze_start: 2\n")
        self.assertEqual(check._ranges(log, 24, 72), [
            {"start_frame": 0, "end_frame": 24}, {"start_frame": 48, "end_frame": 72}])
        self.assertEqual(check._ranges("", 24, 72), [])
        for invalid in ("lavfi.freezedetect.freeze_end: 1",
                        "lavfi.freezedetect.freeze_start: -1",
                        "lavfi.freezedetect.freeze_start: 2.9",
                        log+"lavfi.freezedetect.freeze_end: 4"):
            with self.assertRaises(ValueError):
                check._ranges(invalid, 24, 72)

    def test_authenticated_exact_master_measurement_leaves_bytes_and_draft_untouched(self):
        if not render.find_media_tool("ffmpeg"):
            self.skipTest("FFmpeg unavailable")
        from tests.owner_http_fixture import OwnerHttpFixture

        owner = OwnerHttpFixture()
        owner.setUp()
        self.addCleanup(owner.doCleanups)
        root = owner.root
        job = {"id": "a"*32, "status": "REVIEW", "storyboard_version": 1,
               "brief": {"ratio": "16:9", "seconds": 3}}
        endpoint = f"/api/film/drafts/{job['id']}/motion-check"
        with (patch.object(draft, "WORKSPACE_DIR", root), patch.object(draft, "_read", return_value=job),
              patch.object(check.ops_control, "require_active"), patch.object(draft, "_save") as save):
            video = draft._video_file(job)
            video.parent.mkdir(parents=True)
            # One red still, one second of visibly changing test pattern, blue tail.
            render._run_process([render._ffmpeg(), "-v", "error", "-f", "lavfi", "-i", "color=red:s=320x180:r=24:d=1",
                "-f", "lavfi", "-i", "testsrc2=s=320x180:r=24:d=1",
                "-f", "lavfi", "-i", "color=blue:s=320x180:r=24:d=1",
                "-filter_complex_threads", "1", "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0",
                "-threads", "1", "-c:v", "libx264", "-an", str(video)], cwd=root, timeout=30)
            original = video.read_bytes()
            job["video_sha"] = draft._sha(original)
            receipt = video.with_suffix(".receipt.json")
            receipt.write_text(json.dumps({"production_id": job["id"], "video_sha": job["video_sha"], "version": 1,
                                           "technical": {"fps": 24, "frames_decoded": 72}}))
            job["receipt_sha"] = draft._sha(receipt.read_bytes())
            request = {"ack": "CHECK_LOCAL_MOTION", "video_sha": job["video_sha"], "receipt_sha": job["receipt_sha"]}
            self.assertEqual(owner.req("POST", endpoint, request, cookie=False)[0], 401)
            owner.login()
            self.assertEqual(owner.req("POST", endpoint, request, csrf=False)[0], 403)
            self.assertNotEqual(owner.req("POST", endpoint, request)[0], 200)
            owner.server.allow_external_actions = True
            status, evidence, _ = owner.req("POST", endpoint, request)
            self.assertEqual(status, 200, evidence)
            self.assertEqual(evidence["scope"], "LOW_CHANGE_ADVISORY")
            self.assertEqual(evidence["ranges"], [{"start_frame": 0, "end_frame": 24},
                                                    {"start_frame": 48, "end_frame": 72}])
            for key in ("receipt_sha", "video_sha"):
                self.assertEqual(owner.req("POST", endpoint, {**request, key: "f"*64})[0], 400)
            self.assertEqual(owner.req("POST", endpoint, {**request, "path": str(video)})[0], 400)
            self.assertEqual(video.read_bytes(), original)
            self.assertEqual(draft._sha(receipt.read_bytes()), job["receipt_sha"])
            save.assert_not_called()
            video.write_bytes(original[:-1]+bytes([original[-1]^1]))
            self.assertEqual(owner.req("POST", endpoint, request)[0], 400)
