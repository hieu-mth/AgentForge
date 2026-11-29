"""Completed cloud jobs recover downloads without a new submission or budget change."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from agentforge.features.film_studio import cloud_media_assets, draft_motion_cloud as motion
from agentforge.features.media import mp4


class CloudOutputRecoveryTests(unittest.TestCase):
    def test_download_status_retry_policy(self):
        for code in (403, 404, 429, 503):
            self.assertTrue(cloud_media_assets.download_http_error(code).retryable)
        for code in (301, 400, 401, 413):
            self.assertFalse(cloud_media_assets.download_http_error(code).retryable)

    def test_completed_job_retries_get_only_and_keeps_budget(self):
        for permanent in (False, True):
            with self.subTest(permanent=permanent), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                ident = "a"*32
                production = "b"*32
                scene = {"frames": 72, "motion_job": ident}
                job = {"cloud_calls": 4, "cloud_motion_seconds": 5}
                profile = {"provider": "bigmodel", "model": "cogvideox-flash"}
                row = {"id": ident, "production": production, "state": "SUBMITTED",
                       "provider_id": "remote", "seconds": 5, "model": profile["model"]}
                target = root / "cloud.mp4"
                replies = [{"status": "completed", "url": "https://example.com/old"},
                           {"status": "completed", "url": "https://example.com/new"}]

                def download(response, path, seconds):
                    if response == replies[0] or permanent:
                        path.write_bytes(b"partial")
                        raise cloud_media_assets.CloudMediaDownloadError("CDN HTTP 503.", retryable=True)
                    path.write_bytes(b"complete")

                with (patch.object(motion, "_shot_row", return_value=row),
                      patch.object(motion, "_path", return_value=target),
                      patch.object(motion, "_poll", side_effect=replies + replies[:1]) as poll,
                      patch.object(motion, "_transport") as transport,
                      patch.object(motion, "_profile_seconds", return_value=5),
                      patch.object(motion, "verify_download", return_value="c"*64) as verify,
                      patch.object(motion, "_state") as state,
                      patch.object(motion, "_reserve") as reserve,
                      patch.object(motion.time, "sleep") as sleep):
                    transport.return_value.download_video.side_effect = download
                    prepared = (production, job, root, "")
                    if permanent:
                        with self.assertRaisesRegex(motion.CloudOutputError, "CDN HTTP 503"):
                            motion.run_shot(scene, 0, prepared, profile, lambda: None, lambda: False)
                        state.assert_not_called()
                        verify.assert_not_called()
                        self.assertEqual(poll.call_count, 3)
                        self.assertFalse(target.exists())
                    else:
                        motion.run_shot(scene, 0, prepared, profile, lambda: None, lambda: False)
                        state.assert_called_once_with(ident, "VERIFIED", digest="c"*64)
                        self.assertEqual(scene["motion_sha"], "c"*64)
                        self.assertEqual(poll.call_count, 2)
                        verify.assert_called_once()
                        self.assertEqual(target.read_bytes(), b"complete")
                    reserve.assert_not_called()
                    transport.return_value.submit_video.assert_not_called()
                    self.assertEqual(job, {"cloud_calls": 4, "cloud_motion_seconds": 5})
                    self.assertEqual(sleep.call_count, poll.call_count - 1)
                    self.assertEqual(list(root.glob("*.part.mp4")), [])

    def test_verification_error_does_not_relax_frames_or_overwrite_existing(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "cloud.mp4"
            target.write_bytes(b"existing")
            with (patch.object(motion, "_path", return_value=target),
                  patch.object(motion, "_transport") as transport,
                  patch.object(motion, "verify_download", side_effect=mp4.VideoVerificationError(
                      "Video frame count differs from approved duration: expected 120, decoded 119."))):
                with self.assertRaisesRegex(motion.CloudOutputError, "expected 120, decoded 119") as exc:
                    motion.collect_output({"seconds": 5}, {"status": "completed"}, {})
                self.assertFalse(exc.exception.retryable)
                transport.assert_not_called()
                self.assertEqual(target.read_bytes(), b"existing")


if __name__ == "__main__":
    unittest.main()
