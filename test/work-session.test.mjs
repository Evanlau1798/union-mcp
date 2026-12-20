import './enable-work.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { UnionHost } from '../dist/host.js';
import { HostObserver } from '../dist/host-observer.js';
import { TelemetryStore } from '../dist/telemetry-store.js';
import { WorkStore } from '../dist/work-store.js';
import { botRequest, changeConnection, connections } from '../dist/work-connections.js';
import { describeRequest } from '../dist/dashboard-request-summary.js';

async function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'union-session-'));
  const previous = process.env.UNION_MCP_WORK_DB;
  const store = new WorkStore(process.env.UNION_MCP_WORK_DB = join(cwd, 'work.sqlite'));
  const user = (action,fields) => store.call('user',{action,operation_id:randomUUID(),...fields});
  const {agent_id} = await user('pair',{name:'Test'});
  const {room_id} = await user('room',{peer_id:agent_id});
  const origin='https://test.invalid';
  assert(changeConnection(store.db,origin,{action:'create',agent_id}));
  const [{url}] = connections(store.db);
  const bot = botRequest(store.db,new URL(url).pathname.split('/')[2],origin,'sample','test-account');
  assert(changeConnection(store.db,origin,{action:'confirm',agent_id,url}));
  const host = new UnionHost({harnessDirectory:fileURLToPath(new URL('../harness/',import.meta.url)),stateDirectory:join(cwd,'state')},bot);
  const dbPath = join(cwd,'observations.sqlite');
  const observer = new HostObserver(host,{dbPath,channelId:'test',transport:'stdio',pollIntervalMs:0});
  host.setObserver(observer);
  observer.start();
  const telemetry = new TelemetryStore({dbPath});
  t.after(async()=>{
    await host.shutdown();
    telemetry.close();
    store.close();
    if(previous===undefined) delete process.env.UNION_MCP_WORK_DB;
    else process.env.UNION_MCP_WORK_DB=previous;
    rmSync(cwd,{recursive:true,force:true,maxRetries:5});
  });
  const {message_id} = await user('send',{room_id,text:'private question'});
  const open = (args={})=>host.call('context',{action:'open',task:'check',mode:'work',work_token:'paired',cwd,...args});
  const close = context_id=>host.call('task_close',{context_id});
  const get = context_id=>host.call('inbox',{action:'get',context_id,message_id});
  const reply = context_id=>host.call('message',{action:'send',context_id,room_id,reply_to:message_id,ack_reply:true,
    operation_id:randomUUID(),text:'private answer'});
  return {open,close,get,reply,host,telemetry,room_id,message_id,db:store.db,agent_id,cwd,origin,url};
}

test('claim conflicts show the next step without disclosing conversation or caller input', async t=>{
  const {open,reply,telemetry,room_id}=await fixture(t);
  const owner=await open({inbox_after:0});
  const other=await open();
  await assert.rejects(reply(other.context_id),{code:'INVALID_ARGUMENT'});
  const event=telemetry.listRequests().find(r=>r.tool==='message');
  assert.equal(event.error_code,'WORK_DELIVERY_UNAVAILABLE');
  assert.match(describeRequest(event).response,/同一個工作階段/);
  for(const secret of ['private answer','private question',room_id,other.context_id,owner.context_id])
    assert(!JSON.stringify(telemetry.listRequests()).includes(secret));
  assert((await reply(owner.context_id)).message_id);
});

test('a clean read-only close permits one explicit handoff, never a competing or automatic one', async t=>{
  const {open,close,get,reply,message_id}=await fixture(t);
  const first=await open({inbox_after:0});
  const second=await open();
  assert.equal(first.work.messages[0].id,message_id);
  assert.deepEqual((await get(second.context_id)).messages,[]);
  await close(first.context_id);
  assert.deepEqual((await open({inbox_after:0})).work.messages,[]);
  assert.deepEqual((await open({inbox_message_id:message_id})).work.messages,[]);
  assert.deepEqual((await get(second.context_id)).messages.map(m=>m.id),[message_id]);
  await assert.rejects(reply(first.context_id));
  const third=await open();
  assert.deepEqual((await get(third.context_id)).messages,[]);
  await close(second.context_id);
  assert.deepEqual((await get(third.context_id)).messages,[]);
});

