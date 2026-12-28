import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {fixture as receiver} from './work-wake-fixture.mjs';
import {fixture,params} from './work-webhook-fixture.mjs';
import {WorkEvents} from '../dist/work-events.js';
import {recordRetrieval} from '../dist/work-receipts.js';

import {botRequest,changeConnection} from '../dist/work-connections.js';
import {take,toolStarted,toolFinished} from '../dist/work-handling.js';

async function lab(t,mode='default'){
  const old=process.env.UNION_MCP_WAKE_COORDINATION;
  if(mode==='default')delete process.env.UNION_MCP_WAKE_COORDINATION;
  else process.env.UNION_MCP_WAKE_COORDINATION=mode;
  t.after(()=>{if(old===undefined)delete process.env.UNION_MCP_WAKE_COORDINATION;else process.env.UNION_MCP_WAKE_COORDINATION=old});
  const {fake}=await fixture(t),f=await receiver(t);
  const {db,agent_id:actor}=f;
  db.prepare("UPDATE agents SET platform='ChatGPT Dots' WHERE id=?").run(actor);
  await f.start();
  const service=new WorkEvents(db,'boost');
  const sub=()=>service.request('events/subscribe',params(),undefined,actor);
  const arm=async()=>{
    const r=await f.settings('boost');
    assert.equal(r.status,200);
    assert.match(r.wake_instruction,/subagent/i);
    assert.match(r.wake_instruction,/inbox_message_id/);
    assert.match(r.wake_instruction,/task_close/);
    assert.equal(r.subscriptions.find(s=>s.agent_id===actor).wake.boost,true);
    return r.wake_instruction.match(/uwake_[a-f0-9]{64}/)[0];
  };
  const boost=async()=>{
    await sub();
    const key=await arm();
    const ws=f.dial(key);
    await once(ws,'open');
    return ws;
  };
  return {...f,service,sub,fake,arm,boost,actor};
}
async function received(f){
  const ws=await f.boost();
  const notice=once(ws,'message',{signal:AbortSignal.timeout(4500)});
  const {message_id:id}=await f.send();
  await f.service.deliver();
  assert.equal(f.fake.calls.length,0);
  assert.equal(JSON.parse((await notice)[0]).message_id,id);
  assert.equal(f.db.prepare('select count(*) n from work_wake where actor=?').get(f.actor).n,0);
  return id;
}

