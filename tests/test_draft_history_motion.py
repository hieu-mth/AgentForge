"""A previous take is only available by exact version, shot, and media hashes."""
import copy
from contextlib import closing
from http.client import HTTPConnection
import unittest
from unittest.mock import patch

from agentforge.features.film_studio import draft_motion, draft_motion_cloud as cloud, draft_pipeline as draft, draft_timeline
from agentforge.features.media import render
from tests.owner_http_fixture import OwnerHttpFixture


class HistoricalMotionTests(unittest.TestCase):
    def test_history_exact_clip_and_read_only_range(self):
        owner = OwnerHttpFixture()
        owner.setUp()
        self.addCleanup(owner.doCleanups)
        owner.login()
        root = owner.root
        ident, first_shot, second_shot, clip_job = "c"*32, "a"*32, "b"*32, "d"*32
        original = {"id": ident, "storyboard_version": 1,
                    "brief": {"ratio": "16:9", "mode": "motion", "seconds": 4},
                    "board": {"title": "Two takes", "continuity": "", "scenes": [
                        {"shot_id": first_shot, "frames": 48}, {"shot_id": second_shot, "frames": 48}]},
                    "motion_plan": {"adapter": cloud.ADAPTER_ID, "output": {
                        "fps": 24, "max_frames": 120, "resolution": [320, 180]}}}
        with patch.object(draft, "WORKSPACE_DIR", root), patch.object(cloud, "DB", root/"cloud.db"):
            folder = draft._folder(ident)
            folder.mkdir(parents=True)
            clip = folder / ("cloud-" + clip_job + ".mp4")
            render._run_process([render._ffmpeg(), "-v", "error", "-f", "lavfi", "-i",
                "color=blue:s=320x180:r=24:d=2", "-threads", "1", "-c:v", "libx264", str(clip)], cwd=root)
            data = clip.read_bytes()
            sha = draft._sha(data)
            with closing(cloud._db(True)) as db, db:
                db.execute("INSERT INTO jobs (id,production,state,output_sha,seconds) VALUES (?,?,'VERIFIED',?,?)",
                           (clip_job, ident, sha, 5))
            snapshot = draft_timeline.snapshot(original)
            version_sha = draft_timeline.digest(original)
            historical = {"sha256": version_sha, "storyboard": snapshot, "checkpoints": [
                {"shot_id":first_shot,"motion_job":None,"motion_sha":None},
                {"shot_id":second_shot,"motion_job":clip_job,"motion_sha":sha}]}
            job = {**original, "storyboard_version":2, "storyboard_history":[historical],
                   "board":{**original["board"], "scenes":list(reversed(original["board"]["scenes"]))},
                   "motion_plan": {"adapter":"not-current-adapter"}}
            base = "/api/film/drafts/" + ident + "/history-motion-"
            link = base+version_sha+"-"+second_shot+"-"+sha

            def get_bytes(path):
                with closing(HTTPConnection("127.0.0.1", owner.server.server_port, timeout=8)) as client:
                    client.request("GET",path,headers={"Cookie":owner.cookie})
                    response=client.getresponse()
                    return response.status,response.read()

            with patch.object(draft,"_read",return_value=job) as read:
                self.assertEqual(owner.req("GET",link,cookie=False)[0],401)
                self.assertEqual(owner.req("GET",link,range_header="bytes=0-31")[0],206)
                self.assertEqual(get_bytes(link),(200,data))
                for wrong in (base+"e"*64+"-"+second_shot+"-"+sha,
                              base+version_sha+"-"+first_shot+"-"+sha,
                              base+version_sha+"-"+second_shot+"-"+"e"*64):
                    self.assertEqual(owner.req("GET",wrong)[0],404)
                damaged=copy.deepcopy(job);damaged["storyboard_history"][0]["storyboard"]["title"]="Another title"
                read.return_value=damaged
                self.assertEqual(owner.req("GET",link)[0],404)
                read.return_value=job
                with closing(cloud._db(True)) as db, db:
                    db.execute("UPDATE jobs SET production=? WHERE id=?",("e"*32,clip_job))
                self.assertEqual(owner.req("GET",link)[0],404)
                with closing(cloud._db(True)) as db, db:
                    db.execute("UPDATE jobs SET production=? WHERE id=?",(ident,clip_job))
                clip.write_bytes(data[:-1]+bytes([data[-1]^1]))
                self.assertEqual(owner.req("GET",link)[0],404)
                clip.write_bytes(data)
                self.assertEqual(get_bytes(link),(200,data))

    def test_local_reused_clip_belongs_to_same_or_earlier_version_only(self):
        ident="a"*32
        pin={"motion_job":"b"*32}
        for slug in ("draft-"+ident, "d-"+ident+"-v1", "d-"+ident+"-v2"):
            with patch.object(draft_motion.motion_verify,"_job",return_value={"film_slug":slug}):
                draft_motion.require_clip_owner(pin,ident,2)
        for slug in ("d-"+ident+"-v3", "d-"+"c"*32+"-v1"):
            with patch.object(draft_motion.motion_verify,"_job",return_value={"film_slug":slug}):
                with self.assertRaises(ValueError):
                    draft_motion.require_clip_owner(pin,ident,2)
