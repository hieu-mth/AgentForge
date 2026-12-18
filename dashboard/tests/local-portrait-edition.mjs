export async function checkLocalPortraitEdition(browser,origin,fixture){
  const page=await browser.newPage({viewport:{width:320,height:650}});
  const id='8'.repeat(32),videoSha='b'.repeat(64),receipt='c'.repeat(64),proof='d'.repeat(64);
  const asset='a'.repeat(24)+'-'+videoSha;
  const api='/api/film/drafts/'+id;
  const local='/api/publishing/local-portraits';
  const variant=api+'/portrait-'+asset;
  const editionId='p-'+'e'.repeat(64);
  const edition={edition_id:editionId,video_sha:videoSha,status:'LOCAL_ONLY',title:'Bản dọc đã kiểm tra',
    preview_url:local+'/'+editionId+'/preview',source_url:local+'/'+editionId+'/source',
    frames:96,fps:24,stream_seconds:4,speed_percent:100,burn_captions:false,captions_attachment:null};
  const draft={id,brief:{idea:edition.title,mode:'motion',ratio:'16:9',scene_count:2,seconds:4},
    board:{title:edition.title,scenes:[{description:'Bắp ngẩng đầu',frames:48},{description:'Bắp quay lại',frames:48}]},
    status:'APPROVED',stage:'VERIFY',storyboard_version:1,video_sha:'f'.repeat(64),receipt_sha:receipt,
    created_at:'2026-06-20T03:00:00Z'};
  let saved=0, requestedVariant=0, unexpectedMutations=0;
  try{
    await page.route('**/api/**',route=>{
      const request=route.request(), name=new URL(request.url()).pathname;
      if(request.method()==='POST'&&name===api+'/portrait'){
        requestedVariant++;
        return route.fulfill({json:{url:variant,video_sha:videoSha,source_sha:draft.video_sha,
          portrait_receipt_sha:proof,speed_percent:100,audio_track_present:false}});
      }
      if(request.method()==='POST'&&name===local){
        const data=request.postDataJSON();
        if(request.headers()['x-csrf-token']!=='fixture'||data.draft_id!==id||data.portrait_asset!==asset||
          data.receipt_sha!==receipt||data.portrait_receipt_sha!==proof||data.ack!=='SAVE_PORTRAIT_LOCAL'||
          data.owner_watched!==true||data.rights_attested!==true)
          throw new Error('Local edition was not explicitly confirmed for the exact preview');
        saved++;
        return route.fulfill({json:edition});
      }
      if(request.method()!=='GET'){unexpectedMutations++;return route.fulfill({status:403,json:{}});}
      if([api+'/preview-'+draft.video_sha+'-'+receipt,variant,edition.preview_url,edition.source_url].includes(name))
        return route.fulfill({contentType:'video/webm',body:fixture});
      if(name===local)return route.fulfill({json:{editions:saved?[edition]:[]}});
      if(name===local+'/'+editionId)return route.fulfill({json:edition});
      return route.fulfill({json:name==='/api/session'?{csrf:'fixture'}:
        name==='/api/film/drafts'?{drafts:[draft]}:
        name==='/api/film/productions'?{episodes:[]}:
        name==='/api/publishing'?{releases:[]}:{}});
    });
    await page.goto(origin+'/dashboard/#/media-studio');
    await page.getByRole('tab',{name:'Đã kết thúc',exact:true}).click();
    const row=page.getByRole('tab',{name:/^Bản dọc đã kiểm tra/});
    await row.getByRole('button',{name:'Xem video',exact:true}).click();
    const preview=page.getByRole('dialog',{name:edition.title,exact:true});
    await preview.getByText('Xuất clip dọc 9:16',{exact:true}).click();
    await preview.getByRole('button',{name:'Tạo bản dọc để xem',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('video[aria-label="Xem bản dọc đã xuất"]')?.readyState>=2);
    await preview.getByText('Lưu hồ sơ bản dọc trên máy · Không đăng',{exact:true}).click();
    const button=preview.getByRole('button',{name:'Lưu hồ sơ bản dọc trên máy',exact:true});
    if(await button.isEnabled()||saved)throw new Error('Playing a derivative must not save a local edition');
    await preview.getByRole('checkbox',{name:'Tôi đã xem bản dọc này',exact:true}).check();
    if(await button.isEnabled())throw new Error('Local edition was enabled without rights confirmation');
    await preview.getByRole('checkbox',{name:'Tôi có quyền sử dụng hình và tiếng',exact:true}).check();
    if(saved)throw new Error('Confirmations must not submit a local edition without explicit save');
    await button.click();
    await preview.getByText('Đã lưu hồ sơ bản dọc trên máy. Chưa đăng.',{exact:true}).waitFor();
    await preview.getByRole('link',{name:'Xem trong Kênh xuất bản',exact:true}).click();
    await page.getByRole('combobox',{name:'Chọn hồ sơ bản dọc',exact:true}).click();
    await page.locator('.ant-select-dropdown:visible').getByText(/Bản dọc đã kiểm tra/).click();
    const savedCard=page.getByRole('region',{name:'Bản dọc đã lưu',exact:true});
    await savedCard.getByText('1080 × 1920 · 4 s · 1× · Không kèm phụ đề',{exact:true}).waitFor();
    await savedCard.getByRole('button',{name:'Xem đúng bản dọc đã lưu',exact:true}).click();
    const video=savedCard.locator('video');
    await page.waitForFunction(()=>document.querySelector('video[aria-label="Xem đúng bản dọc đã lưu"]')?.readyState>=2);
    if(new URL(await video.evaluate(node=>node.currentSrc)).pathname!==edition.preview_url||
        await savedCard.getByRole('link',{name:'Tải MP4',exact:true}).getAttribute('href')!==edition.preview_url||
        await savedCard.getByRole('link',{name:'Xem bản dựng gốc',exact:true}).getAttribute('href')!==edition.source_url)
      throw new Error('Publishing must point to the reviewed derivative and the separate source, not a substituted file');
    if(unexpectedMutations||saved!==1||requestedVariant!==1||
        await savedCard.evaluate(node=>node.scrollWidth>node.clientWidth+1)||
        await savedCard.getByRole('button',{name:/YouTube|Đăng|Upload/i}).count())
      throw new Error('Offline edition overflowed or exposed platform action');
    console.log('Explicit offline portrait edition, exact playable MP4 and source at 320px: PASS');
  }finally{await page.close();}
}
