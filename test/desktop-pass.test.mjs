import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fixture,bind,windowA,exact} from './support/desktop-fixture.mjs';

test('unknown Slider writes retain delivery uncertainty while recording independently verified native state', {skip:process.platform!=='win32'},async t=>{
  const {rangeReader}=await import('../dist/desktop-range.js');
  const read=rangeReader.read;t.after(()=>{rangeReader.read=read;});
  rangeReader.read=async()=>({native_value:36,minimum:0,maximum:90});
  const f=await fixture(t),base=await bind(f,'cua-driver');
  const native={delivery:{mode:'unknown'},route:'accessibility',effect:'unverifiable'};
  await writeFile(path.join(f.root,'native-receipt.json'),JSON.stringify(native));
  const view=await f.host.call('computer_use',{...base,action:'capture',target:exact(windowA),mode:'ax'});
  const request={...base,action:'set_value',element:1,value:'36',operation_id:'range-36',observation_id:view.observation_id,capture_after:'ax'};
  const result=await f.host.call('computer_use',request);
  assert.equal(result.action_state,'unknown');assert.deepEqual(result.native_result,native);
  assert.deepEqual(result.postcondition,{status:'satisfied',kind:'native_range_value',requested:36,native_value:36,minimum:0,maximum:90});
  assert.equal(result.capture_after.elements[0].value,'58 像素');
  assert.deepEqual((await f.host.call('computer_use',request)).postcondition,result.postcondition);
  rangeReader.read=async()=>({native_value:40,minimum:0,maximum:90});
  const next=await f.host.call('computer_use',{...request,observation_id:result.capture_after.observation_id,operation_id:'range-mismatch'});
  assert.equal(next.action_state,'unknown');assert.equal(next.postcondition.status,'mismatched');
  rangeReader.read=async()=>{throw Error('Ambiguous or timed out');};
  const fresh=await f.host.call('computer_use',{...base,action:'capture',target:exact(windowA),mode:'ax'});
  const failed=await f.host.call('computer_use',{...request,observation_id:fresh.observation_id,operation_id:'range-unavailable'});
  assert.equal(failed.action_state,'unknown');assert.equal(failed.postcondition,undefined);
  assert.equal((await readFile(f.calls,'utf8')).trim().split('\n').map(JSON.parse).filter(row=>row.name==='set_value').length,3);
});

test('current CUA starts without removed flags and captures structured bounded AX', {skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),base=await bind(f,'cua-driver');
  const view=await f.host.call('computer_use',{...base,action:'capture',target:exact(windowA),mode:'ax'});
  assert.equal(view.elements[0].value,'58 像素');
  assert.deepEqual(view.window_frame,windowA.bounds);
  const calls=(await readFile(f.calls,'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(calls.some(row=>row.spawn?.includes('--direct')));
  assert.ok(calls.every(row=>!row.spawn?.includes('--no-overlay')));
  assert.equal(calls.find(row=>row.name==='get_window_state').args.tree_format,'both');
});

test('exact-window frame changes preserve system verification, dedup and stale protection', {skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),base=await bind(f,'cua-driver');
  const view=await f.host.call('computer_use',{...base,action:'capture',target:exact(windowA),mode:'ax'});
  await writeFile(path.join(f.root,'native-receipt.json'),JSON.stringify({delivery:{mode:'not_applicable'},route:'system_api',effect:'confirmed'}));
  const request={...base,action:'set_window_frame',observation_id:view.observation_id,operation_id:'move-exact',x:-100,y:50,width:720,height:500};
  const moved=await f.host.call('computer_use',request);
  assert.equal(moved.action_state,'accepted');assert.equal(moved.dispatch_state,'completed');
  assert.equal((await f.host.call('computer_use',request)).deduplicated,true);
  await assert.rejects(f.host.call('computer_use',{...request,operation_id:'stale-frame'}),{code:'DESKTOP_OBSERVATION_STALE'});
  const calls=(await readFile(f.calls,'utf8')).trim().split('\n').map(JSON.parse).filter(row=>row.name==='set_window_frame');
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0].args,{pid:1000,window_id:100,session:moved.namespace,x:-100,y:50,width:720,height:500});
});

test('native refused effects cannot be accepted merely because delivery matches', {skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),base=await bind(f,'cua-driver');
  await writeFile(path.join(f.root,'native-receipt.json'),JSON.stringify({delivery:{mode:'background'},route:'accessibility',effect:'refused'}));
  const view=await f.host.call('computer_use',{...base,action:'capture',target:exact(windowA),mode:'ax'});
  const result=await f.host.call('computer_use',{...base,action:'key',keys:'Enter',observation_id:view.observation_id,operation_id:'refused-key'});
  assert.equal(result.action_state,'not-sent');assert.equal(result.dispatch_state,'failed');
});

test('unconfirmed geometry stays unknown even when delivery matches', {skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),base=await bind(f,'cua-driver');
  await writeFile(path.join(f.root,'native-receipt.json'),JSON.stringify({delivery:{mode:'background'},route:'accessibility',effect:'unverifiable'}));
  const view=await f.host.call('computer_use',{...base,action:'capture',target:exact(windowA),mode:'ax'});
  const result=await f.host.call('computer_use',{...base,action:'set_window_frame',x:0,y:0,width:720,height:500,observation_id:view.observation_id,operation_id:'unconfirmed-frame'});
  assert.equal(result.action_state,'unknown');assert.equal(result.dispatch_state,'unknown');
});

test('oversized AX labels fail closed before entering the observation catalog', {skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),base=await bind(f,'cua-driver');await writeFile(path.join(f.root,'oversized-label'),'yes');
  await assert.rejects(f.host.call('computer_use',{...base,action:'capture',target:exact(windowA),mode:'ax'}),{code:'DESKTOP_PROTOCOL_ERROR'});
});

test('supplemental focus uses exact native HWND and requires independent focus readback', {skip:process.platform!=='win32'},async t=>{
  for(const noop of [false,true]){
    const f=await fixture(t),base={...await bind(f,'cua-driver'),delivery:'foreground'};
    if(noop)await writeFile(path.join(f.root,'focus-noop'),'yes');
    const view=await f.host.call('computer_use',{...base,action:'capture',target:exact(windowA),mode:'ax'});
    const request={...base,action:'focus_app',observation_id:view.observation_id,operation_id:'focus-exact'};
    const result=await f.host.call('computer_use',request);
    assert.equal(result.action_state,noop?'unknown':'accepted');
    assert.equal((await f.host.call('computer_use',request)).deduplicated,true);
    const calls=(await readFile(f.calls,'utf8')).trim().split('\n').map(JSON.parse).filter(row=>row.name==='bring_to_front');
    assert.equal(calls.length,1);assert.equal(calls[0].args.window_id,100);assert.equal(calls[0].args.pid,1000);
  }
});

test('primary focus acknowledgement cannot stand in for actual foreground readback', {skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),base={...await bind(f),delivery:'foreground'};
  const view=await f.host.call('computer_use',{...base,action:'capture',target:exact(windowA),mode:'ax'});
  const result=await f.host.call('computer_use',{...base,action:'focus_app',observation_id:view.observation_id,operation_id:'primary-noop-focus'});
  assert.equal(result.action_state,'unknown');
});