for(const mode of ['default','enforce']){
  test(mode+' boost keeps a durable native fallback when the cloud worker disappears after notification',async t=>{
    const f=await lab(t,mode);
    const id=await received(f);
    const restarted=new WorkEvents(f.db,'boost');
    f.fake.now+=19999;
    await restarted.deliver();
    assert.equal(f.fake.calls.length,0);
    f.fake.now++;
    await restarted.deliver();
    await restarted.deliver();
    assert.equal(f.fake.calls.length,1);
    assert.equal(f.db.prepare("select route from work_wake_decisions where msg=?").get(id).route,'webhook');
  });
  test(mode+' boost prevents duplicate delivery after a confirmed reply',async t=>{
    const f=await lab(t,mode);
    const id=await received(f);
    await f.call(f.actor,'send',{room_id:f.room_id,text:'ok',reply_to:id,ack_reply:true});
    f.fake.now+=30000;
    await f.service.deliver();
    assert.equal(f.fake.calls.length,0);
    await f.send();await f.service.deliver();
    assert.equal(f.fake.calls.length,1);
  });
}
test('stale, disconnected or unarmed receivers do not strand or replay a message',async t=>{
  const f=await lab(t);await f.sub();
  const key=await f.arm();
  await f.send();await f.service.deliver();
  assert.equal(f.fake.calls.length,1);
  const ws=f.dial(key);await once(ws,'open');
  let duplicate=false;ws.on('message',()=>duplicate=true);
  await new Promise(resolve=>setTimeout(resolve,550));
  ws.close();await once(ws,'close');assert.equal(duplicate,false);
  f.fake.now+=16000; // native batching guard for the previous unanswered notification
  await f.send();await f.service.deliver();
  assert.equal(f.fake.calls.length,2);
});
for(const mode of ['default','enforce']){
  test(mode+' a successful tool protects unfinished work until the idle recovery deadline',async t=>{
    const f=await lab(t,mode),id=await received(f),owner='active-worker';
    take(f.db,f.actor,owner,[id]);
    recordRetrieval(f.db,f.actor,[id]);
    f.fake.now+=15000;
    toolStarted(f.db,f.actor,{owner,exact:true,catchUp:true},()=>{});
    toolFinished(f.db,f.actor,owner,false);
    f.fake.now+=14000;
    await f.service.deliver();assert.equal(f.fake.calls.length,0);
    f.fake.now+=105999;await f.service.deliver();assert.equal(f.fake.calls.length,0);
    f.fake.now++;await f.service.deliver();assert.equal(f.fake.calls.length,1);
    f.fake.now+=120001;await f.service.deliver();assert.equal(f.fake.calls.length,1);
  });
}
test('only an expired and never paired device can be replaced on boost',async t=>{
  const f=await lab(t);await f.sub();
  await f.device();
  await assert.rejects(f.settings('boost'),{code:'INVALID_ARGUMENT'});
  f.db.prepare('update work_wake_devices set deadline=?,paired_at=? where actor=?').run(f.fake.now-1,f.fake.now-2,f.actor);
  await assert.rejects(f.settings('boost'),{code:'INVALID_ARGUMENT'});
  f.db.prepare('update work_wake_devices set paired_at=NULL where actor=?').run(f.actor);
  await f.arm();
  assert.equal(f.db.prepare('select count(*) n from work_wake_devices where actor=?').get(f.actor).n,0);
});
test('a retrieval with a lost response gets a bounded grace but never permanently consumes native delivery',async t=>{
  const f=await lab(t),id=await received(f);
  f.fake.now+=19000;
  recordRetrieval(f.db,f.actor,[id]);
  f.fake.now+=1001;
  await f.service.deliver();assert.equal(f.fake.calls.length,0);
  f.fake.now+=7000;
  await f.service.deliver();assert.equal(f.fake.calls.length,1);
});
test('boost requires a local, verified Dots route and cannot replace another grant',async t=>{
  const f=await lab(t);
  await assert.rejects(f.settings('boost'),{code:'INVALID_ARGUMENT'});
  await f.sub();
  assert.equal((await f.settings('boost',false)).status,403);
  f.db.prepare("update agents set platform='Muse' where id=?").run(f.actor);
  await assert.rejects(f.settings('boost'),{code:'INVALID_ARGUMENT'});
  f.db.prepare("update agents set platform='ChatGPT Dots' where id=?").run(f.actor);
  await f.arm();
  await assert.rejects(f.settings('boost'),{code:'INVALID_ARGUMENT'});
  assert.equal((await f.settings()).wake_instruction,undefined);
  assert.equal((await f.settings('disarm')).status,200);
  await f.send();await f.service.deliver();assert.equal(f.fake.calls.length,1);
});
test('a grant cannot accelerate unbound legacy rows or a nearly expired native fallback',async t=>{
  const f=await lab(t);
  const ws=await f.boost(),seen=[];
  ws.on('message',data=>seen.push(JSON.parse(data).message_id));
  const {message_id}=await f.send();
  f.db.prepare('delete from work_wake_decisions where msg=?').run(message_id);
  await new Promise(resolve=>setTimeout(resolve,700));
  assert.deepEqual(seen,[]);
  f.db.prepare("update work_event_links set expires=?").run(f.fake.now+27000);
  await f.send();
  await new Promise(resolve=>setTimeout(resolve,600));
  assert.deepEqual(seen,[]);
  ws.close();
});
test('a confirmed worker recycled before replying still gets the existing single idle recovery',async t=>{
  const f=await lab(t);
  const id=await received(f);
  recordRetrieval(f.db,f.actor,[id]);
  f.db.prepare("insert into work_handling(msg,actor,owner) values(?,?,'recycled')").run(id,f.actor);
  f.db.prepare("update delivery set state='read' where msg=? and actor=?").run(id,f.actor);
  await f.service.deliver();
  f.fake.now+=119999;await f.service.deliver();assert.equal(f.fake.calls.length,0);
  f.fake.now++;
  await f.service.deliver();assert.equal(f.fake.calls.length,1);
  f.fake.now+=120001;
  await f.service.deliver();assert.equal(f.fake.calls.length,1);
});
test('late native dispatch does not claim one-time acceleration for an unrelated task',async t=>{
  const f=await lab(t);
  const ws=await f.boost();
  const result=once(ws,'message',{signal:AbortSignal.timeout(4500)});
  const {message_id:id}=await f.send();
  f.fake.now+=1800;
  await f.service.deliver();assert.equal(f.fake.calls.length,1);
  const {message_id:second}=await f.send();
  assert.notEqual(id,second);
  assert.equal(JSON.parse((await result)[0]).message_id,second);
});
test('an older settings window cannot revoke the new acceleration grant',async t=>{
  const f=await lab(t);await f.sub();await f.arm();
  const first=(await f.settings()).subscriptions.find(s=>s.agent_id===f.actor).wake;
  assert.ok(first.boost_id);
  await f.settings('stop_boost',true,{boost_id:first.boost_id});
  await f.arm();
  await assert.rejects(f.settings('stop_boost',true,{boost_id:first.boost_id}),{code:'INVALID_ARGUMENT'});
  assert.notEqual((await f.settings()).subscriptions.find(s=>s.agent_id===f.actor).wake.boost_id,first.boost_id);
});
test('cancellation before the socket fallback deadline is final',async t=>{
  const f=await lab(t);
  const id=await received(f);
  f.db.prepare("update work_wake_decisions set state='stopped' where msg=?").run(id);
  f.fake.now+=40000;
  await f.service.deliver();assert.equal(f.fake.calls.length,0);
});
test('unsubscribing from the only accelerated event disconnects the receiver',async t=>{
  const f=await lab(t);
  const ws=await f.boost();
  await f.settings('subscribe',true,{events:['work.mentioned'],manual:false});
  assert.equal(f.db.prepare('select count(*) n from work_wake where actor=?').get(f.actor).n,0);
  await once(ws,'close',{signal:AbortSignal.timeout(3000)});
});
test('a mixed-version receiver must explicitly advertise single-use delivery',async t=>{
  const f=await lab(t);await f.sub();
  const item=(await f.settings()).subscriptions.find(s=>s.agent_id===f.actor);
  assert.deepEqual(item.boost,['work.direct_message']);
  assert.match(f.db.prepare('select instance from work_wake_listener').get().instance,/\.boost1$/);
  f.db.exec("update work_wake_listener set instance=replace(instance,'.boost1','')");
  assert.equal((await f.settings()).subscriptions.find(s=>s.agent_id===f.actor).boost,undefined);
  await assert.rejects(f.settings('boost'),{code:'INVALID_ARGUMENT'});
});

