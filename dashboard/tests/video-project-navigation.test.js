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
