"""Read-only sound diagnostics for the exact local media a Studio owner reviews."""
import json
import math
import re
import subprocess
from threading import Lock

from agentforge import ops_control
from agentforge.features.media import render
from agentforge.paths import ensure_local_root

# A deliberately conservative peak check, not a loudness/mix-quality target.
FLOOR_DBFS = -50
LOCK = Lock()


def has_track(path):
    path = ensure_local_root(path)
    ffprobe = render.find_media_tool("ffprobe")
    if not ffprobe:
        raise ValueError("Cần ffprobe trên máy để kiểm tra track âm thanh.")
    result = render._run_process(
        [ffprobe, "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=index",
         "-of", "json", str(path)], cwd=path.parent, timeout=20)
    return bool(json.loads(result.stdout)["streams"])


def _signal(path):
    if not has_track(path):
        return "NO_TRACK"
    # Audio only. Read at most the Studio timeline limit + one second for mux
    # padding. No PCM temp file, FFmpeg shell, or combined video filter graph.
    result = render._run_process(
        [render._ffmpeg(), "-hide_banner", "-nostdin", "-nostats", "-v", "info",
         "-xerror", "-threads", "1", "-i", str(path), "-map", "0:a:0", "-vn", "-sn", "-dn",
         "-t", "61", "-af", "astats=measure_perchannel=none:measure_overall=Peak_level+Number_of_samples",
         "-f", "null", "-"], cwd=path.parent, timeout=30)
    peak = re.findall(r"(?m)^\[Parsed_astats_0 [^\n]*\] Peak level dB: (\S+)$", result.stderr)
    count = re.findall(r"(?m)^\[Parsed_astats_0 [^\n]*\] Number of samples: (\d+)$", result.stderr)
    if len(peak) != 1 or len(count) != 1 or int(count[0]) <= 0:
        raise ValueError("FFmpeg không trả đủ mẫu âm thanh để kiểm tra.")
    level = float(peak[0])
    if not math.isfinite(level) and level != -math.inf:
        raise ValueError("Không đo được mức tín hiệu âm thanh.")
    return "BELOW_THRESHOLD" if level <= FLOOR_DBFS else "SIGNAL"


def inspect(job, body):
    from agentforge.features.film_studio import draft_pipeline, draft_portrait

    required = {"ack", "video_sha", "receipt_sha"}
    if not required <= body.keys() <= required | {"portrait_asset"}:
        raise ValueError("Yêu cầu kiểm tra âm thanh không hợp lệ.")
    if body["ack"] != "CHECK_LOCAL_SOUND":
        raise PermissionError("Cần chọn kiểm tra âm thanh trên máy.")
    if job.get("status") not in {"REVIEW", "APPROVED"} or body["receipt_sha"] != job.get("receipt_sha"):
        raise ValueError("Bản dựng đã đổi. Mở lại đúng video để kiểm tra tiếng.")
    digest = draft_portrait._hex(body["video_sha"])
    if "portrait_asset" in body:
        asset = body["portrait_asset"]
        if not isinstance(asset, str) or not asset.endswith("-" + digest) or len(asset) != 89:
            raise ValueError("Mã bản dọc không khớp video đang xem.")
        path, verify = draft_portrait.download(job, asset)
    else:
        if digest != job.get("video_sha"):
            raise ValueError("Mã video không khớp bản dựng đang xem.")
        path = draft_pipeline.video_path(job)

        def verify(stream):
            draft_pipeline.verify_video(job, stream)

    if not LOCK.acquire(blocking=False):
        raise ValueError("Đang kiểm tra tiếng của video khác. Chờ xong rồi thử lại.")
    try:
        ops_control.require_active()
        draft_pipeline.verified_receipt(job)

        def check_bytes():
            if not 0 < path.stat().st_size <= draft_pipeline.MAX_VIDEO:
                raise ValueError("Tệp video vượt giới hạn kiểm tra âm thanh.")
            with path.open("rb") as stream:
                verify(stream)

        check_bytes()
        status = _signal(path)
        check_bytes()
    except (OSError, KeyError, RuntimeError, subprocess.TimeoutExpired) as error:
        raise ValueError("Không kiểm tra được tiếng. Kiểm tra tệp video, FFmpeg và ffprobe trên máy.") from error
    finally:
        LOCK.release()
    return {"video_sha": digest, "status": status, "threshold_dbfs": FLOOR_DBFS}
