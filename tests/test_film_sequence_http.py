from unittest.mock import patch

from agentforge.features.film_studio import film_sequence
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
