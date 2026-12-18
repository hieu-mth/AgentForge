"""Intake and edition proof for an exact Owner-provided MP4, never a draft render."""
from __future__ import annotations

import hashlib
import json
import math
import os
import re
import subprocess
import time
from datetime import datetime, timezone
from fractions import Fraction
from itertools import islice
from pathlib import Path
from tempfile import TemporaryDirectory

from agentforge.features.film_studio import local_portrait_editions as shelf
from agentforge.features.media import render
from agentforge.paths import ensure_local_root

MAX_BYTES = 16 * 1024 * 1024
MIN_BYTES = 1024
MAX_SECONDS = 30
MAX_FRAMES = MAX_SECONDS * 60
MAX_EDITIONS = 8  # Separate from draft-derived metadata records; at most 128 MiB.
FORMAT = "agentforge.owner-portrait-mp4.v1"
SOURCE_KIND = "owner_mp4"
TECH_KEYS = {"width", "height", "frames", "stream_seconds", "audio_track_present"}
_BRANDS = {"isom", "iso2", "iso4", "iso5", "iso6", "mp41", "mp42", "avc1", "M4V "}
# Forced demuxer, no external data references (including file aliases), no network protocols.
_INPUT = ["-protocol_whitelist", "file", "-f", "mov", "-enable_drefs", "0",
          "-use_absolute_path", "0", "-probesize", "2097152", "-max_pixels", "2359296"]
BAD_MEDIA = ("Chỉ nhận MP4 H.264 dọc 9:16, tối đa 1080 × 1920, 30 giây, 60 fps; "
             "âm thanh AAC hoặc không có âm thanh.")


def _run(tool, args, *, timeout, before_tool):
    executable = render.find_media_tool(tool)
    if not executable:
        raise ValueError("Cần cài FFmpeg và ffprobe local để kiểm tra MP4.")
    if before_tool is not None:
        before_tool()
    try:
        result = subprocess.run([executable, "-v", "error", "-max_alloc", "67108864", *args],
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, timeout=timeout, check=False)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ValueError("Không kiểm tra xong MP4 bằng FFmpeg local.") from exc
    if result.returncode or len(result.stdout) > 65536:
        raise ValueError("Không giải mã được toàn bộ MP4. " + BAD_MEDIA)
    return result.stdout


def _geometry(width, height):
    return (type(width) is int and type(height) is int and 144 <= width <= 1080
            and width * 16 == height * 9)


def _seconds(seconds):
    return type(seconds) in (float, int) and math.isfinite(seconds) and 0 < seconds <= MAX_SECONDS


