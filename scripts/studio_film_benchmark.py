"""Score the fixed three-shot Studio clip trial from local files, without inference."""
import argparse
from decimal import Decimal, InvalidOperation
import hashlib
import json
import sqlite3
from pathlib import Path
from subprocess import TimeoutExpired

from agentforge.features.media import render


TRIAL = "studio-occlusion-v1"
EVIDENCE_TRIAL = "studio-occlusion-v2"
LEAD_ONLY_EVIDENCE_TRIAL = "studio-occlusion-v2-lead-only"
ACTION_EVENTS = {
    "approach": ("cat_arrives", "looks_at_phone"),
    "occlusion": ("cat_hidden", "same_cat_reappears"),
    "reverse": ("phone_still", "paw_contact", "phone_slides"),
}
SHOTS = ("approach", "occlusion", "reverse")
BENCHMARK_SHOT_SECONDS = 6
BENCHMARK_TOLERANCE_SECONDS = Decimal("0.25")
SHORT_PROBE_SHOT_SECONDS = 2
REFERENCES = {"lead", "second_cat", "blue_phone"}
LEAD_ONLY_REFERENCES = {"lead", "blue_phone"}
RUBRIC = {"identity", "motion", "continuity", "framing", "audio"}


def _sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _local(root, value, extension=None):
    if not isinstance(value, str) or not value.strip():
        raise ValueError("Expected a local file path")
    path = (root / value).resolve()
    if not path.is_relative_to(root) or not path.is_file() or (extension and path.suffix.lower() != extension):
        raise ValueError("File must exist inside the benchmark folder and match the expected type")
    return path


def _amount(value, field):
    try:
        number = Decimal(str(value))
    except InvalidOperation:
        raise ValueError(f"{field} must be a nonnegative number") from None
    if not number.is_finite() or not 0 <= number <= 1_000_000 or number.as_tuple().exponent < -8:
        raise ValueError(f"{field} must be a nonnegative number (up to eight decimal places)")
    return number


def _inspect(clip):
    ffprobe = render.find_media_tool("ffprobe")
    if not ffprobe:
        raise RuntimeError("ffprobe is required")
    ffmpeg = render._ffmpeg()
    options = ["-v", "error", "-protocol_whitelist", "file", "-f", "mov"]
    streams = json.loads(render._run_process([
        ffprobe, *options, "-select_streams", "V:0", "-show_entries", "stream=codec_type,width,height,duration",
        "-of", "json", str(clip),
    ], cwd=clip.parent, timeout=45).stdout)["streams"]
    video = next((stream for stream in streams if stream["codec_type"] == "video"), None)
    if video is None or "duration" not in video:
        raise ValueError("An MP4 attempt must contain a video stream with known duration")
    seconds = _amount(video["duration"], "video duration")
    if not 0 < seconds <= 30:
        raise ValueError("An attempt must be between 0 and 30 seconds")
    render._run_process([
        ffmpeg, "-nostdin", "-xerror", *options, "-i", str(clip),
        "-abort_on", "empty_output_stream", "-map", "0:V:0", "-map", "0:a:0?", "-f", "null", "-",
    ], cwd=clip.parent, timeout=60)
    return seconds, (video["width"], video["height"])


def _observed_action(row, seconds):
    review = row.get("review")
    if review is None:
        return "NOT_REVIEWED"
    if not isinstance(review, dict):
        raise ValueError("Expected a human review object")
    evidence = review.get("action_evidence")
    if not isinstance(evidence, dict) or set(evidence) != {"verdict", "observed_seconds", "note"}:
        raise ValueError("V2 review needs action_evidence: verdict, observed_seconds and note")
    verdict, events, note = evidence["verdict"], evidence["observed_seconds"], evidence["note"]
    required = ACTION_EVENTS[row["shot"]]
    if (verdict not in ("PASS", "FAIL", "UNSEEN") or not isinstance(events, dict)
            or events.keys() - set(required) or not isinstance(note, str) or not note.strip()):
        raise ValueError("Record valid action events and a note, even if the action could not be seen")
    stamps = {name: _amount(value, name) for name, value in events.items()}
    if any(value >= seconds for value in stamps.values()):
        raise ValueError("Action timestamp is outside the decoded clip")
    if verdict != "PASS":
        return verdict
    if len(stamps) != len(required):
        raise ValueError("PASS requires every expected action timestamp")
    if any(stamps[a] >= stamps[b] for a, b in zip(required, required[1:])):
        raise ValueError("PASS timestamps must follow the expected action order; use FAIL or UNSEEN")
    return verdict


def _review(row, digest, technical, action=None):
    review = row.get("review")
    if review is None:
        return "NOT_REVIEWED"
    if not isinstance(review, dict) or review.get("sha256") != digest:
        raise ValueError("Review SHA must match the exact reviewed MP4")
    scores, critical, note = review.get("scores"), review.get("critical"), review.get("note")
    if (not isinstance(scores, dict) or scores.keys() != RUBRIC
            or any(type(value) is not int or not 1 <= value <= 5 for value in scores.values())
            or type(critical) is not bool or not isinstance(note, str)):
        raise ValueError("Review needs all five 1–5 scores, a critical flag and a note")
    if critical or min(scores.values()) < 4 or not technical or action in ("FAIL", "UNSEEN"):
        if not (note.strip() or action in ("FAIL", "UNSEEN")):
            raise ValueError("Explain why the attempt was rejected")
        return "REJECT"
    return "ACCEPT"


