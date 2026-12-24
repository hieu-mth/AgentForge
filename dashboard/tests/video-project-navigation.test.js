import test from 'node:test';
import assert from 'node:assert/strict';
import {parseSection, hashFor, groupFor} from '../src/navigation.js';
test('video project navigation and retired workspace',()=>{
  assert.equal(parseSection('#/projects'),'projects');
  assert.equal(groupFor('projects'),'products');
  assert.equal(parseSection('#/workspace'),'overview');
  assert.equal(hashFor('workspace'),'#/overview');
});

import {productionUsage} from '../src/features/productionUsage.js';
test('production usage counts reserved calls and seconds without estimating spend',()=>{
  const start='2026-11-26T00:00:00Z';
  const result=productionUsage([
    {status:'APPROVED',cloud_calls:3,cloud_motion_seconds:12,attempt_started_at:start,attempt_finished_at:'2026-11-26T00:00:20Z'},
    {status:'FAILED',cloud_calls:2,cloud_motion_seconds:6,attempt_started_at:start,attempt_finished_at:'2026-11-26T00:00:40Z'},
    {status:'RUNNING',cloud_calls:1,attempt_started_at:start},
  ]);
  assert.deepEqual(result,{count:3,approved:1,cloudCalls:6,cloudCallSamples:3,cloudSeconds:18,cloudSecondSamples:2,medianAttemptSeconds:30,attemptSamples:2});
  assert.equal(productionUsage([]).medianAttemptSeconds,null);
});

test('missing usage is distinct from measured zero and unfinished attempts are excluded',()=>{
  const start='2026-11-26T00:00:00Z';
  const end='2026-11-26T00:00:20Z';
  const result=productionUsage([
    {status:'RUNNING',cloud_calls:0,attempt_started_at:start,attempt_finished_at:end},
    {status:'FAILED',cloud_calls:-1,cloud_motion_seconds:'6',attempt_started_at:end,attempt_finished_at:start},
    {status:'QUEUED',attempt_started_at:null,attempt_finished_at:end},
  ]);
  assert.equal(result.cloudCalls,0);
  assert.equal(result.cloudCallSamples,1);
  assert.equal(result.cloudSeconds,null);
  assert.equal(result.cloudSecondSamples,0);
  assert.equal(result.medianAttemptSeconds,null);
  assert.equal(result.attemptSamples,0);
});

import {priorShotTake} from '../src/features/studioScenes.js';
test('latest prior take matches stable shot ID and excludes the same bytes or ambiguous old metadata',()=>{
  const shot={shot_id:'a'.repeat(32),motion_sha:'1'.repeat(64)};
  const other={shot_id:'b'.repeat(32),motion_sha:'2'.repeat(64),motion_job:'c'.repeat(32)};
  const prior={...shot,motion_sha:'3'.repeat(64),motion_job:'d'.repeat(32)};
  const entry={sha256:'e'.repeat(64),storyboard:{version:2,motion_plan:{adapter:'fixture'},scenes:[other,prior]},
    checkpoints:[other,prior]};
  const same={...entry,sha256:'f'.repeat(64),storyboard:{...entry.storyboard,version:3},
    checkpoints:[other,{...prior,motion_sha:shot.motion_sha}]};
  const result=priorShotTake({storyboard_version:4,storyboard_history:[entry,same]},shot);
  assert.deepEqual(result,{version:2,versionSha:entry.sha256,shotId:shot.shot_id,sha:prior.motion_sha});
  assert.equal(priorShotTake({storyboard_version:4,storyboard_history:[{...entry,checkpoints:[prior,other]}]},shot),null);
  assert.equal(priorShotTake({storyboard_version:4,storyboard_history:[{...entry,storyboard:{...entry.storyboard,motion_plan:null}}]},shot),null);
});


import {receiptJoins} from '../src/features/studioJoinReview.js';
test('join shortcuts use receipt-decoded frame clock, not rounded scene durations',()=>{
  const expected={id:'a'.repeat(32),version:3,videoSha:'b'.repeat(64),storyboardSha:'c'.repeat(64)};
  const receipt={production_id:expected.id,version:3,video_sha:expected.videoSha,storyboard_sha:expected.storyboardSha,
    technical:{fps:24,frames_decoded:720},shots:Array.from({length:6},()=>({frames:120}))};
  const result=receiptJoins(receipt,expected);
  assert.deepEqual(result.joins.map(join=>[join.seconds,join.start]),[[5,4],[10,9],[15,14],[20,19],[25,24]]);
  const long={...receipt,technical:{fps:24,frames_decoded:1440},shots:Array.from({length:32},()=>({frames:45}))};
  assert.equal(receiptJoins(long,expected).joins.length,31);
  assert.equal(receiptJoins(long,expected).joins.at(-1).seconds,58.125);
  const fractional={...receipt,technical:{fps:24,frames_decoded:49},shots:[{frames:1},{frames:24},{frames:24}]};
  assert.deepEqual(receiptJoins(fractional,expected).joins.map(join=>join.start),[0,1/24]);
  for(const broken of [{...receipt,video_sha:'stale'},{...receipt,storyboard_sha:'changed'},
    {...receipt,version:4},{...receipt,technical:{fps:24,frames_decoded:721}},
    {...receipt,shots:[{frames:0},{frames:720}]}]){
    assert.throws(()=>receiptJoins(broken,expected),/timeline frame/);
  }
});
