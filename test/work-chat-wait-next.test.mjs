import './enable-work.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {fixture} from './work-handling-fixture.mjs';
import {setReplyWaiting} from '../dist/work-connections.js';
import {install} from '../dist/work-events-monitor.js';

async function setup(t,{native=true,consent=true}={}) {
  const f=await fixture(t);
  f.db.prepare("UPDATE agents SET platform='ChatGPT Dots' WHERE id=?").run(f.actor);
  if(consent)assert(setReplyWaiting(f.db,f.actor,f.url,true));
  if(native){
    install(f.db);
    f.db.prepare(`INSERT INTO work_event_links(actor,kind,owner,ticket,expires,id,sealed,verified,position)
      VALUES(?,'work.direct_message','user','auto:fixture',?,'fixture',zeroblob(8),?,0)`)
      .run(f.actor,Date.now()+3600000,Date.now());
    f.db.exec("INSERT INTO work_event_callback_digests VALUES('fixture','same-host')");
  }
  const durations=[];
  return {...f,durations,quickWaits:()=>{
    const workStore=f.host.work.store,wait=workStore.wait;
    t.mock.method(workStore,'wait',(actor,input,...args)=>{
      durations.push(input.wait_ms);
      return wait.call(workStore,actor,{...input,wait_ms:Math.min(1,input.wait_ms)},...args);
    });
  }};
}

function expectNext(page,context_id,after,wait_ms,active_until){
  assert.deepEqual(page.messages,[]);
  assert.deepEqual(page.standby,{action:'wait',after,wait_ms,active_until});
  assert.deepEqual(page.wait_next,{tool:'inbox',arguments:{context_id,action:'wait',after,wait_ms}});
  assert.match(page.next_action,/wait_next\.arguments/);
  assert.match(page.next_action,/standby\.after/);
  assert.match(page.next_action,/message_id/);
  assert.match(page.next_action,/active_until/);
  assert.match(page.next_action,/omit standby_until/i);
}

function noNext(page){
  assert.equal(page.wait_next,undefined);
  assert.equal(page.inbox?.wait_next,undefined);
  assert.doesNotMatch(page.next_action??'',/wait_next\.arguments/);
  assert.doesNotMatch(page.inbox?.next_action??'',/wait_next\.arguments/);
}

test('an exact idle DM returns copyable inbox arguments, including the same context and original receive cursor',async t=>{
  const f=await setup(t),id=await f.send();
  const {context_id,work}=await f.open({chat_only:true,inbox_message_id:id});
  assert.equal(work.reply_next.arguments.reply_wait_ms,20000);
  f.quickWaits();
  const receipt=await f.reply(context_id,id,{reply_wait_ms:work.reply_next.arguments.reply_wait_ms});
  const until=work.active_until;
  assert.notEqual(receipt.message_id,id);
  expectNext(receipt.inbox,context_id,id,30000,until);
  assert.match(receipt.next_action,/inbox\.wait_next\.arguments/);
  assert.match(receipt.next_action,/inbox\.standby\.after/);
  assert.match(receipt.next_action,/omit standby_until/i);
  const first=receipt.inbox.wait_next;
  for(const extra of [{after:0},{after:receipt.message_id+1},{standby_until:until+1},{wait_ms:30001}])
    await assert.rejects(f.host.call(first.tool,{...first.arguments,...extra}),{code:'WORK_DENIED'});
  const second=await f.host.call(first.tool,first.arguments);
  expectNext(second,context_id,id,30000,until);
  const ended=await f.host.call(second.wait_next.tool,second.wait_next.arguments);
  assert.deepEqual(ended,{messages:[],standby_ended:true});
  noNext(ended);
  assert.deepEqual(f.durations,[20000,30000,30000]);
});

test('legacy standby and a client-shortened next wait retain the offered limit and original cursor',async t=>{
  const f=await setup(t),id=await f.send(),{context_id,work}=await f.open({chat_only:true,inbox_message_id:id});
  f.quickWaits();
  const receipt=await f.reply(context_id,id,{reply_wait_ms:1});
  const {action,after,wait_ms}=receipt.inbox.standby;
  assert.equal(wait_ms,30000);
  const oldClient=await f.host.call('inbox',{context_id,action,after,wait_ms:20000});
  expectNext(oldClient,context_id,id,30000,work.active_until);
  const shorter=await f.host.call(oldClient.wait_next.tool,{...oldClient.wait_next.arguments,wait_ms:10000});
  expectNext(shorter,context_id,id,30000,work.active_until);
  const ended=await f.host.call(shorter.wait_next.tool,shorter.wait_next.arguments);
  assert.deepEqual(ended,{messages:[],standby_ended:true});
  assert.deepEqual(f.durations,[1,20000,10000,30000]);
});