def benchmark(manifest):
    manifest = manifest.resolve()
    root = manifest.parent
    data = json.loads(manifest.read_text(encoding="utf-8"))
    trial = data.get("trial") if isinstance(data, dict) else None
    if trial not in (TRIAL, EVIDENCE_TRIAL, LEAD_ONLY_EVIDENCE_TRIAL):
        raise ValueError(f"Expected benchmark trial {TRIAL}, {EVIDENCE_TRIAL} or {LEAD_ONLY_EVIDENCE_TRIAL}")
    lead_only = trial == LEAD_ONLY_EVIDENCE_TRIAL
    require_action = trial in (EVIDENCE_TRIAL, LEAD_ONLY_EVIDENCE_TRIAL)
    reference_roles = LEAD_ONLY_REFERENCES if lead_only else REFERENCES
    refs = data.get("references")
    if not isinstance(refs, dict) or refs.keys() != reference_roles:
        required = "lead, blue_phone" if lead_only else "lead, second_cat, blue_phone"
        raise ValueError(f"Reference files required: {required}")
    refs = {role: _sha(_local(root, path)) for role, path in refs.items()}
    if len(set(refs.values())) != len(reference_roles):
        raise ValueError("Use distinct reference files")
    aspect = data.get("aspect")
    if aspect not in ("9:16", "16:9"):
        raise ValueError("Aspect must be 9:16 or 16:9")
    horizontal, vertical = map(int, aspect.split(":"))
    rows = data.get("attempts")
    if not isinstance(rows, list) or not 1 <= len(rows) <= 6:
        raise ValueError("Expected one to six attempts: up to two per shot")
    shots = {shot: [] for shot in SHOTS}
    seen = set()
    for row in rows:
        if not isinstance(row, dict) or row.get("shot") not in SHOTS:
            raise ValueError("Unknown trial shot")
        entries = shots[row["shot"]]
        if len(entries) == 2:
            raise ValueError("Only one retry per shot")
        clip = _local(root, row.get("clip"), ".mp4")
        digest = _sha(clip)
        if digest in seen:
            raise ValueError("Do not count the same clip twice")
        seen.add(digest)
        model = row.get("model")
        if not isinstance(model, str) or not model.strip():
            raise ValueError("Declare the provider and exact model version for each attempt")
        seconds, (width, height) = _inspect(clip)
        if _sha(clip) != digest:
            raise ValueError("Clip changed during verification")
        technical = abs(seconds - BENCHMARK_SHOT_SECONDS) <= BENCHMARK_TOLERANCE_SECONDS and width * vertical == height * horizontal
        action = _observed_action(row, seconds) if require_action else None
        entries.append({
            "clip": clip.relative_to(root).as_posix(),
            "sha256": digest, "model_reported": model,
            "job_id_reported": row.get("job_id"), "seed_reported": row.get("seed"),
            "runtime_seconds_reported": (str(_amount(row["runtime_seconds"], "runtime_seconds"))
                                         if row.get("runtime_seconds") is not None else None),
            "cost_usd_reported": (str(_amount(row["cost_usd"], "cost_usd"))
                                  if row.get("cost_usd") is not None else None),
            "seconds": str(seconds), "width": width, "height": height, "decode": "PASS",
            "technical": "PASS" if technical else "FAIL",
            "human_result": _review(row, digest, technical, action), "human_review": row.get("review"),
            **({"observed_action": action, "required_action_events": ACTION_EVENTS[row["shot"]]} if require_action else {}),
        })
    selected = {}
    for shot, entries in shots.items():
        accepted = [entry for entry in entries if entry["human_result"] == "ACCEPT"]
        if len(accepted) > 1:
            raise ValueError("Mark at most one accepted output per shot")
        if accepted:
            selected[shot] = accepted[0]
    complete = len(selected) == len(SHOTS) and all(
        entry["human_result"] != "NOT_REVIEWED" for entries in shots.values() for entry in entries
    )
    costs = [entry["cost_usd_reported"] for entries in shots.values() for entry in entries]
    total = sum(map(Decimal, costs), Decimal(0)) if all(cost is not None for cost in costs) else None
    kept = sum((Decimal(entry["seconds"]) for entry in selected.values()), Decimal(0))
    return {
        "trial": data["trial"], "aspect": aspect, "reference_sha256": refs,
        **({"action_verification": "HUMAN_REPORTED_FROM_WHOLE_SHOT"} if require_action else {}),
        "shots": shots, "accepted_seconds": str(kept),
        "total_reported_usd": str(total) if total is not None else None,
        "reported_usd_per_accepted_second": str(round(total / kept, 8)) if complete and total is not None else None,
        "gate": "SHOT_TRIAL_PASS" if complete else "SHOT_TRIAL_NOT_PASSED",
        "sequence_quality": "NOT_VERIFIED",
    }


