"""Benchmark review is explicit and pinned; synthetic video is not film-quality evidence."""
from decimal import Decimal
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts import studio_film_benchmark as film


class FilmBenchmarkTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.manifest = self.root / "trial.json"
        self.data = {
            "trial": film.TRIAL, "aspect": "16:9",
            "references": {role: role + ".png" for role in film.REFERENCES}, "attempts": [],
        }
        for path in self.data["references"].values():
            (self.root / path).write_text(path, encoding="utf-8")

    def add(self, shot, *, score=4, critical=False, cost="0.06", reviewed=True):
        filename = f"{shot}-{len(self.data['attempts'])}.mp4"
        path = self.root / filename
        path.write_text(filename, encoding="utf-8")
        attempt = {"shot": shot, "clip": filename, "model": "test / 1", "cost_usd": cost}
        if reviewed:
            attempt["review"] = {"sha256": film._sha(path), "scores": dict.fromkeys(film.RUBRIC, score),
                                 "critical": critical, "note": "Human fixture"}
        self.data["attempts"].append(attempt)
        return path

    def evaluate(self, seconds="6", size=(320, 180)):
        self.manifest.write_text(json.dumps(self.data), encoding="utf-8")
        with patch.object(film, "_inspect", return_value=(Decimal(seconds), size)):
            return film.benchmark(self.manifest)

    def test_keeps_retries_and_counts_their_cost(self):
        self.add("approach", score=3, cost="0.18")
        for shot in film.SHOTS:
            self.add(shot)
        report = self.evaluate()
        self.assertEqual(report["gate"], "SHOT_TRIAL_PASS")
        self.assertEqual(report["sequence_quality"], "NOT_VERIFIED")
        self.assertEqual(report["accepted_seconds"], "18")
        self.assertEqual(Decimal(report["reported_usd_per_accepted_second"]), Decimal("0.02"))
        self.assertEqual(report["shots"]["approach"][0]["human_result"], "REJECT")

    def test_missing_cost_is_unknown_and_pending_does_not_pass(self):
        for shot in film.SHOTS:
            self.add(shot, cost=None)
        report = self.evaluate()
        self.assertIsNone(report["total_reported_usd"])
        self.assertIsNone(report["reported_usd_per_accepted_second"])
        self.add("approach", reviewed=False)
        self.assertEqual(self.evaluate()["gate"], "SHOT_TRIAL_NOT_PASSED")

    def test_wrong_duration_aspect_or_critical_issue_cannot_pass(self):
        for shot in film.SHOTS:
            self.add(shot, critical=shot == "reverse")
        for report in (self.evaluate(), self.evaluate("5"), self.evaluate(size=(180, 320))):
            self.assertEqual(report["gate"], "SHOT_TRIAL_NOT_PASSED")

    def test_changed_media_or_reused_outputs_fail(self):
        path = self.add("approach")
        path.write_text("not the reviewed output", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "Review SHA"):
            self.evaluate()
        self.data["attempts"].clear()
        self.add("approach")
        self.add("reverse")
        self.data["attempts"][1]["clip"] = self.data["attempts"][0]["clip"]
        with self.assertRaisesRegex(ValueError, "same clip"):
            self.evaluate()

    def test_v2_requires_observed_actions_before_counting_clip(self):
        self.data["trial"] = film.EVIDENCE_TRIAL
        for shot in film.SHOTS:
            self.add(shot)
        with self.assertRaisesRegex(ValueError, "action_evidence"):
            self.evaluate()
        for attempt in self.data["attempts"]:
            events = film.ACTION_EVENTS[attempt["shot"]]
            attempt["review"]["action_evidence"] = {"verdict": "PASS",
                "observed_seconds": {event: index+1 for index, event in enumerate(events)},
                "note": "Viewed full shot and checked required action"}
        report = self.evaluate()
        self.assertEqual(report["gate"], "SHOT_TRIAL_PASS")
        self.assertEqual(report["sequence_quality"], "NOT_VERIFIED")
        evidence = self.data["attempts"][-1]["review"]["action_evidence"]
        evidence["observed_seconds"]["phone_slides"] = 1.5
        with self.assertRaisesRegex(ValueError, "expected action order"):
            self.evaluate()
        evidence["observed_seconds"]["phone_slides"] = 6
        with self.assertRaisesRegex(ValueError, "outside"):
            self.evaluate()
        evidence.update(verdict="UNSEEN", observed_seconds={},
                        note="Phone disappears behind chair before contact is visible")
        report = self.evaluate()
        self.assertEqual(report["shots"]["reverse"][0]["human_result"], "REJECT")
        self.assertEqual(report["gate"], "SHOT_TRIAL_NOT_PASSED")

    def test_real_ffmpeg_verification_rejects_invalid_video(self):
        if not film.render.find_media_tool("ffprobe"):
            self.skipTest("ffprobe unavailable")
        try:
            ffmpeg = film.render._ffmpeg()
        except RuntimeError:
            self.skipTest("FFmpeg unavailable")
        path = self.root / "color.mp4"
        film.render._run_process(
            [ffmpeg, "-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=s=320x180:r=24",
             "-t", "6", "-threads", "1", "-c:v", "libx264", str(path)],
            cwd=self.root,
        )
        self.assertEqual(film._inspect(path), (Decimal(6), (320, 180)))
        path.write_bytes(b"not video")
        with self.assertRaises(RuntimeError):
            film._inspect(path)