test('a fresh DM replaces the wait hint with its reply offer, and replay adds no wait hint',async t=>{
  const f=await setup(t),id=await f.send(),{context_id}=await f.open({chat_only:true,inbox_message_id:id});
  const fields={reply_wait_ms:1,operation_id:randomUUID()};
  const receipt=await f.reply(context_id,id,fields);
  const next=await f.send();
  const page=await f.host.call(receipt.inbox.wait_next.tool,receipt.inbox.wait_next.arguments);
  assert.deepEqual(page.messages.map(message=>message.id),[next]);
  assert.equal(page.reply_next.arguments.reply_to,next);
  noNext(page);
  noNext(await f.reply(context_id,id,fields));
  noNext(await f.reply(context_id,next));
});

for(const stop of ['expired','revoked','cancelled'])test(`a previous wait offer has no successor when ${stop}`,async t=>{
  const f=await setup(t),id=await f.send(),{context_id}=await f.open({chat_only:true,inbox_message_id:id});
  const receipt=await f.reply(context_id,id,{reply_wait_ms:1});
  const {tool,arguments:args}=receipt.inbox.wait_next;
  if(stop==='expired')f.advance(600001);
  if(stop==='revoked')assert(setReplyWaiting(f.db,f.actor,f.url,false));
  if(stop==='cancelled'){
    const controller=new AbortController();
    const pending=f.host.call(tool,args,{signal:controller.signal});
    controller.abort();
    await assert.rejects(pending);
    await assert.rejects(f.host.call(tool,args),{code:'WORK_DENIED'});
    return;
  }
  const page=await f.host.call(tool,args);
  assert.deepEqual(page,{messages:[],standby_ended:true});
  noNext(page);
});

test('ordinary DM limits remain 20 seconds without native fallback, and unoffered contexts add no hint',async t=>{
  const f=await setup(t,{native:false}),id=await f.send();
  const {context_id,work}=await f.open({chat_only:true,inbox_message_id:id});
  const receipt=await f.reply(context_id,id,{reply_wait_ms:1});
  expectNext(receipt.inbox,context_id,id,20000,work.active_until);
  const group=await f.send({room_id:f.group.room_id,mentions:[f.actor]});
  const groupContext=await f.open({chat_only:true,inbox_message_id:group});
  const groupReceipt=await f.reply(groupContext.context_id,group,{room_id:f.group.room_id,reply_wait_ms:1});
  assert.ok(groupReceipt.inbox.standby);
  noNext(groupReceipt);
  await f.host.call('task_close',{context_id});
  await f.host.call('task_close',{context_id:groupContext.context_id});
  const main=await f.send(),mainContext=await f.open({inbox_after:0});
  const mainReceipt=await f.reply(mainContext.context_id,main,{reply_wait_ms:1});
  assert.ok(mainReceipt.inbox.standby);
  noNext(mainReceipt);
});

test('an exact DM without waiting consent has no new hint on open or reply',async t=>{
  const f=await setup(t,{consent:false}),id=await f.send(),{context_id,work}=await f.open({chat_only:true,inbox_message_id:id});
  noNext(work);
  noNext(await f.reply(context_id,id,{reply_wait_ms:1}));
});

test('manual standby and system test messages retain their existing formats',async t=>{
  const f=await setup(t);
  const manual=await f.open({chat_only:true,inbox_wait_ms:1,inbox_standby_ms:60000});
  assert.ok(manual.work.standby);
  noNext(manual.work);
  await f.host.call('task_close',{context_id:manual.context_id});
  const code='012345abcdef';
  f.store.sendWakeTest(f.actor,f.room_id,'Union MCP · Wake test. Reply to this message within 120 seconds with only this code: '+code);
  const id=Number(f.db.prepare('SELECT msg FROM work_event_tests WHERE actor=?').get(f.actor).msg);
  const {context_id,work}=await f.open({chat_only:true,inbox_message_id:id});
  assert.equal(work.reply_next,undefined);
  noNext(work);
  noNext(await f.reply(context_id,id,{text:code,reply_wait_ms:1}));
});

test('the paired SDK returns the same structured wait hint and preserves the existing chat-only input contract',async t=>{
  const f=await setup(t),id=await f.send();
  const {Client,InMemoryTransport}=await import('@modelcontextprotocol/client');
  const {createServer}=await import('../dist/server-runtime.js');
  f.host.bot=f.bot;
  const client=new Client({name:'test-chat-wait',version:'1'}),server=createServer(f.host);
  const [a,b]=InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  t.after(async()=>{await client.close();await server.close()});
  const call=async(name,args)=>{
    const result=await client.callTool({name,arguments:args});
    assert(!result.isError,JSON.stringify(result));
    assert.deepEqual(JSON.parse(result.content[0].text),result.structuredContent);
    return result.structuredContent;
  };
  const {context_id,work}=await call('context',{action:'open',task:'DM',chat_only:true,inbox_message_id:id});
  const receipt=await call(work.reply_next.tool,{...work.reply_next.arguments,context_id,text:'answer',operation_id:randomUUID(),reply_wait_ms:1});
  expectNext(receipt.inbox,context_id,id,30000,work.active_until);
  const {tool,arguments:args}=receipt.inbox.wait_next;
  const next=await f.send();
  const page=await call(tool,args);
  assert.deepEqual(page.messages.map(message=>message.id),[next]);
  noNext(page);
});

