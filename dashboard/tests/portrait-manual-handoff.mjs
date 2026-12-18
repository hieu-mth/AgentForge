import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {once} from 'node:events';
import {createServer} from 'node:http';

// A few color frames, H.264 MP4; no owner footage. In the API integration
// fixture, FFmpeg produces and verifies the actual 1080×1920 derivative.
const bytes=Buffer.from('AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAMsbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAAH0AAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAld0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAAH0AAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAABAAAAAQAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAB9AAAAAAABAAAAAAHPbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAwAAAABgBVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABem1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAATpzdGJsAAAAtnN0c2QAAAAAAAAAAQAAAKZhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAABAAEABIAAAASAAAAAAAAAABFUxhdmM2MS4xOS4xMDEgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAALGF2Y0MBQsAK/+EAFWdCwAraewEQAAADABAAAAMDAPEiagEABGjOD8gAAAAQcGFzcAAAAAEAAAABAAAAFGJ0cnQAAAAAAACgQAAAAAAAAAAYc3R0cwAAAAAAAAABAAAAAwAAAgAAAAAUc3RzcwAAAAAAAAABAAAAAQAAABxzdHNjAAAAAAAAAAEAAAABAAAAAwAAAAEAAAAgc3RzegAAAAAAAAAAAAAAAwAAAm8AAAAJAAAACQAAABRzdGNvAAAAAAAAAAEAAANcAAAAYXVkdGEAAABZbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAsaWxzdAAAACSpdG9vAAAAHGRhdGEAAAABAAAAAExhdmY2MS43LjEwMwAAAAhmcmVlAAACiW1kYXQAAAJUBgX//1DcRem95tlIt5Ys2CDZI+7veDI2NCAtIGNvcmUgMTY0IHIzMTA4IDMxZTE5ZjkgLSBILjI2NC9NUEVHLTQgQVZDIGNvZGVjIC0gQ29weWxlZnQgMjAwMy0yMDIzIC0gaHR0cDovL3d3dy52aWRlb2xhbi5vcmcveDI2NC5odG1sIC0gb3B0aW9uczogY2FiYWM9MCByZWY9MSBkZWJsb2NrPTA6MDowIGFuYWx5c2U9MDowIG1lPWRpYSBzdWJtZT0wIHBzeT0xIHBzeV9yZD0xLjAwOjAuMDAgbWl4ZWRfcmVmPTAgbWVfcmFuZ2U9MTYgY2hyb21hX21lPTEgdHJlbGxpcz0wIDh4OGRjdD0wIGNxbT0wIGRlYWR6b25lPTIxLDExIGZhc3RfcHNraXA9MSBjaHJvbWFfcXBfb2Zmc2V0PTAgdGhyZWFkcz0xIGxvb2thaGVhZF90aHJlYWRzPTEgc2xpY2VkX3RocmVhZHM9MCBucj0wIGRlY2ltYXRlPTEgaW50ZXJsYWNlZD0wIGJsdXJheV9jb21wYXQ9MCBjb25zdHJhaW5lZF9pbnRyYT0wIGJmcmFtZXM9MCB3ZWlnaHRwPTAga2V5aW50PTI1MCBrZXlpbnRfbWluPTI0IHNjZW5lY3V0PTAgaW50cmFfcmVmcmVzaD0wIHJjPWNyZiBtYnRyZWU9MCBjcmY9MjMuMCBxY29tcD0wLjYwIHFwbWluPTAgcXBtYXg9NjkgcXBzdGVwPTQgaXBfcmF0aW89MS40MCBhcT0wAIAAAAATZYiEOhGKAAIIMcAAQbo4AAgP4AAAAAVBmiAmlAAAAAVBmkAqlA==','base64');
const videoSha=createHash('sha256').update(bytes).digest('hex');

