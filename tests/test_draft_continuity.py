import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from agentforge.features.film_studio import draft_continuity as continuity, draft_motion, draft_motion_cloud, motion_verify, studio_bigmodel


class ContinuityTests(unittest.TestCase):
    def scenes(self):
        return [{"shot_id": str(i)*32, "description": "Cat", "frames": 24,
                 "motion_sha": str(i)*64, "motion_job": str(i)*32} for i in range(1, 5)]

    def test_ai_selects_boundaries_and_preserves_order(self):
        scenes = self.scenes()
        job = {"board": {"continuity": "Same cat", "scenes": scenes}}
        def infer(instructions, context, schema):
            return {"shots": [{"shot_id": scene["shot_id"], "transition": kind,
                               "start_state": "Cat stands", "end_state": "Cat sits"}
                              for scene, kind in zip(context["shots"], ("CUT", "CONTINUE", "CAMERA_CHANGE", "CUT"))]}
        plans = continuity.propose(job, infer)
        self.assertEqual(plans[1]["previous_shot_id"], scenes[0]["shot_id"])
        self.assertEqual(plans[1]["transition"], "CONTINUE")
        with self.assertRaisesRegex(ValueError, "order"):
            continuity.propose(job, lambda *args: {"shots": [
                {"shot_id": "wrong", "transition": "CUT", "start_state": "a", "end_state": "b"}]*4})

    def test_only_chained_descendants_invalidate(self):
        scenes = self.scenes()
        for index, scene in enumerate(scenes):
            scene["continuity_plan"] = {"transition": ("CUT", "CONTINUE", "CONTINUE", "CAMERA_CHANGE")[index],
                "start_state": "a", "end_state": "b",
                "previous_shot_id": scenes[index-1]["shot_id"] if index else None}
        old = [dict(scene) for scene in scenes]
        continuity.clear_motion(scenes[0])
        continuity.invalidate_dependencies(scenes, old, old)
        self.assertTrue(all("motion_sha" not in scene for scene in scenes[:3]))
        self.assertEqual(scenes[3]["motion_sha"], "4"*64)
        scenes.reverse()
        continuity.clear_stale_boundaries(scenes)
        self.assertNotIn("continuity_plan", scenes[0])

    def test_studio_local_child_passes_only_verified_predecessor_to_motion(self):
        source = {"motion_job": "a"*32, "motion_sha": "b"*64, "frames": 24}
        child = {"description": "Bắp quay đầu", "job_id": None, "asset": None}
        profile = {"motion_encoder": "/fixture/encoder"}
        prepared = ("d-"+"d"*32+"-v1", "fixture-plan", Path("/fixture/workflow"), "fixture-workflow")
        def reserve(**kwargs):
            kwargs["on_reserved"]("c"*32)
        with (patch.object(draft_motion, "clip_path", return_value=Path("/fixture/video")) as clip,
              patch.object(draft_motion.motion_comfy, "submit_shot", side_effect=reserve) as submit,
              patch.object(draft_motion, "_provider"),
              patch.object(draft_motion, "collect_verified_clip", return_value={"clip_sha256": "f"*64}),
              patch.object(draft_motion, "_record_continuation") as record):
            draft_motion.run_shot(child, 1, prepared, profile, lambda: None, lambda: False,
                                  previous_motion=source)
            clip.assert_called_once_with(source)
            kwargs = submit.call_args.kwargs
            self.assertEqual(kwargs["previous_motion"], source)
            self.assertNotIn("image_job", kwargs)
            self.assertNotIn("image_sha", kwargs)
            self.assertNotIn("owner_png", kwargs)
            record.assert_called_once_with(child, source)
            self.assertEqual(child["motion_sha"], "f"*64)

    def test_extracts_displayed_frame_from_real_mp4(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            clip = folder / "clip.mp4"
            ffmpeg = motion_verify.render._ffmpeg()
            motion_verify.render._run_process([ffmpeg, "-v", "error", "-f", "lavfi", "-i",
                "color=red:s=64x64:r=24:d=0.5", "-f", "lavfi", "-i",
                "color=blue:s=64x64:r=24:d=0.5", "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0",
                "-c:v", "libx264", "-threads", "1",
                "-pix_fmt", "yuv420p", str(clip)], cwd=folder)
            sha = hashlib.sha256(clip.read_bytes()).hexdigest()
            source = {"motion_job": "a"*32, "motion_sha": sha, "frames": 12}
            receipt = {"clip_sha256": sha, "technical": {"frames_decoded": 24}, "film_slug": "d-"+"b"*32+"-v1"}
            with (patch.object(motion_verify, "inspect_receipt", return_value=receipt),
                  patch.object(motion_verify, "_job", return_value={}),
                  patch.object(motion_verify, "_dir", return_value=folder)):
                marker, png = motion_verify.read_continuation_frame(source, "d-"+"b"*32+"-v2")
                self.assertEqual(marker, "motion-frame:"+"a"*32+":11:"+sha)
                self.assertTrue(png.startswith(b"\x89PNG\r\n\x1a\n"))
                import io
                from PIL import Image
                with Image.open(io.BytesIO(png)) as frame:
                    red, green, blue = frame.convert("RGB").getpixel((16, 16))
                    self.assertGreater(red, 200)
                    self.assertLess(blue, 30)
                with self.assertRaises(ValueError):
                    motion_verify.read_continuation_frame(dict(source, frames=25), "d-"+"b"*32+"-v2")
                with self.assertRaises(ValueError):
                    motion_verify.read_continuation_frame(source, "d-"+"c"*32+"-v1")

    def test_budgeted_prompt_preserves_continuation_and_explicit_anchors(self):
        scene = {"description": "Bap turns toward the pouch.", "motion_prompt": "Bap turns toward the pouch. " + "Slow natural movement. "*24,
                 "image_prompt": "Bap in a living room with a blue pouch. " + "Soft light. "*42,
                 "scene_notes": "Optional contextual note. "*9,
                 "blocking_map": {"near-right": "BLUE POUCH", "middle-center": "CHAIR LEG"},
                 "continuity_plan": {"transition": "CONTINUE", "start_state": "Muzzle faces forward",
                    "end_state": "Eyes face pouch", "previous_shot_id": "a"*32}}
        old=continuity.prompt(scene, limit=512)
        self.assertNotIn("Eyes face pouch", old, "Reproduce former budget issue")
        prompt=continuity.production_prompt(scene, image_input=True, limit=512)
        for token in ("Continue from that frame; do not replay.", "Bap turns toward the pouch.",
                      "near-right [BLUE POUCH]", "middle-center [CHAIR LEG]", "Start: Muzzle faces forward",
                      "End: Eyes face pouch"):
            self.assertIn(token, prompt)
        self.assertNotIn("Scene:", prompt)
        self.assertNotIn("Soft light.", prompt)
        self.assertLessEqual(len(prompt), 512)
        scene["continuity_plan"]["transition"]="CUT"
        direct=continuity.production_prompt(scene, image_input=False, limit=512)
        self.assertIn("Generate the shot.", direct)
        self.assertIn("Action: Bap turns", direct)
        self.assertIn("Scene: Bap in a living room", direct)
        self.assertIn("End: Eyes face pouch", direct)
        self.assertLessEqual(len(direct), 512)

    def test_cloud_rejected_legacy_request_keeps_exact_payload(self):
        scene={"description":"Cat turns","motion_prompt":"Cat turns its head",
               "image_prompt":"Blue pouch beside Bap", "audio":"soft rustle"}
        profile={"provider":"bigmodel","model":studio_bigmodel.MODEL}
        old=studio_bigmodel.payload(profile["model"],
            draft_motion_cloud._legacy_prompt(scene,None,studio_bigmodel),5)
        sha=hashlib.sha256(json.dumps(old,sort_keys=True).encode()).hexdigest()
        old_retry, old_sha=draft_motion_cloud._motion_payload(studio_bigmodel,profile,scene,5,None,previous_sha=sha)
        self.assertEqual((old_retry,old_sha),(old,sha))
        new,new_sha=draft_motion_cloud._motion_payload(studio_bigmodel,profile,scene,5,None)
        self.assertNotEqual(new_sha,sha)
        self.assertEqual(draft_motion_cloud._motion_payload(studio_bigmodel,profile,scene,5,None,previous_sha=new_sha),(new,new_sha))
        _, mismatch=draft_motion_cloud._motion_payload(studio_bigmodel,profile,
            {**scene,"motion_prompt":"Different action"},5,None,previous_sha=sha)
        self.assertNotEqual(mismatch,sha)
        audio=continuity.production_prompt(scene,image_input=True,limit=5000,native_audio=True)
        self.assertIn("Audio; no invented dialogue: soft rustle",audio)
        self.assertNotIn(scene["image_prompt"],audio)
        self.assertIn("No invented dialogue.",continuity.production_prompt({**scene,"audio":""},image_input=True,limit=5000,native_audio=True))
