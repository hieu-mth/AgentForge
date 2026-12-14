"""Inspect or locally assemble verified renders from one film plan."""
import argparse
import hashlib
import json
from pathlib import Path

from agentforge.features.film_studio import long_form, motion_verify, production
from agentforge.paths import ensure_local_root


FORMAT = "agentforge.film.sequence.v1"
RENDER_FORMAT = "agentforge.film.sequence.render.v1"
MAX_SEGMENTS = 8
MAX_RENDER_SECONDS = 180


def build(film_slug, episode_ids, *, film_root=production.FILMS):
    """Anchor exact sources and edit points without rendering or accepting a film."""
    if (not isinstance(episode_ids, (list, tuple)) or not 2 <= len(episode_ids) <= MAX_SEGMENTS):
        raise production.FilmProductionError("Expected 2–8 ordered segments")
    film_slug = long_form._id(film_slug, "film slug")
    ids = [production._tag(episode, "episode ID") for episode in episode_ids]
    if len(ids) != len(set(ids)):
        raise production.FilmProductionError("Repeated segment")
    film = long_form.load_plan(film_root, film_slug)
    planned = [slot["shot_id"] for slot in film["shots"]]
    segments, joins, clips, used = [], [], set(), set()
    shot_offset, frame_offset = 0, 0
    for episode in ids:
        report = production.inspect_render(episode, film_slug, film_root=film_root)
        edit = production.inspect(episode, film_slug, film_root=film_root)
        if report["episode_sha256"] != edit["episode_sha256"] or edit["plan_sha"] != film["plan_sha256"]:
            raise production.FilmProductionError("Segment must use this exact film plan and episode edit")
        shot_ids = [shot["shot_id"] for shot in report["source_clips"]]
        if not shot_ids or shot_ids != planned[shot_offset:shot_offset + len(shot_ids)]:
            raise production.FilmProductionError("Segments must cover the film in order with no gaps or overlaps")
        hashes = {shot["clip_sha256"] for shot in report["source_clips"]}
        if len(hashes) != len(shot_ids) or clips & hashes or report["video_sha256"] in used:
            raise production.FilmProductionError("A clip or segment would repeat in the finished film")
        clips.update(hashes)
        used.add(report["video_sha256"])

        technical = report["technical"]
        frames = len(shot_ids) * production.FRAMES_PER_SHOT
        if (technical.get("frames_decoded") != frames
                or technical.get("fps") != production.FRAME_RATE
                or technical.get("full_decode_pass") is not True):
            raise production.FilmProductionError("Segment missing its verified frame count or full decode")
        if segments:
            joins.append({
                "frame": frame_offset,
                "from_shot": planned[shot_offset - 1], "to_shot": shot_ids[0],
                "review": "NOT_REVIEWED",
            })
        segments.append({
            "episode_id": episode,
            "episode_sha256": report["episode_sha256"],
            "receipt_sha256": report["receipt_sha256"],
            "video_sha256": report["video_sha256"],
            "caption_sha256": report["caption_sha256"],
            "audio_kind": report["audio_kind"],
            "shot_ids": shot_ids, "start_frame": frame_offset, "frames": frames,
        })
        frame_offset += frames
        shot_offset += len(shot_ids)
    if shot_offset != len(planned):
        raise production.FilmProductionError("End of film plan is missing")
    body = {
        "format": FORMAT, "film_slug": film_slug, "plan_sha256": film["plan_sha256"],
        "segments": segments, "joins": joins, "total_frames": frame_offset,
        "fps": production.FRAME_RATE, "runtime_seconds": round(frame_offset / production.FRAME_RATE, 3),
        "master_output": "NOT_RENDERED", "creative_quality": "NOT_VERIFIED",
    }
    return {**body, "sequence_sha256": production._digest(body)}


def _assemble(sequence, sources, output):
    rate = sequence["fps"]
    args = ["-hide_banner", "-nostdin", "-v", "error", "-xerror", "-n", "-filter_complex_threads", "2"]
    filters = []
    for index, (segment, src) in enumerate(zip(sequence["segments"], sources, strict=True)):
        args.extend(["-protocol_whitelist", "file", "-f", "mov", "-i", str(src)])
        frames = segment["frames"]
        samples = frames * 48000 // rate
        filters.extend([
            f"[{index}:v:0]trim=end_frame={frames},setpts=N/({rate}*TB),setsar=1,format=yuv420p[v{index}]",
            f"[{index}:a:0]aformat=sample_rates=48000:channel_layouts=mono,apad,"
            f"atrim=end_sample={samples},asetpts=N/SR/TB[a{index}]",
        ])
    filters.extend([
        "".join(f"[v{i}]" for i in range(len(sources))) + f"concat=n={len(sources)}:v=1:a=0[video]",
        "".join(f"[a{i}]" for i in range(len(sources))) + f"concat=n={len(sources)}:v=0:a=1[audio]",
    ])
    production._run([
        *args, "-filter_complex", ";".join(filters), "-map", "[video]", "-map", "[audio]",
        "-r", str(rate), "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-threads", "2",
        "-c:a", "aac", "-b:a", "112k", "-movflags", "+faststart", "-f", "mp4", str(output),
    ], timeout=540)


