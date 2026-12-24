// Real browser smoke: production Vite chunks must mount React, not leave a white page.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { chromium } from 'playwright-core';
import { setTimeout as sleep } from 'node:timers/promises';
import {checkLocalPortraitEdition} from './local-portrait-edition.mjs';
import { checkPortraitManualHandoff } from './portrait-manual-handoff.mjs';
import { checkPortraitObservations } from './portrait-observations.mjs';
import { testCharacterDraft } from './character-draft.mjs';
import { testComfyLauncher } from './comfy-launcher.mjs';
import {testStudioDraftPollSelection} from './studio-draft-poll-selection.mjs';
import {testStudioMotionFit} from './studio-motion-fit.mjs';
import {testStudioShotCast} from './studio-shot-cast.mjs';
import {testStudioReviewProvenance} from './studio-review-provenance.mjs';
import {testMasterJoinReview} from './master-join-review.mjs';
import { motionFixtureSha, testPinnedMotionPreview, testHistoricalTakeCompare } from './pinned-motion-preview.mjs';

const port = 5197;
const origin = 'http://127.0.0.1:' + port;
const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview',
  '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
  cwd: process.cwd(), stdio: 'pipe', windowsHide: true,
});
let browser, policyServer, policyTemp;
try {
  let ready = false;
  for (let i=0;i<40;i++) {
    if (vite.exitCode !== null) throw new Error('Vite preview exited early');
    try {const r=await fetch(origin+'/dashboard/');if(r.ok){ready=true;break;}}
    catch { /* booting */ }
    await sleep(300);
  }
  if (!ready) throw new Error('Vite production preview not ready');
  browser = await chromium.launch({
    ...(process.env.AGENTFORGE_BROWSER_EXECUTABLE
      ? {executablePath:process.env.AGENTFORGE_BROWSER_EXECUTABLE}
      : {channel:'msedge'}),
    headless:true,
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const responses = [];
  page.on('response',response=>{
    if(response.url().includes('/dashboard/assets/')) responses.push({
      status:response.status(),url:response.url(),
    });
  });
  await page.goto(origin+'/dashboard/',{waitUntil:'networkidle',timeout:30000});
  // Backend is intentionally absent: React must still mount its loading/error shell.
  await page.waitForFunction(()=>{
    const root=document.querySelector('#root');
    return !!root && (root.querySelector('.loading-screen') ||
      root.querySelector('.login-screen') || root.querySelector('.app-shell'));
  },{timeout:12000});
  if(errors.length) throw new Error('React runtime errors: '+errors.join(' | '));
  if(responses.some(r=>r.status!==200)) throw new Error(
    'Missing JS/CSS bundle: '+JSON.stringify(responses.filter(r=>r.status!==200)));
  if(!responses.some(r=>r.url.endsWith('.js'))) throw new Error('No JS bundle requested');
  console.log('React production boot: PASS; '+responses.length+' assets fetched');
  await testStudioDraftPollSelection(browser,origin);
  await testStudioMotionFit(browser,origin);
  await testStudioShotCast(browser,origin);
  await testStudioReviewProvenance(browser,origin);
  await testMasterJoinReview(browser,origin);
  const page2=await browser.newPage();
  const errors2=[];
  page2.on('pageerror',error=>errors2.push(error.message));
  let environmentRequests=0;
  const environmentSnapshot={
    checked_at:'2026-11-19T00:05:00+07:00',
    config_error:null,endpoints_truncated:false,
    hardware:{
      os:'Windows',os_release:'11',cpu:'Intel Core i5',logical_cpu_count:12,
      architecture:'AMD64',
      memory:{available_bytes:18*1024**3,total_bytes:32*1024**3},
      disk:{free_bytes:696_990_000_000,total_bytes:1_000_190_000_000},
      gpu:{status:'RUNNING',cuda_toolkit:{status:'NOT_INSTALLED'},devices:[
        {name:'NVIDIA GeForce RTX 5070',driver_version:'621.01',
          vram_free_mib:8673,vram_total_mib:12227}
      ]},
    },
    software:[
      {id:'python',status:'READY',version:'3.13.17',scope:'active virtualenv'},
      {id:'ollama',status:'INSTALLED',scope:'CLI in PATH'},
    ],
    services:[
      {id:'ollama',status:'RUNNING',endpoint:'http://127.0.0.1:11434'},
      {id:'comfyui',status:'DEGRADED',endpoint:'http://127.0.0.1:8188',error:'TIMEOUT'},
    ],
    models:[
      {id:'ollama:local:qwen3',name:'qwen3:8b',provider:'ollama',type:'ollama_model',
       size_bytes:5905580032,status:'INSTALLED',loadability:'UNKNOWN',
       endpoint:'http://127.0.0.1:11434',family:'qwen3'},
    ],
    configured_models:[
      {id:'local_primary',name:'qwen3:8b',provider:'ollama',status:'INSTALLED'},
    ],
  };
  let projectRows=[];
  let overviewDrafts=[];
  let clipRequests=0;
  let episodeRequests=0;
  let sequenceExports=0;
  const studioEpisodes=[
    {film_slug:'demo',episode_id:'ep01',episode_sha256:'example-episode',
      state:'PREPARED_NOT_RENDERED',shot_count:1,runtime_seconds:4},
    {film_slug:'demo',episode_id:'ep02',episode_sha256:'example-draft',
      state:'RENDER_RECEIPT_PRESENT_UNINSPECTED',shot_count:1,runtime_seconds:4},
    {film_slug:'invalid-demo',episode_id:'ep03',state:'INVALID_NEEDS_OWNER_REVIEW'},
    {film_slug:'prepared-demo',episode_id:'ep04',state:'PREPARED_NOT_RENDERED',
      episode_sha256:'example-prepared',shot_count:2,runtime_seconds:8},
  ];
  let studioReadError=false, modelHubReadError=false;
  let service={state:'RUNNING',managed:false,configured:true,can_manage:true,
    endpoint:'http://127.0.0.1:8192',devices:[]};
  const serviceActions=[];
  await page2.route('**/api/**',async route=>{
    const p=new URL(route.request().url()).pathname;
    if(p==='/api/ops/discovery')environmentRequests++;
    if(p==='/api/model-hub'&&modelHubReadError)return route.fulfill({status:503,json:{error:'fixture offline'}});
    if(p==='/api/ops/comfyui/control'){
      const request=route.request().postDataJSON();
      serviceActions.push(request.action);
      service={...service,state:'RUNNING',managed:true,pid:4210};
      return route.fulfill({json:service});
    }
    if(p==='/api/ops/comfyui')return route.fulfill({json:service});
    if(p==='/api/film/motion')clipRequests++;
    if(p==='/api/film/productions')episodeRequests++;
    if(p==='/api/film/productions'&&studioReadError){
      await sleep(300);
      return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'fixture_error'})});
    }
    if(p==='/api/film/sequence-master/demo/fixture-sequence-sha/preview')return route.fulfill({status:404});
    if(p==='/api/film/sequences/render'){
      const body=route.request().postDataJSON();
      if(route.request().method()!=='POST'||!route.request().headers()['x-csrf-token']
        ||body.sequence_sha256!=='fixture-sequence-sha'||body.ack!=='ASSEMBLE_LOCAL_SEQUENCE'
        ||body.film_slug!=='demo'||body.episodes.join(',')!=='ep05,ep02')
        throw new Error('Sequence export did not send exact approved Owner request');
      sequenceExports++;
      return route.fulfill({json:{published:false}});
    }
    if(p.startsWith('/api/film/sequences/')){
      if(route.request().method()!=='GET')throw new Error('Sequence inspection must stay read-only');
      if(p!=='/api/film/sequences/demo/ep05/ep02')return route.fulfill({
        status:400,json:{error:'film_sequence_inputs_invalid'},
      });
      return route.fulfill({json:{segments:[{},{}],runtime_seconds:122.5,fps:12,
        joins:[{frame:735,from_shot:'015',to_shot:'016'}],sequence_sha256:'fixture-sequence-sha',can_render:true}});
    }
    if(p==='/api/film/productions/demo/ep02/preview')return route.fulfill({
      status:404,contentType:'application/json',body:JSON.stringify({error:'film_preview_unavailable'}),
    });
    const payload=p==='/api/session'?{csrf:'fixture-only-csrf'}:
      p==='/api/video-studio/projects'?{projects:projectRows,canonical_engine:'film_studio'}:
      p==='/api/film/drafts'?{drafts:overviewDrafts}:
      p==='/api/characters'?{characters:[]}:
      p==='/api/film/motion'?{gpu:{status:'COMFYUI_UNAVAILABLE'},jobs:[{job_id:'demo-job',film_slug:'demo',shot_id:'001',
        status:'COMPLETE_UNVERIFIED',state:'COMPLETE_UNVERIFIED',plan_sha:'example-plan',
        workflow_sha:'example-workflow',mp4_technical_verified:false}]}:
      p==='/api/film/productions'?{episodes:studioEpisodes}:
      p==='/api/film/productions/demo/ep01'?{proposal:{...studioEpisodes[0],shots:[]},render:null}:
      p==='/api/film/productions/demo/ep02'?{proposal:{...studioEpisodes[1],
        shots:[{shot_id:'001',action_camera:'Máy quay tiến gần',caption:'Bắt đầu hành trình'}]},
        render:{video_sha256:'fixture-render-sha'}}:
      p==='/api/model-hub'?{revision:2,
        profiles:[{id:'local-text',provider:'ollama',model:'qwen3:8b',enabled:true,source:'git'}],
        routes:[{id:'draft',label:'Soạn nháp',kind:'text',status:'CONFIG_ONLY',model_ref:'local-text'}],
      }:
      p==='/api/ops/discovery'?environmentSnapshot:{};
    return route.fulfill({status:200,contentType:'application/json',
      body:JSON.stringify(payload)});
  });
  await page2.goto(origin+'/dashboard/#/projects',{waitUntil:'networkidle'});
  await page2.getByText('Dự án & tập phim',{exact:true}).waitFor();
  await page2.goto(origin+'/dashboard/#/media-studio',{waitUntil:'networkidle'});
  await page2.getByRole('button',{name:'Xem dự án video'}).click();
  await page2.waitForURL('**/#/projects');
  await page2.getByText('Dự án & tập phim',{exact:true}).waitFor();
  await page2.goto(origin+'/dashboard/#/media-studio',{waitUntil:'networkidle'});
  if(clipRequests||!episodeRequests)throw new Error('Studio did not separate production reads from motion tools');
  await page2.setViewportSize({width:390,height:850});
  const studio=page2.locator('.studio-page');
  await studio.getByText('Tập phim trong workspace',{exact:true}).waitFor();
  if(await studio.locator('.studio-episode').count()!==3||!await studio.getByLabel('Nội dung video').isEnabled())
    throw new Error('Studio duplicated projects or disabled the idea input');
  for(const width of [1440,1280,900,390]){
    await page2.setViewportSize({width,height:850});
    await page2.waitForFunction(()=>document.documentElement.scrollWidth<=window.innerWidth+2);
  }
  await page2.getByRole('button',{name:'Sáng'}).click();
  await page2.waitForFunction(()=>document.documentElement.dataset.theme==='light');
  await page2.getByRole('button',{name:'Tối'}).click();
  await page2.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
  await studio.locator('.studio-filters').getByText('Chờ xem bản dựng',{exact:true}).click();
  if(await studio.locator('.studio-episode').count()!==1)throw new Error('Studio review filter is incorrect');
  await studio.getByRole('button',{name:'Xem dự án demo',exact:true}).click();
  const episodeDrawer=page2.locator('.studio-episode-drawer');
  await episodeDrawer.getByText('Phụ đề: Bắt đầu hành trình',{exact:true}).waitFor();
  const download=episodeDrawer.getByRole('link',{name:'Tải MP4'});
  if(await download.getAttribute('href')!=='/api/film/productions/demo/ep02/preview')
    throw new Error('Studio download did not use authenticated media route');
  await episodeDrawer.getByRole('button',{name:'Xem bản dựng',exact:true}).click();
  await episodeDrawer.getByText('Không phát được MP4',{exact:true}).waitFor();
  await episodeDrawer.getByText('Vị trí lưu trên máy',{exact:true}).click();
  await episodeDrawer.getByText('workspace/films/demo/productions/ep02/episode.mp4',{exact:true}).waitFor();
  await episodeDrawer.getByText('Thông tin kỹ thuật và mã SHA',{exact:true}).click();
  await episodeDrawer.getByText('SHA bản dựng: fixture-render-sha',{exact:true}).waitFor();
  await page2.keyboard.press('Escape');
  await episodeDrawer.waitFor({state:'hidden'});
  studioReadError=true;
  await studio.locator('.studio-projects').getByRole('button',{name:'Làm mới',exact:false}).click();
  await studio.getByText('Đang đọc danh sách tập phim…',{exact:true}).waitFor();
  await studio.getByText('Không đọc được danh sách tập phim',{exact:true}).waitFor();
  studioReadError=false;
  await studio.getByRole('button',{name:'Thử lại danh sách tập phim'}).click();
  await studio.getByText('Không đọc được danh sách tập phim',{exact:true}).waitFor({state:'hidden'});
  const loadedEpisodeRequests=episodeRequests;
  await page2.getByRole('button',{name:'Mở clip chuyển động'}).click();
  await page2.getByText('Chờ xác minh MP4',{exact:true}).waitFor();
  await studio.getByText('Thông tin GPU của lần kiểm tra',{exact:true}).click();
  await studio.getByText('Tình trạng: COMFYUI_UNAVAILABLE',{exact:true}).waitFor();
  await page2.getByRole('button',{name:'Đối chiếu ComfyUI'}).waitFor();
  if(!clipRequests||episodeRequests!==loadedEpisodeRequests)throw new Error('Opening clips loaded the wrong tool');
  await studio.locator('.studio-filters').getByText('Tất cả',{exact:true}).click();
  await studio.getByRole('button',{name:'Xem dự án demo',exact:true}).click();
  await episodeDrawer.getByRole('combobox',{name:'Chọn tập phim'}).click();
  const episodeOption=page2.locator('.ant-select-dropdown:visible .ant-select-item-option')
    .filter({hasText:/^ep01 · Chờ dựng$/});
  await episodeOption.evaluate(option=>option.click());
  await episodeDrawer.getByRole('button',{name:'Mở công cụ dựng'}).click();
  await episodeDrawer.waitFor({state:'hidden'});
  await page2.getByText('Tập phim & bản dựng',{exact:true}).waitFor();
  await page2.locator('tr[data-row-key="demo:ep01"]')
    .getByRole('button',{name:'Dựng MP4',exact:true}).click();
  const renderDialog=page2.getByRole('dialog',{name:'Kiểm tra và dựng MP4 local bằng FFmpeg?'});
  await renderDialog.getByRole('button',{name:'Hủy',exact:true}).click();
  await renderDialog.waitFor({state:'hidden'});
  if(episodeRequests!==loadedEpisodeRequests||await page2.getByText('Danh sách clip chuyển động',{exact:true}).count())
    throw new Error('Episode workspace did not replace the clips workspace');
  const studioOverflow=await page2.locator('.studio-table .ant-table-content').evaluate(
    table=>table.scrollWidth>table.clientWidth+2);
  if(studioOverflow)throw new Error('Studio table overflows on mobile');
  studioEpisodes.push({film_slug:'demo',episode_id:'ep05',episode_sha256:'extra-render',
    state:'RENDER_RECEIPT_PRESENT_UNINSPECTED',shot_count:15,runtime_seconds:61.25});
  const productionPanel=page2.locator('.env-panel').filter({has:page2.getByText('Tập phim & bản dựng',{exact:true})});
  await productionPanel.getByRole('button',{name:/Làm mới/}).click();
  await productionPanel.locator('tr[data-row-key="demo:ep05"]').waitFor();
  await page2.getByText('Kiểm tra phim dài',{exact:true}).click();
  await page2.getByRole('button',{name:'Thêm ep02',exact:true}).click();
  await page2.getByRole('button',{name:'Thêm ep05',exact:true}).click();
  const checkJoins=page2.getByRole('button',{name:'Kiểm tra điểm nối',exact:true});
  await checkJoins.click();
  await page2.getByText('Không kiểm tra được thứ tự.',{exact:false}).waitFor();
  await page2.getByRole('button',{name:'Đưa ep05 lên',exact:true}).click();
  await checkJoins.click();
  const sequenceTotal=page2.getByText('2 phân đoạn · 122,5 giây',{exact:true});
  await sequenceTotal.waitFor();
  await page2.getByText('61,25 giây · 015 → 016',{exact:true}).waitFor();
  await page2.getByText('Chưa xuất master từ danh sách này.',{exact:false}).waitFor();
  const exportSequence=page2.getByRole('button',{name:'Xuất master MP4',exact:true});
  await exportSequence.click();
  const exportDialog=page2.getByRole('dialog',{name:'Xuất master MP4 local?'});
  await exportDialog.getByRole('button',{name:'Hủy',exact:true}).click();
  await exportDialog.waitFor({state:'hidden'});
  if(sequenceExports)throw new Error('Cancelling sequence export ran FFmpeg');
  await exportSequence.click();
  await exportDialog.getByRole('button',{name:'Xác nhận xuất',exact:true}).click();
  await page2.getByText('workspace/films/demo/sequences/fixture-sequence-sha/master.mp4',{exact:true}).waitFor();
  if(sequenceExports!==1)throw new Error('Expected one explicit sequence export');
  const masterDownload=productionPanel.getByRole('link',{name:'Tải MP4',exact:true});
  if(await masterDownload.getAttribute('href')!=='/api/film/sequence-master/demo/fixture-sequence-sha/preview')
    throw new Error('Wrong verified master download path');
  await productionPanel.getByRole('button',{name:'Xem master',exact:true}).click();
  await productionPanel.getByText('Không phát được MP4',{exact:true}).waitFor();
  await page2.getByRole('button',{name:'Bỏ ep02',exact:true}).click();
  await sequenceTotal.waitFor({state:'hidden'});
  await page2.setViewportSize({width:1440,height:900});
  await page2.getByRole('button',{name:'Cấu hình Model AI'}).click();
  await page2.waitForURL('**/#/models');
  const hub=page2.locator('.model-hub');
  await hub.getByText('Đã bật',{exact:true}).waitFor();
  if(await hub.getByRole('button',{name:'Khôi phục phiên bản trước',exact:true}).count())
    throw new Error('Obsolete Model Hub rollback action is still visible');
  await page2.setViewportSize({width:390,height:850});
  const modelDetails=hub.locator('.hub-table').first().getByText('Chi tiết',{exact:true});
  await modelDetails.click();
  await hub.getByText('qwen3:8b',{exact:true}).waitFor();
  const hubOverflow=await hub.locator('.ant-table-content').evaluateAll(
    tables=>tables.some(table=>table.scrollWidth>table.clientWidth+2));
  if(hubOverflow)throw new Error('Model tables overflow on mobile');
  await page2.setViewportSize({width:1440,height:900});
  // Environment runs against the actual discovery contract, with no invented READY state.
  await page2.goto(origin+'/dashboard/#/environment',{waitUntil:'networkidle'});
  const env=page2.locator('[data-testid="environment-page"]');
  await env.getByRole('heading',{name:'Môi trường & Tài nguyên'}).waitFor();
  await env.locator('.env-stat-grid .env-stat').first().waitFor();
  const comfyCard=env.locator('.ant-card').filter({hasText:'Dịch vụ ComfyUI'});
  const stop=comfyCard.getByRole('button',{name:'Dừng',exact:true});
  const start=comfyCard.getByRole('button',{name:'Khởi động',exact:true});
  const check=comfyCard.getByRole('button',{name:'Kiểm tra ComfyUI',exact:true});
  await comfyCard.getByText('Chạy bên ngoài',{exact:false}).waitFor();
  if(!await stop.isDisabled()||!await start.isDisabled())throw new Error('External ComfyUI is controllable');
  service={...service,state:'STOPPED'};
  await check.click();
  await comfyCard.getByText('Đã dừng',{exact:true}).waitFor();
  await start.click();
  await comfyCard.getByText('PID 4210',{exact:false}).waitFor();
  if(serviceActions.join()!=='start'||!await stop.isEnabled())
    throw new Error('Managed ComfyUI controls did not follow the API');
  service={...service,busy:true};
  await check.click();
  await comfyCard.getByText('Đang có tác vụ',{exact:false}).waitFor();
  if(!await stop.isDisabled())throw new Error('Stop was enabled during active production');
  service={...service,state:'STOPPED',managed:false,pid:null,busy:false};
  await comfyCard.getByText('Đã dừng',{exact:true}).waitFor({timeout:15000});
  console.log('ComfyUI controls, external ownership and active job protection: PASS');
  await testComfyLauncher(browser,origin);
  if(await env.locator('.env-stat').count()!==4)throw new Error('Missing four resource tiles');
  await env.getByText('NVIDIA GeForce RTX 5070').first().waitFor();
  await env.getByText('8,47 GB').first().waitFor();
  await env.getByText('11,94 GB').first().waitFor();
  await env.getByText('32 GB',{exact:false}).first().waitFor();
  await env.getByText('931,5 GB',{exact:false}).waitFor();
  await env.getByRole('button',{name:'Quy ước đơn vị dung lượng'}).focus();
  await page2.locator('.af-tooltip').getByRole('tooltip')
    .getByText('Ổ đĩa, RAM và VRAM dùng hệ 1.024',{exact:false}).waitFor();
  if(/\b(?:MiB|GiB)\b/.test(await env.innerText()))
    throw new Error('Technical capacity units leaked into the Environment UI');
  await env.getByText('Gián đoạn',{exact:true}).waitFor();
  const timeoutDiagnostic=env.getByText('Dịch vụ phản hồi quá chậm',{exact:true}).filter({visible:true});
  await timeoutDiagnostic.click();
  await env.getByText('TIMEOUT',{exact:true}).filter({visible:true}).waitFor();
  const serviceRows=env.locator('.env-table').nth(1).locator('tbody tr[data-row-key]');
  if(!(await serviceRows.first().innerText()).includes('comfyui'))
    throw new Error('Degraded service is not listed first');
  await env.getByText('qwen3:8b').first().waitFor();
  await env.getByText('Chưa xác minh khả năng chạy',{exact:true}).waitFor();
  if(environmentRequests<1)throw new Error('Environment did not request actual discovery API');
  const refreshResponse=page2.waitForResponse(r=>
    r.url().includes('/api/ops/discovery')&&r.status()===200);
  await env.getByRole('button',{name:'Quét lại'}).click();
  await refreshResponse;
  if(environmentRequests<2)throw new Error('Quét lại did not refresh environment data');
  // Responsive acceptance: one document scrollbar, tables may scroll horizontally.
  for(const width of [1440,900,390]){
    await page2.setViewportSize({width,height:850});
    await page2.waitForTimeout(150);
    const overflow=await page2.evaluate(()=>
      document.documentElement.scrollWidth>window.innerWidth+2);
    if(overflow)throw new Error('Environment page overflows viewport at '+width+'px');
  }
  await serviceRows.first().getByText('Chi tiết',{exact:true}).click();
  await serviceRows.first().getByText('Dịch vụ phản hồi quá chậm',{exact:true}).click();
  await serviceRows.first().getByText('TIMEOUT',{exact:true}).waitFor();
  const tableOverflow=await env.locator('.ant-table-content').evaluateAll(
    tables=>tables.some(table=>table.scrollWidth>table.clientWidth+2));
  if(tableOverflow)throw new Error('Environment tables overflow on mobile');
  await page2.getByRole('button',{name:'Mở điều hướng'}).click();
  await page2.getByText('FILM WORKSPACE').last().waitFor();
  await page2.keyboard.press('Escape');
  await page2.getByRole('button',{name:'Sáng'}).click();
  await page2.waitForFunction(()=>document.documentElement.dataset.theme==='light');
  await page2.getByRole('button',{name:'Tối'}).click();
  await page2.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
  await page2.setViewportSize({width:1440,height:900});
  console.log('Environment layout, live discovery data and refresh: PASS');
  await page2.goto(origin+'/dashboard/#/workspace',{waitUntil:'networkidle'});
  await page2.getByText('Tổng quan Video Studio',{exact:true}).waitFor();
  const overview=page2.locator('.overview-page');
  await overview.getByText('Chưa có video đã dựng hoặc tập phim trong workspace',{exact:true}).waitFor();
  if(await overview.getByRole('heading',{level:1,name:'Tổng quan Video Studio'}).count()!==1)
    throw new Error('Overview needs one primary workspace heading');
  if(process.env.AGENTFORGE_UI_SCREENSHOT_DIR)
    await page2.screenshot({path:join(process.env.AGENTFORGE_UI_SCREENSHOT_DIR,'tong-quan.png')});
  await overview.getByRole('button',{name:'Mở Video Studio'}).click();
  await page2.waitForURL('**/#/media-studio');
  await page2.getByRole('list',{name:'Các bước sản xuất'}).waitFor();
  const workbench=page2.locator('.studio-workbench');
  await workbench.locator('.studio-composer').waitFor();
  const stage=page2.getByRole('region',{name:'Bàn dựng',exact:true});
  await stage.getByRole('button',{name:'Viết kịch bản'}).focus();
  await page2.keyboard.press('Enter');
  if(!await page2.getByLabel('Nội dung video',{exact:true}).evaluate(el=>el===document.activeElement))
    throw new Error('Stage keyboard action did not focus the script');
  await page2.evaluate(()=>window.scrollTo(0,0));
  const sideBySide=()=>workbench.evaluate(node=>{
    const stage=node.querySelector('.studio-stage');
    const queue=node.querySelector('.studio-drafts-list');
    return stage.getBoundingClientRect().right<=queue.getBoundingClientRect().left;
  });
  if(!await sideBySide())throw new Error('Studio workbench should show editor and queue side by side at 1440px');
  const composerGap=await workbench.evaluate(node=>{
    const queue=node.querySelector('.studio-drafts-list');
    queue.style.minHeight='1300px';
    const gap=node.querySelector('.studio-composer').getBoundingClientRect().top-
      node.querySelector('.studio-stage').getBoundingClientRect().bottom;
    queue.style.removeProperty('min-height');
    return gap;
  });
  if(Math.abs(composerGap-16)>1)throw new Error('A taller queue displaced the script editor: '+composerGap);
  if(process.env.AGENTFORGE_UI_SCREENSHOT_DIR)
    await page2.screenshot({path:join(process.env.AGENTFORGE_UI_SCREENSHOT_DIR,'studio-toi.png')});
  await page2.setViewportSize({width:390,height:850});
  if(await sideBySide())throw new Error('Studio workbench should stack on mobile');
  const studioBounds=await page2.locator('.studio-page').evaluate(el=>{
    if(el.scrollWidth<=el.clientWidth+1)return null;
    const right=el.getBoundingClientRect().right;
    return [...el.querySelectorAll('*')].map(node=>[node.tagName,String(node.className),Math.round(node.getBoundingClientRect().right-right)])
      .filter(row=>row[2]>2).slice(0,14);
  });
  if(studioBounds){
    if(process.env.AGENTFORGE_UI_SCREENSHOT_DIR)
      await page2.screenshot({path:join(process.env.AGENTFORGE_UI_SCREENSHOT_DIR,'studio-overflow.png')});
    throw new Error('Studio workbench overflows on mobile: '+JSON.stringify(studioBounds));
  }
  if(process.env.AGENTFORGE_UI_SCREENSHOT_DIR){
    await page2.getByRole('button',{name:'Sáng'}).click();
    await page2.waitForFunction(()=>document.documentElement.dataset.theme==='light'&&
      getComputedStyle(document.querySelector('.studio-composer textarea')).backgroundColor==='rgb(241, 236, 250)');
    await page2.screenshot({path:join(process.env.AGENTFORGE_UI_SCREENSHOT_DIR,'studio-dien-thoai.png'),animations:'disabled'});
    await page2.getByRole('button',{name:'Tối'}).click();
    await page2.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
  }
  await page2.setViewportSize({width:320,height:850});
  const compactHeader=workbench.locator('.studio-composer .ant-card-head-title');
  if(await compactHeader.evaluate(el=>el.scrollWidth>el.clientWidth+1))
    throw new Error('Composer heading is clipped at 320px');
  modelHubReadError=true;
  await page2.reload({waitUntil:'networkidle'});
  const composerNotice=workbench.getByRole('alert').filter({hasText:'Chưa đọc được giới hạn sản xuất'});
  await composerNotice.waitFor();
  for(const width of [320,390,1440]){
    await page2.setViewportSize({width,height:900});
    const layout=await composerNotice.evaluate(el=>{
      const notice=el.getBoundingClientRect(), previous=el.previousElementSibling.getBoundingClientRect();
      const next=el.nextElementSibling.getBoundingClientRect();
      const title=el.querySelector('.ant-alert-section').getBoundingClientRect();
      const button=el.querySelector('button').getBoundingClientRect();
      return {before:notice.top-previous.bottom,after:next.top-notice.bottom,
        fits:button.right<=notice.right+1&&el.scrollWidth<=el.clientWidth+1,
        stacked:button.top>=title.bottom+6};
    });
    if(layout.before<10||layout.after<10||!layout.fits||layout.stacked!==(width<=480))
      throw new Error('Production-limit alert spacing at '+width+': '+JSON.stringify(layout));
  }
  modelHubReadError=false;
  await composerNotice.getByRole('button',{name:'Thử lại',exact:true}).click();
  await composerNotice.waitFor({state:'hidden'});
  console.log('Production alert has vertical spacing, a wrapped retry and successful recovery: PASS');
  overviewDrafts=[{id:'d'.repeat(32),board:{title:'Video đã duyệt'},status:'APPROVED',video_sha:'fixture'}];
  await page2.goto(origin+'/dashboard/#/overview',{waitUntil:'networkidle'});
  await overview.getByText('Video đã duyệt',{exact:true}).waitFor();
  await overview.getByRole('button',{name:'Xem MP4',exact:true}).click();
  const overviewPreview=page2.getByRole('dialog',{name:'Video đã duyệt',exact:true});
  if(await overviewPreview.getByRole('link',{name:'Tải MP4',exact:true}).getAttribute('href')!==
    '/api/film/drafts/'+overviewDrafts[0].id+'/preview-fixture')
    throw new Error('Overview must pin the legacy draft MP4 even without a receipt');
  await overviewPreview.locator('.ant-modal-close').click();
  await overviewPreview.waitFor({state:'hidden'});
  if(await overview.getByText('Chưa có video đã dựng hoặc tập phim trong workspace').count())
    throw new Error('Overview displayed an empty state despite a rendered draft');
  projectRows=[
    {project_id:'film:demo:ep01',film_slug:'demo',episode_id:'ep01',state:'PREPARED_NOT_RENDERED'},
    {project_id:'film:demo:ep02',film_slug:'demo',episode_id:'ep02',state:'RENDER_RECEIPT_PRESENT_UNINSPECTED'},
    {project_id:'film:demo:ep03',film_slug:'demo',episode_id:'ep03',state:'INVALID_NEEDS_OWNER_REVIEW'},
  ];
  await page2.setViewportSize({width:390,height:850});
  await page2.reload({waitUntil:'networkidle'});
  await overview.getByText('Cần Owner xem bản dựng',{exact:true}).waitFor();
  await overview.getByText('Cần kiểm tra hồ sơ tập',{exact:true}).waitFor();
  const overviewStats=overview.locator('.overview-stats');
  if((await overviewStats.nth(0).locator('.env-stat-value').allTextContents()).join(',')!=='1,1,1')
    throw new Error('Overview counters do not match project states');
  if((await overviewStats.nth(1).locator('.env-stat-value').allTextContents()).join(',')!=='1/1,—,—,—')
    throw new Error('Overview must distinguish missing usage counters from measured zero');
  await overview.getByText('Có số liệu lượt cloud: 0/1;', {exact:false}).waitFor();
  const overviewOverflow=await overview.locator('.ant-table-content').evaluateAll(
    tables=>tables.some(table=>table.scrollWidth>table.clientWidth+2));
  if(overviewOverflow)throw new Error('Overview table overflows on mobile');
  await overview.getByRole('button',{name:'Xem dự án',exact:true}).click();
  await page2.waitForURL('**/#/projects');
  await page2.setViewportSize({width:640,height:780});
  const tabletHeader=await page2.locator('.app-header').evaluate(header=>{
    const left=header.querySelector('.af-header-left').getBoundingClientRect();
    const right=header.querySelector('.af-header-actions').getBoundingClientRect();
    return {height:header.offsetHeight,overlaps:left.right>right.left,hasOverflow:header.scrollWidth>header.clientWidth+1};
  });
  if(tabletHeader.height>76||tabletHeader.overlaps||tabletHeader.hasOverflow)
    throw new Error('Tablet header clips or adds an unnecessary sticky row: '+JSON.stringify(tabletHeader));
  await page2.setViewportSize({width:390,height:850});
  await page2.getByRole('button',{name:'Mở điều hướng',exact:true}).click();
  const mobileDrawer=page2.getByRole('dialog',{name:'Điều hướng',exact:true});
  await mobileDrawer.waitFor();
  await page2.setViewportSize({width:1200,height:850});
  await mobileDrawer.waitFor({state:'hidden'});
  await page2.locator('.af-sidebar').getByRole('menuitem',{name:/Cài đặt/}).click({trial:true});
  if(errors2.length)throw new Error('Video Studio runtime errors: '+errors2.join(' | '));
  console.log('Overview data, mobile layout and Studio navigation: PASS');

  // Serve the built dashboard and real authenticated API against isolated SQLite.
  policyTemp=await mkdtemp(join(tmpdir(),'agentforge-policy-'));
  const ownerCode='fixture-orchestrator-owner';
  const policyDb=join(policyTemp,'hub.sqlite3');
  policyServer=spawn('python',['-u','-c',[
    'import os, sys', 'from pathlib import Path', 'from functools import partial',
    'from agentforge.ai import model_hub', 'from agentforge.api.server import create_server',
    'from agentforge.features.film_studio import production, draft_pipeline',
    'model_hub.DB_PATH = Path(sys.argv[1])',
    'os.environ["AGENTFORGE_CHARACTER_DB"] = str(Path(sys.argv[1]).with_name("characters.sqlite3"))',
    'draft_pipeline.DB = Path(sys.argv[1]).parent / "drafts.sqlite3"',
    'production.list_episodes = partial(production.list_episodes, film_root=Path(sys.argv[1]).parent / "films")',
    'server = create_server(0, owner_code=sys.argv[2])',
    'print(server.server_port, flush=True)', 'server.serve_forever()',
  ].join('\n'),policyDb,ownerCode],{cwd:'..',stdio:['ignore','pipe','inherit'],windowsHide:true});
  const output=createInterface({input:policyServer.stdout});
  const [policyPort]=await once(output,'line',{signal:AbortSignal.timeout(10000)});
  const policyOrigin='http://127.0.0.1:'+policyPort;
  const ownerContext=await browser.newContext({viewport:{width:390,height:850}});
  const settings=await ownerContext.newPage();
  const settingsErrors=[];
  settings.on('pageerror',error=>settingsErrors.push(error.message));
  const postOptions={headers:{Origin:policyOrigin},
    data:{ack:'RESET_ORCHESTRATOR',expected_revision:0}};
  const endpoint=policyOrigin+'/api/model-hub/orchestrator';
  if((await settings.request.post(endpoint,postOptions)).status()!==401)
    throw new Error('Orchestrator mutation is accessible without an Owner session');
  await settings.goto(policyOrigin+'/dashboard/#/orchestrator');
  await settings.getByLabel('Mã Owner',{exact:true}).fill(ownerCode);
  await settings.getByRole('button',{name:'Mở dashboard'}).click();
  await settings.route('**/api/film/drafts/resources',route=>route.fulfill({json:{
    ram_total:32*1024**3,ram_available:8*1024**3,
    vram_total_mib:12*1024,vram_free_mib:3*1024,
  }}));
  const storyboardProp={id:'d'.repeat(32),name:'Điện thoại xanh',kind:'prop',appearance:'Ốp xanh',version:2};
  const storyboardCast={id:'e'.repeat(32),name:'Miu',kind:'animal',version:1,
    reference_pack:{revision:3,roles:['primary','left','sheet']}};
  const otherCast={id:'f'.repeat(32),name:'Mực',kind:'animal',version:1};
  const leftReference={role:'left',sha256:'b'.repeat(64)};
  const actionCheck='Điện thoại chỉ trượt sau khi Miu chạm.';
  await settings.route('**/api/characters',route=>route.fulfill({json:{characters:[storyboardProp,storyboardCast,otherCast]}}));
  await settings.route('**/api/characters/'+storyboardCast.id+'/references/3/left',route=>
    route.fulfill({contentType:'image/png',body:Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j164AAAAASUVORK5CYII=','base64')}));
  await settings.goto(policyOrigin+'/dashboard/#/media-studio',{waitUntil:'networkidle'});
  await settings.getByText('Tài nguyên',{exact:true}).click();
  await settings.getByText('RAM dùng / khả dụng: 24 GB / 8 GB',{exact:true}).waitFor();
  await settings.getByText('VRAM dùng / khả dụng: 9 GB / 3 GB',{exact:true}).waitFor();
  if(await settings.locator('.studio-projects').count())
    throw new Error('Studio displays an empty episode panel');
  await settings.getByText('Tạo video mới',{exact:true}).waitFor();
  await settings.getByText('Chưa có bản nháp',{exact:true}).waitFor();
  // Preset is a local editor action; only an explicit submit may call the planner.
  const starter=settings.getByRole('button',{name:'Nạp mẫu test Bắp · 30 giây',exact:true});
  const starterInput=settings.getByLabel('Nội dung video',{exact:true});
  const starterRoute='**/api/film/drafts/start';
  let starterPayload;
  await settings.route(starterRoute,route=>{
    starterPayload=route.request().postDataJSON();
    return route.fulfill({status:409,json:{message:'Fixture không gọi model'}});
  });
  await starterInput.fill('Giữ nguyên bản đang soạn');
  await starter.click();
  await settings.getByRole('button',{name:'Giữ bản đang soạn',exact:true}).click();
  if(await starterInput.inputValue()!=='Giữ nguyên bản đang soạn'||starterPayload)
    throw new Error('Preset cancel changed the existing brief or called a planner');
  await starter.click();
  await settings.getByRole('button',{name:'Nạp mẫu',exact:true}).click();
  const starterScript=await starterInput.inputValue();
  const bapWarning=settings.locator('.studio-bap-reference-status');
  await bapWarning.getByText(/chưa ghép đúng một hồ sơ/).waitFor();
  if(!starterScript.includes('Bắp nghe nhầm tiếng snack')||(starterScript.match(/^Cảnh [1-6] /gm)??[]).length!==6||starterPayload)
    throw new Error('Preset did not stage six authored scenes without dispatch');
  const sceneRanges=Array.from(starterScript.matchAll(/^Cảnh (\d+) \((\d+)–(\d+) giây\):/gm),
    match=>match.slice(1).map(Number));
  if(JSON.stringify(sceneRanges)!==JSON.stringify([[1,0,5],[2,5,10],[3,10,15],[4,15,20],[5,20,25],[6,25,30]]))
    throw new Error('Bắp preset does not preserve all six 5-second scene boundaries');
  await settings.locator('.studio-composer-options input[role=spinbutton]').waitFor();
  if(await settings.locator('.studio-composer-options input[role=spinbutton]').inputValue()!=='30')
    throw new Error('Bắp preset did not show 30 seconds in the editor');
  for(const number of [2,3,4,6]) {
    const scene=starterScript.split('\n').find(line=>line.startsWith('Cảnh '+number+' '));
    if(!scene?.includes('mèo'))throw new Error('Bắp test scene must name the species explicitly: '+number);
  }
  if(!starterScript.includes('\nRàng buộc xuyên suốt:\n')||
     starterScript.indexOf('Hậu kỳ riêng')<starterScript.indexOf('Ràng buộc xuyên suốt:'))
    throw new Error('Bắp post-production notes are not separated from the last scene');
  await settings.reload();
  await starterInput.waitFor();
  if(await starterInput.inputValue()!==starterScript)
    throw new Error('Loaded preset was not saved as an editable local brief');
  await bapWarning.getByText(/chưa ghép đúng một hồ sơ/).waitFor();
  await settings.getByRole('button',{name:'Tạo storyboard',exact:true}).click();
  await settings.getByText('Fixture không gọi model',{exact:true}).waitFor();
  if(starterPayload?.idea!==starterScript||starterPayload.seconds!==30||starterPayload.duration_mode!=='manual'||
    starterPayload.ratio!=='16:9'||starterPayload.mode!=='motion'||starterPayload.route_strategy!=='assigned'||
    starterPayload.review_images!==true||JSON.stringify(starterPayload.character_ids)!=='[]'||
    'motion_approved' in starterPayload||'character_reference_revision' in starterPayload)
    throw new Error('Preset did not submit explicit 30s controls or tried to approve media');
  // A bound profile does not silently opt into reference transfer.
  const fixtureBap={id:'c'.repeat(32),name:'Bắp',kind:'animal',version:1,
    reference_pack:{revision:3,roles:['primary','left']}};
  await settings.unroute('**/api/characters');
  await settings.route('**/api/characters',route=>route.fulfill({json:{characters:[fixtureBap]}}));
  await settings.reload();
  await starterInput.waitFor();
  await starter.click();
  await settings.getByRole('button',{name:'Nạp mẫu',exact:true}).click();
  const referenceToggle=settings.getByRole('checkbox',{name:'Dùng ảnh tham chiếu nhân vật (thử nghiệm)',exact:true});
  await bapWarning.getByText(/chưa bật dùng ảnh tham chiếu/).waitFor();
  if(await referenceToggle.isChecked())throw new Error('Preset enabled image references without Owner');
  await referenceToggle.check();
  await bapWarning.getByText(/Đã chọn ảnh tham chiếu Bắp/).waitFor();
  await settings.reload();
  await bapWarning.getByText(/chưa bật dùng ảnh tham chiếu/).waitFor();
  if(await referenceToggle.isChecked())throw new Error('Reload preserved stale reference opt-in');
  await referenceToggle.check();
  await settings.getByRole('button',{name:'Tạo storyboard',exact:true}).click();
  await settings.getByText('Fixture không gọi model',{exact:true}).waitFor();
  if(starterPayload?.character_reference_revision!==3||'character_reference_mode' in starterPayload||
     'character_reference_id' in starterPayload||
     JSON.stringify(starterPayload?.character_ids)!==JSON.stringify([fixtureBap.id]))
    throw new Error('Bắp identity test must pin exact selected revision only after opt-in');
  const shortProbe=settings.getByRole('button',{name:'Test nhận diện Bắp · 4 giây',exact:true});
  await shortProbe.click();
  await settings.getByRole('button',{name:'Nạp mẫu',exact:true}).click();
  const shortScript=await starterInput.inputValue();
  if((shortScript.match(/^Cảnh /gm)??[]).length!==2||!shortScript.includes('Cảnh 2 (2–4 giây)')||
     await settings.locator('.studio-composer-options input[role=spinbutton]').inputValue()!=='4'||
     await referenceToggle.isChecked())
    throw new Error('Local probe must retain two 2-second beats without silently reusing consent');
  await Promise.all([settings.waitForResponse(response=>new URL(response.url()).pathname.endsWith('/api/film/drafts/start')),
    settings.getByRole('button',{name:'Tạo storyboard',exact:true}).click()]);
  await settings.getByText('Fixture không gọi model',{exact:true}).waitFor();
  if(starterPayload?.seconds!==4||starterPayload?.idea!==shortScript||'character_reference_revision' in starterPayload)
    throw new Error('4s probe did not submit the exact separate brief');
  await starter.click();
  await settings.getByRole('button',{name:'Nạp mẫu',exact:true}).click();
  if(await starterInput.inputValue()!==starterScript||
     await settings.locator('.studio-composer-options input[role=spinbutton]').inputValue()!=='30')
    throw new Error('30-second sample was replaced by the short local quality probe');
  await settings.unroute('**/api/characters');
  await settings.route('**/api/characters',route=>route.fulfill({json:{characters:[storyboardProp,storyboardCast,otherCast]}}));
  await settings.unroute(starterRoute);
  await settings.evaluate(()=>localStorage.removeItem('agentforge.studio.video-brief.v1'));
  let draftFixture=null;
  let cancelledDraft=null;
  let archivedDrafts=[];
  let draftListStatus=404;
  let draftReads=0;
  let holdDraftRead;
  await settings.route('**/api/film/drafts',async route=>{
    draftReads++;
    if(holdDraftRead)await holdDraftRead;
    if(draftListStatus===404)return route.fulfill({status:404,json:{error:'not_found'}});
    if(draftListStatus===503)return route.fulfill({status:503,json:{
      error:'draft_storage_unavailable',message:'Fixture SQLite unavailable',
    }});
    return route.fulfill({json:{drafts:[draftFixture,cancelledDraft,...archivedDrafts].filter(Boolean)}});
  });
  await settings.reload();
  await settings.getByText(/Backend đang chạy chưa hỗ trợ bản nháp/).waitFor();
  if(await settings.getByText('Chưa có bản nháp',{exact:true}).count())
    throw new Error('Missing draft API was silently displayed as empty');
  draftListStatus=503;
  await settings.getByRole('button',{name:'Thử lại bản nháp',exact:true}).click();
  await settings.getByText('Fixture SQLite unavailable',{exact:true}).waitFor();
  draftListStatus=200;
  const formattedBrief='**Tên phim: Chú mèo cam khám phá khu rừng** Phong cách: Hoạt hình. **Nhân vật:** Miu. **Kịch bản:** Miu thức dậy.\nMiu đi tìm bạn.';
  let releaseStart,startDispatched;
  const heldStart=new Promise(resolve=>{releaseStart=resolve;});
  const dispatchedStart=new Promise(resolve=>{startDispatched=resolve;});
  let startWrites=0;
  await settings.route('**/api/film/drafts/start',async route=>{
    const {id,...brief}=route.request().postDataJSON();
    startWrites++;
    if(!/^[0-9a-f]{32}$/.test(id)||![formattedBrief,'Ý tưởng mới'].includes(brief.idea)||
        brief.seconds!==null||brief.scene_count!==null||brief.duration_mode!=='auto'||brief.ratio!=='16:9'||
        brief.mode!=='motion'||brief.route_strategy!=='assigned'||brief.review_images!==true||'max_cloud_seconds' in brief||'motion_approved' in brief)
      throw new Error('Unexpected draft submission');
    const hasProp=brief.idea===formattedBrief;
    if(hasProp){startDispatched();await heldStart;}
    if(hasProp&&('character_ids' in brief||'character_reference_mode' in brief))
      throw new Error('Unselected cast and references were submitted');
    if(!hasProp&&(brief.character_ids?.join(',')!==[storyboardCast.id,otherCast.id].join(',')||
      brief.character_reference_mode!=='angle'||brief.character_reference_id!==storyboardCast.id||
      brief.character_reference_revision!==3))
      throw new Error('Angle-reference mode was not submitted for the explicitly selected actor');
    if(hasProp?brief.subject_ids?.join(',')!==storyboardProp.id:'subject_ids' in brief)
      throw new Error('Prop selection leaked into cast or did not reset after submission');
    draftFixture={id,brief:{...brief,seconds:6,scene_count:3},status:'RUNNING',stage:'PLANNING',worker_active:true,
      ...(hasProp?{film_subjects:[storyboardProp]}:{}),
      activity:{operation:'plan',provider:'ollama',model:'fixture-planner'}};
    return route.fulfill({json:draftFixture});
  });
  await settings.getByRole('combobox',{name:'Đạo cụ và bối cảnh',exact:true}).click();
  await settings.getByText('Điện thoại xanh · Đạo cụ',{exact:true}).click();
  await settings.getByLabel('Nội dung video',{exact:true}).fill(formattedBrief);
  const createStoryboard=settings.getByRole('button',{name:'Tạo storyboard',exact:true});
  try{
    await createStoryboard.click();
    await Promise.race([dispatchedStart,sleep(10000,undefined,{ref:false}).then(()=>{throw new Error('Studio Start did not reach the fixture');})]);
    await createStoryboard.and(settings.locator('.ant-btn-loading[aria-busy="true"]:disabled')).waitFor();
    if(startWrites!==1)throw new Error('Start was submitted more than once');
  }finally{releaseStart();}
  const draftProgress=settings.getByRole('region',{name:'Tiến độ tạo bản nháp'});
  await draftProgress.getByText('Đang lập kế hoạch',{exact:true}).waitFor();
  await settings.getByRole('button',{name:'Hủy tác vụ',exact:true}).waitFor();
  if(await settings.getByRole('button',{name:/^(Tác vụ đang chạy|Xóa bản nháp)$/}).count())
    throw new Error('Running draft shows a pause or delete control');
  await draftProgress.getByRole('heading',{name:'Chú mèo cam khám phá khu rừng',exact:true}).waitFor();
  await settings.getByRole('button',{name:'Xem nội dung video',exact:true}).click();
  const scriptReader=settings.getByRole('dialog',{name:'Nội dung video',exact:true});
  await scriptReader.getByRole('heading',{name:'Nhân vật:',exact:true}).waitFor();
  const scriptParagraph=scriptReader.locator('section p').filter({hasText:'Miu thức dậy.'});
  if(await scriptParagraph.textContent()!=='Miu thức dậy.\nMiu đi tìm bạn.')
    throw new Error('Script lost the original line break');
  await scriptReader.locator('.ant-modal-footer').getByRole('button',{name:'Đóng',exact:true}).click();
  await scriptReader.waitFor({state:'hidden'});
  const briefEditor=settings.getByLabel('Nội dung video',{exact:true});
  if(await briefEditor.inputValue()!=='')throw new Error('Submitted storyboard left text in the composer');
  await draftProgress.getByText('Ollama · fixture-planner',{exact:true}).waitFor();
  let releaseDraftRead;
  holdDraftRead=new Promise(resolve=>{releaseDraftRead=resolve;});
  try {
    await settings.waitForRequest(request=>new URL(request.url()).pathname==='/api/film/drafts');
    if(await settings.getByText('Đang đọc bản nháp…',{exact:true}).count())
      throw new Error('Draft progress refresh displayed the initial loading indicator');
    await draftProgress.getByText('Ollama · fixture-planner',{exact:true}).waitFor();
  } finally {
    releaseDraftRead();
    holdDraftRead=null;
  }
  await settings.reload();
  await briefEditor.waitFor();
  if(await briefEditor.inputValue()!=='')throw new Error('Submitted storyboard text was restored after refresh');
  await settings.getByRole('tab',{name:/^Chú mèo cam khám phá khu rừng/}).waitFor();
  const draftActionPosition=name=>settings.getByRole('button',{name,exact:true}).evaluate(button=>{
    const item=button.closest('.ant-collapse-item').getBoundingClientRect();
    const rect=button.getBoundingClientRect();
    return [item.right-rect.right,rect.top-item.top,rect.width,rect.height];
  });
  const cancelPosition=await draftActionPosition('Hủy tác vụ');
  draftFixture={...draftFixture,status:'FAILED',worker_active:false,error:'Fixture runtime unavailable',
    duration_plan:{recommended_shot_count:9},storyboard_checkpoint:{shots:Array.from({length:7},()=>({}))}};
  await settings.getByText('Fixture runtime unavailable',{exact:true}).waitFor();
  await draftProgress.getByText('7/9 shot storyboard đã lưu',{exact:true}).waitFor();
  if(await draftProgress.getByRole('progressbar').count())
    throw new Error('Partial storyboard showed a synthetic production percentage');
  const deletePosition=await draftActionPosition('Xóa bản nháp');
  if(cancelPosition.some((value,index)=>Math.abs(value-deletePosition[index])>1))
    throw new Error(`Draft controls do not align: cancel ${cancelPosition}; delete ${deletePosition}`);
  let releaseResume;
  const heldResume=new Promise(resolve=>{releaseResume=resolve;});
  await settings.route('**/api/film/drafts/*/resume',async route=>{
    await heldResume;
    draftFixture=null;
    draftListStatus=503;
    return route.fulfill({status:404,json:{error:'draft_not_found'}});
  });
  const failedDraftRow=settings.getByRole('tab',{name:/^Chú mèo cam khám phá khu rừng/});
  await failedDraftRow.click();
  await draftProgress.waitFor({state:'hidden'});
  const resumeButton=failedDraftRow.getByRole('button',{name:'Tiếp tục từ checkpoint'});
  await resumeButton.hover();
  await settings.locator('.af-tooltip').getByRole('tooltip').getByText('Tiếp tục từ checkpoint',{exact:true}).waitFor();
  try{
    await Promise.all([
      settings.waitForRequest(r=>r.method()==='POST'&&r.url().endsWith('/resume')),resumeButton.click(),
    ]);
    await resumeButton.and(settings.locator('.ant-btn-loading[aria-busy="true"]:disabled')).waitFor();
    await createStoryboard.and(settings.locator(':disabled:not(.ant-btn-loading)[aria-busy="false"]')).waitFor();
    if(startWrites!==1)throw new Error('Resume unexpectedly submitted the composer');
  }finally{releaseResume();}
  await settings.getByText(/Bản nháp này không còn tồn tại/).waitFor();
  await settings.getByText('Fixture SQLite unavailable',{exact:true}).waitFor();
  await settings.getByRole('tab',{name:/^Chú mèo cam khám phá khu rừng/}).waitFor({state:'hidden'});
  const failedReads=draftReads;
  await sleep(2800);
  if(draftReads!==failedReads)throw new Error('Draft list retried automatically after an API failure');
  draftListStatus=200;
  // Exercise explicit recovery after proving there were no automatic retries.
  await settings.getByRole('button',{name:'Thử lại bản nháp',exact:true}).click();
  await settings.getByText('Chưa có bản nháp',{exact:true}).waitFor();
  await createStoryboard.and(settings.locator(':enabled[aria-busy="false"]')).waitFor();
  console.log('Start and Resume show their own status; shared action guard recovers after failure: PASS');
  await settings.getByRole('combobox',{name:'Nhân vật',exact:true}).click();
  await settings.getByText('Chọn từ thư viện',{exact:true}).click();
  const castPicker=settings.getByRole('combobox',{name:'Nhân vật từ thư viện',exact:true});
  await castPicker.click();
  await settings.getByText('Miu',{exact:true}).click();
  await settings.getByText('Mực',{exact:true}).click();
  await settings.keyboard.press('Escape');
  const referenceActor=settings.getByRole('combobox',{name:'Nhân vật dùng ảnh tham chiếu',exact:true});
  await referenceActor.click();
  const actorOptions=await referenceActor.getAttribute('aria-controls');
  await settings.locator('[id="'+actorOptions+'"]').getByRole('option',{name:'Miu',exact:true}).click();
  await settings.getByRole('checkbox',{name:'Dùng ảnh tham chiếu nhân vật (thử nghiệm)'}).check();
  await settings.getByRole('combobox',{name:'Cách dùng ảnh tham chiếu'}).click();
  await settings.getByText('Một ảnh theo góc máy',{exact:true}).click();
  await settings.getByLabel('Nội dung video',{exact:true}).fill('Ý tưởng mới');
  await settings.getByRole('button',{name:'Tạo storyboard',exact:true}).click();
  await settings.getByRole('tab',{name:/^Ý tưởng mới/}).waitFor();
  const scene={seconds:2,description:'Miu quay đầu',character_ids:[],audio:'',asset:'fixture-image'};
  const blockingShot='1'.repeat(32);
  draftFixture={...draftFixture,status:'STORYBOARD_REVIEW',stage:'STORYBOARD',worker_active:false,
    storyboard_version:1,storyboard_sha:'a'.repeat(64),
    editor_constraints:{layout_editable:true,duration_editable:true,min_scenes:3,max_scenes:6,duration:{min:4,max:60}},
    brief:{...draftFixture.brief,idea:'Miu tìm đường về nhà.\n'.repeat(450)},
    duration_plan:{estimated_duration_seconds:6,recommended_shot_count:3,duration_reasoning:'Ba hành động chính.'},
    cast:{[storyboardCast.id]:storyboardCast},
    character_reference:{mode:'angle',character_id:storyboardCast.id,revision:3,images:[leftReference]},
    board:{title:'Ý tưởng mới',scenes:[{...scene,shot_id:blockingShot,character_ids:[storyboardCast.id],reference_image:leftReference,
      image_prompt:'Left profile of Miu',motion_prompt:'Miu turns its head'},scene,scene]}};
  await settings.route('**/api/film/drafts/*/storyboard-edit',route=>{
    const change=route.request().postDataJSON();
    if(change.caption==='Bắp nghe tiếng snack'){
      draftFixture={...draftFixture,storyboard_version:3,storyboard_sha:'4'.repeat(64)};
      return route.fulfill({status:409,json:{error:'storyboard_revision_conflict',message:'Storyboard đã thay đổi.'}});
    }
    if(change.index!==0||change.reference_override!=='left'||change.action_check!==actionCheck||change.sha256!==draftFixture.storyboard_sha)
      throw new Error('Shot editor did not submit the selected view and exact storyboard SHA');
    draftFixture={...draftFixture,storyboard_version:2,storyboard_sha:'2'.repeat(64),
      board:{...draftFixture.board,scenes:[{...draftFixture.board.scenes[0],reference_override:'left',action_check:actionCheck},scene,scene]}};
    return route.fulfill({json:draftFixture});
  });
  await settings.route('**/api/film/drafts/*/storyboard-blocking',route=>{
    const change=route.request().postDataJSON();
    if(change.sha256!==draftFixture.storyboard_sha||change.shot_ids.join(',')!==blockingShot||
      change.cells['middle-center']!=='Chân ghế'||change.cells['near-right']!=='Điện thoại xanh')
      throw new Error('Set map did not lock exact storyboard, shot and coordinates');
    draftFixture={...draftFixture,storyboard_version:3,storyboard_sha:'3'.repeat(64),
      board:{...draftFixture.board,scenes:[{...draftFixture.board.scenes[0],blocking_map:change.cells},scene,scene]}};
    return route.fulfill({json:draftFixture});
  });
  await settings.route('**/api/film/drafts/*/storyboard-approve',route=>{
    const {sha256}=route.request().postDataJSON();
    if(sha256!==draftFixture.storyboard_sha)throw new Error('Approval did not use exact storyboard SHA');
    const first=draftFixture.board.scenes[0];
    draftFixture={...draftFixture,status:'IMAGE_REVIEW',stage:'IMAGES',worker_active:false,
      image_review_sha:'b'.repeat(64),image_review_shots:[0,1,2],board:{...draftFixture.board,
        scenes:[{...first,image_origin:{model:'fixture-image-v1',provider:'agnes',sha256:first.asset}},...draftFixture.board.scenes.slice(1)]}};
    return route.fulfill({json:draftFixture});
  });
  let imageApprovalPosts=0, localStillPosts=0, stillIdentityPosts=0;
  const ownerPhoto=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL4sAAAAASUVORK5CYII=','base64');
  await settings.route('**/api/film/drafts/*/scene-0?*',route=>route.fulfill({contentType:'image/png',body:ownerPhoto}));
  await settings.route('**/api/film/drafts/*/still-identity-review',route=>{
    const body=route.request().postDataJSON();
    if(body.index!==0||body.sha256!==draftFixture.image_review_sha||body.allow_cloud!==true)
      throw new Error('Identity review was not bound to exact still receipt and explicit cloud consent');
    stillIdentityPosts++;
    const candidate=draftFixture.board.scenes[0];
    draftFixture={...draftFixture,still_identity_reviews:{[candidate.shot_id]:{
      image_review_sha:draftFixture.image_review_sha,asset_sha:candidate.asset,verdict:'FAIL',
      summary:'Sai loài trong ảnh mẫu',issues:['Mẫu mô phỏng sai loài'],repair_hint:'Đối chiếu lại ảnh',model_id:'fixture-vision',
    }}};
    return route.fulfill({json:draftFixture});
  });
  await settings.route('**/api/film/drafts/*/images-replace',route=>{
    const body=route.request().postDataJSON();
    if(body.index!==0||body.sha256!==draftFixture.image_review_sha||body.data_base64!==ownerPhoto.toString('base64'))
      throw new Error('Photo replacement is not bound to the exact shot and old source set');
    localStillPosts++;
    const first=draftFixture.board.scenes[0];
    draftFixture={...draftFixture,image_review_sha:'c'.repeat(64),board:{...draftFixture.board,
      scenes:[{...first,asset:'owner-image-fixture',owner_image_sha:'owner-image-fixture'},...draftFixture.board.scenes.slice(1)]}};
    return route.fulfill({json:draftFixture});
  });
  await settings.route('**/api/film/drafts/*/images-approve',route=>{
    const {sha256}=route.request().postDataJSON();
    if(sha256!==draftFixture.image_review_sha)throw new Error('Approval did not use exact image review SHA');
    imageApprovalPosts++;
    draftFixture={...draftFixture,status:'RUNNING',stage:'MOTION',worker_active:true,
      board:{title:'Ý tưởng mới',scenes:[{...scene,motion_sha:'fixture-clip'},scene,scene]},
      activity:{operation:'motion',provider:'comfyui',model:'fixture-ltx',scene:2}};
    return route.fulfill({json:draftFixture});
  });
  await settings.locator('.studio-drafts-list').getByRole('button',{name:'Làm mới',exact:false}).click();
  await draftProgress.locator('.production-header').getByText('Storyboard chờ duyệt',{exact:true}).waitFor();
  async function checkDraftIconsAligned(row, labels){
    const bounds=await row.evaluate((element,names)=>names.map(name=>{
      const button=[...element.querySelectorAll('button')].find(item=>item.getAttribute('aria-label')===name);
      if(!button)throw new Error('Missing draft action: '+name);
      const svg=button.querySelector('svg');
      const paths=[...svg.querySelectorAll('path')];
      const glyph=paths[0].getBoundingClientRect();
      const viewport=svg.getBoundingClientRect();
      const intact=paths.every(path=>{
        const rect=path.getBoundingClientRect();
        return rect.width>0&&rect.height>0&&rect.left>=viewport.left-.1&&rect.right<=viewport.right+.1&&
          rect.top>=viewport.top-.1&&rect.bottom<=viewport.bottom+.1&&getComputedStyle(path).fill!=='none';
      });
      const box=button.getBoundingClientRect();
      return {middle:glyph.top+glyph.height/2,height:glyph.height,intact,buttonTop:box.top,
        iconTop:button.querySelector('.ant-btn-icon').getBoundingClientRect().top};
    }),labels);
    if(bounds.some(glyph=>!glyph.intact)||Math.abs(bounds[0].middle-bounds[1].middle)>0.75||
      Math.abs(bounds[0].height-bounds[1].height)>1.1)
      throw new Error(`Draft icons differ in alignment or visible height: ${JSON.stringify(bounds)}`);
  }
  await checkDraftIconsAligned(settings.getByRole('tab',{name:/^Ý tưởng mới/}),['Xem storyboard','Xóa bản nháp']);
  const activeStage=settings.getByRole('region',{name:'Bàn dựng',exact:true});
  const storyboardPhase=activeStage.getByRole('list',{name:'Các bước sản xuất'});
  if(!(await storyboardPhase.locator('[aria-current="step"]').textContent()).includes('Storyboard'))
    throw new Error('Stage did not reflect the current draft storyboard');
  await activeStage.getByRole('button',{name:'Mở storyboard',exact:true}).click();
  const storyboardDialog=settings.getByRole('dialog',{name:'Ý tưởng mới'});
  await storyboardDialog.getByText('Ảnh tham chiếu cho shot · Nghiêng trái',{exact:true}).waitFor();
  const anglePreview=storyboardDialog.getByRole('img',{name:'Ảnh tham chiếu: Nghiêng trái',exact:true});
  if(!(await anglePreview.getAttribute('src')).endsWith('/references/3/left'))
    throw new Error('Storyboard preview did not use the pinned reference revision and role');
  await storyboardDialog.getByRole('button',{name:'Xem sau',exact:true}).click();
  await storyboardDialog.waitFor({state:'hidden'});
  const normalStoryboard=draftFixture;
  const storyboardViewport=settings.viewportSize();
  draftFixture={...normalStoryboard,deferred_media_binding:true,
    production_plan:{method:'hybrid',motion_ref:'fixture-cloud',reason:'Mô tả tuyến dùng ảnh tham chiếu đã khóa. '.repeat(12),max_cloud_seconds:30},
    film_subjects:[{id:'fixture_prop',kind:'prop',name:'Túi snack xanh',version:1,
      appearance:'Màu xanh, đặt ở mép phải khung. '.repeat(24),relationships:[]}]};
  await settings.setViewportSize({width:320,height:568});
  const refreshStoryboard=settings.locator('.studio-drafts-list').getByRole('button',{name:'Làm mới',exact:false});
  await Promise.all([settings.waitForResponse(response=>new URL(response.url()).pathname==='/api/film/drafts'),refreshStoryboard.click()]);
  await activeStage.getByRole('button',{name:'Mở storyboard',exact:true}).click();
  await storyboardDialog.getByText('Storyboard chưa khóa model media',{exact:true}).waitFor();
  await storyboardDialog.getByText('Đạo cụ và bối cảnh đã khóa · 1',{exact:true}).click();
  await storyboardDialog.getByRole('button',{name:'Sửa cảnh',exact:true}).click({trial:true});
  const modalBox=await storyboardDialog.locator('.ant-modal-body').evaluate(body=>{
    const detail=body.querySelector('.storyboard-detail').getBoundingClientRect();
    const footer=body.parentElement.querySelector('.ant-modal-footer').getBoundingClientRect();
    return {scroll:body.scrollTop,overflows:body.scrollWidth>body.clientWidth+1,
      detailHeight:detail.height,footerVisible:footer.bottom<=window.innerHeight+1&&footer.top>=0};
  });
  if(modalBox.scroll<=0||modalBox.overflows||modalBox.detailHeight<=100||!modalBox.footerVisible)
    throw new Error('Compact storyboard lost its scenes or fixed footer: '+JSON.stringify(modalBox));
  await storyboardDialog.getByRole('button',{name:'Xem sau',exact:true}).click();
  await storyboardDialog.waitFor({state:'hidden'});
  draftFixture=normalStoryboard;
  if(storyboardViewport)await settings.setViewportSize(storyboardViewport);
  await Promise.all([settings.waitForResponse(response=>new URL(response.url()).pathname==='/api/film/drafts'),refreshStoryboard.click()]);
  const queuedScript='Kịch bản mới đang soạn ngoài trình chỉnh sửa cảnh.';
  await starterInput.fill(queuedScript);
  await activeStage.getByRole('button',{name:'Mở storyboard',exact:true}).click();
  await storyboardDialog.getByText('Đạo cụ và bối cảnh đã khóa · 1',{exact:true}).waitFor({state:'hidden'});
  const angleEditorViewport=settings.viewportSize();
  await settings.setViewportSize({width:320,height:568});
  await storyboardDialog.getByRole('button',{name:'Sửa cảnh',exact:true}).click();
  const angleEditor=settings.getByRole('dialog',{name:'Sửa cảnh 1',exact:true});
  const editorSave=angleEditor.getByRole('button',{name:'Lưu cảnh',exact:true});
  const editorCancel=angleEditor.getByRole('button',{name:'Hủy',exact:true});
  async function assertShotEditorLayout(width,height){
    await settings.setViewportSize({width,height});
    await angleEditor.waitFor();
    const measurements=await editorSave.evaluate(button=>{
      const dialog=button.closest('[role="dialog"]');
      const body=dialog.querySelector('.ant-modal-body');
      const rect=button.getBoundingClientRect();
      const layout=dialog.getBoundingClientRect();
      return {rectTop:rect.top,rectBottom:rect.bottom,right:rect.right,layoutBottom:layout.bottom,
        vertical:body.scrollHeight>body.clientHeight,overflows:body.scrollWidth>body.clientWidth+1};
    });
    if(measurements.rectTop<0||measurements.rectBottom>height||measurements.right>width||
        measurements.layoutBottom>height+1||!measurements.vertical||measurements.overflows)
      throw new Error('Shot editor at '+width+'×'+height+' hides save, loses scrolling or overflows: '+JSON.stringify(measurements));
    if(!await editorCancel.evaluate(button=>{const rect=button.getBoundingClientRect();return rect.top>=0&&rect.bottom<=window.innerHeight;}))throw new Error('Shot editor hides the cancel action');
  }
  await assertShotEditorLayout(320,568);
  await assertShotEditorLayout(667,375);
  await assertShotEditorLayout(320,568);
  const shotReferenceSelect=angleEditor.getByRole('combobox',{name:'Ảnh tham chiếu cho shot',exact:true});
  await shotReferenceSelect.selectOption({label:'Nghiêng trái'});
  const actionField=angleEditor.getByRole('textbox',{name:'Dấu hiệu kiểm cảnh',exact:true});
  await actionField.click();
  await settings.keyboard.insertText(actionCheck);
  await assertShotEditorLayout(667,375);
  if(await actionField.inputValue()!==actionCheck||!await actionField.evaluate(el=>document.activeElement===el))
    throw new Error('Resizing short shot editor lost focused Vietnamese text');
  await assertShotEditorLayout(320,568);
  await settings.keyboard.press('Escape');
  const discardShot=settings.getByRole('dialog',{name:'Bỏ thay đổi chưa lưu?',exact:true});
  await discardShot.getByRole('button',{name:'Tiếp tục chỉnh sửa',exact:true}).click();
  await discardShot.waitFor({state:'hidden'});
  if(await angleEditor.getByRole('textbox',{name:'Dấu hiệu kiểm cảnh',exact:true}).inputValue()!==actionCheck)
    throw new Error('Continuing editing lost the unsaved shot text');
  await angleEditor.getByRole('button',{name:'Lưu cảnh',exact:true}).click();
  await angleEditor.waitFor({state:'hidden'});
  await storyboardDialog.getByText('Đã chọn thủ công',{exact:true}).waitFor();
  await storyboardDialog.getByText(actionCheck,{exact:true}).waitFor();
  await storyboardDialog.getByRole('button',{name:'Sửa cảnh',exact:true}).click();
  const conflictCaption=angleEditor.getByRole('textbox',{name:'Phụ đề của cảnh',exact:true});
  await conflictCaption.fill('Bắp nghe tiếng snack');
  await angleEditor.getByRole('button',{name:'Lưu cảnh',exact:true}).click();
  const recoveryLink=angleEditor.getByRole('link',{name:'Tải phần chưa lưu',exact:true});
  await recoveryLink.waitFor();
  await settings.waitForFunction(()=>{
    const active=document.activeElement;
    return active?.contains(document.querySelector('[download="canh-1-chua-luu.txt"]'))&&
      active.getBoundingClientRect().top>=0&&active.getBoundingClientRect().bottom<=window.innerHeight;
  },{},{timeout:5000});
  const recovery=decodeURIComponent((await recoveryLink.getAttribute('href')).split(',')[1]);
  if(recovery!=='Phụ đề:\nBắp nghe tiếng snack'||!(await recoveryLink.getAttribute('download')).endsWith('.txt')||
      await conflictCaption.inputValue()!=='Bắp nghe tiếng snack'||await angleEditor.getByRole('button',{name:'Lưu cảnh'}).isEnabled())
    throw new Error('A stale storyboard must preserve modified text, make it exportable and block resubmission');
  await angleEditor.locator('.ant-modal-close').click();
  await settings.getByRole('dialog',{name:'Bỏ thay đổi chưa lưu?',exact:true})
    .getByRole('button',{name:'Bỏ thay đổi',exact:true}).click();
  await angleEditor.waitFor({state:'hidden'});
  if(angleEditorViewport)await settings.setViewportSize(angleEditorViewport);
  if(await starterInput.inputValue()!==queuedScript)
    throw new Error('Editing a shot changed the unsaved script in the composer');
  const desktopSize=settings.viewportSize();
  await settings.setViewportSize({width:390,height:844});
  await storyboardDialog.getByRole('button',{name:'Sửa sơ đồ bối cảnh',exact:true}).click();
  const setMap=settings.getByRole('dialog',{name:'Sơ đồ bối cảnh',exact:true});
  await setMap.getByRole('textbox',{name:'Giữa · Giữa',exact:true}).fill('Chân ghế');
  await setMap.getByRole('textbox',{name:'Gần · Phải',exact:true}).fill('Điện thoại xanh');
  await setMap.locator('.ant-modal-footer').getByRole('button',{name:'Đóng',exact:true}).click();
  const discardMap=settings.getByRole('dialog',{name:'Bỏ thay đổi chưa lưu?',exact:true});
  await discardMap.getByRole('button',{name:'Tiếp tục chỉnh sửa',exact:true}).click();
  await discardMap.waitFor({state:'hidden'});
  if(await setMap.getByRole('textbox',{name:'Gần · Phải',exact:true}).inputValue()!=='Điện thoại xanh')
    throw new Error('Continuing editing lost the unsaved blocking map');
  if(await setMap.evaluate(node=>node.scrollWidth>node.clientWidth+1))
    throw new Error('Set map overflows mobile');
  await setMap.getByRole('button',{name:'Lưu cho shot đã chọn',exact:true}).click();
  await setMap.waitFor({state:'hidden'});
  const mapSummary=storyboardDialog.getByText('Sơ đồ bối cảnh đã khóa',{exact:true});
  await mapSummary.click();
  await storyboardDialog.getByText('Chân ghế',{exact:true}).waitFor();
  await mapSummary.click();
  if(desktopSize)await settings.setViewportSize(desktopSize);
  await storyboardDialog.getByText('Nội dung & phiên bản',{exact:true}).click({trial:true});
  const storyboardHeight=()=>storyboardDialog.locator('.ant-modal-container').evaluate(panel=>panel.offsetHeight);
  const sceneHeight=await storyboardHeight();
  const beforeAudioKeyboard=settings.viewportSize();
  const audioShortcut=storyboardDialog.getByRole('button',{name:'Kiểm tra âm thanh',exact:true});
  const audioHeading=storyboardDialog.getByRole('heading',{name:'Âm thanh',exact:true});
  const modes=storyboardDialog.getByRole('radiogroup',{name:'Chế độ xem storyboard',exact:true});
  const scenesMode=modes.getByRole('radio',{name:'Các cảnh',exact:true});
  const sourceMode=modes.getByRole('radio',{name:'Nội dung & phiên bản',exact:true});
  for(const [width,height] of [[320,568],[1280,800]]){
    await settings.setViewportSize({width,height});
    await audioShortcut.focus();
    await settings.keyboard.press('Enter');
    await audioHeading.waitFor();
    const revealed=await audioHeading.evaluate(heading=>{
      const rect=heading.getBoundingClientRect();
      const source=heading.closest('.storyboard-source').getBoundingClientRect();
      const body=heading.closest('.ant-modal-body').getBoundingClientRect();
      return document.activeElement===heading&&rect.top>=Math.max(0,source.top,body.top)-1&&
        rect.bottom<=Math.min(window.innerHeight,source.bottom,body.bottom)+1;
    });
    if(!revealed)throw new Error('Keyboard audio shortcut did not reveal/focus the heading at '+width+'×'+height);
    await settings.keyboard.press('Tab');
    if(!await storyboardDialog.getByText('Thêm hiệu ứng WAV không dùng AI',{exact:true}).evaluate(
      summary=>document.activeElement===summary))
      throw new Error('Tab after the audio jump did not continue in the audio controls');
    await scenesMode.focus();
    await settings.keyboard.press('Space');
    await audioShortcut.waitFor();
    await sourceMode.focus();
    await settings.keyboard.press('Space');
    await audioHeading.waitFor();
    if(!await modes.evaluate(tabs=>tabs.contains(document.activeElement)))
      throw new Error('Manual source-mode selection unexpectedly moved keyboard focus');
    await scenesMode.focus();
    await settings.keyboard.press('Space');
    await audioShortcut.waitFor();
  }
  if(beforeAudioKeyboard)await settings.setViewportSize(beforeAudioKeyboard);
  await audioShortcut.click();
  await storyboardDialog.getByRole('button',{name:'AI lập kế hoạch âm thanh',exact:true}).waitFor();
  if(!await storyboardDialog.getByRole('button',{name:'AI lập kế hoạch âm thanh',exact:true}).isEnabled())
    throw new Error('Effects-only audio planning should be available without a voice engine');
  await storyboardDialog.getByText('Ba hành động chính.',{exact:true}).waitFor();
  const sourceHeight=await storyboardHeight();
  const [sourceContent,sourceViewport]=await storyboardDialog.getByRole('region',{name:'Nội dung video và phiên bản'})
    .evaluate(panel=>[panel.scrollHeight,panel.clientHeight]);
  if(sceneHeight!==sourceHeight||sourceContent<=sourceViewport)
    throw new Error(`Storyboard heights: scenes ${sceneHeight}, source ${sourceHeight}, scroll ${sourceContent}/${sourceViewport}`);
  await storyboardDialog.getByRole('button',{name:'Cập nhật thời lượng',exact:true}).waitFor();
  const durationField=storyboardDialog.getByRole('spinbutton',{name:'Thời lượng storyboard'});
  if(await durationField.getAttribute('aria-valuemax')!=='60')
    throw new Error('Storyboard duration does not expose the 60-second limit');
  await durationField.locator('..').locator('.ant-input-number-actions').waitFor();
  await durationField.hover();
  if(!await durationField.evaluate(input=>{
    const field=input.closest('.dashboard-number-field');
    const suffix=field.querySelector('.ant-input-number-suffix').getBoundingClientRect();
    const actions=field.querySelector('.ant-input-number-actions').getBoundingClientRect();
    return input.getBoundingClientRect().right<=suffix.left&&suffix.right<=actions.left&&actions.width>20;
  }))throw new Error('Storyboard number, unit and controls overlap on hover');
  await storyboardDialog.getByText('Các cảnh',{exact:true}).click();
  let shotImageAttempts=0;
  await settings.route('**/api/film/drafts/*/scene-1?*',route=>{
    if(++shotImageAttempts===1)return route.fulfill({status:404});
    return route.fulfill({contentType:'image/svg+xml',body:
      '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360"><rect width="640" height="360" rx="12" fill="#31234c"/><circle cx="480" cy="65" r="55" fill="#ffc594"/><path d="M0 277L185 128L345 257L482 139L640 268V360H0Z" fill="#7854a0"/><path d="M0 315L255 200L415 307L640 204V360H0Z" fill="#4c386f"/><text x="24" y="328" fill="#f5e6ff" font-family="sans-serif" font-size="20">FRAME MẪU</text></svg>'});
  });
  await storyboardDialog.getByRole('button',{name:/Cảnh 02/}).click();
  await storyboardDialog.getByRole('heading',{name:'Cảnh 2',exact:true}).waitFor();
  await storyboardDialog.getByText('Ảnh cảnh 2: chưa tải được.',{exact:true}).waitFor();
  await Promise.all([
    settings.waitForResponse(response=>response.ok()&&/\/scene-1\?.*retry=/.test(response.url())),
    storyboardDialog.getByRole('button',{name:'Tải lại ảnh',exact:true}).click(),
  ]);
  const sceneImage=storyboardDialog.getByRole('img',{name:'Ảnh cảnh 2',exact:true});
  await sceneImage.scrollIntoViewIfNeeded();
  await settings.waitForFunction(()=>Array.from(document.querySelectorAll('img[alt="Ảnh cảnh 2"]'))
    .some(img=>img.currentSrc.includes('retry=')&&img.complete&&img.naturalWidth===640));
  if(shotImageAttempts!==2)throw new Error('Storyboard must retry the failed keyframe once, only on request');
  const reviewViewport=settings.viewportSize();
  if(process.env.AGENTFORGE_STORYBOARD_SCREENSHOT){
    await settings.setViewportSize({width:1440,height:1000});
    await storyboardDialog.screenshot({path:process.env.AGENTFORGE_STORYBOARD_SCREENSHOT});
  }
  await settings.setViewportSize({width:390,height:844});
  if(await storyboardDialog.evaluate(node=>{
    const rect=node.getBoundingClientRect();
    return node.scrollWidth>node.clientWidth+1||rect.left<0||rect.right>window.innerWidth+1;
  }))
    throw new Error('Storyboard review overflows mobile');
  if(reviewViewport)await settings.setViewportSize(reviewViewport);
  await storyboardDialog.getByRole('button',{name:'Duyệt và bắt đầu sản xuất',exact:true}).click();
  const silentConfirm=settings.getByRole('dialog',{name:'Sản xuất khi chưa có track âm thanh?',exact:true});
  await silentConfirm.getByRole('button',{name:'Quay lại',exact:true}).click();
  await storyboardDialog.getByRole('button',{name:'Duyệt và bắt đầu sản xuất',exact:true}).click();
  await silentConfirm.getByRole('button',{name:'Vẫn sản xuất',exact:true}).click();
  await storyboardDialog.waitFor({state:'hidden'});
  await activeStage.getByText('Ảnh nguồn chờ duyệt',{exact:true}).waitFor();
  await activeStage.getByRole('button',{name:'Xem ảnh nguồn',exact:true}).click();
  await storyboardDialog.getByText('Kiểm tra ảnh nguồn trước khi tạo chuyển động',{exact:true}).waitFor();
  const imageComparison=storyboardDialog.getByRole('region',{name:'So sánh ảnh tham chiếu và ảnh nguồn',exact:true});
  const comparisonRef=imageComparison.getByRole('img',{name:'Ảnh tham chiếu: Nghiêng trái',exact:true});
  const comparisonStill=imageComparison.getByRole('img',{name:'Ảnh cảnh 1',exact:true});
  const expectedRef='/api/characters/'+storyboardCast.id+'/references/3/left';
  const expectedStill='/api/film/drafts/'+draftFixture.id+'/scene-0?v=';
  if(await comparisonRef.getAttribute('src')!==expectedRef||
     await comparisonStill.getAttribute('src')!==expectedStill+draftFixture.board.scenes[0].asset||
     await imageComparison.getByRole('img').count()!==2||localStillPosts||imageApprovalPosts)
    throw new Error('Image review did not compare exactly the pinned angle and candidate without writing');
  const identityButton=storyboardDialog.getByRole('button',{name:'AI đối chiếu ảnh nguồn',exact:true});
  await identityButton.click();
  const identityConfirm=settings.getByRole('dialog',{name:'AI đối chiếu ảnh nguồn cảnh 1?',exact:true});
  await identityConfirm.getByRole('button',{name:'Hủy',exact:true}).click();
  if(stillIdentityPosts)throw new Error('Cancelled identity review submitted images');
  await identityButton.click();
  await identityConfirm.getByRole('button',{name:'Đối chiếu bằng AI',exact:true}).click();
  const identityReport=storyboardDialog.getByText('AI đối chiếu ảnh nguồn · Có sai khác',{exact:true});
  await identityReport.waitFor();
  if(stillIdentityPosts!==1||imageApprovalPosts)throw new Error('Identity review should not dispatch motion');
  await storyboardDialog.getByRole('button',{name:'Tạo lại ảnh',exact:true}).waitFor();
  await storyboardDialog.getByText('Chi tiết AI',{exact:true}).click();
  await storyboardDialog.getByText('fixture-image-v1',{exact:true}).waitFor();
  const uploadViewport=settings.viewportSize();
  await settings.setViewportSize({width:320,height:568});
  await storyboardDialog.getByRole('button',{name:'Dùng ảnh từ máy',exact:true}).click();
  const photoDialog=settings.getByRole('dialog',{name:'Dùng ảnh từ máy · Cảnh 1',exact:true});
  await photoDialog.getByLabel('Chọn ảnh nguồn từ máy',{exact:true}).setInputFiles({name:'fixture.png',mimeType:'image/png',buffer:ownerPhoto});
  await photoDialog.getByRole('img',{name:'Ảnh từ máy trước khi chuẩn hóa'}).waitFor();
  if(await photoDialog.evaluate(node=>node.scrollWidth>node.clientWidth+1))
    throw new Error('The shot photo picker must fit a compact viewport');
  if(localStillPosts||imageApprovalPosts)throw new Error('Choosing a still must neither save it nor dispatch motion');
  await photoDialog.getByRole('button',{name:'Thay ảnh nguồn',exact:true}).click();
  await photoDialog.waitFor({state:'hidden'});
  if(uploadViewport)await settings.setViewportSize(uploadViewport);
  await imageComparison.getByText('Ảnh do bạn chọn',{exact:true}).waitFor();
  await identityReport.waitFor({state:'hidden'});
  if(await comparisonRef.getAttribute('src')!==expectedRef||
     await comparisonStill.getAttribute('src')!==expectedStill+'owner-image-fixture')
    throw new Error('Selecting a local still replaced the pinned comparison reference or left the old still');
  await storyboardDialog.getByText('Ảnh từ máy, không dùng model',{exact:true}).waitFor();
  if(await storyboardDialog.getByText('fixture-image-v1',{exact:true}).count())
    throw new Error('A replaced still must not inherit prior model provenance');
  if(localStillPosts!==1||imageApprovalPosts)throw new Error('Local photo save must not create motion');
  const imageApproval=storyboardDialog.getByRole('button',{name:'Duyệt ảnh và tạo chuyển động',exact:true});
  await imageApproval.click();
  const imageConfirm=settings.getByRole('dialog',{name:'Duyệt bộ ảnh nguồn này?',exact:true});
  await imageConfirm.getByRole('button',{name:'Kiểm tra lại',exact:true}).click();
  if(imageApprovalPosts!==0)throw new Error('Image review cancellation must not dispatch motion');
  await imageApproval.click();
  await imageConfirm.getByRole('button',{name:'Duyệt và tạo chuyển động',exact:true}).click();
  await storyboardDialog.waitFor({state:'hidden'});
  if(imageApprovalPosts!==1)throw new Error('Expected one approval for the verified image checkpoint');
  await draftProgress.getByText('Đang tạo chuyển động cảnh 2/3',{exact:true}).waitFor();
  await draftProgress.getByText('1/3 clip đã xác minh',{exact:true}).waitFor();
  const viewport=settings.viewportSize();
  if(process.env.AGENTFORGE_PROGRESS_SCREENSHOT)
    await draftProgress.screenshot({path:process.env.AGENTFORGE_PROGRESS_SCREENSHOT});
  await settings.setViewportSize({width:390,height:844});
  if(await draftProgress.evaluate(node=>node.scrollWidth>node.clientWidth+1))
    throw new Error('Production progress overflows mobile');
  // Opening a distant image checkpoint must show the selected card, not only its detail.
  const movingBeforePicker=draftFixture;
  const archiveBeforePicker=archivedDrafts;
  archivedDrafts=[...archivedDrafts,{...movingBeforePicker,id:'0'.repeat(32),created_at:'2020-01-01T00:00:00Z',
    updated_at:'2020-01-01T00:00:00Z',status:'RUNNING',worker_active:true}];
  draftFixture={...movingBeforePicker,status:'IMAGE_REVIEW',stage:'IMAGES',worker_active:false,
    updated_at:'2026-12-21T03:00:00Z',
    brief:{...movingBeforePicker.brief,seconds:12},image_review_shots:[5],
    duration_plan:{content_scene_count:6,estimated_duration_seconds:12,duration_reasoning:'Sáu cảnh gốc.'},
    board:{...movingBeforePicker.board,scenes:Array.from({length:6},(_,i)=>({...scene,
      shot_id:String(i+1).repeat(32),content_scene:i+1,content_shot:1,content_shot_count:1}))}};
  await settings.setViewportSize({width:320,height:568});
  const nextPickerRead=()=>settings.waitForResponse(r=>r.request().method()==='GET'&&
    new URL(r.url()).pathname==='/api/film/drafts');
  await Promise.all([nextPickerRead(),refreshStoryboard.click()]);
  await activeStage.getByRole('button',{name:'Xem ảnh nguồn',exact:true}).click();
  await storyboardDialog.getByRole('heading',{name:'Cảnh 06 · Shot 1/1',exact:true}).waitFor();
  const picker=storyboardDialog.getByRole('navigation',{name:'Danh sách cảnh',exact:true});
  const selectionVisible=()=>settings.waitForFunction(()=>{
    const list=document.querySelector('.storyboard-scenes');
    const button=list?.querySelector('button[aria-pressed="true"]');
    if(!button)return false;
    const visible=list.getBoundingClientRect(), active=button.getBoundingClientRect();
    return active.top>=visible.top-1&&active.bottom<=visible.bottom+1;
  },{},{timeout:5000});
  await selectionVisible();
  const pickerClose=storyboardDialog.getByRole('button',{name:'Xem sau',exact:true});
  await pickerClose.focus();
  const pickerBody=storyboardDialog.locator('.ant-modal-body');
  const priorOuterScroll=await pickerBody.evaluate(el=>{el.scrollTop=20;return el.scrollTop;});
  await picker.evaluate(el=>{el.scrollTop=0;}); // The editor deliberately browses earlier scenes.
  await nextPickerRead();
  await settings.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  if(await picker.evaluate(el=>el.scrollTop)>1||
      !await pickerClose.evaluate(el=>el===document.activeElement)||
      await pickerBody.evaluate(el=>el.scrollTop)!==priorOuterScroll)
    throw new Error('Background draft polling snapped the picker, changed modal scroll, or stole focus');
  await settings.setViewportSize({width:321,height:568});
  await selectionVisible();
  if(!await pickerClose.evaluate(el=>el===document.activeElement)||
      await pickerBody.evaluate(el=>el.scrollTop)!==priorOuterScroll)
    throw new Error('Revealing the selection after resize moved focus or scrolled the parent dialog');
  await pickerClose.click();
  await storyboardDialog.waitFor({state:'hidden'});
  archivedDrafts=archiveBeforePicker;
  draftFixture=movingBeforePicker;
  if(viewport)await settings.setViewportSize(viewport);
  draftFixture={...draftFixture,status:'FAILED',stage:'MOTION',worker_active:false,failed_scene:2,
    error:'BigModel từ chối nội dung (1301).',
    board:{...draftFixture.board,scenes:[draftFixture.board.scenes[0],
      {...scene,image_prompt:'Cat beside box',motion_prompt:'Cat sits calmly'},scene]}};
  await settings.locator('.studio-drafts-list').getByRole('button',{name:'Làm mới',exact:false}).click();
  await settings.locator('.draft-row-error').filter({hasText:'BigModel từ chối nội dung (1301).'}).waitFor();
  await settings.getByRole('region',{name:'Bàn dựng',exact:true})
    .getByRole('button',{name:'Xem lỗi tạo video',exact:true}).click();
  await draftProgress.getByRole('button',{name:'Xem chi tiết shot 2',exact:true}).click();
  const failedStoryboard=settings.getByRole('dialog',{name:'Ý tưởng mới'});
  await failedStoryboard.getByRole('heading',{name:'Cảnh 2',exact:true}).waitFor();
  await failedStoryboard.getByText('Shot cần xử lý',{exact:true}).waitFor();
  await failedStoryboard.locator('details[open] p').filter({hasText:'Prompt chuyển động'}).filter({hasText:'Cat sits calmly'}).waitFor({state:'visible'});
  await failedStoryboard.getByRole('button',{name:'Sửa cảnh',exact:true}).click();
  const shotEditor=settings.getByRole('dialog',{name:'Sửa cảnh 2',exact:true});
  await shotEditor.getByText('Sửa riêng shot này',{exact:true}).waitFor();
  if(await shotEditor.getByLabel('Prompt chuyển động',{exact:true}).inputValue()!=='Cat sits calmly')
    throw new Error('Failed shot editor did not receive the selected motion prompt');
  await settings.keyboard.press('Escape');
  await shotEditor.waitFor({state:'hidden'});
  await failedStoryboard.getByRole('button',{name:'Sửa cảnh',exact:true}).click();
  await shotEditor.getByLabel('Prompt chuyển động',{exact:true}).fill('Change that should be discarded');
  await settings.keyboard.press('Escape');
  await settings.getByRole('dialog',{name:'Bỏ thay đổi chưa lưu?',exact:true})
    .getByRole('button',{name:'Bỏ thay đổi',exact:true}).click();
  await shotEditor.waitFor({state:'hidden'});
  await failedStoryboard.getByRole('button',{name:'Sửa cảnh',exact:true}).click();
  if(await shotEditor.getByLabel('Prompt chuyển động',{exact:true}).inputValue()!=='Cat sits calmly')
    throw new Error('Explicitly discarded text must not overwrite the saved prompt');
  await shotEditor.locator('.ant-modal-close').click();
  await shotEditor.waitFor({state:'hidden'});
  await failedStoryboard.locator('.ant-modal-close').click();
  await failedStoryboard.waitFor({state:'hidden'});
  const localCheckpoint='a'.repeat(32);
  const localRecoveryRoute='**/api/film/drafts/*/resume';
  let localRecoveryPosts=0;
  const handleLocalRecovery=route=>{
    localRecoveryPosts++;
    return route.fulfill({json:draftFixture});
  };
  await settings.route(localRecoveryRoute,handleLocalRecovery);
  const localResume=settings.locator('.studio-drafts-list')
    .getByRole('button',{name:'Tiếp tục từ checkpoint',exact:true});
  const refreshDrafts=settings.locator('.studio-drafts-list').getByRole('button',{name:'Làm mới',exact:false});
  draftFixture={...draftFixture,local_motion_recovery:{action:'BLOCKED',motion_job:localCheckpoint},
    board:{...draftFixture.board,scenes:draftFixture.board.scenes.map((shot,i)=>i===1?
      {...shot,motion_job:localCheckpoint,motion_sha:null}:shot)}};
  await refreshDrafts.click();
  await localResume.and(settings.locator(':disabled')).waitFor();
  if(localRecoveryPosts)throw new Error('Blocked local checkpoint dispatched an action');
  draftFixture={...draftFixture,local_motion_recovery:{action:'RETRY_NEW',motion_job:localCheckpoint}};
  await refreshDrafts.click();
  await localResume.click();
  const motionRetryConfirm=settings.getByRole('dialog',{name:'Thử lại shot chuyển động bị lỗi?',exact:true});
  await motionRetryConfirm.getByRole('button',{name:'Để sau',exact:true}).click();
  if(localRecoveryPosts)throw new Error('Local retry cancellation dispatched an action');
  draftFixture={...draftFixture,local_motion_recovery:{action:'RESUME_EXISTING',motion_job:localCheckpoint}};
  await refreshDrafts.click();
  const [recollectResponse]=await Promise.all([
    settings.waitForResponse(response=>response.request().method()==='POST'&&response.url().endsWith('/resume')),
    localResume.click(),
  ]);
  if(JSON.stringify(recollectResponse.request().postDataJSON())!==JSON.stringify({resume_motion_job:localCheckpoint})||
    localRecoveryPosts!==1||await motionRetryConfirm.count())
    throw new Error('Provider-complete local checkpoint did not take the re-collect path');
  await settings.unroute(localRecoveryRoute,handleLocalRecovery);
  delete draftFixture.local_motion_recovery;
  cancelledDraft={...draftFixture,id:'c'.repeat(32),status:'CANCELLED',worker_active:false,board:null,
    brief:{...draftFixture.brief,idea:'Bản nháp đã hủy'}};
  draftFixture={...draftFixture,status:'REVIEW',worker_active:false,error:null,failed_scene:null,
    board:{...draftFixture.board,scenes:draftFixture.board.scenes.map((shot,i)=>({...shot,frames:48,
      ...(i===1?{shot_id:'a'.repeat(32),motion_sha:'b'.repeat(64)}:{})}))},
    brief:{...draftFixture.brief,mode:'motion',ratio:'16:9'},created_at:'2026-06-20T03:00:00Z',video_sha:'fixture-video',receipt_sha:'fixture-receipt',
    draft_output_audio:{video_sha:'fixture-video',track_present:false},subtitle_sha:'fixture-srt'};
  await settings.locator('.studio-drafts-list').getByRole('button',{name:'Làm mới',exact:false}).click();
  await settings.locator('.production-header').getByText('Bản dựng · chờ duyệt nội dung',{exact:true}).waitFor();
  await draftProgress.getByText('100%',{exact:true}).waitFor();
  await settings.locator('.draft-row-meta time[datetime="2026-06-20T03:00:00Z"]').waitFor();
  await settings.getByRole('tab',{name:/^Bản nháp đã hủy/}).waitFor({state:'hidden'});
  const stableMaster=draftFixture;
  const masterBase='/api/film/drafts/'+stableMaster.id;
  const draftPreview=settings.getByRole('dialog',{name:'Ý tưởng mới'});
  const staleMasterReads=[];
  await settings.route('**/api/film/drafts/*/preview*',route=>{
    staleMasterReads.push(new URL(route.request().url()).pathname);
    return route.fulfill({status:404,json:{error:'film_preview_unavailable'}});
  });
  let resumeMasterList;
  holdDraftRead=new Promise(resolve=>{resumeMasterList=resolve;});
  try{
    // A list refresh is in flight while this tab opens the snapshot its row still shows.
    await Promise.all([settings.waitForRequest(r=>new URL(r.url()).pathname==='/api/film/drafts'),
      settings.locator('.studio-drafts-list').getByRole('button',{name:'Làm mới',exact:false}).click()]);
    await settings.getByRole('button',{name:'Xem video',exact:true}).click();
    await draftPreview.getByText('Không phát được MP4',{exact:true}).waitFor();
    await draftPreview.getByText('MP4 không có track âm thanh',{exact:true}).waitFor();
    const masterLink=masterBase+'/preview-fixture-video-fixture-receipt';
    if(!staleMasterReads.length||staleMasterReads.some(path=>path!==masterLink)||
        await draftPreview.getByRole('link',{name:'Tải MP4',exact:true}).getAttribute('href')!==masterLink||
        await draftPreview.getByRole('link',{name:'Tải biên nhận',exact:true}).getAttribute('href')!==masterBase+'/receipt-fixture-receipt'||
        await draftPreview.getByRole('link',{name:'Tải phụ đề SRT riêng',exact:true}).getAttribute('href')!==masterBase+'/captions-fixture-srt-fixture-receipt')
      throw new Error('Master preview and all export links must pin the opened revision');
    for(const name of ['Duyệt bản nháp','Từ chối'])
      if(await draftPreview.getByRole('button',{name,exact:true}).isEnabled())
        throw new Error('A stale/unavailable draft must not offer review actions');

    // A receipt-only revision (such as new sidecar captions) must also close the old review.
    draftFixture={...stableMaster,receipt_sha:'fixture-new-receipt',subtitle_sha:'fixture-new-srt',
      board:{...stableMaster.board,title:'Bản dựng ở tab khác'}};
    resumeMasterList();
    await draftPreview.getByText('Bản dựng đã thay đổi hoặc không còn khả dụng',{exact:true}).waitFor();
    if(await draftPreview.getByRole('link',{name:'Tải MP4',exact:true}).count()||
        await draftPreview.getByRole('button',{name:'Duyệt bản nháp',exact:true}).count()||
        staleMasterReads.some(path=>path!==masterLink))
      throw new Error('A refreshed revision must not replace the open player or export links');
  }finally{
    holdDraftRead=null;
    resumeMasterList();
    draftFixture=stableMaster;
  }
  await settings.keyboard.press('Escape');
  await draftPreview.waitFor({state:'hidden'});
  await settings.unroute('**/api/film/drafts/*/preview*');
  await Promise.all([settings.waitForResponse(r=>new URL(r.url()).pathname==='/api/film/drafts'),
    settings.locator('.studio-drafts-list').getByRole('button',{name:'Làm mới',exact:false}).click()]);
  await settings.getByRole('tab',{name:/^Ý tưởng mới/}).waitFor();
  console.log('Master preview/exports pin one revision; a refreshed revision does not replace open review: PASS');
  // Synthetic red 32x18 VP8 fixture, not a user video. Browser must decode real media.
  const landscapeFixture=Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAIvEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEjTbuMU6uEHFO7a1OsggIZ7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjEuNy4xMDNXQYxMYXZmNjEuNy4xMDNEiYhAX0AAAAAAABZUrmvIrgEAAAAAAAA/14EBc8WIwyfe02zXx76cgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QCe8hq4JCwgSC6gRKagQJVsIRVuYEBElTDZ/tzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYxLjcuMTAzc3PWY8CLY8WIwyfe02zXx75nyKFFo4dFTkNPREVSRIeUTGF2YzYxLjE5LjEwMSBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAwLjEyNTAwMDAwMAAfQ7Z18eeBAKO+gQAAgBADAJ0BKiAAEgAARwiFhYiFhIgCAgJ1qgP4A/oCCFkMvQD+/W7z/+OZNzDE/45t//FhPA4oyP/xUQCjlYEAKgCxAQABEBAAGAAYWC/0AAhwAKOVgQBTALEBAAEQEAAYABhYL/QACHAAHFO7a5G7j7OBALeK94EB8YIBo/CBAw==','base64');
  await settings.route('**/api/film/drafts/*/caption-preview-fixture-srt-fixture-receipt',route=>
    route.fulfill({contentType:'text/vtt',body:'WEBVTT\n\n00:00:00.000 --> 00:00:00.100\nBắp nghe tiếng snack\n'}));
  let cropPreviewLoads=0;
  await settings.route('**/api/film/drafts/*/preview*',route=>{
    cropPreviewLoads++;
    return route.fulfill({contentType:'video/webm',body:landscapeFixture});
  });
  const portraitViewport=settings.viewportSize();
  await settings.setViewportSize({width:320,height:650});
  await settings.getByRole('button',{name:'Xem video',exact:true}).click();
  const draftVideo=draftPreview.locator('video[aria-label="Xem bản nháp MP4"]');
  await settings.waitForFunction(()=>document.querySelector('video[aria-label="Xem bản nháp MP4"]')?.readyState>=2);
  // Media readyState can advance before loadeddata updates React on Edge.
  const approveMaster=draftPreview.getByRole('button',{name:'Duyệt bản nháp',disabled:false});
  await approveMaster.waitFor();
  let localMotionChecks=0;
  const motionCheckRoute='**/api/film/drafts/*/motion-check';
  await settings.route(motionCheckRoute,route=>{
    const body=route.request().postDataJSON();
    if(body.ack!=='CHECK_LOCAL_MOTION'||body.video_sha!==stableMaster.video_sha||
       body.receipt_sha!==stableMaster.receipt_sha)
      throw new Error('Local motion diagnostic did not pin the viewed MP4 and receipt');
    localMotionChecks++;
    return route.fulfill({json:{scope:'LOW_CHANGE_ADVISORY',video_sha:localMotionChecks===1?'stale':body.video_sha,receipt_sha:body.receipt_sha,
      fps:24,frames:144,noise_db:-40,minimum_seconds:.7,ranges:[{start_frame:96,end_frame:123}]}});
  });
  if(localMotionChecks)throw new Error('Opening a preview must not scan motion automatically');
  const localMotion=draftPreview.getByRole('region',{name:'Chuyển động bản dựng'});
  const motionButton=localMotion.getByRole('button',{name:'Đo khoảng hình ít thay đổi',exact:true});
  await motionButton.click();
  await localMotion.getByText('Kết quả không khớp video đang xem.',{exact:true}).waitFor();
  if(await localMotion.getByText('1 khoảng cần xem lại',{exact:true}).count())
    throw new Error('Stale motion diagnostic was shown');
  await localMotion.locator('button[aria-label="Đo khoảng hình ít thay đổi"][aria-busy="false"]').waitFor();
  await motionButton.click();
  await localMotion.getByText('1 khoảng cần xem lại',{exact:true}).waitFor();
  await localMotion.getByText('Thời điểm trên MP4 (1)',{exact:true}).click();
  await localMotion.getByText('4 – 5,125 giây (1,125 giây)',{exact:true}).waitFor();
  if(localMotionChecks!==2||await localMotion.evaluate(node=>node.scrollWidth>node.clientWidth+1))
    throw new Error('Local low-change advice must be explicit and use compact layout');
  await settings.unroute(motionCheckRoute);
  const finalReviewRoute='**/api/film/drafts/*/{approve,reject}';
  const deferDisposition=route=>route.fulfill({status:409,json:{
    error:'storyboard_revision_conflict',message:'Bản dựng đã đổi. Mở lại để duyệt.',
  }});
  await settings.route(finalReviewRoute,deferDisposition);
  await approveMaster.click();
  const confirmMaster=settings.getByRole('dialog',{name:'Xác nhận đã xem bản dựng?',exact:true});
  for(const [action,button] of [
    ['approve',confirmMaster.getByRole('button',{name:'Xác nhận duyệt',exact:true})],
    ['reject',draftPreview.getByRole('button',{name:'Từ chối',exact:true})],
  ]){
    const [review]=await Promise.all([settings.waitForResponse(response=>
      response.request().method()==='POST'&&response.url().endsWith('/'+action)),button.click()]);
    const body=review.request().postDataJSON();
    if(body.sha256!==stableMaster.video_sha||body.receipt_sha!==stableMaster.receipt_sha||Object.keys(body).length!==2)
      throw new Error('Final '+action+' must submit the exact watched video and receipt');
  }
  await settings.unroute(finalReviewRoute,deferDisposition);
  await draftPreview.getByRole('button',{name:'Chỉnh âm thanh',exact:true}).click();
  await draftPreview.getByText('Chỉnh tiếng từ bản dựng hiện tại',{exact:true}).waitFor();
  await draftPreview.getByRole('button',{name:'AI lập kế hoạch âm thanh',exact:true}).waitFor();
  let localCuePosts=0;
  await settings.route('**/api/film/drafts/*/storyboard-audio-local',route=>{
    const data=route.request().postDataJSON();
    if(data.asset!=='snack.wav'||data.index!==0||data.start_frame!==0||data.sha256!==draftFixture.storyboard_sha)
      throw new Error('Local WAV editor must post only the confirmed file, shot and frame to the reviewed storyboard');
    localCuePosts++;
    return route.fulfill({json:draftFixture});
  });
  await draftPreview.getByText('Thêm hiệu ứng WAV không dùng AI',{exact:true}).click();
  await draftPreview.getByRole('textbox',{name:'Tên tệp WAV',exact:true}).fill('snack.wav');
  const waveformSave=draftPreview.getByRole('button',{name:'Thêm hiệu ứng WAV',exact:true});
  if(await waveformSave.isEnabled()){
    await Promise.all([settings.waitForResponse(response=>response.url().endsWith('/storyboard-audio-local')),
      waveformSave.click()]);
  }else{
    throw new Error('A valid WAV and shot with frames should enable attaching a local cue');
  }
  if(localCuePosts!==1)throw new Error('Expected one explicit local cue request');

  if(await draftPreview.locator('video[aria-label="Xem bản nháp MP4"]').count())
    throw new Error('Remix shortcut should replace the preview with the audio form, not stack dialogs');
  await draftPreview.locator('.ant-modal-close').click();
  await draftPreview.waitFor({state:'hidden'});
  await settings.getByRole('button',{name:'Xem video',exact:true}).click();
  await settings.waitForFunction(()=>document.querySelector('video[aria-label="Xem bản nháp MP4"]')?.readyState>=2);

  await settings.waitForFunction(()=>document.querySelector('video[aria-label="Xem bản nháp MP4"]')
    ?.textTracks[0]?.cues?.[0]?.text==='Bắp nghe tiếng snack');
  await draftPreview.getByText('Phụ đề chỉ hiển thị khi xem và tải SRT riêng; không chèn vào MP4.',{exact:true}).waitFor();
  const original=await draftVideo.evaluate(video=>video.currentSrc);
  const beforeCropLoads=cropPreviewLoads;
  const ratePicker=draftPreview.getByRole('combobox',{name:'Tốc độ xem'});
  await ratePicker.selectOption('1.25');
  if(await draftVideo.evaluate(video=>video.playbackRate)!==1.25)
    throw new Error('Preview pace control must change playback only');
  await draftPreview.getByText('Chỉ xem thử nhịp. MP4 không đổi.',{exact:true}).waitFor();
  await ratePicker.selectOption('1');
  if(await draftVideo.evaluate(video=>video.playbackRate)!==1||cropPreviewLoads!==beforeCropLoads)
    throw new Error('Changing preview pace reloaded the media or did not reset');
  await draftPreview.getByText('Mô phỏng cắt 9:16',{exact:true}).click();
  await draftPreview.getByText('Phải',{exact:true}).click();
  await draftPreview.getByText('Chỉ xem thử vùng cắt. Không đổi, không lưu hoặc xuất lại MP4.',{exact:true}).waitFor();
  const crop=await draftVideo.evaluate(video=>{
    const r=video.getBoundingClientRect(), s=getComputedStyle(video);
    return {width:r.width,height:r.height,aligned:s.objectPosition==='100% 50%',cover:s.objectFit==='cover',
      visible:r.left>=0&&r.right<=window.innerWidth+1};
  });
  if(Math.abs(crop.width/crop.height-9/16)>0.02||!crop.aligned||!crop.cover||!crop.visible)
    throw new Error('Mobile portrait crop is not correctly framed: '+JSON.stringify(crop));
  await draftPreview.getByText('Khung gốc',{exact:true}).click();
  if(await draftVideo.evaluate(video=>video.currentSrc)!==original||cropPreviewLoads!==beforeCropLoads)
    throw new Error('Portrait preview must not reload or replace the source clip');
  const exportRoute='/api/film/drafts/'+draftFixture.id+'/portrait';
  const derived=exportRoute+'-fixture-derivative';
  let portraitPosts=0;
  await settings.route('**'+exportRoute,route=>{
    const request=route.request(), data=request.postDataJSON();
    if(request.method()!=='POST'||!request.headers()['x-csrf-token']||data.ack!=='EXPORT_LOCAL_PORTRAIT'
        ||data.video_sha!==draftFixture.video_sha||data.receipt_sha!==draftFixture.receipt_sha
        ||data.framing[0]!=='crop-right'||data.framing[1]!=='pad'||data.burn_captions!==true||data.speed_percent!==125)
      throw new Error('Incorrect portrait export request: '+JSON.stringify({data,method:request.method(),csrf:!!request.headers()['x-csrf-token']}));
    portraitPosts++;
    return route.fulfill({json:{url:derived,source_sha:draftFixture.video_sha,video_sha:'portrait-fixture',burn_captions:true,speed_percent:125,audio_track_present:false}});
  });
  await settings.route('**'+derived,route=>route.fulfill({contentType:'video/webm',body:landscapeFixture}));
  await draftPreview.getByText('Xuất clip dọc 9:16',{exact:true}).click();
  await draftPreview.getByRole('combobox',{name:'Khung dọc cảnh 1',exact:true}).selectOption('crop-right');
  await draftPreview.getByRole('checkbox',{name:'In phụ đề lên bản dọc'}).check();
  const exportPace=draftPreview.getByRole('combobox',{name:'Nhịp bản xuất',exact:true});
  await exportPace.selectOption('125');
  if(portraitPosts)throw new Error('Adjusting crop and pace must not automatically render');
  await draftPreview.getByRole('button',{name:'Tạo bản dọc để xem',exact:true}).click();
  const derivative=draftPreview.getByRole('region',{name:'Bản dọc đã xuất'});
  await settings.waitForFunction(()=>document.querySelector('video[aria-label="Xem bản dọc đã xuất"]')?.readyState>=2);
  if(await derivative.getByRole('link',{name:'Tải MP4'}).getAttribute('href')!==derived
      ||await draftVideo.evaluate(video=>video.currentSrc)!==original||portraitPosts!==1)
    throw new Error('Portrait download must match the playable derivative and keep the master intact');
  await derivative.getByText(/1,25× · Chưa đăng/).waitFor();
  const sound=draftPreview.getByRole('region',{name:'Âm thanh bản dọc',exact:true});
  await sound.getByText('MP4 dọc không có track âm thanh',{exact:true}).waitFor();
  await sound.getByRole('button',{name:'Bổ sung âm thanh bản dựng',exact:true}).waitFor();
  if(await sound.getByRole('button',{name:'Kiểm tra tiếng bản dọc',exact:true}).count())
    throw new Error('Track absence should be shown without another media process');
  await exportPace.selectOption('100');
  await derivative.waitFor({state:'hidden'});
  if(portraitPosts!==1)throw new Error('Returning to original pace must not start another export');
  // A separate five-second source, not the master. Select a later two-second slot.
  const rawWindow=Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAALHEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEjTbuMU6uEHFO7a1OsggKx7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjEuNy4xMDNXQYxMYXZmNjEuNy4xMDNEiYhAs4gAAAAAABZUrmvIrgEAAAAAAAA/14EBc8WIw4yTyih9NKCcgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4Q7msoA4JCwgSC6gRKagQJVsIRVuYEBElTDZ/tzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYxLjcuMTAzc3PWY8CLY8WIw4yTyih9NKBnyKFFo4dFTkNPREVSRIeUTGF2YzYxLjE5LjEwMSBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjA1LjAwMDAwMDAwMAAfQ7Z1QQjngQCjvoEAAIAQAwCdASogABIAAEcIhYWImYSIAgICdaoD+AP6AghZLpBw/v1u8//kb+PnRv/I4//8Sp7jieP//EaAo7CBA+gA8QEABRCsABgM0M+Q25RwQ3sA/u1N3/c3PPwPQDvf/638l/b+S/uA/mH3kACjr4EH0ADRAQAFEKwAGAAqV/QMALXMAP7tTd/3Nzz8D0A73/+t/Jf2/kv7gP5h95AAo6+BC7gA0QEABRCsABgAKlf0DAC1zAD+7U3f9zc8/A9AO9//rfyX9v5L+4D+YfeQAKOvgQ+gANEBAAUQrAAYACpX9AwAtcwA/u1N3/c3PPwPQDvf/638l/b+S/uA/mH3kAAcU7trkbuPs4EAt4r3gQHxggGj8IED','base64');
  const rawPath='/api/film/drafts/'+draftFixture.id+'/motion-1-'+'b'.repeat(64);
  await settings.route('**'+rawPath,route=>route.fulfill({contentType:'video/webm',body:rawWindow}));
  await draftPreview.getByText('Chọn đoạn từ clip nguồn',{exact:true}).click();
  const offsetSlider=draftPreview.getByRole('slider',{name:'Điểm đầu cảnh 2',exact:true});
  await offsetSlider.waitFor();
  if(await offsetSlider.getAttribute('max')!=='72')throw new Error('Start must fit the full two-second slot');
  await offsetSlider.press('End');
  await draftPreview.getByText('Giữ 3 s → 5 s',{exact:true}).waitFor();
  if(portraitPosts!==1||await draftPreview.locator('.source-window-controls').evaluate(node=>node.scrollWidth>node.clientWidth+1))
    throw new Error('Shot selection should be local and fit a 320px screen');
  if(process.env.AGENTFORGE_WINDOW_SCREENSHOT)
    await draftPreview.locator('.studio-source-window').screenshot({path:process.env.AGENTFORGE_WINDOW_SCREENSHOT});
  await settings.unroute('**'+exportRoute);
  const recut=exportRoute+'-window';
  await settings.route('**'+recut,route=>route.fulfill({contentType:'video/webm',body:landscapeFixture}));
  await settings.route('**'+exportRoute,route=>{
    const {source_windows:windows}=route.request().postDataJSON();
    if(windows?.length!==1||windows[0].index!==1||windows[0].start_frame!==72||
      windows[0].motion_sha!=='b'.repeat(64)||windows[0].shot_id!=='a'.repeat(32))
      throw new Error('Recut must pin the precise approved clip with its source offset');
    portraitPosts++;
    return route.fulfill({json:{url:recut,source_sha:draftFixture.video_sha,video_sha:'window-fixture',
      burn_captions:true,source_windows:windows,speed_percent:100,audio_track_present:true}});
  });
  await draftPreview.getByRole('button',{name:'Tạo bản dọc để xem',exact:true}).click();
  await derivative.getByText(/Đã đổi đoạn cảnh 2/).waitFor();
  if(await derivative.getByRole('link',{name:'Tải MP4'}).getAttribute('href')!==recut||
      await draftVideo.evaluate(video=>video.currentSrc)!==original||portraitPosts!==2)
    throw new Error('Shot window replaced the master or exposed the wrong file');
  let soundChecks=0;
  await settings.route('**/api/film/drafts/'+draftFixture.id+'/audio-check',route=>{
    const request=route.request(), data=request.postDataJSON();
    if(request.method()!=='POST'||!request.headers()['x-csrf-token']||data.ack!=='CHECK_LOCAL_SOUND'||
        data.video_sha!=='window-fixture'||data.receipt_sha!==draftFixture.receipt_sha||data.portrait_asset!=='window')
      throw new Error('The sound check must pin the exact derivative (not the master)');
    soundChecks++;
    if(soundChecks===1)return route.fulfill({json:{video_sha:draftFixture.video_sha,status:'SIGNAL',threshold_dbfs:-50}});
    return route.fulfill({json:{video_sha:'window-fixture',status:'BELOW_THRESHOLD',threshold_dbfs:-50}});
  });
  if(soundChecks)throw new Error('Do not launch FFmpeg analysis just by opening the preview');
  const checkSound=sound.getByRole('button',{name:'Kiểm tra tiếng bản dọc',exact:true});
  await checkSound.click();
  await sound.getByText('Kết quả không khớp video đang xem. Hãy kiểm tra lại.',{exact:true}).waitFor();
  await checkSound.click();
  await sound.getByText('Có track nhưng tín hiệu rất nhỏ hoặc im lặng',{exact:true}).waitFor();
  if(soundChecks!==2||await sound.evaluate(node=>node.scrollWidth>node.clientWidth+1))
    throw new Error('The quiet-track warning should be readable at 320px');
  console.log('Exact-file local sound warning and opt-in derivative probe: PASS');
  await draftPreview.getByRole('button',{name:'Về đầu clip',exact:true}).click();
  await derivative.waitFor({state:'hidden'});
  if(await offsetSlider.inputValue()!=='0'||portraitPosts!==2)
    throw new Error('Resetting the source window must not submit an edit');

  await settings.keyboard.press('Escape');
  await draftPreview.waitFor({state:'hidden'});
  // 49 decoded frames at 24fps; a longer audio track makes the container 2.173s.
  // Browser duration alone overstates a 48-frame slot's valid range: 4 vs 1.
  const priorSourceDraft=draftFixture;
  const audioTail=await readFile(new URL('./fixtures/source-window-audio-tail.webm',import.meta.url));
  const audioTailSha=motionFixtureSha(audioTail);
  const audioTailSource='/api/film/drafts/'+draftFixture.id+'/motion-1-'+audioTailSha;
  draftFixture={...draftFixture,motion_plan:{adapter:'agentforge.film.comfy.ltx_i2v.v1',
    output:{fps:24,max_frames:49,resolution:[512,288]}},
    board:{...draftFixture.board,scenes:draftFixture.board.scenes.map((item,i)=>
      i===1?{...item,motion_sha:audioTailSha}:item)}};
  await settings.route('**'+audioTailSource,route=>{
    const range=/^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range??'');
    if(!range)return route.fulfill({contentType:'video/webm',body:audioTail});
    const first=Number(range[1]),last=range[2]?Math.min(Number(range[2]),audioTail.length-1):audioTail.length-1;
    if(first>last)return route.fulfill({status:416,headers:{'Content-Range':'bytes */'+audioTail.length}});
    return route.fulfill({status:206,contentType:'video/webm',body:audioTail.subarray(first,last+1),headers:{
      'Accept-Ranges':'bytes','Content-Range':`bytes ${first}-${last}/${audioTail.length}`,
    }});
  });
  await settings.locator('.studio-drafts-list').getByRole('button',{name:'Làm mới',exact:false}).click();
  await settings.getByRole('button',{name:'Xem video',exact:true}).click();
  await draftPreview.getByText('Xuất clip dọc 9:16',{exact:true}).click();
  await draftPreview.getByText('Chọn đoạn từ clip nguồn',{exact:true}).click();
  await offsetSlider.waitFor();
  const reportedDuration=await draftPreview.getByLabel('Clip nguồn cảnh 2',{exact:true}).evaluate(video=>video.duration);
  if(Math.round(reportedDuration*24)-48!==4||await offsetSlider.getAttribute('max')!=='1')
    throw new Error('Container audio tail must not increase the pinned source frame range');
  await offsetSlider.press('End');
  const insideSelectedFrame=()=>settings.waitForFunction(()=>{
    const player=document.querySelector('video[aria-label="Clip nguồn cảnh 2"]');
    return player?.readyState>=2&&!player.seeking&&player.currentTime>1/24&&player.currentTime<1.5/24;
  });
  await insideSelectedFrame();
  await draftPreview.getByRole('button',{name:'Chọn từ đây',exact:true}).click();
  await insideSelectedFrame();
  if(await offsetSlider.inputValue()!=='1'||portraitPosts!==2)
    throw new Error('Previewing then selecting the same source frame must preserve its ordinal without rendering');
  const sourcePicker=draftPreview.locator('.studio-source-window summary');
  await sourcePicker.click();
  await draftPreview.getByLabel('Clip nguồn cảnh 2',{exact:true}).waitFor({state:'detached'});
  await sourcePicker.click();
  await insideSelectedFrame();
  if(await offsetSlider.inputValue()!=='1')
    throw new Error('Reopening the source picker must restore the selected ordinal and seek inside its frame');
  await draftPreview.getByText(/Mốc xem trước chỉ gần đúng/).waitFor();
  await settings.keyboard.press('Escape');
  await draftPreview.waitFor({state:'hidden'});
  draftFixture=priorSourceDraft;
  if(portraitViewport)await settings.setViewportSize(portraitViewport);
  const authoredParts=['**Cảnh 1 — Phát hiện bướm (0–3 giây)**\nMiu nhìn con bướm.\n',
    '**Cảnh 2 — Theo dấu bướm (3–6 giây)**\nMiu bước qua vườn.'];
  const authoredShots=authoredParts.flatMap((part,i)=>[1,2].map(shot=>({...scene,seconds:1.5,
    content_scene:i+1,content_shot:shot,content_shot_count:2,motion_sha:'verified',
    creative_shot:1,segment:shot,segment_count:2,creative_camera:'Camera cố định',
    script_range:i?[authoredParts[0].length,authoredParts.join('').length]:[0,part.length]})));
  const compareShot='a'.repeat(32),compareVersion='b'.repeat(64);
  archivedDrafts=[
    {...draftFixture,id:'d'.repeat(32),status:'REJECTED',storyboard_version:undefined,
      brief:{...draftFixture.brief,mode:'still'},board:{...draftFixture.board,title:'Bản ảnh tĩnh đã từ chối'}},
    {...draftFixture,id:'e'.repeat(32),status:'APPROVED',storyboard_version:2,
      storyboard_history:[{sha256:compareVersion,storyboard:{version:1,motion_plan:{adapter:'fixture'},
        scenes:[{shot_id:compareShot}]},checkpoints:[{shot_id:compareShot,motion_job:'d'.repeat(32),
          motion_sha:motionFixtureSha(landscapeFixture)}]}],
      board:{...draftFixture.board,title:'Storyboard đã duyệt',scenes:[
        {...draftFixture.board.scenes[0],shot_id:compareShot,motion_sha:motionFixtureSha(rawWindow)},...draftFixture.board.scenes.slice(1)]}},
    {...draftFixture,id:'f'.repeat(32),status:'APPROVED',duration_plan:{content_scene_count:2,
      creative_plan:{scenes:[{creative_shots:[{}]},{creative_shots:[{}]}]}},
      brief:{...draftFixture.brief,idea:authoredParts.join(''),scene_count:4},
      board:{...draftFixture.board,title:'Mèo và bướm - Cảnh 1: Phát hiện bướm',scenes:authoredShots}},
  ];
  await settings.locator('.studio-drafts-list').getByRole('button',{name:'Làm mới',exact:false}).click();
  await settings.getByRole('tab',{name:'Đã kết thúc',exact:true}).click();
  const rejectedRow=settings.getByRole('tab',{name:/^Bản ảnh tĩnh đã từ chối/});
  await rejectedRow.waitFor();
  if(await rejectedRow.getAttribute('aria-expanded')!=='true')await rejectedRow.locator('.draft-row-label').click();
  await draftProgress.getByRole('heading',{name:'Bản ảnh tĩnh đã từ chối',exact:true}).waitFor();
  if(await settings.getByRole('button',{name:/^Sửa cảnh \d/}).count())
    throw new Error('Rejected legacy video shows scene edit controls');
  await settings.getByRole('tab',{name:/^Storyboard đã duyệt/}).getByRole('button',{name:'Xem storyboard'}).click();
  const archivedStoryboard=settings.getByRole('dialog',{name:'Storyboard đã duyệt'});
  await archivedStoryboard.getByRole('heading',{name:'Cảnh 1',exact:true}).waitFor();
  if(await archivedStoryboard.getByRole('button',{name:/^(Sửa cảnh|AI viết lại|Thêm cảnh|Bỏ cảnh)$/}).count())
    throw new Error('Approved storyboard shows editing controls');
  await testPinnedMotionPreview(settings,archivedStoryboard,archivedDrafts[1].id,rawWindow,landscapeFixture);
  await testHistoricalTakeCompare(settings,archivedStoryboard,archivedDrafts[1].id,
    compareVersion,compareShot,rawWindow,landscapeFixture);
  await settings.keyboard.press('Escape');
  await archivedStoryboard.waitFor({state:'hidden'});
  const authoredRow=settings.getByRole('tab',{name:/^Mèo và bướm/});
  await checkDraftIconsAligned(authoredRow,['Xem storyboard','Xem video']);
  if(await authoredRow.getAttribute('aria-expanded')!=='true')await authoredRow.locator('.draft-row-label').click();
  await draftProgress.getByText('2/2 cảnh hoàn thành · 4/4 shot đã xác minh',{exact:true}).waitFor();
  await draftProgress.getByRole('heading',{name:'Cảnh 01 · Phát hiện bướm',exact:true}).waitFor();
  await authoredRow.getByRole('button',{name:'Xem storyboard'}).click();
  const authoredStoryboard=settings.getByRole('dialog',{name:'Mèo và bướm',exact:true});
  await authoredStoryboard.getByRole('heading',{name:'Theo dấu bướm',exact:true}).waitFor();
  await authoredStoryboard.getByRole('button',{name:'Cảnh 02 · Góc 1 · Segment 2/2',exact:true}).waitFor();
  await authoredStoryboard.getByText('Góc máy · Camera cố định',{exact:true}).waitFor();
  const sourceText=authoredStoryboard.locator('.storyboard-original-scene');
  if((await sourceText.innerText()).includes('**')||await sourceText.getByText('Miu nhìn con bướm.',{exact:true}).count()!==1)
    throw new Error('Original authored scene was duplicated or shown without formatting');
  await settings.keyboard.press('Escape');
  await authoredStoryboard.waitFor({state:'hidden'});
  const cancelledTab=settings.getByRole('tab',{name:/^Bản nháp đã hủy/});
  await cancelledTab.waitFor();
  await settings.route('**/api/film/drafts/*/delete',route=>{
    if(!route.request().url().endsWith('/'+cancelledDraft.id+'/delete'))
      throw new Error('Incorrect draft selected for deletion');
    const {id}=cancelledDraft;
    cancelledDraft=null;
    return route.fulfill({json:{id,deleted:true}});
  });
  const deleteButton=settings.getByRole('button',{name:'Xóa bản nháp',exact:true});
  if(await deleteButton.getAttribute('title'))throw new Error('Draft delete still uses a native tooltip');
  await deleteButton.focus();
  await settings.locator('.af-tooltip').getByRole('tooltip').getByText('Xóa bản nháp',{exact:true}).waitFor();
  await deleteButton.click();
  const deleteDialog=settings.getByRole('dialog',{name:'Xóa bản nháp?'});
  await deleteDialog.getByRole('button',{name:'Giữ lại',exact:true}).click();
  await deleteDialog.waitFor({state:'hidden'});
  await cancelledTab.waitFor();
  await settings.getByRole('button',{name:'Xóa bản nháp',exact:true}).click();
  await deleteDialog.getByRole('button',{name:'Xóa bản nháp',exact:true}).click();
  await cancelledTab.waitFor({state:'hidden'});
  const editor=settings.getByLabel('Nội dung video',{exact:true});
  const longScript='Cảnh 1 — Miu ngắm mưa.\n\n'+'Miu đi chậm về phía cửa sổ. 🐱\n\n'.repeat(520);
  await editor.fill(longScript);
  await settings.reload();
  await editor.waitFor();
  if(await editor.inputValue()!==longScript||await editor.count()!==1||await settings.getByRole('radio').count())
    throw new Error('Long Vietnamese script was not restored after refreshing');
  const composer=settings.getByRole('form',{name:'Tạo video mới',exact:true});
  await composer.getByRole('combobox',{name:'Thời lượng',exact:true}).waitFor();
  await composer.getByRole('combobox',{name:'Nhân vật',exact:true}).waitFor();
  await composer.getByText('AI tự xác định',{exact:true}).waitFor();
  await composer.getByText('AI tự chọn nhân vật',{exact:true}).waitFor();
  const advanced=composer.locator('details').filter({hasText:'Tùy chọn nâng cao'});
  if(await advanced.getAttribute('open')!==null)
    throw new Error('Advanced production options should be collapsed by default');
  await advanced.locator('summary').click();
  const routing=advanced.getByRole('combobox',{name:'Điều phối sản xuất',exact:true});
  await routing.press('ArrowDown');
  const listId=await routing.getAttribute('aria-controls');
  if(!listId)throw new Error('Routing combobox is missing its controlled listbox');
  const routeList=settings.locator('[id='+JSON.stringify(listId)+']');
  await routeList.waitFor({state:'visible'});
  const routeOptions=routeList.getByRole('option');
  await routeOptions.filter({hasText:'AI tự chọn model phù hợp'}).waitFor();
  const actualOptions=(await routeOptions.allTextContents()).map(label=>label.trim()).sort();
  const expectedOptions=['Theo model đã phân công','AI tự chọn model phù hợp'].sort();
  if(JSON.stringify(actualOptions)!==JSON.stringify(expectedOptions))
    throw new Error('Unexpected routing choices: '+JSON.stringify(actualOptions));
  if(await composer.getByText('Tối đa giây video cloud',{exact:true}).count())
    throw new Error('Retired cloud duration field still exposed');
  await routing.press('Escape');
  await advanced.locator('summary').click();
  await composer.getByRole('checkbox',{name:'Duyệt ảnh trước khi tạo chuyển động',exact:true}).uncheck();
  await settings.route('**/api/film/drafts/start',route=>{
    const {id,...brief}=route.request().postDataJSON();
    if(brief.idea!==longScript||brief.route_strategy!=='assigned'||Object.keys(brief).sort().join()!=='duration_mode,idea,mode,ratio,route_strategy,scene_count,seconds')
      throw new Error('Studio did not submit the single content field unchanged');
    return route.fulfill({json:{id,brief,status:'QUEUED'}});
  });
  const longSubmit=settings.waitForResponse(r=>r.url().endsWith('/api/film/drafts/start'));
  await settings.getByRole('button',{name:'Tạo storyboard',exact:true}).click();
  await longSubmit;
  await editor.fill('đ'.repeat(20001));
  await settings.locator('button.draft-submit:disabled').waitFor();
  // Fresh checkout starts with zero registered model profiles.
  await settings.goto(policyOrigin+'/dashboard/#/models',{waitUntil:'networkidle'});
  await settings.getByText('Chưa đăng ký model. Chọn Đăng ký model để bắt đầu.',{exact:true}).waitFor();
  const freshHub=await (await settings.request.get(policyOrigin+'/api/model-hub')).json();
  if(freshHub.revision!==0||freshHub.profiles.length!==0)
    throw new Error('Fresh Owner Model Hub must not preload any model');
  await settings.goto(policyOrigin+'/dashboard/#/orchestrator',{waitUntil:'networkidle'});
  await settings.getByRole('heading',{name:'AI điều phối tác vụ',exact:true}).waitFor();
  for(const title of ['Chế độ thực thi','Phân công model',
    'An toàn runtime','Quyền thực thi']){
    await settings.getByText(title,{exact:true}).waitFor();
  }
  if((await settings.request.post(endpoint,postOptions)).status()!==403)
    throw new Error('Orchestrator mutation is accessible without a CSRF token');
  if(await settings.getByRole('combobox',{name:/Model chính/}).count())
    throw new Error('Duplicate model assignment editor in policy screen');
  const savePolicy=settings.locator('.orchestrator-header').getByRole('button',{name:'Lưu cấu hình'});
  const openOptions=settings.locator('.ant-select-dropdown:visible .ant-select-item-option-content');
  const motionModel=settings.getByRole('combobox',{name:'Model cho Tạo chuyển động'});
  await motionModel.click();
  await openOptions.filter({hasText:'Chưa gán'}).waitFor();
  if(await openOptions.filter({hasText:/local_primary|cloud_primary/}).count())
    throw new Error('Video binding offers incompatible text models');
  await motionModel.press('Escape');
  for(const name of ['Model điều phối','Model không khả dụng','Model được phép đề xuất',
    'Tác vụ GPU đồng thời','Lượt gọi API trả phí mỗi ngày','Số lần thử lại tối đa']){
    if(await settings.getByLabel(name,{exact:true}).count())throw new Error('Retired control still visible: '+name);
  }
  const planToggle=settings.getByRole('switch',{name:'Lập kế hoạch',exact:true});
  await planToggle.click();
  await settings.getByText('Có thay đổi chưa lưu',{exact:true}).waitFor();
  if(await settings.getByRole('button',{name:'Đặt lại mặc định'}).isEnabled())
    throw new Error('Policy reset could discard an unsaved draft');
  await planToggle.click();
  await settings.getByText('Không có thay đổi',{exact:true}).waitFor();
  if(await savePolicy.isEnabled())throw new Error('Reverted permission left a false dirty state');
  await planToggle.click();
  if(!await motionModel.isEnabled())throw new Error('Combined policy draft must allow model assignment');
  await settings.setViewportSize({width:1280,height:850});
  const tabs=settings.locator('.af-section-tabs');
  const modelTab=tabs.locator('[data-node-key="models"] [role="tab"]');
  const discardDialog=settings.getByRole('dialog',{name:'Bỏ thay đổi chưa lưu?'});
  await modelTab.click();
  await discardDialog.getByRole('button',{name:'Ở lại chỉnh sửa'}).click();
  await discardDialog.waitFor({state:'hidden'});
  if((await planToggle.getAttribute('aria-checked'))!=='true')throw new Error('Staying on tab discarded the draft');
  await settings.evaluate(()=>{location.hash='#/models';});
  await discardDialog.getByRole('button',{name:'Ở lại chỉnh sửa'}).click();
  await discardDialog.waitFor({state:'hidden'});
  if(!settings.url().endsWith('#/orchestrator')||(await planToggle.getAttribute('aria-checked'))!=='true')
    throw new Error('Hash navigation discarded the draft');
  await modelTab.click();
  await discardDialog.getByRole('button',{name:'Bỏ thay đổi',exact:true}).click();
  await settings.waitForURL('**/#/models');
  await tabs.locator('[data-node-key="orchestrator"] [role="tab"]').click();
  await planToggle.waitFor();
  if((await planToggle.getAttribute('aria-checked'))==='true'||await savePolicy.isEnabled())throw new Error('Discard kept edits');
  await settings.setViewportSize({width:390,height:850});
  await settings.goto(policyOrigin+'/dashboard/#/models');
  await settings.getByRole('button',{name:'Đăng ký model'}).click();
  const registerDialog=settings.getByRole('dialog');
  // OAuth status is an external-account observation, not part of the real SQLite
  // profile registration fixture. Exercise both states without depending on runner credentials.
  let oauthConnected=false;
  let oauthChecks=0, oauthLists=0;
  await settings.route('**/api/model-hub/chatgpt',route=>{
    const body=route.request().postDataJSON();
    if(body.account_ref!=='owner')throw new Error('Unexpected OAuth account');
    if(body.ack==='CHATGPT_STATUS'){
      oauthChecks++;
      return route.fulfill({json:{account_ref:'owner',connected:oauthConnected}});
    }
    if(body.ack==='LIST_CHATGPT_MODELS'&&oauthConnected){
      oauthLists++;
      return route.fulfill({json:{account_ref:'owner',connected:true,models:[{slug:'fixture-gpt',display_name:'Fixture GPT'}]}});
    }
    throw new Error('Unexpected OAuth action in profile registration: '+body.ack);
  });
  await registerDialog.getByText('Cloud',{exact:true}).click();
  await registerDialog.getByText('Kết nối ChatGPT qua OAuth',{exact:true}).waitFor();
  const checkOAuth=registerDialog.getByRole('button',{name:'Kiểm tra',exact:true});
  const recheckOAuth=registerDialog.getByRole('button',{name:'Kiểm tra lại',exact:true});
  const listOAuth=registerDialog.getByRole('button',{name:'Lấy danh sách model',exact:true});
  await checkOAuth.waitFor();
  if(oauthChecks||oauthLists||await listOAuth.count())
    throw new Error('Opening Cloud must not check OAuth or expose the model catalog');
  await checkOAuth.click();
  await registerDialog.getByRole('button',{name:'Liên kết ChatGPT',exact:true}).waitFor();
  if(oauthChecks!==1||oauthLists||await listOAuth.count())
    throw new Error('Disconnected account must not expose the model catalog');
  if(await checkOAuth.count())throw new Error('Initial OAuth check is still visible after disconnected result');
  oauthConnected=true;
  await recheckOAuth.click();
  await registerDialog.getByText('Đã kết nối tài khoản ChatGPT',{exact:true}).waitFor();
  await listOAuth.waitFor();
  if(oauthChecks!==2||oauthLists||await checkOAuth.count()||await recheckOAuth.count())
    throw new Error('Connected OAuth must hide redundant check and not fetch models automatically');
  const catalogResponse=settings.waitForResponse(response=>response.url().endsWith('/api/model-hub/chatgpt')&&
    response.request().method()==='POST'&&response.request().postDataJSON().ack==='LIST_CHATGPT_MODELS');
  await listOAuth.click();
  const catalogReply=await catalogResponse;
  if(!catalogReply.ok())throw new Error('Explicit OAuth catalog request failed: '+catalogReply.status());
  await registerDialog.getByRole('combobox',{name:'Model ChatGPT',exact:true}).waitFor();
  const catalogAction=registerDialog.getByTestId('chatgpt-catalog-action');
  await settings.waitForFunction(()=>{
    const button=document.querySelector('.model-profile-dialog [data-testid="chatgpt-catalog-action"]');
    return button&&!button.disabled&&button.getAttribute('aria-label')==='Cập nhật danh sách model'&&
      !button.classList.contains('ant-btn-loading');
  });
  if(oauthLists!==1||await checkOAuth.count()||await recheckOAuth.count()||await listOAuth.count()||
     (await catalogAction.innerText()).trim()!=='Cập nhật danh sách model')
    throw new Error('Explicit catalog request missing or obsolete OAuth actions remain');
  const cloudAdapter=registerDialog.getByRole('combobox',{name:'Chuẩn kết nối'});
  await cloudAdapter.click();
  const cloudLabels=['ChatGPT','OpenAI API','Anthropic API','LTX Video API','Agnes AI','BigModel (Zhipu AI)','Video Gateway (tùy chọn model)','ElevenLabs API'];
  await settings.waitForFunction(expected=>{
    const combo=document.querySelector('.model-profile-dialog [aria-expanded="true"][role="combobox"]');
    if(!combo)return false;
    const list=document.getElementById(combo.getAttribute('aria-controls'));
    if(!list)return false;
    const labels=Array.from(list.querySelectorAll('[role="option"]'),option=>option.textContent.trim());
    return JSON.stringify(labels)===JSON.stringify(expected);
  },cloudLabels);
  await openOptions.filter({hasText:/^Anthropic API$/}).click();
  await registerDialog.getByLabel('Endpoint Cloud',{exact:true}).waitFor();
  await registerDialog.getByLabel('API key',{exact:true}).waitFor();
  await registerDialog.getByRole('button',{name:'Dùng biến môi trường'}).click();
  await registerDialog.getByLabel('Biến môi trường chứa API key',{exact:true}).waitFor();
  await registerDialog.getByRole('button',{name:'Nhập trực tiếp'}).click();
  if(await registerDialog.getByLabel('Địa chỉ runtime local',{exact:true}).count())
    throw new Error('Cloud registration exposed the local endpoint field');
  await registerDialog.getByText('Local',{exact:true}).click();
  await registerDialog.getByRole('combobox',{name:'Runtime',exact:true}).click();
  await openOptions.filter({hasText:/^ComfyUI$/}).evaluate(option=>option.click());
  await registerDialog.getByLabel('Mã checkpoint',{exact:true}).waitFor();
  const runtimeVariant=registerDialog.getByRole('combobox',{name:'Loại cấu hình runtime',exact:true});
  await runtimeVariant.click();
  await settings.getByRole('option',{name:'Ảnh · Checkpoint API',exact:true}).click();
  await registerDialog.getByLabel('Workflow API JSON',{exact:true}).waitFor();
  await registerDialog.getByLabel('Cạnh ảnh tối đa (px)',{exact:true}).waitFor();
  await runtimeVariant.click();
  await settings.getByRole('option',{name:'Video · Workflow I2V/T2V',exact:true}).click();
  await registerDialog.getByLabel('Workflow video local (I2V/T2V JSON)',{exact:true}).waitFor();
  await registerDialog.getByLabel('Đường dẫn tuyệt đối tới encoder video',{exact:true}).waitFor();
  if(await registerDialog.getByLabel('Workflow API JSON',{exact:true}).count())
    throw new Error('Inactive image configuration fields remain mounted');
  // Give each keyboard validation case a fresh local form rather than reusing the
  // OAuth/catalog, cloud adapter, and workflow-variant transitions above.
  await registerDialog.getByRole('button',{name:'Hủy',exact:true}).click();
  await registerDialog.waitFor({state:'hidden'});
  const modelValidationViewport=settings.viewportSize();
  const validationDialog=settings.getByRole('dialog',{name:/Đăng ký model mới/});
  let invalidProfileRequests=0;
  const recordInvalidProfileRequest=request=>{
    if(request.method()==='POST'&&new URL(request.url()).pathname.startsWith('/api/model-hub/'))
      invalidProfileRequests++;
  };
  settings.on('request',recordInvalidProfileRequest);
  try{
    for(const [width,height] of [[320,568],[1280,800]]){
      await settings.setViewportSize({width,height});
      await settings.getByRole('button',{name:'Đăng ký model'}).click();
      await validationDialog.getByRole('combobox',{name:'Runtime',exact:true}).click();
      await openOptions.filter({hasText:/^ComfyUI$/}).click();
      await validationDialog.getByRole('combobox',{name:'Loại cấu hình runtime',exact:true}).click();
      await settings.getByRole('option',{name:'Video · Workflow I2V/T2V',exact:true}).click();
      await validationDialog.getByLabel('Workflow video local (I2V/T2V JSON)',{exact:true}).waitFor();
      const videoCheckpoint=validationDialog.getByLabel('Mã checkpoint',{exact:true});
      await videoCheckpoint.fill('invalid checkpoint');
      await validationDialog.getByLabel('Mã hồ sơ',{exact:true}).fill('comfy_layout_probe');
      const profileReview=validationDialog.locator('.ant-modal-footer').getByRole('button',{name:'Xem lại cấu hình'});
      await profileReview.focus();
      await settings.keyboard.press('Enter');
      await settings.waitForFunction(()=>{
        const input=document.activeElement;
        if(!input?.closest('.model-profile-dialog'))return false;
        const body=input.closest('.ant-modal-body')?.getBoundingClientRect();
        const field=input.closest('.ant-form-item');
        const notice=field?.querySelector('.ant-form-item-explain-error');
        if(!body||!notice?.textContent?.includes('Nhập tên model hoặc mã checkpoint hợp lệ.'))return false;
        const rect=notice.getBoundingClientRect();
        return rect.top>=Math.max(0,body.top)-1&&rect.bottom<=Math.min(window.innerHeight,body.bottom)+1;
      },{},{timeout:5000});
      if(!await videoCheckpoint.evaluate(input=>input===document.activeElement))
        throw new Error('Model profile did not focus the invalid checkpoint at '+width+'×'+height);
      await settings.keyboard.press('Tab');
      if(!await validationDialog.getByLabel('Địa chỉ runtime local',{exact:true}).evaluate(input=>input===document.activeElement))
        throw new Error('Keyboard navigation did not resume at the next model profile field');
      await validationDialog.getByRole('button',{name:'Hủy',exact:true}).click();
      await validationDialog.waitFor({state:'hidden'});
    }
  }finally{
    settings.off('request',recordInvalidProfileRequest);
  }
  if(invalidProfileRequests)throw new Error('Invalid local profile attempted a Model Hub POST');
  if(modelValidationViewport)await settings.setViewportSize(modelValidationViewport);
  await settings.getByRole('button',{name:'Đăng ký model'}).click();
  await registerDialog.getByRole('combobox',{name:'Runtime',exact:true}).click();
  await openOptions.filter({hasText:/^Ollama$/}).evaluate(option=>option.click());
  await registerDialog.getByLabel('Tên model',{exact:true}).fill('synthetic-local:8b');
  await registerDialog.getByLabel('Mã hồ sơ',{exact:true}).fill('local_primary');
  const localEndpoint=registerDialog.getByLabel('Địa chỉ runtime local',{exact:true});
  await localEndpoint.fill('http://127.0.0.1:99999');
  await registerDialog.getByRole('button',{name:'Xem lại cấu hình'}).click();
  await registerDialog.getByText('Dùng địa chỉ HTTP loopback với cổng từ 1 đến 65535.').waitFor();
  await localEndpoint.fill('http://127.0.0.1:11434');
  await settings.route('**/api/model-hub/profile/preview',route=>route.fulfill({
    status:400,json:{message:'MODEL_HUB_REVISION_CONFLICT'},
  }),{times:1});
  await registerDialog.getByRole('button',{name:'Xem lại cấu hình'}).click();
  await registerDialog.getByRole('button',{name:'Tải lại cấu hình',exact:true}).click();
  await registerDialog.getByText('Phiên bản này chưa có hồ sơ mang mã local_primary.').waitFor();
  await registerDialog.getByRole('button',{name:'Dùng phiên bản này để tiếp tục'}).click();
  if(await registerDialog.getByLabel('Tên model',{exact:true}).inputValue()!=='synthetic-local:8b')
    throw new Error('Reloading a stale revision discarded pending model edits');
  await registerDialog.getByRole('button',{name:'Xem lại cấu hình'}).click();
  await registerDialog.getByText('synthetic-local:8b',{exact:true}).waitFor();
  const beforeSave=await (await settings.request.get(policyOrigin+'/api/model-hub')).json();
  if(beforeSave.profiles.length)throw new Error('Registration saved before Owner confirmation');
  const registeredRow=settings.locator('tr[data-row-key="local_primary"]');
  let checks=0;
  let unblockCheck;
  const checkGate=new Promise(resolve=>{unblockCheck=resolve;});
  await settings.route('**/api/model-hub/readiness',async route=>{
    const body=route.request().postDataJSON();
    if(body.expected_revision!==1||body.capability!=='general.text'||body.profile_id!=='local_primary')
      throw new Error('Readiness did not use the current model and revision');
    checks++;
    if(checks===1){
      const registered=await (await settings.request.get(policyOrigin+'/api/model-hub')).json();
      if(registered.revision!==1||registered.profiles[0]?.provider!=='ollama')
        throw new Error('Readiness started before Owner profile was committed to SQLite');
      await checkGate;
      return route.fulfill({status:503,json:{error:'fixture'}});
    }
    const [status,reason]=[
      ['UNAVAILABLE','UNAVAILABLE'],['MISSING_DEPENDENCY','MODEL_NOT_INSTALLED'],
      ['METADATA_COMPATIBLE',null],
    ][checks-2];
    return route.fulfill({json:{revision:1,profile_id:body.profile_id,capability:body.capability,
      status,reason,checked_at:'2026-01-01T08:00:00Z'}});
  });
  await registerDialog.getByRole('button',{name:'Lưu và kiểm tra',exact:true}).click();
  await registerDialog.waitFor({state:'hidden'});
  await registeredRow.getByText('Đang kiểm tra…',{exact:true}).waitFor();
  unblockCheck();
  await registeredRow.getByRole('button',{name:'Thử lại',exact:true}).click();
  await registeredRow.getByText('Runtime không khả dụng',{exact:true}).waitFor();
  await registeredRow.getByRole('button',{name:'Kiểm tra',exact:true}).click();
  await registeredRow.getByText('Thiếu điều kiện',{exact:true}).waitFor();
  await registeredRow.getByRole('button',{name:'Kiểm tra',exact:true}).click();
  await registeredRow.getByText('Metadata tương thích',{exact:true}).waitFor();
  await registeredRow.locator('time').waitFor();
  if(checks!==4||await registeredRow.getByText('Đã chạy thử thành công').count())
    throw new Error('Metadata was presented as inference or retried automatically');
  await settings.unroute('**/api/model-hub/readiness');
  console.log('Model adapter selection, validation and real SQLite registration: PASS');
  const planModel=settings.getByRole('combobox',{name:'Model cho Lập kế hoạch'});
  if(await planModel.count())throw new Error('Duplicate assignment editor in Model AI');
  await settings.goto(policyOrigin+'/dashboard/#/orchestrator');
  await planModel.click();
  await openOptions.filter({hasText:/local_primary/}).click();
  await settings.getByText('Có thay đổi chưa lưu',{exact:true}).waitFor();
  const draftAssignment=await (await settings.request.get(policyOrigin+'/api/model-hub')).json();
  if(draftAssignment.revision!==1||draftAssignment.routes.find(row=>row.id==='general.text')?.model_ref)
    throw new Error('Assignment was persisted before the combined save');
  await planToggle.click();
  const cloudToggle=settings.getByRole('switch',{name:'Gọi AI cloud',exact:true});
  await cloudToggle.click();
  const cloudLimit=settings.getByRole('spinbutton',{name:'Giới hạn lượt gọi cloud mỗi production'});
  await cloudLimit.fill('12');
  const toolsToggle=settings.getByRole('switch',{name:'Chạy công cụ local'});
  const toolsSelect=settings.getByRole('combobox',{name:'Công cụ local được phép'});
  if(await toolsSelect.count())throw new Error('Disabled tools permission shows the allowlist');
  await toolsToggle.click();
  await toolsSelect.click();
  await openOptions.filter({hasText:/^FFmpeg$/}).click();
  await toolsSelect.press('Escape');
  await toolsToggle.click();
  await toolsSelect.waitFor({state:'hidden'});
  await settings.setViewportSize({width:320,height:568});
  await settings.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
  await settings.waitForFunction(()=>{
    const bar=document.querySelector('.orchestrator-header')?.getBoundingClientRect();
    return bar&&bar.top>=document.querySelector('.app-header').getBoundingClientRect().bottom&&bar.bottom<=innerHeight;
  });
  await savePolicy.click();
  const policyReview=settings.getByRole('dialog',{name:'Xem lại thay đổi'});
  await policyReview.getByText('Model cho Lập kế hoạch',{exact:true}).waitFor();
  if(await policyReview.locator('dl > div').count()!==5||
    await policyReview.getByText('Bật',{exact:true}).count()!==2||
    !await policyReview.getByText(/local_primary/).count()||!await policyReview.getByText('FFmpeg',{exact:true}).count()||
    !await policyReview.getByText('64',{exact:true}).count()||!await policyReview.getByText('12',{exact:true}).count())
    throw new Error('Review omitted a route, permission, call limit or hidden tool selection');
  await policyReview.evaluate(dialog=>{
    const body=dialog.querySelector('.ant-modal-body'), footer=dialog.querySelector('.ant-modal-footer').getBoundingClientRect();
    if(body.scrollWidth>body.clientWidth+1||footer.right>innerWidth||footer.bottom>innerHeight)
      throw new Error('Mobile policy review clipped the comparison or save action');
  });
  await policyReview.getByRole('button',{name:'Quay lại'}).click();
  await policyReview.waitFor({state:'hidden'});
  if(await cloudLimit.inputValue()!=='12'||(await (await settings.request.get(policyOrigin+'/api/model-hub')).json()).revision!==1)
    throw new Error('Cancelling the review lost the draft or committed its changes');
  await savePolicy.click();
  await settings.getByRole('dialog').getByRole('button',{name:'Lưu cấu hình'}).click();
  await settings.getByText('Owner tùy chỉnh · Phiên bản 2',{exact:true}).waitFor();
  await settings.setViewportSize({width:390,height:850});
  await settings.reload();
  await settings.getByText('Owner tùy chỉnh · Phiên bản 2',{exact:true}).waitFor();
  if((await planToggle.getAttribute('aria-checked'))!=='true')
    throw new Error('Settings did not persist after reload');
  const persisted=await (await settings.request.get(policyOrigin+'/api/model-hub')).json();
  if(!persisted.orchestrator.policy.permissions.call_cloud||
    persisted.orchestrator.policy.permissions.call_local||persisted.orchestrator.policy.cloud_call_limit!==12)
    throw new Error('Independent cloud permission or call budget did not persist');
  if(persisted.orchestrator.policy.permissions.run_tools||
    !persisted.orchestrator.policy.tools.includes('ffmpeg'))
    throw new Error('Hiding the tools allowlist discarded the selection');
  if(persisted.routes.find(row=>row.id==='general.text')?.model_ref!=='local_primary'||
    'primary' in persisted.orchestrator.policy||'gpu_concurrency' in persisted.orchestrator.policy)
    throw new Error('Saved model was not read back from real Model Hub');
  const {csrf}=await (await settings.request.get(policyOrigin+'/api/session')).json();
  const invalid=await settings.request.post(policyOrigin+'/api/model-hub/route',{headers:{...postOptions.headers,'X-CSRF-Token':csrf},
    data:{ack:'SET_MODEL_ROUTE',expected_revision:2,task_id:'film.motion',model_ref:'local_primary'}});
  if(invalid.status()!==400)throw new Error('API accepted a text model for video');
  const obsolete=await settings.request.post(endpoint,{headers:{...postOptions.headers,'X-CSRF-Token':csrf},
    data:{ack:'SAVE_ORCHESTRATOR',expected_revision:2,policy:persisted.orchestrator.policy,
      route_changes:{'film.motion':'local_primary'}}});
  if(obsolete.status()!==400)throw new Error('Combined policy API accepted an incompatible route');
  const afterInvalid=await (await settings.request.get(policyOrigin+'/api/model-hub')).json();
  if(JSON.stringify(afterInvalid)!==JSON.stringify(persisted))throw new Error('Invalid combined save changed the persisted snapshot');
  const assignedDelete=await settings.request.post(policyOrigin+'/api/model-hub/profile/delete',{
    headers:{Origin:policyOrigin,'X-CSRF-Token':csrf},
    data:{ack:'DELETE_MODEL_PROFILE',expected_revision:2,profile_id:'local_primary'},
  });
  if(assignedDelete.status()!==400)throw new Error('API deleted assigned AI model');
  // A real second Owner tab keeps revision 2 while the first one resets the policy.
  const olderTab=await ownerContext.newPage();
  await olderTab.setViewportSize({width:320,height:568});
  // Observe the original navigation only. Never log headers, bodies, query strings or arbitrary page text.
  const bootTrace=[];
  const bootApi=new Set(['/api/session','/api/model-hub']);
  const bootAsset=/^\/dashboard\/assets\/[A-Za-z0-9_.-]+\.js$/;
  const startedBoot=performance.now();
  const noteBoot=(event)=>{if(bootTrace.length<40)bootTrace.push({ms:Math.round(performance.now()-startedBoot),...event});};
  const describeBootRequest=request=>{
    const {origin,pathname}=new URL(request.url());
    return origin===policyOrigin&&(bootApi.has(pathname)||pathname==='/dashboard/'||bootAsset.test(pathname))
      ?{method:request.method(),path:pathname}:null;
  };
  const bootListeners={
    request:request=>{
      const entry=describeBootRequest(request);
      if(entry&&bootApi.has(entry.path))noteBoot({event:'request',...entry});
    },
    response:response=>{
      const entry=describeBootRequest(response.request());
      if(entry&&(!bootAsset.test(entry.path)||response.status()>=400))noteBoot({event:'response',...entry,status:response.status()});
    },
    requestfailed:request=>{
      const entry=describeBootRequest(request);
      if(entry)noteBoot({event:'failed',...entry,code:request.failure()?.errorText.match(/ERR_[A-Z_]+/)?.[0]??'unknown'});
    },
    pageerror:error=>noteBoot({event:'pageerror',
      type:['Error','TypeError','ReferenceError','SyntaxError','ChunkLoadError'].includes(error.name)?error.name:'other',
      dynamicImport:/dynamically imported module|module script failed|Loading chunk/i.test(error.message),
      asset:error.message.match(/\/dashboard\/assets\/[A-Za-z0-9_.-]+\.js\b/)?.[0]??null}),
  };
  for(const [event,listener] of Object.entries(bootListeners))olderTab.on(event,listener);
  try{
    await olderTab.goto(policyOrigin+'/dashboard/#/orchestrator');
    await olderTab.getByText('Owner tùy chỉnh · Phiên bản 2',{exact:true}).waitFor();
  }catch(error){
    const {origin,hash}=new URL(olderTab.url());
    const visible=await Promise.race([olderTab.evaluate(()=>{
      const heading=document.querySelector('h1');
      return {heading:heading?.textContent?.trim()==='AI điều phối tác vụ'?'AI điều phối tác vụ':heading?'other':'missing',
        login:!!document.querySelector('.login-screen'),bootLoading:!!document.querySelector('.loading-screen .ant-spin'),
        bootError:!!document.querySelector('.loading-screen .ant-alert'),spin:!!document.querySelector('.ant-spin-spinning'),
        policyRevision:document.querySelector('.orchestrator-meta .env-checked')?.textContent?.match(/Phiên bản (\d+)/)?.[1]??null};
    }).catch(()=>null),sleep(800,null,{ref:false})]);
    console.error('Second Owner tab boot diagnostic: '+JSON.stringify({origin:origin===policyOrigin?origin:'unexpected',
      hash:['','#/orchestrator','#/models'].includes(hash)?hash:'other',visible,trace:bootTrace}));
    throw error;
  }finally{
    for(const [event,listener] of Object.entries(bootListeners))olderTab.off(event,listener);
  }
  await olderTab.getByRole('spinbutton').fill('18');
  await settings.getByRole('button',{name:'Đặt lại mặc định'}).click();
  await settings.getByRole('dialog').getByRole('button',{name:'Đặt lại',exact:true}).click();
  await settings.getByText('Mặc định · Phiên bản 3',{exact:true}).waitFor();
  if((await planToggle.getAttribute('aria-checked'))==='true'||(await cloudToggle.getAttribute('aria-checked'))==='true')
    throw new Error('Reset did not restore defaults');
  await olderTab.locator('.orchestrator-header').getByRole('button',{name:'Lưu cấu hình'}).click();
  const staleReview=olderTab.getByRole('dialog',{name:'Xem lại thay đổi'});
  await staleReview.getByRole('button',{name:'Lưu cấu hình'}).click();
  await staleReview.getByText('Cấu hình đã thay đổi ở phiên khác.',{exact:true}).waitFor();
  if(await olderTab.getByRole('spinbutton').inputValue()!=='18'||await staleReview.getByRole('button',{name:'Lưu cấu hình'}).count())
    throw new Error('Stale policy was discarded or offered a blind retry');
  await staleReview.getByRole('button',{name:'Bỏ nháp và tải lại'}).click();
  await olderTab.getByText('Mặc định · Phiên bản 3',{exact:true}).waitFor();
  if(await olderTab.getByRole('spinbutton').inputValue()!=='64')
    throw new Error('Explicit stale-draft discard did not load the current policy');
  await olderTab.close();
  console.log('Mobile policy review and multi-tab conflict recovery: PASS');
  for(const width of [390,900,1440]){
    await settings.setViewportSize({width,height:850});
    await settings.waitForFunction(()=>document.documentElement.scrollWidth<=window.innerWidth+2);
  }
  await settings.getByRole('button',{name:'Sáng'}).click();
  await settings.waitForFunction(()=>document.documentElement.dataset.theme==='light');
  await settings.getByRole('button',{name:'Tối'}).click();
  await settings.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
  // Real Model Hub UI can delete an unassigned Owner profile; never touches weights.
  await settings.goto(policyOrigin+'/dashboard/#/models',{waitUntil:'networkidle'});
  const modelRow=settings.locator('tr[data-row-key="local_primary"]');
  await settings.getByRole('button',{name:'Sáng'}).click();
  await settings.waitForFunction(()=>document.documentElement.dataset.theme==='light');
  await modelRow.getByRole('button',{name:'Sửa'}).click();
  await registerDialog.getByText('Chỉnh sửa hồ sơ model',{exact:true}).waitFor();
  if(await registerDialog.getByLabel('Tên model',{exact:true}).inputValue()!=='synthetic-local:8b')
    throw new Error('Editor did not load the persisted model');
  await registerDialog.getByRole('button',{name:'Hủy',exact:true}).click();
  await registerDialog.waitFor({state:'hidden'});
  // Resetting permissions must not unassign the model. Unassign at AI điều phối.
  await settings.goto(policyOrigin+'/dashboard/#/orchestrator');
  await planModel.waitFor();
  if(!(await settings.locator('.model-route').filter({has:planModel}).innerText()).includes('local_primary'))throw new Error('Policy reset removed the assignment');
  await planModel.click();
  await openOptions.filter({hasText:'Chưa gán'}).click();
  await settings.getByText('Có thay đổi chưa lưu',{exact:true}).waitFor();
  await settings.getByRole('button',{name:'Hủy thay đổi'}).click();
  if(!(await settings.locator('.model-route').filter({has:planModel}).innerText()).includes('local_primary'))
    throw new Error('Cancelling the draft did not restore the assigned model');
  await planModel.click();
  await openOptions.filter({hasText:'Chưa gán'}).click();
  await savePolicy.click();
  await settings.getByRole('dialog').getByRole('button',{name:'Lưu cấu hình'}).click();
  await settings.getByText('Owner tùy chỉnh · Phiên bản 4',{exact:true}).waitFor();
  await settings.goto(policyOrigin+'/dashboard/#/models');
  await modelRow.getByText('Xóa',{exact:true}).click();
  await settings.getByRole('dialog').getByRole('button',{name:'Xác nhận'}).click();
  await settings.getByText('Chưa đăng ký model. Chọn Đăng ký model để bắt đầu.',{exact:true}).waitFor();
  const cleaned=await (await settings.request.get(policyOrigin+'/api/model-hub')).json();
  if(cleaned.profiles.length!==0||cleaned.revision!==5)
    throw new Error('Owner profile removal did not persist in SQLite');
  // Exercise a non-built-in video model without transmitting its credentials or calling inference.
  await settings.getByRole('button',{name:'Đăng ký model'}).click();
  await registerDialog.getByText('Cloud',{exact:true}).click();
  await registerDialog.getByRole('combobox',{name:'Chuẩn kết nối'}).click();
  await openOptions.filter({hasText:/^Video Gateway \(tùy chọn model\)$/}).click();
  await registerDialog.getByLabel('Model ID',{exact:true}).fill('vendor/custom-video:v1');
  await registerDialog.getByLabel('Endpoint Cloud',{exact:true}).fill('https://video.example.com/v1');
  await registerDialog.getByLabel('API key',{exact:true}).fill('smoke-gateway-key');
  await registerDialog.getByLabel('Mã hồ sơ',{exact:true}).fill('video_gateway_smoke');
  if(await registerDialog.getByText('Dùng biến môi trường',{exact:true}).count())
    throw new Error('Video Gateway advertised an unsupported credential mode');
  await registerDialog.getByRole('combobox',{name:'Đầu vào model video'}).click();
  await openOptions.filter({hasText:/^Chỉ ảnh$/}).click();
  await registerDialog.getByRole('button',{name:'Xem lại cấu hình'}).click();
  await registerDialog.getByText('vendor/custom-video:v1',{exact:true}).waitFor();
  await registerDialog.locator('.model-dialog-summary').getByText('Chỉ ảnh',{exact:true}).waitFor();
  await registerDialog.getByRole('button',{name:'Quay lại'}).click();
  await registerDialog.getByRole('button',{name:'Hủy',exact:true}).click();
  await registerDialog.waitFor({state:'hidden'});
  if(process.platform==='win32'){
    const fixtureKey='smoke-credential-not-a-real-key';
    await settings.getByRole('button',{name:'Đăng ký model'}).click();
    oauthConnected=true;
    await registerDialog.getByText('Cloud',{exact:true}).click();
    await checkOAuth.waitFor();
    if(oauthChecks!==2||oauthLists!==1||await listOAuth.count())
      throw new Error('Reopening the dialog reused or automatically checked OAuth');
    await registerDialog.getByRole('combobox',{name:'Chuẩn kết nối'}).click();
    await openOptions.filter({hasText:/^Anthropic API$/}).click();
    await registerDialog.getByLabel('Model ID',{exact:true}).fill('fixture-cloud');
    await registerDialog.getByLabel('Endpoint Cloud',{exact:true}).fill('https://api.example.com');
    await registerDialog.getByLabel('API key',{exact:true}).fill(fixtureKey);
    await registerDialog.getByLabel('Mã hồ sơ',{exact:true}).fill('cloud_fixture');
    await registerDialog.getByRole('button',{name:'Xem lại cấu hình'}).click();
    await registerDialog.getByText('••••••••',{exact:true}).waitFor();
    await settings.route('**/api/model-hub/profile',route=>route.fulfill({
      status:400,contentType:'application/json',
      body:JSON.stringify({error:'ValueError',message:'Endpoint không hợp lệ cho hồ sơ này.'}),
    }),{times:1});
    await registerDialog.getByRole('button',{name:'Xác nhận lưu'}).click();
    await registerDialog.getByText('Endpoint không hợp lệ cho hồ sơ này.',{exact:true}).waitFor();
    await registerDialog.getByRole('button',{name:'Xác nhận lưu'}).click();
    await registerDialog.waitFor({state:'hidden'});
    const cloud=await (await settings.request.get(policyOrigin+'/api/model-hub')).json();
    if(cloud.profiles[0]?.has_api_key!==true||JSON.stringify(cloud).includes(fixtureKey))
      throw new Error('Direct Cloud registration failed or exposed the key');
    await settings.getByText('Chưa kiểm tra',{exact:true}).first().waitFor();
    await settings.getByText('Đã lưu hồ sơ model',{exact:true}).waitFor();
  }
  if(oauthChecks!==2||oauthLists!==1)
    throw new Error('OAuth requests must match explicit Owner actions');
  await settings.unroute('**/api/model-hub/chatgpt');
  const concurrent=await browser.newContext();
  const login2=await concurrent.request.post(policyOrigin+'/api/login',{
    headers:{Origin:policyOrigin},data:{code:ownerCode},
  });
  if(!login2.ok())throw new Error('Second Owner session could not log in');
  const concurrentHeaders={Origin:policyOrigin,'X-CSRF-Token':(await login2.json()).csrf};
  const readModels=async()=>(await settings.request.get(policyOrigin+'/api/model-hub')).json();
  const localProfile=(id,model)=>({id,model,provider:'ollama',enabled:true,base_url:'http://127.0.0.1:11434'});
  const concurrentSave=async(profile,intent)=>{
    const {revision}=await readModels();
    const r=await concurrent.request.post(policyOrigin+'/api/model-hub/profile',{
      headers:concurrentHeaders,data:{ack:'SAVE_MODEL_PROFILE',expected_revision:revision,profile,intent},
    });
    if(!r.ok())throw new Error('Concurrent fixture mutation failed: '+r.status());
    return (await r.json()).revision;
  };
  await concurrentSave(localProfile('conflict_model','initial:8b'),'create');
  await settings.getByRole('button',{name:'Làm mới',exact:true}).click();
  const conflictRow=settings.locator('tr[data-row-key="conflict_model"]');
  await conflictRow.getByRole('button',{name:'Sửa',exact:true}).click();
  await registerDialog.getByLabel('Tên model',{exact:true}).fill('owner-draft:8b');
  await registerDialog.getByRole('button',{name:'Xem lại cấu hình'}).click();
  await registerDialog.getByText('owner-draft:8b',{exact:true}).waitFor();
  await concurrentSave(localProfile('conflict_model','server-edit:8b'),'edit');
  await registerDialog.getByRole('button',{name:'Xác nhận lưu'}).click();
  await registerDialog.getByRole('button',{name:'Tải lại cấu hình'}).click();
  const comparison=registerDialog.getByRole('region',{name:'Đối chiếu hồ sơ model'});
  await comparison.getByText(/owner-draft:8b/).waitFor();
  await comparison.getByText(/server-edit:8b/).waitFor();
  if((await readModels()).profiles.find(p=>p.id==='conflict_model').model!=='server-edit:8b')
    throw new Error('Reloading an edit conflict overwrote the server profile');
  await registerDialog.getByRole('button',{name:'Dùng phiên bản này để tiếp tục'}).click();
  if(await registerDialog.getByLabel('Tên model',{exact:true}).inputValue()!=='owner-draft:8b')
    throw new Error('Comparing a conflict discarded the Owner draft');
  await registerDialog.getByRole('button',{name:'Xem lại cấu hình'}).click();
  await registerDialog.getByRole('button',{name:'Xác nhận lưu'}).click();
  await registerDialog.waitFor({state:'hidden'});

  await settings.getByRole('button',{name:'Đăng ký model'}).click();
  await registerDialog.getByLabel('Tên model',{exact:true}).fill('pending:8b');
  await registerDialog.getByLabel('Mã hồ sơ',{exact:true}).fill('shared_model');
  await registerDialog.getByRole('button',{name:'Xem lại cấu hình'}).click();
  await registerDialog.getByText('pending:8b',{exact:true}).waitFor();
  await concurrentSave(localProfile('shared_model','claimed:8b'),'create');
  await registerDialog.getByRole('button',{name:'Xác nhận lưu'}).click();
  await registerDialog.getByRole('button',{name:'Tải lại cấu hình'}).click();
  await comparison.getByText(/claimed:8b/).waitFor();
  await registerDialog.getByRole('button',{name:'Đổi mã hồ sơ'}).click();
  await registerDialog.getByRole('button',{name:'Xem lại cấu hình'}).click();
  await registerDialog.getByText('Mã hồ sơ đã tồn tại. Hãy chọn mã khác.').waitFor();
  await registerDialog.getByLabel('Mã hồ sơ',{exact:true}).fill('renamed_model');
  await registerDialog.getByRole('button',{name:'Xem lại cấu hình'}).click();
  await registerDialog.getByRole('button',{name:'Xác nhận lưu'}).click();
  await registerDialog.waitFor({state:'hidden'});
  const afterRename=await readModels();
  if(afterRename.profiles.find(p=>p.id==='shared_model').model!=='claimed:8b'||
     afterRename.profiles.find(p=>p.id==='renamed_model').model!=='pending:8b')
    throw new Error('Creating with an occupied ID overwrote the other Owner session');

  let finishReadiness;
  const staleReadinessGate=new Promise(resolve=>{finishReadiness=resolve;});
  await settings.route('**/api/model-hub/readiness',async route=>{
    const {profile_id,capability,expected_revision:revision}=route.request().postDataJSON();
    await staleReadinessGate;
    return route.fulfill({json:{profile_id,capability,revision,status:'METADATA_COMPATIBLE',
      checked_at:'2026-01-01T08:00:00Z'}});
  });
  await conflictRow.getByRole('button',{name:'Kiểm tra',exact:true}).click();
  await conflictRow.getByText('Đang kiểm tra…',{exact:true}).waitFor();
  const newRevision=await concurrentSave(localProfile('conflict_model','new-revision:8b'),'edit');
  await settings.getByRole('button',{name:'Làm mới',exact:true}).click();
  await conflictRow.getByText('new-revision:8b',{exact:true}).waitFor();
  const staleResponse=settings.waitForResponse(response=>response.url().endsWith('/api/model-hub/readiness'));
  finishReadiness();
  await (await staleResponse).finished();
  await settings.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await conflictRow.getByText('Chưa kiểm tra',{exact:true}).waitFor();
  if(newRevision<=afterRename.revision||await conflictRow.getByText('Metadata tương thích',{exact:true}).count())
    throw new Error('An old readiness response leaked into the new revision');
  await settings.unroute('**/api/model-hub/readiness');
  await concurrent.close();
  console.log('Model Hub concurrent Owner edits, create ID collision and stale readiness isolation: PASS');
  if(settingsErrors.length)throw new Error('Orchestrator runtime errors: '+settingsErrors.join(' | '));
  console.log('Orchestrator authenticated API, SQLite persistence, reset and responsive Edge: PASS');

  const fluxPage=await browser.newPage({viewport:{width:1280,height:850}});
  await fluxPage.route('**/api/session',route=>route.fulfill({json:{csrf:'fixture'}}));
  await fluxPage.route('**/api/model-hub',route=>route.fulfill({json:{
    revision:4,adapters:[{id:'comfyui',label:'ComfyUI',connection:'local',media_probe:true}],
    profiles:[{id:'fixture_flux',provider:'comfyui',model:'fixture.gguf',enabled:true,
      flux:{max_resolution:768,max_steps:4,timeout_seconds:60},capability_contracts:[{capability:'image.generate',runtime_compatible:true}]}],
  }}));
  let probes=0, finishProbe, probeId;
  await fluxPage.route('**/api/model-hub/probe',async route=>{
    const body=route.request().postDataJSON();
    if(body.ack!=='RUN_MEDIA_MODEL_PROBE'||body.profile_id!=='fixture_flux'||!(/^[a-f0-9]{32}$/.test(body.probe_id))||
        body.expected_revision!==4||body.width!==768||body.height!==768||body.steps!==4||
        'seed' in body)throw new Error('Unexpected FLUX probe payload');
    if(probeId&&probeId!==body.probe_id)throw new Error('Probe ID changed on explicit retry');
    probeId=body.probe_id;
    probes++;
    if(probes===1)return route.fulfill({status:400,json:{message:'COMFYUI_TIMEOUT'}});
    await new Promise(resolve=>{finishProbe=resolve;});
    return route.fulfill({json:{status:'ASSET_READY',duration_seconds:1,seed:7,width:768,
      height:768,steps:4,preview_url:'/api/visuals/fixture/preview',
      workspace_path:'workspace/visuals/fixture.png'}});
  });
  await fluxPage.route('**/api/visuals/fixture/preview',route=>route.fulfill({
    contentType:'image/png',
    body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL4sAAAAASUVORK5CYII=','base64'),
  }));
  await fluxPage.goto(origin+'/dashboard/#/models');
  await fluxPage.getByRole('button',{name:'Chạy thử',exact:true}).click();
  const fluxDialog=fluxPage.getByRole('dialog',{name:'Chạy thử · fixture_flux'});
  const probeNotice=fluxDialog.getByRole('alert').filter({hasText:'Một lượt chạy local sử dụng GPU/RAM.'});
  const noticeGap=await probeNotice.evaluate(el=>parseFloat(getComputedStyle(el).marginBlockEnd));
  if(noticeGap<10)throw new Error('Local GPU warning needs a gap before the next field: '+noticeGap);
  await fluxPage.waitForFunction(()=>{
    const el=document.querySelector('.notice-flow-dialog .ant-modal-body > .ant-alert');
    return el?.nextElementSibling&&el.nextElementSibling.getBoundingClientRect().top-el.getBoundingClientRect().bottom>=10;
  });
  await fluxDialog.getByLabel('Prompt',{exact:true}).fill('An image fixture');
  const createImage=fluxDialog.locator('button[type="submit"]');
  await createImage.click();
  await fluxDialog.getByText('ComfyUI phản hồi quá chậm',{exact:true}).waitFor();
  await fluxDialog.getByRole('button',{name:'Thử lại yêu cầu này',exact:true}).click();
  await fluxDialog.getByText(/Đang tạo và xác minh ảnh/).waitFor();
  if(await fluxDialog.getByLabel('Prompt',{exact:true}).isEnabled())
    throw new Error('FLUX form remains editable during dispatch');
  for(let i=0;!finishProbe&&i<20;i++)await sleep(50);
  if(!finishProbe)throw new Error('FLUX probe was not dispatched');
  finishProbe();
  const image=fluxDialog.getByRole('img',{name:'Ảnh chạy thử FLUX'});
  await image.waitFor();
  await fluxPage.waitForFunction(()=>document.querySelector('img[alt="Ảnh chạy thử FLUX"]')?.naturalWidth===1);
  await fluxDialog.getByText('workspace/visuals/fixture.png',{exact:true}).waitFor();
  if(probes!==2)throw new Error('Unexpected number of FLUX submissions');
  await fluxPage.close();
  console.log('FLUX Model Hub dialog loading, error, retry and preview UI: PASS');

  const agnesPage=await browser.newPage({viewport:{width:1280,height:850}});
  await agnesPage.route('**/api/session',route=>route.fulfill({json:{csrf:'fixture'}}));
  await agnesPage.route('**/api/model-hub',route=>route.fulfill({json:{
    revision:7,adapters:[{id:'agnes',label:'Agnes AI',connection:'cloud',media_probe:true}],
    profiles:[{id:'agnes_test',provider:'agnes',model:'agnes-image-2.5-flash',enabled:true,
      capability_contracts:[{capability:'image.generate',runtime_compatible:true}]}],
  }}));
  let agnesCalls=0;
  await agnesPage.route('**/api/model-hub/probe',route=>{
    const data=route.request().postDataJSON();
    if(data.ack!=='RUN_MEDIA_MODEL_PROBE'||data.profile_id!=='agnes_test'||data.expected_revision!==7||
      !/^[a-f0-9]{32}$/.test(data.probe_id)||data.prompt!=='Cat fixture')
      throw new Error('Invalid Agnes probe payload');
    agnesCalls++;
    return route.fulfill({json:{probe_id:data.probe_id,status:'ASSET_READY',preview_url:'/api/visuals/agnes-fixture/preview'}});
  });
  await agnesPage.route('**/api/visuals/agnes-fixture/preview',route=>route.fulfill({
    contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL4sAAAAASUVORK5CYII=','base64'),
  }));
  await agnesPage.goto(origin+'/dashboard/#/models');
  await agnesPage.getByRole('button',{name:'Chạy thử',exact:true}).click();
  const agnesDialog=agnesPage.getByRole('dialog',{name:'Chạy thử · agnes_test'});
  await agnesDialog.getByLabel('Prompt',{exact:true}).fill('Cat fixture');
  if(agnesCalls)throw new Error('Agnes invoked before Owner confirmation');
  await agnesDialog.getByRole('button',{name:'Tạo ảnh',exact:true}).click();
  await agnesDialog.getByRole('img',{name:'Ảnh chạy thử Cloud'}).waitFor();
  if(agnesCalls!==1)throw new Error('Agnes probe was not exactly one explicit submission');
  await agnesPage.close();
  console.log('Agnes Model Hub explicit probe and verified preview UI: PASS');

  const characterPage=await browser.newPage({viewport:{width:1280,height:850}});
  const characterId='a'.repeat(32);
  const picture=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL4sAAAAASUVORK5CYII=','base64');
  const prop={id:'b'.repeat(32),name:'Điện thoại fixture',kind:'prop',version:1,archived:0};
  const archivedProp={...prop,id:'c'.repeat(32),name:'Đạo cụ đã lưu trữ',archived:1};
  let characterRows=[prop,archivedProp], analysisCalls=0, characterSaves=0;
  await characterPage.route('**/api/session',route=>route.fulfill({json:{csrf:'fixture'}}));
  await characterPage.route('**/api/characters',route=>route.fulfill({json:{characters:characterRows}}));
  await characterPage.route('**/api/characters/analyze',route=>{
    const data=route.request().postDataJSON();
    if(data.ack!=='ANALYZE_CHARACTER_PRIMARY'||data.allow_cloud!==true||
       !data.reference.data_base64)throw new Error('Character vision request lacks explicit consent or image');
    analysisCalls++;
    return route.fulfill({json:{appearance:'Mèo lông đen',uncertainties:'Chưa thấy mặt sau'}});
  });
  await characterPage.route('**/api/characters/save',route=>{
    const data=route.request().postDataJSON();
    if(data.ack!=='SAVE_CHARACTER'||data.character.name!=='Mực fixture'||
       data.character.appearance!=='Mèo lông đen'||data.character.kind!=='animal'||
       data.character.relationships?.[0]?.target_id!==prop.id||
       data.character.relationships?.[0]?.label!=='Thường giấu đạo cụ'||data.pack.expected_revision!==0||
       data.pack.images.map(item=>item.role).sort().join(',')!=='left,primary,sheet')
      throw new Error('Invalid atomic character save payload');
    characterSaves++;
    const character={...data.character,id:characterId,version:1,archived:0};
    characterRows=[prop,archivedProp,{...character,reference_pack:{revision:1,roles:['primary','left','sheet'],
      preview_url:'/api/characters/'+characterId+'/references/1/primary'}}];
    return route.fulfill({json:{character}});
  });
  await characterPage.route('**/api/characters/'+characterId+'/references/1/primary',route=>route.fulfill({contentType:'image/png',body:picture}));
  await characterPage.goto(origin+'/dashboard/#/characters');
  await characterPage.getByRole('button',{name:'Tạo nhân vật',exact:true}).click();
  const characterDialog=characterPage.getByRole('dialog',{name:'Tạo nhân vật'});
  await characterDialog.getByLabel('Tên nhân vật',{exact:true}).fill('Mực fixture');
  await characterPage.keyboard.press('Escape');
  await characterDialog.getByText('Bạn có thay đổi chưa lưu.',{exact:true}).waitFor();
  await characterDialog.getByRole('button',{name:'Tiếp tục chỉnh',exact:true}).click();
  if(await characterDialog.getByLabel('Tên nhân vật',{exact:true}).inputValue()!=='Mực fixture')
    throw new Error('Cancelling discard lost unsaved character input');
  await characterDialog.getByRole('combobox',{name:'Loại hồ sơ',exact:true}).click();
  await characterPage.getByText('Động vật',{exact:true}).click();
  await characterDialog.getByText('Quan hệ trong phim',{exact:true}).click();
  await characterDialog.getByRole('button',{name:'Thêm quan hệ',exact:true}).click();
  await characterDialog.getByRole('combobox',{name:'Hồ sơ liên quan',exact:true}).click();
  await characterPage.getByText('Điện thoại fixture',{exact:true}).last().click();
  await characterDialog.getByLabel('Mô tả quan hệ',{exact:true}).fill('Thường giấu đạo cụ');
  for(const label of ['Chính diện / chân dung','Bên trái','Bản thiết kế tổng hợp']){
    if(label==='Bên trái')await characterDialog.getByText(/Ảnh tham chiếu bổ sung/).click();
    await characterDialog.getByLabel('Nhập ảnh '+label,{exact:true}).setInputFiles({name:'fixture.png',mimeType:'image/png',buffer:picture});
    await characterDialog.getByRole('img',{name:label,exact:true}).waitFor();
  }
  if(analysisCalls||characterSaves)throw new Error('Character import caused external side effects');
  await characterDialog.getByRole('button',{name:'AI phân tích ngoại hình',exact:true}).click();
  await characterPage.getByRole('button',{name:'Đồng ý gọi AI',exact:true}).click();
  await characterDialog.getByRole('button',{name:'Dùng mô tả này',exact:true}).click();
  await characterDialog.getByRole('button',{name:'Lưu nhân vật',exact:true}).click();
  await characterDialog.waitFor({state:'hidden'});
  await characterPage.getByText('Mực fixture',{exact:true}).waitFor();
  await characterPage.getByText('Có bản thiết kế',{exact:true}).waitFor();
  await characterPage.getByText('Điện thoại fixture: Thường giấu đạo cụ',{exact:true}).waitFor();
  if(analysisCalls!==1||characterSaves!==1)throw new Error('Unexpected number of character requests');
  await characterPage.getByRole('combobox',{name:'Lọc loại hồ sơ',exact:true}).click();
  await characterPage.locator('.ant-select-dropdown:visible').getByText('Động vật',{exact:true}).click();
  await characterPage.getByText('Hồ sơ phim · 1',{exact:true}).waitFor();
  await characterPage.setViewportSize({width:320,height:568});
  const collectionHeader=characterPage.locator('.character-collection > .ant-card-head');
  async function measureCharacterHeader(){
    await characterPage.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth+1);
    return collectionHeader.evaluate(head=>{
      const title=head.querySelector('.ant-card-head-title').getBoundingClientRect();
      const extra=head.querySelector('.ant-card-extra').getBoundingClientRect();
      const controls=[...head.querySelectorAll('button,[role=combobox]')].map(control=>control.getBoundingClientRect());
      return {stacked:extra.top>=title.bottom,hasTitle:title.width>80,
        controlsFit:controls.length===4&&controls.every(rect=>rect.left>=0&&rect.right<=innerWidth+1),
        pageFits:document.documentElement.scrollWidth<=innerWidth+1};
    });
  }
  const activeHeader=await measureCharacterHeader();
  if(Object.values(activeHeader).some(value=>!value))
    throw new Error('Compact character library header clips title or controls: '+JSON.stringify(activeHeader));
  await characterPage.getByRole('button',{name:'Đã lưu trữ (1)',exact:true}).click();
  await characterPage.getByText('Hồ sơ lưu trữ · 0',{exact:true}).waitFor();
  await characterPage.getByRole('combobox',{name:'Lọc loại hồ sơ',exact:true}).click();
  await characterPage.locator('.ant-select-dropdown:visible').getByText('Tất cả loại',{exact:true}).click();
  await characterPage.getByText('Hồ sơ lưu trữ · 1',{exact:true}).waitFor();
  const archivedHeader=await measureCharacterHeader();
  if(Object.values(archivedHeader).some(value=>!value))
    throw new Error('Compact character archive clips title or controls: '+JSON.stringify(archivedHeader));
  await characterPage.getByRole('button',{name:'Về thư viện',exact:true}).click();
  await characterPage.getByText('Hồ sơ phim · 2',{exact:true}).waitFor();
  await characterPage.close();
  console.log('Character Library multi-view import, explicit vision and atomic save UI: PASS');
  await testCharacterDraft(browser,policyOrigin,ownerCode);

  const releasePage=await browser.newPage({viewport:{width:320,height:720}});
  const releaseId='a'.repeat(32), releaseSha='b'.repeat(64);
  const releaseFixture={release_id:releaseId,release_sha256:releaseSha,title:'Release fixture',
    status:'READY_FOR_MANUAL_HANDOFF',film_slug:'fixture',episode_id:'one',video_sha256:'c'.repeat(64)};
  const releasePath='/api/publishing/'+releaseId+'/'+releaseSha+'/preview';
  let releaseLoads=0, releaseMutations=0, resolveFirstReleaseSource, releasesUnavailable=true;
  const firstSourceGate=new Promise(resolve=>{resolveFirstReleaseSource=resolve;});
  const sources=['first','second'].map((name,index)=>({id:String(index+1).repeat(32),status:'APPROVED',
    receipt_sha:'d'.repeat(64),board:{title:'Bản '+name},film_slug:name,episode_id:'one',
    episode_sha256:'e'.repeat(64),receipt_sha256:'d'.repeat(64),video_sha256:'f'.repeat(64),title:'Tên '+name}));
  const sourcePath=source=>'/api/publishing/draft/'+source.id;
  await releasePage.route('**/api/**',async route=>{
    const req=route.request(), path=new URL(req.url()).pathname;
    if(req.method()!=='GET'){releaseMutations++;return route.fulfill({status:403,json:{}});}
    if(path==='/api/publishing'&&releasesUnavailable)
      return route.fulfill({status:503,json:{error:'storage_unavailable',message:'Không đọc được hồ sơ thử: '+('chi_tiết_quá_dài_'.repeat(16))}});
    if(path==='/api/publishing/'+releaseId+'/handoff')
      return route.fulfill({json:{video_file:'D:/AgentForge/'+('long_fixture_folder_'.repeat(16))+'/Bao_cao_ban_dung.mp4',
        srt_file:'D:/AgentForge/'+('long_fixture_folder_'.repeat(16))+'/Phu_de.srt'}});
    if(path===releasePath){releaseLoads++;return route.fulfill({contentType:'video/webm',body:landscapeFixture});}
    const source=sources.find(item=>path===sourcePath(item));
    if(source){
      if(source===sources[0])await firstSourceGate;
      return route.fulfill({json:source});
    }
    return route.fulfill({json:path==='/api/session'?{csrf:'fixture'}:
      path==='/api/publishing'?{releases:[releaseFixture]}:
      path==='/api/publishing/'+releaseId?releaseFixture:
      path==='/api/film/productions'?{episodes:[]}:
      path==='/api/film/drafts'?{drafts:sources}:{}});
  });
  await releasePage.goto(origin+'/dashboard/#/channels');
  const publishingFailure=releasePage.getByRole('alert').filter({hasText:'Không đọc được dữ liệu phát hành'});
  await publishingFailure.waitFor();
  if(await releasePage.getByRole('table').count())throw new Error('Failed release list looks like an empty ledger');
  if(await publishingFailure.evaluate(node=>node.scrollWidth>node.clientWidth+1))
    throw new Error('Long publishing error overflows a narrow screen');
  releasesUnavailable=false;
  await releasePage.getByRole('button',{name:'Làm mới',exact:true}).click();
  await publishingFailure.waitFor({state:'hidden'});
  const chooseSource=async source=>{
    await releasePage.getByRole('combobox',{name:'Chọn video đã hoàn thành'}).click();
    await releasePage.locator('.ant-select-dropdown:visible').getByText(source.board.title+' · Studio đã duyệt',{exact:true}).click();
  };
  await chooseSource(sources[0]);
  await chooseSource(sources[1]);
  await releasePage.getByText('Nguồn hợp lệ: second / one',{exact:true}).waitFor();
  const delayedSource=releasePage.waitForEvent('requestfinished',{predicate:req=>new URL(req.url()).pathname===sourcePath(sources[0])});
  resolveFirstReleaseSource();
  await delayedSource;
  await releasePage.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  if(await releasePage.getByText('Nguồn hợp lệ: first / one',{exact:true}).count()
      ||await releasePage.getByRole('textbox',{name:'YouTube title'}).inputValue()!=='Tên second')
    throw new Error('A delayed source response replaced a newer release selection');
  const watched=releasePage.getByRole('checkbox',{name:'Tôi đã xem MP4 và phụ đề trên máy'});
  const rights=releasePage.getByRole('checkbox',{name:'Tôi xác nhận có quyền dùng toàn bộ hình, nhạc và giọng đọc'});
  await watched.check();
  await rights.check();
  await chooseSource(sources[0]);
  await releasePage.getByText('Nguồn hợp lệ: first / one',{exact:true}).waitFor();
  if(await watched.isChecked()||await rights.isChecked())
    throw new Error('Release approval survived a source change');
  await releasePage.getByRole('button',{name:'Chuẩn bị handoff local (Private)',exact:true}).click();
  await releasePage.getByText('Xác nhận đã xem và có quyền dùng video này trước.',{exact:true}).waitFor();
  console.log('Latest release source wins, and per-video confirmations are reset: PASS');
  await releasePage.getByRole('button',{name:'Inspect SHA',exact:true}).click();
  const releaseDetail=releasePage.getByRole('region',{name:'Chi tiết bản phát hành',exact:true});
  await releasePage.waitForFunction(()=>{
    const detail=document.querySelector('.publishing-release')?.getBoundingClientRect();
    return detail&&detail.top>=document.querySelector('.app-header').getBoundingClientRect().bottom-1&&detail.top<innerHeight/2;
  });
  await releaseDetail.getByRole('button',{name:'Xem tệp và metadata YouTube',exact:true}).click();
  await releaseDetail.getByText(/Bao_cao_ban_dung\.mp4$/).waitFor();
  const releaseWidth=await releaseDetail.evaluate(section=>{
    const r=section.getBoundingClientRect();
    const buttons=[...section.querySelectorAll('button')].filter(node=>node.getBoundingClientRect().width);
    return {page:document.documentElement.scrollWidth,viewport:innerWidth,region:section.scrollWidth,panel:section.clientWidth,
      buttonsInside:buttons.every(button=>{const b=button.getBoundingClientRect();return b.left>=r.left-1&&b.right<=r.right+1;})};
  });
  if(releaseWidth.page>releaseWidth.viewport+1||releaseWidth.region>releaseWidth.panel+1||!releaseWidth.buttonsInside)
    throw new Error('Narrow release details or handoff path overflows: '+JSON.stringify(releaseWidth));
  await releaseDetail.getByRole('button',{name:'Xem MP4 của bản phát hành',exact:true}).click();
  const releaseVideo=releasePage.locator('video[aria-label="Xem MP4 của bản phát hành"]');
  await releasePage.waitForFunction(()=>document.querySelector('video[aria-label="Xem MP4 của bản phát hành"]')?.readyState>=2);
  if(new URL(await releaseVideo.evaluate(video=>video.currentSrc)).pathname!==releasePath)
    throw new Error('Release preview did not bind the source to exact release ID and SHA');
  const initialReleaseLoads=releaseLoads;
  await releasePage.getByText('Mô phỏng cắt 9:16',{exact:true}).click();
  await releasePage.getByText('Trái',{exact:true}).click();
  await releasePage.getByText('Chỉ xem thử vùng cắt. Không đổi, không lưu hoặc xuất lại MP4.',{exact:true}).waitFor();
  const releasedCrop=await releaseVideo.evaluate(video=>getComputedStyle(video).objectPosition);
  if(releasedCrop!=='0% 50%'||releaseLoads!==initialReleaseLoads||releaseMutations)
    throw new Error('Release portrait mode must be a local preview without mutations or replacing the source');
  await releasePage.close();
  console.log('SHA-bound release preview and local-only portrait crop: PASS');
  await checkPortraitManualHandoff(browser,origin);
  await checkPortraitObservations(browser,origin);
  await checkLocalPortraitEdition(browser,origin,landscapeFixture);
} finally {
  if (browser) await browser.close();
  vite.kill();
  if(policyServer&&policyServer.exitCode===null&&policyServer.signalCode===null){
    const exited=once(policyServer,'exit');
    if(policyServer.kill())await exited;
  }
  if(policyTemp){
    await rm(join(policyTemp,'hub.sqlite3'),{force:true});
    await rm(join(policyTemp,'characters.sqlite3'),{force:true});
    await rmdir(policyTemp);
  }
}
