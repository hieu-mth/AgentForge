"""Owner-gated single-shot ComfyUI video queue, conservative 12 GiB pilot.

Requires an inspected, SHA-pinned owner-installed core-node API workflow.
No model download, arbitrary workflow generation, retries, uploads or hosting.
Successful ComfyUI history is NOT a verified or accepted video artifact.
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import http.client
import json
import re
import sqlite3
from contextlib import closing, nullcontext
from datetime import datetime, timezone
from pathlib import Path
from uuid import UUID, uuid4

from agentforge import ops_control
from agentforge.ai import model_hub
from agentforge.integrations import comfy_service, comfyui as _comfyui
from agentforge.features.film_studio import draft_resources, long_form, motion_ltx
from agentforge.features.media import visual_jobs
from agentforge.paths import DATA_DIR, WORKSPACE_DIR

FILMS = WORKSPACE_DIR / "films"
DB = DATA_DIR / "film_studio" / "motion.sqlite3"
PORT = 8188
PROFILE = {"width": 640, "height": 352, "frames": 49, "fps": 12, "batch_size": 1}
MAX_WORKFLOW_BYTES = 160_000
MAX_RESPONSE_BYTES = 131_072
MAX_PROMPT_CHARS = 1100
MAX_ACTIVE_JOBS = 1
SHA = re.compile(r"[0-9a-f]{64}\Z")
NODE_ID = re.compile(r"[0-9]{1,4}\Z")
ALLOWED_NODES = frozenset({
    "UNETLoader", "CLIPLoader", "VAELoader", "CLIPTextEncode",
    "ModelSamplingSD3", "KSampler", "EmptyHunyuanLatentVideo",
    "EmptyWanLatentVideo", "Wan22ImageToVideoLatent",
    "VAEDecode", "CreateVideo", "SaveVideo",
    "ConditioningZeroOut", "FluxGuidance",
})
VIDEO_LATENTS = frozenset({"EmptyHunyuanLatentVideo", "EmptyWanLatentVideo",
                           "Wan22ImageToVideoLatent"})
PILOT_MODEL_ID = "wan2.2_ti2v_5B_fp16"
BLOCKED_MODELS = frozenset({PILOT_MODEL_ID})
PILOT_WEIGHTS = {
    "UNETLoader": ("unet_name", "wan2.2_ti2v_5B_fp16.safetensors"),
    "CLIPLoader": ("clip_name", "umt5_xxl_fp8_e4m3fn_scaled.safetensors"),
    "VAELoader": ("vae_name", "wan2.2_vae.safetensors"),
}


class MotionError(ValueError):
    """Invalid or unsupported motion request (no GPU inference started)."""


_LEDGER_VERSION = 3


def _require_current_ledger(conn):
    if conn.execute("PRAGMA user_version").fetchone()[0] not in (2, _LEDGER_VERSION):
        raise MotionError("Unsupported motion ledger schema; reconcile and archive the old ledger explicitly.")


def _init_ledger(conn):
    with conn:
        conn.execute("BEGIN IMMEDIATE")
        version = conn.execute("PRAGMA user_version").fetchone()[0]
        if version == _LEDGER_VERSION:
            return
        if version == 2:
            # Atomic additive receipt migration; existing job IDs, hashes and
            # unresolved provider states are copied unchanged.
            conn.execute("ALTER TABLE motion_sources RENAME TO motion_sources_v2")
            conn.execute("""CREATE TABLE motion_sources(
                job_id TEXT PRIMARY KEY, model_id TEXT NOT NULL, image_job TEXT NOT NULL,
                image_sha TEXT NOT NULL, frames INTEGER NOT NULL DEFAULT 33
                CHECK (frames BETWEEN 1 AND 97),
                width INTEGER, height INTEGER, fps INTEGER)""")
            conn.execute("""INSERT INTO motion_sources(job_id,model_id,image_job,image_sha,frames)
                SELECT job_id,model_id,image_job,image_sha,frames FROM motion_sources_v2""")
            conn.execute("DROP TABLE motion_sources_v2")
            conn.execute(f"PRAGMA user_version={_LEDGER_VERSION}")
            return
        if version != 0 or conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' LIMIT 1").fetchone():
            _require_current_ledger(conn)
        conn.execute("""CREATE TABLE motion_jobs(
            job_id TEXT PRIMARY KEY, film_slug TEXT NOT NULL, shot_id TEXT NOT NULL,
            plan_sha TEXT NOT NULL, workflow_sha TEXT NOT NULL, prompt_sha TEXT NOT NULL,
            seed INTEGER NOT NULL, provider_id TEXT, state TEXT NOT NULL,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL)""")
        conn.execute("""CREATE TABLE motion_sources(
            job_id TEXT PRIMARY KEY, model_id TEXT NOT NULL, image_job TEXT NOT NULL,
            image_sha TEXT NOT NULL, frames INTEGER NOT NULL DEFAULT 33
            CHECK (frames BETWEEN 1 AND 97),
            width INTEGER, height INTEGER, fps INTEGER)""")
        conn.execute("CREATE INDEX motion_jobs_shot ON motion_jobs(film_slug, shot_id, plan_sha)")
        conn.execute(f"PRAGMA user_version={_LEDGER_VERSION}")


def _check_attempt(conn, film_slug, shot_id, plan_sha, confirmed):
    rows = conn.execute("""SELECT j.state, j.provider_id, s.model_id
        FROM motion_jobs j LEFT JOIN motion_sources s ON s.job_id=j.job_id
        WHERE j.film_slug=? AND j.shot_id=? AND j.plan_sha=?""",
        (film_slug, shot_id, plan_sha)).fetchall()
    for row in rows:
        state, provider_id, model_id = row
        if state == "COMPLETE_UNVERIFIED":
            raise PermissionError("A completed motion attempt already exists for this shot")
        # Only the managed video pre-dispatch error path sets FAILED without a provider
        # ID and with a source receipt. Ambiguous POST remains SUBMITTING.
        if state == "FAILED" and provider_id is None and model_id is not None:
            continue
        if (state in {"FAILED", "FAILED_RESOURCE"} and provider_id is not None
                and re.fullmatch(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}", provider_id)):
            continue
        raise PermissionError("Motion attempt unresolved; reconcile it before starting a new attempt")
    if rows and confirmed is not True:
        raise PermissionError("Owner must explicitly confirm a new motion attempt")


def receipt_contract(source):
    """Interpret the existing local-motion ledger's historical output dialects."""
    if source:
        values = [source.get(key) for key in ("width", "height", "fps")]
        if all(value is None for value in values):
            if source.get("model_id") != motion_ltx.MODEL_ID:
                raise MotionError("Unknown historical local motion receipt model")
            profile = motion_ltx.profile(source["frames"])
        else:
            profile = {"width": values[0], "height": values[1], "fps": values[2],
                       "frames": source["frames"], "batch_size": 1}
            try:
                motion_ltx.validate_output(profile)
            except ValueError as exc:
                raise MotionError("Invalid persisted motion output contract") from exc
        seconds = profile["frames"] / profile["fps"]
        return {"model_id": source["model_id"], "profile": profile,
                "duration_range": (seconds - 0.15, seconds + 0.15), "filename_suffix": "_"}
    return {"model_id": PILOT_MODEL_ID, "profile": dict(PROFILE),
            "duration_range": (3.8, 4.5), "filename_suffix": ""}


