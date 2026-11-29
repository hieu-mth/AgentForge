"""Source-aware editorial trial: reuse verified motion clips, never generate media."""
import hashlib
import json
import tempfile
from contextlib import nullcontext
from pathlib import Path

from agentforge import ops_control
from agentforge.ai import model_hub
from agentforge.features.film_studio import draft_quality, draft_timeline, studio_runtime, studio_vision
from agentforge.features.media import render
from agentforge.paths import ensure_local_root

MAX_SHOTS = 8


def supported(job):
    # This first trial does not retime synchronized audio.
    return (job.get("brief", {}).get("mode") == "motion"
            and not job.get("audio_plan")
            and not (job.get("production_plan", {}).get("method") in {"cloud", "hybrid"}
                     and job.get("production_plan", {}).get("native_audio", True)))


def independent(scenes, index):
    return (scenes[index].get("continuity_plan", {}).get("transition") != "CONTINUE"
            and (index + 1 == len(scenes)
                 or scenes[index+1].get("continuity_plan", {}).get("transition") != "CONTINUE"))


def validate_window(value, source_frames, target_frames):
    if (not isinstance(value, dict) or set(value) != {"start_frame", "end_frame", "reason"}
            or type(value["start_frame"]) is not int or type(value["end_frame"]) is not int
            or not 0 <= value["start_frame"] < value["end_frame"] <= source_frames
            or value["end_frame"] - value["start_frame"] < target_frames
            or not isinstance(value["reason"], str) or not 1 <= len(value["reason"].strip()) <= 350):
        raise ValueError("AI editor returned an invalid source frame window.")
    return value


def current(job, index):
    scenes = job["board"]["scenes"]
    scene = scenes[index]
    edit = scene.get("edit_window")
    if not edit:
        return None
    if (not supported(job) or not independent(scenes, index)
            or edit.get("motion_sha") != scene.get("motion_sha")
            or not scene.get("motion_sha") or edit.get("target_frames") != scene["frames"]):
        return None
    source = edit.get("source_frames")
    if type(source) is not int or not scene["frames"] <= source <= studio_runtime.job_output(job).max_frames:
        raise ValueError("Invalid editorial source frame count.")
    validate_window({key: edit[key] for key in ("start_frame", "end_frame", "reason")}, source, scene["frames"])
    return edit


def video_filter(edit, frames, fps):
    """Select exactly target frames from the chosen source interval at normal output FPS.

    Longer source windows are accelerated by evenly sampling existing frames.
    No generated frames, time padding, or changes to the approved shot duration.
    """
    start, end = edit["start_frame"], edit["end_frame"]
    count = end - start
    return (f"trim=start_frame={start}:end_frame={end},"
            f"select=eq(n\\,floor(selected_n*{count}/{frames})),"
            f"setpts=N/({fps}*TB),fps={fps},trim=end_frame={frames},setsar=1")


def source_count(clip, folder, maximum):
    probe = render.find_media_tool("ffprobe")
    if not probe:
        raise ValueError("FFprobe required for source editing.")
    reply = render._run_process([probe, "-v", "error", "-select_streams", "v:0",
        "-count_frames", "-show_entries", "stream=nb_read_frames", "-of", "json", str(clip)],
        cwd=folder, timeout=90)
    try:
        count = int(json.loads(reply.stdout)["streams"][0]["nb_read_frames"])
    except (ValueError, TypeError, IndexError, KeyError):
        raise ValueError("Cannot verify source frame count.") from None
    if not 1 <= count <= maximum:
        raise ValueError("Source frame count exceeds approved video contract.")
    return count