def _audio_check(output, frames, fps):
    raw = motion_verify._run("ffprobe", [
        "-v", "error", "-select_streams", "a:0", "-show_entries",
        "stream=sample_rate,channels,duration_ts,time_base", "-of", "json", str(output),
    ], seconds=30)
    try:
        audio = json.loads(raw)["streams"][0]
        samples = int(audio["duration_ts"])
        if (audio["sample_rate"] != "48000" or audio["channels"] != 1
                or audio["time_base"] != "1/48000" or abs(samples - frames * 48000 // fps) > 1024):
            raise ValueError("Audio duration does not match the frame timeline")
    except (ValueError, KeyError, IndexError, TypeError) as exc:
        raise production.FilmProductionError("Master audio failed timeline verification") from exc
    return samples


def master_folder(film_slug, sequence_sha256, *, film_root=None):
    slug = long_form._id(film_slug, "film slug")
    sha = production._checksum(sequence_sha256, "sequence SHA")
    return ensure_local_root(Path(production.FILMS if film_root is None else film_root)
                             / slug / "sequences" / sha)


def master_available(film_slug, sequence_sha256):
    """Existence hint only; playback still verifies the receipt and both files."""
    try:
        folder = master_folder(film_slug, sequence_sha256)
        return all(ensure_local_root(folder / name).is_file() for name in ("render-receipt.json", "master.mp4"))
    except OSError:
        return False


def verify_master(film_slug, sequence_sha256, stream, *, film_root=None):
    folder = master_folder(film_slug, sequence_sha256, film_root=film_root)
    receipt = production._signed(production._read_json(folder / "render-receipt.json"), "receipt_sha256")
    edit = production._signed(receipt.get("sequence"), "sequence_sha256")
    technical = receipt.get("technical")
    if (receipt.get("format") != RENDER_FORMAT
            or edit.get("format") != FORMAT
            or edit.get("film_slug") != film_slug
            or edit["sequence_sha256"] != sequence_sha256
            or not isinstance(technical, dict)
            or technical.get("full_decode_pass") is not True
            or type(edit.get("total_frames")) is not int or edit["total_frames"] < 1
            or technical.get("frames_decoded") != edit["total_frames"]
            or receipt.get("caption_sha256") != production._file_hash(folder / "captions.srt")
            or receipt.get("video_sha256") != hashlib.file_digest(stream, "sha256").hexdigest()):
        raise production.FilmProductionError("Master receipt or file does not match the selected sequence")


def render(film_slug, episode_ids, sequence_sha256, *, confirmed=False, film_root=production.FILMS):
    """Render the exact approved edit using existing local sources, never overwriting."""
    if confirmed is not True:
        raise PermissionError("Owner must approve local sequence assembly")
    production.ops_control.require_active()
    sequence = build(film_slug, episode_ids, film_root=film_root)
    if production._checksum(sequence_sha256, "sequence SHA") != sequence["sequence_sha256"]:
        raise PermissionError("Sequence SHA changed after Owner inspection")
    if sequence["runtime_seconds"] > MAX_RENDER_SECONDS:
        raise production.FilmProductionError("The sequence renderer supports up to 180 seconds")
    shots, sources = [], []
    for segment in sequence["segments"]:
        episode = segment["episode_id"]
        edit = production.inspect(episode, film_slug, film_root=film_root)
        if edit["episode_sha256"] != segment["episode_sha256"]:
            raise PermissionError("Episode changed before render")
        shots.extend(edit["shots"])
        sources.append(ensure_local_root(production._folder(film_slug, episode, film_root) / "episode.mp4"))

    folder = master_folder(film_slug, sequence_sha256, film_root=film_root)
    folder.parent.mkdir(parents=True, exist_ok=True)
    folder.mkdir(exist_ok=False)
    pending, video, captions, receipt, draft_receipt = (
        folder / name for name in ("master.pending.mp4", "master.mp4", "captions.srt",
                                   "render-receipt.json", "render-receipt.pending.json")
    )
    committed = False
    try:
        _assemble(sequence, sources, pending)
        if not pending.is_file() or not production.MIN_MP4 <= pending.stat().st_size <= production.MAX_OUTPUT_BYTES:
            raise production.FilmProductionError("Missing or oversized sequence MP4")
        technical = production._probe_master(pending, len(shots))
        technical["audio_duration_samples_48000"] = _audio_check(pending, sequence["total_frames"], sequence["fps"])
        if build(film_slug, episode_ids, film_root=film_root) != sequence:
            raise PermissionError("Inputs changed during sequence render")
        with captions.open("x", encoding="utf-8", newline="\n") as stream:
            stream.write(production._srt(shots))
        body = {
            "format": RENDER_FORMAT,
            "sequence": sequence,
            "video_sha256": production._file_hash(pending),
            "caption_sha256": production._file_hash(captions),
            "technical": technical,
            "owner_watched": False, "creative_quality": "NOT_VERIFIED", "published": False,
        }
        result = {**body, "receipt_sha256": production._digest(body)}
        with draft_receipt.open("x", encoding="utf-8") as stream:
            json.dump(result, stream, ensure_ascii=True, indent=2)
        pending.rename(video)
        draft_receipt.rename(receipt)
        committed = True
        return result
    finally:
        if not committed:
            for item in (pending, video, captions, receipt, draft_receipt):
                item.unlink(missing_ok=True)
            folder.rmdir()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("film_slug")
    parser.add_argument("episodes", nargs="+", metavar="episode")
    parser.add_argument("--render-sha", help="Render the exact inspected sequence SHA")
    parser.add_argument("--confirm-ffmpeg", action="store_true", help="Approve one local FFmpeg render")
    args = parser.parse_args()
    try:
        if args.confirm_ffmpeg or args.render_sha is not None:
            report = render(args.film_slug, args.episodes, args.render_sha, confirmed=args.confirm_ffmpeg)
        else:
            report = build(args.film_slug, args.episodes)
    except (ValueError, OSError) as exc:
        parser.exit(2, f"Film sequence: {exc}\n")
    print(json.dumps(report, ensure_ascii=True, indent=2))


if __name__ == "__main__":
    main()
