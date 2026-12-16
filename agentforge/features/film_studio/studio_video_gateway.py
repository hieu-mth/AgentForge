"""Owner-configured HTTPS video gateway using a small asynchronous JSON contract."""
from dataclasses import dataclass, field
import base64
import hashlib
import http.client
import io
import ipaddress
import json
import re
import socket
import ssl
from urllib.parse import urlsplit

from agentforge.ai import cloud_credentials
from agentforge.ai.profile_config import cloud_url
from agentforge.features.film_studio.cloud_media_assets import _public_addresses, download_normalized
from agentforge.features.film_studio.studio_contracts import MotionOutput, ProviderRequestError

PROVIDER = "video_gateway"
TEXT = "text-to-video"
IMAGE = "image-to-video"
MODES = {TEXT: (TEXT,), IMAGE: (IMAGE,), "both": (TEXT, IMAGE)}
MIN_SECONDS, MAX_SECONDS = 2, 15
MAX_IMAGE = 5 * 1024 * 1024
MAX_JSON = 64 * 1024
MAX_PROMPT_CHARS = 5000


def validate_endpoint(endpoint):
    parsed = urlsplit(cloud_url(endpoint))
    host = parsed.hostname
    labels = (host or "").split(".")
    try:
        literal = ipaddress.ip_address(host or "")
    except ValueError:
        literal = None
    if (parsed.port not in {None, 443} or len(labels) < 2 or len(host or "") > 253
            or not all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", x) for x in labels)
            or literal is not None
            or any(not re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9._~-]{0,119}", x)
                   for x in parsed.path[1:].split("/") if parsed.path)):
        raise ValueError("Video Gateway cần tên miền HTTPS công khai và đường dẫn API hợp lệ.")
    return host, parsed.path.rstrip("/")


def validate_options(profile, options):
    validate_endpoint(profile["base_url"])
    seconds, mode = options.get("video_seconds"), options.get("video_input")
    if type(seconds) is not int or not MIN_SECONDS <= seconds <= MAX_SECONDS:
        raise ValueError("Video Gateway cần thời lượng cố định từ 2 đến 15 giây mỗi lượt.")
    if not isinstance(mode, str) or mode not in MODES:
        raise ValueError("Chọn đầu vào video hợp lệ.")
    return options


def supports_video(profile):
    return profile.get("provider") == PROVIDER and type(profile.get("video_seconds")) is int


def ledger_scope(profile):
    host, base = validate_endpoint(profile["base_url"])
    return PROVIDER + ":" + hashlib.sha256((host + base).encode()).hexdigest()


def input_modes(profile):
    return MODES[profile["video_input"]]


def output_profile(profile):
    return MotionOutput(24, profile["video_seconds"] * 24, (1280, 720))


def billable_durations(profile):
    return (profile["video_seconds"],)


def native_audio(profile):
    return False


@dataclass(frozen=True)
class Credential:
    host: str
    base: str
    token: str = field(repr=False)


def credential(profile):
    host, base = validate_endpoint(profile["base_url"])
    token = cloud_credentials.unprotect_api_key(profile["api_key_protected"])
    if not isinstance(token, str) or not re.fullmatch(r"[!-~]{1,4096}", token):
        raise ValueError("Video Gateway cần API key hợp lệ.")
    return Credential(host, base, token)


def _request(method, route, key, payload=None):
    conn = http.client.HTTPSConnection(key.host, timeout=60)
    try:
        # Resolve all addresses before connecting. Pin the selected public IP
        # for the socket and verify TLS using the configured hostname.
        address = _public_addresses(key.host)[0]
        with socket.create_connection((address, 443), timeout=60) as sock:
            with ssl.create_default_context().wrap_socket(sock, server_hostname=key.host) as secure:
                conn.sock = secure
                conn.request(method, key.base + route,
                             body=None if payload is None else json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                             headers={"Authorization": "Bearer " + key.token, "Accept": "application/json",
                                      "Content-Type": "application/json"})
                response = conn.getresponse()
                if response.status not in ({202} if method == "POST" else {200}):
                    # Never retry or follow redirects on an uncertain POST.
                    raise ProviderRequestError(f"Video Gateway HTTP {response.status}.")
                raw = response.read(MAX_JSON + 1)
                if len(raw) > MAX_JSON:
                    raise ProviderRequestError("Video Gateway response exceeds limit.")
                result = json.loads(raw)
        if not isinstance(result, dict):
            raise ProviderRequestError("Invalid Video Gateway response.")
        return result
    except (OSError, http.client.HTTPException, UnicodeError, json.JSONDecodeError, RecursionError):
        raise ProviderRequestError("Video Gateway response could not be read.") from None
    finally:
        conn.close()


def payload(model, prompt, duration, *, image=None, audio=False):
    if type(duration) is not int or not MIN_SECONDS <= duration <= MAX_SECONDS or audio:
        raise ValueError("Unsupported Video Gateway duration or audio.")
    if not isinstance(prompt, str) or not 1 <= len(prompt.strip()) <= MAX_PROMPT_CHARS:
        raise ValueError("Video Gateway prompt must contain 1–5000 characters.")
    body = {"model": model, "prompt": prompt, "duration_seconds": duration,
            "input_mode": TEXT if image is None else IMAGE}
    if image is not None:
        from PIL import Image as PILImage
        if not isinstance(image, bytes) or not 1 <= len(image) <= MAX_IMAGE:
            raise ValueError("Video Gateway reference image must be at most 5 MiB.")
        with PILImage.open(io.BytesIO(image)) as frame:
            if frame.format not in {"PNG", "JPEG"} or frame.width * frame.height > 12_000_000:
                raise ValueError("Unsupported Video Gateway reference image.")
            body["image_mime"] = "image/png" if frame.format == "PNG" else "image/jpeg"
            frame.verify()
        body["image_base64"] = base64.b64encode(image).decode("ascii")
    return body


def _id(value):
    # Require an opaque UUID to prevent both path injection and cross-job ID
    # collisions in the existing combined cloud-motion ledger.
    if not isinstance(value, str) or not re.fullmatch(
            r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", value):
        raise ProviderRequestError("Invalid Video Gateway job ID.")
    return value


def submit_video(body, key, endpoint):
    if endpoint not in MODES["both"] or body.get("input_mode") != endpoint:
        raise ValueError("Video Gateway request does not match the approved input mode.")
    result = _request("POST", "/jobs", key, body)
    if result.get("model") != body["model"]:
        raise ProviderRequestError("Video Gateway did not confirm the submitted model.")
    return _id(result.get("id"))


def poll_video(row, key):
    ident = _id(row["provider_id"])
    result = _request("GET", "/jobs/" + ident, key)
    if result.get("id") != ident or result.get("model") != row["model"]:
        raise ProviderRequestError("Video Gateway job identity mismatch.")
    state = result.get("status")
    if state in ("processing", "failed"):
        return {"status": state}
    url = result.get("video_url")
    if state != "completed" or not isinstance(url, str) or not 1 <= len(url) <= 8192:
        raise ProviderRequestError("Invalid Video Gateway result.")
    return {"status": "completed", "url": url}


def download_video(result, target, seconds):
    return download_normalized(result["url"], target, seconds)
