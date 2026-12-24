/** Focused browser check on the production-built Studio; no model/provider calls. */
export async function testStudioMotionFit(browser,origin){
  const page=await browser.newPage({viewport:{width:320,height:568}});
  page.setDefaultTimeout(45000);
  try{
    const draft='a'.repeat(32), pending=[], fitReads=[];
    const longModel='fixture-model-'+('long-checkpoint-label-'.repeat(5));
    let seconds=30, fitSha='a'.repeat(64), currentSha=fitSha, releaseFirst;
    const firstCheck=new Promise(resolve=>{releaseFirst=resolve;});
    let reference=false, referenceState='BLOCKED';
    const bap='f'.repeat(32);
    const storyboardSha=()=>seconds===30?'b'.repeat(64):reference?'e'.repeat(64):'c'.repeat(64);
    const fixture=()=>({id:draft,status:'STORYBOARD_REVIEW',stage:'STORYBOARD',worker_active:false,
      brief:{idea:'Kiểm giới hạn model Bắp',seconds,scene_count:6,mode:'motion',ratio:'16:9'},
      updated_at:'2026-12-21T12:00:00Z',
      storyboard_version:1,storyboard_sha:storyboardSha(),deferred_media_binding:true,
      planning_output:{fps:24,max_frames:240,resolution:[1280,720]},duration_plan:{content_scene_count:6},
      audio_plan:{engine:'fixture'},
      ...(reference?{cast:{[bap]:{name:'Bắp',appearance:'Mèo nhà'}},
        character_reference:{character_id:bap,revision:1,mode:'standard',
          images:[{role:'primary',sha256:'a'.repeat(64)}]}}:{}),
      board:{title:'Kiểm giới hạn model Bắp',scenes:Array.from({length:6},(_,i)=>({
        shot_id:String(i+1).repeat(32),content_scene:i+1,content_shot:1,content_shot_count:1,
        description:'Hành động '+(i+1),frames:seconds*4,seconds:seconds/6,character_ids:reference&&i===0?[bap]:[],
      }))}});
    const mismatch='30 giây cần ít nhất 18 shot để giữ ranh giới cảnh/góc quay; giới hạn 16 shot.';
    const stale='Model hoặc storyboard đã đổi. Hãy kiểm tra lại giới hạn trước khi duyệt.';
    await page.route('**/api/**',async route=>{
      const request=route.request(), path=new URL(request.url()).pathname;
      if(path.endsWith('/motion-fit')){
        fitReads.push(path);
        if(fitReads.length===1)await firstCheck;
        return route.fulfill({json:seconds===30?
          {storyboard_sha:storyboardSha(),status:'OVER_BUDGET',model:longModel,message:mismatch}:
          {storyboard_sha:storyboardSha(),status:'MATCH',model:'fixture-ltx',
            ...(!reference||referenceState==='MATCH'?{fit_sha:fitSha}:{}),
            ...(reference?{reference_check:{status:referenceState,
              message:referenceState==='MATCH'?'Bộ ảnh khớp giới hạn. Chưa kiểm tra inference.':'Model tạo ảnh không hỗ trợ bộ ảnh.'}}:{}),
            message:'6 shot đã xem khớp giới hạn 49 frame/shot ở 24 fps.'}});
      }
      if(path.endsWith('/storyboard-approve')){
        const body=request.postDataJSON();
        pending.push(body);
        return body.fit_sha!==currentSha?
          route.fulfill({status:409,json:{error:'storyboard_revision_conflict',message:stale}}):
          route.fulfill({json:{...fixture(),status:'QUEUED'}});
      }
      const data=path==='/api/session'?{csrf:'local-fit-fixture'}:
        path==='/api/film/drafts'?{drafts:[fixture(),{id:'e'.repeat(32),status:'QUEUED',
          updated_at:'2026-12-20T12:00:00Z',brief:{idea:'Queued polling fixture',mode:'motion'}}]}:
        path==='/api/film/productions'?{episodes:[]}:
        path==='/api/model-hub'?{revision:1,profiles:[],routes:[]}:
        path==='/api/characters'?{characters:[]}:{};
      return route.fulfill({json:data});
    });
    const open=async()=>{
      if(!page.url().includes('/#/media-studio'))
        await page.goto(origin+'/dashboard/#/media-studio',{waitUntil:'networkidle',timeout:60000});
      await page.getByRole('region',{name:'Bàn dựng',exact:true})
        .getByRole('button',{name:'Mở storyboard',exact:true}).click();
      return page.getByRole('dialog',{name:'Kiểm giới hạn model Bắp',exact:true});
    };
    let dialog=await open();
    const approve=()=>dialog.getByRole('button',{name:'Duyệt và bắt đầu sản xuất',exact:true});
    const closeReview=dialog.getByRole('button',{name:'Xem sau',exact:true});
    try{
      if(!await approve().isDisabled())throw new Error('Production available before timing check resolved');
      await closeReview.focus();
    }finally{releaseFirst();}
    await dialog.getByText(mismatch,{exact:true}).scrollIntoViewIfNeeded();
    await dialog.getByText('Giới hạn timeline · '+longModel,{exact:true}).waitFor();
    if(!await closeReview.evaluate(button=>document.activeElement===button))
      throw new Error('Timing metadata check took keyboard focus');
    const modalGeometry=await dialog.locator('.ant-modal-body').evaluate(body=>{
      const footer=body.parentElement.querySelector('.ant-modal-footer').getBoundingClientRect();
      return {overflows:body.scrollWidth>body.clientWidth+1,footerVisible:footer.bottom<=window.innerHeight+1&&footer.top>=0};
    });
    if(modalGeometry.overflows||!modalGeometry.footerVisible)
      throw new Error('Long model label hides timing details or the approval control at 320×568');
    await page.waitForResponse(response=>new URL(response.url()).pathname==='/api/film/drafts');
    if(fitReads.length!==1)throw new Error('Same-version draft polling repeated the metadata check');
    if(!await approve().isDisabled()||pending.length)throw new Error('Unfit 30s storyboard allowed production');

    await dialog.getByRole('button',{name:'Xem sau',exact:true}).click();
    seconds=12;
    await page.reload({waitUntil:'networkidle',timeout:60000});
    dialog=await open();
    await approve().and(page.locator(':enabled')).waitFor();
    currentSha='d'.repeat(64);
    await approve().click();
    await dialog.getByText(stale,{exact:true}).waitFor();
    if(fitReads.length!==2||pending.length!==1||pending[0].fit_sha!==fitSha||pending[0].sha256!==storyboardSha())
      throw new Error('Approval did not bind reviewed storyboard and checked model');
    fitSha=currentSha;
    await dialog.getByRole('button',{name:'Kiểm tra lại model',exact:true}).click();
    await approve().and(page.locator(':enabled')).waitFor();
    await approve().click();
    await dialog.waitFor({state:'hidden'});
    if(fitReads.length!==3||pending.length!==2||pending[1].fit_sha!==currentSha)
      throw new Error('Expected explicit recheck and one valid retry after model change');
    // Timeline MATCH alone is not sufficient when a pinned character reference
    // cannot be consumed by the selected image model.
    reference=true;
    fitSha=currentSha='f'.repeat(64);
    await page.reload({waitUntil:'networkidle',timeout:60000});
    dialog=await open();
    await dialog.getByText('Model tạo ảnh không hỗ trợ bộ ảnh.',{exact:true}).waitFor();
    if(!await approve().isDisabled()||pending.length!==2)
      throw new Error('Timing match bypassed image reference fit');
    referenceState='MATCH';
    await dialog.getByRole('button',{name:'Kiểm tra lại model',exact:true}).click();
    await dialog.getByText('Bộ ảnh khớp giới hạn. Chưa kiểm tra inference.',{exact:true}).waitFor();
    await approve().and(page.locator(':enabled')).waitFor();
    await approve().click();
    await dialog.waitFor({state:'hidden'});
    if(pending.length!==3||pending[2].fit_sha!==fitSha)
      throw new Error('Reference-compatible image assignment proof must be submitted');
    console.log('Deferred authored motion + pinned reference fit: exact approval guard and recheck PASS');
  }finally{await page.close();}
}
