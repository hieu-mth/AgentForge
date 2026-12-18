"""Owner-only staging and review of one raw localhost MP4, with no permanent draft."""
from __future__ import annotations

import hashlib
import re
import secrets
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory

from agentforge import ops_control
from agentforge.api.routes.film_preview import _range
from agentforge.features.film_studio import owner_mp4

BASE = "/api/publishing/local-portraits/import"
BODY_SECONDS = 12
IDLE_SECONDS = 3
STAGE_SECONDS = 10 * 60
_TOKEN = re.compile(r"[a-f0-9]{32}")
_CHUNK = 64 * 1024


class Busy(ValueError):
    pass


class IntakeDenied(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status = status
        self.code = code


def _require_intake(handler, owner):
    if handler._session() is not owner:
        raise IntakeDenied(401, "authentication_required", "Phiên Owner đã hết hạn.")
    if not handler.server.allow_external_actions:
        raise IntakeDenied(403, "external_tools_disabled",
            "Khởi động AgentForge với --allow-external-tools để chạy kiểm tra MP4 bằng FFmpeg trên máy.")
    try:
        ops_control.require_active()
    except PermissionError:
        raise IntakeDenied(423, "operations_paused",
            "Vận hành đang tạm dừng. Tiếp tục vận hành trước khi nhập MP4.") from None


@dataclass
class _Stage:
    stage_id: str
    owner: dict
    video: bytes
    sha: str
    tech: dict
    expires: float
    timer: threading.Timer
    readers: int = 0
    previewed: bool = False
    closed: bool = False

    def public(self):
        return {"stage_id": self.stage_id, "video_sha": self.sha,
                "preview_url": f"{BASE}/{self.stage_id}/preview", **self.tech}


# One RAM/decode slot across sessions and handlers, including concurrent raw body reads.
_SLOT = threading.Lock()
_LOCK = threading.Lock()
_STAGE: _Stage | None = None


def _release(item):
    """Called with _LOCK. In-flight Range responses retain their reservation until done."""
    global _STAGE
    if item.readers == 0 and item.closed and _STAGE is item:
        _STAGE = None
        item.video = b""
        _SLOT.release()


def _close(item):
    item.closed = True
    item.timer.cancel()
    _release(item)


def _current(owner, stage_id=None):
    item = _STAGE
    if item is not None and not item.closed and time.monotonic() >= item.expires:
        _close(item)
    if (item is None or item.closed or item.owner is not owner
            or stage_id is not None and stage_id != item.stage_id):
        return None
    return item


def _expire(stage_id):
    with _LOCK:
        if _STAGE is not None and _STAGE.stage_id == stage_id:
            _close(_STAGE)


def close_session(owner):
    with _LOCK:
        item = _current(owner)
        if item is not None:
            _close(item)


def _length(handler):
    values = handler.headers.get_all("Content-Length") or []
    if (handler.headers.get_all("Transfer-Encoding") or handler.headers.get_all("Content-Encoding")
            or handler.headers.get_all("Expect") or len(values) != 1 or
            re.fullmatch(r"[1-9][0-9]{0,7}", values[0]) is None):
        raise ValueError("Cần một tệp MP4 local với dung lượng xác định.")
    if handler.headers.get_all("Content-Type") != ["video/mp4"]:
        raise ValueError("Chỉ nhận một tệp video/mp4.")
    return int(values[0])


def _read(handler, path, size):
    connection = handler.connection
    original = connection.gettimeout()
    deadline = time.monotonic() + BODY_SECONDS
    digest = hashlib.sha256()
    remaining = size
    try:
        with path.open("xb") as file:
            while remaining:
                left = deadline - time.monotonic()
                if left <= 0:
                    raise TimeoutError
                connection.settimeout(min(IDLE_SECONDS, left))
                block = handler.rfile.read1(min(remaining, _CHUNK))
                if not block:
                    raise ValueError("Chưa nhận đủ MP4. Hãy chọn lại tệp.")
                digest.update(block)
                file.write(block)
                remaining -= len(block)
    finally:
        connection.settimeout(original)
    return digest.hexdigest()


def _stage(handler, owner, size):
    global _STAGE
    if not _SLOT.acquire(blocking=False):
        raise Busy("Đang có clip chờ xử lý hoặc duyệt. Hãy quay lại cửa sổ đã nhập clip hoặc đợi bản xem trước hết hạn.")
    kept = False
    try:
        owner_mp4.cleanup_temporary()
        # Private local file for FFmpeg's seekable input only; this path is never served.
        with TemporaryDirectory(prefix=".probe-", dir=owner_mp4.temp_root()) as temp:
            path = Path(temp) / "input.mp4"
            sha = _read(handler, path, size)
            # The Owner may pause operations or log out while the bytes are arriving.
            _require_intake(handler, owner)
            technical = owner_mp4.probe(path, before_tool=lambda: _require_intake(handler, owner))
            with path.open("rb") as source:
                video = source.read(size + 1)
            if len(video) != size or hashlib.sha256(video).hexdigest() != sha:
                raise ValueError("Tệp MP4 đã đổi trong lúc kiểm tra.")
        stage_id = secrets.token_hex(16)
        timer = threading.Timer(STAGE_SECONDS, _expire, args=(stage_id,))
        timer.daemon = True
        stage = _Stage(stage_id, owner, video, sha, technical, time.monotonic() + STAGE_SECONDS, timer)
        with handler.server.auth_lock, _LOCK:
            if handler._session() is not owner:
                raise IntakeDenied(401, "authentication_required", "Phiên Owner đã hết hạn.")
            _STAGE = stage
            try:
                timer.start()
            except Exception:
                _STAGE = None
                raise
            kept = True
        return stage.public()
    finally:
        if not kept:
            _SLOT.release()


def upload(handler, owner):
    """Only invoked after Host, Origin, Fetch Site, session and CSRF are checked."""
    try:
        _require_intake(handler, owner)
        size = _length(handler)
        if not owner_mp4.MIN_BYTES <= size <= owner_mp4.MAX_BYTES:
            return handler._reply(413, {"message": "MP4 phải từ 1 KiB đến 16 MiB (giới hạn nhập local)."})
        data = _stage(handler, owner, size)
        return handler._reply(200, data)
    except IntakeDenied as exc:
        return handler._reply(exc.status, {"error": exc.code, "message": str(exc)})
    except Busy as exc:
        return handler._reply(409, {"message": str(exc)})
    except TimeoutError:
        return handler._reply(408, {"message": "Nhận MP4 quá thời gian chờ. Chưa lưu hồ sơ."})
    except PermissionError:
        if handler._session() is not owner:
            return handler._blocked(401, "authentication_required")
        return handler._reply(503, {"message": "Không tạo được vùng kiểm tra MP4 local."})
    except ValueError as exc:
        return handler._reply(400, {"message": str(exc)[:240]})
    except (ConnectionResetError, BrokenPipeError):
        return
    except OSError:
        return handler._reply(503, {"message": "Không đọc được MP4 ở vùng lưu tạm local."})


def read(handler, route, owner):
    if route == BASE:
        with _LOCK:
            item = _current(owner)
            data = item.public() if item is not None else None
        return handler._reply(200, {"stage": data})
    match = re.fullmatch(re.escape(BASE) + r"/([a-f0-9]{32})/preview", route)
    if match is None:
        return handler._blocked(404, "not_found")
    with _LOCK:
        item = _current(owner, match[1])
        if item is not None and item.readers < 3:
            item.readers += 1
        else:
            item = None
    if item is None:
        return handler._blocked(404, "film_preview_unavailable")
    connection = handler.connection
    old_timeout = connection.gettimeout()
    data = None
    try:
        if hashlib.sha256(item.video).hexdigest() != item.sha:
            return handler._blocked(404, "film_preview_unavailable")
        size = len(item.video)
        try:
            start, end, code = _range(handler.headers.get("Range"), size)
        except ValueError:
            return handler._reply(416, b"", mime="video/mp4", headers=(("Content-Range", f"bytes */{size}"),))
        headers = [("Accept-Ranges", "bytes"), ("Content-Disposition", "inline")]
        if code == 206:
            headers.append(("Content-Range", f"bytes {start}-{end}/{size}"))
        data = memoryview(item.video)
        deadline = time.monotonic() + BODY_SECONDS
        connection.settimeout(IDLE_SECONDS)
        handler._reply_headers(code, "video/mp4", end - start + 1, headers)
        for offset in range(start, end + 1, _CHUNK):
            left = deadline - time.monotonic()
            if left <= 0:
                return
            connection.settimeout(min(IDLE_SECONDS, left))
            handler.wfile.write(data[offset:min(offset + _CHUNK, end + 1)])
            if offset == start:
                with _LOCK:
                    if not item.closed:
                        item.previewed = True
    except OSError:
        return  # Browser may abandon one range to seek to another.
    finally:
        if data is not None:
            data.release()
        try:
            connection.settimeout(old_timeout)
        finally:
            with _LOCK:
                item.readers -= 1
                _release(item)


def action(path, body, owner):
    stage_id = body.get("stage_id")
    if not isinstance(stage_id, str) or not _TOKEN.fullmatch(stage_id):
        raise ValueError("Không tìm thấy đúng clip đang xem.")
    if path == BASE + "/discard" and set(body) == {"stage_id"}:
        with _LOCK:
            item = _current(owner, stage_id)
            if item is not None:
                _close(item)
        return {"discarded": True}
    if (path != BASE + "/confirm" or set(body) != {"stage_id", "video_sha", "owner_watched",
            "rights_attested", "title"} or body["owner_watched"] is not True or body["rights_attested"] is not True):
        raise PermissionError("Chỉ lưu sau khi đã xem đúng MP4 và xác nhận quyền sử dụng.")
    with _LOCK:
        item = _current(owner, stage_id)
        if item is None or not item.previewed or item.sha != body["video_sha"]:
            raise ValueError("Bản xem trước không còn đúng hoặc đã hết hạn. Hãy xem lại clip.")
        # Expiry cannot invalidate a save halfway through its local atomic install.
        result = owner_mp4.save(item.video, item.sha, item.tech, body["title"])
        _close(item)
    return result
