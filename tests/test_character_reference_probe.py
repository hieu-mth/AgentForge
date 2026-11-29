"""Character image probes are explicit, bounded and digest-linked."""
import base64
import unittest
from unittest.mock import patch

from agentforge.features.film_studio import character_references, media_probe, studio_agnes


class CharacterReferenceProbeTests(unittest.TestCase):
    def test_ordinary_image_request_is_unchanged(self):
        body = studio_agnes.image_payload("Cat", "16:9")
        self.assertEqual(body["extra_body"], {"response_format": "b64_json"})

    def test_reference_payload_uses_documented_data_uri_array(self):
        body = studio_agnes.image_payload("Cat", "16:9", references=((b"portrait", "image/png"), (b"body", "image/jpeg")))
        self.assertEqual(body["extra_body"]["image"], [
            "data:image/png;base64," + base64.b64encode(b"portrait").decode(),
            "data:image/jpeg;base64," + base64.b64encode(b"body").decode()])
        with self.assertRaises(ValueError):
            studio_agnes.image_payload("Cat", "16:9", references=((b"x", "text/plain"),))
        with self.assertRaises(ValueError):
            studio_agnes.image_payload("Cat", "16:9", references=((b"x", "image/png"),)*3)

    def test_reference_pack_reads_primary_and_full_body_only(self):
        ident = "a"*32
        record = {"id": ident, "reference_pack": {"revision": 3, "roles": ["primary", "full_body", "rear"]}}
        with (patch.object(character_references, "library", return_value={"characters": [record]}),
              patch.object(character_references, "image_bytes", side_effect=[(b"face", "image/png"), (b"body", "image/jpeg")]) as read):
            self.assertEqual(media_probe._character_probe_images(ident+":3"), ((b"face", "image/png"), (b"body", "image/jpeg")))
            self.assertEqual([call.args for call in read.call_args_list], [(ident, 3, "primary"), (ident, 3, "full_body")])
            with self.assertRaises(ValueError):
                media_probe._character_probe_images(ident+":2")
            self.assertEqual(read.call_count, 2)

    def test_duplicate_probe_different_reference_is_rejected(self):
        with (patch.object(media_probe.visual_jobs, "_row", return_value={"status": "SUBMITTING"}),
              patch.object(media_probe.visual_jobs, "runtime_details", return_value={
                  "probe": True, "profile_sha": media_probe._fingerprint({"provider": "agnes"}),
                  "prompt": "Cat", "reference_character": "a"*32+":1"}),
              patch.object(media_probe.model_hub, "is_cloud", return_value=True)):
            with self.assertRaisesRegex(ValueError, "another request"):
                media_probe._image_reply("b"*32, {"provider": "agnes"}, "Cat", {}, "a"*32+":2")


if __name__ == "__main__":
    unittest.main()
