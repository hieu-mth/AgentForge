/** Production dashboard copy and opt-in; all review traffic is intercepted. */
export async function testStudioReviewProvenance(browser,origin){
  const page=await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(40000);
  try{
    const id='b'.repeat(32), shot='c'.repeat(32), sha='d'.repeat(64), video='e'.repeat(64), asset='f'.repeat(64);
    const legacy={video_sha:video,storyboard_sha:sha,model_id:'fixture',verdict:'PASS',
      summary:'Kết quả lấy mẫu',issues:[],repair_hint:''};
    let job={id,status:'REVIEW',stage:'RENDER',worker_active:false,storyboard_version:1,storyboard_sha:sha,
      video_sha:video,updated_at:'2026-12-21T12:00:00Z',visual_reviews:{[shot]:legacy},
      brief:{idea:'Kiểm nguồn đánh giá',seconds:6,scene_count:1,mode:'still',ratio:'16:9'},
      board:{title:'Kiểm nguồn đánh giá',continuity:'Room',scenes:[{shot_id:shot,asset,owner_image_sha:asset,
        description:'Ảnh chủ dự án chọn',image_prompt:'Fixture',motion_prompt:'Fixture',character_ids:[],
        frames:144,seconds:6}]}};
    const writes=[];
    await page.route('**/api/**',route=>{
      const request=route.request(),path=new URL(request.url()).pathname;
      if(/\/visual-review(?:-batch)?$/.test(path)){
        writes.push({path,body:request.postDataJSON()});
        job={...job,visual_reviews:{[shot]:{...legacy,still_evidence:'OWNER_SUPPLIED_STILL',canonical_reference_compared:false}}};
        return route.fulfill({json:job});
      }
      const data=path==='/api/session'?{csrf:'local-provenance-fixture'}:
        path==='/api/film/drafts'?{drafts:[job]}:
        path==='/api/film/productions'?{episodes:[]}:
        path==='/api/model-hub'?{revision:1,profiles:[],routes:[]}:
        path==='/api/characters'?{characters:[]}:{};
      return route.fulfill({json:data});
    });
    await page.goto(origin+'/dashboard/#/media-studio',{waitUntil:'networkidle',timeout:60000});
    await page.getByRole('button',{name:'Xem storyboard',exact:true}).click();
    const storyboard=page.getByRole('dialog',{name:'Kiểm nguồn đánh giá',exact:true});
    await storyboard.getByText('AI đánh giá frame mẫu · Frame mẫu nhất quán',{exact:true}).waitFor();
    await storyboard.getByText('Báo cáo cũ không ghi rõ nguồn ảnh. Không đối chiếu ảnh nhận diện riêng.',{exact:true}).waitFor();
    await storyboard.getByRole('button',{name:'AI đánh giá tối đa 8 cảnh chưa kiểm tra',exact:true}).click();
    const batch=page.getByRole('dialog').filter({hasText:'Đánh giá các cảnh chưa kiểm tra?'});
    await batch.getByText(/ảnh nguồn của cảnh nếu có \(kể cả ảnh bạn chọn\).*Không gửi thêm ảnh nhận diện đã khóa/).waitFor();
    if(writes.length)throw new Error('Batch consent auto-dispatched');
    await batch.getByRole('button',{name:'Hủy',exact:true}).click();
    await batch.waitFor({state:'hidden'});
    await storyboard.getByRole('button',{name:'AI đánh giá cảnh',exact:true}).click();
    const single=page.getByRole('dialog').filter({hasText:'AI đánh giá cảnh 1?'});
    await single.getByText(/ảnh nguồn của cảnh nếu có \(kể cả ảnh bạn chọn\).*Không gửi thêm ảnh nhận diện đã khóa/).waitFor();
    if(writes.length)throw new Error('Opening or canceling consent sent review data');
    await single.getByRole('button',{name:'Đánh giá bằng AI',exact:true}).click();
    await storyboard.getByText('Ảnh nguồn do bạn chọn và frame mẫu. Không đối chiếu ảnh nhận diện riêng.',{exact:true}).waitFor();
    if(writes.length!==1||writes[0].body.allow_cloud!==true||writes[0].body.video_sha!==video||
       writes[0].body.sha256!==sha||writes[0].body.index!==0)
      throw new Error('Review consent did not bind to the displayed version');
    console.log('Sampled review provenance: legacy and owner copy, no canonical claim, explicit cloud consent: PASS');
  }finally{await page.close();}
}
