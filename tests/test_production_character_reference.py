"""Opt-in production references pin immutable bytes and preserve legacy requests."""
import hashlib
import unittest
from unittest.mock import patch

from agentforge.features.film_studio import character_references as refs, draft_pipeline as draft, draft_timeline


class ProductionCharacterReferenceTests(unittest.TestCase):
    def test_pin_and_load_exact_revision(self):
        ident = "a"*32
        digest = hashlib.sha256(b"portrait").hexdigest()
        inventory = {"latest_revision": 3, "packs": [{"revision": 3, "images": [
            {"role": "primary", "sha256": digest}, {"role": "rear", "sha256": "b"*64}]}]}
        with patch.object(refs, "list_packs", return_value=inventory):
            pin = refs.production_pin(ident, 3)
            with self.assertRaises(ValueError):
                refs.production_pin(ident, 2)
        self.assertEqual(pin, {"character_id": ident, "revision": 3, "images": [{"role": "primary", "sha256": digest}]})
        with patch.object(refs, "image_bytes", return_value=(b"portrait", "image/png")) as read:
            self.assertEqual(refs.production_images(pin), ((b"portrait", "image/png"),))
            read.assert_called_once_with(ident, 3, "primary")
            read.return_value = (b"changed", "image/png")
            with self.assertRaises(ValueError):
                refs.production_images(pin)

    def test_reference_only_for_selected_shot_and_capable_image_route(self):
        pin = {"character_id": "a"*32, "revision": 1, "images": [{"role": "primary", "sha256": "b"*64}]}
        scene = {"character_ids": [pin["character_id"]]}
        job = {"character_reference": pin, "board": {"scenes": [scene]}}
        self.assertEqual(draft._reference_for_shot(job, scene), pin)
        self.assertIsNone(draft._reference_for_shot(job, {"character_ids": []}))
        self.assertIsNone(draft._reference_for_shot({}, scene))
        with self.assertRaises(ValueError):
            draft._validate_character_reference(job, None)
        with (patch.object(draft.studio_runtime, "image_adapter") as adapter,
              patch.object(refs, "production_images") as load):
            adapter.return_value.output_limits.return_value = {}
            with self.assertRaises(ValueError):
                draft._validate_character_reference(job, {"id": "fixture"})
            load.assert_not_called()
            adapter.return_value.output_limits.return_value = {"reference_probe_max_images": 2}
            draft._validate_character_reference(job, {"id": "fixture"})
            load.assert_called_once_with(pin)
            job["production_plan"] = {"method": "cloud"}
            with self.assertRaises(ValueError):
                draft._validate_character_reference(job, {"id": "fixture"})

    def test_reference_manifest_changes_approval_digest_only_when_present(self):
        job = {"storyboard_version": 1, "brief": {"seconds": 4, "ratio": "16:9"},
               "board": {"title": "Cat", "continuity": "Room", "scenes": []}}
        old = draft_timeline.digest(job)
        job["character_reference"] = {"character_id": "a"*32, "revision": 1, "images": []}
        self.assertNotEqual(draft_timeline.digest(job), old)
        job.pop("character_reference")
        self.assertEqual(draft_timeline.digest(job), old)


if __name__ == "__main__":
    unittest.main()
