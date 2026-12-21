"""Sampled review provenance uses pinned local media, not a canonical comparison."""
import io
import tempfile
import unittest
from contextlib import nullcontext
from pathlib import Path
from unittest.mock import patch

from agentforge.features.film_studio import character_references, draft_pipeline, draft_quality, draft_timeline
from agentforge.features.media import render


class QualityProvenanceTests(unittest.TestCase):
    def test_owner_generated_and_sample_only_evidence_on_verified_frames(self):
        try:
            from PIL import Image
            ffmpeg = render._ffmpeg()
        except (ImportError, RuntimeError):
            self.skipTest("Pillow and FFmpeg required")

        def still(color):
            buffer = io.BytesIO()
            Image.new("RGB", (320, 180), color).save(buffer, "PNG")
            return buffer.getvalue()

        with tempfile.TemporaryDirectory() as tmp, patch.object(draft_pipeline, "WORKSPACE_DIR", Path(tmp)):
            main_id = "a"*32
            ref = {"role": "primary", "sha256": draft_pipeline._sha(still("blue"))}
            owner_still = still("red")
            asset = draft_pipeline._sha(owner_still)
            scene = {"shot_id": "b"*32, "frames": 48, "description": "Bắp nhìn ra cửa",
                     "character_ids": [main_id], "reference_image": ref,
                     "asset": asset, "owner_image_sha": asset}
            job = {"id": "c"*32, "status": "REVIEW", "storyboard_version": 1, "video_sha": "pending",
                   "brief": {"mode": "motion", "seconds": 2, "ratio": "16:9"},
                   "board": {"title": "Fixture", "continuity": "Room", "scenes": [scene]},
                   "cast": {main_id: {"name": "Bắp", "appearance": "Cat"}},
                   "character_reference": {"character_id": main_id, "revision": 1, "mode": "angle",
                                           "images": [ref]}}
            video = draft_pipeline.video_path(job)
            video.parent.mkdir(parents=True)
            render._run_process([ffmpeg, "-nostdin", "-v", "error", "-f", "lavfi", "-i",
                "color=c=red:s=320x180:r=24:d=2", "-c:v", "libx264", "-threads", "1", str(video)], cwd=video.parent)
            job["video_sha"] = draft_pipeline._sha(video.read_bytes())
            receipt = video.with_suffix(".receipt.json")
            receipt.write_bytes(b'{"fixture":"technical"}')
            job["receipt_sha"] = draft_pipeline._sha(receipt.read_bytes())
            job["storyboard_sha"] = job["approved_storyboard_sha"] = draft_timeline.digest(job)
            draft_pipeline._scene_path(job, 0).write_bytes(owner_still)
            request = {"index": 0, "video_sha": job["video_sha"], "sha256": job["storyboard_sha"], "allow_cloud": False}
            result = {"verdict": "PASS", "summary": "Các mẫu nhất quán", "issues": [], "repair_hint": ""}
            with (patch.object(draft_quality.ops_control, "require_active"),
                  patch.object(draft_quality.model_hub, "vision_binding", return_value=(
                      1, {"provider": "ollama", "id": "fixture", "model": "fixture"}, 2)),
                  patch.object(draft_quality.model_hub, "local_inference_slot", side_effect=nullcontext),
                  patch.object(draft_quality, "_sheet", wraps=draft_quality._sheet) as sheet,
                  patch.object(draft_quality.studio_vision, "_infer_json", return_value=result) as infer,
                  patch.object(character_references, "image_bytes", side_effect=AssertionError("no canonical upload")) as ref_read,
                  patch.object(draft_pipeline, "_save")):
                for expected, label, owner_sha, current_asset in (
                    ("OWNER_SUPPLIED_STILL", "OWNER-SUPPLIED STILL", asset, asset),
                    ("GENERATED_STILL", "GENERATED STILL", "stale", asset),
                    ("SAMPLED_ONLY", "SHOT START", asset, None),
                ):
                    with self.subTest(expected=expected):
                        scene.update(asset=current_asset, owner_image_sha=owner_sha)
                        draft_quality.review(job, request)
                        report = draft_quality.current_reviews(job)[scene["shot_id"]]
                        self.assertEqual(report["verdict"], "PASS")
                        self.assertEqual(report["still_evidence"], expected)
                        self.assertFalse(report["canonical_reference_compared"])
                        items = sheet.call_args.args[0]
                        self.assertEqual(items[0][1], label)
                        self.assertEqual(len(items), 4 if current_asset else 3)
                        _, context, sent, instructions, _ = infer.call_args.args
                        self.assertEqual(context["shot"]["reference_image"], ref)
                        self.assertIn("no separate canonical character reference", instructions)
                        with Image.open(io.BytesIO(sent)) as jpg:
                            cells = [(160, 110), (480, 110), (160, 314)]
                            if current_asset:
                                self.assertEqual(items[0][0], owner_still)
                                cells.append((480, 314))
                            for xy in cells:
                                red, green, blue = jpg.getpixel(xy)
                                self.assertGreater(red, max(green, blue)+100)
                ref_read.assert_not_called()
