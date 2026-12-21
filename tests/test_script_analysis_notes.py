import unittest

from agentforge.features.film_studio import script_analysis as script


class AuthoredNotesTests(unittest.TestCase):
    def test_camera_and_explicit_post_notes_are_not_visual_actions(self):
        beats = script.scene_beats(
            'Cảnh 2 (2–4 giây): Máy ngang tầm mèo, Bắp bước tới. '
            'Phụ đề: “Ủa? Rồi sao?”\nTiếng động: túi soạt.\n'
            'Hậu kỳ: Cắt thẳng.\nMèo quay đầu.', last=False)
        self.assertEqual(beats['camera'], ['Máy ngang tầm mèo'])
        self.assertEqual(beats['actions'], ['Bắp bước tới.', 'Mèo quay đầu.'])

    def test_dialogue_and_visible_events_still_have_no_missing_action(self):
        beats = script.scene_beats(
            'Cảnh 4 (6–8 giây): Bắp: “Ủa? Rồi sao?” '
            'Điện thoại hiện chữ MỞ. Bắp giật mình, rồi lùi lại.', last=False)
        self.assertEqual(beats['actions'], [
            'Bắp: “Ủa? Rồi sao?”', 'Điện thoại hiện chữ MỞ.', 'Bắp giật mình', 'lùi lại.',
        ])

    def test_single_line_unclosed_quote_does_not_hide_next_action(self):
        beats = script.scene_beats(
            'Cảnh 1 (0–2 giây): Phụ đề: “Chào Bắp\nBắp vẫy đuôi.', last=True)
        self.assertEqual(beats['actions'], ['Bắp vẫy đuôi.'])

    def test_only_authored_action_is_passed_to_creative_direction(self):
        from contextlib import nullcontext
        from unittest.mock import patch
        from agentforge.features.film_studio import draft_pipeline as draft

        source = ('Video 4 giây\nCảnh 1 (0–2 giây): Máy cố định, Bắp xoay đầu, phụ đề: “Đúng rồi.”\n'
                  'Cảnh 2 (2–4 giây): Bắp vẫy đuôi. Tiếng động: túi soạt.')
        job = {'brief': {'idea': source, 'mode': 'motion', 'duration_mode': 'manual', 'seconds': 4}}
        plan = draft._duration_plan(job, {})
        response = {'shots': [{'actions': ['A01'], 'seconds': 2, 'camera': 'Fixed',
                              'intent': 'Show the authored beat'}]}
        with (patch.object(draft, '_activity'),
              patch.object(draft, '_measured', return_value=nullcontext()),
              patch.object(draft, '_ask', return_value=response) as model):
            compiled = draft._direct_authored_plan(job, plan, {})
        payloads = [call.args[2]['scene'] for call in model.call_args_list]
        self.assertEqual([s['actions'] for s in payloads], [
            {'A01': 'Bắp xoay đầu'}, {'A01': 'Bắp vẫy đuôi.'}])
        self.assertEqual([s['camera'] for s in payloads], [['Máy cố định'], []])
        self.assertEqual(compiled['creative_plan']['total_frames'], 96)
