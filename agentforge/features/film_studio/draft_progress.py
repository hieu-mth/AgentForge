"""Read the recorded per-shot input disposition without opening its ledger or media."""
import re

from agentforge.features.film_studio import motion_verify


def recorded_continuation_frames(job):
    """Local shots with no own still and an exact persisted preceding-frame source."""
    if (job.get("brief", {}).get("mode") != "motion" or job.get("deferred_media_binding")
            or (job.get("production_plan") or {}).get("method") not in {None, "local"}):
        return []
    board = job.get("board")
    scenes = board.get("scenes") if isinstance(board, dict) else None
    if not isinstance(scenes, list):
        return []
    indexes = []
    for index in range(1, len(scenes)):
        scene, previous = scenes[index], scenes[index - 1]
        if not isinstance(scene, dict) or not isinstance(previous, dict):
            continue
        if scene.get("asset") or scene.get("job_id"):
            continue  # Preserve historical and owner-provided stills in progress.
        plan, evidence = scene.get("continuity_plan"), scene.get("motion_source")
        motion_job = scene.get("motion_job")
        if (not isinstance(plan, dict) or plan.get("transition") != "CONTINUE"
                or not previous.get("shot_id") or plan.get("previous_shot_id") != previous["shot_id"]
                or not isinstance(motion_job, str) or not re.fullmatch(r"[0-9a-f]{32}", motion_job)
                or not isinstance(evidence, dict)):
            continue
        frame_sha = evidence.get("image_sha256")
        if not isinstance(frame_sha, str) or not re.fullmatch(r"[0-9a-f]{64}", frame_sha):
            continue
        try:
            marker = motion_verify.continuation_marker(previous)
        except motion_verify.MotionVerificationError:
            continue
        if evidence.get("source") == marker:
            indexes.append(index)
    return indexes
