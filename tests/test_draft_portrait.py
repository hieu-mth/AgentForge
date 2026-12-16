"""Verified local portrait output: real FFmpeg, no model, no Owner media."""
import array
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from agentforge.features.film_studio import draft_pipeline as draft, draft_portrait as portrait, draft_timeline
from agentforge.features.media import render


class DraftPortraitTests(unittest.TestCase):
    def test_verified_clip_crop_changes_at_exact_frames_and_burns_vietnamese(self):
        if not render.find_media_tool("ffprobe"):
            self.skipTest("ffprobe unavailable")
        try:
            ffmpeg = render._ffmpeg()
        except RuntimeError:
            self.skipTest("FFmpeg unavailable")
        with tempfile.TemporaryDirectory() as directory, patch.object(draft, "WORKSPACE_DIR", Path(directory)), \
                patch.object(portrait.ops_control, "require_active"):
            root = Path(directory)
            fps = draft_timeline.STILL_FPS
            frames = fps // 2
            scenes = [{"shot_id": str(i) * 32, "frames": frames, "caption": "Ủa, không phải của mình?" if i == 3 else ""}
                      for i in range(1, 4)]
            job = {"id": "a"*32, "status": "REVIEW", "storyboard_version": 1, "approved_storyboard_sha": "b"*64,
                   "brief": {"ratio": "16:9"}, "board": {"scenes": scenes}}
            source = draft._video_file(job)
            source.parent.mkdir(parents=True)
            render._run_process([ffmpeg, "-v", "error", "-f", "lavfi", "-i",
                                 f"color=red:s=300x180:r={fps},drawbox=x=100:y=0:w=100:h=180:color=lime:t=fill,"
                                 "drawbox=x=200:y=0:w=100:h=180:color=blue:t=fill",
                                 "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
                                 "-t", "1.5", "-threads", "1", "-c:v", "libx264", "-c:a", "aac", str(source)],
                                cwd=root)
            job["video_sha"] = portrait.short_export._sha(source)
            srt = draft_timeline.captions(scenes, fps)
            job["subtitle_sha"] = draft._sha(srt)
            report = {"video_sha": job["video_sha"], "subtitle_sha": job["subtitle_sha"],
                      "version": 1, "storyboard_sha": job["approved_storyboard_sha"], "shots": scenes,
                      "technical": {"frames_decoded": frames * 3, "fps": fps}}
            info = source.with_suffix(".receipt.json")
            info.write_text(json.dumps(report), encoding="utf-8")
            job["receipt_sha"] = draft._sha(info.read_bytes())
            request = {"ack": "EXPORT_LOCAL_PORTRAIT", "video_sha": job["video_sha"], "receipt_sha": job["receipt_sha"],
                       "framing": ["crop-left", "crop-right", "pad"], "burn_captions": False}
            with self.assertRaisesRegex(ValueError, "đã đổi"):
                portrait.export(job, dict(request, video_sha="0"*64))
            with self.assertRaisesRegex(ValueError, "mỗi cảnh"):
                portrait.export(job, dict(request, framing=["pad"]))
            with self.assertRaisesRegex(ValueError, "chờ duyệt"):
                portrait.export(dict(job, status="REJECTED"), request)

            clean = portrait.export(job, request)
            captioned = portrait.export(job, dict(request, burn_captions=True))
            self.assertEqual((clean["frames"], clean["width"], clean["height"]), (frames*3, 1080, 1920))
            clean_path, verify = portrait.download(job, clean["url"].split("/portrait-")[-1])
            captioned_path, _ = portrait.download(job, captioned["url"].split("/portrait-")[-1])
            with clean_path.open("rb") as stream:
                verify(stream)
            self.assertEqual(portrait.export(job, request), clean)
            self.assertEqual(portrait.short_export._sha(source), job["video_sha"])

            rgb = root / "transitions.rgb"
            render._run_process([ffmpeg, "-v", "error", "-i", str(clean_path), "-an", "-vf",
                                 f"select='eq(n,{frames-1})+eq(n,{frames})+eq(n,{frames*2-1})+eq(n,{frames*2})',"
                                 "crop=2:2:538:40,format=rgb24", "-fps_mode", "passthrough",
                                 "-threads", "1", "-f", "rawvideo", str(rgb)], cwd=root)
            samples = rgb.read_bytes()
            self.assertEqual(len(samples), 48)
            for i, channel in enumerate([0, 2, 2, None]):
                pixel = samples[i*12:i*12+3]
                if channel is None:
                    self.assertLess(max(pixel), 12)
                else:
                    self.assertGreater(pixel[channel], 220)

            for name, file in (("master", source), ("captions", captioned_path)):
                sound = root / (name+".aac")
                render._run_process([ffmpeg, "-v", "error", "-i", str(file), "-map", "0:a:0",
                                     "-c:a", "copy", "-f", "adts", str(sound)], cwd=root)
            self.assertEqual((root/"master.aac").read_bytes(), (root/"captions.aac").read_bytes())

            pixels = root / "subtitle.rgb"
            render._run_process([ffmpeg, "-v", "error", "-i", str(captioned_path), "-an", "-vf",
                                 f"select='eq(n,{frames*2-1})+eq(n,{frames*2})',"
                                 "crop=1080:550:0:1370,format=rgb24", "-fps_mode", "passthrough",
                                 "-threads", "1", "-f", "rawvideo", str(pixels)], cwd=root)
            raw = pixels.read_bytes()
            size = 1080*550*3
            self.assertEqual(len(raw), size*2)
            lite = [sum(min(data[i:i+3]) > 200 for i in range(0,len(data),3))
                    for data in (raw[:size], raw[size:])]
            self.assertEqual(lite[0], 0)
            self.assertGreater(lite[1], 200)

    def test_optional_125_percent_keeps_master_and_retimes_cut_caption_and_audio(self):
        ffprobe = render.find_media_tool("ffprobe")
        if not ffprobe:
            self.skipTest("ffprobe unavailable")
        try:
            ffmpeg = render._ffmpeg()
        except RuntimeError:
            self.skipTest("FFmpeg unavailable")
        with tempfile.TemporaryDirectory() as directory, patch.object(draft, "WORKSPACE_DIR", Path(directory)), \
                patch.object(portrait.ops_control, "require_active"):
            root = Path(directory)
            fps = draft_timeline.STILL_FPS
            scenes = [{"shot_id": "a"*32, "frames": fps, "caption": ""},
                      {"shot_id": "b"*32, "frames": fps*3//2, "caption": "Bắp nghe tiếng soạt"}]
            job = {"id": "c"*32, "status": "REVIEW", "storyboard_version": 1, "approved_storyboard_sha": "b"*64,
                   "brief": {"ratio": "16:9"}, "board": {"scenes": scenes}}
            source = draft._video_file(job)
            source.parent.mkdir(parents=True)
            render._run_process([ffmpeg, "-v", "error", "-f", "lavfi", "-i",
                f"color=red:s=320x180:r={fps}:d=2.5,drawbox=x=0:y=0:w=iw:h=ih:color=blue:t=fill:enable='gte(t,1)'",
                "-f", "lavfi", "-i", "sine=frequency=660:sample_rate=48000:duration=1.5",
                "-af", "adelay=1000:all=1", "-t", "2.5", "-threads", "1",
                "-c:v", "libx264", "-c:a", "aac", str(source)], cwd=root)
            job["video_sha"] = portrait.short_export._sha(source)
            job["subtitle_sha"] = draft._sha(draft_timeline.captions(scenes, fps))
            receipt = {"video_sha": job["video_sha"], "subtitle_sha": job["subtitle_sha"], "version": 1,
                       "storyboard_sha": job["approved_storyboard_sha"], "shots": scenes,
                       "technical": {"frames_decoded": fps*5//2, "fps": fps}}
            info = source.with_suffix(".receipt.json")
            info.write_text(json.dumps(receipt), encoding="utf-8")
            job["receipt_sha"] = draft._sha(info.read_bytes())
            request = {"ack": "EXPORT_LOCAL_PORTRAIT", "video_sha": job["video_sha"], "receipt_sha": job["receipt_sha"],
                       "framing": ["pad","pad"], "burn_captions": True}
            with self.assertRaisesRegex(ValueError, "tốc độ"):
                portrait.export(job, dict(request, speed_percent=120))
            normal = portrait.export(job, request)
            adjusted = dict(request, speed_percent=125)
            fast = portrait.export(job, adjusted)
            self.assertEqual((normal["frames"], normal["speed_percent"]), (fps*5//2, 100))
            self.assertEqual((fast["frames"], fast["seconds"], fast["speed_percent"]), (fps*2, 2.0, 125))
            self.assertNotEqual(fast["url"], normal["url"])
            self.assertEqual(fast, portrait.export(job, adjusted))
            fast_path, _ = portrait.download(job, fast["url"].split("/portrait-")[-1])
            raw_sound = root / "sound.pcm"
            render._run_process([ffmpeg, "-v", "error", "-i", str(fast_path), "-vn",
                                 "-ac", "1", "-ar", "48000", "-f", "s16le", str(raw_sound)], cwd=root)
            sound = array.array("h", raw_sound.read_bytes())
            self.assertLess(max(map(abs, sound[24_000:31_200])), 150)
            self.assertGreater(max(map(abs, sound[42_000:48_000])), 1000)
            samples = root / "paced.rgb"
            render._run_process([ffmpeg, "-v", "error", "-i", str(fast_path), "-an", "-vf",
                "select='eq(n,16)+eq(n,23)',crop=1080:850:0:800,format=rgb24",
                "-fps_mode", "passthrough", "-threads", "1", "-f", "rawvideo", str(samples)], cwd=root)
            raw = samples.read_bytes()
            block = 1080*850*3
            self.assertEqual(len(raw), 2*block)
            first = raw[:block]
            then = raw[block:]
            self.assertGreater(first[0], 220)
            self.assertGreater(then[2], 220)
            self.assertEqual(sum(min(first[i:i+3])>210 for i in range(0, block, 3)), 0)
            self.assertGreater(sum(min(then[i:i+3])>210 for i in range(0, block, 3)), 150)
            self.assertEqual(portrait.short_export._sha(source), job["video_sha"])

    def test_owner_api_only_allows_confirmed_local_post_and_serves_exact_bytes(self):
        from tests.owner_http_fixture import OwnerHttpFixture

        owner = OwnerHttpFixture()
        owner.setUp()
        self.addCleanup(owner.doCleanups)
        route = "/api/film/drafts/" + "a"*32 + "/portrait"
        payload = {"ack": "EXPORT_LOCAL_PORTRAIT"}
        self.assertEqual(owner.req("POST", route, payload, cookie=False)[0], 401)
        owner.login()
        self.assertEqual(owner.req("POST", route, payload, csrf=False)[0], 403)
        self.assertEqual(owner.req("POST", route, payload)[0], 400)
        owner.server.allow_external_actions = True
        tmp = owner.root / "test.mp4"
        tmp.write_bytes(b"x"*1500)
        digest = portrait.short_export._sha(tmp)
        asset = "b"*24 + "-" + digest
        link = route + "-" + asset
        with (patch.object(draft, "_read", return_value={"id": "a"*32}) as read,
              patch.object(portrait, "_directory", return_value=owner.root),
              patch.object(portrait, "export", return_value={"url": link}) as export):
            self.assertEqual(owner.req("POST", route, payload)[:2], (200, {"url": link}))
            export.assert_called_once_with(read.return_value, payload)
            tmp.rename(owner.root / (asset + ".mp4"))
            self.assertEqual(owner.req("GET", link, cookie=False)[0], 401)
            status, body, headers = owner.req("GET", link, range_header="bytes=0-11")
            self.assertEqual((status, body, headers["Content-Type"]), (206, "x"*12, "video/mp4"))
            (owner.root / (asset + ".mp4")).write_bytes(b"y"*1500)
            self.assertEqual(owner.req("GET", link)[0], 404)
