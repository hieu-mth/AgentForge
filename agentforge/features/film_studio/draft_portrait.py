"""CPU-only portrait derivatives of the exact verified Studio draft."""
import hashlib
import json
import os
import re
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock

from agentforge import ops_control
from agentforge.features.film_studio import draft_pipeline, draft_timeline, short_export
from agentforge.features.media import render
from agentforge.paths import ensure_local_root

CHOICES = ("pad", *short_export._CROP_POSITIONS)
HEX = re.compile(r"[0-9a-f]{64}")
PLAN_ID = re.compile(r"[0-9a-f]{24}")
LOCK = Lock()
MAX_VARIANTS = 12


def _hex(value):
    if not isinstance(value, str) or not HEX.fullmatch(value):
        raise ValueError("Mã phiên bản xuất không hợp lệ.")
    return value


def _directory(job):
    if job.get("status") not in {"REVIEW", "APPROVED"}:
        raise ValueError("Chỉ xuất dọc từ bản dựng đang chờ duyệt hoặc đã duyệt.")
    source = _hex(job.get("video_sha"))
    receipt = _hex(job.get("receipt_sha"))
    edition = draft_pipeline._sha((source + receipt).encode())[:32]
    return ensure_local_root(draft_pipeline.video_path(job).parent / "portrait" / edition)


def _timeline(job):
    receipt = json.loads(draft_pipeline.verified_receipt(job))
    scenes = job["board"]["scenes"]
    frames = [item["frames"] for item in scenes]
    fps = draft_timeline.job_fps(job)
    technical = receipt["technical"]
    if (receipt["video_sha"] != job["video_sha"]
            or receipt["storyboard_sha"] != job["approved_storyboard_sha"]
            or receipt["version"] != job["storyboard_version"]
            or technical["fps"] != fps or type(fps) is not int or not 1 <= fps <= 60
            or not 1 <= len(frames) <= 32 or any(type(n) is not int or n < 1 for n in frames)
            or sum(frames) != technical["frames_decoded"] or sum(frames) > 60 * fps
            or [(s.get("shot_id"), s["frames"]) for s in receipt["shots"]]
               != [(s.get("shot_id"), s["frames"]) for s in scenes]):
        raise ValueError("Timeline không khớp biên nhận video.")
    return scenes, frames, fps, receipt


def _filter(modes, frames, fps, captions):
    """One crop branch with frame-resolved x; optional padded view selected by PTS."""
    width, height = short_export.WIDTH, short_export.HEIGHT
    pts = f"setpts=N/({fps}*TB)"
    suffix = (",subtitles=captions.srt:force_style='FontName=Arial,FontSize=16,"
              "MarginL=16,MarginR=16,MarginV=32,Outline=2'" if captions else "")
    if all(mode == "pad" for mode in modes):
        return f"[0:v:0]{pts},{short_export._FILTER}{suffix}[out]"
    ends = []
    pad_windows = []
    index = 0
    for mode, count in zip(modes, frames, strict=True):
        if mode == "pad":
            # Mid-frame bounds avoid timebase rounding around the visual cut.
            pad_windows.append(f"between(t,{(index-.5)/fps:.9f},{(index+count-.5)/fps:.9f})")
        index += count
        ends.append(index)
    x = "(iw-ow)/2"
    for mode, end in reversed(list(zip(modes, ends, strict=True))):
        position = short_export._CROP_POSITIONS.get(mode, "(iw-ow)/2")
        x = f"if(lt(n,{end}),{position},{x})"
    cropped = (f"scale={width}:{height}:force_original_aspect_ratio=increase:force_divisible_by=2,"
               f"crop={width}:{height}:x='{x}':y=(ih-oh)/2,setsar=1")
    if not pad_windows:
        return f"[0:v:0]{pts},{cropped}{suffix}[out]"
    mask = "+".join(pad_windows)
    return (f"[0:v:0]{pts},split[wide][full];[wide]{cropped}[crop];[full]{short_export._FILTER}[pad];"
            f"[crop][pad]overlay=shortest=1:enable='{mask}'{suffix}[out]")


def _caption_file(job, scenes, fps, receipt):
    original = draft_timeline.captions(scenes, fps)
    if not original or not (draft_pipeline._sha(original) == job.get("subtitle_sha") == receipt["subtitle_sha"]):
        raise ValueError("Không có phụ đề khớp với phiên bản video này.")
    # Render literal caption words, not subtitle timing/position markup supplied as text.
    plain = [{**scene, "caption": " ".join((scene.get("caption") or "").splitlines()).translate(
        str.maketrans("<>{}\\", "‹›｛｝＼"))} for scene in scenes]
    return draft_timeline.captions(plain, fps)


def _report(job, plan, digest, frames, captions):
    return {"url": f"/api/film/drafts/{job['id']}/portrait-{plan}-{digest}",
            "video_sha": digest, "source_sha": job["video_sha"], "frames": frames,
            "width": short_export.WIDTH, "height": short_export.HEIGHT, "burn_captions": captions}


def _verify_output(stream, digest):
    if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
        raise ValueError("MP4 dọc không còn khớp mã kiểm tra.")


