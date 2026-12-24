"""Local low-change evidence, not a semantic motion quality verdict."""
import json
import math
import re
import subprocess
from threading import Lock

from agentforge import ops_control
from agentforge.features.media import render

NOISE_DB = -40
MIN_SECONDS = 0.7
LOCK = Lock()
_EVENT = re.compile(r"lavfi\.freezedetect\.freeze_(start|end):\s*([^\s]+)")


def _ranges(log, fps, frames):
    ranges = []
    start = None

    def frame(value):
        value = float(value) * fps
        if not math.isfinite(value) or abs(value-round(value)) > 0.02:
            raise ValueError("FFmpeg returned an invalid low-change timestamp")
        return round(value)

    def close(end):
        if start is None or not 0 <= start < end <= frames or end-start < MIN_SECONDS*fps-0.01:
            raise ValueError("FFmpeg returned an invalid low-change interval")
        ranges.append({"start_frame": start, "end_frame": end})

    for event, value in _EVENT.findall(log):
        index = frame(value)
        if event == "start":
            if start is not None or index < 0 or (ranges and index < ranges[-1]["end_frame"]):
                raise ValueError("FFmpeg returned overlapping low-change intervals")
            start = index
        else:
            close(index)
            start = None
    if start is not None:
        close(frames)
    return ranges


def _scan(path, fps, frames):
    result = render._run_process(
        [render._ffmpeg(), "-hide_banner", "-nostdin", "-nostats", "-v", "info",
         "-xerror", "-threads", "1", "-filter_threads", "1", "-i", str(path),
         "-map", "0:v:0", "-an", "-sn", "-dn", "-t", "61",
         "-vf", f"settb=1/{fps},setpts=N,freezedetect=n={NOISE_DB}dB:d={MIN_SECONDS}",
         "-fps_mode", "passthrough", "-progress", "pipe:1", "-f", "null", "-"],
        cwd=path.parent, timeout=60)
    decoded = re.findall(r"(?m)^frame=(\d+)$", result.stdout)
    if not decoded or int(decoded[-1]) != frames or "progress=end" not in result.stdout:
        raise ValueError("Số frame đọc được không khớp biên nhận.")
    return _ranges(result.stderr, fps, frames)


def inspect(job, body):
    from agentforge.features.film_studio import draft_pipeline as draft, draft_timeline
    if set(body) != {"ack", "video_sha", "receipt_sha"} or body["ack"] != "CHECK_LOCAL_MOTION":
        raise ValueError("Yêu cầu kiểm tra chuyển động không hợp lệ.")
    if (job.get("status") not in {"REVIEW", "APPROVED", "REJECTED"} or not job.get("receipt_sha")
            or not job.get("video_sha") or body["video_sha"] != job["video_sha"]
            or body["receipt_sha"] != job["receipt_sha"]):
        raise ValueError("Bản dựng đã đổi. Mở lại đúng video trước khi kiểm tra.")
    if not LOCK.acquire(blocking=False):
        raise ValueError("Đang kiểm tra chuyển động của video khác.")
    try:
        ops_control.require_active()
        receipt = json.loads(draft.verified_receipt(job))
        tech = receipt["technical"]
        fps, frames = tech["fps"], tech["frames_decoded"]
        if (receipt["video_sha"] != job["video_sha"] or receipt["production_id"] != job["id"]
                or receipt["version"] != job.get("storyboard_version")
                or type(fps) is not int or not 1 <= fps <= 120 or type(frames) is not int
                or not 1 <= frames <= draft_timeline.MAX_DURATION_SECONDS*fps):
            raise ValueError("Biên nhận không có timeline frame hợp lệ.")
        path = draft.video_path(job)
        with path.open("rb") as stream:
            draft.verify_video(job, stream)
        ranges = _scan(path, fps, frames)
        with path.open("rb") as stream:
            draft.verify_video(job, stream)
    except (OSError, KeyError, TypeError, RuntimeError, subprocess.TimeoutExpired) as error:
        raise ValueError("Không đo được chuyển động. Kiểm tra tệp video và FFmpeg trên máy.") from error
    finally:
        LOCK.release()
    return {"scope": "LOW_CHANGE_ADVISORY", "video_sha": body["video_sha"],
            "receipt_sha": body["receipt_sha"], "fps": fps, "frames": frames,
            "noise_db": NOISE_DB, "minimum_seconds": MIN_SECONDS, "ranges": ranges}
