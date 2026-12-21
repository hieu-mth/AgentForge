"""Production progress uses persisted continuation evidence without I/O."""
import copy
import unittest
from unittest.mock import patch

from agentforge.features.film_studio import draft_pipeline, draft_progress, motion_verify


def fixture():
    parent = {"shot_id": "a"*32, "frames": 48, "asset": "1"*64,
              "motion_job": "b"*32, "motion_sha": "2"*64}
    child = {"shot_id": "c"*32, "frames": 48, "asset": None, "job_id": None,
             "motion_job": "d"*32, "motion_sha": "3"*64,
             "continuity_plan": {"transition": "CONTINUE", "previous_shot_id": parent["shot_id"]},
             "motion_source": {"source": motion_verify.continuation_marker(parent), "image_sha256": "4"*64}}
    job = {"brief": {"mode": "motion", "seconds": 4}, "status": "REVIEW",
           "board": {"scenes": [parent, child]}}
    return job, parent, child


class DraftProgressEvidenceTests(unittest.TestCase):
    def test_projection_reuses_marker_without_mutating_or_loading_media(self):
        job, _, _ = fixture()
        original = copy.deepcopy(job)
        with (patch.object(motion_verify, "inspect_receipt", side_effect=AssertionError("receipt I/O")),
              patch.object(motion_verify, "read_continuation_frame", side_effect=AssertionError("FFmpeg")),
              patch.object(motion_verify.motion, "_db", side_effect=AssertionError("ledger I/O")),
              patch("agentforge.features.film_studio.draft_store.connect", side_effect=AssertionError("DB I/O")),
              patch("agentforge.integrations.comfyui.request_json", side_effect=AssertionError("provider call"))):
            self.assertEqual(draft_pipeline.public_view(job)["continuation_frame_shots"], [1])
            job["production_plan"] = {"method": "local"}
            self.assertEqual(draft_progress.recorded_continuation_frames(job), [1])
            del job["production_plan"]
        self.assertEqual(job, original)

    def test_hybrid_record_without_exact_parent_clip_digest_stays_pending(self):
        job, parent, child = fixture()
        job["production_plan"] = {"method": "hybrid"}
        self.assertEqual(draft_progress.recorded_continuation_frames(job), [])
        child["motion_source"] = {"previous_job": parent["motion_job"], "frame": parent["frames"] - 1,
                                  "image_sha": "4"*64}
        self.assertEqual(draft_progress.recorded_continuation_frames(job), [])

    def test_only_recorded_predecessor_without_separate_still_is_excluded(self):
        cases = {
            "no source": lambda job, parent, child: child.pop("motion_source"),
            "stale clip": lambda job, parent, child: parent.update(motion_sha="5"*64),
            "different displayed frame": lambda job, parent, child: parent.update(frames=49),
            "different preceding shot": lambda job, parent, child: parent.update(shot_id="e"*32),
            "invalid frame digest": lambda job, parent, child: child["motion_source"].update(image_sha256="bad"),
            "ordinary cut": lambda job, parent, child: child["continuity_plan"].update(transition="CUT"),
            "owned still": lambda job, parent, child: child.update(asset="6"*64, owner_image_sha="6"*64),
            "existing still job": lambda job, parent, child: child.update(job_id="f"*32),
            "unbound": lambda job, parent, child: job.update(deferred_media_binding=True),
            "direct cloud": lambda job, parent, child: job.update(production_plan={"method": "cloud"}),
            "legacy empty board": lambda job, parent, child: job.update(board={"scenes": None}),
            "legacy malformed scene": lambda job, parent, child: job["board"]["scenes"].__setitem__(1, None),
        }
        for name, corrupt in cases.items():
            with self.subTest(name=name):
                job, parent, child = fixture()
                corrupt(job, parent, child)
                self.assertEqual(draft_progress.recorded_continuation_frames(job), [])