test('an explicitly retrieved returned message can be answered once',async t=>{
  const {open,close,get,reply,db,message_id}=await fixture(t);
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const first=await open({inbox_message_id:message_id});
  await close(first.context_id);
  const second=await open();
  now+=115000;
  assert.equal((await get(second.context_id)).messages.length,1);
  now+=6000;
  assert.deepEqual((await open({inbox_after:0})).work.messages,[],'the first read deadline must not steal a fresh handoff');
  assert((await reply(second.context_id)).message_id);
  await assert.rejects(reply(second.context_id));
  assert.equal(db.prepare('SELECT count(*) n FROM messages WHERE reply_to=?').get(message_id).n,1);
});

test('closing after a tool operation does not release the delivery for manual reuse', async t=>{
  const {open,close,get,host}=await fixture(t);
  const first=await open({inbox_after:0});
  const {work}=host.state.getContext(first.context_id);
  await host.work.authorize(host.state.getContext(first.context_id),'read',{});
  await host.work.finish(work,'read',{});
  await close(first.context_id);
  assert.deepEqual((await get((await open()).context_id)).messages,[]);
});

for (const mode of ['poll','wait','open']) test('a clean close cannot be stolen after the stall timer by '+mode,async t=>{
  const {open,host,close,message_id}=await fixture(t);
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  await close((await open({inbox_after:0})).context_id);
  now+=120001;
  const {context_id}=await open();
  const other=mode==='open'?(await open({inbox_after:0})).work:await host.call('inbox',
    mode==='poll'?{action:'get',context_id,after:0}:{action:'wait',context_id,after:0,wait_ms:5});
  assert.deepEqual(other.messages.map(m=>m.id),[]);
  // A directed reminder for this exact delivery still works after the original deadline.
  const wake=await open({inbox_message_id:message_id});
  assert.deepEqual(wake.work.messages.map(m=>m.id),[message_id]);
  assert.deepEqual((await host.call('inbox',{action:'get',context_id,message_id})).messages,[]);
});

for(const action of ['rotate','recover'])test('a replacement connection cannot reclaim a delivery after '+action,async t=>{
  const {open,close,agent_id,db,url,cwd,message_id,origin}=await fixture(t);
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const first=await open({inbox_message_id:message_id});
  await close(first.context_id);
  const request=link=>botRequest(db,new URL(link).pathname.split('/')[2],origin,'replacement','test-account');
  if(action==='recover'){
    assert.equal(request(url),undefined);
    const {recovery}=connections(db)[0];
    assert(changeConnection(db,origin,{action,agent_id,url,request_id:recovery.id}));
  }else{
    assert(changeConnection(db,origin,{action,agent_id,url}));
    const next=connections(db)[0].url;
    assert.equal(request(next).confirmed,false);
    assert(changeConnection(db,origin,{action:'confirm',agent_id,url:next}));
  }
  const next=request(connections(db)[0].url);
  assert.equal(next.confirmed,true);
  const host=new UnionHost({harnessDirectory:fileURLToPath(new URL('../harness/',import.meta.url)),stateDirectory:join(cwd,'replacement')},next);
  const reopen=options=>host.call('context',{action:'open',task:'retry',mode:'work',work_token:'paired',cwd,...options});
  try {
    const {context_id}=await reopen({});
    const get=()=>host.call('inbox',{action:'get',context_id,message_id});
    assert.deepEqual((await get()).messages.map(m=>m.id),[]);
    now+=120001;
    assert.deepEqual((await get()).messages.map(m=>m.id),[]);
    assert.deepEqual((await reopen({inbox_after:0})).work.messages.map(m=>m.id),[]);
    assert.deepEqual((await reopen({inbox_message_id:message_id})).work.messages.map(m=>m.id),[]);
  }finally{await host.shutdown()}
});
