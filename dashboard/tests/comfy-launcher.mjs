import assert from 'node:assert/strict';

// This fixture must not issue real launcher/inference calls.
export async function testComfyLauncher(browser,origin){
  const page=await browser.newPage({viewport:{width:320,height:568},reducedMotion:'reduce'});
  try{
    const stale='old_comfy';
    const profile=(id,base_url,extra={})=>({id,provider:'comfyui',enabled:true,base_url,...extra});
    const valid=profile('comfy_ipv4','http://127.0.0.1:8188');
    const alternate=profile('comfy_localhost','http://localhost:8190');
    const ineligible=[profile('comfy_ipv6','http://[::1]:8188'),
      profile('comfy_disabled','http://127.0.0.1:8191',{enabled:false}),
      profile('not_comfy','http://127.0.0.1:8188',{provider:'ollama'})];
    const initial={state:'STOPPED',configured:true,managed:false,can_manage:true,profile_id:stale,install_root:'D:/Portable-old'};
    let status=initial,reads=0,mode='error';
    const writes=[];
    let respond,releaseRetry;
    const firstRead=new Promise(resolve=>{respond=resolve;});
    const heldRetry=new Promise(resolve=>{releaseRetry=resolve;});
    await page.route('**/api/**',async route=>{
      const {pathname}=new URL(route.request().url());
      if(pathname==='/api/session')return route.fulfill({json:{csrf:'fixture'}});
      if(pathname==='/api/model-hub'){
        const read=++reads;
        if(read===1)await firstRead;
        if(read===3)await heldRetry;
        return mode==='error'?route.fulfill({status:503,json:{error:'unavailable'}}):
          route.fulfill({json:{profiles:mode==='ready'?[alternate,valid,...ineligible]:ineligible}});
      }
      if(pathname==='/api/ops/comfyui')return route.fulfill({json:status});
      if(pathname==='/api/ops/comfyui/config'){
        const config=route.request().postDataJSON();
        writes.push(config);
        status={...initial,...config};
        return route.fulfill({json:status});
      }
      if(route.request().method()!=='GET')throw new Error('Unexpected launcher action '+pathname);
      return route.fulfill({json:{}});
    });
    await page.goto(origin+'/dashboard/#/environment');
    const open=()=>page.getByRole('button',{name:'Cấu hình launcher',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'Cấu hình ComfyUI Portable'});
    const path=dialog.getByLabel('Thư mục ComfyUI Windows Portable',{exact:true});
    const select=dialog.getByRole('combobox',{name:'Hồ sơ ComfyUI trong Model Hub'});
    const retry=dialog.getByRole('button',{name:'Tải lại hồ sơ',exact:true});
    const save=dialog.getByRole('button',{name:'Lưu',exact:true});
    const enabledSave=save.and(page.locator(':enabled'));
    const loading=dialog.getByText('Đang đọc hồ sơ ComfyUI…',{exact:true});
    await open();
    await loading.waitFor();
    assert.ok(await save.isDisabled());
    await path.fill('F:/ComfyUI Portable');
    respond();
    await dialog.getByText('Không đọc được hồ sơ ComfyUI',{exact:true}).waitFor();
    assert.ok(await save.isDisabled(),'Failed catalog left Save enabled');
    await path.press('Enter');
    assert.equal(writes.length,0,'Enter bypassed a failed catalog read');
    mode='ready';
    await retry.click();
    await dialog.getByText('Hồ sơ ComfyUI đã lưu không còn khả dụng',{exact:true}).waitFor();
    assert.equal(await path.inputValue(),'F:/ComfyUI Portable','Retry overwrote the path');
    assert.ok(await save.isDisabled(),'Orphaned saved profile retained Save authorization');
    for(const [width,height] of [[320,568],[390,844],[640,410],[1280,850]]){
      await page.setViewportSize({width,height});
      await dialog.evaluate(el=>{
        const body=el.querySelector('.ant-modal-body');
        const footer=el.querySelector('.ant-modal-footer').getBoundingClientRect();
        if(body.scrollWidth>body.clientWidth+1||footer.right>innerWidth||footer.bottom>innerHeight)
          throw new Error('ComfyUI launcher overflow at '+innerWidth+'×'+innerHeight);
      });
    }
    await page.setViewportSize({width:320,height:568});
    await select.click();
    const options=page.locator('.ant-select-dropdown:visible .ant-select-item-option-content');
    if(await options.filter({hasText:/comfy_ipv6|comfy_disabled|not_comfy/}).count())
      throw new Error('Launcher offered a profile the Portable backend cannot use');
    await options.filter({hasText:alternate.id}).click();
    // The controlled Select and the separate modal footer update after Form.useWatch.
    await enabledSave.waitFor();
    try{
      await retry.click();
      await loading.waitFor();
      assert.ok(await save.isDisabled(),'A selected profile was saveable during the read-only retry');
      assert.equal(await path.inputValue(),'F:/ComfyUI Portable','Loading cleared the typed path');
      assert.equal(writes.length,0,'Starting a retry wrote launcher configuration');
    }finally{releaseRetry();}
    await enabledSave.waitFor();
    assert.equal(await path.inputValue(),'F:/ComfyUI Portable');
    assert.equal(writes.length,0,'Retry or selecting a profile changed the launcher');
    await save.click();
    await dialog.waitFor({state:'hidden'});
    assert.deepEqual(writes,[{profile_id:alternate.id,install_root:'F:/ComfyUI Portable'}]);
    await open();
    await enabledSave.waitFor();
    assert.equal(await path.inputValue(),'F:/ComfyUI Portable','Valid saved launcher path was not restored');
    await dialog.getByRole('button',{name:'Hủy',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
    mode='empty';
    status={...initial,state:'UNCONFIGURED',configured:false,profile_id:undefined,install_root:undefined};
    await page.getByRole('button',{name:'Kiểm tra ComfyUI',exact:true}).click();
    await page.getByText('Chưa cấu hình',{exact:true}).waitFor();
    await open();
    await dialog.getByText('Chưa có hồ sơ dùng được cho launcher',{exact:true}).waitFor();
    assert.ok(await save.isDisabled());
    assert.equal(writes.length,1);
    console.log('ComfyUI launcher profile recovery: responsive, explicit save and read-only retry: PASS');
  }finally{await page.close();}
}
