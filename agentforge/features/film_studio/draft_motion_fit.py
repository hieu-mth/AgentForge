"""Metadata-only fit check for an authored storyboard created without a bound video route."""
import hashlib
import json

from agentforge.features.film_studio import draft_timeline, studio_runtime


def applies(job):
    return (job.get("status") == "STORYBOARD_REVIEW" and job.get("deferred_media_binding") is True
            and not job.get("production_plan") and bool(job.get("planning_output"))
            and job.get("brief", {}).get("mode") == "motion"
            and bool((job.get("duration_plan") or {}).get("content_scene_count")))


def _minimum_segments(job, frames, cap):
    """Keep authored scene boundaries, plus existing creative angles when available."""
    count = job["duration_plan"]["content_scene_count"]
    for_scene = {}
    for_angle = {}
    angles_known = bool(job["duration_plan"].get("creative_plan"))
    for scene, length in zip(job["board"]["scenes"], frames, strict=True):
        authored, angle = scene.get("content_scene"), scene.get("creative_shot")
        if type(authored) is not int or not 1 <= authored <= count:
            return None
        for_scene[authored] = for_scene.get(authored, 0) + length
        if type(angle) is int and angle >= 1:
            key = (authored, angle)
            for_angle[key] = for_angle.get(key, 0) + length
        else:
            angles_known = False
    if len(for_scene) != count:
        return None
    budgets = (for_angle if angles_known else for_scene).values()
    return sum((length + cap - 1) // cap for length in budgets)


def check(job, profile, output=None):
    result = {"storyboard_sha": job["storyboard_sha"]}
    if profile is None:
        return {**result, "status": "NO_MODEL", "message":
                "Chưa có model chuyển động được phân công. Phân công ở AI điều phối rồi kiểm tra lại."}
    spec = output or studio_runtime.motion_adapter(profile).output_profile(profile)
    fps = studio_runtime.job_output(job).fps
    seconds = job["brief"]["seconds"]
    result.update(model=profile["model"], fps=spec.fps, max_frames=spec.max_frames)
    if spec.fps != fps:
        return {**result, "status": "REPLAN", "message":
                f"Storyboard đã xem dùng {fps} fps, nhưng model hiện tại dùng {spec.fps} fps. "
                "Cần lập storyboard theo đúng model; bản đang xem không bị đổi."}
    frames = [scene.get("frames") for scene in job["board"]["scenes"]]
    _, ceiling = draft_timeline.duration_limits(seconds, True, spec)
    result["max_segments"] = ceiling
    if all(type(frame) is int and frame > 0 for frame in frames) and sum(frames) == seconds * spec.fps:
        minimum = _minimum_segments(job, frames, spec.max_frames)
        if minimum is not None:
            result["min_segments"] = minimum
        if minimum is not None and minimum > ceiling:
            return {**result, "status": "OVER_BUDGET", "message":
                    f"{seconds} giây cần ít nhất {minimum} shot để giữ ranh giới cảnh/góc quay; giới hạn {ceiling} shot. "
                    f"Model tối đa {spec.max_frames} frame/shot ở {spec.fps} fps. Chọn model khác hoặc chia video."}
        if all(frame <= spec.max_frames for frame in frames) and len(frames) <= ceiling:
            # The current approved creative compilation must still be exact.
            candidate = {**job, "motion_plan": {"output": {
                "fps": spec.fps, "max_frames": spec.max_frames, "resolution": spec.resolution}}}
            try:
                compatible = draft_timeline.storyboard_layout(candidate, len(frames)) == frames
            except ValueError:
                compatible = False
            if compatible:
                binding = studio_runtime.routing_identity({"film.motion": profile}, moving=True)["film.motion"]
                digest = hashlib.sha256(json.dumps([job["storyboard_sha"], binding, spec.fps, spec.max_frames,
                                                    spec.resolution], separators=(",", ":")).encode()).hexdigest()
                return {**result, "status": "MATCH", "fit_sha": digest, "message":
                        f"{len(frames)} shot đã xem khớp giới hạn {spec.max_frames} frame/shot ở {spec.fps} fps. "
                        "Chỉ kiểm tra timeline; chưa kiểm tra máy chạy model hay chất lượng đầu ra."}
    return {**result, "status": "REPLAN", "message":
            f"Timeline đã xem không giữ được cấu trúc shot với giới hạn {spec.max_frames} frame/shot "
            f"ở {spec.fps} fps. Cần lập storyboard theo model hiện tại; Studio không tự cắt hay chia cảnh."}

def bind_reference(result, image_profile):
    """Bind reference-compatible image assignment to the same metadata proof."""
    if result["status"] != "MATCH":
        return result
    identity = studio_runtime.routing_identity({"image.generate": image_profile}, moving=True)["image.generate"]
    digest = hashlib.sha256(json.dumps([result["fit_sha"], identity],
                                        separators=(",", ":")).encode()).hexdigest()
    return {**result, "fit_sha": digest}
