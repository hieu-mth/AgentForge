"""CPU-only portrait derivatives of the exact verified Studio draft."""
import hashlib
import json
import os
import re
import subprocess
from fractions import Fraction
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock

from agentforge import ops_control
from agentforge.features.film_studio import draft_pipeline, draft_source_windows, draft_timeline, local_portrait_editions, short_export
from agentforge.features.media import render
from agentforge.paths import ensure_local_root

CHOICES = ("pad", *short_export._CROP_POSITIONS)
HEX = re.compile(r"[0-9a-f]{64}")
PLAN_ID = re.compile(r"[0-9a-f]{24}")
LOCK = Lock()
MAX_VARIANTS = 12
CAPTION_WIDTH, CAPTION_HEIGHT = 960, 320
SPEEDS = (100, 125)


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


def _filter(modes, frames, fps, captions, video="[0:v:0]"):
    """One crop branch with frame-resolved x; optional padded view selected by PTS."""
    width, height = short_export.WIDTH, short_export.HEIGHT
    pts = f"setpts=N/({fps}*TB)"
    ends = []
    pad_windows = []
    index = 0
    for mode, count in zip(modes, frames, strict=True):
        if mode == "pad":
            # Mid-frame bounds avoid timebase rounding around the visual cut.
            pad_windows.append(f"between(t,{(index-.5)/fps:.9f},{(index+count-.5)/fps:.9f})")
        index += count
        ends.append(index)
    label = "framed" if captions else "out"
    if all(mode == "pad" for mode in modes):
        graph = f"{video}{pts},{short_export._FILTER}[{label}]"
    else:
        x = "(iw-ow)/2"
        for mode, end in reversed(list(zip(modes, ends, strict=True))):
            position = short_export._CROP_POSITIONS.get(mode, "(iw-ow)/2")
            x = f"if(lt(n,{end}),{position},{x})"
        cropped = (f"scale={width}:{height}:force_original_aspect_ratio=increase:force_divisible_by=2,"
                   f"crop={width}:{height}:x='{x}':y=(ih-oh)/2,setsar=1")
        if not pad_windows:
            graph = f"{video}{pts},{cropped}[{label}]"
        else:
            mask = "+".join(pad_windows)
            graph = (f"{video}{pts},split[wide][full];[wide]{cropped}[crop];[full]{short_export._FILTER}[pad];"
                     f"[crop][pad]overlay=shortest=1:enable='{mask}'[{label}]")
    if captions:
        y = str((len(ends)-1)*CAPTION_HEIGHT)
        for i, end in reversed(list(enumerate(ends[:-1]))):
            y = f"if(lt(n,{end}),{i*CAPTION_HEIGHT},{y})"
        # Give both overlay inputs the same finite frame count. An infinite
        # atlas can keep the graph live after the paced output stops consuming.
        graph += (f";[1:v:0]tpad=stop_mode=clone:stop={index-1},{pts},"
                  f"crop={CAPTION_WIDTH}:{CAPTION_HEIGHT}:x=0:y='{y}'[letters];"
                  f"[framed][letters]overlay=x=(W-w)/2:y=H-h-235:shortest=1[out]")
    return graph


def _verify_captions(job, scenes, fps, receipt):
    original = draft_timeline.captions(scenes, fps)
    if not original or not (draft_pipeline._sha(original) == job.get("subtitle_sha") == receipt["subtitle_sha"]):
        raise ValueError("Không có phụ đề khớp với phiên bản video này.")


def _wrap(text, font, width):
    rows = []
    line = ""
    for word in text.split():
        candidate = (line + " " + word).strip()
        if font.getlength(candidate) <= width:
            line = candidate
            continue
        if line:
            rows.append(line)
        line = ""
        for char in word:
            if line and font.getlength(line + char) > width:
                rows.append(line)
                line = ""
            line += char
    return "\n".join([*rows, line])


