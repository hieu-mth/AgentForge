import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pinnedReviewRepresentative} from '../src/features/studioReferences.js';
import { NAV_GROUPS, groupFor, defaultSection, tabsFor, parseSection, hashFor, labelFor } from '../src/navigation.js';

const videoScreens = [
  'overview','media-studio','characters','projects','channels',
  'environment','models','orchestrator',
];
const retiredScreens = ['websites','workspace','mattress','growth','finance','team','goals','tasks','intelligence','memory','schedules','reviews'];

test('navigation exposes only video studio workflows and operational settings',()=>{
  assert.deepEqual(NAV_GROUPS.map(x=>x.label),[
    'Tổng quan','Studio video','Nhân vật','Thành phẩm','Phân phối','Cài đặt',
  ]);
  const leaves=NAV_GROUPS.flatMap(g=>g.tabs.map(([key])=>key));
  assert.deepEqual([...leaves].sort(),[...videoScreens].sort());
  assert.equal(new Set(leaves).size,leaves.length);
});

test('each group has a real initial tab',()=>{
  for(const group of NAV_GROUPS)
    assert.ok(tabsFor(group.key).some(x=>x.key===defaultSection(group.key)));
  assert.equal(defaultSection('products'),'projects');
  assert.equal(defaultSection('business'),'channels');
});

test('video-first deep links work, retired links fail closed',()=>{
  for(const name of videoScreens){
    assert.equal(parseSection(hashFor(name)),name);
    assert.ok(groupFor(name));
    assert.ok(labelFor(name));
  }
  for(const name of retiredScreens){
    assert.equal(parseSection('#/'+name),'overview');
    assert.equal(hashFor(name),'#/overview');
  }
  for(const invalid of ['','#/invalid','#/../../data','#/websites?x=1','#/WEBsites','#/'])
    assert.equal(parseSection(invalid),'overview');
});

test('studio and settings remain reachable',()=>{
  assert.equal(groupFor('media-studio'),'studio');
  assert.equal(groupFor('characters'),'characters');
  assert.equal(groupFor('channels'),'business');
  assert.equal(groupFor('models'),'settings');
  assert.equal(parseSection(''),'overview');
});

