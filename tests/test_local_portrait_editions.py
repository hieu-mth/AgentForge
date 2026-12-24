"""Offline-only portrait handoff integrity using real synthetic MP4s."""
import hashlib
import http.client
import json
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from agentforge.features.film_studio import draft_pipeline as draft, draft_portrait, draft_timeline, publishing
from agentforge.features.media import render
from agentforge.integrations import youtube_private


class LocalPortraitEditionTests(unittest.TestCase):
    def test_verified_variant_has_separate_review_and_cannot_upload(self):
        from tests.owner_http_fixture import OwnerHttpFixture

        if not render.find_media_tool("ffprobe") or not render.find_media_tool("ffmpeg"):
            self.skipTest("FFmpeg/ffprobe unavailable")
        owner = OwnerHttpFixture()
        owner.setUp()
        self.addCleanup(owner.doCleanups)
        owner.login()
        ident = "a"*32
        scene = {"shot_id": "b"*32, "frames": 48, "caption": "Bắp quay đầu."}
        job = {"id": ident, "status": "APPROVED", "storyboard_version": 1,
               "brief": {"ratio": "16:9", "mode": "motion", "seconds": 4},
               "board": {"title": "Cảnh Bắp", "continuity": "", "scenes": [scene, dict(scene, shot_id="c"*32)]}}
        endpoint = "/api/publishing/local-portraits"
        with (patch.object(draft, "WORKSPACE_DIR", owner.root), patch.object(draft, "_read", return_value=job),
              patch.object(draft_portrait.ops_control, "require_active")):
            source = draft._video_file(job)
            source.parent.mkdir(parents=True)
            render._run_process([render._ffmpeg(), "-v", "error", "-f", "lavfi", "-i",
                                 "color=royalblue:s=320x180:r=24:d=4", "-an", "-threads", "1",
                                 "-c:v", "libx264", str(source)], cwd=owner.root, timeout=30)
            job["video_sha"] = hashlib.sha256(source.read_bytes()).hexdigest()
            job["storyboard_sha"] = job["approved_storyboard_sha"] = draft_timeline.digest(job)
            job["subtitle_sha"] = draft._sha(draft_timeline.captions(job["board"]["scenes"], 24))
            receipt = {"production_id": ident, "version": 1, "video_sha": job["video_sha"],
                       "storyboard_sha": job["storyboard_sha"], "subtitle_sha": job["subtitle_sha"],
                       "technical": {"fps": 24, "frames_decoded": 96}, "shots": job["board"]["scenes"]}
            record = source.with_suffix(".receipt.json")
            record.write_text(json.dumps(receipt), encoding="utf-8")
            job["receipt_sha"] = draft._sha(record.read_bytes())
            variant = draft_portrait.export(job, {"ack": "EXPORT_LOCAL_PORTRAIT", "video_sha": job["video_sha"],
                "receipt_sha": job["receipt_sha"], "framing": ["pad", "pad"], "burn_captions": False, "speed_percent": 125})
            asset = variant["url"].split("/portrait-")[-1]
            path, _ = draft_portrait.download(job, asset)
            prior = path.with_name("f"*24 + "-" + variant["video_sha"] + ".mp4")
            prior.write_bytes(path.read_bytes())  # Historical MP4 with no export receipt.
            request = {"ack": "SAVE_PORTRAIT_LOCAL", "draft_id": ident, "portrait_asset": asset,
                       "receipt_sha": job["receipt_sha"], "portrait_receipt_sha": variant["portrait_receipt_sha"],
                       "owner_watched": True, "rights_attested": True}

            self.assertEqual(owner.req("POST", endpoint, request, cookie=False)[0], 401)
            self.assertEqual(owner.req("POST", endpoint, request, csrf=False)[0], 403)
            self.assertEqual(owner.req("POST", endpoint, request)[0], 400)  # Not reviewed in this session.
            self.assertEqual(owner.req("GET", variant["url"], range_header="bytes=0-31")[0], 206)
            self.assertEqual(owner.req("POST", endpoint, dict(request, owner_watched=False))[0], 400)
            self.assertEqual(owner.req("POST", endpoint, dict(request, rights_attested=False))[0], 400)
            self.assertEqual(owner.req("POST", endpoint, dict(request, portrait_receipt_sha="1"*64))[0], 400)
            self.assertEqual(owner.req("POST", endpoint, dict(request, receipt_sha="1"*64))[0], 400)
            legacy = request | {"portrait_asset": prior.stem}
            self.assertEqual(owner.req("GET", f"/api/film/drafts/{ident}/portrait-{prior.stem}")[0], 200)
            self.assertEqual(owner.req("POST", endpoint, legacy)[0], 400)
            proof_file = path.with_suffix(".export.json")
            raw_proof = proof_file.read_bytes()
            proof_file.write_bytes(raw_proof.replace(b'"speed_percent":125', b'"speed_percent":100'))
            self.assertNotEqual(owner.req("POST", endpoint, request)[0], 200)
            proof_file.write_bytes(raw_proof)
            job["status"] = "REVIEW"
            self.assertNotEqual(owner.req("POST", endpoint, request)[0], 200)
            job["status"] = "APPROVED"
            # Change a byte without changing size after the exact preview.
            intact = path.read_bytes()
            poisoned = bytes([intact[0] ^ 1]) + intact[1:]
            path.write_bytes(poisoned)
            self.assertNotEqual(owner.req("POST", endpoint, request)[0], 200)
            path.write_bytes(intact)

            status, edition, _ = owner.req("POST", endpoint, request)
            self.assertEqual(status, 200, edition)
            self.assertRegex(edition["edition_id"], r"^p-[a-f0-9]{64}$")
            self.assertEqual((edition["video_sha"], edition["frames"], edition["fps"], edition["speed_percent"]),
                             (variant["video_sha"], variant["frames"], 24, 125))
            self.assertLess(abs(edition["stream_seconds"] - edition["frames"]/24), 1/24)
            self.assertIsNone(edition["captions_attachment"])
            self.assertEqual(edition["status"], "LOCAL_ONLY")
            self.assertEqual(edition["download_filename"], "clip-doc-" + variant["video_sha"][:16] + ".mp4")
            self.assertEqual(owner.req("POST", endpoint, request)[:2], (200, edition))
            # Exercise the actual authenticated observation API with FFmpeg output and a new SQLite DB.
            details_route = endpoint + "/" + edition["edition_id"]
            observations = details_route + "/observations"
            today = datetime.now(timezone.utc).date()
            payload = {"ack": "RECORD_OWNER_PORTRAIT_OBSERVATION", "owner_observed": True,
                       "video_sha": variant["video_sha"], "platform": "tiktok",
                       "post_url": "https://www.tiktok.com/@fixture/video/1234567890123456789?tracking=remove",
                       "date": (today - timedelta(days=1)).isoformat(), "views": None}
            ledger = owner.root / "portrait-publishing.sqlite3"
            with patch.object(publishing, "DB", ledger):
                self.assertEqual(owner.req("GET", observations, cookie=False)[0], 401)
                self.assertEqual(owner.req("GET", observations)[:2], (200, {
                    "edition_id": edition["edition_id"], "observations": []}))
                self.assertFalse(ledger.exists(), "Read must not initialize a ledger")
                self.assertEqual(owner.req("POST", observations, payload, cookie=False)[0], 401)
                self.assertEqual(owner.req("POST", observations, payload, csrf=False)[0], 403)
                self.assertNotEqual(owner.req("POST", observations, payload)[0], 200)
                self.assertEqual(owner.req("GET", details_route)[0], 200)
                for rejected in (
                    {**payload, "video_sha": "a"*64},
                    {**payload, "owner_observed": False},
                    {**payload, "post_url": "https://www.tiktok.com.example.test/@fixture/video/123456789"},
                    {**payload, "views": True},
                    {**payload, "youtube_engaged_views": 1},
                ):
                    self.assertNotEqual(owner.req("POST", observations, rejected)[0], 200)
                self.assertFalse(ledger.exists(), "Unverified claims must not initialize a ledger")
                status, unknown, _ = owner.req("POST", observations, payload)
                self.assertEqual(status, 200, unknown)
                self.assertEqual(unknown["post_url"], payload["post_url"].split("?")[0])
                self.assertIsNone(unknown["views"])
                self.assertTrue(unknown["owner_reported"])
                self.assertFalse(unknown["platform_api_verified"])
                self.assertFalse(unknown["revenue_verified"])
                self.assertNotEqual(owner.req("POST", observations, {**payload, "views": 10})[0], 200)
                status, zero, _ = owner.req("POST", observations, {**payload, "date": today.isoformat(), "views": 0})
                self.assertEqual(status, 200, zero)
                self.assertIs(type(zero["views"]), int)
                self.assertEqual(zero["views"], 0)
                self.assertEqual(owner.req("GET", observations)[1]["observations"], [zero, unknown])
                path.write_bytes(poisoned)
                self.assertNotEqual(owner.req("POST", observations, {**payload,
                    "post_url": "https://www.tiktok.com/@fixture/video/9999999999999999999"})[0], 200)
                self.assertEqual(owner.req("GET", observations)[1]["observations"], [zero, unknown])
                path.write_bytes(intact)
            self.assertEqual(owner.req("GET", endpoint)[1]["editions"][0]["edition_id"], edition["edition_id"])
            self.assertEqual(owner.req("GET", edition["preview_url"], range_header="bytes=0-31")[2]["Content-Range"],
                             "bytes 0-31/" + str(len(intact)))
            self.assertEqual(owner.req("GET", edition["source_url"], range_header="bytes=0-31")[2]["Content-Range"],
                             "bytes 0-31/" + str(source.stat().st_size))

            self.assertEqual(owner.req("GET", edition["preview_url"], cookie=False)[0], 401)
            for link, expected_sha, filename in (
                (edition["preview_url"], variant["video_sha"], edition["download_filename"]),
                (edition["source_url"], job["video_sha"], "ban-dung-goc.mp4"),
            ):
                conn = http.client.HTTPConnection("127.0.0.1", owner.server.server_port, timeout=8)
                try:
                    conn.request("GET", link, headers={"Host": owner.host, "Cookie": owner.cookie})
                    response = conn.getresponse()
                    self.assertEqual(response.status, 200)
                    self.assertEqual(response.getheader("Content-Disposition"), f'inline; filename="{filename}"')
                    self.assertEqual(hashlib.sha256(response.read()).hexdigest(), expected_sha)
                finally:
                    conn.close()

            with (patch.object(youtube_private, "_outside_repo", return_value=owner.root/"unused.json"),
                  patch.object(youtube_private, "_authorize") as auth, patch.object(youtube_private, "_dispatch") as send,
                  patch.object(publishing, "_transition") as transition):
                with self.assertRaisesRegex(publishing.PublishingError, "Invalid release ID"):
                    youtube_private.upload_private(edition["edition_id"], variant["video_sha"],
                                                   client_secrets_path="unused.json", confirmed=True)
                auth.assert_not_called()
                send.assert_not_called()
                transition.assert_not_called()
            path.write_bytes(poisoned)
            self.assertEqual(owner.req("GET", edition["preview_url"])[0], 404)
            self.assertEqual(owner.req("GET", endpoint+"/"+edition["edition_id"])[0], 404)
            self.assertEqual(hashlib.sha256(source.read_bytes()).hexdigest(), job["video_sha"])
            self.assertEqual(hashlib.sha256(record.read_bytes()).hexdigest(), job["receipt_sha"])
