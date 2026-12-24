"""Manual observation schema with an isolated SQLite store."""

import sqlite3
import tempfile
import unittest
from contextlib import closing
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

    def test_youtube_metrics_legacy_read_and_transactional_migration(self):
        ident, sha = "p-"+"a"*64, "c"*64
        old = (datetime.now(timezone.utc).date()-timedelta(days=1)).isoformat()
        today = datetime.now(timezone.utc).date().isoformat()
        link = "https://www.youtube.com/shorts/A9lB-MC_2D3"
        base = {"ack": "RECORD_OWNER_PORTRAIT_OBSERVATION", "owner_observed": True,
                "video_sha": sha, "platform": "youtube", "post_url": link,
                "date": today, "views": 10}
        with tempfile.TemporaryDirectory() as folder:
            db = Path(folder)/"old.sqlite"
            with closing(sqlite3.connect(db)) as conn, conn:
                conn.execute("""CREATE TABLE portrait_observations(
                    edition_id TEXT NOT NULL, video_sha TEXT NOT NULL, platform TEXT NOT NULL,
                    post_id TEXT NOT NULL, post_url TEXT NOT NULL, observation_date TEXT NOT NULL,
                    views INTEGER, entered_at TEXT NOT NULL,
                    PRIMARY KEY(platform,post_id,observation_date))""")
                conn.execute("INSERT INTO portrait_observations VALUES(?,?,?,?,?,?,?,?)",
                    (ident, sha, "youtube", "A9lB-MC_2D3", "https://www.youtube.com/watch?v=A9lB-MC_2D3",
                     old, None, old+"T00:00:00+00:00"))
            before = db.read_bytes()
            legacy = observations.history(ident, db_path=db)["observations"][0]
            self.assertIsNone(legacy["youtube_engaged_views"])
            self.assertIsNone(legacy["youtube_stayed_to_watch_pct"])
            self.assertEqual(db.read_bytes(), before, "Read may not migrate an old ledger")
            with patch.object(local_portrait_editions, "inspect", return_value={"video_sha": sha}):
                for invalid in (
                    {"youtube_engaged_views": True}, {"youtube_engaged_views": -1},
                    {"youtube_stayed_to_watch_pct": True}, {"youtube_stayed_to_watch_pct": 100.01},
                    {"youtube_stayed_to_watch_pct": float("nan")}, {"youtube_stayed_to_watch_pct": float("inf")},
                    {"youtube_stayed_to_watch_pct": "42"},
                    {"platform": "tiktok", "post_url": "https://www.tiktok.com/@fixture/video/123456789",
                     "youtube_stayed_to_watch_pct": 0},
                ):
                    with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                        observations.record(ident, {**base, **invalid}, db_path=db)
                self.assertEqual(db.read_bytes(), before, "Invalid metrics may not initialize or migrate ledger")
                new = observations.record(ident, {**base, "youtube_engaged_views": 0,
                    "youtube_stayed_to_watch_pct": 63.25}, db_path=db)
                self.assertEqual(new["youtube_engaged_views"], 0)
                self.assertEqual(new["youtube_stayed_to_watch_pct"], 63.25)
                self.assertFalse(new["revenue_verified"])
                with self.assertRaisesRegex(ValueError, "không ghi đè"):
                    observations.record(ident, {**base, "youtube_engaged_views": 4}, db_path=db)
            self.assertEqual(observations.history(ident, db_path=db)["observations"], [new, legacy])
