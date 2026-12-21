"""Verified local portrait output: real FFmpeg, no model, no Owner media."""
import array
import json
import shutil
import struct
import tempfile
import unittest
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from agentforge.features.film_studio import (
    audio_director, draft_pipeline as draft, draft_portrait as portrait, draft_timeline, motion_ltx, motion_verify,
)
from agentforge.features.media import render


class DraftPortraitTests(unittest.TestCase):
    def test_fresh_canonical_motion_portrait_preserves_all_packets_and_repairs_last_sample(self):
        self._assert_fresh_canonical_motion_portrait(seconds=2, speed=100, captions=False)

    def test_fresh_canonical_captioned_portrait_repairs_ticks_and_fractional_pace_opts_out(self):
        self._assert_fresh_canonical_motion_portrait(seconds=2, speed=100, captions=True)

    def test_fresh_canonical_captioned_whole_second_pace_repairs_ticks_without_retiming_again(self):
        self._assert_fresh_canonical_motion_portrait(seconds=5, speed=125, captions=True)

    def _assert_fresh_canonical_motion_portrait(self, *, seconds, speed, captions):
        from contextlib import closing
        from http.client import HTTPConnection
        from tests.owner_http_fixture import OwnerHttpFixture

        ffprobe = render.find_media_tool("ffprobe")
        if not ffprobe:
            self.skipTest("ffprobe unavailable")
        ffmpeg = render._ffmpeg()
        with tempfile.TemporaryDirectory() as directory, patch.object(draft, "WORKSPACE_DIR", Path(directory)), \
                patch.object(portrait.ops_control, "require_active"):
            root = Path(directory)
            fps, count = 24, 24*seconds
            output_count = count if speed == 100 else (count*4+2)//5
            if not portrait._duration_mux_args(ffmpeg, root, fps):
                self.skipTest("FFmpeg setts bitstream filter unavailable")

            def ff(*args):
                return render._run_process([ffmpeg, "-nostdin", "-v", "error", *map(str, args)], cwd=root)

            def packets(path, stream):
                return json.loads(render._run_process([ffprobe, "-v", "error", "-select_streams", stream,
                    "-show_packets", "-show_data_hash", "sha256",
                    "-show_entries", "stream=time_base,duration_ts:packet=pts,dts,data_hash",
                    "-of", "json", str(path)], cwd=root).stdout)

            def video_sample_table(path):
                # FFprobe 7 may omit every video packet duration when H264 has
                # reordered frames. Read the actual MP4 sample duration table.
                data = path.read_bytes()
                def uint(at):
                    return struct.unpack_from(">I", data, at)[0]

                def children(start, end):
                    while start + 8 <= end:
                        size, kind = struct.unpack_from(">I4s", data, start)
                        self.assertTrue(8 <= size <= end - start)
                        yield kind, start + 8, start + size
                        start += size

                def node(kind, start, end):
                    return next((a, b) for label, a, b in children(start, end) if label == kind)

                moov = node(b"moov", 0, len(data))
                for kind, a, b in children(*moov):
                    if kind != b"trak":
                        continue
                    media = node(b"mdia", a, b)
                    handler, _ = node(b"hdlr", *media)
                    if data[handler+8:handler+12] != b"vide":
                        continue
                    header, _ = node(b"mdhd", *media)
                    self.assertEqual(data[header], 0)
                    start, end = node(b"stts", *node(b"stbl", *node(b"minf", *media)))
                    entries = [(uint(i), uint(i+4)) for i in range(start+8, end, 8)]
                    self.assertEqual(len(entries), uint(start+4))
                    return uint(header+12), entries
                self.fail("No video track in synthetic MP4")

            source = root / "canonical.mp4"
            markers = ",".join(f"drawbox=x={64+bit*5}:y=30:w=4:h=12:color=white:t=fill:"
                               f"enable='mod(floor(n/{1 << bit}),2)'" for bit in range(7))
            ff("-f", "lavfi", "-i", f"color=red:s=160x90:r={fps}:d={seconds},{markers}",
               "-f", "lavfi", "-i", "sine=frequency=660:sample_rate=48000:duration=0.125",
               "-af", f"adelay=750:all=1,apad=whole_dur={seconds}", "-c:v", "libx264", "-threads", "1",
               "-r:v", fps, "-fps_mode:v", "cfr", "-c:a", "aac", source)
            self.assertTrue(portrait._canonical_video_ticks(ffprobe, source, count, fps))
            self.assertFalse(portrait._canonical_video_ticks(ffprobe, source, count - 1, fps))
            scenes = [{"shot_id": "1"*32, "frames": fps, "caption": "Mèo nghe tiếng túi."},
                      {"shot_id": "2"*32, "frames": count-fps, "caption": "Ủa, không phải của mình?"}]

            def snapshot(ident):
                job = {"id": ident*32, "status": "REVIEW", "storyboard_version": 1,
                       "brief": {"ratio": "16:9", "mode": "motion", "seconds": seconds},
                       "board": {"scenes": scenes}, "approved_storyboard_sha": "a"*64}
                path = draft._video_file(job)
                path.parent.mkdir(parents=True)
                shutil.copyfile(source, path)
                job["video_sha"] = portrait.short_export._sha(source)
                job["subtitle_sha"] = draft._sha(draft_timeline.captions(scenes, fps))
                receipt = {"video_sha": job["video_sha"], "storyboard_sha": job["approved_storyboard_sha"],
                           "subtitle_sha": job["subtitle_sha"], "version": 1, "shots": scenes,
                           "technical": {"frames_decoded": count, "fps": fps}}
                sidecar = path.with_suffix(".receipt.json")
                sidecar.write_text(json.dumps(receipt), encoding="utf-8")
                job["receipt_sha"] = draft._sha(sidecar.read_bytes())
                return job, {"ack": "EXPORT_LOCAL_PORTRAIT", "video_sha": job["video_sha"],
                             "receipt_sha": job["receipt_sha"], "framing": ["crop-center", "pad"],
                             "burn_captions": captions, "speed_percent": speed}

            old_job, request = snapshot("a")
            new_job, _ = snapshot("b")
            with patch.object(portrait, "_duration_mux_args", return_value=[]):
                old = portrait.export(old_job, request)
            old_path, verify_old = portrait.download(old_job, old["url"].split("/portrait-")[1])
            old_bytes = old_path.read_bytes()
            with patch.object(portrait, "_canonical_video_ticks", side_effect=AssertionError("legacy cache encoded")):
                self.assertEqual(portrait.export(old_job, request), old)
            with old_path.open("rb") as opened:
                verify_old(opened)
            self.assertEqual(old_path.read_bytes(), old_bytes)

            owner = OwnerHttpFixture()
            owner.setUp()
            self.addCleanup(owner.doCleanups)
            owner.login()
            owner.server.allow_external_actions = True
            headers = {"Cookie": owner.cookie}
            with (patch.object(draft, "DB", root / "drafts.sqlite3"),
                  patch.object(portrait.render, "_run_process", wraps=render._run_process) as media):
                draft._save(new_job)
                with closing(HTTPConnection("127.0.0.1", owner.server.server_port, timeout=180)) as client:
                    client.request("POST", "/api/film/drafts/" + new_job["id"] + "/portrait", json.dumps(request),
                                   {**headers, "Origin": "http://" + owner.host,
                                    "X-CSRF-Token": owner.csrf, "Content-Type": "application/json"})
                    response = client.getresponse()
                    fresh = json.loads(response.read())
                    self.assertEqual(response.status, 200, fresh)
                encodes = [call.args[0] for call in media.call_args_list if "-filter_complex" in call.args[0]]
                self.assertEqual(len(encodes), 1)
                self.assertIn("setts=pts=PTS:dts=DTS:duration=round(1/(24*TB))", encodes[0])
                with closing(HTTPConnection("127.0.0.1", owner.server.server_port, timeout=10)) as client:
                    client.request("GET", fresh["url"], headers=headers)
                    response = client.getresponse()
                    served = response.read()
                    self.assertEqual(response.status, 200)
            self.assertEqual(draft._sha(served), fresh["video_sha"])
            path, verify = portrait.download(new_job, fresh["url"].split("/portrait-")[1])
            self.assertEqual(path.read_bytes(), served)
            self.assertEqual(old["url"].split("/portrait-")[1].split("-")[0],
                             fresh["url"].split("/portrait-")[1].split("-")[0])
            self.assertEqual(portrait.export(new_job, request), fresh)
            with path.open("rb") as opened:
                verify(opened)
            tick, table = video_sample_table(path)
            self.assertEqual(table, [(output_count, tick // fps)])
            duration = Fraction(output_count, fps)
            self.assertEqual(Fraction(sum(n * ticks for n, ticks in table), tick), duration)
            metadata = packets(path, "v:0")
            tick = Fraction(metadata["streams"][0]["time_base"])
            self.assertEqual(int(metadata["streams"][0]["duration_ts"]) * tick, duration)
            self.assertEqual(sorted(int(row["pts"]) * tick for row in metadata["packets"]),
                             [Fraction(i, fps) for i in range(output_count)])
            self.assertEqual(metadata["packets"], packets(old_path, "v:0")["packets"])
            self.assertEqual(packets(path, "a:0"), packets(old_path, "a:0"))
            if speed == 100:
                self.assertEqual(packets(path, "a:0"), packets(source, "a:0"))
            else:
                pcm = root / "paced-sound.pcm"
                ff("-i", path, "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "s16le", pcm)
                sound = array.array("h", pcm.read_bytes())
                self.assertLess(max(map(abs, sound[:26000])), 150)
                self.assertGreater(max(map(abs, sound[27000:31000])), 500)
            if captions:
                rgb = root / "caption-samples.rgb"
                ff("-i", path, "-an", "-vf",
                   f"select='eq(n,0)+eq(n,{output_count-1})',crop=960:140:60:1545,format=rgb24",
                   "-fps_mode", "passthrough", "-threads", "1", "-f", "rawvideo", rgb)
                pixels = rgb.read_bytes()
                size = 960*140*3
                self.assertEqual(len(pixels), 2*size)
                for frame in (pixels[:size], pixels[size:]):
                    self.assertGreater(sum(min(frame[i:i+3]) > 210 for i in range(0, size, 3)), 100)
                self.assertNotEqual(pixels[:size], pixels[size:])
            self.assertEqual(portrait.short_export._sha(draft.video_path(new_job)), new_job["video_sha"])
            self.assertEqual(old_path.read_bytes(), old_bytes)

            if captions and speed == 100:
                # This canonical 48-frame source would produce a fractional
                # 38/24 seconds after pacing: it must not even inspect the source clock.
                with (patch.object(portrait, "_canonical_video_ticks", side_effect=AssertionError("fractional pace probed")),
                      patch.object(portrait.render, "_run_process", wraps=render._run_process) as media):
                    fractional = portrait.export(new_job, dict(request, speed_percent=125))
                encodes = [call.args[0] for call in media.call_args_list if "-filter_complex" in call.args[0]]
                self.assertEqual(len(encodes), 1)
                self.assertNotIn("-bsf:v", encodes[0])
                self.assertEqual((fractional["frames"], fractional["speed_percent"]), (38, 125))

            def eligible(job=new_job, receipt=None, speed=100, windows=(), source_count=count, output_count=count):
                return portrait._clock_candidate(job, receipt or {}, speed, windows, source_count, output_count, fps)
            self.assertTrue(eligible())
            self.assertFalse(eligible(receipt={"audio": {"mode": "CLOUD_NATIVE"}}))
            self.assertFalse(eligible(job=dict(new_job, production_plan={"method": "cloud"})))
            self.assertTrue(eligible(job=dict(new_job, production_plan={"method": "cloud", "native_audio": False})))
            self.assertTrue(eligible(speed=125, source_count=120, output_count=96))
            self.assertFalse(eligible(speed=125, source_count=48, output_count=38))
            self.assertFalse(eligible(speed=125, source_count=60, output_count=48))
            self.assertFalse(eligible(windows=[{"index": 0}]))
            self.assertFalse(eligible(source_count=count - 1))

    def test_motion_master_reclocks_verified_vfr_without_losing_frames_or_shifting_audio(self):
        ffprobe = render.find_media_tool("ffprobe")
        if not ffprobe:
            self.skipTest("ffprobe unavailable")
        ffmpeg = render._ffmpeg()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            profile = motion_ltx.profile(49)
            fps = profile["fps"]
            duration = profile["frames"] / fps
            assets = root / "audio-library"
            assets.mkdir()

            def ff(args):
                return render._run_process([ffmpeg, "-nostdin", "-v", "error", *args], cwd=root)

            def probe(path, stream, entries, *extra):
                return json.loads(render._run_process([ffprobe, "-v", "error", "-select_streams", stream,
                    "-show_entries", entries, *extra, "-of", "json", str(path)], cwd=root).stdout)

            cue = assets / "reaction.wav"
            ff(["-f", "lavfi", "-i", "sine=frequency=660:sample_rate=48000:duration=0.25",
                "-c:a", "pcm_s16le", str(cue)])
            # Six robust binary pixels encode every frame's ordinal, so a missed,
            # duplicated, or reordered source frame cannot hide behind the total.
            marker = ",".join(f"drawbox=x={i*16}:y=0:w=14:h=16:color=white:t=fill:"
                              f"enable='mod(floor(n/{1 << i}),2)'" for i in range(6))
            paths = {}
            for label, color, uneven in (("control", "red", False), ("vfr", "red", True), ("second", "blue", False)):
                path = paths[label] = root / (label + ".mp4")
                # Pin both MP4 ticks and the packet-duration fallback. VFR muxers
                # derive intermediate durations from DTS deltas, but have no next
                # DTS for the last packet. Do not depend on a muxer default there.
                pts = "if(lt(N,24),N*60,if(lt(N,48),1440+(N-24)*38,N*50))" if uneven else "N*50"
                ff(["-f", "lavfi", "-i", f"color={color}:s=512x288:r=24,{marker}",
                    "-vf", f"trim=end_frame=49,settb=1/1200,setpts='{pts}'",
                    "-fps_mode:v", "vfr", "-enc_time_base:v", "1:1200",
                    "-bsf:v", "setts=duration=50", "-video_track_timescale", "1200",
                    "-bf", "0", "-threads", "1", "-c:v", "libx264", str(path)])
                with self.subTest(source=label):
                    try:
                        actual = motion_verify._probe(path, profile=profile,
                                                      duration_range=(duration-.15, duration+.15))
                    except motion_verify.MotionVerificationError as error:
                        metadata = probe(path, "v:0",
                                         "stream=width,height,r_frame_rate,avg_frame_rate,time_base,duration_ts,"
                                         "nb_read_frames:format=duration,format_name", "-count_frames")
                        self.fail(f"{error}; synthetic {label} source: {metadata}")
                    self.assertEqual((actual["frames_decoded"], actual["fps"]), (49, 24))
            raw_video = probe(paths["vfr"], "v:0", "stream=time_base:packet=pts,duration", "-show_packets")
            raw_packets = raw_video["packets"]
            self.assertGreater(len({item.get("duration") for item in raw_packets}), 2)
            self.assertEqual(Fraction(probe(paths["vfr"], "v:0", "stream=avg_frame_rate")["streams"][0]["avg_frame_rate"]), fps)
            self.assertFalse(portrait._canonical_video_ticks(ffprobe, paths["vfr"], 49, fps))
            self.assertTrue(portrait._canonical_video_ticks(ffprobe, paths["control"], 49, fps))
            source_tick = Fraction(raw_video["streams"][0]["time_base"])
            self.assertEqual((int(raw_packets[-1]["pts"])*source_tick, int(raw_packets[-1]["duration"])*source_tick),
                             (Fraction(2), Fraction(1, fps)))
            sha = portrait.short_export._sha
            original_hashes = {label: sha(path) for label, path in paths.items()}
            audios, subtitles = [], []
            for i, first in enumerate(("control", "vfr"), 1):
                scenes = [
                    {"shot_id": "a"*32, "frames": 48, "seconds": 2, "caption": "Nghe tiếng túi",
                     "motion_job": first, "motion_sha": original_hashes[first]},
                    {"shot_id": "b"*32, "frames": 48, "seconds": 2, "caption": "Mèo quay đầu",
                     "motion_job": "second", "motion_sha": original_hashes["second"]},
                ]
                job = {"id": str(i)*32, "status": "REVIEW", "storyboard_version": 1,
                       "brief": {"ratio": "16:9", "seconds": 4, "mode": "motion"},
                       "board": {"title": "Frame clock", "continuity": "", "scenes": scenes},
                       "motion_plan": {"adapter": motion_ltx.FORMAT,
                                       "output": {"fps": fps, "max_frames": 49, "resolution": [512, 288]}}}
                adapter = SimpleNamespace(clip_path=lambda scene: paths[scene["motion_job"]])
                with (patch.object(draft, "WORKSPACE_DIR", root),
                      patch.object(audio_director, "WORKSPACE_DIR", root),
                      patch.object(audio_director.ops_control, "require_active"),
                      patch.object(draft.studio_runtime, "motion_artifacts", return_value=adapter)):
                    job["audio_plan"] = audio_director.attach_local_effect(job, scenes[1], cue.name, 3)
                    job["approved_storyboard_sha"] = draft_timeline.digest(job)
                    master = draft._video_file(job)
                    master.parent.mkdir(parents=True)
                    job["video_sha"] = draft._render(job)
                    receipt = json.loads(draft.verified_receipt(job))
                    captions = draft_timeline.captions(scenes, fps)
                    self.assertEqual(receipt["subtitle_sha"], draft._sha(captions))
                    self.assertIn("00:00:02,000 --> 00:00:04,000".encode(), captions)
                    subtitles.append(captions)
                    self.assertEqual(receipt["audio"]["samples"], 192000)
                    self.assertEqual(receipt["audio"]["cues"][0]["start_sample"], 102000)
                    self.assertTrue(receipt["audio"]["audio_decoded"])
                metadata = probe(master, "v:0", "stream=time_base,avg_frame_rate,duration_ts:packet=pts,duration",
                                 "-show_packets")
                stream = metadata["streams"][0]
                tick = Fraction(stream["time_base"])
                self.assertEqual(int(stream["duration_ts"])*tick, 4)
                self.assertEqual(Fraction(stream["avg_frame_rate"]), fps)
                packets = sorted((int(row["pts"])*tick, int(row.get("duration", 0))*tick)
                                 for row in metadata["packets"])
                self.assertEqual(packets, [(Fraction(n, fps), Fraction(1, fps)) for n in range(96)])
                rgb = root / f"frames-{i}.rgb"
                ff(["-i", str(master), "-an", "-vf", "crop=112:16:0:0,format=rgb24",
                    "-fps_mode", "passthrough", "-threads", "1", "-f", "rawvideo", str(rgb)])
                pixels = rgb.read_bytes()
                frame_size = 112*16*3
                self.assertEqual(len(pixels), 96*frame_size)
                for n in range(96):
                    base = n*frame_size + 112*8*3
                    index = sum(1 << bit for bit in range(6)
                                if min(pixels[base+(bit*16+6)*3:base+(bit*16+7)*3]) > 190)
                    self.assertEqual(index, n % 48, n)
                    self.assertGreater(pixels[base+104*3+(0 if n<48 else 2)], 180)
                audio = root / f"audio-{i}.aac"
                ff(["-i", str(master), "-map", "0:a:0", "-c:a", "copy", "-f", "adts", str(audio)])
                audios.append(audio.read_bytes())
            self.assertEqual(audios[0], audios[1])
            self.assertEqual(subtitles[0], subtitles[1])
            self.assertEqual({name: sha(path) for name, path in paths.items()}, original_hashes)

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

    def test_late_reaction_only_replaces_selected_frames_and_preserves_master_audio(self):
        from contextlib import closing
        from http.client import HTTPConnection
        from agentforge.features.film_studio import draft_motion_cloud as cloud
        from tests.owner_http_fixture import OwnerHttpFixture

        if not render.find_media_tool("ffprobe"):
            self.skipTest("ffprobe unavailable")
        ffmpeg = render._ffmpeg()
        owner = OwnerHttpFixture()
        owner.setUp()
        self.addCleanup(owner.doCleanups)
        owner.login()
        root = owner.root
        with patch.object(draft, "WORKSPACE_DIR", root), patch.object(cloud, "DB", root / "motion.sqlite3"), \
                patch.object(portrait.ops_control, "require_active"):
            fps = 24
            scenes = [{"shot_id": str(i)*32, "frames": count} for i, count in enumerate((24, 48, 24))]
            job = {"id": "c"*32, "status": "REVIEW", "storyboard_version": 1,
                   "brief": {"ratio": "16:9", "mode": "motion", "seconds": 4},
                   "board": {"title": "Late action", "continuity": "", "scenes": scenes},
                   "audio_plan": {"format": "directed.v1", "cues": []},
                   "motion_plan": {"adapter": cloud.ADAPTER_ID, "output": {
                       "fps": fps, "max_frames": 120, "resolution": [320, 180]}}}
            source = draft._video_file(job)
            source.parent.mkdir(parents=True)
            # Red cut, with a separately mixed track. The original shot turns
            # from red to green at 2.5 seconds and blue at exactly 4 seconds.
            render._run_process([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=red:s=320x180:r=24:d=4",
                "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=4",
                "-threads", "1", "-c:v", "libx264", "-c:a", "aac", str(source)], cwd=root)
            scene = scenes[1]
            scene.update(motion_job="d"*32, caption="Bắp quay đầu")
            clip = source.parent / ("cloud-" + scene["motion_job"] + ".mp4")
            render._run_process([ffmpeg, "-v", "error", "-f", "lavfi", "-i",
                "color=red:s=320x180:r=24:d=5,drawbox=w=iw:h=ih:color=lime:t=fill:enable='gte(n,60)',"
                "drawbox=w=iw:h=ih:color=blue:t=fill:enable='gte(n,96)'",
                "-threads", "1", "-c:v", "libx264", str(clip)], cwd=root)
            scene["motion_sha"] = portrait.short_export._sha(clip)
            with closing(cloud._db(True)) as db, db:
                db.execute("INSERT INTO jobs (id, production, state, output_sha, seconds) VALUES (?, ?, 'VERIFIED', ?, 5)",
                           (scene["motion_job"], job["id"], scene["motion_sha"]))
                scenes[2].update(motion_job="e"*32)
                another = source.parent / ("cloud-" + scenes[2]["motion_job"] + ".mp4")
                render._run_process([ffmpeg, "-v", "error", "-f", "lavfi", "-i",
                    "color=lime:s=320x180:r=24:d=5,drawbox=w=iw:h=ih:color=blue:t=fill:enable='gte(n,96)'",
                    "-threads", "1", "-c:v", "libx264", str(another)], cwd=root)
                scenes[2]["motion_sha"] = portrait.short_export._sha(another)
                db.execute("INSERT INTO jobs (id, production, state, output_sha, seconds) VALUES (?, ?, 'VERIFIED', ?, 5)",
                           (scenes[2]["motion_job"], job["id"], scenes[2]["motion_sha"]))
            job["video_sha"] = portrait.short_export._sha(source)
            job["approved_storyboard_sha"] = draft_timeline.digest(job)
            job["subtitle_sha"] = draft._sha(draft_timeline.captions(scenes, fps))
            receipt = {"video_sha": job["video_sha"], "version": 1, "shots": scenes, "subtitle_sha": job["subtitle_sha"],
                       "storyboard_sha": job["approved_storyboard_sha"], "technical": {"frames_decoded": 96, "fps": fps}}
            record = source.with_suffix(".receipt.json")
            record.write_text(json.dumps(receipt), encoding="utf-8")
            job["receipt_sha"] = draft._sha(record.read_bytes())
            window = {"index": 1, "shot_id": scene["shot_id"], "motion_sha": scene["motion_sha"], "start_frame": 60}
            request = {"ack": "EXPORT_LOCAL_PORTRAIT", "video_sha": job["video_sha"], "receipt_sha": job["receipt_sha"],
                       "framing": ["pad", "crop-right", "pad"], "burn_captions": True}
            edited = dict(request, source_windows=[window])
            endpoint = "/api/film/drafts/" + job["id"] + "/motion-1-"
            def get_motion_bytes(link):
                with closing(HTTPConnection("127.0.0.1", owner.server.server_port, timeout=8)) as client:
                    client.request("GET", link, headers={"Cookie": owner.cookie})
                    response = client.getresponse()
                    return response.status, response.read()

            reviewed_link = endpoint + scene["motion_sha"]
            with patch.object(draft, "_read", return_value=job) as read_draft:
                self.assertEqual(owner.req("GET", endpoint+"a"*64)[0], 404)
                self.assertEqual(owner.req("GET", reviewed_link, range_header="bytes=0-31")[0], 206)
                self.assertEqual(get_motion_bytes(reviewed_link), (200, clip.read_bytes()))
                # A second tab moved a different verified source into index 1.
                read_draft.return_value = dict(job, board=dict(job["board"], scenes=[scenes[0], scenes[2], scene]))
                self.assertEqual(owner.req("GET", reviewed_link)[:2], (404, {"error": "film_preview_unavailable"}))
                self.assertEqual(get_motion_bytes(endpoint+scenes[2]["motion_sha"]), (200, another.read_bytes()))
                self.assertEqual(get_motion_bytes(endpoint[:-1]), (200, another.read_bytes()))
            for invalid in ([dict(window, start_frame=True)], [dict(window, start_frame=-1)], [window, window],
                            [dict(window, start_frame=73)], [dict(window, motion_sha="f"*64)], [dict(window, path="x")]):
                with self.assertRaises(ValueError):
                    portrait.export(job, dict(request, source_windows=invalid))
            with self.assertRaisesRegex(ValueError, "nối tiếp"):
                portrait.draft_source_windows.validate(job, dict(receipt, shots=[*scenes[:2],
                    dict(scenes[2], motion_source={"previous_job": scene["motion_job"]})]), [window])
            with self.assertRaisesRegex(ValueError, "tiếng gốc"):
                portrait.draft_source_windows.validate(job, dict(receipt, audio={"mode":"CLOUD_NATIVE"}), [window])

            default = portrait.export(job, request)
            changed = portrait.export(job, edited)
            self.assertEqual((changed["frames"], changed["seconds"], changed["source_windows"]), (96, 4, [window]))
            self.assertNotEqual(changed["url"], default["url"])
            self.assertEqual(changed, portrait.export(job, edited))
            self.assertEqual(default, portrait.export(job, dict(request, source_windows=[])))

            def pixels(result):
                path, _ = portrait.download(job, result["url"].split("/portrait-")[-1])
                raw = root / (result["video_sha"] + ".rgb")
                render._run_process([ffmpeg, "-v", "error", "-i", str(path), "-an", "-vf",
                    "crop=2:2:538:958,format=rgb24", "-threads", "1", "-f", "rawvideo", str(raw)], cwd=root)
                data = raw.read_bytes()
                return [max(range(3), key=data[i:i+3].__getitem__) for i in range(0, len(data), 12)]

            self.assertEqual(pixels(default), [0]*96)
            expected = [0]*24 + [1]*36 + [2]*12 + [0]*24
            self.assertEqual(pixels(changed), expected)
            last = dict(window, index=2, shot_id=scenes[2]["shot_id"],
                        motion_sha=scenes[2]["motion_sha"], start_frame=96)
            adjusted = portrait.export(job, dict(edited, source_windows=[window, last], speed_percent=125))
            multi = expected[:72] + [2]*24
            self.assertEqual(pixels(adjusted), [color for i, color in enumerate(multi) if i % 5 != 2])
            path, _ = portrait.download(job, changed["url"].split("/portrait-")[-1])
            for name, file in (("cut", source), ("new", path)):
                render._run_process([ffmpeg, "-v", "error", "-i", str(file), "-map", "0:a:0", "-c:a",
                                     "copy", "-f", "adts", str(root / (name+".aac"))], cwd=root)
            self.assertEqual((root/"cut.aac").read_bytes(), (root/"new.aac").read_bytes())
            self.assertEqual(portrait.short_export._sha(source), job["video_sha"])
            self.assertEqual(portrait.short_export._sha(clip), scene["motion_sha"])
            self.assertEqual(draft._sha(record.read_bytes()), job["receipt_sha"])
            clip.write_bytes(b"stale source")
            with self.assertRaisesRegex(ValueError, "xác minh"):
                portrait.export(job, edited)  # cached result still checks pins


    def test_master_and_sidecars_pin_authenticated_reads_to_the_reviewed_revision(self):
        from contextlib import closing
        from http.client import HTTPConnection

        from tests.owner_http_fixture import OwnerHttpFixture

        if not render.find_media_tool("ffprobe"):
            self.skipTest("ffprobe unavailable")
        ffmpeg = render._ffmpeg()
        owner = OwnerHttpFixture()
        owner.setUp()
        self.addCleanup(owner.doCleanups)
        owner.login()
        ident = "a"*32
        root = owner.root
        base = f"/api/film/drafts/{ident}"

        def fetch_bytes(link, *, headers=None):
            with closing(HTTPConnection("127.0.0.1", owner.server.server_port, timeout=8)) as client:
                client.request("GET", link, headers={"Cookie": owner.cookie, **(headers or {})})
                response = client.getresponse()
                return response.status, response.read()

        def version(number, color):
            scenes = [{"shot_id": "b"*32, "frames": 24, "caption": "Bắp nhìn điện thoại"}]
            job = {"id": ident, "status": "REVIEW", "storyboard_version": number,
                   "brief": {"mode": "motion", "ratio": "16:9", "scene_count": 1, "seconds": 1},
                   "board": {"title": "Bắp", "scenes": scenes},
                   "planning_output": {"fps": 24, "max_frames": 120, "resolution": [160, 90]}}
            path = draft._video_file(job)
            path.parent.mkdir(parents=True, exist_ok=True)
            render._run_process([ffmpeg, "-v", "error", "-f", "lavfi", "-i", f"color={color}:s=160x90:r=24:d=1",
                "-threads", "1", "-c:v", "libx264", str(path)], cwd=root)
            movie = path.read_bytes()
            captions = draft_timeline.captions(scenes, 24)
            job.update(video_sha=draft._sha(movie), subtitle_sha=draft._sha(captions))
            receipt = json.dumps({"version": number, "video_sha": job["video_sha"],
                                  "subtitle_sha": job["subtitle_sha"]}).encode()
            path.with_suffix(".receipt.json").write_bytes(receipt)
            job["receipt_sha"] = draft._sha(receipt)
            return job, path, movie, receipt, captions

        def links(job):
            video, receipt, subtitles = job["video_sha"], job["receipt_sha"], job["subtitle_sha"]
            return [f"{base}/preview-{video}-{receipt}", f"{base}/receipt-{receipt}",
                    f"{base}/captions-{subtitles}-{receipt}", f"{base}/caption-preview-{subtitles}-{receipt}"]

        with (patch.object(draft, "WORKSPACE_DIR", root), patch.object(draft, "DB", root / "drafts.sqlite3")):
            first, first_path, movie, receipt, captions = version(1, "red")
            second, second_path, next_movie, next_receipt, next_captions = version(2, "blue")
            self.assertNotEqual(first["video_sha"], second["video_sha"])
            self.assertEqual(captions, next_captions)  # Same text must not rebind its URL to another master.
            old_preview, old_receipt, old_srt, old_vtt = links(first)
            next_preview, next_receipt_url, next_srt, next_vtt = links(second)
            draft._save(first)
            self.assertEqual(owner.req("GET", old_preview, cookie=False)[0], 401)
            self.assertEqual(owner.req("GET", old_preview[:-64] + "0"*64)[0], 404)
            first_review = {"sha256": first["video_sha"], "receipt_sha": first["receipt_sha"]}
            second_review = {"sha256": second["video_sha"], "receipt_sha": second["receipt_sha"]}
            before_watch = owner.req("POST", base + "/approve", first_review)
            self.assertEqual((before_watch[0], before_watch[1]["error"]), (400, "PermissionError"))
            self.assertEqual(fetch_bytes(old_preview), (200, movie))
            self.assertEqual(fetch_bytes(old_preview, headers={"Range": "bytes=0-63"}), (206, movie[:64]))
            self.assertEqual(fetch_bytes(old_receipt), (200, receipt))
            self.assertEqual(fetch_bytes(old_srt), (200, captions))
            self.assertEqual(fetch_bytes(old_vtt), (200, draft_timeline.caption_preview(first["board"]["scenes"], 24)))

            # Another tab commits a different render. Old files remain intact.
            draft._save(second)
            for path in links(first):
                with self.subTest(path=path):
                    self.assertEqual(fetch_bytes(path)[0], 404)
            for action in ("approve", "reject"):
                old_review = owner.req("POST", base + "/" + action, first_review)
                new_review = owner.req("POST", base + "/" + action, second_review)
                self.assertEqual((old_review[0], old_review[1]["error"]), (409, "storyboard_revision_conflict"))
                self.assertEqual((new_review[0], new_review[1]["error"]), (409, "storyboard_revision_conflict"))
            self.assertEqual(draft._read(ident)["status"], "REVIEW")
            self.assertEqual(first_path.read_bytes(), movie)

            self.assertEqual(fetch_bytes(next_preview), (200, next_movie))
            self.assertEqual(fetch_bytes(next_receipt_url), (200, next_receipt))
            self.assertEqual(fetch_bytes(next_srt), (200, next_captions))
            self.assertEqual(fetch_bytes(next_vtt)[0], 200)
            self.assertEqual(fetch_bytes(base + "/preview"), (200, next_movie))
            self.assertEqual(fetch_bytes(base + "/receipt"), (200, next_receipt))
            self.assertEqual(fetch_bytes(base + "/captions"), (200, next_captions))
            self.assertEqual(fetch_bytes(base + "/caption-preview-" + second["subtitle_sha"])[0], 200)
            self.assertEqual(owner.req("POST", base + "/approve", second_review)[0], 200)
            self.assertEqual(draft._read(ident)["status"], "APPROVED")
            self.assertEqual(second_path.read_bytes(), next_movie)
            record = second_path.with_suffix(".receipt.json")
            record.write_bytes(b"changed fixture receipt")
            for path in links(second):
                with self.subTest(path=path):
                    self.assertEqual(fetch_bytes(path)[0], 404)
            record.write_bytes(next_receipt)
            changed_caption = dict(second, board=dict(second["board"], scenes=[
                dict(second["board"]["scenes"][0], caption="Sai phụ đề")]))
            draft._save(changed_caption)
            self.assertEqual(fetch_bytes(next_srt)[0], 404)
            self.assertEqual(fetch_bytes(next_vtt)[0], 404)

            legacy = {"id": "c"*32, "status": "APPROVED", "brief": {}, "video_sha": second["video_sha"]}
            legacy_path = draft._video_file(legacy)
            legacy_path.parent.mkdir(parents=True)
            legacy_path.write_bytes(next_movie)
            draft._save(legacy)
            self.assertEqual(fetch_bytes(f"/api/film/drafts/{legacy['id']}/preview-{legacy['video_sha']}"),
                             (200, next_movie))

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
