"""Local recovery projects the actual ledger status without calling ComfyUI."""
import tempfile
import unittest
from contextlib import ExitStack, closing
from pathlib import Path
from unittest.mock import patch
from uuid import UUID

from agentforge.features.film_studio import draft_lifecycle, draft_motion, draft_pipeline as draft, motion_comfy

DRAFT = "a" * 32
SHOT = "b" * 32
WORKFLOW = "c" * 64
PROVIDER = str(UUID(int=1))


class LocalRecoveryTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(draft, "DB", root / "drafts.sqlite3"))
        self.enterContext(patch.object(motion_comfy, "DB", root / "motions.sqlite3"))
        self.enterContext(patch.object(draft, "_studio_bindings"))
        self.enterContext(patch.object(draft, "_require_current_planner"))
        self.enterContext(patch.object(draft.ops_control, "require_active"))
        self.job = {"id": DRAFT, "status": "RUNNING", "stage": "MOTION", "activity": {"scene": 1},
                    "storyboard_version": 2, "approved_motion": {"adapter": draft_motion.ADAPTER_ID,
                                                                "workflow_sha": WORKFLOW},
                    "brief": {"mode": "motion", "ratio": "16:9", "seconds": 4},
                    "board": {"scenes": [{"motion_job": SHOT, "asset": "still", "job_id": "source"}]}}
        self.start = patch.object(draft, "_start", side_effect=self.run_synchronously)
        self.submit = self.enterContext(patch.object(motion_comfy, "submit_shot",
                                        side_effect=AssertionError("No new generation")))
        self.history = self.enterContext(patch.object(motion_comfy, "_json_request", return_value={
            PROVIDER: {"status": {"completed": True, "status_str": "success"},
                       "outputs": {"13": {"images": [{"filename": "fixture.mp4", "type": "output",
                                                        "subfolder": ""}]}}}}))
        self.collect = self.enterContext(patch.object(draft_motion, "_collect_clip",
                                         side_effect=RuntimeError("FFmpeg temporarily unavailable")))
        self.prepared = (f"d-{DRAFT}-v2", "plan", Path("/fixture/workflow"), WORKFLOW)
        self.write_ledger()

    def write_ledger(self, *, state="COMPLETE_UNVERIFIED", slug=None, slot="sh-00001",
                     workflow=WORKFLOW, provider=PROVIDER):
        with closing(motion_comfy._db(motion_comfy.DB, write=True)) as conn, conn:
            conn.execute("INSERT OR REPLACE INTO motion_jobs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                         (SHOT, slug or f"d-{DRAFT}-v2", slot, "plan", workflow, "prompt", 42,
                          provider, state, "now", "now"))

    def run_shot(self, job):
        draft_motion.run_shot(job["board"]["scenes"][0], 0, self.prepared, {}, lambda: None, lambda: False)

    def run_synchronously(self, job, slot, *args):
        slot.__exit__(None, None, None)
        self.assertFalse(args, "collection must not request a new motion job")
        self.run_shot(job)
        return job

    def fail_after_generation(self):
        with self.assertRaisesRegex(RuntimeError, "FFmpeg temporarily unavailable"):
            self.run_shot(self.job)
        self.job["status"] = "FAILED"
        draft_lifecycle.finish_attempt(self.job, "now", cancelled=False)
        draft._save(self.job)
        self.history.reset_mock()

    def test_provider_complete_import_failure_can_recollect_without_dispatch(self):
        self.fail_after_generation()
        recovery = draft.public_view(self.job)["local_motion_recovery"]
        self.assertEqual(recovery, {"action": "RESUME_EXISTING", "motion_job": SHOT})
        from tests.owner_http_fixture import OwnerHttpFixture
        owner = OwnerHttpFixture()
        owner.setUp()
        self.addCleanup(owner.doCleanups)
        self.enterContext(patch.object(owner.server, "allow_external_actions", True))
        path = f"/api/film/drafts/{DRAFT}/resume"
        with self.start as start:
            self.assertEqual(owner.req("POST", path, {"resume_motion_job": SHOT}, cookie=False)[0], 401)
            owner.login()
            self.assertEqual(owner.req("POST", path, {"resume_motion_job": SHOT}, csrf=False)[0], 403)
            status, rejected, _ = owner.req("POST", path, {"retry_motion_job": SHOT})
            self.assertEqual(status, 400)
            self.assertIn("trạng thái lỗi", rejected["message"])
            start.assert_not_called()
            self.history.assert_not_called()
            self.collect.side_effect = None
            self.collect.return_value = {"clip_sha256": "verified"}
            status, result, _ = owner.req("POST", path, {"resume_motion_job": SHOT})
            self.assertEqual(status, 200, result)
            self.assertEqual(result["board"]["scenes"][0]["motion_job"], SHOT)
            self.assertEqual(result["board"]["scenes"][0]["motion_sha"], "verified")
            start.assert_called_once()
        self.assertEqual(self.collect.call_count, 2)
        self.assertTrue(all(args.args[0] == "/history/" + PROVIDER for args in self.history.call_args_list))
        self.submit.assert_not_called()

    def test_retry_pending_uncertain_and_stale_checkpoints_are_distinct(self):
        self.fail_after_generation()
        for row, expected in (
                ({"state": "FAILED"}, "RETRY_NEW"),
                ({"state": "FAILED_RESOURCE"}, "RETRY_NEW"),
                ({"state": "FAILED_RESOURCE", "provider": None}, "BLOCKED"),
                ({"state": "FAILED", "provider": "invalid"}, "BLOCKED"),
                ({"state": "FAILED", "provider": None}, "BLOCKED"),
                ({"state": "SUBMITTED"}, "RESUME_EXISTING"),
                ({"state": "SUBMITTING", "provider": None}, "BLOCKED"),
                ({"slot": "sh-00002"}, "BLOCKED"),
                ({"slug": f"d-{'d' * 32}-v2"}, "BLOCKED"),
                ({"workflow": "wrong"}, "BLOCKED"),
                ({"slug": f"d-{DRAFT}-v1"}, "RESUME_EXISTING"),
                ({"state": "FAILED", "slug": f"d-{DRAFT}-v1"}, "BLOCKED"),
        ):
            with self.subTest(row=row):
                self.write_ledger(**row)
                recovery = draft.public_view(self.job)["local_motion_recovery"]
                self.assertEqual(recovery["action"], expected)
                if expected != "RESUME_EXISTING":
                    with self.start as start, self.assertRaisesRegex(ValueError, "Checkpoint"):
                        draft.act(DRAFT, "resume", {"resume_motion_job": SHOT})
                    start.assert_not_called()
        with self.start as start, self.assertRaisesRegex(ValueError, "Checkpoint"):
            draft.act(DRAFT, "resume", {"resume_motion_job": "z"})
        start.assert_not_called()
        with closing(motion_comfy._db(motion_comfy.DB, write=True)) as conn, conn:
            conn.execute("DELETE FROM motion_jobs")
        self.assertEqual(draft.public_view(self.job)["local_motion_recovery"]["action"], "BLOCKED")
        self.history.assert_not_called()
        self.submit.assert_not_called()

    def test_non_motion_or_unrelated_drafts_do_not_read_local_ledger(self):
        with ExitStack() as stack:
            lookup = stack.enter_context(patch.object(draft_motion.motion_verify, "_job"))
            for change in ({"status": "REVIEW"}, {"stage": "IMAGES"}, {"failed_scene": None},
                           {"production_plan": {"method": "hybrid"}}):
                job = {**self.job, "status": "FAILED", "failed_scene": 1, **change}
                if change.get("production_plan"):
                    stack.enter_context(patch("agentforge.features.film_studio.draft_motion_cloud.remaining_seconds",
                                              return_value=0))
                    stack.enter_context(patch("agentforge.features.film_studio.draft_motion_cloud.retry_budget",
                                              return_value=0))
                self.assertNotIn("local_motion_recovery", draft.public_view(job))
            lookup.assert_not_called()
