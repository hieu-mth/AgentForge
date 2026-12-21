"""Verify the exact master and sidecar pair before final review, without rendering."""
import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from agentforge.features.film_studio import draft_pipeline as draft, draft_timeline


class DraftReviewReceiptTests(unittest.TestCase):
    def setUp(self):
        from tests.owner_http_fixture import OwnerHttpFixture

        self.temporary = self.enterContext(tempfile.TemporaryDirectory())
        self.root = Path(self.temporary)
        self.enterContext(patch.object(draft, "WORKSPACE_DIR", self.root))
        self.enterContext(patch.object(draft, "DB", self.root / "drafts.sqlite3"))
        self.owner = OwnerHttpFixture()
        self.owner.setUp()
        self.addCleanup(self.owner.doCleanups)
        self.owner.login()

    def save_snapshot(self, ident, *, version=None, caption=""):
        job = {"id": ident, "status": "REVIEW", "brief": {"mode": "motion", "seconds": 2, "ratio": "16:9"},
               "board": {"title": "Receipt fixture", "continuity": "Room",
                         "scenes": [{"shot_id": "a"*32, "frames": 48, "caption": caption}]}}
        if version is not None:
            job["storyboard_version"] = version
            job["storyboard_sha"] = job["approved_storyboard_sha"] = draft_timeline.digest(job)
        path = draft._video_file(job)
        path.parent.mkdir(parents=True, exist_ok=True)
        # This route verifies byte identity, not the media decoder. Reuse identical synthetic bytes.
        movie = b"receipt-bound MP4 fixture" * 100
        path.write_bytes(movie)
        job["video_sha"] = hashlib.sha256(movie).hexdigest()
        if version is not None:
            job["subtitle_sha"] = draft._sha(draft_timeline.captions(job["board"]["scenes"], 24))
            receipt = json.dumps({"production_id": ident, "version": version, "video_sha": job["video_sha"],
                "storyboard_sha": job["approved_storyboard_sha"], "subtitle_sha": job["subtitle_sha"]}).encode()
            path.with_suffix(".receipt.json").write_bytes(receipt)
            job["receipt_sha"] = draft._sha(receipt)
        draft._save(job)
        return job

    def path(self, job, leaf):
        return f"/api/film/drafts/{job['id']}/{leaf}"

    def watch(self, job):
        suffix = "-"+job["receipt_sha"] if "receipt_sha" in job else ""
        self.assertEqual(self.owner.req("GET", self.path(job, "preview-"+job["video_sha"]+suffix))[0], 200)

    def payload(self, job):
        return {"sha256": job["video_sha"], **({"receipt_sha": job["receipt_sha"]} if "receipt_sha" in job else {})}

    def assert_reopen(self, result):
        status, message, _ = result
        self.assertEqual((status, message["error"]), (409, "storyboard_revision_conflict"))
        self.assertIn("mở lại video", message["message"])

    def test_current_review_requires_receipt_for_both_verdicts_and_preserves_auth(self):
        for i, (choice, expected) in enumerate((("approve", "APPROVED"), ("reject", "REJECTED"))):
            job = self.save_snapshot(str(i+1)*32, version=1, caption="Bắp nhìn cửa")
            review = self.path(job, choice)
            self.watch(job)
            self.assertEqual(self.owner.req("POST", review, self.payload(job), cookie=False)[0], 401)
            self.assertEqual(self.owner.req("POST", review, self.payload(job), csrf=False)[0], 403)
            for payload in ({"sha256": job["video_sha"]}, {**self.payload(job), "receipt_sha": None},
                            {**self.payload(job), "receipt_sha": "f"*64}):
                self.assert_reopen(self.owner.req("POST", review, payload))
                self.assertEqual(draft._read(job["id"]), job)
            status, after, _ = self.owner.req("POST", review, self.payload(job))
            self.assertEqual((status, after["status"]), (200, expected))
            self.assertEqual(after["video_sha"], job["video_sha"])
            self.assertEqual(after["receipt_sha"], job["receipt_sha"])

    def test_identical_movie_requires_a_fresh_preview_of_its_new_caption_receipt(self):
        old = self.save_snapshot("b"*32, version=1, caption="Phụ đề đã xem")
        self.watch(old)
        current = self.save_snapshot(old["id"], version=2, caption="Phụ đề mới")
        self.assertEqual(old["video_sha"], current["video_sha"])
        self.assertNotEqual(old["receipt_sha"], current["receipt_sha"])
        for action in ("approve", "reject"):
            self.assert_reopen(self.owner.req("POST", self.path(current, action), self.payload(current)))
            self.assertEqual(draft._read(old["id"]), current)
        self.watch(current)
        status, after, _ = self.owner.req("POST", self.path(current, "approve"), self.payload(current))
        self.assertEqual((status, after["status"]), (200, "APPROVED"))

    def test_revision_is_rechecked_inside_the_mutation_slot(self):
        current = self.save_snapshot("c"*32, version=1, caption="Bắp nằm")
        self.watch(current)
        actual_act = draft.act

        def with_new_caption(ident, action, payload):
            # Another ordinary edit completes in the gap before act acquires its slot.
            self.save_snapshot(ident, version=2, caption="Bắp ngồi")
            return actual_act(ident, action, payload)

        with patch.object(draft, "act", side_effect=with_new_caption):
            self.assert_reopen(self.owner.req("POST", self.path(current, "approve"), self.payload(current)))
        newest = draft._read(current["id"])
        self.assertEqual((newest["status"], newest["storyboard_version"]), ("REVIEW", 2))
        self.assertEqual(newest["video_sha"], current["video_sha"])
        self.assertNotEqual(newest["receipt_sha"], current["receipt_sha"])

    def test_truly_unversioned_legacy_keeps_video_only_review(self):
        old = self.save_snapshot("d"*32)
        self.watch(old)
        status, after, _ = self.owner.req("POST", self.path(old, "approve"), self.payload(old))
        self.assertEqual((status, after["status"]), (200, "APPROVED"))
        self.assertNotIn("receipt_sha", after)

    def test_missing_current_sidecar_is_not_a_legacy_fallback(self):
        job = self.save_snapshot("e"*32, version=1, caption="Bắp nằm")
        del job["receipt_sha"]
        draft._save(job)
        self.assert_reopen(self.owner.req("POST", self.path(job, "approve"), {"sha256": job["video_sha"]}))
        self.assertEqual(draft._read(job["id"]), job)
