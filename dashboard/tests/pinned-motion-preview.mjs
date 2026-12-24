import { createHash } from 'node:crypto';

export const motionFixtureSha=bytes=>createHash('sha256').update(bytes).digest('hex');

export async function testPinnedMotionPreview(page,storyboard,draftId,reviewed,replacement){
  const endpoint='/api/film/drafts/'+draftId+'/motion-0';
  const sha=motionFixtureSha(reviewed);
  const pinned=endpoint+'-'+sha;
  const matching=url=>url.pathname.startsWith(endpoint);
  const requests=[];
  let current=reviewed;
  await page.route(matching,route=>{
    const path=new URL(route.request().url()).pathname;
    requests.push(path);
    // Another tab replaced the clip at the same index. Keep the reviewer's
    // storyboard unchanged, and mirror the real API's unpinned legacy path.
    if(path!==endpoint&&path!==endpoint+'-'+motionFixtureSha(current))
      return route.fulfill({status:404,json:{error:'film_preview_unavailable'}});
    return route.fulfill({contentType:'video/webm',headers:{'Cache-Control':'no-store'},body:current});
  });
  const open=storyboard.getByRole('button',{name:'Xem chuyển động',exact:true});
  const preview=page.getByRole('dialog',{name:'Chuyển động cảnh 1',exact:true});
  const clip=preview.getByLabel('Xem clip chuyển động',{exact:true});
  const downloadLink=preview.getByRole('link',{name:'Tải MP4',exact:true});
  try{
    await open.click();
    await clip.waitFor();
    if(await clip.getAttribute('src')!==pinned||await downloadLink.getAttribute('href')!==pinned)
      throw new Error('Reviewed motion preview and download must both pin the storyboard SHA in the URL path');
    if(await downloadLink.getAttribute('download')!=='motion.mp4')
      throw new Error('The pinned link must still download the original source file');
    // Browser route interception cannot provide bytes to Chromium's native
    // download manager. The authenticated API fixture checks full download bytes.
    await page.waitForFunction(()=>document.querySelector('video[aria-label="Xem clip chuyển động"]')?.readyState>=2);
    await preview.locator('.ant-modal-close').click();
    await preview.waitFor({state:'hidden'});

    current=replacement;
    const responseEvent=page.waitForResponse(r=>matching(new URL(r.url())));
    await open.click();
    const response=await responseEvent;
    if(response.status()!==404||new URL(response.url()).pathname!==pinned)
      throw new Error('A stale motion preview must fail rather than play the replacement shot');
    await preview.getByText('Không phát được MP4',{exact:true}).waitFor();
    if(await downloadLink.getAttribute('href')!==pinned||requests.some(path=>path!==pinned))
      throw new Error('Stale motion must never fall back to an unpinned download or preview');
    await preview.locator('.ant-modal-close').click();
    await preview.waitFor({state:'hidden'});
  }finally{
    await page.unroute(matching);
  }
  console.log('Reviewed motion preview/download use one exact source; stale shot cannot fall back: PASS');
}

export async function testHistoricalTakeCompare(page,storyboard,draftId,version,shot,current,prior){
  const base='/api/film/drafts/'+draftId+'/';
  const currentPath=base+'motion-0-'+motionFixtureSha(current);
  const priorPath=base+'history-motion-'+version+'-'+shot+'-'+motionFixtureSha(prior);
  const match=url=>url.pathname.startsWith(base+'history-motion-')||url.pathname.startsWith(base+'motion-0');
  const seen=[];
  let stale=false;
  await page.route(match,route=>{
    const path=new URL(route.request().url()).pathname;
    seen.push(path);
    if(path===priorPath&&stale)return route.fulfill({status:404,json:{error:'film_preview_unavailable'}});
    if(path!==currentPath&&path!==priorPath)throw new Error('Unexpected unpinned historical take '+path);
    return route.fulfill({contentType:'video/webm',body:path===currentPath?current:prior});
  });
  const originalViewport=page.viewportSize();
  const open=storyboard.getByRole('button',{name:'So sánh take trước · v1',exact:true});
  const dialog=page.getByRole('dialog',{name:'So sánh hai take · Shot 1',exact:true});
  const previous=dialog.getByRole('region',{name:'Take trước',exact:true});
  const latest=dialog.getByRole('region',{name:'Take hiện tại',exact:true});
  try{
    await page.setViewportSize({width:320,height:650});
    await open.click();
    await dialog.getByLabel('Xem take trước',{exact:true}).waitFor();
    if(await previous.getByLabel('Xem take trước',{exact:true}).getAttribute('src')!==priorPath||
       await latest.getByLabel('Xem take hiện tại',{exact:true}).getAttribute('src')!==currentPath||
       await previous.getByRole('link',{name:'Tải MP4',exact:true}).getAttribute('href')!==priorPath||
       await latest.getByRole('link',{name:'Tải MP4',exact:true}).getAttribute('href')!==currentPath)
      throw new Error('Compare takes must pin both source and old version');
    await page.waitForFunction(()=>[...document.querySelectorAll('.studio-take-grid video')].length===2&&
      [...document.querySelectorAll('.studio-take-grid video')].every(video=>video.readyState>=2));
    if(await dialog.locator('.studio-take-grid').evaluate(el=>el.scrollWidth>el.clientWidth+1))
      throw new Error('Take comparison overflows on narrow screens');
    await dialog.locator('.ant-modal-close').click();
    await dialog.waitFor({state:'hidden'});
    stale=true;
    await open.click();
    await previous.getByText('Không phát được MP4',{exact:true}).waitFor();
    if(await latest.getByLabel('Xem take hiện tại',{exact:true}).getAttribute('src')!==currentPath||
       await previous.getByRole('link',{name:'Tải MP4',exact:true}).getAttribute('href')!==priorPath||
       seen.some(path=>path!==currentPath&&path!==priorPath))
      throw new Error('Missing old take must not fall back to current or unpinned URL');
    await dialog.locator('.ant-modal-close').click();
    await dialog.waitFor({state:'hidden'});
  }finally{
    await page.unroute(match);
    if(originalViewport)await page.setViewportSize(originalViewport);
  }
  console.log('Previous take comparison pins both versions and fails closed at 320 px: PASS');
}