def _declared_source_seconds(candidate, slot_seconds):
    """The fixed local graph or a provider's shortest declared request that covers the slot."""
    fps, maximum = candidate["fps"], candidate["max_frames"]
    if slot_seconds * fps > maximum:
        return None
    if candidate["method"] == "local":
        return Decimal(maximum) / fps
    durations = candidate["billable_durations_seconds"]
    return next((Decimal(seconds) for seconds in sorted(durations) if seconds >= slot_seconds), None)


def _route_preflight(candidate, tools_present):
    image_input = candidate["method"] != "cloud" and "image-to-video" in candidate["input_modes"]
    common_blockers = []
    if not candidate["execution_ready"]:
        common_blockers.append("STUDIO_ROUTE_OR_POLICY_NOT_CONFIGURED")
    if not tools_present:
        common_blockers.append("LOCAL_MEDIA_TOOLS_MISSING")
    if not image_input:
        common_blockers.append("NO_REFERENCE_IMAGE_INPUT_ON_THIS_ROUTE")

    def check(slot_seconds, *, benchmark=False):
        requested = _declared_source_seconds(candidate, slot_seconds)
        blockers = common_blockers.copy()
        if requested is None:
            blockers.append("SHOT_EXCEEDS_DECLARED_DURATION")
        elif benchmark and abs(requested - BENCHMARK_SHOT_SECONDS) > BENCHMARK_TOLERANCE_SECONDS:
            blockers.append("NO_DECLARED_NATIVE_SIX_SECOND_SOURCE")
        return {"slot_seconds": slot_seconds,
                "declared_source_seconds": None if requested is None else round(float(requested), 3),
                "metadata_compatible": not blockers, "blockers": blockers}

    return {
        "profile_id": candidate["id"], "model": candidate["model"], "method": candidate["method"],
        "configuration_admitted": candidate["execution_ready"], "reference_image_input_declared": image_input,
        "fps": candidate["fps"], "max_frames": candidate["max_frames"],
        "declared_cloud_durations_seconds": candidate.get("billable_durations_seconds"),
        "short_probe": check(SHORT_PROBE_SHOT_SECONDS),
        "lead_only_benchmark": check(BENCHMARK_SHOT_SECONDS, benchmark=True),
    }


def preflight(strategy="assigned", *, db_path=None):
    """Read only Model Hub's declared contracts and locate tools; do not probe runtimes."""
    from agentforge.ai import model_hub

    try:
        revision, candidates = model_hub.production_candidates(strategy, db_path=db_path)
    except (sqlite3.Error, ValueError, KeyError) as exc:
        raise ValueError("Cannot read a valid local Model Hub configuration.") from exc
    missing = [tool for tool in ("ffmpeg", "ffprobe") if not render.find_media_tool(tool)]
    routes = [_route_preflight(candidate, not missing) for candidate in candidates]
    benchmark_compatible = any(route["lead_only_benchmark"]["metadata_compatible"] for route in routes)
    return {
        "scope": "DECLARED_CONFIGURATION_ONLY",
        "result": "BENCHMARK_METADATA_COMPATIBLE" if benchmark_compatible else "BENCHMARK_METADATA_NOT_COMPATIBLE",
        "notice": ("Exit 0 means the declared configuration matches, not that the runtime or output quality "
                   "was tested. Actual generation may still fail."),
        "runtime_status": "NOT_CHECKED", "runtime_verified": False, "inference_invoked": False,
        "strategy": strategy, "model_hub_revision": revision,
        "missing_media_tools": missing,
        "blockers": [] if routes else ["NO_COMPATIBLE_VIDEO_ROUTE_IN_SCOPE"],
        "short_probe_metadata_compatible": any(route["short_probe"]["metadata_compatible"] for route in routes),
        "lead_only_benchmark_metadata_compatible": benchmark_compatible,
        "routes": routes,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path, nargs="?", help="Score decoded local MP4s from this JSON manifest.")
    parser.add_argument("--preflight", action="store_true",
                        help="Check only declared motion duration, image-input/policy and installed tools; no inference.")
    parser.add_argument("--strategy", choices=("assigned", "auto"),
                        help="With --preflight: inspect the assigned route (default) or list configured alternatives.")
    args = parser.parse_args()
    if args.preflight == (args.manifest is not None):
        parser.error("Provide a manifest or --preflight, not both.")
    if args.strategy and not args.preflight:
        parser.error("--strategy requires --preflight.")
    try:
        report = preflight(args.strategy or "assigned") if args.preflight else benchmark(args.manifest)
    except (ValueError, OSError, RuntimeError, TimeoutExpired) as exc:
        parser.exit(2, f"Benchmark error: {exc}\n")
    print(json.dumps(report, ensure_ascii=True, indent=2))
    if args.preflight:
        return 0 if report["lead_only_benchmark_metadata_compatible"] else 1
    return 0 if report["gate"] == "SHOT_TRIAL_PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())
