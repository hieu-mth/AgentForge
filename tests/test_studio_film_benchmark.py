"""Benchmark review is explicit and pinned; synthetic video is not film-quality evidence."""
from contextlib import redirect_stderr, redirect_stdout
from decimal import Decimal
import io
import json
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from agentforge.ai import model_hub, orchestrator_policy
from agentforge.features.film_studio import draft_pipeline, motion_ltx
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

    def use_lead_only(self):
        self.data["trial"] = film.LEAD_ONLY_EVIDENCE_TRIAL
        self.data["references"].pop("second_cat")

    @staticmethod
    def mark_actions(attempt):
        events = film.ACTION_EVENTS[attempt["shot"]]
        attempt["review"]["action_evidence"] = {
            "verdict": "PASS",
            "observed_seconds": {event: index + 1 for index, event in enumerate(events)},
            "note": "Synthetic fixture, not a film review",
        }

    def test_lead_only_is_opt_in_and_requires_two_distinct_references(self):
        self.use_lead_only()
        self.add("approach")
        for legacy in (film.TRIAL, film.EVIDENCE_TRIAL):
            self.data["trial"] = legacy
            with self.subTest(trial=legacy), self.assertRaisesRegex(ValueError, "lead, second_cat, blue_phone"):
                self.evaluate()
        self.data["trial"] = film.LEAD_ONLY_EVIDENCE_TRIAL
        self.data["references"]["second_cat"] = "second_cat.png"
        with self.assertRaisesRegex(ValueError, "lead, blue_phone"):
            self.evaluate()
        self.data["references"].pop("second_cat")
        phone = self.root / self.data["references"].pop("blue_phone")
        with self.assertRaisesRegex(ValueError, "lead, blue_phone"):
            self.evaluate()
        self.data["references"]["blue_phone"] = phone.name
        phone.write_bytes((self.root / self.data["references"]["lead"]).read_bytes())
        with self.assertRaisesRegex(ValueError, "distinct reference"):
            self.evaluate()

    def test_lead_only_keeps_v2_review_thresholds_and_action_order(self):
        self.use_lead_only()
        for shot in film.SHOTS:
            self.add(shot)
        with self.assertRaisesRegex(ValueError, "action_evidence"):
            self.evaluate()
        for attempt in self.data["attempts"]:
            self.mark_actions(attempt)
        report = self.evaluate()
        self.assertEqual(report["gate"], "SHOT_TRIAL_PASS")
        self.assertEqual(report["sequence_quality"], "NOT_VERIFIED")
        self.assertEqual(set(report["reference_sha256"]), {"lead", "blue_phone"})
        self.assertEqual(report["action_verification"], "HUMAN_REPORTED_FROM_WHOLE_SHOT")
        self.assertEqual(report["shots"]["reverse"][0]["required_action_events"],
                         ("phone_still", "paw_contact", "phone_slides"))

        review = self.data["attempts"][-1]["review"]
        review["scores"]["continuity"] = 3
        self.assertEqual(self.evaluate()["gate"], "SHOT_TRIAL_NOT_PASSED")
        review["scores"]["continuity"] = 4
        evidence = review["action_evidence"]
        evidence["observed_seconds"]["phone_slides"] = 1.5
        with self.assertRaisesRegex(ValueError, "expected action order"):
            self.evaluate()
        evidence["observed_seconds"]["phone_slides"] = 6
        with self.assertRaisesRegex(ValueError, "outside"):
            self.evaluate()
        evidence.update(verdict="UNSEEN", observed_seconds={}, note="Contact not visible in the fixture")
        self.assertEqual(self.evaluate()["gate"], "SHOT_TRIAL_NOT_PASSED")
        self.mark_actions(self.data["attempts"][-1])
        review["sha256"] = "0" * 64
        with self.assertRaisesRegex(ValueError, "Review SHA"):
            self.evaluate()

    def test_lead_only_decodes_three_distinct_synthetic_mp4s(self):
        if not film.render.find_media_tool("ffprobe") or not film.render.find_media_tool("ffmpeg"):
            self.skipTest("FFmpeg/ffprobe unavailable")
        self.use_lead_only()
        ffmpeg = film.render._ffmpeg()
        for shot, color in zip(film.SHOTS, ("red", "green", "blue"), strict=True):
            path = self.root / f"{shot}.mp4"
            film.render._run_process(
                [ffmpeg, "-nostdin", "-v", "error", "-f", "lavfi", "-i", f"color={color}:s=320x180:r=24",
                 "-t", "6", "-threads", "1", "-c:v", "libx264", str(path)],
                cwd=self.root,
            )
            attempt = {"shot": shot, "clip": path.name, "model": "synthetic / ffmpeg",
                       "review": {"sha256": film._sha(path), "scores": dict.fromkeys(film.RUBRIC, 4),
                                  "critical": False, "note": "Synthetic fixture, not a film review"}}
            self.mark_actions(attempt)
            self.data["attempts"].append(attempt)
        self.manifest.write_text(json.dumps(self.data), encoding="utf-8")
        report = film.benchmark(self.manifest)
        self.assertEqual(report["gate"], "SHOT_TRIAL_PASS")
        self.assertEqual(Decimal(report["accepted_seconds"]), Decimal(18))
        self.assertEqual(report["sequence_quality"], "NOT_VERIFIED")
        for entries in report["shots"].values():
            self.assertEqual((entries[0]["decode"], entries[0]["technical"]), ("PASS", "PASS"))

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



class FilmBenchmarkPreflightTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.db = Path(temporary.name) / "hub.sqlite3"

    def _seed(self, *, cloud_allowed=True):
        def cloud(ident, provider, model):
            return {"id": ident, "provider": provider, "model": model, "enabled": True,
                    "base_url_env": "FIXTURE_SECRET_ENDPOINT", "api_key_env": "FIXTURE_SECRET_KEY"}

        profiles = (
            cloud("writer", "openai", "fixture-writer"),
            cloud("still", "agnes", "agnes-image-2.5-flash"),
            cloud("five_seconds", "bigmodel", "cogvideox-flash"),
            cloud("six_seconds", "agnes", "agnes-video-2.5-flash"),
            {"id": "local_ltx", "provider": "comfyui", "model": motion_ltx.CHECKPOINT, "enabled": True,
             "base_url": "http://127.0.0.1:8188", "motion_encoder": str(self.db.parent / motion_ltx.ENCODER)},
        )
        for revision, profile in enumerate(profiles):
            model_hub.change("SAVE_MODEL_PROFILE", expected_revision=revision, profile=profile, db_path=self.db)
        policy = orchestrator_policy.defaults()
        policy["permissions"].update(plan=True, assign_models=True, run_tools=True,
                                     call_local=True, call_cloud=cloud_allowed)
        policy["tools"] = ["ffmpeg"]
        model_hub.change("SAVE_ORCHESTRATOR", expected_revision=len(profiles), policy=policy, db_path=self.db,
                         route_changes={"general.text": "writer", "film.storyboard": "writer",
                                        "image.generate": "still", "film.motion": "five_seconds"})

    def test_real_model_hub_contracts_without_network_or_processes(self):
        self._seed()
        before = self.db.read_bytes()
        banned = AssertionError("Preflight must not contact an endpoint or launch any process")
        with (patch.object(film.render, "find_media_tool", return_value="fixture-tool"),
              patch.object(socket, "create_connection", side_effect=banned),
              patch.object(socket.socket, "connect", side_effect=banned),
              patch.object(subprocess, "Popen", side_effect=banned),
              patch.object(model_hub, "capability_readiness", side_effect=banned)):
            assigned = film.preflight(db_path=self.db)
            alternatives = film.preflight("auto", db_path=self.db)
        self.assertEqual(self.db.read_bytes(), before)
        self.assertEqual(assigned["scope"], "DECLARED_CONFIGURATION_ONLY")
        self.assertEqual(assigned["runtime_status"], "NOT_CHECKED")
        self.assertEqual(assigned["result"], "BENCHMARK_METADATA_NOT_COMPATIBLE")
        self.assertEqual(alternatives["result"], "BENCHMARK_METADATA_COMPATIBLE")
        self.assertIn("Actual generation may still fail", alternatives["notice"])
        self.assertFalse(assigned["runtime_verified"])
        self.assertFalse(assigned["inference_invoked"])
        self.assertNotIn("FIXTURE_SECRET", json.dumps(alternatives))
        self.assertNotIn("selected", alternatives)
        self.assertTrue(assigned["short_probe_metadata_compatible"])
        self.assertFalse(assigned["lead_only_benchmark_metadata_compatible"])
        self.assertEqual({route["profile_id"] for route in assigned["routes"]}, {"five_seconds"})
        by_route = {(route["profile_id"], route["method"]): route for route in alternatives["routes"]}
        five = by_route["five_seconds", "hybrid"]
        self.assertEqual(five["short_probe"]["declared_source_seconds"], 5)
        self.assertIn("SHOT_EXCEEDS_DECLARED_DURATION", five["lead_only_benchmark"]["blockers"])
        six = by_route["six_seconds", "hybrid"]
        self.assertEqual(six["lead_only_benchmark"]["declared_source_seconds"], 6)
        self.assertTrue(six["lead_only_benchmark"]["metadata_compatible"])
        direct = by_route["six_seconds", "cloud"]
        self.assertFalse(direct["reference_image_input_declared"])
        self.assertIn("NO_REFERENCE_IMAGE_INPUT_ON_THIS_ROUTE", direct["lead_only_benchmark"]["blockers"])
        local = by_route["local_ltx", "local"]
        self.assertEqual(local["short_probe"]["declared_source_seconds"], 2.042)
        self.assertFalse(local["lead_only_benchmark"]["metadata_compatible"])

    def test_missing_tools_or_policy_is_not_compatible(self):
        for cloud_allowed, ffprobe_present, blocker in (
            (True, False, "LOCAL_MEDIA_TOOLS_MISSING"),
            (False, True, "STUDIO_ROUTE_OR_POLICY_NOT_CONFIGURED"),
        ):
            with self.subTest(blocker=blocker):
                self.db = self.db.with_name(f"{blocker}.sqlite3")
                self._seed(cloud_allowed=cloud_allowed)
                with patch.object(film.render, "find_media_tool",
                                  side_effect=lambda tool: tool if tool == "ffmpeg" or ffprobe_present else None):
                    preflight = film.preflight("auto", db_path=self.db)
                self.assertEqual(preflight["missing_media_tools"], [] if ffprobe_present else ["ffprobe"])
                self.assertFalse(preflight["short_probe_metadata_compatible"])
                self.assertFalse(preflight["lead_only_benchmark_metadata_compatible"])
                self.assertEqual(preflight["runtime_status"], "NOT_CHECKED")
                six = next(route for route in preflight["routes"]
                           if (route["profile_id"], route["method"]) == ("six_seconds", "hybrid"))
                self.assertEqual(six["configuration_admitted"], cloud_allowed)
                self.assertEqual(six["lead_only_benchmark"]["blockers"], [blocker])

    def test_declared_longer_source_does_not_count_as_native_six_seconds(self):
        route = {"id": "eight_seconds", "model": "fixture", "method": "hybrid", "fps": 24, "max_frames": 192,
                 "input_modes": ["image-to-video"], "billable_durations_seconds": [8], "execution_ready": True}
        with (patch.object(model_hub, "production_candidates", return_value=(1, [route])),
              patch.object(film.render, "find_media_tool", return_value="fixture-tool")):
            result = film.preflight()
        self.assertTrue(result["short_probe_metadata_compatible"])
        self.assertFalse(result["lead_only_benchmark_metadata_compatible"])
        self.assertEqual(result["routes"][0]["lead_only_benchmark"]["blockers"], ["NO_DECLARED_NATIVE_SIX_SECOND_SOURCE"])

    def test_documented_short_probe_preserves_six_two_second_slots(self):
        guide = (Path(__file__).resolve().parents[1] / "docs" / "STUDIO_ACCEPTANCE.md").read_text(encoding="utf-8")
        script = guide.split("**Thử nhanh 12 giây:**", 1)[1].split("```text\n", 1)[1].split("```", 1)[0].strip()
        native = "\n".join(f"Cảnh {i + 1} ({i * 6}–{(i + 1) * 6} giây): Bắp nhìn điện thoại."
                           for i in range(3))
        for frames, idea, seconds, expected in ((49, script, 12, [48] * 6),
                                               (120, script, 12, [48] * 6),
                                               (120, native, 18, [72] * 6),
                                               (144, native, 18, [144] * 3)):
            job = {"brief": {"mode": "motion", "idea": idea, "duration_mode": "manual", "seconds": seconds},
                   "planning_output": {"fps": 24, "max_frames": frames, "resolution": [512, 288]}}
            with (self.subTest(max_frames=frames, seconds=seconds),
                  patch.object(draft_pipeline, "_ask", side_effect=AssertionError("Authored timing called a model"))):
                planned = draft_pipeline._duration_plan(job, None)
                self.assertEqual([shot["script_shot_frames"] for shot in planned["shots"]], expected)

    def test_cli_reports_empty_config_without_writing_or_decoding(self):
        out = io.StringIO()
        with (patch.object(model_hub, "DB_PATH", self.db),
              patch.object(sys, "argv", ["studio_film_benchmark", "--preflight"]),
              patch.object(film, "_inspect", side_effect=AssertionError("Preflight must not decode files")),
              redirect_stdout(out)):
            self.assertEqual(film.main(), 1)
        result = json.loads(out.getvalue())
        self.assertEqual(result["routes"], [])
        self.assertEqual(result["blockers"], ["NO_COMPATIBLE_VIDEO_ROUTE_IN_SCOPE"])
        self.assertFalse(self.db.exists())
        with (patch.object(sys, "argv", ["studio_film_benchmark", "owner/trial.json", "--preflight"]),
              patch.object(film, "benchmark") as scoring, redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as err):
            film.main()
        scoring.assert_not_called()
        self.assertEqual(err.exception.code, 2)
