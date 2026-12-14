"""Sequence edit fingerprints and joins, independent of film quality."""
import unittest
from unittest.mock import patch

from agentforge.features.film_studio import film_sequence, production


class FilmSequenceTests(unittest.TestCase):
    def setUp(self):
        self.plan = {"plan_sha256": "film-sha", "shots": [{"shot_id": n} for n in range(30)]}
        self.reports = {}
        for i, name in enumerate(("chapter-one", "chapter-two")):
            self.reports[name] = {
                "episode_sha256": f"episode-{i}", "receipt_sha256": f"receipt-{i}",
                "video_sha256": f"video-{i}", "caption_sha256": f"caption-{i}", "audio_kind": "silent",
                "source_clips": [{"shot_id": n, "clip_sha256": f"clip-{n}"} for n in range(i*15, (i+1)*15)],
                "technical": {"frames_decoded": 735, "fps": 12, "full_decode_pass": True},
            }
        patches = (
            patch.object(film_sequence.long_form, "load_plan", return_value=self.plan),
            patch.object(production, "inspect_render", side_effect=lambda episode, *_a, **_k: self.reports[episode]),
            patch.object(production, "inspect", side_effect=lambda episode, *_a, **_k: {
                "episode_sha256": self.reports[episode]["episode_sha256"], "plan_sha": "film-sha",
            }),
        )
        for item in patches:
            item.start()
            self.addCleanup(item.stop)

    def build(self, episodes=("chapter-one", "chapter-two")):
        return film_sequence.build("cat-film", episodes)

    def test_two_segments_make_ordered_122s_manifest_not_a_master(self):
        result = self.build()
        self.assertEqual(result["runtime_seconds"], 122.5)
        self.assertEqual(result["master_output"], "NOT_RENDERED")
        self.assertEqual(result["creative_quality"], "NOT_VERIFIED")
        self.assertEqual(result["joins"], [{"frame": 735, "from_shot": 14, "to_shot": 15, "review": "NOT_REVIEWED"}])
        self.assertEqual(result["sequence_sha256"], self.build()["sequence_sha256"])
        self.reports["chapter-two"]["video_sha256"] = "new-video"
        self.assertNotEqual(result["sequence_sha256"], self.build()["sequence_sha256"])

    def test_reverse_gap_and_overlaps_fail(self):
        with self.assertRaisesRegex(ValueError, "in order"):
            self.build(("chapter-two", "chapter-one"))
        self.reports["chapter-two"]["source_clips"][0]["shot_id"] = 14
        with self.assertRaisesRegex(ValueError, "overlaps"):
            self.build()

    def test_incomplete_film_and_stale_revision_fail(self):
        self.plan["shots"].append({"shot_id": 30})
        with self.assertRaisesRegex(ValueError, "End of film"):
            self.build()
        with patch.object(production, "inspect", return_value={"episode_sha256": "stale", "plan_sha": "film-sha"}):
            with self.assertRaisesRegex(ValueError, "exact film plan and episode"):
                self.build()

    def test_prevents_repeating_media_and_requires_full_decode(self):
        shot = self.reports["chapter-two"]["source_clips"][0]
        original = shot["clip_sha256"]
        shot["clip_sha256"] = self.reports["chapter-one"]["source_clips"][0]["clip_sha256"]
        with self.assertRaisesRegex(ValueError, "would repeat"):
            self.build()
        shot["clip_sha256"] = original
        self.reports["chapter-two"]["technical"]["full_decode_pass"] = False
        with self.assertRaisesRegex(ValueError, "full decode"):
            self.build()
