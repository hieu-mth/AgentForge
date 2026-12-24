"""Local media/image review and explicit generation approvals."""
from agentforge.api.routes._shared import UNHANDLED


def handle(server, path, request, session=None):
    if path == "/api/film/drafts/start":
        if not server.allow_external_actions:
            raise PermissionError("Draft production requires external-tools mode")
        from agentforge.features.film_studio import draft_pipeline
        draft_pipeline.validate_submission_shape(request)
        return draft_pipeline.public_view(draft_pipeline.submit(request))
    if path.startswith("/api/film/drafts/"):
        parts = path.split("/")
        if len(parts) == 6 and parts[5] == "portrait":
            from agentforge.features.film_studio import draft_pipeline, draft_portrait
            if not server.allow_external_actions:
                raise PermissionError("Bật chế độ công cụ local trước khi xuất MP4 dọc.")
            return draft_portrait.export(draft_pipeline._read(parts[4]), request)
        if len(parts) == 6 and parts[5] == "audio-check":
            from agentforge.features.film_studio import draft_pipeline, draft_sound_check
            if not server.allow_external_actions:
                raise PermissionError("Bật chế độ công cụ local trước khi kiểm tra tiếng.")
            return draft_sound_check.inspect(draft_pipeline._read(parts[4]), request)
        if len(parts) == 6 and parts[5] == "motion-check":
            from agentforge.features.film_studio import draft_pipeline, draft_motion_check
            if not server.allow_external_actions:
                raise PermissionError("Bật chế độ công cụ local trước khi kiểm tra chuyển động.")
            return draft_motion_check.inspect(draft_pipeline._read(parts[4]), request)
        storyboard = {
            "storyboard-approve": {"sha256"},
            "storyboard-edit": {"sha256", "index", "description", "image_prompt", "motion_prompt"},
            "storyboard-add": {"sha256", "index", "description", "image_prompt", "motion_prompt"},
            "storyboard-remove": {"sha256", "index"},
            "storyboard-move": {"sha256", "index", "target"},
            "storyboard-rewrite": {"sha256", "index", "feedback"},
            "storyboard-regenerate": {"sha256", "index", "scope"},
            "storyboard-quality-repair": {"sha256", "video_sha", "max_repairs", "allow_cloud"},
            "storyboard-restore-edit": {"sha256"},
            "storyboard-duration": {"sha256", "seconds"},
            "storyboard-audio": {"sha256", "engine", "voice_name"},
            "storyboard-audio-local": {"sha256", "index", "asset", "start_frame"},
            "storyboard-audio-direct": {"sha256", "engine", "voice_name", "voices"},
            "storyboard-continuity": {"sha256"},
            "storyboard-blocking": {"sha256", "shot_ids", "cells"},
        }
        if len(parts) != 6 or parts[5] not in {"approve", "reject", "images-approve", "images-replace", "resume", "cancel", "delete", "visual-review", "visual-review-batch", "still-identity-review", "cloud-reconcile", "cloud-rejected", *storyboard}:
            raise ValueError("Unknown draft action")
        from agentforge.features.film_studio import draft_pipeline
        identifier, action = parts[4:]
        if action in {"resume", "images-approve", "storyboard-approve", "storyboard-rewrite", "storyboard-continuity", "storyboard-audio-direct", "storyboard-quality-repair", "visual-review", "visual-review-batch", "still-identity-review", "cloud-reconcile", "cloud-rejected"} and not server.allow_external_actions:
            raise PermissionError("Draft production requires external-tools mode")
        required = {"sha256"} if action in {"approve", "reject", "images-approve"} else storyboard.get(action, set())
        if action == "images-replace":
            required = {"sha256", "index", "data_base64"}
        if action == "cloud-reconcile":
            required = {"sha256", "motion_job", "provider_id", "request_sha", "owner_matched"}
        if action == "cloud-rejected":
            required = {"sha256", "motion_job", "request_sha", "provider_request_id", "owner_confirmed_rejected"}
        if action == "still-identity-review":
            required = {"sha256", "index", "allow_cloud"}
        if action == "visual-review":
            required = {"sha256", "video_sha", "index", "allow_cloud"}
        if action == "visual-review-batch":
            required = {"sha256", "video_sha", "max_reviews", "allow_cloud"}
        optional = {"caption", "scene_notes"} if action in {"storyboard-edit", "storyboard-add"} else set()
        if action in {"approve", "reject"}:
            optional.add("receipt_sha")
        if action == "storyboard-approve":
            optional.add("fit_sha")
        if action == "storyboard-edit":
            optional.update(("reference_override", "action_check", "character_ids"))
        if action == "storyboard-audio-direct":
            optional = {"generate_audio"}
        if action == "resume":
            optional = {"retry_motion_job", "retry_extra_seconds", "resume_motion_job"}
        if not required <= request.keys() <= required | optional:
            raise ValueError("Invalid draft action fields")
        if action in {"approve", "reject"}:
            reviewed = draft_pipeline.require_review_revision(draft_pipeline._read(identifier), request)
            watched = (session or {}).get("draft_previews", {}).get(identifier)
            if watched is None:
                raise PermissionError("Hãy mở bản dựng trước khi duyệt hoặc từ chối.")
            if watched != reviewed:
                raise draft_pipeline.StoryboardConflict(draft_pipeline.REOPEN_REVIEW_MESSAGE)
        result = draft_pipeline.act(identifier, action, request)
        if action in {"storyboard-approve", "images-approve"}:
            draft_pipeline._dispatch()
            return draft_pipeline.public_view(draft_pipeline._read(identifier))
        return draft_pipeline.public_view(result)
    if path == "/api/film/sequences/render":
        from agentforge.features.film_studio import film_sequence, production
        if not server.allow_external_actions:
            raise PermissionError("Cần bật chế độ công cụ local trước khi xuất phim.")
        if set(request) != {"ack", "film_slug", "episodes", "sequence_sha256"}:
            raise ValueError("Yêu cầu xuất phim không hợp lệ.")
        if request["ack"] != "ASSEMBLE_LOCAL_SEQUENCE":
            raise PermissionError("Cần xác nhận xuất MP4 local.")
        slug, episodes = request["film_slug"], request["episodes"]
        if not isinstance(episodes, list) or not 2 <= len(episodes) <= film_sequence.MAX_SEGMENTS:
            raise ValueError("Danh sách phân đoạn không hợp lệ.")
        sha = production._checksum(request["sequence_sha256"], "sequence SHA")
        key = (slug, tuple(episodes), sha)
        with server.auth_lock:
            if session is None or session.get("reviewed_film_sequence") != key:
                raise PermissionError("Cần kiểm tra lại đúng thứ tự và phiên bản phim trước khi xuất.")
            session.pop("reviewed_film_sequence")
        try:
            return film_sequence.render(slug, episodes, sha, confirmed=True)
        except FileExistsError:
            raise FileExistsError("Đã có thư mục cho phiên bản này; không ghi đè. Hãy kiểm tra file local.") from None
    if path in {"/api/film/productions/render", "/api/film/productions/voice"}:
        if not server.allow_external_actions:
            raise PermissionError("Explicit Owner external-process mode required")
        from agentforge.features.film_studio import production
        from agentforge import ops_control
        ops_control.require_active()
        action = "render" if path.endswith("/render") else "voice"
        mandatory = {"ack", "film_slug", "episode_id", "episode_sha"}
        expected = mandatory if action == "render" else mandatory | {"engine", "voice_name"}
        if not isinstance(request, dict) or set(request) != expected:
            raise ValueError("Unexpected film production action fields")
        if request["ack"] != ("ASSEMBLE_LOCAL_FILM" if action == "render"
                              else "SYNTHESIZE_LOCAL_VOICE"):
            raise PermissionError("Explicit film production consent required")
        slug, ident, sha = request["film_slug"], request["episode_id"], request["episode_sha"]
        key = (slug + ":" + ident) if isinstance(slug, str) and isinstance(ident, str) else ""
        if session is None or session.get("reviewed_film_productions", {}).get(key) != sha:
            raise PermissionError("Inspect exact episode SHA before producing output")
        if action == "render":
            return production.render(ident, slug, sha, confirmed=True)
        if request["engine"] not in {"windows", "piper"}:
            raise ValueError("Unsupported offline TTS engine")
        return production.voice(ident, slug, sha, engine=request["engine"],
                                voice_name=request["voice_name"], confirmed=True)
    if path in {"/api/film/motion/poll", "/api/film/motion/collect"}:
        if not server.allow_external_actions:
            raise PermissionError("Film runtime requires explicit external-capable Owner mode")
        from agentforge.features.film_studio.motion_verify import _job
        from agentforge.features.film_studio.motion_comfy import DB as motion_db
        from agentforge import ops_control
        ops_control.require_active()
        action = "poll" if path.endswith("/poll") else "collect"
        expected = ({"ack", "job_id", "plan_sha", "workflow_sha"} if action == "poll"
                    else {"ack", "job_id", "plan_sha", "workflow_sha", "filename"})
        if not isinstance(request, dict) or set(request) != expected:
            raise ValueError("Invalid motion action fields")
        if request.get("ack") != ("CHECK_LOCAL_COMFY_HISTORY" if action == "poll"
                                else "IMPORT_LOCAL_COMFY_MP4"):
            raise PermissionError("Owner must explicitly confirm motion action")
        job_id = request["job_id"]
        row = _job(job_id, motion_db)
        pair = {"plan_sha": row["plan_sha"], "workflow_sha": row["workflow_sha"]}
        if (session is None or session.get("reviewed_motion_jobs", {}).get(job_id) != pair
                or request["plan_sha"] != row["plan_sha"]
                or request["workflow_sha"] != row["workflow_sha"]):
            raise PermissionError("Inspect the exact motion job before acting")
        if action == "poll":
            from agentforge.features.film_studio.motion_comfy import job_status
            return job_status(job_id)
        import os
        from pathlib import Path
        from agentforge.features.film_studio.motion_verify import import_clip
        folder = os.environ.get("AGENTFORGE_COMFY_OUTPUT_DIR")
        if not folder:
            raise ValueError("Owner must configure local ComfyUI output directory")
        return import_clip(
            job_id=job_id, filename=request["filename"], output_dir=Path(folder),
            confirmed=True)
    if path == "/api/visuals/flux":
        if not server.allow_external_actions:
            raise PermissionError("Local ComfyUI requires external-tools mode")
        options = {"width", "height", "steps", "seed", "scene"}
        if (set(request) - options not in ({"prompt"}, {"prompt", "ack"})
                or ("ack" in request and request["ack"] != "GENERATE_AI_VISUALS")):
            raise ValueError("Invalid FLUX image request")
        from agentforge.features.media import flux_runtime
        from agentforge.ai.model_hub import local_inference_slot
        with local_inference_slot():
            return flux_runtime.generate(request["prompt"], automated="ack" not in request,
                                         **{key: request[key] for key in options & request.keys()})
    if path == "/api/visuals/approve":
        if (set(request) != {"job_id", "sha256"} or session is None
                or not isinstance(request["job_id"], str)
                or session.get("reviewed_visual_images", {}).get(request["job_id"]) != request["sha256"]):
            raise PermissionError("Preview the exact image before approving")
        from agentforge.features.media import visual_jobs
        return visual_jobs.approve(request["job_id"], request["sha256"])
    if path == "/api/visuals/generate":
        if not server.allow_external_actions:
            raise PermissionError("Local ComfyUI requires external-process mode")
        if (not isinstance(request, dict) or
                set(request) != {"ack", "purpose", "topic", "scenes", "checkpoint"}
                or request.get("ack") != "GENERATE_AI_VISUALS"):
            raise PermissionError("Explicit visual GPU batch approval required")
        from agentforge.ai.model_hub import local_inference_slot
        from agentforge.features.film_studio import draft_resources
        from agentforge.features.media import visual_jobs
        from agentforge.integrations import comfy_service, comfyui
        with local_inference_slot():
            draft_resources.require_gpu("image")
            comfy_service.require_other_queue_idle(comfyui.DEFAULT_PORT)
            comfy_service.require_idle_queue(comfyui.DEFAULT_PORT)
            return visual_jobs.submit(
                request["purpose"], request["topic"], request["scenes"],
                request["checkpoint"], confirm_generation=True)
    if path.startswith("/api/visuals/") and path.endswith("/collect"):
        if not server.allow_external_actions:
            raise PermissionError("Local ComfyUI collection requires external mode")
        if not isinstance(request, dict) or request != {"ack": "IMPORT_AI_VISUAL"}:
            raise PermissionError("Explicit Owner import confirmation required")
        from agentforge.features.media import visual_jobs
        parts = path.split("/")
        if len(parts) != 5:
            raise ValueError("Invalid image job route")
        from agentforge.ai.model_hub import local_inference_slot
        with local_inference_slot():
            return visual_jobs.collect(parts[3], confirm_import=True)
    return UNHANDLED