test('current video shell has no retired UI styles',()=>{
  const css=readFileSync(new URL('../src/styles.css',import.meta.url),'utf8');
  assert.match(css,/\.app-shell\{/);
  assert.match(css,/\.env-status\{/);
  for(const obsolete of ['workspace-owner','goal-owner','prompt-composer','visual-picker','overview-chart','status-pill'])
    assert.equal(css.includes('.'+obsolete),false,obsolete);
});
import { productionElapsed,productionProgress } from '../src/features/studioProgress.js';

test('elapsed time excludes gaps between attempts and old review timestamps',()=>{
  const job={started_at:'2026-11-21T19:17:59Z',updated_at:'2026-11-23T07:35:22Z',
    resources:[{before:{checked_at:'2026-11-23T07:30:29Z'},after:{checked_at:'2026-11-23T07:35:22Z'}}]};
  assert.equal(productionElapsed(job,false),'Bước gần nhất · 4 phút 53 giây');
  job.attempt_started_at='2026-11-23T07:30:29Z';
  assert.equal(productionElapsed(job,true,Date.parse('2026-11-23T07:30:35Z')),'6 giây');
  job.attempt_finished_at='2026-11-23T07:35:22Z';
  assert.equal(productionElapsed(job,false),'4 phút 53 giây');
});

test('production progress reflects persisted checkpoints and verified output',()=>{
  assert.equal(productionProgress().percent,0);
  const job={status:'RUNNING',stage:'IMAGES',brief:{mode:'motion',scene_count:2},storyboard_version:1,
    board:{scenes:[{asset:'png'},{}]}};
  const images=productionProgress(job);
  assert.equal(images.images,1);
  assert.equal(images.clips,0);
  const resumed=productionProgress(JSON.parse(JSON.stringify(job)));
  assert.equal(resumed.percent,images.percent);
  job.stage='MOTION';
  job.status='WAITING_RESOURCES';
  assert.equal(productionProgress(job).stages.find(s=>s.key==='MOTION').state,'waiting');
  job.status='FAILED';
  assert.equal(productionProgress(job).stages.find(s=>s.key==='MOTION').state,'error');
  job.stage='VERIFY';
  job.status='REVIEW';
  job.video_sha='video';
  assert.ok(productionProgress(job).percent<100);
  job.receipt_sha='receipt';
  assert.equal(productionProgress(job).percent,100);
});

test('direct cloud progress has no phantom image generation stage',()=>{
  const job={brief:{mode:'motion'},production_plan:{method:'cloud'},status:'RUNNING',stage:'MOTION',
    board:{scenes:[{motion_sha:'clip'},{motion_sha:null}]}};
  const progress=productionProgress(job);
  assert.equal(progress.directCloud,true);
  assert.ok(!progress.stages.some(stage=>stage.key==='IMAGES'));
  assert.equal(progress.percent,50);
});

test('recorded predecessor frames do not create phantom still work',()=>{
  const job={brief:{mode:'motion'},stage:'RENDER',status:'RUNNING',storyboard_version:1,
    board:{scenes:[{asset:'still',motion_sha:'first'},{
      continuation_plan:{transition:'CONTINUE'},motion_sha:'second',
    }]}};
  const imagesStage=progress=>progress.stages.find(stage=>stage.key==='IMAGES')?.state;
  assert.equal(imagesStage(productionProgress(job)),'pending'); // old/unbound or no matching evidence
  assert.equal(productionProgress(job).percent,62);
  job.continuation_frame_shots=[1,1,0,99];
  const recorded=productionProgress(job);
  assert.equal(imagesStage(recorded),'done');
  assert.equal(recorded.percent,71);
  assert.deepEqual([...recorded.priorFrameShots],[1]);
  assert.equal(recorded.images,1); // separate still count, not a fictitious second image
  job.status='REVIEW'; job.video_sha='video'; job.receipt_sha='receipt';
  assert.equal(productionProgress(job).percent,100);
  assert.equal(imagesStage(productionProgress(job)),'done');
  job.board.scenes[1].asset='owner-file';
  assert.equal(productionProgress(job).priorFrameShots.size,0);
  assert.equal(productionProgress(job).images,2);
  delete job.board.scenes[1].asset;
  job.board.scenes[1].job_id='still-in-progress';
  assert.equal(imagesStage(productionProgress(job)),'pending');
  job.production_plan={method:'cloud'};
  assert.equal(productionProgress(job).priorFrameShots.size,0);
  assert.equal(imagesStage(productionProgress(job)),undefined);
});

test('image review representative only selects the exact pinned primary or sheet',()=>{
  const id='a'.repeat(32),primary={role:'primary',sha256:'b'.repeat(64)};
  const full={role:'full_body',sha256:'c'.repeat(64)},sheet={role:'sheet',sha256:'d'.repeat(64)};
  const pin={character_id:id,revision:1,images:[primary]},scene={character_ids:[id]};
  assert.equal(pinnedReviewRepresentative(pin,scene),primary); // Legacy mode omitted.
  assert.equal(pinnedReviewRepresentative({...pin,mode:'standard',images:[full,primary]},scene),primary);
  assert.equal(pinnedReviewRepresentative({...pin,mode:'sheet',images:[primary,sheet]},scene),sheet);
  assert.equal(pinnedReviewRepresentative({...pin,mode:'angle'},scene),null); // Existing per-shot selection.
  assert.equal(pinnedReviewRepresentative({...pin,mode:'sheet'},scene),null); // No fallback to portrait.
  assert.equal(pinnedReviewRepresentative({...pin,images:[full]},scene),null);
  assert.equal(pinnedReviewRepresentative({...pin,images:[{role:'primary'}]},scene),null);
  assert.equal(pinnedReviewRepresentative({...pin,revision:undefined},scene),null);
  assert.equal(pinnedReviewRepresentative(pin,{character_ids:[]}),null);
});
