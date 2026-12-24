"""Advisory, explicit owner-triggered QA of the exact still and locked shot reference."""
import hashlib
from contextlib import nullcontext

from agentforge import ops_control
from agentforge.ai import model_hub
from agentforge.features.film_studio import character_references, draft_quality, studio_vision
from agentforge.features.media import visual_jobs


def _binding(job, scene):
    from agentforge.features.film_studio import draft_pipeline as draft
    pin = draft._reference_for_shot(job, scene)
    return {"image_review_sha": job.get("image_review_sha"),
            "shot_id": scene["shot_id"], "asset_sha": scene.get("asset"),
            "reference": pin}


def current_reviews(job):
    """Only project advice about still bytes belonging to the current receipt."""
    if job.get("status") != "IMAGE_REVIEW":
        return {}
    reports = job.get("still_identity_reviews", {})
    result = {}
    for index, scene in enumerate(job["board"]["scenes"]):
        if index not in job.get("image_review_shots", []):
            continue
        report = reports.get(scene["shot_id"])
        if not report:
            continue
        try:
            binding = _binding(job, scene)
        except (ValueError, KeyError):
            continue
        if binding["reference"] and all(report.get(key) == value for key, value in binding.items()):
            result[scene["shot_id"]] = report
    return result


def review(job, data):
    from agentforge.features.film_studio import draft_pipeline as draft
    if type(data.get("allow_cloud")) is not bool:
        raise ValueError("Explicit cloud reference review consent required")
    _, indexes = draft._require_image_review(job, data.get("sha256"))
    scenes = job["board"]["scenes"]
    index = draft._number(data["index"], 0, len(scenes)-1)
    scene = scenes[index]
    if index not in indexes:
        raise ValueError("Cảnh này không dùng ảnh nguồn riêng.")
    binding = _binding(job, scene)
    pin = binding["reference"]
    if not pin:
        raise ValueError("Cảnh này chưa có ảnh tham chiếu nhân vật đã khóa.")
    ops_control.require_active()
    revision, profile, limit = model_hub.vision_binding(require_ffmpeg=False)
    cloud = model_hub.is_cloud(profile)
    if cloud and not data["allow_cloud"]:
        raise PermissionError("Cần xác nhận gửi ảnh tham chiếu và ảnh nguồn cho model cloud.")
    refs = character_references.production_images(pin)
    # Only selected, verified shot references, in role order; no unrelated photos.
    items = [(draft.image(job, index), "SOURCE STILL")]
    items.extend((payload, "LOCKED REFERENCE " + item["role"].upper())
                 for (payload, _), item in zip(refs, pin["images"], strict=True))
    sheet = draft_quality._sheet(items, size=(320, 320))
    context = {
        "subject": job.get("cast", {}).get(pin["character_id"], {}).get("name"),
        "shot": {key: scene[key] for key in ("description", "shot_description", "image_prompt",
                                                "creative_camera") if key in scene},
    }
    with (nullcontext() if cloud else model_hub.local_inference_slot()):
        # Same profile/revision, no model switch after consent or before reservation.
        with model_hub.media_probe_dispatch(profile, revision):
            with draft.comfy_service.LOCK:
                current = draft._read(job["id"])
                if (draft._cancellation(job["id"]) or current.get("status") != "IMAGE_REVIEW"
                        or current.get("image_review_sha") != binding["image_review_sha"]):
                    raise draft.StoryboardConflict("Ảnh nguồn không còn chờ duyệt.")
                if cloud:
                    limit = min(limit, job.get("cloud_call_limit", limit))
                    used = job.get("cloud_calls", 0)
                    if used >= limit:
                        raise ValueError("Đã hết ngân sách lượt gọi AI cloud của production.")
                    job.update(cloud_calls=used+1, cloud_call_limit=limit)
                    draft._save(job)
            result = studio_vision.compare_source_identity(profile, context, sheet)
    report = {**result, **binding, "scope": "LOCKED_REFERENCE_STILL_ADVISORY",
              "model_id": profile["id"], "model": profile["model"], "provider": profile["provider"],
              "model_revision": revision, "contact_sheet_sha": hashlib.sha256(sheet).hexdigest(),
              "created_at": visual_jobs._now()}
    # Cancellation is a concurrent path; never resurrect a cancelled draft.
    with draft.comfy_service.LOCK:
        current = draft._read(job["id"])
        if (draft._cancellation(job["id"]) or current.get("status") != "IMAGE_REVIEW"
                or current.get("image_review_sha") != binding["image_review_sha"]):
            raise draft.StoryboardConflict("Ảnh nguồn không còn chờ duyệt.")
        current["still_identity_reviews"] = {**current_reviews(current), scene["shot_id"]: report}
        draft._save(current)
    return current
