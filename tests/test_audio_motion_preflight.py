"""Audio approval cannot spend a new motion attempt on a known stale WAV."""
import wave
import unittest
from contextlib import closing, nullcontext
from unittest.mock import patch

from agentforge.features.film_studio import audio_director, draft_audio, draft_motion, draft_motion_cloud, draft_pipeline as draft


class AudioMotionPreflightTests(unittest.TestCase):
    def setUp(self):
        from tests.owner_http_fixture import OwnerHttpFixture
        from tests.test_studio_image_review import ImageReviewTests

        self.fixture = ImageReviewTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.owner = OwnerHttpFixture()
        self.owner.setUp()
        self.addCleanup(self.owner.doCleanups)
        self.owner.login()
        self.owner.server.allow_external_actions = True
        self.root = self.fixture.root
        self.enterContext(patch.object(audio_director, "WORKSPACE_DIR", self.root))
        self.enterContext(patch.object(draft, "_motion_environment", return_value={}))
        self.runtime_guard = self.enterContext(patch.object(draft, "_dispatch_guard", side_effect=lambda _: nullcontext()))
        self.fixture.studio_bindings.return_value[1]["film.motion"]["provider"] = "comfyui"
        self.fixture.motion.input_modes.return_value = ("image-to-video",)
        draft._resolve_job_motion.return_value[1]["adapter"] = draft_motion.ADAPTER_ID
        self.enterContext(patch.object(draft.studio_runtime, "motion_artifacts", return_value=self.fixture.motion))
        self.posts = []
        self.collections = []
        self.file = self.root / "audio-library" / "soat.wav"
        self.file.parent.mkdir()
        self.write_wav(b"\x01\x0a\xfe\xf5")
        self.original = self.file.read_bytes()
        self.fixture.motion.run_shot.side_effect = self.fake_motion

    def write_wav(self, pattern):
        with wave.open(str(self.file), "wb") as stream:
            stream.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
            stream.writeframes(pattern * 5000)

    def fake_motion(self, scene, index, _prepared, _profile, save, _cancelled, *, dispatch_guard, **kw):
        if scene.get("motion_job") and not kw.get("retry_motion_job"):
            self.collections.append(scene["motion_job"])
        else:
            with dispatch_guard():
                self.posts.append(index)
        scene["motion_sha"] = str(index + 1)*64
        save()

    def post(self, job, action, fields):
        return self.owner.req("POST", f"/api/film/drafts/{job['id']}/{action}", fields)[:2]

    def attach(self, board):
        code, revised = self.post(board, "storyboard-audio-local", {"sha256": board["storyboard_sha"],
            "index": 0, "asset": self.file.name, "start_frame": 6})
        self.assertEqual(code, 200, revised)
        return draft._read(board["id"])

    def queue_board(self, board):
        code, queued = self.post(board, "storyboard-approve", {"sha256": board["storyboard_sha"]})
        self.assertEqual(code, 200, queued)
        return draft._read(board["id"])

    def wait_image_review(self, with_audio=True):
        job = self.fixture.make_job()
        job["board"]["scenes"][0]["audio"] = "Tiếng soạt trước khi Bắp phản ứng"
        draft._stamp_storyboard(job)
        draft._save(job)
        if with_audio:
            job = self.attach(job)
        queued = self.queue_board(job)
        draft._work(queued, nullcontext())
        waiting = draft._read(job["id"])
        self.assertEqual(waiting["status"], "IMAGE_REVIEW", waiting.get("error"))
        self.assertFalse(self.posts)
        draft._dispatch.reset_mock()
        return waiting

    def approve_images(self, waiting):
        return self.post(waiting, "images-approve", {"sha256": waiting["image_review_sha"]})

    def test_gate_b_rejects_changed_and_missing_wav_without_queuing_then_accepts_restore(self):
        waiting = self.wait_image_review()
        self.write_wav(b"\x01\x03\xfe\xfc")
        self.assertEqual(len(self.file.read_bytes()), len(self.original))
        self.assertNotEqual(self.file.read_bytes(), self.original)
        for missing in (False, True):
            if missing:
                self.file.unlink()
            status, error = self.approve_images(waiting)
            self.assertEqual(status, 400, error)
            self.assertIn("Tệp WAV đã thay đổi", error["message"])
            self.assertIn("Bỏ kế hoạch âm thanh", error["message"])
            self.assertEqual(draft._read(waiting["id"]), waiting)
            draft._dispatch.assert_not_called()
            self.assertFalse(self.posts)
        self.file.write_bytes(self.original)
        status, queued = self.approve_images(waiting)
        self.assertEqual(status, 200, queued)
        self.assertEqual(queued["approved_image_review_sha"], waiting["image_review_sha"])
        with patch.object(draft_audio, "validate", wraps=draft_audio.validate) as validate:
            draft._work(draft._read(waiting["id"]), nullcontext())
        validate.assert_called_once()  # One preflight for both new dispatches in this turn.
        self.assertEqual(self.posts, [0, 1])

    def test_owner_can_clear_stale_audio_and_reapprove_new_plan_without_replacing_stills(self):
        waiting = self.wait_image_review()
        self.write_wav(b"\x01\x03\xfe\xfc")
        self.assertEqual(self.approve_images(waiting)[0], 400)
        status, cleared = self.post(waiting, "storyboard-audio", {
            "sha256": waiting["storyboard_sha"], "engine": "none", "voice_name": ""})
        self.assertEqual(status, 200, cleared)
        self.assertEqual(cleared["status"], "STORYBOARD_REVIEW")
        self.assertNotIn("audio_plan", cleared)
        self.assertNotIn("approved_image_review_sha", cleared)
        updated = self.attach(cleared)
        self.assertNotEqual(updated["storyboard_sha"], waiting["storyboard_sha"])
        self.assertEqual(updated["audio_plan"]["cues"][0]["asset_sha256"], audio_director._hash(self.file))
        self.assertEqual([s["asset"] for s in updated["board"]["scenes"]],
                         [s["asset"] for s in waiting["board"]["scenes"]])
        self.assertEqual(self.approve_images(waiting)[0], 409)
        draft._work(self.queue_board(updated), nullcontext())
        revised = draft._read(waiting["id"])
        self.assertEqual(revised["status"], "IMAGE_REVIEW")
        self.assertNotEqual(revised["image_review_sha"], waiting["image_review_sha"])
        self.assertFalse(self.posts)
        self.assertEqual(self.approve_images(revised)[0], 200)

    def test_worker_with_stale_wav_collects_existing_checkpoint_but_does_not_dispatch_new(self):
        waiting = self.wait_image_review()
        status, queued = self.approve_images(waiting)
        self.assertEqual(status, 200, queued)
        job = draft._read(waiting["id"])
        job["board"]["scenes"][0]["motion_job"] = "b"*32
        draft._save(job)
        self.file.unlink()
        draft._work(job, nullcontext())
        current = draft._read(job["id"])
        self.assertEqual(current["status"], "FAILED")
        self.assertIn("Tệp WAV đã thay đổi", current["error"])
        self.assertEqual(self.collections, ["b"*32])
        self.assertEqual(current["board"]["scenes"][0]["motion_sha"], "1"*64)
        self.assertFalse(self.posts)
        self.runtime_guard.assert_not_called()
        self.fixture.render.assert_not_called()

    def test_explicit_retry_preserves_terminal_checkpoint_if_audio_drifted(self):
        waiting = self.wait_image_review()
        self.assertEqual(self.approve_images(waiting)[0], 200)
        job = draft._read(waiting["id"])
        job["board"]["scenes"][0]["motion_job"] = "b"*32
        draft._save(job)
        self.file.unlink()
        draft._work(job, nullcontext(), retry_motion_job="b"*32)
        current = draft._read(job["id"])
        self.assertEqual(current["status"], "FAILED")
        self.assertEqual(current["board"]["scenes"][0]["motion_job"], "b"*32)
        self.fixture.motion.run_shot.assert_not_called()
        self.assertFalse(self.posts)

    def test_cloud_retry_does_not_add_consented_seconds_until_audio_is_valid(self):
        waiting = self.wait_image_review()
        self.assertEqual(self.approve_images(waiting)[0], 200)
        job = draft._read(waiting["id"])
        ident = "b"*32
        job.update(status="FAILED", stage="MOTION", failed_scene=1, cloud_motion_seconds=5,
                   cloud_calls=1, cloud_call_limit=8, production_plan={
                       "method": "cloud", "max_cloud_seconds": 10, "cloud_budget_mode": "timeline",
                       "billable_durations_seconds": [5]})
        job["board"]["scenes"][0]["motion_job"] = ident
        draft._save(job)
        request = {"retry_motion_job": ident, "retry_extra_seconds": 5}
        self.file.unlink()

        def start_without_dispatch(current, slot, retry):
            self.assertEqual(retry, ident)
            current["status"] = "RUNNING"
            draft._save(current)
            slot.__exit__(None, None, None)
            return current

        with (patch.object(draft_motion_cloud, "DB", self.root / "cloud.sqlite3"),
              patch.object(draft.studio_runtime, "motion_artifacts", return_value=draft_motion_cloud),
              patch.object(draft, "_start", side_effect=start_without_dispatch) as start):
            with closing(draft_motion_cloud._db(True)) as conn, conn:
                conn.execute("INSERT INTO jobs VALUES (?,?,?,?,?,?,?,?,?)",
                             (ident, job["id"], "text-to-video", "cogvideox-flash", 5, "c"*64,
                              "FAILED", "existing-terminal", None))
            status, rejected = self.post(job, "resume", request)
            self.assertEqual(status, 400, rejected)
            self.assertIn("Tệp WAV đã thay đổi", rejected["message"])
            self.assertEqual(draft._read(job["id"]), job)
            start.assert_not_called()
            self.file.write_bytes(self.original)
            status, accepted = self.post(job, "resume", request)
            self.assertEqual(status, 200, accepted)
            start.assert_called_once()
            self.assertEqual((accepted["retry_seconds"], accepted["cloud_calls"], accepted["cloud_motion_seconds"]),
                             (5, 1, 5))
            self.assertEqual(accepted["production_plan"]["max_cloud_seconds"], 10)
            self.assertEqual(draft_motion_cloud._row(ident)["state"], "FAILED")
            self.assertFalse(self.posts)

    def test_no_declared_audio_does_not_block_silent_or_native_policy(self):
        for native in (False, True):
            with self.subTest(native=native):
                self.posts.clear()
                waiting = self.wait_image_review(with_audio=False)
                self.assertNotIn("audio_plan", waiting)
                if native:
                    # Only the audio guard is under test here, not the cloud adapter.
                    waiting["production_plan"] = {"method": "hybrid", "native_audio": True}
                    waiting["approved_storyboard_sha"] = draft.draft_timeline.digest(waiting)
                    waiting["image_review_sha"], _ = draft._image_review_receipt(waiting)
                    draft._save(waiting)
                status, queued = self.approve_images(waiting)
                self.assertEqual(status, 200, queued)
                draft._work(draft._read(waiting["id"]), nullcontext())
                self.assertEqual(self.posts, [0, 1])
                self.assertEqual(draft._read(waiting["id"])["status"], "REVIEW")