def download(job, asset):
    plan, digest = asset.split("-")
    if not PLAN_ID.fullmatch(plan):
        raise ValueError("Mã cấu hình xuất không hợp lệ.")
    path = ensure_local_root(_directory(job) / (plan + "-" + _hex(digest) + ".mp4"))
    return path, lambda stream: _verify_output(stream, digest)


def export(job, request):
    if set(request) != {"ack", "video_sha", "receipt_sha", "framing", "burn_captions"}:
        raise ValueError("Yêu cầu xuất dọc không hợp lệ.")
    if request["ack"] != "EXPORT_LOCAL_PORTRAIT":
        raise PermissionError("Cần xác nhận xuất MP4 bằng FFmpeg trên máy.")
    if request["video_sha"] != job.get("video_sha") or request["receipt_sha"] != job.get("receipt_sha"):
        raise ValueError("Bản dựng đã đổi. Mở lại video để xuất đúng phiên bản.")
    root = _directory(job)
    scenes, frames, fps, receipt = _timeline(job)
    modes, captions = request["framing"], request["burn_captions"]
    if (not isinstance(modes, list) or len(modes) != len(frames)
            or any(mode not in CHOICES for mode in modes) or type(captions) is not bool):
        raise ValueError("Chọn một khung cho mỗi cảnh.")
    caption_data = _caption_file(job, scenes, fps, receipt) if captions else None
    if not LOCK.acquire(blocking=False):
        raise ValueError("Đang xuất một bản dọc. Chờ xong rồi thử lại.")
    try:
        ops_control.require_active()
        source = draft_pipeline.video_path(job)
        with source.open("rb") as stream:
            draft_pipeline.verify_video(job, stream)
        plan = draft_pipeline._sha(json.dumps([1, modes, captions]).encode())[:24]
        root.mkdir(parents=True, exist_ok=True)
        for prior in root.glob(plan + "-*.mp4"):
            digest = _hex(prior.stem.split("-")[-1])
            with ensure_local_root(prior).open("rb") as stream:
                _verify_output(stream, digest)
            return _report(job, plan, digest, sum(frames), captions)
        if sum(1 for _ in root.glob("*.mp4")) >= MAX_VARIANTS:
            raise ValueError("Bản dựng này đã có 12 bản dọc. Dọn tệp hậu kỳ cũ trên máy trước khi xuất thêm.")
        ffprobe = render.find_media_tool("ffprobe")
        if not ffprobe:
            raise ValueError("Cần ffprobe trên máy để kiểm tra file xuất.")
        ffmpeg = render._ffmpeg()
        if captions:
            filters = render._run_process([ffmpeg, "-hide_banner", "-filters"], cwd=root, timeout=15).stdout
            if not re.search(r"(?m)^\s*[.A-Z]{3}\s+subtitles\s+", filters):
                raise ValueError("FFmpeg này thiếu bộ lọc phụ đề libass. Bỏ chọn in chữ hoặc cài bản có libass.")
        before, audio = short_export._probe(ffprobe, source)
        if (int(before["nb_read_frames"]) != sum(frames)
                or before.get("sample_aspect_ratio") not in (None, "N/A", "1:1")
                or any(int(s.get("rotation", 0)) % 360 for s in before.get("side_data_list", []))):
            raise ValueError("Khung hình nguồn không khớp timeline Studio.")
        with TemporaryDirectory(prefix=".export-", dir=root) as tmp:
            folder = ensure_local_root(Path(tmp))
            temporary = folder / "portrait.mp4"
            if caption_data:
                (folder / "captions.srt").write_bytes(caption_data)
            render._run_process(
                [ffmpeg, "-nostdin", "-n", "-v", "error", "-xerror", "-i", str(source),
                 "-filter_complex_threads", "1", "-filter_complex", _filter(modes, frames, fps, captions),
                 "-map", "[out]", "-map", "0:a:0?", "-map_metadata", "-1", "-map_chapters", "-1",
                 "-c:v", "libx264", "-preset", "fast", "-threads", "2", "-crf", "19", "-pix_fmt", "yuv420p",
                 "-fps_mode", "passthrough", "-c:a", "copy", "-movflags", "+faststart", str(temporary)],
                cwd=folder, timeout=180)
            after, output_audio = short_export._probe(ffprobe, temporary)
            if ((after["width"], after["height"], after["codec_name"]) !=
                    (short_export.WIDTH, short_export.HEIGHT, "h264") or output_audio != audio
                    or int(after["nb_read_frames"]) != sum(frames) or temporary.stat().st_size > draft_pipeline.MAX_VIDEO):
                raise ValueError("Bản dọc không đạt kiểm tra hình hoặc tiếng.")
            render._run_process([ffmpeg, "-nostdin", "-v", "error", "-xerror", "-i", str(temporary),
                                 "-map", "0:v:0", "-map", "0:a:0?", "-f", "null", "-"], cwd=folder, timeout=120)
            with source.open("rb") as stream:
                draft_pipeline.verify_video(job, stream)
            digest = short_export._sha(temporary)
            os.link(temporary, ensure_local_root(root / f"{plan}-{digest}.mp4"))
        return _report(job, plan, digest, sum(frames), captions)
    except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
        raise ValueError("Không xuất được MP4 dọc. Kiểm tra FFmpeg, dung lượng đĩa và bộ lọc phụ đề.") from error
    finally:
        LOCK.release()