def _caption_atlas(scenes, path):
    # Rasterize literal text with the existing local media dependency. This also
    # works with Windows FFmpeg builds without the libass subtitles filter.
    try:
        from PIL import Image, ImageDraw, ImageFont
    except ImportError as error:
        raise ValueError("Cần gói media (Pillow) trên máy để in phụ đề.") from error
    candidates = [
        Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts" / "arial.ttf",
        Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
        Path("/System/Library/Fonts/Supplemental/Arial.ttf"),
    ]
    font_path = next((p for p in candidates if p.is_file()), None)
    if font_path is None:
        raise ValueError("Không tìm thấy font Arial hoặc DejaVu Sans có dấu tiếng Việt.")
    fonts = [ImageFont.truetype(str(font_path), size) for size in (62, 54, 48, 42, 36)]
    atlas = Image.new("RGBA", (CAPTION_WIDTH, CAPTION_HEIGHT*len(scenes)))
    draw = ImageDraw.Draw(atlas)
    for slot, scene in enumerate(scenes):
        text = scene.get("caption") or ""
        if not text.strip():
            continue
        for font in fonts:
            lines = _wrap(text, font, CAPTION_WIDTH - 40)
            l, t, r, b = draw.multiline_textbbox((0, 0), lines, font=font, align="center", spacing=8, stroke_width=4)
            if r-l <= CAPTION_WIDTH-16 and b-t <= CAPTION_HEIGHT-16:
                break
        else:
            raise ValueError("Phụ đề quá dài để đọc trong khung dọc. Hãy rút gọn.")
        draw.multiline_text(((CAPTION_WIDTH-r+l)/2-l, (slot+1)*CAPTION_HEIGHT-b-8),
                            lines, fill="white", font=font, align="center", spacing=8,
                            stroke_width=4, stroke_fill="black")
    atlas.save(path)


def _plan_id(modes, captions, speed, windows):
    # Preserve established cache keys, including the source-window field order.
    ordered = [{key: item[key] for key in ("index", "shot_id", "motion_sha", "start_frame")} for item in windows]
    key = [4, modes, captions, speed, ordered] if ordered else (
        [2, modes, captions] if speed == 100 else [3, modes, captions, speed])
    return draft_pipeline._sha(json.dumps(key).encode())[:24]


def _report(job, plan, digest, frames, captions, speed, fps, windows, audio):
    return {"url": f"/api/film/drafts/{job['id']}/portrait-{plan}-{digest}",
            "video_sha": digest, "source_sha": job["video_sha"], "frames": frames, "audio_track_present": audio,
            "width": short_export.WIDTH, "height": short_export.HEIGHT, "burn_captions": captions,
            **({"source_windows": windows} if windows else {}),
            "speed_percent": speed, "seconds": round(frames / fps, 3)}


def _verify_output(stream, digest):
    if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
        raise ValueError("MP4 dọc không còn khớp mã kiểm tra.")


def download(job, asset):
    plan, digest = asset.split("-")
    if not PLAN_ID.fullmatch(plan):
        raise ValueError("Mã cấu hình xuất không hợp lệ.")
    path = ensure_local_root(_directory(job) / (plan + "-" + _hex(digest) + ".mp4"))
    return path, lambda stream: _verify_output(stream, digest)


def _faster_audio(ffprobe, path, seconds, fps):
    """AAC priming may shift packet edges; the playable stream must stay in sync."""
    result = render._run_process([ffprobe, "-v", "error", "-select_streams", "a:0",
        "-show_entries", "stream=duration", "-of", "json", str(path)], cwd=path.parent, timeout=30)
    try:
        duration = float(json.loads(result.stdout)["streams"][0]["duration"])
    except (KeyError, TypeError, ValueError, IndexError):
        raise ValueError("Không đo được độ dài track âm thanh bản dọc.") from None
    if not abs(duration - seconds) <= 2 / fps:
        raise ValueError("Track âm thanh bản dọc không khớp tốc độ đã chọn.")


def _clock_candidate(job, receipt, speed, windows, source_count, output_count, fps):
    plan = job.get("production_plan") or {}
    native = ((receipt.get("audio") or {}).get("mode") == "CLOUD_NATIVE"
              or (plan.get("method") in {"cloud", "hybrid"} and plan.get("native_audio", True)
                  and not job.get("audio_plan")))
    # Captions only composite and pacing already establishes its output ticks.
    # Whole-second lengths avoid rounding in the MP4 edit list, without
    # changing the speed, picture timestamps or audio.
    return (job["brief"].get("mode") == "motion" and speed in (100, 125) and not native
            and not windows and source_count % fps == output_count % fps == 0)


def _canonical_video_ticks(ffprobe, path, count, fps):
    """Prove one source packet per approved tick; average FPS alone admits VFR."""
    try:
        result = render._run_process(
            [ffprobe, "-v", "error", "-select_streams", "v:0", "-read_intervals", f"%+#{count + 1}",
             "-show_packets", "-show_entries", "stream=time_base:packet=pts,duration",
             "-of", "json", str(path)], cwd=path.parent, timeout=10)
        value = json.loads(result.stdout)
        ticks = Fraction(value["streams"][0]["time_base"]) * fps
        packets = sorted((int(row["pts"]), int(row["duration"])) for row in value["packets"])
        return len(packets) == count and all(
            pts * ticks == index and duration * ticks == 1 for index, (pts, duration) in enumerate(packets))
    except (ArithmeticError, IndexError, KeyError, OSError, RuntimeError, TypeError, ValueError,
            subprocess.TimeoutExpired):
        return False  # Historical or unprovable timestamps keep their existing export path.


