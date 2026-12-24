"""Local-only raw intake through the real authenticated server and FFmpeg."""
import hashlib
import http.client
import json
import os
import time
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from agentforge import ops_control
from agentforge.api.routes import owner_mp4_intake as intake
from agentforge.features.film_studio import draft_pipeline, owner_mp4, publishing
from agentforge.features.media import render
from tests.owner_http_fixture import OwnerHttpFixture

BASE = intake.BASE
SHELF = BASE.removesuffix("/import")


class OwnerMP4IntakeTests(OwnerHttpFixture):
    def setUp(self):
        super().setUp()
        for target, name, value in [(draft_pipeline, "WORKSPACE_DIR", self.root / "workspace"),
                                    (publishing, "DB", self.root / "publishing.sqlite3"),
                                    (ops_control, "STATE_FILE", self.root / "ops.json")]:
            scope = patch.object(target, name, value)
            scope.start()
            self.addCleanup(scope.stop)
        self.server.allow_external_actions = True  # Explicitly opt in to running local test FFmpeg.
        self.login()
        self.addCleanup(lambda: self.req("POST", "/api/logout"))

    def raw(self, body=b"", *, length=None, path=BASE, method="POST", headers=(), owner=True, csrf=True, limit=4):
        client = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=limit)
        try:
            client.putrequest(method, path)
            if method == "POST":
                if not any(key == "Origin" for key, _ in headers):
                    client.putheader("Origin", "http://" + self.host)
                if not any(key == "Content-Type" for key, _ in headers):
                    client.putheader("Content-Type", "video/mp4")
                if length is not False:
                    client.putheader("Content-Length", len(body) if length is None else length)
            if owner:
                client.putheader("Cookie", self.cookie)
            if csrf:
                client.putheader("X-CSRF-Token", self.csrf)
            for key, value in headers:
                client.putheader(key, value)
            client.endheaders(body or None)
            response = client.getresponse()
            out = response.read()
            meta = dict(response.getheaders())
            if meta.get("Content-Type") == "application/json":
                out = json.loads(out)
            return response.status, out, meta
        finally:
            client.close()

    def fixture(self, *, name="view", dims="180x320", audio=True):
        if not all(render.find_media_tool(tool) for tool in ("ffmpeg", "ffprobe")):
            self.skipTest("FFmpeg/ffprobe unavailable")
        path = self.root / (name + ".mp4")
        args = [render._ffmpeg(), "-v", "error", "-f", "lavfi", "-i", f"testsrc2=s={dims}:r=24:d=1"]
        if audio:
            args += ["-f", "lavfi", "-i", "sine=frequency=330:sample_rate=44100:duration=1",
                     "-c:a", "aac"]
        render._run_process([*args, "-c:v", "libx264", "-threads", "1", "-movflags", "+faststart",
                             str(path)], cwd=self.root, timeout=10)
        return path.read_bytes()

    def test_auth_length_origin_and_deadline_fail_before_decode(self):
        with patch.object(owner_mp4, "probe", side_effect=AssertionError("Must not probe")):
            deferred = {"length": 4500, "limit": 1}
            self.assertEqual(self.raw(owner=False, **deferred)[0], 401)
            self.assertEqual(self.raw(csrf=False, **deferred)[0], 403)
            self.assertEqual(self.raw(headers=(("Origin", "https://other.invalid"),), **deferred)[0], 403)
            self.assertEqual(self.raw(length=owner_mp4.MAX_BYTES+1)[0], 413)
            self.assertEqual(self.raw(length=False)[0], 400)
            self.assertEqual(self.raw(length=1024, headers=(("Content-Length", "1024"),))[0], 400)
            self.assertEqual(self.raw(length=1024, headers=(("Transfer-Encoding", "chunked"),))[0], 400)
            self.assertEqual(self.raw(length=1024, headers=(("Content-Type", "application/json"),))[0], 400)
            with patch.object(intake, "BODY_SECONDS", 0.18), patch.object(intake, "IDLE_SECONDS", 0.12):
                self.assertEqual(self.raw(length=1024, limit=2)[0], 408)
        self.assertEqual(list(owner_mp4.temp_root().iterdir()), [])
        self.assertEqual(self.req("GET", BASE)[1], {"stage": None})
        self.assertEqual(self.req("GET", SHELF)[1], {"editions": []})

    def test_tools_and_ops_guards_reject_unread_body_and_pause_mid_receive(self):
        with patch.object(owner_mp4, "probe", side_effect=AssertionError("Must not probe")) as probe:
            # Content-Length promises bytes we never send. Denials must return without waiting.
            self.server.allow_external_actions = False
            status, body, _ = self.raw(length=2048, limit=1)
            self.assertEqual((status, body["error"]), (403, "external_tools_disabled"))
            self.assertIn("--allow-external-tools", body["message"])
            self.server.allow_external_actions = True
            ops_control.set_mode("PAUSED", confirm=True)
            status, body, _ = self.raw(length=2048, limit=1)
            self.assertEqual((status, body["error"]), (423, "operations_paused"))
            ops_control.set_mode("ACTIVE", confirm=True)
            client = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=4)
            try:
                client.putrequest("POST", BASE)
                for key, value in {"Origin": "http://" + self.host, "Content-Type": "video/mp4",
                                   "Content-Length": "2048", "Cookie": self.cookie,
                                   "X-CSRF-Token": self.csrf}.items():
                    client.putheader(key, value)
                client.endheaders(b"0"*64)
                deadline = time.monotonic() + 1
                while not intake._SLOT.locked() and time.monotonic() < deadline:
                    time.sleep(0.01)
                self.assertTrue(intake._SLOT.locked(), "Expected a live body read before pausing")
                ops_control.set_mode("PAUSED", confirm=True)
                client.send(b"0"*(2048-64))
                response = client.getresponse()
                self.assertEqual(response.status, 423)
                self.assertEqual(json.loads(response.read())["error"], "operations_paused")
            finally:
                client.close()
            probe.assert_not_called()
        self.assertEqual(list(owner_mp4.temp_root().iterdir()), [])
        self.assertEqual(self.req("GET", BASE)[1], {"stage": None})
        ops_control.set_mode("ACTIVE", confirm=True)
        clip = self.fixture()
        real_run = owner_mp4.subprocess.run

        def pause_after_probe(*args, **kwargs):
            result = real_run(*args, **kwargs)
            ops_control.set_mode("PAUSED", confirm=True)
            return result

        with patch.object(owner_mp4.subprocess, "run", side_effect=pause_after_probe) as launched:
            self.assertEqual(self.raw(clip)[0], 423)
            self.assertEqual(launched.call_count, 1)  # ffprobe ran; FFmpeg decode never started.
        self.assertEqual(list(owner_mp4.temp_root().iterdir()), [])
        ops_control.set_mode("ACTIVE", confirm=True)
        code, stage, _ = self.raw(clip)
        self.assertEqual(code, 200, stage)
        ops_control.set_mode("PAUSED", confirm=True)
        self.assertEqual(self.req("GET", BASE)[1], {"stage": stage})
        self.assertEqual(self.raw(path=stage["preview_url"], method="GET", headers=(("Range", "bytes=0-9"),))[0], 206)
        self.assertEqual(self.req("GET", SHELF)[1], {"editions": []})
        self.assertEqual(self.req("POST", BASE+"/discard", {"stage_id":stage["stage_id"]})[0], 200)

    def test_preview_sha_required_observations_preserved_after_tamper(self):
        clip = self.fixture()
        sha = hashlib.sha256(clip).hexdigest()
        code, stage, _ = self.raw(clip)
        self.assertEqual(code, 200, stage)
        self.assertEqual((stage["video_sha"], stage["width"], stage["height"], stage["frames"],
                          stage["audio_track_present"]), (sha, 180, 320, 24, True))
        self.assertEqual(self.req("GET", SHELF)[1], {"editions": []})
        self.assertEqual(list(owner_mp4.temp_root().iterdir()), [])
        confirm = {"stage_id": stage["stage_id"], "video_sha": sha, "title": "Bắp quay thật",
                   "owner_watched": True, "rights_attested": True}
        self.assertEqual(self.req("POST", BASE+"/confirm", confirm)[0], 400)
        # A second session cannot discover or play this one RAM stage and cannot queue another body.
        original = self.cookie, self.csrf
        self.login()
        self.assertEqual(self.req("GET", BASE)[1], {"stage": None})
        self.assertEqual(self.raw(path=stage["preview_url"], method="GET")[0], 404)
        self.assertEqual(self.raw(length=1030, limit=1)[0], 409)
        self.cookie, self.csrf = original
        self.assertEqual(self.raw(path=stage["preview_url"], method="GET", owner=False)[0], 401)
        code, part, h = self.raw(path=stage["preview_url"], method="GET", headers=(("Range", "bytes=4-31"),))
        self.assertEqual((code, part, h["Content-Range"]), (206, clip[4:32], f"bytes 4-31/{len(clip)}"))
        for body in [dict(confirm, rights_attested=False), dict(confirm, owner_watched=False),
                     dict(confirm, video_sha="f"*64), dict(confirm, title="../Bắp\n")]:
            self.assertEqual(self.req("POST", BASE+"/confirm", body)[0], 400)
        self.assertEqual(self.req("POST", BASE+"/confirm", confirm, csrf=False)[0], 403)
        code, edition, _ = self.req("POST", BASE+"/confirm", confirm)
        self.assertEqual(code, 200, edition)
        self.assertEqual(self.raw(path=stage["preview_url"], method="GET")[0], 404)
        self.assertEqual(self.req("POST", BASE+"/confirm", confirm)[0], 400)
        ident = edition["edition_id"]
        self.assertEqual(edition["source_kind"], "owner_mp4")
        self.assertNotIn("draft_id", edition)
        self.assertIsNone(edition["source_url"])
        self.assertIsNone(edition["burn_captions"])
        self.assertEqual(edition["video_sha"], sha)
        self.assertEqual(edition["download_filename"], "clip-doc-"+sha[:16]+".mp4")
        self.assertEqual(self.req("GET", SHELF+"/"+ident+"/source")[0], 404)
        self.assertEqual(self.raw(path=edition["preview_url"], method="GET")[:2], (200, clip))

        # Existing local observation contract, not a new release/analytics action.
        observations = SHELF+"/"+ident+"/observations"
        today = datetime.now(timezone.utc).date()
        observation = {"ack": "RECORD_OWNER_PORTRAIT_OBSERVATION", "owner_observed": True,
            "video_sha": sha, "platform": "youtube", "post_url": "https://youtu.be/A9lB-MC_2D3",
            "date": (today-timedelta(days=1)).isoformat(), "views": 0,
            "youtube_engaged_views": 0, "youtube_stayed_to_watch_pct": 53.25}
        self.assertEqual(self.req("POST", observations, observation)[0], 400)
        self.assertEqual(self.req("GET", SHELF+"/"+ident)[:2], (200, edition))
        code, observed, _ = self.req("POST", observations, observation)
        self.assertEqual(code, 200, observed)
        self.assertEqual(observed["views"], 0)
        self.assertEqual(observed["youtube_engaged_views"], 0)
        self.assertEqual(observed["youtube_stayed_to_watch_pct"], 53.25)
        mp4 = owner_mp4._target(ident) / "clip.mp4"
        mp4.write_bytes(clip[:-1]+bytes([clip[-1]^1]))  # Same-size substitution.
        self.assertEqual(self.raw(path=edition["preview_url"], method="GET")[0], 404)
        self.assertEqual(self.req("POST", observations, dict(observation, date=today.isoformat()))[0], 400)
        self.assertEqual(self.req("GET", observations)[1]["observations"], [observed])

    def test_invalid_media_and_expiry_do_not_keep_partial_clips(self):
        landscape = self.fixture(name="not-portrait", dims="320x180", audio=False)
        clip = self.fixture(name="portrait", audio=False)
        for invalid in (landscape, b"fake"*400, clip[:-4000]):
            self.assertEqual(self.raw(invalid)[0], 400)
            self.assertEqual(list(owner_mp4.temp_root().iterdir()), [])
        with patch.object(intake, "STAGE_SECONDS", 0.04):
            code, stage, _ = self.raw(clip)
        self.assertEqual(code, 200, stage)
        time.sleep(0.08)
        self.assertEqual(self.req("GET", BASE)[1], {"stage": None})
        self.assertEqual(self.raw(path=stage["preview_url"], method="GET")[0], 404)
        code, stage, _ = self.raw(clip)
        self.assertEqual(code, 200, stage)
        self.assertFalse(stage["audio_track_present"])
        self.assertEqual(self.req("POST", BASE+"/discard", {"stage_id":stage["stage_id"]})[0], 200)
        self.assertEqual(self.req("GET", BASE)[1], {"stage": None})
        self.assertEqual(self.req("GET", SHELF)[1], {"editions": []})

    def test_restart_reaps_only_old_managed_probes(self):
        root = owner_mp4.temp_root()
        old, other, live = [root / name for name in (".probe-1abcdefg", "something-else", ".probe-2abcdefg")]
        for item in (old, other, live):
            item.mkdir()
            (item/"input.mp4").write_bytes(b"fixture")
        previous = time.time() - 360
        for item in (old, other):
            os.utime(item, (previous, previous))
        owner_mp4.cleanup_temporary()
        self.assertFalse(old.exists())
        self.assertTrue(other.exists())
        self.assertTrue(live.exists())
