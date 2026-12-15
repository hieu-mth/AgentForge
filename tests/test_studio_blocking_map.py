import unittest
from unittest.mock import patch

from agentforge.features.film_studio import blocking_map, draft_continuity, draft_pipeline as draft


class StudioBlockingMapTests(unittest.TestCase):
    def test_geometry_validation_and_prompt(self):
        cells = blocking_map.normalize({"near-right": " Điện thoại xanh ", "middle-center": "Chân ghế"})
        self.assertEqual(list(cells), ["middle-center", "near-right"])
        for bad in ({"near-top": "Ghế"}, {"near-left": "Ghế\nXanh"}, {"far-left": "[Ghế]"},
                    {"far-left": "Ghế", "near-left": "ghẾ"}, {"far-left": "a"*33}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                blocking_map.normalize(bad)
        self.assertIn("middle-center [Chân ghế]; near-right [Điện thoại xanh]", blocking_map.prompt({"blocking_map": cells}))
        for image_input in (False, True):
            scene = {"description": "Bap touches the blue phone.", "motion_prompt": "Bap touches the phone. " + "x"*590,
                     "image_prompt": "Set view", "blocking_map": cells}
            prompt = draft_continuity.prompt(scene, image_input=image_input, limit=512)
            self.assertIn("Bap touches the phone.", prompt)
            self.assertIn("near-right [Điện thoại xanh]", prompt)
            self.assertLessEqual(len(prompt), 512)
        self.assertEqual(blocking_map.prompt({}), "")

    def test_version_targets_and_invalidation_stop_at_independent_shot(self):
        def shot(ident, parent=None):
            scene = {"shot_id": ident, "description": "Cat", "character_ids": [], "asset": "img-"+ident,
                     "job_id": "job-"+ident, "motion_sha": "clip-"+ident, "attempts": 1}
            if parent:
                scene["continuity_plan"] = {"transition": "CONTINUE", "previous_shot_id": parent,
                                            "start_state": "still", "end_state": "moves"}
            return scene
        a, b, c, d = [key*32 for key in "abcd"]
        shots = [shot(a), shot(b, a), shot(c), shot(d)]
        job = {"storyboard_version": 1, "video_sha": None, "deferred_media_binding": True,
               "brief": {"mode": "motion", "duration_mode": "manual", "seconds": 8, "ratio": "16:9"},
               "board": {"title": "Cat", "continuity": "Room", "scenes": shots}}
        draft._stamp_storyboard(job)
        original_sha = job["storyboard_sha"]
        cells = {"near-right": "Điện thoại xanh"}
        with patch.object(draft, "_save") as save:
            with self.assertRaises(ValueError):
                draft._storyboard_action(job, "storyboard-blocking",
                    {"sha256": original_sha, "shot_ids": [a, "unknown"], "cells": cells})
            save.assert_not_called()
            draft._storyboard_action(job, "storyboard-blocking",
                {"sha256": original_sha, "shot_ids": [a, c], "cells": cells})
            self.assertNotEqual(job["storyboard_sha"], original_sha)
            self.assertNotIn("blocking_map", job["storyboard_history"][0]["storyboard"]["scenes"][0])
            for index in (0, 2):
                self.assertEqual(shots[index]["blocking_map"], cells)
                self.assertIsNone(shots[index]["asset"])
                self.assertNotIn("motion_sha", shots[index])
            self.assertEqual(shots[1]["asset"], "img-"+b)
            self.assertNotIn("motion_sha", shots[1])
            self.assertEqual(shots[3]["motion_sha"], "clip-"+d)
            current_sha = job["storyboard_sha"]
            draft._storyboard_action(job, "storyboard-blocking",
                {"sha256": current_sha, "shot_ids": [a, c], "cells": cells})
            self.assertEqual(job["storyboard_sha"], current_sha)
            draft._storyboard_action(job, "storyboard-blocking",
                {"sha256": current_sha, "shot_ids": [a], "cells": {}})
            self.assertNotIn("blocking_map", shots[0])
            self.assertEqual(shots[2]["blocking_map"], cells)