test('pause revokes a ready boost, including its short-lived capability',async t=>{
  const f=await lab(t);
  const ws=await f.boost();
  await f.settings('pause',true,{paused:true});
  assert.equal(f.db.prepare('select count(*) n from work_wake where actor=?').get(f.actor).n,0);
  await once(ws,'close',{signal:AbortSignal.timeout(3000)});
  await f.send();await f.service.deliver();
  assert.equal(f.fake.calls.length,0);
});

test('an expired live heartbeat cannot defer native delivery indefinitely',async t=>{
  const f=await lab(t);await f.sub();await f.arm();
  f.db.prepare('update work_wake set live=?').run(f.fake.now+10000);
  await f.send();await f.service.deliver();assert.equal(f.fake.calls.length,0);
  f.fake.now+=1500;
  await f.service.deliver();assert.equal(f.fake.calls.length,1);
});
test('renewing a legacy grant cannot change the lifetime or meaning of a boost',async t=>{
  const f=await lab(t);await f.sub();await f.arm();
  await assert.rejects(f.settings('arm'),{code:'INVALID_ARGUMENT'});
  await assert.rejects(f.settings('pair_device'),{code:'INVALID_ARGUMENT'});
});
test('a scoped native subscription never delivers another room through the socket',async t=>{
  const f=await lab(t);
  const {room_id}=await f.user('room',{name:'group',members:[f.actor]});
  await f.service.request('events/subscribe',params('work.mentioned',room_id),undefined,f.actor);
  const key=await f.arm();
  const ws=f.dial(key);await once(ws,'open');
  const second=await f.user('room',{name:'other',members:[f.actor]});
  await f.send(second.room_id,[f.actor]);
  const {message_id}=await f.send(room_id,[f.actor]);
  const [msg]=await once(ws,'message',{signal:AbortSignal.timeout(3500)});
  assert.equal(JSON.parse(msg).message_id,message_id);
});
test('explicit observation never arms or delays a native webhook',async t=>{
  const f=await lab(t,'observe');await f.sub();
  await assert.rejects(f.settings('boost'),{code:'INVALID_ARGUMENT'});
  await f.send();await f.service.deliver();assert.equal(f.fake.calls.length,1);
});
for(const connected of [false,true]){
  test('recover invalidates the '+(connected?'live':'unused')+' boost without interrupting native delivery',async t=>{
    const f=await lab(t);
    await f.sub();
    const key=await f.arm(),id=new URL(f.url).pathname.split('/')[2];
    const ws=connected?f.dial(key):null;
    if(ws)await once(ws,'open');
    assert.equal(botRequest(f.db,id,f.origin,'replacement','user'),undefined);
    const {request_id}=f.db.prepare("select request_id from work_identity where id=?").get(id);
    assert.ok(request_id);
    const recover=action=>changeConnection(f.db,f.origin,{agent_id:f.actor,url:f.url,action,request_id});
    assert.ok(recover('recover'));
    const socket=ws??f.dial(key);
    let count=0,opened=false;
    socket.on('open',()=>{opened=true});
    socket.on('error',()=>{});
    socket.on('message',()=>{count++});
    const closed=new Promise(resolve=>socket.once('close',()=>resolve(true)));
    await f.send();
    await f.service.deliver();
    assert.equal(await Promise.race([closed,new Promise(resolve=>setTimeout(()=>resolve(false),1800).unref())]),true);
    assert.equal(opened,false);assert.equal(count,0);
    assert.equal(f.fake.calls.length,1);
    assert.equal(f.db.prepare('select count(*) n from work_wake where actor=?').get(f.actor).n,0);
  });
}