def probe(path, *, before_tool=None):
    # Gate dimensions, stream count, duration and codecs BEFORE the full decode.
    raw = _run("ffprobe", [*_INPUT, "-show_entries", "stream=codec_type,codec_name,width,height,"
                          "pix_fmt,avg_frame_rate,duration,sample_aspect_ratio,sample_rate,channels:"
                          "stream_side_data=rotation:format=duration:format_tags=major_brand",
                          "-of", "json", "-i", str(path)], timeout=10, before_tool=before_tool)
    try:
        info = json.loads(raw)
        streams = info["streams"]
        videos = [s for s in streams if s["codec_type"] == "video"]
        audios = [s for s in streams if s["codec_type"] == "audio"]
        if len(videos) != 1 or len(audios) > 1 or len(streams) != 1 + len(audios):
            raise ValueError
        video = videos[0]
        width, height = video["width"], video["height"]
        video_seconds = float(video["duration"])
        total_seconds = float(info["format"]["duration"])
        if (info["format"]["tags"]["major_brand"] not in _BRANDS
                or not _geometry(width, height) or video["codec_name"] != "h264"
                or video["pix_fmt"] != "yuv420p"
                or video.get("sample_aspect_ratio") not in (None, "N/A", "1:1")
                or any(item.get("rotation", 0) != 0 for item in video.get("side_data_list", []))
                or not _seconds(video_seconds) or not _seconds(total_seconds)
                or not 0 < Fraction(video["avg_frame_rate"]) <= 60):
            raise ValueError
        if audios:
            audio = audios[0]
            if (audio["codec_name"] != "aac" or not _seconds(float(audio["duration"]))
                    or not 1 <= audio["channels"] <= 2
                    or not 8000 <= int(audio["sample_rate"]) <= 48000):
                raise ValueError
    except (ValueError, KeyError, TypeError, ZeroDivisionError) as exc:
        raise ValueError(BAD_MEDIA) from exc

    raw = _run("ffmpeg", ["-nostdin", "-nostats", "-stats_period", "1", "-progress", "pipe:1",
                          "-xerror", "-err_detect", "explode", "-threads", "2", "-filter_threads", "1",
                          *_INPUT, "-i", str(path), "-map", "0:v:0", "-map", "0:a:0?",
                          "-fps_mode", "passthrough", "-frames:v", str(MAX_FRAMES + 1),
                          "-f", "null", "-"], timeout=30, before_tool=before_tool)
    decoded = re.findall(rb"(?m)^frame=([0-9]+)\r?$", raw)
    if not decoded or not raw.rstrip().endswith(b"progress=end") or not 1 <= int(decoded[-1]) <= MAX_FRAMES:
        raise ValueError("Không xác minh được tất cả khung hình MP4.")
    if not _seconds(round(video_seconds, 6)):
        raise ValueError("Không đo được thời lượng MP4.")
    return {"width": width, "height": height, "stream_seconds": round(video_seconds, 6),
            "frames": int(decoded[-1]), "audio_track_present": bool(audios)}


def _directory():
    return ensure_local_root(shelf._directory() / "owner-mp4")


def temp_root():
    root = ensure_local_root(shelf._directory() / ".owner-intake")
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    return root


def cleanup_temporary():
    """Reap only our private, abandoned dirs after a forced previous shutdown."""
    cutoff = time.time() - 5 * 60  # Long past any live upload/decode/commit on another instance.
    for name, prefix in ((".owner-intake", ".probe-"), ("owner-mp4", ".adding-")):
        try:
            root = ensure_local_root(shelf._directory() / name)
            if not root.is_dir():
                continue
            for path in islice(root.iterdir(), 64):
                if not re.fullmatch(re.escape(prefix) + r"[a-z0-9_]{8}", path.name):
                    continue
                try:
                    if not ensure_local_root(path).is_dir() or path.stat().st_mtime >= cutoff:
                        continue
                    if prefix == ".probe-":
                        ensure_local_root(path / "input.mp4").unlink(missing_ok=True)
                    else:
                        edition = ensure_local_root(path / "edition")
                        if edition.is_dir():
                            for filename in ("clip.mp4", "edition.json"):
                                ensure_local_root(edition / filename).unlink(missing_ok=True)
                            edition.rmdir()
                    path.rmdir()  # Never recurse into unknown files or subdirectories.
                except OSError:
                    continue
        except OSError:
            continue


def _key(sha):
    return "p-" + shelf._sha(shelf._encoded([FORMAT, sha]))


def _target(edition_id):
    if not shelf._match(shelf.IDENT, edition_id):
        raise ValueError("Mã hồ sơ bản dọc không hợp lệ.")
    return ensure_local_root(_directory() / edition_id)


def _title(value):
    if value == "":
        return "Clip nhập từ máy"
    if not isinstance(value, str) or not (1 <= len(value) <= 72 and value.isprintable()) or value.strip() != value:
        raise ValueError("Tên clip tối đa 72 ký tự, trên một dòng.")
    return value