def _now():
    return datetime.now(timezone.utc).isoformat()


def _sha(value: bytes):
    return hashlib.sha256(value).hexdigest()


def _safe_file(path: Path):
    path = Path(path)
    if (not path.is_file() or path.is_symlink() or path.stat().st_size > MAX_WORKFLOW_BYTES
            or path.stat().st_size < 2):
        raise MotionError("Workflow must be an inspected, bounded local JSON file")
    for parent in path.parents:
        if parent.is_symlink() or (hasattr(parent, "is_junction") and parent.is_junction()):
            raise MotionError("Symlink/junction workflow path forbidden")
    return path.read_bytes()


def inspect_workflow(path: Path):
    """Strict schema for an *owner reviewed* ComfyUI API-format T2V workflow.

    Refuse unknown/custom nodes. Non-API ComfyUI UI exports cannot be run.
    Never execute a workflow during inspection.
    """
    raw = _safe_file(path)
    try:
        record = json.loads(raw)
    except (UnicodeError, ValueError) as exc:
        raise MotionError("Invalid workflow JSON") from exc
    if isinstance(record, dict) and record.get("format") in motion_ltx.CONFIGURED_FORMATS:
        try:
            motion_ltx.configured_workflow(record)
        except ValueError as exc:
            raise MotionError(str(exc)) from None
        return {"sha256": _sha(raw), "workflow": record, "profile": motion_ltx.configured_output(record),
                "model_id": record["api"]["1"]["inputs"]["ckpt_name"],
                "validated_structure_only": True, "model_installed": False}
    if isinstance(record, dict) and record.get("format") == motion_ltx.FORMAT:
        encoded = json.dumps(record, sort_keys=True)
        for frames in motion_ltx.FRAME_PRESETS:
            if encoded == json.dumps(motion_ltx.workflow(frames), sort_keys=True):
                return {"sha256": _sha(raw), "workflow": record, "profile": motion_ltx.profile(frames),
                        "model_id": motion_ltx.MODEL_ID, "validated_structure_only": True, "model_installed": False}
        raise MotionError("LTX graph differs from the pinned pilot workflow")
    keys = {"format", "positive_node", "seed_node", "size_node", "fps_node",
            "output_node", "api"}
    if not isinstance(record, dict) or set(record) != keys or record["format"] != "agentforge.film.comfy.t2v.v1":
        raise MotionError("Expected reviewed AgentForge ComfyUI T2V API workflow wrapper")
    graph = record["api"]
    if not isinstance(graph, dict) or not 6 <= len(graph) <= 50:
        raise MotionError("Workflow graph must have 6-50 trusted nodes")
    for nid, node in graph.items():
        if (not isinstance(nid, str) or not NODE_ID.fullmatch(nid)
                or not isinstance(node, dict)
                or set(node) - {"class_type", "inputs", "_meta"}
                or node.get("class_type") not in ALLOWED_NODES
                or not isinstance(node.get("inputs"), dict)):
            raise MotionError("Unknown or malformed ComfyUI node")
        if len(node["inputs"]) > 40:
            raise MotionError("Too many node inputs")
        for val in node["inputs"].values():
            if isinstance(val, str) and (len(val) > 2000 or "://" in val or
                                        "\x00" in val or "\\" in val or
                                        val.startswith("/") or "../" in val):
                raise MotionError("Unsafe workflow input (path/URL)")
            if isinstance(val, list) and (
                len(val) != 2 or val[0] not in graph or type(val[1]) is not int
                    or not 0 <= val[1] <= 9):
                raise MotionError("Invalid ComfyUI node link")
            if isinstance(val, (dict, list)) and not (
                isinstance(val, list) and len(val) == 2):
                raise MotionError("Untrusted complex workflow input")
    # A "5B, 12 GiB" label is not sufficient if the graph silently points at
    # a different checkpoint. This one-shot pilot deliberately pins the known
    # official Wan 2.2 5B family and rejects extra model loader nodes.
    for klass, (field, filename) in PILOT_WEIGHTS.items():
        nodes = [n for n in graph.values() if n["class_type"] == klass]
        if len(nodes) != 1 or nodes[0]["inputs"].get(field) != filename:
            raise MotionError("Pilot checkpoint/encoder/VAE does not match Wan 2.2 5B")
    ids = [record[x] for x in
           ("positive_node", "seed_node", "size_node", "fps_node", "output_node")]
    if any(not isinstance(i, str) or i not in graph for i in ids):
        raise MotionError("Workflow binding points to missing nodes")
    p, seed, size, fps, out = (graph[x] for x in ids)
    if (p["class_type"] != "CLIPTextEncode" or not isinstance(p["inputs"].get("text"), str)
            or seed["class_type"] != "KSampler" or type(seed["inputs"].get("seed")) is not int
            or size["class_type"] not in VIDEO_LATENTS
            or fps["class_type"] != "CreateVideo"
            or out["class_type"] != "SaveVideo"
            or not isinstance(out["inputs"].get("filename_prefix"), str)):
        raise MotionError("Workflow binding must map to core T2V prompt/sampler/video nodes")
    params = size["inputs"]
    # Fixed small profile is a guardrail, not an assertion the video model will run.
    if ({k: params.get(k) for k in ("width", "height", "length")} !=
            {"width": PROFILE["width"], "height": PROFILE["height"],
             "length": PROFILE["frames"]}
            or fps["inputs"].get("fps") != PROFILE["fps"]
            or params.get("batch_size") != PROFILE["batch_size"]):
        raise MotionError("Workflow exceeds or differs from the fixed 12GB pilot profile")
    sampler = seed["inputs"]
    # AI/Owner workflow JSON cannot bypass pilot resource limits by setting
    # gigantic sampler iterations/CFG or producing non-MP4 output.
    steps, cfg = sampler.get("steps"), sampler.get("cfg")
    if (type(steps) is not int or not 1 <= steps <= 30
            or type(cfg) not in (int, float) or not 0 < cfg <= 8
            or sampler.get("sampler_name") not in {"euler", "uni_pc"}
            or sampler.get("scheduler") != "simple"
            or sampler.get("denoise") != 1.0):
        raise MotionError("Motion sampling exceeds fixed pilot budget")
    save = graph[record["output_node"]]["inputs"]
    if (save.get("format", "auto") not in {"mp4", "auto"}
            or save.get("filename_prefix", "").find("/") >= 0):
        raise MotionError("Pilot requires local MP4 output without a folder prefix")
    return {"sha256": _sha(raw), "workflow": record, "profile": dict(PROFILE), "model_id": PILOT_MODEL_ID,
            "validated_structure_only": True, "model_installed": False}


