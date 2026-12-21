/** The production Studio performs the normal GET poll against a two-draft API fixture. */
export async function testStudioDraftPollSelection(browser,origin){
  const page=await browser.newPage({viewport:{width:320,height:568}});
  page.setDefaultTimeout(45000);
  try{
    const api='/api/film/drafts';
    const watchedTitle='Bản đang xem';
    const queuedTitle='Bản chạy nền';
    const watched={id:'a'.repeat(32),status:'STORYBOARD_REVIEW',stage:'STORYBOARD',
      updated_at:'2026-12-21T04:00:00Z',brief:{idea:watchedTitle,mode:'motion',ratio:'16:9',seconds:2},
      board:{title:watchedTitle,scenes:[{shot_id:'c'.repeat(32),description:'Cảnh đã lưu',seconds:2,frames:48}]}};
    const queued={id:'b'.repeat(32),status:'QUEUED',updated_at:'2026-12-21T03:30:00Z',
      brief:{idea:queuedTitle,mode:'motion',ratio:'16:9',seconds:2}};
    let checkpoint=0,draftWrites=0;
    await page.route('**/api/**',route=>{
      const request=route.request(),path=new URL(request.url()).pathname;
      if(path.startsWith(api)&&request.method()!=='GET'){
        draftWrites++;
        return route.fulfill({status:405,json:{error:'unexpected fixture mutation'}});
      }
      const background=checkpoint?{...queued,status:'RUNNING',worker_active:true,stage:'MOTION',
        updated_at:'2026-12-21T0'+(4+checkpoint)+':00:00Z'}:queued;
      return route.fulfill({json:path===api?{drafts:[watched,background],checkpoint}:
        path==='/api/session'?{csrf:'poll-selection-fixture'}:
        path==='/api/film/productions'?{episodes:[]}:
        path==='/api/model-hub'?{revision:1,profiles:[],routes:[]}:
        path==='/api/characters'?{characters:[]}:{} });
    });
    const headers=page.locator('.draft-list .ant-collapse-header');
    const watchedHeader=headers.filter({hasText:watchedTitle});
    const queuedHeader=headers.filter({hasText:queuedTitle});
    const summary=page.locator('.draft-list .ant-collapse-item').filter({hasText:watchedTitle})
      .getByText('Tiến độ từng cảnh',{exact:true});
    function nextCheckpoint(){
      const next=++checkpoint;
      return page.waitForResponse(async response=>response.ok()&&response.request().method()==='GET'&&
        new URL(response.url()).pathname===api&&(await response.json()).checkpoint===next);
    }
    await page.goto(origin+'/dashboard/#/media-studio',{waitUntil:'networkidle',timeout:60000});
    await summary.focus();
    const focusedNode=await summary.elementHandle();
    const reorder=nextCheckpoint();
    await reorder;
    await page.waitForFunction(title=>document.querySelector('.draft-list .draft-row-label strong')?.textContent===title,queuedTitle);
    if(await watchedHeader.getAttribute('aria-expanded')!=='true'||await queuedHeader.getAttribute('aria-expanded')!=='false'
      ||!await focusedNode.evaluate(node=>node.isConnected&&node===document.activeElement))
      throw new Error('Studio draft poll switched the automatically expanded draft or took focus');

    await watchedHeader.click();
    const afterClose=nextCheckpoint();
    await afterClose;
    // The updated checkpoint renders a different status timestamp even though it remains first.
    await page.waitForFunction(node=>node.querySelector('time')?.dateTime==='2026-12-21T06:00:00Z',
      await queuedHeader.elementHandle());
    if(await watchedHeader.getAttribute('aria-expanded')!=='false'
      ||await queuedHeader.getAttribute('aria-expanded')!=='false'||draftWrites)
      throw new Error('Studio draft poll reopened a manually closed draft or wrote to the API');
    await watchedHeader.click();
    await summary.waitFor();
    console.log('Studio draft polls preserve focused review and respect manual collapse: PASS');
  }finally{await page.close();}
}
