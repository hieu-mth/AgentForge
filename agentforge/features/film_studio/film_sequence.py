"""Build a read-only edit manifest from verified renders of one film plan."""
import argparse
import json

from agentforge.features.film_studio import long_form, production


FORMAT = "agentforge.film.sequence.v1"
MAX_SEGMENTS = 8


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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("film_slug")
    parser.add_argument("episodes", nargs="+", metavar="episode")
    args = parser.parse_args()
    try:
        sequence = build(args.film_slug, args.episodes)
    except (ValueError, OSError) as exc:
        parser.exit(2, f"Film sequence: {exc}\n")
    print(json.dumps(sequence, ensure_ascii=True, indent=2))


if __name__ == "__main__":
    main()
