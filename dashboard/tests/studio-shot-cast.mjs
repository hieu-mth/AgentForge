/** Check the pinned shot-cast editor on the built Studio at a compact viewport. */
export async function testStudioShotCast(browser,origin){
  const page=await browser.newPage({viewport:{width:320,height:568}});
  page.setDefaultTimeout(40000);
  try{
    const id='a'.repeat(32), bap='b'.repeat(32), lan='c'.repeat(32), ref={role:'primary',sha256:'d'.repeat(64)};
    const edits=[], approvals=[];
    const shot=(i,ids,extra={})=>({shot_id:String(i+1).repeat(32),description:'Nội dung '+(i+1),
      image_prompt:'Keyframe '+(i+1),motion_prompt:'Motion '+(i+1),frames:48,seconds:2,character_ids:ids,...extra});
    let draft={id,status:'STORYBOARD_REVIEW',stage:'STORYBOARD',worker_active:false,storyboard_version:1,
      storyboard_sha:'a'.repeat(64),updated_at:'2026-12-21T12:00:00Z',
      brief:{idea:'Kiểm tra nhân vật trong khung',seconds:6,scene_count:3,mode:'motion',ratio:'16:9'},
      audio_plan:{engine:'fixture'},cast:{[bap]:{name:'Bắp'},[lan]:{name:'Lan'}},
      character_reference:{character_id:bap,revision:1,mode:'angle',images:[ref]},
      board:{title:'Kiểm tra nhân vật trong khung',continuity:'Cùng phòng',scenes:[shot(0,[]),
        shot(1,[bap],{reference_image:ref}),
        shot(2,[],{continuity_plan:{transition:'CONTINUE',start_state:'Ready',end_state:'Done'}})]}};
    await page.route('**/api/**',route=>{
      const request=route.request(),path=new URL(request.url()).pathname;
      if(path.endsWith('/storyboard-edit')){
        const payload=request.postDataJSON();
        edits.push(payload);
        const scenes=[...draft.board.scenes];
        scenes[payload.index]={...scenes[payload.index],character_ids:payload.character_ids,
          ...(payload.character_ids.includes(bap)?{reference_image:ref}:{reference_image:undefined})};
        draft={...draft,storyboard_sha:'e'.repeat(64),storyboard_version:2,board:{...draft.board,scenes}};
        return route.fulfill({json:draft});
      }
      if(path.endsWith('/storyboard-approve')){
        approvals.push(request.postDataJSON());
        draft={...draft,status:'QUEUED'};
        return route.fulfill({json:draft});
      }
      const data=path==='/api/session'?{csrf:'local-cast-fixture'}:
        path==='/api/film/drafts'?{drafts:[draft]}:
        path==='/api/film/productions'?{episodes:[]}:
        path==='/api/model-hub'?{revision:1,profiles:[],routes:[]}:
        path==='/api/characters'?{characters:[]}:{};
      return route.fulfill({json:data});
    });
    await page.goto(origin+'/dashboard/#/media-studio',{waitUntil:'networkidle',timeout:60000});
    await page.getByRole('region',{name:'Bàn dựng',exact:true})
      .getByRole('button',{name:'Mở storyboard',exact:true}).click();
    const review=page.getByRole('dialog',{name:'Kiểm tra nhân vật trong khung',exact:true});
    await review.getByText('Chưa gắn ảnh tham chiếu Bắp',{exact:true}).waitFor();
    await review.getByRole('button',{name:'Sửa cảnh',exact:true}).click();
    const editor=page.getByRole('dialog',{name:'Sửa cảnh 1',exact:true});
    const bapPicker=editor.getByRole('checkbox',{name:'Bắp',exact:true});
    const save=editor.getByRole('button',{name:'Lưu cảnh',exact:true});
    await bapPicker.scrollIntoViewIfNeeded();
    if(await bapPicker.isChecked())throw new Error('Empty AI cast was silently filled');
    const fits=await editor.locator('.ant-modal-body').evaluate(body=>{
      const footer=body.parentElement.querySelector('.ant-modal-footer').getBoundingClientRect();
      return body.scrollWidth<=body.clientWidth+1&&footer.bottom<=window.innerHeight+1&&footer.top>=0;
    });
    if(!fits)throw new Error('Cast correction or Save action outside compact screen');
    await bapPicker.check();
    await save.click();
    await editor.waitFor({state:'hidden'});
    await review.getByText('Đã gắn ảnh tham chiếu Bắp',{exact:true}).waitFor();
    if(edits.length!==1||edits[0].character_ids.join()!==bap||edits[0].sha256!=='a'.repeat(64)||
       edits[0].index!==0||approvals.length)
      throw new Error('Cast correction changed another shot, missed revision, or auto-approved');
    const third=review.getByRole('navigation',{name:'Danh sách cảnh'}).getByRole('button',{name:/Nội dung 3/});
    await third.click();
    await review.getByText('Chuyển động lấy frame cuối shot trước',{exact:true}).waitFor();
    if(await review.getByText('Chưa gắn ảnh tham chiếu Bắp',{exact:true}).count())
      throw new Error('CONTINUE shown as missing a direct keyframe reference');
    const approval=review.getByRole('button',{name:'Duyệt và bắt đầu sản xuất',exact:true});
    await approval.click();
    await review.waitFor({state:'hidden'});
    if(approvals.length!==1||approvals[0].sha256!=='e'.repeat(64))
      throw new Error('Explicit approval stale or missed revised storyboard SHA');
    console.log('Studio shot cast: 320px safe, no reference/CONTINUE distinct, reapproval binds corrected cut: PASS');
  }finally{await page.close();}
}
