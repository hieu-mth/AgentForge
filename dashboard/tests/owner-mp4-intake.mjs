// Actual Windows/Edge and FFmpeg, not a mocked POST/preview. Everything stays loopback.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';

const temp=await mkdtemp(join(tmpdir(),'agentforge-owner-intake-'));
const code='fixture-owner-mp4-browser';
const root=fileURLToPath(new URL('../../',import.meta.url));
const fixture=join(temp,'portrait.mp4');
const landscapeFixture=join(temp,'landscape.mp4');
let browser,server;
try{
  server=spawn('python',['-u','-c',[
    'import sys', 'from functools import partial', 'from pathlib import Path',
    'from agentforge.api.server import create_server', 'from agentforge import ops_control',
    'from agentforge.features.film_studio import draft_pipeline, production, publishing',
    'from agentforge.features.media import render',
    'root=Path(sys.argv[1])',
    'ops_control.STATE_FILE=root/"ops.json"',
    'draft_pipeline.WORKSPACE_DIR=root/"workspace"',
    'draft_pipeline.DB=root/"drafts.sqlite3"',
    'publishing.DB=root/"publishing.sqlite3"',
    'publishing.summary=partial(publishing.summary, db_path=publishing.DB, film_root=root/"films")',
    'production.list_episodes=partial(production.list_episodes, film_root=root/"films")',
    'render._run_process([render._ffmpeg(),"-v","error","-f","lavfi","-i","testsrc2=s=180x320:r=24:d=1",'
      +'"-c:v","libx264","-threads","1","-movflags","+faststart",str(root/"portrait.mp4")],cwd=root,timeout=20)',
    'render._run_process([render._ffmpeg(),"-v","error","-f","lavfi","-i","testsrc2=s=320x180:r=24:d=1",'
      +'"-c:v","libx264","-threads","1","-movflags","+faststart",str(root/"landscape.mp4")],cwd=root,timeout=20)',
    'server=create_server(0,owner_code=sys.argv[2],allow_external_actions=True)',
    'print(server.server_port,flush=True)', 'server.serve_forever()',
  ].join('\n'),temp,code],{cwd:root,stdio:['ignore','pipe','inherit'],windowsHide:true});
  const lines=createInterface({input:server.stdout});
  const [port]=await once(lines,'line',{signal:AbortSignal.timeout(30000)});
  lines.close();
  assert.match(port,/^\d+$/);
  const origin='http://127.0.0.1:'+port;
  const local=origin+'/api/publishing/local-portraits';
  const bytes=await readFile(fixture),sha=createHash('sha256').update(bytes).digest('hex');
  browser=await chromium.launch({
    ...(process.env.AGENTFORGE_BROWSER_EXECUTABLE?{executablePath:process.env.AGENTFORGE_BROWSER_EXECUTABLE}:{channel:'msedge'}),
    headless:true,
  });
  const page=await browser.newPage({viewport:{width:320,height:650},acceptDownloads:true});
  const errors=[],external=[],mutations=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>{
    const request=route.request();
    if(new URL(request.url()).origin!==origin){external.push(request.url());return route.abort();}
    if(request.method()==='POST')mutations.push(new URL(request.url()).pathname);
    return route.continue();
  });
  const login=await page.request.post(origin+'/api/login',{headers:{Origin:origin},data:{code}});
  assert.equal(login.status(),200);
  await page.goto(origin+'/dashboard/#/channels');
  const heading=page.getByText('Nhập clip quay thật từ máy',{exact:true});
  await heading.click();
  const input=page.getByLabel('Chọn một MP4 từ máy',{exact:true});
  const formatHelp=page.getByRole('button',{name:'Cách xuất MP4 từ điện thoại',exact:true});
  const helpContent=page.getByText(/Trong trình dựng, chọn MP4/);
  await formatHelp.click();
  await helpContent.waitFor();
  assert.equal(await formatHelp.getAttribute('aria-expanded'),'true');
  await formatHelp.click();
  await helpContent.waitFor({state:'hidden'});
  await input.setInputFiles({name:'clip-tu-dien-thoai.mov',mimeType:'video/quicktime',buffer:Buffer.alloc(2048)});
  await page.getByText(/Hãy xuất một bản MP4 mới/).waitFor();
  await helpContent.waitFor();
  const panel=heading.locator('..');
  assert.ok(await panel.evaluate(el=>el.scrollWidth-el.clientWidth<=1),'Format help must fit 320px');
  assert.deepEqual(mutations,[]);
  await formatHelp.click();
  await helpContent.waitFor({state:'hidden'});
  await input.setInputFiles({name:'landscape.mp4',mimeType:'video/mp4',buffer:await readFile(landscapeFixture)});
  await page.getByText(/Chỉ nhận MP4 H.264 dọc 9:16/).waitFor();
  await helpContent.waitFor();
  await page.waitForFunction(()=>!document.querySelector('.owner-mp4-intake input[type=file]')?.disabled);
  assert.deepEqual(await (await page.request.get(local+'/import')).json(),{stage:null});
  assert.deepEqual(mutations,['/api/publishing/local-portraits/import']);
  const upload=()=>input.setInputFiles({name:'phone-owner-fixture.mp4',mimeType:'video/mp4',buffer:bytes});
  await upload();
  const video=page.getByLabel('Xem clip nhập từ máy',{exact:true});
  const submit=page.getByRole('button',{name:'Lưu clip đã xem',exact:true});
  await submit.waitFor();
  assert.equal(await submit.isEnabled(),false);
  assert.deepEqual(await (await page.request.get(local)).json(),{editions:[]});
  const stage=(await (await page.request.get(local+'/import')).json()).stage;
  assert.equal(stage.video_sha,sha);
  const range=await page.request.get(origin+stage.preview_url,{headers:{Range:'bytes=0-1023'}});
  assert.equal(range.status(),206);
  assert.deepEqual(await range.body(),bytes.subarray(0,1024));
  await page.waitForFunction(()=>{
    const media=document.querySelector('video[aria-label="Xem clip nhập từ máy"]');
    return media&&(media.readyState>=2||media.error);
  });
  assert.equal(await video.evaluate(v=>v.error?.message??null),null,'Browser must play the actual H.264 MP4');
  assert.ok(await video.evaluate(v=>v.readyState>=2));
  assert.equal(new URL(await video.evaluate(v=>v.currentSrc)).pathname,stage.preview_url);
  await video.evaluate(video=>video.play());
  await page.waitForFunction(()=>document.querySelector('video[aria-label="Xem clip nhập từ máy"]')?.ended===true);
  const watched=page.getByRole('checkbox',{name:'Tôi đã xem hết đúng MP4 này',exact:true});
  const rights=page.getByRole('checkbox',{name:'Tôi có quyền sử dụng hình ảnh và âm thanh trong clip',exact:true});
  await watched.check();
  assert.equal(await submit.isEnabled(),false);
  await rights.check();
  await page.getByRole('textbox',{name:'Tên clip (không bắt buộc)',exact:true}).fill('Fixture Bắp quay thật');
  await submit.click({trial:true});
  for(const [width,height] of [[320,650],[390,850],[640,360],[1280,820]]){
    await page.setViewportSize({width,height});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(resolve)));
    const layout=await submit.evaluate(button=>{
      const panel=button.closest('details'),p=panel.getBoundingClientRect(),r=button.getBoundingClientRect();
      return [document.documentElement.scrollWidth-innerWidth,panel.scrollWidth-panel.clientWidth,r.right-p.right,r.width];
    });
    assert.ok(layout[0]<=1&&layout[1]<=1&&layout[2]<=1&&layout[3]>0,JSON.stringify({width,layout}));
  }
  await page.setViewportSize({width:320,height:650});
  await submit.click();
  const detail=page.getByRole('region',{name:'Bản dọc đã lưu',exact:true});
  await detail.getByText(/180 × 320.*MP4 nhập từ máy/).waitFor();
  assert.equal(await detail.getByRole('link',{name:'Xem bản dựng gốc'}).count(),0);
  await detail.getByText('Chuẩn bị đăng thủ công',{exact:true}).click();
  await detail.getByText(/Kiểm tra chữ đã có sẵn/).waitFor();
  const downloadPromise=page.waitForEvent('download');
  await detail.getByRole('link',{name:'Tải MP4',exact:true}).click();
  const download=await downloadPromise;
  assert.equal(download.suggestedFilename(),`clip-doc-${sha.slice(0,16)}.mp4`);
  assert.deepEqual(await readFile(await download.path()),bytes);
  const editions=(await (await page.request.get(local)).json()).editions;
  assert.equal(editions.length,1);
  assert.equal(editions[0].source_kind,'owner_mp4');
  assert.equal((await page.request.get(origin+stage.preview_url)).status(),404);
  assert.deepEqual(mutations,[
    '/api/publishing/local-portraits/import','/api/publishing/local-portraits/import',
    '/api/publishing/local-portraits/import/confirm']);
  assert.deepEqual(external,[]);
  assert.deepEqual(errors,[]);
  console.log('Owner MP4: format recovery, exact playback/download, existing handoff, 320–1280px, no outbound: PASS');
}finally{
  if(browser)await browser.close();
  if(server&&server.exitCode===null&&server.signalCode===null){
    const exited=once(server,'exit');
    if(server.kill())await exited;
  }
  await rm(temp,{recursive:true,force:true,maxRetries:2});
}