def _record(edition_id):
    data, _ = shelf._load(_target(edition_id) / "edition.json")
    tech = data.get("technical")
    if (data.get("format") != FORMAT or data.get("source_kind") != SOURCE_KIND
            or data.get("edition_id") != edition_id or not shelf._match(shelf.HASH, data.get("video_sha"))
            or edition_id != _key(data["video_sha"])
            or data.get("owner_watched") is not True or data.get("rights_attested") is not True
            or type(data.get("bytes")) is not int or not MIN_BYTES <= data["bytes"] <= MAX_BYTES
            or not isinstance(data.get("saved_at"), str) or not 1 <= len(data["saved_at"]) <= 40
            or not isinstance(tech, dict) or set(tech) != TECH_KEYS
            or not _geometry(tech["width"], tech["height"]) or not _seconds(tech["stream_seconds"])
            or type(tech["frames"]) is not int or not 1 <= tech["frames"] <= MAX_FRAMES
            or type(tech["audio_track_present"]) is not bool
            or data.get("title") != _title(data.get("title"))):
        raise ValueError("Hồ sơ MP4 nhập từ máy không hợp lệ.")
    return data


def _verify(data, stream):
    digest = hashlib.sha256()
    count = 0
    while chunk := stream.read(64 * 1024):
        count += len(chunk)
        if count > data["bytes"]:
            raise ValueError("Tệp MP4 đã thay đổi.")
        digest.update(chunk)
    if count != data["bytes"] or digest.hexdigest() != data["video_sha"]:
        raise ValueError("Tệp MP4 đã thay đổi.")


def _public(data):
    ident, sha = data["edition_id"], data["video_sha"]
    return {"edition_id": ident, "title": data["title"], "saved_at": data["saved_at"],
            "source_kind": SOURCE_KIND, "status": "LOCAL_ONLY", "video_sha": sha,
            "preview_url": "/api/publishing/local-portraits/" + ident + "/preview",
            "download_filename": f"clip-doc-{sha[:16]}.mp4", "source_url": None,
            "captions_attachment": None, "burn_captions": None, "speed_percent": 100,
            **data["technical"]}


def save(video, sha, tech, title):
    if not MIN_BYTES <= len(video) <= MAX_BYTES or shelf._sha(video) != sha:
        raise ValueError("Tệp MP4 đang xem đã thay đổi.")
    ident = _key(sha)
    target = _target(ident)
    data = {"format": FORMAT, "source_kind": SOURCE_KIND, "edition_id": ident, "video_sha": sha,
            "owner_watched": True, "rights_attested": True, "title": _title(title),
            "saved_at": datetime.now(timezone.utc).isoformat(), "bytes": len(video), "technical": tech}
    with shelf.LOCK:
        if target.exists():
            # Reuse a prior confirmation only if that exact file is still good.
            return shelf.inspect(ident)
        root = target.parent
        root.mkdir(parents=True, exist_ok=True)
        if sum(1 for path in root.iterdir() if shelf._match(shelf.IDENT, path.name)) >= MAX_EDITIONS:
            raise ValueError("Đã đủ 8 clip nhập trên máy. Không ghi đè hồ sơ cũ.")
        with TemporaryDirectory(prefix=".adding-", dir=root) as tmp:
            prepared = Path(tmp) / "edition"
            prepared.mkdir(mode=0o700)
            (prepared / "clip.mp4").write_bytes(video)
            (prepared / "edition.json").write_bytes(shelf._encoded(data))
            os.rename(prepared, target)  # Atomic same-volume commit of manifest and bytes.
    return _public(data)


def list_local():
    rows = []
    root = _directory()
    if not root.is_dir():
        return rows
    for entry in root.iterdir():
        try:
            data = _record(entry.name)
        except (ValueError, KeyError, OSError):
            continue
        rows.append({key: data[key] for key in ("edition_id", "title", "saved_at", "source_kind")})
        if len(rows) >= MAX_EDITIONS:
            break
    return rows


def exists(edition_id):
    return _target(edition_id).is_dir()


def resolve(edition_id):
    data = _record(edition_id)
    return _public(data), None, ensure_local_root(_target(edition_id) / "clip.mp4"), lambda stream: _verify(data, stream)
