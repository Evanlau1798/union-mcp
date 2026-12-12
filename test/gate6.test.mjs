import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { PNG } from 'pngjs';
import { UnionHost } from '../dist/host.js';

import {fixture,bind,observation,readDoc,windowA,windowB,exact,waitFor,editValue,whitePng,harnessDirectory} from './support/desktop-fixture.mjs';

test('selected supplemental guide excludes primary guides', {skip:process.platform!=='win32'}, async t=>{
  const f=await fixture(t);
  for(const doc of ['guide:desktop','guide:native-exec','guide:mcp'])await readDoc(f.host,f.context_id,doc);
  const guide=await f.host.call('computer_use',{action:'guide',context_id:f.context_id,provider:'cua-driver',inline:true});
  assert.deepEqual(guide.inline_documents.map(d => d.text), ['# Exact installed supplemental guide']);
  assert.equal(guide.doc_ids.length,1);
  assert.doesNotMatch(await readFile(f.calls,'utf8'),/desktop_skills_get/);
});

test('compact supplemental AX exposes application values without duplicating the tree', {skip:process.platform!=='win32'}, async t=>{
  const f=await fixture(t),base=await bind(f,'cua-driver');
  const view=await f.host.call('computer_use',{...base,action:'capture',mode:'ax',target:exact(windowA)});
  assert.deepEqual({tree:view.tree,value:view.elements[0].value,enabled:view.elements[0].enabled},
    {tree:undefined,value:'58 像素',enabled:true});
});

test('native Slider semantics and unverifiable effect survive operation replay', {skip:process.platform!=='win32'}, async t=>{
  const f=await fixture(t),base=await bind(f,'cua-driver');
  const view=await f.host.call('computer_use',{...base,action:'capture',mode:'ax',target:exact(windowA)});
  const request={...base,action:'set_value',element:1,value:'40',operation_id:'slider-native',observation_id:view.observation_id,capture_after:'ax'};
  const changed=await f.host.call('computer_use',request);
  assert.equal(changed.native_result.effect,'unverifiable');
  const again=await f.host.call('computer_use',request);
  assert.deepEqual({semantics:changed.value_semantics,result:again.native_result,value:changed.capture_after.elements[0].value},
    {semantics:'provider_native',result:changed.native_result,value:'58 像素'});
});

test('full AX remains available', {skip:process.platform!=='win32'}, async t=>{
  const f=await fixture(t),base=await bind(f,'cua-driver');
  const full=await f.host.call('computer_use',{...base,action:'capture',mode:'ax',detail:'full',target:exact(windowA)});
  assert.equal(full.tree,'Unicode input');
});

test('unknown native delivery cannot become accepted', {skip:process.platform!=='win32'}, async t=>{
  const f=await fixture(t),base=await bind(f,'cua-driver');
  const receipts=[
    {delivery:{mode:'unknown'},effect:'unverifiable',route:'accessibility'},
    {delivery:{mode:'foreground'},effect:'unverifiable',route:'accessibility'},
    {delivery:{mode:'background'},effect:'unverifiable',route:'global_input'},
  ];
  for(const [index,receipt] of receipts.entries()){
    await writeFile(path.join(f.root,'native-receipt.json'),JSON.stringify(receipt));
    const full=await f.host.call('computer_use',{...base,action:'capture',mode:'ax',target:exact(windowA)});
    const request={...base,action:'key',keys:'Enter',operation_id:'unknown-key-'+index,observation_id:full.observation_id};
    const unknown=await f.host.call('computer_use',request);
    assert.equal(unknown.action_state,'unknown');
    assert.equal(unknown.dispatch_state,'unknown');
    assert.deepEqual(unknown.native_result,receipt);
    const replay=await f.host.call('computer_use',request);
    assert.equal(replay.action_state,'unknown'); assert.equal(replay.deduplicated,true);
    assert.deepEqual(replay.native_result,receipt);
  }
  assert.equal((await readFile(f.calls,'utf8')).trim().split('\n').map(JSON.parse).filter(row=>row.name==='press_key').length,3);
  await f.host.shutdown();
  const restarted=new UnionHost({harnessDirectory,stateDirectory:path.join(f.root,'state')});t.after(()=>restarted.shutdown());
  for(const [index,receipt] of receipts.entries()){
    const recovered=await restarted.call('job',{action:'status',operation_id:'unknown-key-'+index});
    assert.equal(recovered.dispatch_state,'unknown');
    assert.equal(recovered.result.action_state,'unknown');assert.deepEqual(recovered.result.native_result,receipt);
  }
});

