import http.client
import json
from unittest.mock import patch

from agentforge.features.film_studio import film_sequence, production
from tests.owner_http_fixture import OwnerHttpFixture


class FilmSequenceHttpTests(OwnerHttpFixture):
    def test_inspection_requires_owner_and_cannot_render(self):
        path = "/api/film/sequences/demo/chapter-one/chapter-two"
        with (patch.object(film_sequence, "build", return_value={"master_output": "NOT_RENDERED", "sequence_sha256": "a"*64, "runtime_seconds": 122.5}) as build,
              patch.object(film_sequence, "render") as render):
            self.assertEqual(self.req("GET", path)[0], 401)
            build.assert_not_called()
            self.login()
            status, body, _ = self.req("GET", path)
            self.assertEqual(status, 200)
            self.assertEqual(body["master_output"], "NOT_RENDERED")
            self.assertFalse(body["can_render"])
            build.assert_called_once_with("demo", ["chapter-one", "chapter-two"])
            self.assertNotEqual(self.req("POST", path)[0], 200)
            render.assert_not_called()

    def test_invalid_order_and_missing_segments_return_same_safe_error(self):
        self.login()
        for error in (ValueError("order"), FileNotFoundError("private folder")):
            with patch.object(film_sequence, "build", side_effect=error):
                status, body, _ = self.req("GET", "/api/film/sequences/demo/second/first")
                self.assertEqual(status, 400)
                self.assertEqual(body["error"], "film_sequence_inputs_invalid")
                self.assertNotIn("private folder", str(body))

    def test_export_consumes_exact_inspection_after_csrf_and_consent(self):
        self.login()
        sha = "a" * 64
        path = "/api/film/sequences/render"
        inspection = "/api/film/sequences/demo/chapter-one/chapter-two"
        payload = {"film_slug": "demo", "episodes": ["chapter-one", "chapter-two"],
                   "sequence_sha256": sha, "ack": "ASSEMBLE_LOCAL_SEQUENCE"}
        with (patch.object(film_sequence, "build", return_value={
                "sequence_sha256": sha, "runtime_seconds": 122.5,
              }),
              patch.object(film_sequence, "render", return_value={"published": False}) as render):
            self.assertEqual(self.req("POST", path, payload)[0], 400)
            self.server.allow_external_actions = True
            self.assertEqual(self.req("POST", path, payload)[0], 400)
            self.assertTrue(self.req("GET", inspection)[1]["can_render"])
            self.assertEqual(self.req("POST", path, payload, csrf=False)[0], 403)
            self.assertEqual(self.req("POST", path, {**payload, "ack": "NO"})[0], 400)
            self.assertEqual(self.req("POST", path, {**payload, "episodes": ["chapter-two", "chapter-one"]})[0], 400)
            self.assertEqual(self.req("POST", path, {**payload, "sequence_sha256": "b"*64})[0], 400)
            render.assert_not_called()
            self.assertEqual(self.req("POST", path, payload)[0], 200)
            render.assert_called_once_with("demo", ["chapter-one", "chapter-two"], sha, confirmed=True)
            self.assertEqual(self.req("POST", path, payload)[0], 400)
            render.assert_called_once()

    def test_out_of_range_inspection_does_not_offer_render(self):
        self.login()
        self.server.allow_external_actions = True
        with patch.object(film_sequence, "build", return_value={
                "sequence_sha256": "a"*64, "runtime_seconds": 181,
        }):
            self.assertFalse(self.req("GET", "/api/film/sequences/demo/chapter-one/chapter-two")[1]["can_render"])

    def test_preview_serves_authenticated_ranges_and_rejects_changed_artifacts(self):
        film = "demo"
        seq = {"format": film_sequence.FORMAT, "film_slug": film, "total_frames": 1470}
        sha = production._digest(seq)
        seq["sequence_sha256"] = sha
        path = f"/api/film/sequence-master/{film}/{sha}/preview"
        with patch.object(production, "FILMS", self.root):
            directory = film_sequence.master_folder(film, sha)
            directory.mkdir(parents=True)
            video, captions = directory / "master.mp4", directory / "captions.srt"
            clip = b"fixture-verified-read" * 100
            video.write_bytes(clip)
            captions.write_text("captions", encoding="utf-8")
            body = {"format": film_sequence.RENDER_FORMAT, "sequence": seq,
                    "video_sha256": production._file_hash(video), "caption_sha256": production._file_hash(captions),
                    "technical": {"full_decode_pass": True, "frames_decoded": 1470}}
            receipt = directory / "render-receipt.json"
            receipt.write_text(json.dumps({**body, "receipt_sha256": production._digest(body)}), encoding="utf-8")
            self.assertEqual(self.req("GET", path)[0], 401)
            self.login()
            conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=8)
            try:
                conn.request("GET", path, headers={"Cookie": self.cookie, "Range": "bytes=5-15"})
                response = conn.getresponse()
                self.assertEqual(response.status, 206)
                self.assertEqual(response.getheader("Content-Type"), "video/mp4")
                self.assertEqual(response.getheader("Cache-Control"), "no-store")
                self.assertEqual(response.read(), clip[5:16])
            finally:
                conn.close()
            with patch.object(film_sequence, "build", return_value={**seq, "runtime_seconds": 122.5}):
                self.server.allow_external_actions = True
                status, listing, _ = self.req("GET", "/api/film/sequences/demo/first/second")
                self.assertEqual(status, 200)
                self.assertTrue(listing["master_available"])
                self.assertFalse(listing["can_render"])
            captions.write_text("changed", encoding="utf-8")
            self.assertEqual(self.req("GET", path)[0], 404)
            captions.write_text("captions", encoding="utf-8")
            video.write_bytes(b"x" + clip[1:])
            self.assertEqual(self.req("GET", path)[0], 404)
            self.assertEqual(self.req("GET", path.replace(sha, "not-a-sha"))[0], 404)
