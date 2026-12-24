"""Append-only Owner observations for exact local portraits. No network access."""

import math
import re
import sqlite3
from contextlib import closing
from urllib.parse import parse_qs, urlsplit

from agentforge.features.film_studio import local_portrait_editions, publishing

_BAD_LINK = "Nhập liên kết HTTPS đầy đủ của bài đã đăng, đúng với nền tảng đã chọn."


def _post_url(platform, value):
    if not isinstance(platform, str) or not isinstance(value, str):
        raise ValueError(_BAD_LINK)
    value = value.strip()
    if len(value) > 500 or any(ch.isspace() or ord(ch) < 32 or ch == "\\" for ch in value):
        raise ValueError(_BAD_LINK)
    url = urlsplit(value)
    host = url.netloc.lower()
    if url.scheme != "https":
        raise ValueError(_BAD_LINK)
    if platform == "youtube":
        ident = None
        if host in {"youtube.com", "www.youtube.com", "m.youtube.com"}:
            match = re.fullmatch(r"/shorts/([A-Za-z0-9_-]{11})/?", url.path)
            if match:
                ident = match[1]
            elif url.path in {"/watch", "/watch/"}:
                ids = parse_qs(url.query, keep_blank_values=True, max_num_fields=24).get("v", [])
                if len(ids) == 1 and publishing.VIDEO.fullmatch(ids[0]):
                    ident = ids[0]
        elif host == "youtu.be":
            match = re.fullmatch(r"/([A-Za-z0-9_-]{11})/?", url.path)
            if match:
                ident = match[1]
        if ident:
            return ident, f"https://www.youtube.com/watch?v={ident}"
    elif platform == "tiktok" and host in {"tiktok.com", "www.tiktok.com", "m.tiktok.com"}:
        match = re.fullmatch(r"/@([A-Za-z0-9._-]{1,50})/video/([0-9]{8,24})/?", url.path)
        if match:
            return match[2], f"https://www.tiktok.com/@{match[1]}/video/{match[2]}"
    elif platform == "facebook" and host in {"facebook.com", "www.facebook.com", "m.facebook.com"}:
        match = re.fullmatch(r"/reel/([0-9]{5,24})/?", url.path)
        if match:
            return match[1], f"https://www.facebook.com/reel/{match[1]}"
    raise ValueError(_BAD_LINK)


def _check_id(edition_id):
    if not isinstance(edition_id, str) or not local_portrait_editions.IDENT.fullmatch(edition_id):
        raise ValueError("Mã hồ sơ bản dọc không hợp lệ.")


def _public(row):
    return {**dict(row), "owner_reported": True, "platform_api_verified": False,
            "revenue_verified": False}


_FIELDS = "edition_id,video_sha,platform,post_url,observation_date,views,entered_at"
_BASE_INPUT = {"ack", "owner_observed", "video_sha", "platform", "post_url", "date", "views"}
# Exact YouTube Studio Short metrics. Never infer them from public view counts.
_YOUTUBE_COLUMNS = {"youtube_engaged_views": "INTEGER", "youtube_stayed_to_watch_pct": "REAL"}


def _columns(db):
    return {row["name"] for row in db.execute("PRAGMA table_info(portrait_observations)")}


def _youtube_metrics(body):
    metrics = {name: body.get(name) for name in _YOUTUBE_COLUMNS}
    if body["platform"] != "youtube" and any(value is not None for value in metrics.values()):
        raise ValueError("Chỉ nhập Engaged views và Stayed to watch cho YouTube Shorts.")
    count = metrics["youtube_engaged_views"]
    if count is not None:
        publishing._observation_count(count)
    pct = metrics["youtube_stayed_to_watch_pct"]
    if pct is not None and (type(pct) not in (float, int) or not 0 <= pct <= 100
                            or not math.isfinite(pct)):
        raise ValueError("Stayed to watch phải là tỷ lệ từ 0 đến 100%.")
    return metrics



