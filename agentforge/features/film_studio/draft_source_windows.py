"""Opt-in changes to the visible portion of verified shots, for a derivative only."""
import re
from fractions import Fraction

from agentforge.features.film_studio import draft_pipeline, draft_timeline, short_export, studio_runtime


# Bound simultaneous decoders independently of the storyboard's shot count.
MAX_WINDOWS = 4


def _chained(item):
    source = item.get("motion_source") or {}
    return ((item.get("continuity_plan") or {}).get("transition") == "CONTINUE"
            or "previous_job" in source or "source" in source)


def validate(job, receipt, requested):
    """Pin both the reviewed cut and its sources; never take a path from the client."""
    if not isinstance(requested, list) or len(requested) > MAX_WINDOWS:
        raise ValueError("Chỉ đổi đoạn nguồn của tối đa 4 cảnh mỗi bản dọc.")
    if not requested:
        return []
    if (job["brief"].get("mode") != "motion" or draft_pipeline._has_retired_edit(job)
            or draft_timeline.digest(job) != receipt["storyboard_sha"]):
        raise ValueError("Cần bản dựng chuyển động gốc khớp storyboard đã duyệt.")
    if (receipt.get("audio") or {}).get("mode") == "CLOUD_NATIVE":
        raise ValueError("Không đổi đoạn hình khi bản dựng dùng tiếng gốc của clip.")
    scenes, shots = job["board"]["scenes"], receipt["shots"]
    limit = draft_timeline.MAX_DURATION_SECONDS * draft_timeline.job_fps(job)
    previous = -1
    windows = []
    for item in requested:
        if not isinstance(item, dict) or item.keys() != {"index", "shot_id", "motion_sha", "start_frame"}:
            raise ValueError("Đoạn nguồn không hợp lệ.")
        index, start = item["index"], item["start_frame"]
        if (type(index) is not int or not previous < index < len(scenes)
                or type(start) is not int or not 1 <= start < limit):
            raise ValueError("Kiểm tra thứ tự cảnh và khung bắt đầu.")
        scene, shot = scenes[index], shots[index]
        if (not scene.get("shot_id") or item["shot_id"] != scene["shot_id"]
                or not scene.get("motion_job") or scene["motion_job"] != shot.get("motion_job")
                or not isinstance(item["motion_sha"], str) or not re.fullmatch("[0-9a-f]{64}", item["motion_sha"])
                or item["motion_sha"] != scene.get("motion_sha") or item["motion_sha"] != shot.get("motion_sha")):
            raise ValueError("Clip nguồn đã thay đổi. Mở lại bản dựng để chọn đoạn.")
        if any(_chained(row) for rows in (scenes, shots) for row in rows[index:index+2]):
            raise ValueError("Không đổi đoạn tại điểm nối tiếp giữa hai cảnh.")
        windows.append({"index": index, "shot_id": scene["shot_id"], "motion_sha": scene["motion_sha"],
                        "start_frame": start})
        previous = index
    return windows


def verified_paths(job, windows):
    if not windows:
        return []
    adapter = studio_runtime.motion_artifacts(job)
    paths = []
    for item in windows:
        # clip_path checks the stored motion ledger/receipt and the actual bytes.
        scene = job["board"]["scenes"][item["index"]]
        try:
            paths.append(adapter.clip_path(scene))
        except (OSError, KeyError, ValueError) as exc:
            raise ValueError(f"Không xác minh được clip nguồn cảnh {item['index'] + 1}.") from exc
    if sum(path.stat().st_size for path in paths) > draft_pipeline.MAX_MOTION_INPUTS:
        raise ValueError("Các đoạn nguồn vượt giới hạn dung lượng dựng phim.")
    return paths


def overlay(windows, paths, first_input, ffprobe, master, frames, fps):
    """Use integer PTS at the timeline FPS; master frames outside each slot pass through."""
    graph = [f"[0:v:0]settb=1/{fps},setpts=N[base0]"]
    inputs = []
    for offset, (window, path) in enumerate(zip(windows, paths, strict=True)):
        index, start = window["index"], window["start_frame"]
        count = frames[index]
        clip, _ = short_export._probe(ffprobe, path)
        if (int(clip["nb_read_frames"]) < start + count
                or (clip["width"], clip["height"]) != (master["width"], master["height"])
                or Fraction(clip["avg_frame_rate"]) != fps
                or clip.get("sample_aspect_ratio") not in (None, "N/A", "1:1")
                or any(int(item.get("rotation", 0)) % 360 for item in clip.get("side_data_list", []))):
            raise ValueError(f"Đoạn nguồn cảnh {index+1} không đủ khung hoặc không khớp bản dựng.")
        inputs += ["-threads", "1", "-i", str(path)]
        at = sum(frames[:index])
        graph.append(f"[{first_input+offset}:v:0]trim=start_frame={start}:end_frame={start+count},"
                     f"settb=1/{fps},setpts=N+{at},setsar=1[insert{offset}]")
        graph.append(f"[base{offset}][insert{offset}]overlay=eof_action=pass:repeatlast=0:"
                     f"enable='between(n,{at},{at+count-1})'[base{offset+1}]")
    return inputs, ";".join(graph) + ";", f"[base{len(windows)}]"
