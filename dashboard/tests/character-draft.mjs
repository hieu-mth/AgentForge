import assert from 'node:assert/strict';

// Exercise the real authenticated character registry and versioned save, not an echo of the POST body.
export async function testCharacterDraft(browser, origin, ownerCode){
  const context=await browser.newContext({viewport:{width:1280,height:850},reducedMotion:'reduce'});
  try{
    const login=await context.request.post(origin+'/api/login',{headers:{Origin:origin},data:{code:ownerCode}});
    assert.ok(login.ok(),'Character fixture Owner login failed');
    const headers={Origin:origin,'X-CSRF-Token':(await login.json()).csrf};
    async function seed(character){
      const saved=await context.request.post(origin+'/api/characters/save',{
        headers,data:{ack:'SAVE_CHARACTER',character},
      });
      assert.ok(saved.ok(),await saved.text());
      return (await saved.json()).character;
    }
    const prop=await seed({name:'Điện thoại thử',kind:'prop',relationships:[]});
    const relationships=[{target_id:prop.id,label:'Giấu điện thoại'}];
    const cat=await seed({name:'Mèo thử',kind:'animal',relationships});
    async function readCharacter(){
      const response=await context.request.get(origin+'/api/characters');
      assert.ok(response.ok());
      return (await response.json()).characters.find(row=>row.id===cat.id);
    }
    assert.deepEqual((await readCharacter()).relationships,relationships);
    const page=await context.newPage();
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(origin+'/dashboard/#/projects');
    await page.locator('.af-sidebar').getByRole('menuitem',{name:/Nhân vật/}).click();
    const card=label=>page.locator('.character-collection .ant-card-small')
      .filter({has:page.getByText(label,{exact:true})});
    const editor=page.getByRole('dialog',{name:'Chỉnh sửa nhân vật'});
    const name=editor.getByLabel('Tên nhân vật',{exact:true});
    const open=label=>card(label).getByRole('button',{name:'Xem / Sửa',exact:true}).click();
    const discard=page.getByRole('dialog',{name:'Bỏ thay đổi chưa lưu?'});
    const unloadBlocked=()=>page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})));
    await open(cat.name);
    await name.waitFor();
    assert.equal(await unloadBlocked(),false,'An unchanged existing character blocked reload');
    await name.fill('Thay đổi tạm');
    await name.fill(cat.name);
    await page.keyboard.press('Escape');
    await editor.waitFor({state:'hidden'});
    assert.equal(await unloadBlocked(),false,'Reverting a field left the draft guarded');

    await open(cat.name);
    await name.fill('Mèo đã sửa');
    await page.waitForFunction(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})));
    for(const [width,height] of [[320,568],[390,844],[640,410],[1280,850]]){
      await page.setViewportSize({width,height});
      await editor.evaluate(el=>{
        const body=el.querySelector('.ant-modal-body'),footer=el.querySelector('.ant-modal-footer').getBoundingClientRect();
        if(body.scrollWidth>body.clientWidth+1||footer.left<0||footer.right>innerWidth||footer.top<0||footer.bottom>innerHeight)
          throw new Error('Character editor footer or body clipped at '+innerWidth+'×'+innerHeight);
      });
    }
    await page.setViewportSize({width:320,height:568});
    await page.goBack();
    await discard.getByRole('button',{name:'Ở lại chỉnh sửa',exact:true}).click();
    await discard.waitFor({state:'hidden'});
    await page.waitForURL('**/#/characters');
    assert.equal(await name.inputValue(),'Mèo đã sửa','Cancelling Back lost the unsaved name');
    assert.equal((await readCharacter()).version,cat.version,'Back changed the stored character');
    // Keep the relationship panel closed for this entire save.
    assert.equal(await editor.getByLabel('Mô tả quan hệ',{exact:true}).isVisible(),false);
    await editor.getByRole('button',{name:'Lưu nhân vật',exact:true}).click();
    await editor.waitFor({state:'hidden'});
    const written=await readCharacter();
    assert.equal(written.name,'Mèo đã sửa');
    assert.equal(written.version,cat.version+1);
    assert.deepEqual(written.relationships,relationships,'Saving only a name dropped collapsed relationships');
    await card(written.name).getByText('Điện thoại thử: Giấu điện thoại',{exact:true}).waitFor();
    assert.equal(await unloadBlocked(),false,'A successful save left the draft guarded');

    await open(written.name);
    const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL4sAAAAASUVORK5CYII=','base64');
    await editor.getByLabel('Nhập ảnh Chính diện / chân dung',{exact:true})
      .setInputFiles({name:'fixture.png',mimeType:'image/png',buffer:png});
    await editor.getByRole('img',{name:'Chính diện / chân dung',exact:true}).waitFor();
    await page.evaluate(()=>{location.hash='#/projects';});
    await discard.getByRole('button',{name:'Bỏ thay đổi',exact:true}).click();
    await page.waitForURL('**/#/projects');
    await editor.waitFor({state:'hidden'});
    const afterDiscard=await readCharacter();
    assert.equal(afterDiscard.version,written.version,'Discard of a local-only image changed stored metadata');
    assert.equal(afterDiscard.reference_pack,undefined,'Discard of a local-only image created a preview');
    assert.deepEqual(afterDiscard.relationships,relationships);

    // An untouched create form can be left without a meaningless prompt.
    await page.evaluate(()=>{location.hash='#/characters';});
    await page.getByRole('button',{name:'Tạo nhân vật',exact:true}).click();
    const create=page.getByRole('dialog',{name:'Tạo nhân vật',exact:true});
    const newName=create.getByLabel('Tên nhân vật',{exact:true});
    await newName.fill('Hồ sơ mới chưa lưu');
    await page.keyboard.press('Escape');
    await create.getByText('Bạn có thay đổi chưa lưu.',{exact:true}).waitFor();
    await create.getByRole('button',{name:'Tiếp tục chỉnh',exact:true}).click();
    assert.equal(await newName.inputValue(),'Hồ sơ mới chưa lưu','Immediate Escape lost a new name');
    await newName.clear();
    await page.evaluate(()=>{location.hash='#/projects';});
    await page.waitForURL('**/#/projects');
    await page.getByRole('dialog',{name:'Tạo nhân vật',exact:true}).waitFor({state:'hidden'});
    assert.equal(await discard.count(),0);
    await page.evaluate(()=>{location.hash='#/characters';});
    await open(written.name);
    await name.fill('Thay đổi khi hết phiên');
    const logout=await context.request.post(origin+'/api/logout',{headers,data:{}});
    assert.ok(logout.ok());
    await editor.getByRole('button',{name:'Lưu nhân vật',exact:true}).click();
    await page.getByRole('heading',{name:'Đăng nhập',exact:true}).waitFor();
    assert.equal(await unloadBlocked(),false,'An expired session left the character route guarded');
    assert.equal(await discard.count(),0);
    const relogin=await context.request.post(origin+'/api/login',{headers:{Origin:origin},data:{code:ownerCode}});
    assert.ok(relogin.ok());
    assert.equal((await readCharacter()).version,written.version,'Expired save modified the record');
    assert.deepEqual((await readCharacter()).relationships,relationships);
    assert.deepEqual(errors,[]);
    console.log('Character editor: responsive footer, real SQLite relation preservation and draft routing: PASS');
  }finally{await context.close();}
}
