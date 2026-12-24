import test from 'node:test';
import assert from 'node:assert/strict';
import {api, onAuthExpired, requestError} from '../src/api.js';
import {bapSnackPreset,bapReactionPreset,bapReferenceStatus} from '../src/features/studioBriefPresets.js';

test('401 is global, 403 is not auth expiry, and stale GET cannot resurrect Owner data',async()=>{
  const original=globalThis.fetch;
  let expired=0, finish;
  const unsubscribe=onAuthExpired(()=>expired++);
  try {
    globalThis.fetch=async path=>path==='/api/slow'
      ?new Promise(resolve=>{finish=()=>resolve(Response.json({private:'synthetic'}));})
      :Response.json({error:'denied'},{status:path==='/api/expired'?401:403});
    const slow=api('/api/slow').catch(error=>error);
    await assert.rejects(api('/api/forbidden'),error=>error.status===403);
    assert.equal(expired,0);
    await assert.rejects(api('/api/expired'),error=>error.status===401);
    assert.equal(expired,1);
    finish();
    assert.equal((await slow).status,401);
    assert.match(requestError({status:403}),/403/);
    assert.match(requestError({status:503}),/503/);
  } finally {unsubscribe();globalThis.fetch=original;}
});

test('GET timeout/offline are explicit and no mutation is retried',async()=>{
  const original=globalThis.fetch;
  let posts=0;
  try {
    globalThis.fetch=(_path,options)=>new Promise((_resolve,reject)=>
      options.signal.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError'))));
    await assert.rejects(api('/api/slow',{timeoutMs:5}),error=>error.code==='GET_TIMEOUT');
    globalThis.fetch=async(_path,options)=>{if(options.method==='POST')posts++;throw new TypeError('offline');};
    await assert.rejects(api('/api/action',{method:'POST',body:{ack:'SYNTHETIC'}}),error=>error.code==='NETWORK_UNAVAILABLE');
    assert.equal(posts,1);
  } finally {globalThis.fetch=original;}
});

test('GET timeout includes a stalled body and a 401 expires before reading its body',async()=>{
  const original=globalThis.fetch;
  let expired=0;
  const unsubscribe=onAuthExpired(()=>expired++);
  try {
    globalThis.fetch=async(_path,options)=>({status:401,ok:false,json:()=>new Promise((_resolve,reject)=>
      options.signal.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError'))))});
    await assert.rejects(api('/api/stalled-body',{timeoutMs:5}),error=>error.code==='GET_TIMEOUT');
    assert.equal(expired,1);
  } finally {globalThis.fetch=original;unsubscribe();}
});

test('HTML fallback with HTTP 200 is a terminal API error, not a connected dashboard',async()=>{
  const original=globalThis.fetch;
  try {
    globalThis.fetch=async()=>new Response('<html>synthetic fallback</html>',{status:200});
    await assert.rejects(api('/api/session'),error=>error.code==='INVALID_API_RESPONSE');
  } finally {globalThis.fetch=original;}
});

test('Bắp preset distinguishes manual cast, primary reference and opt-in after edits',()=>{
  const bap={id:'bap',name:'Bắp v2',kind:'animal',reference_pack:{revision:2,roles:['primary','left']}};
  const other={id:'other',name:'Miu',kind:'animal',reference_pack:{revision:1,roles:['primary']}};
  const preset=bapSnackPreset([bap,other]);
  assert.deepEqual(preset.characterIds,['bap']);
  assert.deepEqual(bapSnackPreset([bap,{...bap,id:'other-bap'}]).characterIds,[]);
  const state={idea:preset.idea+'\nChỉnh nhịp cảnh.',chosenActors:[bap],selected:bap,referenceEnabled:false};
  assert.equal(bapReferenceStatus(state),'not-enabled');
  assert.equal(bapReferenceStatus({...state,referenceEnabled:true}),'pinned');
  assert.equal(bapReferenceStatus({...state,selected:other,referenceEnabled:true}),'not-enabled');
  assert.equal(bapReferenceStatus({...state,chosenActors:[bap,other]}),'unbound');
  assert.equal(bapReferenceStatus({...state,chosenActors:[{...bap,reference_pack:{roles:['sheet']}}]}),'no-photo');
  assert.equal(bapReferenceStatus({...state,chosenActors:[]}),'unbound');
  assert.equal(bapReferenceStatus({...state,loading:true}),'unavailable');
  assert.equal(bapReferenceStatus({...state,error:new Error()}),'unavailable');
  assert.equal(bapReferenceStatus({...state,idea:'Video khác'}),null);
});

test('short Bắp identity probe is two distinct 2s beats and leaves 30s sample intact',()=>{
  const cat={id:'bap',kind:'animal',name:'Bắp',reference_pack:{roles:['primary']}};
  const probe=bapReactionPreset([cat]);
  assert.equal(probe.targetSeconds,4);
  assert.deepEqual(probe.characterIds,['bap']);
  assert.equal(probe.reviewImages,true);
  assert.match(probe.idea,/Cảnh 1 \(0–2 giây\):/u);
  assert.match(probe.idea,/Cảnh 2 \(2–4 giây\):/u);
  assert.equal((probe.idea.match(/^Cảnh /gm)??[]).length,2);
  assert.equal(bapReferenceStatus({idea:probe.idea,chosenActors:[cat],selected:cat,referenceEnabled:false}),'not-enabled');
  assert.equal(bapSnackPreset([cat]).targetSeconds,30);
});
