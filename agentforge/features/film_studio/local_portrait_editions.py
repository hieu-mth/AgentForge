"""Owner-reviewed offline editions. These IDs never enter the release ledger."""
import hashlib
import json
import math
import os
import re
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock

from agentforge.paths import ensure_local_root

PROOF_FORMAT = "agentforge.portrait-export.v1"
EDITION_FORMAT = "agentforge.local-portrait.v1"
ASSET = re.compile(r"[a-f0-9]{24}-[a-f0-9]{64}")
IDENT = re.compile(r"p-[a-f0-9]{64}")
HASH = re.compile(r"[a-f0-9]{64}")
MAX_RECORDS = 48
MAX_BYTES = 16 * 1024
LOCK = Lock()


def _encoded(data):
    return json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _match(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def _load(path):
    with ensure_local_root(path).open("rb") as stream:
        body = stream.read(MAX_BYTES + 1)
    if not 1 <= len(body) <= MAX_BYTES:
        raise ValueError("Hồ sơ bản dọc vượt giới hạn.")
    data = json.loads(body)
    if not isinstance(data, dict) or _encoded(data) != body:
        raise ValueError("Hồ sơ bản dọc không hợp lệ.")
    return data, _sha(body)


def _write(path, data):
    path = ensure_local_root(path)
    body = _encoded(data)
    if len(body) > MAX_BYTES:
        raise ValueError("Hồ sơ bản dọc vượt giới hạn.")
    path.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=path.parent, prefix=".portrait-record-") as folder:
        staged = Path(folder) / "edition.json"
        staged.write_bytes(body)
        os.link(staged, path)  # Never replace a previous verified record.
    return _sha(body)


def _proof_path(mp4):
    return mp4.with_suffix(".export.json")


def capture_export(path, job, report, modes, fps, stream_duration):
    """Call only on a freshly encoded/verified file, never on a cache read."""
    asset = path.stem
    seconds = float(stream_duration)
    if not math.isfinite(seconds) or seconds <= 0 or abs(seconds - report["frames"] / fps) > 1 / fps:
        raise ValueError("Không đo được thời lượng bản dọc khớp timeline.")
    proof = {"format": PROOF_FORMAT, "draft_id": job["id"], "asset": asset,
             "source_sha": job["video_sha"], "source_receipt_sha": job["receipt_sha"],
             "framing": list(modes), "fps": fps, "stream_seconds": round(seconds, 3),
             **{key: report[key] for key in ("video_sha", "frames", "width", "height",
                                             "speed_percent", "burn_captions", "audio_track_present")},
             "source_windows": report.get("source_windows", [])}
    return _write(_proof_path(path), proof)


