import unittest

from agentforge.features.film_studio import draft_pipeline as draft
from agentforge.features.film_studio import draft_timeline as timeline


def authored(script, seconds=None):
    return draft._duration_plan({
        'brief': {'mode': 'motion', 'duration_mode': 'manual' if seconds else 'auto',
                  'seconds': seconds, 'idea': script}}, {})


def scene_frames(plan):
    result = {}
    for shot in plan['shots']:
        result[shot['content_scene']] = result.get(shot['content_scene'], 0) + shot['script_shot_frames']
    return list(result.values())


class AuthoredTimeTests(unittest.TestCase):
    def test_decimal_duration_followed_by_matching_absolute_range(self):
        plan = authored('Video 6 giây\nCảnh 1 (0–1,1 giây): Bắp nhìn.\n'
                        'Cảnh 2 (2.2 giây): Bắp bước.\nCảnh 3 (3,3–6 giây): Bắp dừng.')
        self.assertEqual(scene_frames(plan), [26, 53, 65])

    def test_round_boundaries_not_individual_durations(self):
        plan = authored('Cảnh 1 (0–1.11 giây): Bắp nhìn.\n'
                        'Cảnh 2 (1.11–2.22 giây): Bắp bước.\nCảnh 3 (2.22–6 giây): Bắp dừng.')
        self.assertEqual(scene_frames(plan), [27, 26, 91])
        self.assertEqual(plan['duration_source'], 'scene_times')

    def test_unknown_scene_still_gets_unallocated_frames(self):
        self.assertEqual(timeline.scene_shots(6, [2, None, 2], True), [[48], [48], [48]])

    def test_mixed_duration_keeps_known_adjacent_cuts_exact(self):
        plan = authored('Video 6 giây\nCảnh 1 (0–1.11 giây): Bắp nhìn.\n'
                        'Cảnh 2 (1.11–2.22 giây): Bắp bước.\nCảnh 3: Bắp dừng.')
        self.assertEqual(scene_frames(plan), [27, 26, 91])

    def test_does_not_accept_a_real_gap_or_unrepresentably_short_scene(self):
        with self.assertRaisesRegex(ValueError, 'nối tiếp'):
            authored('Cảnh 1 (0–2 giây): Bắp đứng.\nCảnh 2 (2.01–6 giây): Bắp bước.')
        with self.assertRaisesRegex(ValueError, 'quá ngắn'):
            authored('Cảnh 1 (0–0.01 giây): Bắp đứng.\nCảnh 2 (0.01–6 giây): Bắp bước.')