test('Desktop provider gates acquisition, pins namespace, and rejects stale or wrong window observations', {skip:process.platform!=='win32'},async t=>{
  const {host,context_id,calls}=await fixture(t);
  const guide={action:'guide',context_id};
  await assert.rejects(host.call('computer_use',guide),{code:'READ_REQUIRED'});
  assert.equal(await readFile(calls,'utf8'),'');
  for(const doc of ['guide:desktop','guide:native-exec','guide:mcp'])await readDoc(host,context_id,doc);
  const acquired=await host.call('computer_use',guide);
  assert.equal(acquired.provider_version,'1.3.1');
  const base={context_id,provider_instance_id:acquired.provider_instance_id,delivery:'background'};
  await assert.rejects(host.call('computer_use',{...base,action:'list_windows'}),{code:'READ_REQUIRED'});
  for(const doc_id of acquired.doc_ids) assert.match(await readDoc(host,context_id,doc_id), /Exact installed/);
  const windows=await host.call('computer_use',{...base,action:'list_windows'});
  assert.deepEqual(windows.windows.map(win=>win.window_id),['w-100','w-101']);
  assert.deepEqual((await host.call('computer_use',{...base,action:'list_apps'})).apps,[{name:'Fixture.exe'}]);
  await assert.rejects(host.call('computer_use',{...base,action:'capture',mode:'ax',target:{...exact(windowA),pid:999}}),{code:'DESKTOP_WINDOW_CHANGED'});
  const observed=await host.call('computer_use',{...base,action:'capture',mode:'ax',target:exact(windowA)});
  await assert.rejects(host.call('computer_use',{...base,action:'click',operation_id:'background-click',observation_id:observed.observation_id,
    element:1}),{code:'UNSUPPORTED_CAPABILITY'});
  const updated=await host.call('computer_use',{...base,action:'set_value',operation_id:'background-value',observation_id:observed.observation_id,
    element:1,value:'繁體中文😀',capture_after:'ax'});
  assert.equal(updated.action_state,'accepted');
  assert.equal(updated.delivery,'background');
  assert.notEqual(updated.capture_after.observation_id,observed.observation_id);
  await assert.rejects(host.call('computer_use',{...base,action:'set_value',operation_id:'stale',observation_id:observed.observation_id,element:1,value:'Ref must be stale'}),
    {code:'DESKTOP_OBSERVATION_STALE'});
  const native=(await readFile(calls,'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(native.some(row=>row.spawn?.includes('--session')));
  assert.ok(native.every(row=>!row.spawn?.includes('--headed')));
  assert.ok(native.every(row=>row.name!=='desktop_click'));
  assert.equal(native.filter(row=>row.name==='desktop_set_value').length,1);
});

test('supplemental background middle-click cannot dispatch as a left activation', async () => {
  const { desktopCommand } = await import('../dist/desktop-actions.js');
  const observation = {
    provider:'cua-driver',window:windowA,refs:[],pixels:{width:500,height:300,bounds:windowA.bounds},
  };
  assert.throws(() => desktopCommand({action:'middle_click',delivery:'background',coordinate:[50,60]}, observation, 'fixture'),
    {code:'UNSUPPORTED_CAPABILITY'});
});

test('supplemental Set-of-Marks exposes a numbered image and the matching visible elements', {skip:process.platform!=='win32'},async t=>{
  const {host,context_id}=await fixture(t);
  for(const doc of ['guide:desktop','guide:native-exec','guide:mcp'])await readDoc(host,context_id,doc);
  const provider = 'cua-driver';
  const guide=await host.call('computer_use',{action:'guide',context_id,provider});
  for(const doc of guide.doc_ids) await readDoc(host,context_id,doc);
  const capture={action:'capture',target:exact(windowA),context_id,provider,provider_instance_id:guide.provider_instance_id};
  const vision=await host.call('computer_use',{...capture,mode:'vision'});
  assert.equal(vision.content[0].data,whitePng);
  const som=await host.call('computer_use',{...capture,mode:'som'});
  assert.equal(som.content[0].mimeType,'image/png');
  assert.notEqual(som.content[0].data,whitePng);
  assert.deepEqual(som.marked_elements,[1]);
  assert.equal(som.elements.find(entry=>entry.element===1).ref_id,'visible-input');
  assert.deepEqual([som.width,som.height],[96,64]);
  await assert.rejects(host.call('computer_use',{context_id,provider,provider_instance_id:guide.provider_instance_id,action:'drag',operation_id:'no-background-paint',
    observation_id:som.observation_id,from:{coordinate:[10,20]},to:{coordinate:[50,40]}}),{code:'UNSUPPORTED_CAPABILITY'});
  await assert.rejects(host.call('job',{action:'status',operation_id:'no-background-paint'}),{code:'JOB_NOT_FOUND'});
});

test('a nonproportionally rescaled screenshot cannot create misleading marks or pixel coordinates',async ()=>{
  const { drawSetOfMarks } = await import('../dist/desktop-marks.js');
  const image={type:'image',mimeType:'image/png',data:whitePng};
  const pixels={width:96,height:64,bounds:{x:20,y:40,width:54,height:40}};
  assert.throws(()=>drawSetOfMarks(image,pixels,[]),{code:'DESKTOP_COORDINATES_UNCONFIRMED'});
  const { desktopCommand } = await import('../dist/desktop-actions.js');
  const view={provider:'cua-driver',window:windowA,refs:[],pixels};
  assert.throws(()=>desktopCommand({action:'right_click',delivery:'foreground',coordinate:[30,20]},view,'fixture'),
    {code:'DESKTOP_COORDINATES_UNCONFIRMED'});
});

test('a DPI-virtualized screenshot with transparent padding cannot yield a misleading overlay',async ()=>{
  const { drawSetOfMarks } = await import('../dist/desktop-marks.js');
  const padded=new PNG({width:96,height:64});
  for(let y=0;y<40;y++) for(let x=0;x<54;x++) padded.data[(y*96+x)*4+3]=255;
  const image={type:'image',mimeType:'image/png',data:PNG.sync.write(padded).toString('base64')};
  assert.throws(()=>drawSetOfMarks(image,{width:96,height:64,bounds:windowA.bounds},[]),{code:'DESKTOP_COORDINATES_UNCONFIRMED'});
});

test('supplemental background scrolling refuses a provider route that can deliver global input',async ()=>{
  const { desktopCommand } = await import('../dist/desktop-actions.js');
  const view={provider:'cua-driver',window:windowA,refs:[{element:1,ref_id:'target'}]};
  assert.throws(()=>desktopCommand({action:'scroll',delivery:'background',element:1,direction:'down',amount:2},view,'fixture'),
    {code:'UNSUPPORTED_CAPABILITY'});
});

test('background focus refuses without recording a native side effect, and a reused ID must match the full action', {skip:process.platform!=='win32'}, async t=>{
  const f=await fixture(t), base=await bind(f);
  const view=await observation(f,base,windowA);
  let focusError;
  try { await f.host.call('computer_use',{...base,action:'focus_app',operation_id:'background-focus',observation_id:view}); }
  catch(error) { focusError=error; }
  await editValue(f,base,view,'full-identity','original');
  const again=await editValue(f,base,view,'full-identity','original');
  assert.equal(again.deduplicated,true);
  await assert.rejects(editValue(f,base,view,'full-identity','replacement'),{code:'OPERATION_CONFLICT'});
  assert.equal(focusError?.code,'UNSUPPORTED_CAPABILITY');
  await assert.rejects(f.host.call('job',{action:'status',operation_id:'background-focus'}),{code:'JOB_NOT_FOUND'});
});

test('a supplemental binding is rejected if the exact provider did not return its guide', {skip:process.platform!=='win32'}, async t=>{
  const f=await fixture(t,{missingSupplementalGuide:true});
  for(const id of ['guide:desktop','guide:native-exec','guide:mcp'])await readDoc(f.host,f.context_id,id);
  await assert.rejects(f.host.call('computer_use',{action:'guide',context_id:f.context_id,provider:'cua-driver'}),
    {code:'DESKTOP_GUIDE_INCOMPLETE'});
});

test('queued cancellation settles before the active call and shutdown cannot dispatch the next action', {skip:process.platform!=='win32'}, async t=>{
  const f=await fixture(t),base=await bind(f);
  const [a,b]=await Promise.all([observation(f,base,windowA),observation(f,base,windowB)]);
  const active=editValue(f,base,a,'active-held','hold desktop action').catch(error=>error);
  await waitFor(async()=> (await readFile(f.calls,'utf8')).includes('hold desktop action'));
  const cancellation=new AbortController();
  const cancelled=editValue(f,base,b,'cancelled-before-input','must stay queued','background',cancellation.signal).catch(error=>error);
  try {
    await waitFor(()=>f.host.desktop.queued>=2);
    cancellation.abort();
    const stopped=await Promise.race([cancelled,delay(500).then(()=>null)]);
    assert.equal(stopped?.code,'DESKTOP_NOT_SENT');
    const waiting=editValue(f,base,b,'shutdown-before-input','must not dispatch').catch(error=>error);
    await waitFor(()=>f.host.desktop.queued>=2);
    await f.host.shutdown();
    assert.equal((await waiting).code,'DESKTOP_NOT_SENT');
    assert.equal((await active).action_state,'unknown');
    await assert.rejects(f.host.call('job',{action:'status',operation_id:'shutdown-before-input'}),{code:'JOB_NOT_FOUND'});
    await assert.rejects(f.host.call('computer_use',{...base,action:'list_windows'}),{code:'DESKTOP_NOT_SENT'});
    assert.doesNotMatch(await readFile(f.calls,'utf8'),/must (stay queued|not dispatch)/);
  } finally {
    await writeFile(f.release,'done');
    await Promise.allSettled([active,cancelled]);
  }
});

test('foreground input revalidates the process instance after acquiring its delivery lane', {skip:process.platform!=='win32'}, async t=>{
  const f=await fixture(t),base=await bind(f);
  const view=await observation(f,base,windowB,'foreground');
  await writeFile(path.join(f.root,'rotate-window'),'rotate');
  await assert.rejects(editValue(f,base,view,'rotated-foreground','must not reach new process','foreground'),{code:'DESKTOP_WINDOW_CHANGED'});
  assert.doesNotMatch(await readFile(f.calls,'utf8'),/must not reach new process/);
});

test('two brokers cannot simultaneously deliver foreground input on the same desktop', {skip:process.platform!=='win32'}, async t=>{
  const a=await fixture(t), b=await fixture(t);
  const [baseA,baseB]=await Promise.all([bind(a),bind(b)]);
  const [viewA,viewB]=await Promise.all([observation(a,baseA,windowB,'foreground'),observation(b,baseB,windowB,'foreground')]);
  const active=editValue(a,baseA,viewA,'hold-foreground','hold desktop action','foreground').catch(error=>error);
  try {
    await waitFor(async()=> (await readFile(a.calls,'utf8')).includes('hold desktop action'));
    await assert.rejects(editValue(b,baseB,viewB,'competing-foreground','must not overlap','foreground'),{code:'DESKTOP_FOREGROUND_BUSY'});
    assert.doesNotMatch(await readFile(b.calls,'utf8'),/must not overlap/);
  } finally {
    await writeFile(a.release,'done');
    await active;
  }
  assert.equal((await editValue(b,baseB,viewB,'competing-foreground','allowed after release','foreground')).action_state,'accepted');
});

test('repeated queued cancellations do not retain lane state behind a held desktop action', {skip:process.platform!=='win32'}, async t=>{
  const f=await fixture(t),base=await bind(f);
  const [a,b]=await Promise.all([observation(f,base,windowA),observation(f,base,windowB)]);
  const held=editValue(f,base,a,'retained-active','hold desktop action').catch(error=>error);
  try{
    await waitFor(async()=> (await readFile(f.calls,'utf8')).includes('hold desktop action'));
    const state=f.host.desktop;
    const activeLane=state.running??state.lane;
    for (let index=0;index<40;index++){
      const ctrl=new AbortController();
      const cancelled=editValue(f,base,b,'retained-cancel-'+index,'only a waiting request','background',ctrl.signal).catch(error=>error);
      await waitFor(()=>state.queued===2);
      ctrl.abort();
      assert.equal((await cancelled).code,'DESKTOP_NOT_SENT');
      assert.equal(state.queued,1);
    }
    assert.ok((state.running??state.lane)===activeLane,'cancelled requests appended residual nodes to an active lane');
    assert.equal(state.waiters.size,0);
  } finally {
    await writeFile(f.release,'done');
    await held;
  }
});

test('an operation ID won by another tool during native lookup does not produce a desktop dispatch', {skip:process.platform!=='win32'}, async t=>{
  const f=await fixture(t),base=await bind(f);
  const view=await observation(f,base,windowA);
  const store=f.host.state.store;
  const reserve=store.reserveOperation;
  store.reserveOperation=function (params) {
    if(params.operationId==='cross-tool-race') reserve.call(this,{...params,tool:'write'});
    return reserve.call(this,params);
  };
  try {
    await assert.rejects(editValue(f,base,view,'cross-tool-race','must not reach provider'),{code:'OPERATION_CONFLICT'});
  } finally { store.reserveOperation=reserve; }
  assert.doesNotMatch(await readFile(f.calls,'utf8'),/must not reach provider/);
});

test('a minimized window keeps AX available and refuses images before screenshot dispatch', {skip:process.platform!=='win32'}, async t=>{
  const f=await fixture(t,{minimized:true}),base=await bind(f);
  const target=exact(windowB);
  await assert.rejects(f.host.call('computer_use',{...base,action:'capture',mode:'vision',target}),{code:'UNSUPPORTED_CAPABILITY'});
  assert.ok(await observation(f,base,windowB));
  assert.doesNotMatch(await readFile(f.calls,'utf8'),/desktop_screenshot/);
});

function alive(pid) {
  try { process.kill(pid,0); return true; }
  catch(error) { if(error.code==='ESRCH')return false; throw error; }
}

test('expired desktop context reaps its provider while another context remains usable', {skip:process.platform!=='win32'}, async t=>{
  let clock=Date.now();
  const f=await fixture(t,{now:()=>clock}),baseA=await bind(f);
  const opened=await f.host.call('context',{action:'open',cwd:path.join(f.root,'project'),task:'Independent live desktop context'});
  for(const doc of opened.required_documents)await readDoc(f.host,opened.context_id,doc.doc_id);
  const baseB=await bind({...f,context_id:opened.context_id});
  const viewA=await observation(f,baseA,windowA),viewB=await observation(f,baseB,windowB);
  const desktop=f.host.desktop;
  assert.ok(desktop.snapshots.has(viewA)&&desktop.snapshots.has(viewB));
  const spawns=(await readFile(f.calls,'utf8')).trim().split('\n').map(JSON.parse).filter(row=>row.spawn);
  assert.equal(spawns.length,2);
  clock+=14*60*1000;
  await f.host.call('context',{action:'status',context_id:opened.context_id});
  clock+=2*60*1000;
  await f.host.call('context',{action:'status',context_id:opened.context_id});
  await waitFor(()=>!alive(spawns[0].pid));
  assert.equal(desktop.snapshots.has(viewA),false);
  assert.equal(desktop.snapshots.has(viewB),true);
  for(const entries of [desktop.bindings,desktop.connections,desktop.connectionStops]){
    assert.equal([...entries.keys()].some(key=>key.startsWith(f.context_id+'\0')),false);
    assert.equal([...entries.keys()].some(key=>key.startsWith(opened.context_id+'\0')),true);
  }
  assert.equal(alive(spawns[1].pid),true,'Expiring A must preserve B provider');
  assert.ok((await f.host.call('computer_use',{...baseB,action:'list_windows'})).windows.length);
  await assert.rejects(f.host.call('computer_use',{...baseA,action:'list_windows'}),{code:'CONTEXT_EXPIRED'});
});

test('expiry during desktop initialization cannot reopen a provider for the expired context', {skip:process.platform!=='win32'}, async t=>{
  let clock=Date.now();
  const f=await fixture(t,{now:()=>clock});
  for(const id of ['guide:desktop','guide:native-exec','guide:mcp'])await readDoc(f.host,f.context_id,id);
  await writeFile(path.join(f.root,'hold-initialize'),'hold');
  const acquiring=f.host.call('computer_use',{action:'guide',context_id:f.context_id}).catch(error=>error);
  await waitFor(async()=> (await readFile(f.calls,'utf8')).includes('"spawn"'));
  clock+=16*60*1000;
  const sweeping=f.host.call('context',{action:'open',cwd:path.join(f.root,'project'),task:'Trigger expired acquisition cleanup'});
  await writeFile(f.release,'release initialization');
  const result=await acquiring;
  await sweeping;
  assert.ok(result instanceof Error,'An expired context must not complete guide acquisition');
  const spawns=(await readFile(f.calls,'utf8')).trim().split('\n').map(JSON.parse).filter(row=>row.spawn);
  assert.equal(spawns.length,1,'Expiry cleanup must not be followed by a replacement provider');
  await waitFor(()=>!alive(spawns[0].pid));
});

test('expired unresponsive desktop initialization does not block another context', {skip:process.platform!=='win32'}, async t=>{
  let clock=Date.now();
  const f=await fixture(t,{now:()=>clock});
  for(const id of ['guide:desktop','guide:native-exec','guide:mcp'])await readDoc(f.host,f.context_id,id);
  await writeFile(path.join(f.root,'hold-initialize'),'hold');
  const acquiring=f.host.call('computer_use',{action:'guide',context_id:f.context_id}).catch(error=>error);
  await waitFor(async()=> (await readFile(f.calls,'utf8')).includes('"spawn"'));
  clock+=16*60*1000;
  const other=f.host.call('context',{action:'open',cwd:path.join(f.root,'project'),task:'Independent context before handshake release'});
  let timer;
  try{
    const result=await Promise.race([other,new Promise(resolve=>{timer=setTimeout(()=>resolve(null),2000);})]);
    assert.ok(result,'An expired provider handshake blocked another context until its release');
    assert.ok(await acquiring instanceof Error);
  } finally {
    clearTimeout(timer);
    await writeFile(f.release,'release only after independent progress check');
    await Promise.allSettled([acquiring,other]);
  }
});