def _proof(path, job, asset):
    from agentforge.features.film_studio import draft_portrait, draft_timeline

    if not _match(ASSET, asset):
        raise ValueError("Mã bản dọc không hợp lệ.")
    proof, digest = _load(_proof_path(path))
    if (proof.get("format"), proof.get("draft_id"), proof.get("asset"), proof.get("source_sha"),
            proof.get("source_receipt_sha"), proof.get("video_sha")) != (
                PROOF_FORMAT, job["id"], asset, job["video_sha"], job["receipt_sha"], asset.split("-")[1]):
        raise ValueError("Hồ sơ bản dọc không khớp bản dựng gốc.")
    fps = draft_timeline.job_fps(job)
    total = sum(scene["frames"] for scene in job["board"]["scenes"])
    speed, modes, windows, captions = (proof.get(key) for key in ("speed_percent", "framing", "source_windows",
                                                                  "burn_captions"))
    if (type(speed) is not int or speed not in (100, 125) or not isinstance(modes, list) or
            not isinstance(windows, list) or type(captions) is not bool or
            type(proof.get("audio_track_present")) is not bool or
            (proof.get("width"), proof.get("height"), proof.get("fps"), proof.get("frames")) !=
            (1080, 1920, fps, total if speed == 100 else (total * 4 + 2) // 5)):
        raise ValueError("Hồ sơ bản dọc không khớp cấu hình xuất.")
    seconds = proof.get("stream_seconds")
    if (type(seconds) not in (int, float) or not math.isfinite(seconds) or seconds <= 0
            or abs(seconds - proof["frames"] / fps) > (1 / fps + 0.001)):
        raise ValueError("Hồ sơ bản dọc không khớp thời lượng xuất.")
    if draft_portrait._plan_id(modes, captions, speed, windows) != asset.split("-")[0]:
        raise ValueError("Hồ sơ bản dọc không khớp cấu hình xuất.")
    return proof, digest


def export_token(path, job, asset):
    try:
        return _proof(path, job, asset)[1]
    except (ValueError, KeyError, OSError):
        return None  # Historical files can still play/download without edition metadata.


def remember_preview(session, job, path, asset):
    token = export_token(path, job, asset)
    if not token:
        return
    seen = session.setdefault("local_portrait_previews", {})
    key = (job["id"], asset)
    seen.pop(key, None)
    if len(seen) >= 24:
        seen.pop(next(iter(seen)))
    seen[key] = (job["receipt_sha"], token)


def _directory():
    from agentforge.features.film_studio import draft_pipeline
    return ensure_local_root(draft_pipeline.WORKSPACE_DIR / "local-portrait-editions")


def _key(draft_id, asset, receipt_sha, proof_sha):
    return "p-" + _sha(_encoded([draft_id, asset, receipt_sha, proof_sha]))


def _record(edition_id):
    from agentforge.features.film_studio import publishing

    if not _match(IDENT, edition_id):
        raise ValueError("Mã hồ sơ dọc không hợp lệ.")
    data, _ = _load(_directory() / (edition_id + ".json"))
    draft_id = publishing._id(data.get("draft_id"), "draft ID")
    asset, receipt_sha, proof_sha = (data.get(key) for key in ("asset", "receipt_sha", "portrait_receipt_sha"))
    if (data.get("format") != EDITION_FORMAT or data.get("edition_id") != edition_id
            or data.get("owner_watched") is not True or data.get("rights_attested") is not True
            or not isinstance(data.get("title"), str) or not 1 <= len(data["title"]) <= 240
            or not isinstance(data.get("saved_at"), str) or not 1 <= len(data["saved_at"]) <= 40
            or not _match(ASSET, asset) or not _match(HASH, receipt_sha) or not _match(HASH, proof_sha)
            or edition_id != _key(draft_id, asset, receipt_sha, proof_sha)):
        raise ValueError("Hồ sơ bản dọc thiếu mã kiểm tra hoặc xác nhận.")
    return data


def _source(draft_id, asset, receipt_sha, proof_sha):
    from agentforge.features.film_studio import draft_pipeline, draft_portrait, publishing

    master = publishing.draft_source(draft_id)
    if master["receipt_sha256"] != receipt_sha:
        raise ValueError("Bản dựng gốc đã đổi. Không dùng hồ sơ dọc cũ.")
    job = draft_pipeline._read(draft_id)
    path, verify = draft_portrait.download(job, asset)
    proof, digest = _proof(path, job, asset)
    if digest != proof_sha or master["video_sha256"] != proof["source_sha"]:
        raise ValueError("Hồ sơ bản dọc đã đổi. Mở lại đúng video.")
    return master, job, path, verify, proof


def _public(data, proof, title):
    base = "/api/publishing/local-portraits/" + data["edition_id"]
    return {"edition_id": data["edition_id"], "title": title, "draft_id": data["draft_id"],
            "saved_at": data["saved_at"], "status": "LOCAL_ONLY",
            "preview_url": base + "/preview", "source_url": base + "/source",
            "download_filename": f"clip-doc-{proof['video_sha'][:16]}.mp4",
            "captions_attachment": None,
            **{key: proof[key] for key in ("video_sha", "source_sha", "frames", "fps", "width", "height",
                                           "speed_percent", "burn_captions", "audio_track_present", "stream_seconds")}}


def _check_mp4(path, verify):
    from agentforge.features.film_studio import draft_pipeline

    if not 1024 <= path.stat().st_size <= draft_pipeline.MAX_VIDEO:
        raise ValueError("MP4 bản dọc vượt giới hạn.")
    with path.open("rb") as stream:
        verify(stream)


def save(body, session):
    from agentforge.features.film_studio import publishing

    expected = {"ack", "draft_id", "portrait_asset", "receipt_sha", "portrait_receipt_sha", "owner_watched",
                "rights_attested"}
    if (set(body) != expected or body["ack"] != "SAVE_PORTRAIT_LOCAL"
            or body["owner_watched"] is not True or body["rights_attested"] is not True):
        raise PermissionError("Chỉ lưu sau khi bạn xác nhận đã xem và có quyền dùng đúng bản dọc.")
    ident = publishing._id(body["draft_id"], "draft ID")
    asset = body["portrait_asset"]
    pair = (body["receipt_sha"], body["portrait_receipt_sha"])
    if (not _match(ASSET, asset) or not all(_match(HASH, item) for item in pair)
            or not session or session.get("local_portrait_previews", {}).get((ident, asset)) != pair):
        raise PermissionError("Mở đúng bản dọc đã xác minh trước khi lưu hồ sơ.")
    master, _, path, verify, proof = _source(ident, asset, *pair)
    _check_mp4(path, verify)
    edition_id = _key(ident, asset, *pair)
    location = _directory()
    target = ensure_local_root(location / (edition_id + ".json"))
    with LOCK:
        if target.is_file():
            return _public(_record(edition_id), proof, master["title"])
        if sum(1 for entry in location.glob("p-*.json") if _match(IDENT, entry.stem)) >= MAX_RECORDS:
            raise ValueError("Đã đủ hồ sơ bản dọc. Dọn bớt các hồ sơ cũ trên máy trước khi lưu thêm.")
        data = {"format": EDITION_FORMAT, "edition_id": edition_id, "draft_id": ident, "asset": asset,
                "receipt_sha": pair[0], "portrait_receipt_sha": pair[1], "title": master["title"],
                "saved_at": datetime.now(timezone.utc).isoformat(),
                "owner_watched": True, "rights_attested": True}
        _write(target, data)
    return _public(data, proof, master["title"])


def list_local():
    from agentforge.features.film_studio import owner_mp4

    rows = []
    for entry in _directory().glob("p-*.json"):
        try:
            data = _record(entry.stem)
            rows.append({key: data[key] for key in ("edition_id", "title", "saved_at")})
        except (ValueError, KeyError, OSError):
            continue
        if len(rows) >= MAX_RECORDS:
            break
    return sorted(rows + owner_mp4.list_local(), key=lambda row: row["saved_at"], reverse=True)


def _resolve(edition_id):
    from agentforge.features.film_studio import owner_mp4

    if owner_mp4.exists(edition_id):
        return owner_mp4.resolve(edition_id)
    data = _record(edition_id)
    master, job, path, verify, proof = _source(
        data["draft_id"], data["asset"], data["receipt_sha"], data["portrait_receipt_sha"])
    return _public(data, proof, master["title"]), job, path, verify


def inspect(edition_id):
    detail, _, path, verify = _resolve(edition_id)
    _check_mp4(path, verify)
    return detail


def media(edition_id, source):
    from agentforge.features.film_studio import draft_pipeline

    detail, job, path, verify = _resolve(edition_id)
    if not source:
        return path, verify, detail["download_filename"]
    if job is None:
        raise ValueError("MP4 nhập từ máy không có bản dựng gốc.")
    _check_mp4(path, verify)
    return draft_pipeline.video_path(job), lambda stream: draft_pipeline.verify_video(job, stream), "ban-dung-goc.mp4"