def _duration_mux_args(ffmpeg, cwd, fps):
    try:
        result = render._run_process([ffmpeg, "-hide_banner", "-bsfs"], cwd=cwd, timeout=15)
        if "setts" in result.stdout.split():
            # Keep presentation/decoding timestamps, frame payload and copied audio.
            # Supplying packet duration gives the final MP4 sample a full tick.
            return ["-bsf:v", f"setts=pts=PTS:dts=DTS:duration=round(1/({fps}*TB))"]
    except (OSError, RuntimeError, subprocess.TimeoutExpired):
        pass
    return []


def export(job, request):
    required = {"ack", "video_sha", "receipt_sha", "framing", "burn_captions"}
    if not required <= request.keys() <= required | {"speed_percent", "source_windows"}:
        raise ValueError("Yêu cầu xuất dọc không hợp lệ.")
    speed = request.get("speed_percent", 100)
    if type(speed) is not int or speed not in SPEEDS:
        raise ValueError("Chọn tốc độ xuất 1× hoặc 1,25×.")
    if request["ack"] != "EXPORT_LOCAL_PORTRAIT":
        raise PermissionError("Cần xác nhận xuất MP4 bằng FFmpeg trên máy.")
    if request["video_sha"] != job.get("video_sha") or request["receipt_sha"] != job.get("receipt_sha"):
        raise ValueError("Bản dựng đã đổi. Mở lại video để xuất đúng phiên bản.")
    root = _directory(job)
    scenes, frames, fps, receipt = _timeline(job)
    windows = draft_source_windows.validate(job, receipt, request.get("source_windows", []))
    modes, captions = request["framing"], request["burn_captions"]
    source_count = sum(frames)
    output_count = source_count if speed == 100 else (source_count * 4 + 2) // 5
    seconds = output_count / fps
    if (not isinstance(modes, list) or len(modes) != len(frames)
            or any(mode not in CHOICES for mode in modes) or type(captions) is not bool):
        raise ValueError("Chọn một khung cho mỗi cảnh.")
    if captions:
        _verify_captions(job, scenes, fps, receipt)
    if not LOCK.acquire(blocking=False):
        raise ValueError("Đang xuất một bản dọc. Chờ xong rồi thử lại.")
    try:
        ops_control.require_active()
        source = draft_pipeline.video_path(job)
        with source.open("rb") as stream:
            draft_pipeline.verify_video(job, stream)
        paths = draft_source_windows.verified_paths(job, windows)
        plan = _plan_id(modes, captions, speed, windows)
        root.mkdir(parents=True, exist_ok=True)
        for prior in root.glob(plan + "-*.mp4"):
            digest = _hex(prior.stem.split("-")[-1])
            with ensure_local_root(prior).open("rb") as stream:
                _verify_output(stream, digest)
            # Bind the track warning to this cached MP4, not another edition.
            from agentforge.features.film_studio import draft_sound_check
            try:
                audio = draft_sound_check.has_track(prior)
            except (ValueError, OSError, KeyError, RuntimeError, subprocess.TimeoutExpired):
                audio = None  # MP4 is still verified; do not infer silence.
            report = _report(job, plan, digest, output_count, captions, speed, fps, windows, audio)
            token = local_portrait_editions.export_token(prior, job, prior.stem)
            return {**report, **({"portrait_receipt_sha": token} if token else {})}
        if sum(1 for _ in root.glob("*.mp4")) >= MAX_VARIANTS:
            raise ValueError("Bản dựng này đã có 12 bản dọc. Dọn tệp hậu kỳ cũ trên máy trước khi xuất thêm.")
        ffprobe = render.find_media_tool("ffprobe")
        if not ffprobe:
            raise ValueError("Cần ffprobe trên máy để kiểm tra file xuất.")
        ffmpeg = render._ffmpeg()
        before, audio = short_export._probe(ffprobe, source)
        if (int(before["nb_read_frames"]) != source_count
                or before.get("sample_aspect_ratio") not in (None, "N/A", "1:1")
                or any(int(s.get("rotation", 0)) % 360 for s in before.get("side_data_list", []))):
            raise ValueError("Khung hình nguồn không khớp timeline Studio.")
        mux_clock = []
        if (_clock_candidate(job, receipt, speed, windows, source_count, output_count, fps)
                and _canonical_video_ticks(ffprobe, source, source_count, fps)):
            mux_clock = _duration_mux_args(ffmpeg, root, fps)
        with TemporaryDirectory(prefix=".export-", dir=root) as tmp:
            folder = ensure_local_root(Path(tmp))
            temporary = folder / "portrait.mp4"
            caption_input = []
            if captions:
                atlas = folder / "captions.png"
                _caption_atlas(scenes, atlas)
                caption_input = ["-framerate", str(fps), "-i", str(atlas)]
            output = "[out]"
            audio_input = []
            audio_map = "0:a:0?"
            if speed == 125:
                # Keep four out of every five source frames, with a centered drop.
                # Count = round(4N/5) even for an incomplete final group. The
                # filters drain through natural EOF instead of cutting a live overlay.
                pace = f";[out]select='not(eq(mod(n,5),2))',setpts=N/({fps}*TB)[paced]"
                output = "[paced]"
                if audio:
                    # Finish the audio filter in its own bounded process. FFmpeg
                    # 8 on Windows can stall when early audio EOF and a video
                    # framesync overlay are scheduled in the same process.
                    paced_audio = folder / "paced-audio.m4a"
                    render._run_process(
                        [ffmpeg, "-nostdin", "-n", "-v", "error", "-xerror", "-i", str(source),
                         "-map", "0:a:0", "-map_metadata", "-1", "-map_chapters", "-1", "-vn",
                         "-af", f"atempo=1.25,apad=whole_dur={seconds:.9f},asetpts=N/SR/TB",
                         "-t", f"{seconds:.9f}", "-threads", "1", "-c:a", "aac", "-b:a", "160k",
                         str(paced_audio)],
                        cwd=folder, timeout=60)
                    audio_input = ["-i", str(paced_audio)]
                    audio_map = f"{2 if captions else 1}:a:0"
            inserts, prefix, video = [], "", "[0:v:0]"
            if windows:
                if audio and not job.get("audio_plan"):
                    raise ValueError("Không đổi đoạn hình khi chưa xác định được nguồn tiếng.")
                inserts, prefix, video = draft_source_windows.overlay(
                    windows, paths, 1 + int(captions) + int(bool(audio_input)), ffprobe, before, frames, fps)
            graph = prefix + _filter(modes, frames, fps, captions, video)
            if speed == 125:
                graph += pace
            render._run_process(
                [ffmpeg, "-nostdin", "-n", "-v", "error", "-xerror", "-i", str(source),
                 *caption_input, *audio_input, *inserts,
                 "-filter_complex_threads", "1", "-filter_complex", graph,
                 "-map", output, "-map", audio_map, "-map_metadata", "-1", "-map_chapters", "-1",
                 "-c:v", "libx264", "-preset", "fast", "-threads", "2", "-crf", "19", "-pix_fmt", "yuv420p",
                 "-fps_mode", "passthrough", *mux_clock, "-c:a", "copy", "-movflags", "+faststart", str(temporary)],
                cwd=folder, timeout=180)
            after, output_audio = short_export._probe(ffprobe, temporary)
            if ((after["width"], after["height"], after["codec_name"]) !=
                    (short_export.WIDTH, short_export.HEIGHT, "h264") or output_audio != audio
                    or int(after["nb_read_frames"]) != output_count or temporary.stat().st_size > draft_pipeline.MAX_VIDEO):
                raise ValueError("Bản dọc không đạt kiểm tra hình hoặc tiếng.")
            if mux_clock:
                try:
                    video_duration = int(after["duration_ts"]) * Fraction(after["time_base"])
                except (ArithmeticError, KeyError, TypeError, ValueError) as error:
                    raise ValueError("Không đo được thời lượng hình của bản dọc.") from error
                if video_duration != Fraction(output_count, fps):
                    raise ValueError("Thời lượng hình bản dọc không khớp timeline.")
            if speed == 125 and audio:
                _faster_audio(ffprobe, temporary, seconds, fps)
            render._run_process([ffmpeg, "-nostdin", "-v", "error", "-xerror", "-i", str(temporary),
                                 "-map", "0:v:0", "-map", "0:a:0?", "-f", "null", "-"], cwd=folder, timeout=120)
            with source.open("rb") as stream:
                draft_pipeline.verify_video(job, stream)
            if paths != draft_source_windows.verified_paths(job, windows):
                raise ValueError("Clip nguồn đã thay đổi khi xuất.")
            digest = short_export._sha(temporary)
            target = ensure_local_root(root / f"{plan}-{digest}.mp4")
            os.link(temporary, target)
            report = _report(job, plan, digest, output_count, captions, speed, fps, windows, output_audio)
            try:
                report["portrait_receipt_sha"] = local_portrait_editions.capture_export(
                    target, job, report, modes, fps, after["duration"])
            except (KeyError, OSError, TypeError, ValueError):
                # A finished MP4 is usable even if its optional edition record cannot be saved.
                pass
        return report
    except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
        raise ValueError("Không xuất được MP4 dọc. Kiểm tra FFmpeg, dung lượng đĩa và bộ lọc phụ đề.") from error
    finally:
        LOCK.release()