def _json_request(path: str, *, body=None, timeout=6):
    """Compatibility patch point; HTTP transport belongs to integrations.comfyui.

    Calls remain owner-gated by submit_shot; this helper does not authorize
    GPU work and never retries an ambiguous request.
    """
    try:
        return _comfyui.request_json(
            path, body=body, timeout=timeout, port=PORT,
            max_response_bytes=MAX_RESPONSE_BYTES)
    except _comfyui.ComfyUITransportError as exc:
        raise MotionError(str(exc)) from exc


def health():
    """GPU presence only, not a model speed/memory/cinematic-quality guarantee."""
    try:
        stats = _json_request("/system_stats")
        devices = stats.get("devices", []) if isinstance(stats, dict) else []
        if not isinstance(devices, list):
            raise MotionError("Invalid local ComfyUI device report")
        gpu = [d for d in devices if isinstance(d, dict)
               and isinstance(d.get("vram_total"), int) and d["vram_total"] > 0
               and any(x in str(d.get("type", "")).lower()
                       for x in ("cuda", "directml", "rocm", "hip"))]
        if not gpu:
            return {"status": "GPU_NOT_DETECTED", "video_verified": False,
                    "profile": dict(PROFILE)}
        device = max(gpu, key=lambda d: d["vram_total"])
        vram = device["vram_total"]
        free = device.get("vram_free")
        free_gib = (round(free / 2**30, 2)
                    if type(free) is int and 0 <= free <= vram else None)
        return {"status": "GPU_DETECTED_UNBENCHMARKED",
                "vram_gib": round(vram / 2**30, 2),
                "vram_free_snapshot_gib": free_gib,
                "peak_vram_gib": None,
                "profile": dict(PROFILE), "video_verified": False}
    except (OSError, RuntimeError, MotionError, http.client.HTTPException):
        return {"status": "COMFYUI_UNAVAILABLE", "video_verified": False,
                "profile": dict(PROFILE)}