export async function checkPortraitManualHandoff(browser,origin){
  const path='/api/publishing/local-portraits';
  const editions=['a','b'].map((letter,index)=>{
    const id='p-'+letter.repeat(64);
    return {edition_id:id,video_sha:videoSha,width:1080,height:1920,title:index?'Bản Ánh sáng':'Bản Xem thử',
      status:'LOCAL_ONLY',preview_url:path+'/'+id+'/preview',source_url:path+'/'+id+'/source',
      download_filename:`clip-doc-${videoSha.slice(0,16)}.mp4`,audio_track_present:false,frames:96,fps:24,
      stream_seconds:4,speed_percent:100,burn_captions:false,captions_attachment:null};
  });
  const [first,second]=editions;
  const downloadedUrls=[],outside=[],writes=[],masterRequests=[];
  const json=(res,data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
  // Serve real bytes over HTTP; Chromium may bypass request interception for downloads.
  const server=createServer(async(req,res)=>{
    const {pathname}=new URL(req.url,origin);
    if(pathname.startsWith('/dashboard/')){
      try{
        const asset=await fetch(origin+pathname);
        const body=Buffer.from(await asset.arrayBuffer());
        res.writeHead(asset.status,{'Content-Type':asset.headers.get('content-type')??'text/plain'});
        return res.end(body);
      }catch{return json(res,{},502);}
    }
    if(req.method!=='GET'){writes.push(pathname);return json(res,{},403);}
    if(pathname===path)return json(res,{editions});
    const selected=editions.find(row=>path+'/'+row.edition_id===pathname);
    if(selected)return json(res,selected);
    if(pathname===first.preview_url){
      downloadedUrls.push(pathname);
      res.writeHead(200,{'Content-Type':'video/mp4','Content-Length':bytes.length,
        'Content-Disposition':`inline; filename="${first.download_filename}"`});
      return res.end(bytes);
    }
    if(pathname===first.source_url){masterRequests.push(pathname);return json(res,{},404);}
    return json(res,pathname==='/api/session'?{csrf:'fixture'}:{});
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const fixtureOrigin='http://127.0.0.1:'+server.address().port;
  let page;
  try{
    page=await browser.newPage({viewport:{width:320,height:650},reducedMotion:'reduce',acceptDownloads:true});
    await page.addInitScript(()=>{
      let value='';
      Object.defineProperty(navigator,'clipboard',{configurable:true,
        value:{writeText:async text=>{value=text;},readText:async()=>value}});
    });
    await page.route('**/*',route=>{
      const host=new URL(route.request().url()).origin;
      if(host!==fixtureOrigin){outside.push(host);return route.abort();}
      return route.continue();
    });
    await page.goto(fixtureOrigin+'/dashboard/#/channels');
    const selector=page.getByRole('combobox',{name:'Chọn hồ sơ bản dọc',exact:true});
    async function inspect(title){
      await selector.click();
      await page.locator('.ant-select-dropdown:visible .ant-select-item-option-content').filter({hasText:title}).click();
    }
    await inspect(first.title);
    const saved=page.getByRole('region',{name:'Bản dọc đã lưu',exact:true});
    const download=saved.getByRole('link',{name:'Tải MP4',exact:true});
    await download.getByText('Tải MP4',{exact:true}).waitFor();
    assert.equal(await download.getAttribute('href'),first.preview_url);
    assert.equal(await download.getAttribute('download'),first.download_filename);
    assert.equal(await saved.getByRole('link',{name:'Xem bản dựng gốc',exact:true}).getAttribute('href'),first.source_url);
    const [file]=await Promise.all([page.waitForEvent('download'),download.click()]);
    assert.equal(file.suggestedFilename(),first.download_filename);
    assert.equal(createHash('sha256').update(await readFile(await file.path())).digest('hex'),videoSha);
    assert.deepEqual(downloadedUrls,[first.preview_url]);
    assert.deepEqual(masterRequests,[]);

    const guide=saved.getByText('Chuẩn bị đăng thủ công',{exact:true});
    await guide.click();
    await saved.getByText('MP4 này không có track âm thanh.',{exact:true}).waitFor();
    await saved.getByText(/Không có SRT đi kèm bản dọc này/).waitFor();
    const text=saved.getByRole('textbox',{name:'Mô tả bài đăng (không bắt buộc)',exact:true});
    const copy=saved.getByRole('button',{name:'Sao chép mô tả',exact:true});
    assert.equal(await text.inputValue(),'');
    assert.ok(await copy.isDisabled());
    await text.fill('Một caption thử không được lưu.');
    await copy.click();
    await saved.getByRole('status').filter({hasText:'Đã sao chép mô tả bài đăng.'}).waitFor();
    assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),'Một caption thử không được lưu.');
    for(const [label,href] of [['TikTok Studio','https://www.tiktok.com/tiktokstudio'],
      ['YouTube Studio','https://studio.youtube.com/'],['Meta Business Suite','https://business.facebook.com/']]){
      const link=saved.getByRole('link',{name:'Mở '+label,exact:true});
      assert.equal(await link.getAttribute('href'),href);
      assert.equal(await link.getAttribute('target'),'_blank');
      assert.match(await link.getAttribute('rel'),/noreferrer/);
    }
    await saved.getByText('Mã kiểm tra tệp MP4',{exact:true}).click();
    await saved.getByText(videoSha,{exact:true}).waitFor();
    for(const [width,height] of [[320,650],[390,844],[640,410],[1280,900]]){
      await page.setViewportSize({width,height});
      if(await saved.evaluate(node=>node.scrollWidth>node.clientWidth+1||document.documentElement.scrollWidth>innerWidth+1))
        throw new Error('Manual handoff overflows at '+width+'×'+height);
    }
    await inspect(second.title);
    // Two local records may identify identical bytes. Never carry the scoped
    // clipboard draft over to the other record even in that case.
    await download.and(page.locator(`[href="${second.preview_url}"]`)).waitFor();
    await guide.click();
    await text.waitFor();
    assert.equal(await text.inputValue(),'');
    assert.deepEqual(writes,[]);
    assert.deepEqual(outside,[]);
    console.log('Manual portrait handoff: exact MP4 download, transient caption and no external network at 320px: PASS');
  }finally{
    await page?.close();
    await new Promise(resolve=>server.close(resolve));
  }
}
