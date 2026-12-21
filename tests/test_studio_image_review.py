"""Local fixture proofs that unreviewed images never reach the motion worker."""
import base64
from contextlib import nullcontext
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import MagicMock, patch

from agentforge.features.film_studio import draft_pipeline as draft
from agentforge.features.film_studio import draft_motion, draft_timeline
from tests import owner_http_fixture

ID = "a" * 32
WORKFLOW = "fixture-workflow"
FIXTURE = b"fixture image bytes"
IMPORT_IMAGE = draft._image


class ImageReviewTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(draft, "DB", self.root / "draft.sqlite3"))
        self.enterContext(patch.object(draft, "WORKSPACE_DIR", self.root))
        self.enterContext(patch.object(draft, "_dispatch"))
        self.enterContext(patch.object(draft.ops_control, "require_active"))
        self.enterContext(patch.object(draft, "_require_current_planner"))
        self.enterContext(patch.object(draft, "_validate_creative_frames"))
        self.enterContext(patch.object(draft, "_validate_character_reference"))
        self.enterContext(patch.object(draft, "_measured", side_effect=lambda *a, **k: nullcontext()))
        self.enterContext(patch.object(draft.draft_continuity, "validate"))
        self.motion = MagicMock()
        self.motion.bind.side_effect = lambda profile: profile
        def fixture_motion(scene, index, prepared, profile, save, cancelled, **kwargs):
            scene["motion_sha"] = str(index + 1) * 64
            save()
        self.motion.run_shot.side_effect = fixture_motion
        self.motion.prepare.return_value = (None, None, None, WORKFLOW)
        self.enterContext(patch.object(draft, "_resolve_job_motion", return_value=(self.motion, {"workflow_sha": WORKFLOW, "encoder_path_sha": None, "output": {"fps": 24, "max_frames": 120, "resolution": [1280, 720]}})))
        self.studio_bindings = self.enterContext(patch.object(draft, "_studio_bindings", return_value=(1, {
            "image.generate": {"provider": "agnes", "model": "fixture-image"},
            "film.motion": {"provider": "bigmodel", "model": "fixture-motion"},
        }, 1)))
        self.render = self.enterContext(patch.object(draft, "_render", return_value="verified fixture"))
        self.gen = self.enterContext(patch.object(draft, "_image", side_effect=self.generate_fixture))

    def generate_fixture(self, job, index, scene, *_):
        if scene["asset"]:
            draft.image(job, index)
        else:
            path = draft._scene_path(job, index)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(FIXTURE + bytes([index]))
            scene["asset"] = draft._sha(path.read_bytes())

    def make_job(self, *, enabled=True):
        shots = [{"shot_id": str(i)*32, "description": "Bắp quay đầu", "image_prompt": "Bắp và túi xanh",
                  "motion_prompt": "Bắp quay nhanh", "asset": None, "job_id": None, "attempts": 0,
                  "frames": 48, "seconds": 2, "character_ids": [], "audio": ""}
                 for i in (1, 2)]
        job = {"id": ID, "storyboard_version": 1, "status": "RUNNING", "stage": "QUEUED", "video_sha": None,
               "brief": {"mode": "motion", "ratio": "16:9", "idea": "Bắp nghe túi snack", "seconds": 4,
                         **({"review_images": True} if enabled else {})},
               "board": {"title": "Bắp", "continuity": "Cùng phòng khách", "scenes": shots}}
        job["storyboard_sha"] = job["approved_storyboard_sha"] = draft_timeline.digest(job)
        draft._save(job)
        return job

    def test_motion_waits_for_exact_current_images_then_reuses_them(self):
        job = self.make_job()
        draft._work(job, nullcontext())
        waiting = draft._read(ID)
        self.assertEqual(waiting["status"], "IMAGE_REVIEW", waiting.get("error"))
        self.assertEqual(waiting["image_review_shots"], [0, 1])
        self.assertFalse(draft.jobs_pending())
        self.motion.prepare.assert_not_called()
        self.motion.run_shot.assert_not_called()
        with self.assertRaisesRegex(ValueError, "cannot be resumed"):
            draft.act(ID, "resume", {})
        with self.assertRaises(draft.StoryboardConflict):
            draft.act(ID, "images-approve", {"sha256": "b" * 64})
        path = draft._scene_path(waiting, 0)
        before = path.read_bytes()
        path.write_bytes(b"tampered")
        with self.assertRaisesRegex(ValueError, "hash mismatch"):
            draft.act(ID, "images-approve", {"sha256": waiting["image_review_sha"]})
        self.assertEqual(draft._read(ID)["status"], "IMAGE_REVIEW")
        path.write_bytes(before)
        queued = draft.act(ID, "images-approve", {"sha256": waiting["image_review_sha"]})
        self.assertEqual(queued["status"], "QUEUED")
        self.assertEqual(queued["approved_image_review_sha"], waiting["image_review_sha"])
        self.motion.prepare.assert_not_called()
        draft._work(queued, nullcontext())
        self.motion.prepare.assert_called_once()
        self.assertEqual(self.motion.run_shot.call_count, 2)
        verified = draft._read(ID)
        self.assertEqual(verified["status"], "REVIEW")
        self.assertEqual(verified["board"]["scenes"][0]["motion_origin"], {
            "provider": "bigmodel", "model": "fixture-motion", "sha256": "1"*64})
        self.assertEqual(path.read_bytes(), before)

    def test_preflight_opt_out_and_text_to_video_keep_prior_behavior(self):
        draft._work(self.make_job(enabled=False), nullcontext())
        self.assertEqual(draft._read(ID)["status"], "REVIEW")
        self.motion.prepare.reset_mock()
        self.studio_bindings.return_value[1].pop("image.generate")
        draft._work(self.make_job(), nullcontext())
        self.assertEqual(draft._read(ID)["status"], "REVIEW")
        self.motion.prepare.assert_called_once()

    def test_ltx_continuation_only_builds_and_approves_the_independent_still(self):
        self.motion.input_modes.return_value = ("image-to-video",)
        resolve = draft._resolve_job_motion.return_value[1]
        resolve["adapter"] = draft_motion.ADAPTER_ID
        self.studio_bindings.return_value[1]["film.motion"] = {"provider": "comfyui", "model": "fixture-ltx"}
        job = self.make_job()
        parent, child = job["board"]["scenes"]
        child["continuity_plan"] = {"transition": "CONTINUE", "start_state": "Bắp nhìn túi",
                                    "end_state": "Bắp quay đầu", "previous_shot_id": parent["shot_id"]}
        job["storyboard_sha"] = job["approved_storyboard_sha"] = draft_timeline.digest(job)
        draft._save(job)

        def generate_only_used_still(*args):
            if args[1] == 1:
                raise AssertionError("Unneeded LTX child still generation was dispatched")
            self.generate_fixture(*args)
        self.gen.side_effect = generate_only_used_still
        draft._work(job, nullcontext())
        waiting = draft._read(ID)
        self.assertEqual(waiting["status"], "IMAGE_REVIEW", waiting.get("error"))
        self.assertEqual(waiting["image_review_shots"], [0])
        self.assertEqual(self.gen.call_count, 1)
        self.assertIsNone(waiting["board"]["scenes"][1]["asset"])
        self.motion.run_shot.assert_not_called()
        queued = draft.act(ID, "images-approve", {"sha256": waiting["image_review_sha"]})
        draft._work(queued, nullcontext())
        verified = draft._read(ID)
        self.assertEqual(verified["status"], "REVIEW", verified.get("error"))
        self.assertIsNone(verified["board"]["scenes"][1]["asset"])
        self.assertEqual(self.motion.run_shot.call_count, 2)
        self.assertEqual(self.motion.run_shot.call_args.kwargs["previous_motion"]["motion_sha"], "1"*64)

    def test_continuation_does_not_pin_unused_still(self):
        job = self.make_job()
        scenes = job["board"]["scenes"]
        scenes[0]["asset"] = "a" * 64
        scenes[1]["continuity_plan"] = {"transition": "CONTINUE"}
        job["approved_storyboard_sha"] = draft_timeline.digest(job)
        digest, indexes = draft._image_review_receipt(job)
        self.assertEqual(indexes, [0])
        scenes[1]["asset"] = "b" * 64
        self.assertEqual(draft._image_review_receipt(job), (digest, [0]))

    def test_regenerate_one_bad_still_keeps_other_asset_but_invalidates_image_approval(self):
        job = self.make_job()
        draft._work(job, nullcontext())
        waiting = draft._read(ID)
        new = draft.act(ID, "storyboard-regenerate", {
            "sha256": waiting["storyboard_sha"], "index": 0, "scope": "image",
        })
        self.assertEqual(new["status"], "STORYBOARD_REVIEW")
        self.assertIsNone(new["board"]["scenes"][0]["asset"])
        self.assertEqual(new["board"]["scenes"][1]["asset"], waiting["board"]["scenes"][1]["asset"])
        self.assertNotIn("image_review_sha", new)
        with self.assertRaises(draft.StoryboardConflict):
            draft.act(ID, "images-approve", {"sha256": waiting["image_review_sha"]})
        self.motion.prepare.assert_not_called()

    def test_replace_local_keyframe_does_not_dispatch_or_overwrite_or_keep_old_approval(self):
        from PIL import Image, PngImagePlugin
        self.make_job()
        draft._work(draft._read(ID), nullcontext())
        waiting = draft._read(ID)
        draft._dispatch.reset_mock()
        old_path = draft._scene_path(waiting, 0)
        old_bytes = old_path.read_bytes()
        raw = io.BytesIO()
        meta = PngImagePlugin.PngInfo()
        meta.add_text("comment", "private input metadata")
        Image.new("RGB", (16, 16), (220, 80, 40)).save(raw, "PNG", pnginfo=meta)
        command = {"sha256": waiting["image_review_sha"], "index": 0,
                   "data_base64": base64.b64encode(raw.getvalue()).decode()}
        with self.assertRaises(ValueError):
            draft.act(ID, "images-replace", {**command, "data_base64": "non-image"})
        self.assertEqual(draft._read(ID), waiting)
        replaced = draft.act(ID, "images-replace", command)
        self.assertEqual(replaced["status"], "IMAGE_REVIEW")
        self.assertEqual(replaced["storyboard_sha"], waiting["storyboard_sha"])
        self.assertNotEqual(replaced["image_review_sha"], waiting["image_review_sha"])
        self.assertEqual(replaced["board"]["scenes"][1], waiting["board"]["scenes"][1])
        self.assertEqual(old_path.read_bytes(), old_bytes)
        self.assertNotEqual(draft._scene_path(replaced, 0), old_path)
        with Image.open(io.BytesIO(draft.image(replaced, 0))) as image:
            self.assertEqual(image.size, (1280, 720))
            self.assertNotIn("comment", image.info)
            self.assertEqual(image.getpixel((640, 360)), (220, 80, 40))
            self.assertEqual(image.getpixel((1, 1)), (16, 16, 16))
        self.assertEqual(replaced["board"]["scenes"][0]["owner_image_sha"],
                         replaced["board"]["scenes"][0]["asset"])
        for action, data in (("images-approve", {"sha256": waiting["image_review_sha"]}),
                             ("images-replace", command)):
            with self.assertRaises(draft.StoryboardConflict):
                draft.act(ID, action, data)
        self.motion.prepare.assert_not_called()
        self.motion.run_shot.assert_not_called()
        draft._dispatch.assert_not_called()

        from agentforge.features.film_studio import draft_motion as local, motion_comfy, motion_ltx
        approved = draft.act(ID, "images-approve", {"sha256": replaced["image_review_sha"]})
        scene = approved["board"]["scenes"][0]
        profile = dict(provider="comfyui", model=motion_ltx.CHECKPOINT, motion_encoder=str(self.root/"encoder"))
        with (patch.object(motion_comfy, "FILMS", self.root/"films"),
              patch.object(motion_comfy, "DB", self.root/"motion.db"),
              patch.object(motion_comfy.draft_resources, "require_gpu", side_effect=AssertionError("GPU boundary"))):
            approved["brief"]["scene_count"] = 2
            prepared = local.prepare(approved, draft._folder(ID), profile)
            with self.assertRaisesRegex(AssertionError, "GPU boundary"):
                local.run_shot(scene, 0, prepared, profile, lambda: None, lambda: False)
            draft._scene_path(approved, 0).write_bytes(old_bytes)
            with self.assertRaises(ValueError):
                local.run_shot(scene, 0, prepared, profile, lambda: None, lambda: False)

    def test_replace_cannot_invalidate_existing_motion_checkpoint(self):
        job = self.make_job()
        draft._work(job, nullcontext())
        waiting = draft._read(ID)
        waiting["board"]["scenes"][0]["motion_job"] = "b"*32
        draft._save(waiting)
        with self.assertRaisesRegex(ValueError, "đã có clip"):
            draft.act(ID, "images-replace", {"sha256": waiting["image_review_sha"], "index": 0,
                                             "data_base64": "unused"})
        self.assertEqual(draft._read(ID), waiting)
        self.motion.prepare.assert_not_called()

    def test_owner_can_replace_large_local_image_without_external_tools_mode(self):
        from PIL import Image, PngImagePlugin
        draft._work(self.make_job(), nullcontext())
        waiting = draft._read(ID)
        with io.BytesIO() as encoded:
            meta = PngImagePlugin.PngInfo()
            meta.add_text("comment", "local metadata " * 6000)
            Image.new("RGB", (8, 8), (20, 70, 100)).save(encoded, "PNG", pnginfo=meta)
            photo = base64.b64encode(encoded.getvalue()).decode()
        self.assertGreater(len(photo), 65536)
        client = owner_http_fixture.OwnerHttpFixture()
        client.setUp()
        self.addCleanup(client.doCleanups)
        client.login()
        status, replaced, *_ = client.req("POST", f"/api/film/drafts/{ID}/images-replace",
                                      {"sha256": waiting["image_review_sha"], "index": 0, "data_base64": photo})
        self.assertEqual(status, 200, replaced)
        self.assertEqual(replaced["status"], "IMAGE_REVIEW")
        status, reason, *_ = client.req("POST", f"/api/film/drafts/{ID}/images-approve",
                                        {"sha256": replaced["image_review_sha"]})
        self.assertEqual(status, 400, reason)
        self.assertEqual(reason["error"], "PermissionError")
        self.assertIn("external-tools mode", reason["message"])
        self.motion.prepare.assert_not_called()

    def test_model_origin_copies_only_public_model_identifiers_and_exact_asset_sha(self):
        profile = {"provider": "agnes", "model": "vendor/model:fixture", "base_url": "https://secret.example",
                   "api_key_protected": "private"}
        self.assertEqual(draft._media_origin(profile, "3"*64), {
            "provider": "agnes", "model": "vendor/model:fixture", "sha256": "3"*64})
        self.assertIsNone(draft._media_origin(profile, "unverified"))
        self.assertIsNone(draft._media_origin({**profile, "model": "bad model"}, "3"*64))

    def test_image_provenance_is_recorded_only_for_new_verified_dispatch(self):
        job = self.make_job()
        job["cast"] = {}
        scene = job["board"]["scenes"][0]
        path = draft._scene_path(job, 0)
        path.parent.mkdir(parents=True)
        digest = draft._sha(FIXTURE)
        adapter = MagicMock()
        adapter.generate.return_value = {"status": "ASSET_READY"}
        profile = {"provider": "comfyui", "model": "fixture.safetensors"}
        with (patch.object(draft.studio_runtime, "image_adapter", return_value=adapter),
              patch.object(draft.visual_jobs, "open_image_for_job",
                           side_effect=lambda _: nullcontext((io.BytesIO(FIXTURE), digest)))):
            IMPORT_IMAGE(job, 0, scene, 1, profile)
        adapter.generate.assert_called_once()
        self.assertEqual(scene["image_origin"], {
            "provider": "comfyui", "model": "fixture.safetensors", "sha256": digest})
        self.assertEqual(path.read_bytes(), FIXTURE)
        scene.pop("image_origin")
        with patch.object(draft.studio_runtime, "image_adapter", side_effect=AssertionError("No refresh")):
            IMPORT_IMAGE(job, 0, scene, 1, {**profile, "model": "new.safetensors"})
        self.assertNotIn("image_origin", scene)