def source_sheet(job, index, clip, count):
    from agentforge.features.film_studio import draft_pipeline as draft
    points = sorted({i * (count-1) // 6 for i in range(7)})
    expression = "+".join("eq(n\\," + str(frame) + ")" for frame in points)
    items = []
    with tempfile.TemporaryDirectory(dir=draft._folder(job["id"]), prefix="edit-") as tmp:
        folder = ensure_local_root(Path(tmp))
        render._run_process([render._ffmpeg(), "-nostdin", "-v", "error", "-xerror", "-threads", "1",
            "-i", str(clip), "-vf", "select=" + expression + ",scale=320:180:force_original_aspect_ratio=decrease",
            "-fps_mode", "vfr", "-frames:v", str(len(points)), "-an", "-threads", "1",
            str(folder / "sample-%02d.png")], cwd=folder, timeout=90)
        for i, frame in enumerate(points, 1):
            path = ensure_local_root(folder / f"sample-{i:02d}.png")
            if not path.is_file() or not 1 <= path.stat().st_size <= 1024 * 1024:
                raise ValueError("Cannot extract verified source samples.")
            items.append((path.read_bytes(), f"SOURCE FRAME {frame}"))
    # Revalidate source bytes after extraction.
    studio_runtime.motion_artifacts(job).clip_path(job["board"]["scenes"][index])
    return draft_quality._sheet(items), points


def propose(job, data):
    from agentforge.features.film_studio import draft_pipeline as draft
    draft_quality._check_current(job, data)
    if not supported(job):
        raise ValueError("Thử nghiệm dựng lại chỉ hỗ trợ phim chuyển động chưa có âm thanh đồng bộ.")
    if type(data.get("allow_cloud")) is not bool:
        raise ValueError("Explicit cloud vision consent required.")
    with draft.video_path(job).open("rb") as stream:
        draft.verify_video(job, stream)
    ops_control.require_active()
    revision, profile, limit = model_hub.vision_binding()
    cloud = model_hub.is_cloud(profile)
    if cloud and not data["allow_cloud"]:
        raise PermissionError("Cần xác nhận gửi frame mẫu cho AI cloud.")
    scenes = job["board"]["scenes"]
    output = studio_runtime.job_output(job)
    adapter = studio_runtime.motion_artifacts(job)
    candidates = []
    for index, scene in enumerate(scenes):
        if not independent(scenes, index) or not scene.get("motion_sha") or current(job, index):
            continue
        clip = adapter.clip_path(scene)
        count = source_count(clip, draft._folder(job["id"]), output.max_frames)
        if count > scene["frames"]:
            candidates.append((index, clip, count))
    candidates = candidates[:MAX_SHOTS]
    if not candidates:
        raise ValueError("Không có clip nguồn dư thời lượng và độc lập phù hợp để thử dựng lại.")
    if cloud and job.get("cloud_calls", 0) + len(candidates) > min(limit, job.get("cloud_call_limit", limit)):
        raise ValueError("Không đủ ngân sách AI cloud để phân tích các clip nguồn.")
    proposals = []
    with (nullcontext() if cloud else model_hub.local_inference_slot()):
        for index, clip, count in candidates:
            scene = scenes[index]
            sheet, points = source_sheet(job, index, clip, count)
            ops_control.require_active()
            if model_hub.vision_binding() != (revision, profile, limit):
                raise ValueError("Model Hub changed during source review.")
            if cloud:
                job.update(cloud_calls=job.get("cloud_calls", 0)+1,
                           cloud_call_limit=min(limit, job.get("cloud_call_limit", limit)))
                draft._save(job)
            context = {"description": scene["description"], "motion_prompt": scene.get("motion_prompt"),
                       "continuity": job["board"]["continuity"],
                       "previous_shot": scenes[index-1]["description"] if index else None,
                       "next_shot": scenes[index+1]["description"] if index+1 < len(scenes) else None,
                       "fps": output.fps, "source_frames": count, "target_frames": scene["frames"],
                       "sample_frames": points}
            value = validate_window(studio_vision.suggest_edit(profile, context, sheet), count, scene["frames"])
            if (value["start_frame"], value["end_frame"]) == (0, scene["frames"]):
                continue
            proposals.append((index, {**value, "source_frames": count, "target_frames": scene["frames"],
                "motion_sha": scene["motion_sha"], "model_id": profile["id"],
                "sample_frames": points, "sheet_sha": hashlib.sha256(sheet).hexdigest()}))
    return proposals
