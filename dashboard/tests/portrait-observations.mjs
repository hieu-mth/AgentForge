import assert from 'node:assert/strict';

export async function checkPortraitObservations(browser,origin){
  const page=await browser.newPage({viewport:{width:320,height:650},reducedMotion:'reduce'});
  const path='/api/publishing/local-portraits';
  const editionId='p-'+'a'.repeat(64),staleId='p-'+'b'.repeat(64),sha='c'.repeat(64),oldSha='d'.repeat(64);
  const direct='https://www.tiktok.com/@example/video/123456789';
  const short='https://www.youtube.com/shorts/A9lB-MC_2D3';
  const stored={edition_id:staleId,video_sha:oldSha,platform:'tiktok',post_url:direct,
    observation_date:'2026-11-09',entered_at:'2026-11-09T02:00:00Z',views:18,
    owner_reported:true,platform_api_verified:false,revenue_verified:false};
  const rows=[],posts=[],outside=[];
  try{
    await page.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url());
      if(url.origin!==origin){outside.push(url.origin);return route.abort();}
      const name=url.pathname;
      if(!name.startsWith('/api/'))return route.continue();
      if(request.method()==='POST'){
        if(name!==path+'/'+editionId+'/observations')throw new Error('Unexpected action '+name);
        const body=request.postDataJSON();
        const youtube=posts.length===2;
        if(request.headers()['x-csrf-token']!=='fixture'||body.video_sha!==sha||
          body.platform!==(youtube?'youtube':'tiktok')||
          body.post_url!==(youtube?short:direct)||body.ack!=='RECORD_OWNER_PORTRAIT_OBSERVATION'||body.owner_observed!==true||
          body.views!==(posts.length===0?null:0)||body.date!==(posts.length===0?'2026-11-09':'2026-11-10'))
          throw new Error('Observation must bind exactly the selected SHA, explicit post and known/unknown views');
        if(youtube?(body.youtube_engaged_views!==0||body.youtube_stayed_to_watch_pct!==63.25):
          ('youtube_engaged_views' in body||'youtube_stayed_to_watch_pct' in body))
          throw new Error('YouTube engagement fields must be explicit and platform-specific');
        posts.push(body);
        const row={...stored,edition_id:editionId,platform:body.platform,video_sha:sha,post_url:body.post_url,
          observation_date:body.date,views:body.views,
          youtube_engaged_views:body.youtube_engaged_views??null,youtube_stayed_to_watch_pct:body.youtube_stayed_to_watch_pct??null};
        rows.unshift(row);
        return route.fulfill({json:row});
      }
      if(name===path)return route.fulfill({json:{editions:[
        {title:'Đã kiểm tra',edition_id:editionId},{title:'MP4 đã thay đổi',edition_id:staleId},
      ]}});
      if(name===path+'/'+editionId)return route.fulfill({json:{title:'Đã kiểm tra',edition_id:editionId,
        video_sha:sha,status:'LOCAL_ONLY',preview_url:name+'/preview',source_url:name+'/source',stream_seconds:5,
        burn_captions:false,speed_percent:100,captions_attachment:null,audio_track_present:true}});
      if(name===path+'/'+staleId)return route.fulfill({status:404,json:{error:'MP4 cũ không còn xác minh được'}});
      if(name===path+'/'+editionId+'/observations'){
        return route.fulfill({json:{edition_id:editionId,observations:rows}});
      }
      if(name===path+'/'+staleId+'/observations'){
        return route.fulfill({json:{edition_id:staleId,observations:[stored]}});
      }
      return route.fulfill({json:name==='/api/session'?{csrf:'fixture'}:{}});
    });
    await page.goto(origin+'/dashboard/#/channels');
    const edition=page.getByRole('combobox',{name:'Chọn hồ sơ bản dọc',exact:true});
    async function select(title){
      await edition.click();
      await page.locator('.ant-select-dropdown:visible .ant-select-item-option-content').filter({hasText:title}).click();
    }
    const panel=page.locator('.portrait-observations');
    const open=()=>panel.getByText('Ghi nhận bài đã đăng thủ công',{exact:true}).click();
    await select('Đã kiểm tra');
    await page.getByRole('region',{name:'Bản dọc đã lưu',exact:true}).waitFor();
    await open();
    const platform=panel.getByRole('combobox',{name:'Nền tảng',exact:true});
    const views=panel.getByRole('spinbutton',{name:'Lượt xem',exact:true});
    const date=panel.getByLabel('Ngày quan sát (UTC)',{exact:true});
    const url=panel.getByRole('textbox',{name:'Liên kết bài đã đăng',exact:true});
    const checked=panel.getByRole('checkbox',{name:'Tôi đã tự đăng đúng MP4 này và tự kiểm tra số liệu.',exact:true});
    const save=panel.getByRole('button',{name:'Lưu mốc quan sát',exact:true});
    await platform.click();
    await page.locator('.ant-select-dropdown:visible').getByRole('option',{name:'TikTok',exact:true}).click();
    await url.fill(direct);
    await date.fill('2026-11-09');
    assert.equal(await views.inputValue(),'');
    assert.ok(await save.isDisabled());
    assert.deepEqual(posts,[]);
    await checked.check();
    await save.click();
    await panel.getByText('Chưa có số liệu lượt xem',{exact:true}).waitFor();
    await save.and(page.locator(':disabled')).waitFor();
    await date.fill('2026-11-10');
    await views.fill('0');
    await checked.check();
    await save.click();
    await panel.getByText('0 lượt xem',{exact:true}).waitFor();
    await panel.getByText('Chưa có số liệu lượt xem',{exact:true}).waitFor();
    assert.equal(await panel.getByRole('spinbutton',{name:'Engaged views',exact:true}).count(),0);
    async function choosePlatform(name){
      await platform.click();
      await page.locator('.ant-select-dropdown:visible').getByRole('option',{name,exact:true}).click();
    }
    await choosePlatform('YouTube');
    const engaged=panel.getByRole('spinbutton',{name:'Engaged views',exact:true});
    const stayed=panel.getByRole('spinbutton',{name:'Stayed to watch (%)',exact:true});
    await engaged.fill('8');await stayed.fill('4.5');
    await choosePlatform('TikTok');
    await engaged.waitFor({state:'detached'});
    await stayed.waitFor({state:'detached'});
    assert.equal(await engaged.count(),0);
    await choosePlatform('YouTube');
    assert.equal(await engaged.inputValue(),'');
    assert.equal(await stayed.inputValue(),'');
    await url.fill(short);
    await views.fill('0');await engaged.fill('0');await stayed.fill('63.25');
    await checked.check();await save.click();
    await panel.getByText('0 Engaged views · 63,25% Stayed to watch',{exact:true}).waitFor();
    for(const [width,height] of [[320,650],[390,844],[640,410],[1280,900]]){
      await page.setViewportSize({width,height});
      if(await panel.evaluate(node=>node.scrollWidth>node.clientWidth+1||document.documentElement.scrollWidth>innerWidth+1))
        throw new Error('Portrait observation overflow at '+width+'×'+height);
    }
    await select('MP4 đã thay đổi');
    await open();
    await panel.getByText('18 lượt xem',{exact:true}).waitFor();
    await panel.getByText('Không xác minh được MP4 dọc để ghi mốc mới.',{exact:true}).waitFor();
    assert.equal(await save.count(),0);
    assert.equal(posts.length,3);
    assert.deepEqual(outside,[]);
    console.log('Manual portrait observations: explicit SHA and URL, blank ≠ zero, stale history read-only at 320px: PASS');
  }finally{await page.close();}
}