def history(edition_id, *, db_path=None):
    """A stale or missing local file must not hide observations already recorded."""
    _check_id(edition_id)
    conn = publishing._db(publishing.DB if db_path is None else db_path)
    rows = []
    if conn is not None:
        with closing(conn):
            if conn.execute("SELECT 1 FROM sqlite_master WHERE name='portrait_observations' AND type='table'").fetchone():
                # Historical DBs remain readable without a write or migration.
                columns = _columns(conn)
                fields = ", ".join(name if name in columns else f"NULL AS {name}"
                                   for name in _YOUTUBE_COLUMNS)
                rows = [_public(row) for row in conn.execute(f"""
                    SELECT {_FIELDS}, {fields} FROM portrait_observations WHERE edition_id=?
                    ORDER BY observation_date DESC, entered_at DESC LIMIT ?
                """, (edition_id, publishing.MAX_OBSERVATIONS))]
    return {"edition_id": edition_id, "observations": rows}


def record(edition_id, body, *, db_path=None):
    _check_id(edition_id)
    if (not isinstance(body, dict) or not _BASE_INPUT <= set(body) <= _BASE_INPUT | set(_YOUTUBE_COLUMNS)
            or body["ack"] != "RECORD_OWNER_PORTRAIT_OBSERVATION"
            or body["owner_observed"] is not True):
        raise PermissionError("Chỉ ghi sau khi bạn xác nhận đúng bản dọc đã đăng và tự kiểm tra số liệu.")
    post_id, post_url = _post_url(body["platform"], body["post_url"])
    if not isinstance(body["date"], str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", body["date"]):
        raise ValueError("Nhập ngày quan sát UTC theo YYYY-MM-DD.")
    day = publishing._observation_date(body["date"]).isoformat()
    if body["views"] is not None:
        publishing._observation_count(body["views"])
    metrics = _youtube_metrics(body)
    try:
        detail = local_portrait_editions.inspect(edition_id)
    except (ValueError, KeyError, OSError) as exc:
        raise ValueError("Không xác minh được đúng MP4 dọc. Lịch sử đã lưu không đổi.") from exc
    if detail["video_sha"] != body["video_sha"]:
        raise PermissionError("SHA của MP4 không khớp bản dọc đã xác minh.")
    with closing(publishing._db(publishing.DB if db_path is None else db_path, create=True)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        prior = db.execute("""SELECT edition_id,video_sha FROM portrait_observations
                            WHERE platform=? AND post_id=? LIMIT 1""", (body["platform"], post_id)).fetchone()
        if prior is not None and tuple(prior) != (edition_id, detail["video_sha"]):
            raise ValueError("Bài đăng này đã được gắn với MP4 khác. Không tự đổi hồ sơ.")
        count = db.execute("SELECT COUNT(*) FROM portrait_observations WHERE edition_id=?",
                           (edition_id,)).fetchone()[0]
        if count >= publishing.MAX_OBSERVATIONS:
            raise ValueError("Đã đủ mốc quan sát cho hồ sơ dọc này.")
        # Migrate only on a valid Owner write, within the same write lock.
        columns = _columns(db)
        for name, kind in _YOUTUBE_COLUMNS.items():
            if name not in columns:
                db.execute(f"ALTER TABLE portrait_observations ADD COLUMN {name} {kind}")
        entered = publishing._now()
        try:
            db.execute("""INSERT INTO portrait_observations
                (edition_id,video_sha,platform,post_id,post_url,observation_date,views,entered_at,
                 youtube_engaged_views,youtube_stayed_to_watch_pct) VALUES(?,?,?,?,?,?,?,?,?,?)""", (
                edition_id, detail["video_sha"], body["platform"], post_id, post_url, day, body["views"], entered,
                metrics["youtube_engaged_views"], metrics["youtube_stayed_to_watch_pct"]))
        except sqlite3.IntegrityError as exc:
            raise ValueError("Đã ghi số liệu cho bài này trong ngày UTC đó; không ghi đè.") from exc
    return _public({"edition_id": edition_id, "video_sha": detail["video_sha"], "platform": body["platform"],
                    "post_url": post_url, "observation_date": day, "views": body["views"], "entered_at": entered,
                    **metrics})