def _db(path: Path, *, write=False):
    path = Path(path)
    if path.is_symlink() or (hasattr(path, "is_junction") and path.is_junction()):
        raise MotionError("Motion ledger symlink forbidden")
    if not write and not path.is_file():
        return None
    if write:
        path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, timeout=15)
    conn.row_factory = sqlite3.Row
    try:
        if write:
            _init_ledger(conn)
        else:
            _require_current_ledger(conn)
    except Exception:
        conn.close()
        raise
    return conn


def submit_shot(*, film_slug, shot_id, plan_sha, prompt, workflow_path,
                workflow_sha, seed, confirmed=False,
                image_job=None, image_sha=None, owner_png=None, ltx_encoder=None, confirm_ltx_gate_b=False,
                confirm_new_attempt=False, previous_motion=None,
                film_root: Path = FILMS, db_path: Path = DB, on_reserved=None, dispatch_guard=nullcontext):
    """One-shot owner dispatch, checkpointed BEFORE any GPU/HTTP work.

    Ambiguous SUBMITTING is never blindly retried. No import, verification,
    public upload, or auto-publishing action is implemented.
    """
    if confirmed is not True:
        raise PermissionError("Owner must explicitly confirm local GPU generation")
    ops_control.require_active()
    plan = long_form.load_plan(film_root, film_slug)
    if not isinstance(plan_sha, str) or plan["plan_sha256"] != plan_sha:
        raise PermissionError("Film plan has changed since Owner review")
    shot = next((s for s in plan["shots"] if s["shot_id"] == shot_id), None)
    if shot is None or shot["duration_seconds"] > 5:
        raise MotionError("Pilot only supports known 4-5 second planned shot slots")
    if (not isinstance(prompt, str) or not 30 <= len(prompt.strip()) <= MAX_PROMPT_CHARS
            or any(ord(ch) < 32 and ch not in "\n\t" for ch in prompt)):
        raise MotionError("Invalid motion shot prompt")
    if type(seed) is not int or not 0 <= seed <= 2**32 - 1:
        raise MotionError("Seed must be an explicit unsigned 32-bit integer")
    template = inspect_workflow(workflow_path)
    if not isinstance(workflow_sha, str) or template["sha256"] != workflow_sha:
        raise PermissionError("Trusted workflow SHA is stale; inspect it again")
    model_id = template["model_id"]
    dialect = template["workflow"]["format"]
    configured = dialect in motion_ltx.CONFIGURED_FORMATS
    is_i2v = dialect in {motion_ltx.CONFIGURED_FORMAT, motion_ltx.FORMAT}
    managed_video = configured or is_i2v
    if model_id in BLOCKED_MODELS:
        raise MotionError("WAN_FP16_BLOCKED: preset disabled after Windows commit exhaustion")
    if owner_png is not None and (not is_i2v or previous_motion is not None
            or _sha(owner_png) != image_sha or image_job != "owner-" + image_sha):
        raise PermissionError("Invalid approved owner image")
    if is_i2v:
        verified_still = isinstance(image_job, str) and isinstance(image_sha, str) and SHA.fullmatch(image_sha)
        if (confirm_ltx_gate_b is not True or ltx_encoder is None
                or (previous_motion is None and not verified_still)):
            raise PermissionError("LTX requires Gate B confirmation, a verified image source and encoder path")
    if dialect == motion_ltx.T2V_FORMAT and (ltx_encoder is None or image_job is not None or image_sha is not None):
        raise MotionError("Configured T2V requires an encoder and no image source")
    if previous_motion is not None and not is_i2v:
        raise MotionError("This motion adapter does not support frame continuation")
    with model_hub.local_inference_slot():
        with closing(_db(db_path, write=True)) as conn:
            _check_attempt(conn, film_slug, shot_id, plan_sha, confirm_new_attempt)
        operation = "ltx" if managed_video else "motion"
        min_commit = (motion_ltx.EXTENDED_MIN_COMMIT_MIB
                      if managed_video and (configured or template["profile"]["frames"] == 49) else 0)
        draft_resources.require_gpu(operation, min_commit_mib=min_commit)
        if managed_video:
            comfy_service.require_other_queue_idle(PORT, include_profiles=True)
        else:
            comfy_service.require_other_queue_idle(PORT)
        if managed_video:
            config = comfy_service._settings()
            if not config or config["port"] != PORT:
                raise MotionError("Register the Portable launcher on the Motion endpoint")
            if configured:
                motion_ltx.verify_configured_weights(template["workflow"], config["install_root"], ltx_encoder)
            else:
                motion_ltx.verify_weights(config["install_root"], ltx_encoder)
            if previous_motion is not None:
                from agentforge.features.film_studio import motion_verify
                image_job, image = motion_verify.read_continuation_frame(
                    previous_motion, film_slug, film_root=film_root, db_path=db_path)
                image_sha = _sha(image)
            elif owner_png is not None:
                image = owner_png
            elif is_i2v:
                image = visual_jobs.read_motion_source(image_job, image_sha)
            comfy_service.ensure_running(PORT)
            if configured:
                motion_ltx.check_runtime(PORT, require_models=True, record=template["workflow"])
            else:
                motion_ltx.check_runtime(PORT, require_models=True, frames=template["profile"]["frames"])
        comfy_service.require_idle_queue(PORT)
        environment = health()
        if environment["status"] != "GPU_DETECTED_UNBENCHMARKED":
            raise RuntimeError("ComfyUI with a local GPU is not ready")
        graph = copy.deepcopy(template["workflow"]["api"])
        bindings = template["workflow"]
        graph[bindings["positive_node"]]["inputs"]["text"] = prompt.strip()
        graph[bindings["seed_node"]]["inputs"]["noise_seed" if managed_video else "seed"] = seed
        job_id = uuid4().hex
        graph[bindings["output_node"]]["inputs"]["filename_prefix"] = "af_motion_" + job_id
        now = _now()
        with dispatch_guard():
            with closing(_db(db_path, write=True)) as conn, conn:
                conn.execute("BEGIN IMMEDIATE")
                _check_attempt(conn, film_slug, shot_id, plan_sha, confirm_new_attempt)
                active = conn.execute("SELECT COUNT(*) FROM motion_jobs WHERE state IN "
                                      "('SUBMITTING','SUBMITTED')").fetchone()[0]
                if active >= MAX_ACTIVE_JOBS:
                    raise PermissionError("Only one outstanding GPU shot is allowed in pilot")
                conn.execute("""INSERT INTO motion_jobs
                    (job_id, film_slug, shot_id, plan_sha, workflow_sha, prompt_sha,
                     seed, provider_id, state, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'SUBMITTING', ?, ?)""",
                    (job_id, film_slug, shot_id, plan_sha, workflow_sha,
                     _sha(prompt.strip().encode("utf-8")), seed, now, now))
                if managed_video:
                    output = template["profile"]
                    # Empty source fields explicitly mean prompt-only T2V in the v3 ledger.
                    conn.execute("""INSERT INTO motion_sources
                        (job_id, model_id, image_job, image_sha, frames, width, height, fps)
                        VALUES (?,?,?,?,?,?,?,?)""",
                        (job_id, model_id, image_job if is_i2v else "", image_sha if is_i2v else "", output["frames"],
                         output["width"], output["height"], output["fps"]))
            if managed_video:
                try:
                    if on_reserved:
                        on_reserved(job_id)
                    if is_i2v:
                        graph[bindings["image_node"]]["inputs"]["image"] = _comfyui.upload_motion_source(PORT, job_id, image)
                    comfy_service.require_other_queue_idle(PORT, include_profiles=True)
                    comfy_service.require_idle_queue(PORT)
                    draft_resources.require_gpu(operation, min_commit_mib=min_commit)
                except (OSError, ValueError, RuntimeError, http.client.HTTPException):
                    # No prompt has been attempted. Preserve the receipt without holding the active quota.
                    with closing(_db(db_path, write=True)) as conn, conn:
                        conn.execute("UPDATE motion_jobs SET state='FAILED', updated_at=? WHERE job_id=?",
                                     (_now(), job_id))
                    raise
            # Network failure leaves SUBMITTING_UNCERTAIN (must reconcile manually).
            result = _json_request("/prompt", body={"prompt": graph}, timeout=12)
        if not isinstance(result, dict) or not isinstance(result.get("prompt_id"), str):
            raise MotionError("Local ComfyUI did not return prompt_id; dispatch uncertain")
        provider_id = str(UUID(result["prompt_id"]))
        with closing(_db(db_path, write=True)) as conn, conn:
            conn.execute("BEGIN IMMEDIATE")
            updated = conn.execute("""UPDATE motion_jobs
                SET provider_id=?, state='SUBMITTED', updated_at=?
                WHERE job_id=? AND state='SUBMITTING'""",
                (provider_id, _now(), job_id))
            if updated.rowcount != 1:
                raise RuntimeError("Motion job ledger changed after dispatch")
        return {"job_id": job_id, "status": "SUBMITTED", "provider": "LOCAL_COMFYUI",
                "shot_id": shot_id, "video_verified": False, "youtube_uploaded": False,
                "model_id": model_id,
                "model_quality_verified": False}


