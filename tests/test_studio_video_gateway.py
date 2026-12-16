import io
import json
from pathlib import Path
import shutil
import tempfile
import unittest
from contextlib import closing, nullcontext
from unittest.mock import MagicMock, patch

from agentforge.ai import model_hub, orchestrator_policy
from agentforge.features.film_studio import (
    cloud_media_assets, draft_motion_cloud as motion, draft_pipeline as draft, studio_cloud, studio_runtime,
    studio_video_gateway as gateway,
)
from agentforge.features.film_studio.draft_resources import ResourceBlocked
from agentforge.features.film_studio.studio_contracts import ProviderRequestError
from agentforge.features.media import render

PROFILE = {"id": "pilot_video", "provider": "video_gateway", "model": "vendor/new-model:preview",
           "enabled": True, "base_url": "https://video.example.com/v1", "video_seconds": 5,
           "video_input": "both"}
REMOTE_ID = "7bc4da17-1e92-4e70-8ec8-b3d8d2947dc3"


class VideoGatewayTests(unittest.TestCase):
    def test_custom_model_eligible_only_for_its_declared_video_routes(self):
        profile = model_hub.validate_profile(PROFILE, preview=True)
        self.assertIs(studio_runtime.motion_adapter(profile), motion)
        self.assertEqual(motion._profile_seconds(49, profile), 5)
        self.assertEqual(motion.output_profile(profile).max_frames, 120)
        self.assertEqual(model_hub._video_methods(profile, motion), ("cloud", "hybrid"))
        self.assertEqual(model_hub._video_methods({**profile, "video_input": gateway.IMAGE}, motion), ("hybrid",))
        for provider in ("chatgpt", "openai", "anthropic", "ollama"):
            with self.subTest(provider=provider), self.assertRaises(ValueError):
                studio_runtime.motion_adapter({"provider": provider, "model": "fixture"})
            self.assertIsNotNone(studio_runtime.text_adapter({"provider": provider, "model": "fixture"}))
        for change in ({"video_seconds": True}, {"video_seconds": 16}, {"video_input": ["both"]},
                       {"api_key_env": "KEY"}, {"submit_path": "another-target"},
                       {"base_url": "https://127.0.0.1/v1"}, {"base_url": "https://x.example.com:8080/v1"},
                       {"base_url": "https://x.example.com/v1/../internal"},
                       {"base_url": "https://x.example.com/v1%2Fjobs"}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                model_hub.validate_profile({**profile, **change}, preview=True)

    def test_payload_and_poll_strict_identity(self):
        from PIL import Image
        image = io.BytesIO()
        Image.new("RGB", (5, 5)).save(image, format="PNG")
        body = gateway.payload(PROFILE["model"], "Bắp quay đầu", 5, image=image.getvalue())
        self.assertEqual(body["image_mime"], "image/png")
        self.assertEqual(body["input_mode"], gateway.IMAGE)
        row = {"provider_id": REMOTE_ID, "model": PROFILE["model"]}
        with patch.object(gateway, "_request", return_value={"id": REMOTE_ID, "model": PROFILE["model"]}) as req:
            self.assertEqual(gateway.submit_video(body, None, gateway.IMAGE), REMOTE_ID)
            req.assert_called_once_with("POST", "/jobs", None, body)
            with self.assertRaises(ValueError):
                gateway.submit_video(body, None, gateway.TEXT)
        for result in ({**row, "id": "another"}, {"id": REMOTE_ID, "model": "ghost", "status": "completed"},
                       {"id": REMOTE_ID, "model": PROFILE["model"], "status": "completed"}):
            with self.subTest(result=result), patch.object(gateway, "_request", return_value=result):
                with self.assertRaises(ProviderRequestError):
                    gateway.poll_video(row, None)

    def test_request_pins_public_ip_validates_tls_and_does_not_follow_redirect(self):
        key = gateway.Credential("video.example.com", "/v1", "secret-fixture")
        conn, tls, sock = MagicMock(), MagicMock(), MagicMock()
        conn.getresponse.return_value.status = 302
        with (patch.object(gateway.http.client, "HTTPSConnection", return_value=conn),
              patch.object(gateway.socket, "create_connection", return_value=sock) as connect,
              patch.object(gateway, "_public_addresses", return_value=["8.8.8.8"]),
              patch.object(gateway.ssl, "create_default_context", return_value=tls)):
            with self.assertRaises(ProviderRequestError) as error:
                gateway._request("POST", "/jobs", key, {"model": PROFILE["model"]})
            connect.assert_called_once_with(("8.8.8.8", 443), timeout=60)
            tls.wrap_socket.assert_called_once_with(sock.__enter__.return_value, server_hostname=key.host)
            self.assertEqual(conn.request.call_count, 1)
            self.assertFalse(error.exception.rejected)
            self.assertNotIn(key.token, str(error.exception))
        with (patch.object(gateway, "_public_addresses", side_effect=ValueError("Not public")),
              patch.object(gateway.socket, "create_connection") as connect):
            with self.assertRaises(ValueError):
                gateway._request("GET", "/jobs/" + REMOTE_ID, key)
            connect.assert_not_called()

    def test_pending_gateway_jobs_pin_endpoint_even_with_same_custom_model(self):
        ident, production = "d"*32, "e"*32
        scope = gateway.ledger_scope(PROFILE)
        with tempfile.TemporaryDirectory() as tmp, patch.object(motion, "DB", Path(tmp)/"cloud.db"):
            with closing(motion._db(True)) as conn, conn:
                conn.execute("INSERT INTO jobs VALUES (?,?,?,?,?,?,?,?,?)",
                             (ident, production, gateway.TEXT, PROFILE["model"], 5,
                              "c"*64, "SUBMITTING", None, None))
                conn.execute("INSERT INTO job_scopes VALUES (?,?)", (ident, scope))
            job = {"id": "a"*32, "motion_plan": studio_runtime.motion_identity(motion, PROFILE), "board": {"scenes": []}}
            with self.assertRaises(ResourceBlocked):
                motion.require_resolved_ledger(job)
            other = {**PROFILE, "base_url": "https://other.example.com/v1"}
            motion.require_resolved_ledger({**job, "motion_plan": studio_runtime.motion_identity(motion, other)})
            with patch.object(gateway, "_request", side_effect=AssertionError("must not send")):
                with self.assertRaises(ValueError):
                    motion.recover_provider_id(
                        {"id": production, "status": "NEEDS_RECONCILIATION",
                         "board": {"scenes": [{"motion_job": ident}]}},
                        {"motion_job": ident, "provider_id": REMOTE_ID, "owner_matched": True, "request_sha": "c"*64},
                        other,
                    )
            self.assertEqual(motion._row(ident)["scope"], scope)
            self.assertEqual(motion._row(ident)["state"], "SUBMITTING")

    def test_custom_gateway_through_real_studio_approval_and_mp4_verification(self):
        if not all(render.find_media_tool(tool) for tool in ("ffmpeg", "ffprobe")):
            self.skipTest("FFmpeg fixture requires installed media tools")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture = root / "fixture.mp4"
            render._run_process([render._ffmpeg(), "-nostdin", "-v", "error", "-f", "lavfi",
                "-i", "color=c=blue:s=1280x720:r=24:d=5", "-c:v", "libx264", "-threads", "1",
                "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(fixture)], cwd=root, timeout=90)
            with (patch.object(model_hub, "DB_PATH", root/"hub.db"),
                  patch.object(draft, "DB", root/"draft.db"),
                  patch.object(draft, "WORKSPACE_DIR", root/"workspace"),
                  patch.object(motion, "DB", root/"cloud.db"),
                  patch.object(draft, "_dispatch"),
                  patch.object(draft, "_measured", side_effect=lambda *a, **k: nullcontext()),
                  patch.object(model_hub, "local_inference_slot", side_effect=lambda: nullcontext()),
                  patch.object(model_hub.cloud_credentials, "protect_api_key", return_value="Zml4dHVyZQ=="),
                  patch.object(model_hub.cloud_credentials, "unprotect_api_key", return_value="fixture-key"),
                  patch.object(draft.ops_control, "require_active"),
                  patch.object(draft.characters, "list_characters", return_value={"characters": []})):
                writer = {"id": "writer", "provider": "anthropic", "enabled": True,
                          "model": "claude-fixture", "base_url_env": "TEST_API_BASE", "api_key_env": "TEST_API_KEY"}
                model_hub.change("SAVE_MODEL_PROFILE", expected_revision=0, profile=writer)
                model_hub.change("SAVE_MODEL_PROFILE", expected_revision=1, profile=PROFILE, api_key="fixture-key")
                model_hub.change("SET_MODEL_ROUTE", expected_revision=2, task_id="general.text", model_ref="writer")
                model_hub.change("SET_MODEL_ROUTE", expected_revision=3, task_id="film.storyboard", model_ref="writer")
                policy = orchestrator_policy.defaults()
                policy["permissions"].update(plan=True, assign_models=True, call_cloud=True, run_tools=True)
                policy["tools"] = ["ffmpeg"]
                model_hub.change("SAVE_ORCHESTRATOR", expected_revision=4, policy=policy)
                plan = {"estimated_duration_seconds": 4, "production_feasibility": "feasible",
                        "duration_reasoning": "Hai hành động ngắn.", "shots": [
                            {"action": "Mèo nhìn cửa.", "reason": "Mở đầu", "suggested_seconds": 2},
                            {"action": "Mèo bước đi.", "reason": "Tiếp nối", "suggested_seconds": 2}]}
                shots = [{"title": "Mèo", "continuity": "Cùng căn phòng", "description": desc,
                          "image_prompt": prompt, "audio": "Quiet"}
                         for desc, prompt in (("Mèo nhìn cửa", "Cat looks at door"),
                                              ("Mèo bước đi", "Cat walks away"))]
                ids = iter((REMOTE_ID, "617e0061-1163-48a5-add8-6332b4dc365b"))
                posted = []

                def request(method, path, key, body=None):
                    self.assertEqual(key.host, "video.example.com")
                    if method == "POST":
                        self.assertEqual(path, "/jobs")
                        posted.append(body)
                        return {"id": next(ids), "model": body["model"]}
                    return {"id": path.rsplit("/", 1)[1], "model": PROFILE["model"], "status": "completed",
                            "video_url": "https://cdn.example.com/clip.mp4"}

                with (patch.object(gateway, "_request", side_effect=request) as network,
                      patch.object(cloud_media_assets, "_download",
                                   side_effect=lambda _, target: shutil.copyfile(fixture, target)),
                      patch.object(studio_cloud, "infer_structured", side_effect=[plan, *shots])):
                    job = draft.submit({"id": "a"*32, "idea": "Mèo nhìn cửa rồi bước đi.",
                                        "seconds": None, "scene_count": None, "ratio": "16:9",
                                        "mode": "motion", "duration_mode": "auto",
                                        "route_strategy": "cloud", "max_cloud_seconds": 12})
                    draft._work(job, nullcontext())
                    job = draft._read(job["id"])
                    self.assertEqual(job["status"], "STORYBOARD_REVIEW", job.get("error"))
                    network.assert_not_called()
                    draft._storyboard_action(job, "storyboard-approve", {"sha256": job["storyboard_sha"]})
                    draft._work(job, nullcontext())
                result = draft._read(job["id"])
                self.assertEqual(result["status"], "REVIEW", result.get("error"))
                self.assertEqual(result["cloud_motion_seconds"], 10)
                self.assertEqual([(body["model"], body["input_mode"], body["duration_seconds"]) for body in posted],
                                 [(PROFILE["model"], gateway.TEXT, 5)] * 2)
                receipt = json.loads(draft.verified_receipt(result))
                self.assertEqual(receipt["technical"]["frames_decoded"], 96)
                self.assertFalse(receipt["technical"]["audio_track_present"])
