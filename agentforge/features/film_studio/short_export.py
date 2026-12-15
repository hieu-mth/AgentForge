"""Offline vertical export from an existing signed, Owner-reviewed release."""
import argparse
import hashlib
import json
import os
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

from agentforge.features.film_studio import production, publishing
from agentforge.features.media import render
from agentforge.paths import ensure_local_root

WIDTH, HEIGHT = 1080, 1920
_FILTER = (f"scale={WIDTH}:{HEIGHT}:force_original_aspect_ratio=decrease:force_divisible_by=2,"
           f"pad={WIDTH}:{HEIGHT}:(ow-iw)/2:(oh-ih)/2,setsar=1")


_CROP_POSITIONS = {"crop-left": "0", "crop-center": "(iw-ow)/2", "crop-right": "iw-ow"}


def _framing_filter(framing):
    if framing == "pad":
        return _FILTER
    x = _CROP_POSITIONS.get(framing)
    if x is None:
        raise ValueError("Unknown portrait framing")
    return (f"scale={WIDTH}:{HEIGHT}:force_original_aspect_ratio=increase:force_divisible_by=2,"
            f"crop={WIDTH}:{HEIGHT}:{x}:(ih-oh)/2,setsar=1")


def _sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _probe(tool, path):
    result = render._run_process(
        [tool, "-v", "error", "-count_frames", "-show_streams", "-of", "json", str(path)],
        cwd=path.parent, timeout=150)
    streams = json.loads(result.stdout)["streams"]
    video = next((item for item in streams if item["codec_type"] == "video"
                  and not item.get("disposition", {}).get("attached_pic")), None)
    if video is None or int(video.get("nb_read_frames", 0)) < 1:
        raise ValueError("No decodable video frames")
    return video, any(item["codec_type"] == "audio" for item in streams)


def export(release_id, release_sha, output, *, confirmed=False, framing="pad", reviewed_source_sha=None,
           db_path=publishing.DB, film_root=production.FILMS):
    if confirmed is not True:
        raise PermissionError("Explicit local FFmpeg confirmation is required")
    video_filter = _framing_filter(framing)
    handoff = publishing.handoff(release_id, db_path=db_path, film_root=film_root)
    if release_sha != handoff["release_sha256"]:
        raise PermissionError("Release SHA does not match the approved release")
    source = ensure_local_root(Path(handoff["video_file"]).absolute())
    target = ensure_local_root(Path(output).absolute())
    if target.suffix.lower() != ".mp4":
        raise ValueError("Output filename must end in .mp4")
    if target.exists():
        raise FileExistsError("Output already exists")
    if not target.parent.is_dir():
        raise ValueError("Output directory must already exist")
    source_sha = handoff["video_sha256"]
    if framing != "pad" and reviewed_source_sha != source_sha:
        raise PermissionError("Crop needs the reviewed source video SHA")
    if _sha(source) != source_sha:
        raise PermissionError("Source MP4 changed")
    ffprobe = render.find_media_tool("ffprobe")
    if not ffprobe:
        raise RuntimeError("ffprobe is required for vertical export")
    ffmpeg = render._ffmpeg()
    before, audio = _probe(ffprobe, source)
    if (before.get("sample_aspect_ratio") not in (None, "N/A", "1:1")
            or any(int(item.get("rotation", 0)) % 360 for item in before.get("side_data_list", []))):
        raise ValueError("Expected an unrotated, square-pixel Studio master")
    with TemporaryDirectory(prefix=".agentforge-short-", dir=target.parent) as folder:
        temporary = Path(folder) / "short.mp4"
        render._run_process(
            [ffmpeg, "-nostdin", "-n", "-v", "error", "-xerror", "-i", str(source),
             "-map", "0:V:0", "-map", "0:a:0?", "-vf", video_filter, "-fps_mode", "passthrough",
             "-map_metadata", "-1", "-map_chapters", "-1", "-c:v", "libx264", "-preset", "fast",
             "-crf", "19", "-threads", "2", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k",
             "-movflags", "+faststart", str(temporary)], cwd=temporary.parent, timeout=180)
        after, exported_audio = _probe(ffprobe, temporary)
        if ((after["width"], after["height"], after["codec_name"], after["pix_fmt"])
                != (WIDTH, HEIGHT, "h264", "yuv420p")
                or after["nb_read_frames"] != before["nb_read_frames"] or audio != exported_audio):
            raise ValueError("Vertical export failed dimensions, frame count or audio verification")
        render._run_process(
            [ffmpeg, "-nostdin", "-v", "error", "-xerror", "-i", str(temporary),
             "-map", "0:v:0", "-map", "0:a:0?", "-f", "null", "-"],
            cwd=temporary.parent, timeout=150)
        if _sha(source) != source_sha:
            raise PermissionError("Source MP4 changed during export")
        digest = _sha(temporary)
        # Same-volume hard link publishes the verified bytes atomically, without overwriting.
        os.link(temporary, ensure_local_root(target))
    return {"status": "READY_FOR_OWNER_REVIEW", "release_id": release_id,
            "release_sha256": release_sha, "framing": framing,
            "source_sha256": source_sha, "video_sha256": digest, "video_file": str(target),
            "width": WIDTH, "height": HEIGHT, "frames": int(after["nb_read_frames"]),
            "audio": exported_audio, "automatic_publication": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--release-id", required=True)
    parser.add_argument("--release-sha", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--framing", choices=("pad", *_CROP_POSITIONS), default="pad")
    parser.add_argument("--reviewed-source-sha", help="Required for cropping; copy Film video SHA after reviewing the crop")
    parser.add_argument("--confirm-local-ffmpeg", action="store_true")
    args = parser.parse_args()
    try:
        result = export(args.release_id, args.release_sha, args.output, confirmed=args.confirm_local_ffmpeg,
                        framing=args.framing, reviewed_source_sha=args.reviewed_source_sha)
    except (KeyError, OSError, RuntimeError, ValueError, subprocess.TimeoutExpired) as error:
        parser.exit(1, f"Short export refused: {error}\n")
    print(json.dumps(result, ensure_ascii=True, indent=2))


if __name__ == "__main__":
    main()