def job_status(job_id, *, db_path: Path = DB):
    if not isinstance(job_id, str) or not re.fullmatch(r"[0-9a-f]{32}", job_id):
        raise MotionError("Invalid motion job ID")
    db = _db(db_path)
    if db is None:
        raise KeyError("Motion job does not exist")
    with closing(db):
        row = db.execute("SELECT * FROM motion_jobs WHERE job_id=?", (job_id,)).fetchone()
    if row is None:
        raise KeyError("Motion job does not exist")
    # Terminal provider error is durable. Never poll/retry or reserve quota
    # again just because the remote ComfyUI history was later pruned.
    if row["state"] in {"FAILED", "FAILED_RESOURCE"}:
        return {"job_id": job_id, "film_slug": row["film_slug"],
                "shot_id": row["shot_id"], "status": (
                    "GPU_RESOURCE_FAILURE" if row["state"] == "FAILED_RESOURCE" else "PROVIDER_FAILED"),
                "plan_sha": row["plan_sha"], "workflow_sha": row["workflow_sha"],
                "video_verified": False, "youtube_uploaded": False,
                "automatic_retry": False}
    # Local verified receipt is durable and does not need ComfyUI to stay online.
    if row["state"] == "COMPLETE_UNVERIFIED":
        from agentforge.features.film_studio import motion_verify
        try:
            receipt = motion_verify.inspect_receipt(job_id, db_path=db_path)
        except KeyError:
            pass
        else:
            return {"job_id": job_id, "film_slug": row["film_slug"],
                    "shot_id": row["shot_id"], "status": receipt["state"],
                    "plan_sha": row["plan_sha"], "workflow_sha": row["workflow_sha"],
                    "clip_sha256": receipt["clip_sha256"],
                    "receipt_sha256": receipt["receipt_sha256"],
                    "video_decode_verified": True, "video_accepted": False,
                    "motion_quality_verified": False, "youtube_uploaded": False}
    if row["provider_id"] is None:
        status = "SUBMITTING_UNCERTAIN"
    else:
        record = _json_request("/history/" + row["provider_id"])
        details = record.get(row["provider_id"]) if isinstance(record, dict) else None
        if details is None:
            status = "PROVIDER_QUEUED_OR_UNKNOWN"
        elif (isinstance(details, dict) and isinstance(details.get("status"), dict)
              and details["status"].get("completed") is True
              and details["status"].get("status_str") == "success"):
            status = "COMFY_COMPLETE_NOT_IMPORTED_OR_VERIFIED"
        elif (isinstance(details, dict) and isinstance(details.get("status"), dict)
              and details["status"].get("status_str") in {"error", "failed"}):
            # Explicit ComfyUI terminal error, not a timeout, missing history,
            # ambiguous dispatch or an incomplete/pending provider state.
            status = ("GPU_RESOURCE_FAILURE" if draft_resources.provider_memory_error(details["status"])
                      else "PROVIDER_FAILED")
        else:
            status = "PROVIDER_QUEUED_OR_UNKNOWN"
    if status in {"PROVIDER_FAILED", "GPU_RESOURCE_FAILURE"}:
        terminal = "FAILED_RESOURCE" if status == "GPU_RESOURCE_FAILURE" else "FAILED"
        with closing(_db(db_path, write=True)) as conn, conn:
            conn.execute("BEGIN IMMEDIATE")
            changed = conn.execute("""UPDATE motion_jobs SET state=?,
                updated_at=? WHERE job_id=? AND state='SUBMITTED'
                AND provider_id=?""", (terminal, _now(), job_id, row["provider_id"]))
            if changed.rowcount != 1:
                # A concurrent successful import/reconciliation must not be
                # overwritten or misreported as a freshly failed job.
                current = conn.execute("SELECT state FROM motion_jobs WHERE job_id=?",
                                       (job_id,)).fetchone()
                if current is None or current["state"] != terminal:
                    return {"job_id": job_id, "film_slug": row["film_slug"],
                            "shot_id": row["shot_id"], "status": "STATE_CHANGED_REVIEW_REQUIRED",
                            "plan_sha": row["plan_sha"], "workflow_sha": row["workflow_sha"],
                            "video_verified": False, "youtube_uploaded": False,
                            "automatic_retry": False}
    if status == "COMFY_COMPLETE_NOT_IMPORTED_OR_VERIFIED":
        # Provider completion is a durable, limited-scope status. It is NOT
        # a video QA PASS. Release the one-active-shot quota only after the
        # provider confirms terminal success; do not re-run this shot.
        with closing(_db(db_path, write=True)) as conn, conn:
            conn.execute("BEGIN IMMEDIATE")
            conn.execute("""UPDATE motion_jobs SET state='COMPLETE_UNVERIFIED',
                updated_at=? WHERE job_id=? AND state='SUBMITTED'
                AND provider_id=?""", (_now(), job_id, row["provider_id"]))
    return {"job_id": job_id, "film_slug": row["film_slug"], "shot_id": row["shot_id"],
            "status": status, "plan_sha": row["plan_sha"], "workflow_sha": row["workflow_sha"],
            "video_verified": False, "youtube_uploaded": False, "automatic_retry": False}


