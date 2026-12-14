from unittest.mock import patch

from agentforge.features.film_studio import film_sequence
from tests.owner_http_fixture import OwnerHttpFixture


class FilmSequenceHttpTests(OwnerHttpFixture):
    def test_inspection_requires_owner_and_cannot_render(self):
        path = "/api/film/sequences/demo/chapter-one/chapter-two"
        with (patch.object(film_sequence, "build", return_value={"master_output": "NOT_RENDERED"}) as build,
              patch.object(film_sequence, "render") as render):
            self.assertEqual(self.req("GET", path)[0], 401)
            build.assert_not_called()
            self.login()
            status, body, _ = self.req("GET", path)
            self.assertEqual(status, 200)
            self.assertEqual(body["master_output"], "NOT_RENDERED")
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
