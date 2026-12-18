"""Manual observation schema with an isolated SQLite store."""

import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from agentforge.features.film_studio import local_portrait_editions, portrait_observations as observations


class PortraitObservationsTests(unittest.TestCase):
    def test_canonical_direct_post_only(self):
        post = "A9lB-MC_2D3"
        valid = [
            ("youtube", f"https://www.youtube.com/shorts/{post}?si=private", post,
             f"https://www.youtube.com/watch?v={post}"),
            ("youtube", f"https://youtu.be/{post}?si=private", post,
             f"https://www.youtube.com/watch?v={post}"),
            ("tiktok", "https://www.tiktok.com/@fixture/video/123456789?a=private", "123456789",
             "https://www.tiktok.com/@fixture/video/123456789"),
            ("facebook", "https://m.facebook.com/reel/123456789?tracking=private", "123456789",
             "https://www.facebook.com/reel/123456789"),
        ]
        for platform, link, ident, canonical in valid:
            with self.subTest(platform=platform):
                self.assertEqual(observations._post_url(platform, link), (ident, canonical))
        for platform, link in [
            ("youtube", f"http://www.youtube.com/watch?v={post}"),
            ("youtube", f"https://www.youtube.com.example.test/shorts/{post}"),
            ("youtube", f"https://other@www.youtube.com/shorts/{post}"),
            ("youtube", f"https://www.youtube.com:443/shorts/{post}"),
            ("youtube", f"https://www.youtube.com/watch?v={post}&v={post}"),
            ("tiktok", "https://vt.tiktok.com/someRedirect/"),
            ("facebook", "https://www.facebook.com/share/r/someRedirect/"),
            ("tiktok", f"https://www.youtube.com/shorts/{post}"),
            ("other", "https://www.facebook.com/reel/123456789"),
        ]:
            with self.subTest(link=link), self.assertRaises(ValueError):
                observations._post_url(platform, link)

    def test_post_binding_survives_hash_change_and_cannot_move_across_editions(self):
        first, second = "p-" + "a"*64, "p-" + "b"*64
        sha_first, sha_second = "c"*64, "d"*64
        today = datetime.now(timezone.utc).date()
        payload = {"ack": "RECORD_OWNER_PORTRAIT_OBSERVATION", "owner_observed": True,
                   "video_sha": sha_first, "platform": "youtube", "date": (today-timedelta(days=1)).isoformat(),
                   "post_url": "https://www.youtube.com/shorts/A9lB-MC_2D3", "views": None}
        with tempfile.TemporaryDirectory() as folder:
            db = Path(folder) / "publishing.sqlite3"
            sha = {first: sha_first, second: sha_second}
            with patch.object(local_portrait_editions, "inspect", side_effect=lambda ident: {"video_sha": sha[ident]}):
                entry = observations.record(first, payload, db_path=db)
                self.assertIsNone(entry["views"])
                self.assertTrue(entry["entered_at"].endswith("+00:00"))
                with self.assertRaisesRegex(ValueError, "MP4 khác"):
                    observations.record(second, {**payload, "video_sha": sha_second, "date": today.isoformat(),
                        "post_url": "https://youtu.be/A9lB-MC_2D3?si=tracking"}, db_path=db)
                with self.assertRaises(ValueError):
                    observations.record(first, {**payload, "date": (today+timedelta(days=1)).isoformat()}, db_path=db)
                with self.assertRaises(ValueError):
                    observations.record(first, {**payload, "views": -1}, db_path=db)
                sha[first] = sha_second
                with self.assertRaises(PermissionError):
                    observations.record(first, {**payload, "date": today.isoformat()}, db_path=db)
            with patch.object(local_portrait_editions, "inspect", side_effect=AssertionError("No file reads")):
                self.assertEqual(observations.history(first, db_path=db)["observations"], [entry])
                self.assertEqual(observations.history(second, db_path=db)["observations"], [])