def main(argv=None):
    p = argparse.ArgumentParser(description="Owner-only local motion pilot; no auto-upload")
    choices = p.add_subparsers(dest="action", required=True)
    choices.add_parser("health")
    inspect = choices.add_parser("inspect-workflow")
    inspect.add_argument("--workflow", type=Path, required=True)
    for action in ("ltx-workflow", "ltx-readiness"):
        command = choices.add_parser(action)
        command.add_argument("--frames", type=int, choices=motion_ltx.FRAME_PRESETS, default=33)
    submit = choices.add_parser("submit")
    for name in ("film-slug", "shot-id", "plan-sha", "workflow-sha"):
        submit.add_argument("--" + name, required=True)
    submit.add_argument("--workflow", type=Path, required=True)
    submit.add_argument("--prompt-file", type=Path, required=True,
                        help="Local Owner-authored shot prompt; avoids command-line prompt history")
    submit.add_argument("--seed", type=int, required=True)
    submit.add_argument("--confirm-gpu-run", action="store_true")
    submit.add_argument("--confirm-ltx-gate-b", action="store_true")
    submit.add_argument("--confirm-new-attempt", action="store_true")
    submit.add_argument("--image-job")
    submit.add_argument("--image-sha")
    submit.add_argument("--ltx-encoder", type=Path)
    status = choices.add_parser("status")
    status.add_argument("--job-id", required=True)
    jobs = choices.add_parser("jobs")
    jobs.add_argument("--limit", type=int, default=12)
    collect = choices.add_parser("collect")
    collect.add_argument("--job-id", required=True)
    collect.add_argument("--output-dir", type=Path, required=True)
    collect.add_argument("--filename", required=True)
    collect.add_argument("--owner-peak-vram-gib", type=float)
    collect.add_argument("--confirm-import", action="store_true")
    receipt = choices.add_parser("receipt")
    receipt.add_argument("--job-id", required=True)
    args = p.parse_args(argv)
    if args.action == "health":
        result = health()
    elif args.action == "ltx-workflow":
        result = motion_ltx.workflow(args.frames)
    elif args.action == "ltx-readiness":
        result = {"nodes": motion_ltx.check_runtime(PORT, frames=args.frames), "inference_verified": False,
                  "model_weights_verified": False}
    elif args.action == "inspect-workflow":
        info = inspect_workflow(args.workflow)
        result = {k: v for k, v in info.items() if k != "workflow"}
    elif args.action == "status":
        result = job_status(args.job_id)
    elif args.action == "jobs":
        from agentforge.features.film_studio.motion_verify import list_jobs
        result = {"jobs": list_jobs(limit=args.limit),
                  "model_inference_verified": False}
    elif args.action == "collect":
        from agentforge.features.film_studio.motion_verify import import_clip
        result = import_clip(
            job_id=args.job_id, filename=args.filename,
            output_dir=args.output_dir, confirmed=args.confirm_import,
            owner_reported_peak_vram_gib=args.owner_peak_vram_gib)
    elif args.action == "receipt":
        from agentforge.features.film_studio.motion_verify import inspect_receipt
        result = inspect_receipt(args.job_id)
    else:
        result = submit_shot(
            film_slug=args.film_slug, shot_id=args.shot_id,
            plan_sha=args.plan_sha, workflow_path=args.workflow,
            workflow_sha=args.workflow_sha,
            prompt=args.prompt_file.read_text(encoding="utf-8"),
            seed=args.seed, confirmed=args.confirm_gpu_run, image_job=args.image_job,
            image_sha=args.image_sha, ltx_encoder=args.ltx_encoder,
            confirm_ltx_gate_b=args.confirm_ltx_gate_b,
            confirm_new_attempt=args.confirm_new_attempt)
    print(json.dumps(result, ensure_ascii=True, indent=2))


if __name__ == "__main__":
    main()