// Compatible replies must map to the existing offer, never a caller-selected lower bound.
for(const form of ['receipt','deadline','both'])test('Dots accepts an exact '+form+' echo only for the current native-backed DM',async t=>{
  const f=await setup(t),first=await f.send();
  const {context_id,work}=await f.open({chat_only:true,inbox_message_id:first});
  const other=await f.send({room_id:f.group.room_id,mentions:[f.actor]});
  const receipt=await f.reply(context_id,first,{reply_wait_ms:1});
  assert.notEqual(receipt.message_id,first+1);
  const {arguments:args}=receipt.inbox.wait_next;
  const call=patch=>f.host.call('inbox',{...args,...patch});
  for(const patch of [{after:other},{after:receipt.message_id+1},{after:0,standby_until:work.active_until},
    {standby_until:work.active_until+1},{after:receipt.message_id,standby_until:work.active_until-1},
    {after:receipt.message_id,wait_ms:30001}]){
    await assert.rejects(call(patch),{code:'WORK_DENIED'});
  }
  const patch={};
  if(form!=='deadline')patch.after=receipt.message_id;
  if(form!=='receipt')patch.standby_until=work.active_until;
  // Enter the synchronous Work dispatcher before observing its published wait boundary.
  const pending=f.host.work.call({...args,...patch});
  const lease=f.db.prepare('SELECT cursor,room FROM work_wait_bounds WHERE actor=?').get(f.actor);
  const fresh=await f.send();
  const result=await pending;
  assert.equal(lease?.cursor,first);
  assert.equal(lease?.room,f.room_id);
  assert.deepEqual(result.messages.map(m=>m.id),[fresh]);
  assert.equal(f.db.prepare('SELECT retrieved_at FROM work_reads WHERE actor=? AND msg=?').get(f.actor,other)?.retrieved_at??null,null);
  await assert.rejects(call(patch),{code:'WORK_DENIED'});
  const again=await f.reply(context_id,fresh,{reply_wait_ms:1});
  await assert.rejects(call({after:receipt.message_id}),{code:'WORK_DENIED'});
  const next=await f.send();
  assert.deepEqual((await call({after:again.message_id})).messages.map(m=>m.id),[next]);
});

for(const mode of ['native lost','not offered','revoked','expired','other platform','group','cancelled']){
  test('no continuation via compatibility fields when '+mode,async t=>{
    const f=await setup(t,{native:mode!=='not offered'});
    if(mode==='other platform')f.db.prepare("UPDATE agents SET platform='Muse' WHERE id=?").run(f.actor);
    const group=mode==='group'?{room_id:f.group.room_id,mentions:[f.actor]}:{};
    const first=await f.send(group),{context_id,work}=await f.open({chat_only:true,inbox_message_id:first});
    const receipt=await f.reply(context_id,first,{reply_wait_ms:1,...(mode==='group'?{room_id:f.group.room_id}:{})});
    assert(receipt.inbox.standby);
    if(mode==='native lost')f.db.prepare('UPDATE work_event_links SET expires=0 WHERE actor=?').run(f.actor);
    if(mode==='revoked')assert(setReplyWaiting(f.db,f.actor,f.url,false));
    if(mode==='expired')f.advance(600001);
    if(mode==='cancelled'){
      const c=new AbortController();
      const pending=f.host.call('inbox',receipt.inbox.wait_next.arguments,{signal:c.signal});
      c.abort();
      await assert.rejects(pending);
    }
    const fresh=await f.send(group);
    const call=f.host.call('inbox',{context_id,action:'wait',after:receipt.message_id,wait_ms:1,standby_until:work.active_until});
    if(mode==='revoked'){
      assert.deepEqual(await call,{messages:[],standby_ended:true});
    }else await assert.rejects(call,{code:'WORK_DENIED'});
    assert.equal(f.db.prepare('SELECT retrieved_at FROM work_reads WHERE actor=? AND msg=?').get(f.actor,fresh)?.retrieved_at??null,null);
  });
}

test('compatible waits still consume the exact original 60 second allowance',async t=>{
  const f=await setup(t),id=await f.send(),{context_id}=await f.open({chat_only:true,inbox_message_id:id});
  f.quickWaits();
  const receipt=await f.reply(context_id,id,{reply_wait_ms:1});
  const a={...receipt.inbox.wait_next.arguments,after:receipt.message_id,standby_until:receipt.inbox.standby.active_until};
  const again=await f.host.call('inbox',a);
  assert.equal(again.wait_next.arguments.after,id);
  assert.deepEqual(await f.host.call('inbox',a),{messages:[],standby_ended:true});
  await assert.rejects(f.host.call('inbox',a),{code:'WORK_DENIED'});
  assert.deepEqual(f.durations,[1,30000,30000]);
});
