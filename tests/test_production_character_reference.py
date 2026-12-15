"""Opt-in production references pin immutable bytes and preserve legacy requests."""
import hashlib
import io
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path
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

    def test_angle_pack_excludes_collage_and_uses_only_a_clear_view(self):
        ident = "a"*32
        by_role = {role: {"role": role, "sha256": hashlib.sha256(role.encode()).hexdigest()}
                   for role in ("primary", "full_body", "left", "rear", "sheet")}
        with patch.object(refs, "list_packs", return_value={"latest_revision": 1,
                          "packs": [{"images": list(by_role.values())}]}):
            pin = refs.production_pin(ident, 1, mode="angle")
            self.assertNotIn(by_role["sheet"], pin["images"])
            self.assertEqual(refs.production_pin(ident, 1, mode="sheet")["images"], [by_role["sheet"]])
        for camera, expected in (("Low camera, left profile, full body", "left"),
                                 ("Góc nghiêng trái", "left"), ("rear view", "rear"),
                                 ("right profile", "primary"), ("left profile to right profile", "primary"),
                                 ("Track left at floor level", "primary"), ("full-body shot", "full_body")):
            with self.subTest(camera=camera):
                self.assertEqual(refs.angle_image(pin, camera, None), by_role[expected])
        self.assertEqual(refs.angle_image(pin, "left profile", "rear"), by_role["rear"])
        with self.assertRaises(ValueError):
            refs.angle_image(pin, "", "sheet")

    def test_angle_edit_pins_one_image_and_preserves_unrelated_asset(self):
        ident = "a"*32
        images = [{"role": role, "sha256": hashlib.sha256(role.encode()).hexdigest()}
                  for role in ("primary", "left", "rear")]
        pin = {"character_id": ident, "revision": 1, "mode": "angle", "images": images}
        other_id = "b"*32
        scene = {"character_ids": [ident, other_id], "description": "Bắp turns", "image_prompt": "Cat turns",
                 "creative_camera": "left profile", "asset": "shot-asset", "job_id": "shot-job", "attempts": 1}
        other = {"character_ids": [other_id], "description": "Other cat", "asset": "other-asset"}
        job = {"storyboard_version": 1, "video_sha": None, "deferred_media_binding": True,
               "brief": {"seconds": 6, "ratio": "16:9"}, "cast": {},
               "board": {"title": "Cat", "continuity": "Room", "scenes": [scene, other]},
               "character_reference": pin}
        draft._stamp_storyboard(job)
        old_sha = job["storyboard_sha"]
        self.assertEqual(draft._reference_for_shot(job, scene)["images"], [images[1]])
        self.assertIsNone(draft._reference_for_shot(job, other))
        with (patch.object(draft.studio_runtime, "image_adapter") as adapter,
              patch.object(refs, "production_images") as load):
            adapter.return_value.output_limits.return_value = {"reference_probe_max_images": 1}
            draft._validate_character_reference(job, {"id": "fixture"})
            load.assert_called_once_with({**pin, "images": [images[1]]})
        fields = {"sha256": old_sha, "index": 0, "description": scene["description"],
                  "image_prompt": scene["image_prompt"], "motion_prompt": scene["motion_prompt"]}
        with patch.object(draft, "_save") as save:
            with self.assertRaises(ValueError):
                draft._storyboard_action(job, "storyboard-edit", {**fields, "reference_override": "sheet"})
            save.assert_not_called()
            draft._storyboard_action(job, "storyboard-edit", {**fields, "reference_override": "rear"})
            self.assertNotEqual(job["storyboard_sha"], old_sha)
            self.assertEqual(job["storyboard_history"][0]["storyboard"]["scenes"][0]["reference_image"], images[1])
            self.assertIsNone(scene["asset"])
            self.assertIsNone(scene["job_id"])
            self.assertEqual(other["asset"], "other-asset")
            self.assertEqual(draft._reference_for_shot(job, scene)["images"], [images[2]])
            fields["sha256"] = job["storyboard_sha"]
            draft._storyboard_action(job, "storyboard-edit", {**fields, "reference_override": None})
            self.assertEqual(scene["reference_image"], images[1])
            self.assertNotIn("reference_override", scene)
            fields["sha256"] = job["storyboard_sha"]
            scene["asset"] = "verified"
            scene["job_id"] = "same-image-job"
            result = draft._storyboard_action(job, "storyboard-edit", {
                **fields, "action_check": " Điện thoại chỉ trượt sau khi Bắp chạm. "})
            self.assertEqual(scene["action_check"], "Điện thoại chỉ trượt sau khi Bắp chạm.")
            self.assertNotEqual(result["storyboard_sha"], fields["sha256"])
            self.assertEqual(scene["asset"], "verified")
            self.assertEqual(scene["job_id"], "same-image-job")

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

    def test_image_execution_passes_approved_bytes_and_reuses_receipt(self):
        ident = "a"*32
        digest = hashlib.sha256(b"portrait").hexdigest()
        chosen = {"role": "left", "sha256": digest}
        pin = {"character_id": ident, "revision": 1, "mode": "angle",
               "images": [{"role": "primary", "sha256": "f"*64}, chosen]}
        scene = {"character_ids": [ident], "reference_image": chosen, "asset": None, "job_id": None, "attempts": 0,
                 "image_prompt": "Cat on floor"}
        job = {"id": "c"*32, "brief": {"ratio": "16:9", "mode": "motion"},
               "board": {"continuity": "Room", "scenes": [scene]}, "character_reference": pin,
               "cast": {ident: {"name": "Cat", "appearance": "Orange tabby"}}}
        profile = {"id": "fixture"}
        image_bytes = b"generated-image"
        output_sha = hashlib.sha256(image_bytes).hexdigest()

        @contextmanager
        def open_image(_):
            yield io.BytesIO(image_bytes), output_sha

        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / "shot.png"
            with (patch.object(draft, "_scene_path", return_value=target),
                  patch.object(draft, "ensure_local_root", side_effect=lambda p: p),
                  patch.object(draft, "_save"),
                  patch.object(draft.model_hub, "is_cloud", return_value=True),
                  patch.object(draft.model_hub, "cloud_call_limit", return_value=10),
                  patch.object(refs, "production_images", return_value=((b"portrait", "image/png"),)),
                  patch.object(draft.studio_runtime, "image_adapter") as adapter,
                  patch.object(draft.visual_jobs, "runtime_details", return_value={
                      "reference_character": ident+":1", "reference_sha256": [digest]}),
                  patch.object(draft.visual_jobs, "open_image_for_job", side_effect=open_image)):
                generate = adapter.return_value.generate
                generate.return_value = {"status": "ASSET_READY"}
                draft._image(job, 0, scene, 1, profile)
                request = generate.call_args.args[1]
                self.assertEqual(request.reference_images, ((b"portrait", "image/png"),))
                self.assertEqual(request.reference_key, ident+":1")
                self.assertEqual(job["cloud_calls"], 1)
                self.assertEqual(scene["asset"], output_sha)
                self.assertEqual(target.read_bytes(), image_bytes)
                draft._image(job, 0, scene, 1, profile)
                generate.assert_called_once()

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
