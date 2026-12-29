import './enable-work.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {fixture} from './work-handling-fixture.mjs';
import {fixture as webhook,params} from './work-webhook-fixture.mjs';
import {replyWaitGrant,setReplyWaiting} from '../dist/work-connections.js';
import {install as installEvents} from '../dist/work-events-monitor.js';
import {offerMainReply} from '../dist/work-main-standby.js';
import {wakeAllowed} from '../dist/work-recovery.js';

const prefix='Union MCP · Wake test. Reply to this message within 120 seconds with only this code: ';
function probe(f,text=prefix+'012345abcdef',room=f.room_id) {
  f.store.sendWakeTest(f.actor,room,text);
  return Number(f.db.prepare('SELECT msg FROM work_event_tests WHERE actor=?').get(f.actor).msg);
}
const ids=page=>page.messages.map(m=>m.id);
const opt=(f,value=true)=>assert.equal(setReplyWaiting(f.db,f.actor,f.url,value),true);
const state=(f,id)=>f.db.prepare('SELECT * FROM work_reads WHERE msg=? AND actor=?').get(id,f.actor);
const wait=(f,context_id,fields={})=>f.host.work.call({context_id,action:'wait',after:0,wait_ms:1,...fields});
const argsFor=(id,room_id,reply_wait_ms)=>({action:'send',room_id,reply_to:id,ack_reply:true,reply_wait_ms});
const noOffer=page=>{
  assert.equal(page.reply_next,undefined);
  assert.equal(page.reply_wait_ms,undefined);
  assert.equal(page.standby,undefined);
};

test('expired and replaced dashboard tests stay in history and out of automatic delivery and activity',async t=>{
  const f=await fixture(t);
  installEvents(f.db);
  opt(f);
  const normal=await f.send();
  const until=Date.now()+600000;
  f.advance(1000);
  const old=probe(f), old2=probe(f,prefix+'abcdef012345');
  f.advance(120000);
  const live=probe(f);
  assert.equal(wakeAllowed(f.db,f.actor,old,Date.now()),false);
  assert.equal(wakeAllowed(f.db,f.actor,live,Date.now()),true);
  const active=await f.open({inbox_after:0});
  assert.deepEqual(ids(active.work),[normal,live]);
  assert.equal(active.work.active_until,until);
  noOffer(active.work);
  assert.equal(state(f,old),undefined);
  assert.equal(state(f,old2),undefined);
  f.advance(120000);
  const exact=await f.open({inbox_message_id:old});
  assert.deepEqual(ids(exact.work),[old]);
  noOffer(exact.work);
  const replay=await f.reply(exact.context_id,old,{reply_wait_ms:1});
  noOffer(replay);
  assert.equal(replay.inbox,undefined);
  const explicit=await f.host.work.call({context_id:exact.context_id,action:'get',message_id:old2});
  assert.deepEqual(ids(explicit),[old2]);
  noOffer(explicit);
  const history=await f.host.work.call({context_id:exact.context_id,action:'read_chat',session_id:f.room_id});
  assert.deepEqual(ids(history).slice(0,4),[normal,old,old2,live]);
  assert.equal(f.db.prepare('SELECT passed_at FROM work_event_tests WHERE actor=?').get(f.actor).passed_at,null);
});

test('an ordinary user send matching the full legacy test format still arrives',async t=>{
  const f=await fixture(t);
  installEvents(f.db);
  const old=probe(f);
  const nearLegacy=probe(f,prefix+'012345ABCDEf');
  probe(f);
  const same=await f.send({text:prefix+'012345abcdef'});
  const followUp=await f.send({text:'My next question',reply_to:old});
  f.advance(120000);
  const {work}=await f.open({inbox_after:0});
  assert.deepEqual(ids(work),[nearLegacy,same,followUp]);
  assert.equal(work.active_until,Date.now()+480000);
  assert.equal(state(f,old),undefined);
});

test('replies to replaced tests cannot be caught up or renew a later standby window',async t=>{
  const f=await fixture(t);
  installEvents(f.db);
  const old=probe(f,undefined,f.group.room_id);
  const exact=await f.open({inbox_message_id:old});
  const recipient=f.other.agent_id;
  const {message_id:answer}=await f.reply(exact.context_id,old,
    {room_id:f.group.room_id,mentions:[recipient]});
  assert.ok(f.db.prepare('SELECT 1 FROM delivery WHERE msg=? AND actor=?').get(answer,recipient));
  f.advance(120000);
  probe(f,undefined,f.group.room_id);
  const peer=await f.open({work_token:f.other.token,inbox_after:0},f.host,null);
  assert.deepEqual(ids(peer.work),[]);
  assert.equal(peer.work.active_until,null);
  const byId=await f.open({work_token:f.other.token,inbox_message_id:answer},f.host,null);
  assert.deepEqual(ids(byId.work),[answer]);
});

test('a webhook still delivers the live test and ordinary message, skipping expired tests without altering receipts',async t=>{
  const f=await webhook(t);
  await f.run('events/subscribe',params());
  const old=probe(f,undefined,f.room);
  f.fake.now+=120000;
  const live=probe(f,undefined,f.room);
  const {message_id}=await f.user('send',{room_id:f.room,text:'ordinary'});
  await f.service.deliver();
  assert.deepEqual(f.fake.calls.map(e=>e.data.message_id),[live]);
  await f.reply(live,'received');
  await f.service.deliver();
  assert.deepEqual(f.fake.calls.map(e=>e.data.message_id),[live,message_id]);
  assert.equal(state(f,old),undefined);
});

test('the normal exact delivery supplies the combined reply and refreshes the offer for a new message',async t=>{
  const f=await fixture(t);
  opt(f);
  const first=await f.send();
  const {work,context_id}=await f.open({inbox_message_id:first});
  assert.equal(work.reply_next?.tool,'message');
  assert.deepEqual(work.reply_next.arguments,argsFor(first,f.room_id,20000));
  f.advance(250);
  const pending=f.host.work.call({...work.reply_next.arguments,reply_wait_ms:1000,context_id,
    text:'answer',operation_id:randomUUID()});
  assert.ok(f.db.prepare('SELECT 1 FROM work_waiting WHERE actor=?').get(f.actor)||
    await delay(10).then(()=>f.db.prepare('SELECT 1 FROM work_waiting WHERE actor=?').get(f.actor)));
  const second=await f.send({room_id:f.group.room_id,mentions:[f.actor]});
  const result=await pending;
  assert.deepEqual(ids(result.inbox),[second]);
  assert.equal(result.inbox.reply_wait_ms,20000);
  assert.equal(result.inbox.active_until,Date.now()+600000);
  assert.match(result.next_action,/inbox\.messages/);
  assert.equal(f.db.prepare("SELECT outcome FROM work_wait_segments WHERE source='reply'").get().outcome,'available');
});

test('an offer that crosses the deadline while being prepared never supplies an unusable wait',async t=>{
  const f=await fixture(t);
  const first=await f.send();
  const until=Date.now()+600000;
  const {work,context_id}=await f.open({inbox_message_id:first});
  opt(f);
  const binding={...f.host.state.getContext(context_id).work,mainWait:undefined};
  const grant=replyWaitGrant(f.db,f.actor);
  let samples=0;
  t.mock.method(Date,'now',()=>samples++?until:until-1);
  const page={messages:work.messages,delivery:work.delivery};
  offerMainReply(f.db,binding,page,grant,false);
  noOffer(page);
  assert.equal(binding.mainWait.reply,undefined);
});

test('a live verification ignores the automatic waiter and is still available in its own exact context',async t=>{
  const f=await fixture(t);
  installEvents(f.db);
  opt(f);
  const first=await f.send();
  const {context_id}=await f.open({inbox_message_id:first});
  const sent=await f.reply(context_id,first);
  const live=probe(f);
  const idle=await wait(f,context_id);
  assert.deepEqual(ids(idle),[]);
  assert.deepEqual(idle.standby,sent.standby);
  assert.equal(state(f,live),undefined);
  const exact=await f.open({inbox_message_id:live});
  assert.deepEqual(ids(exact.work),[live]);
  noOffer(exact.work);
  const verified=await f.reply(exact.context_id,live,{text:'012345abcdef',reply_wait_ms:1});
  assert.ok(verified.message_id);
  assert.equal(verified.inbox,undefined);
  noOffer(verified);
  assert.equal(f.db.prepare('SELECT passed_at FROM work_event_tests WHERE msg=?').get(live).passed_at,Date.now());
});

test('explicit same-room standby takes the next human DM rather than an intervening live test',async t=>{
  const f=await fixture(t);
  installEvents(f.db);
  opt(f);
  const pending=f.open({chat_only:true,inbox_wait_ms:1000,inbox_standby_ms:90000});
  await delay(25);
  const live=probe(f);
  const first=await f.send();
  const {work}=await pending;
  assert.deepEqual(ids(work),[first]);
  assert.equal(state(f,live),undefined);
  assert.deepEqual(ids((await f.open({inbox_message_id:live})).work),[live]);
});

test('an ordinary reply returns immediately with a bounded standby, which does not refresh on a probe, idle, or replay',async t=>{
  const f=await fixture(t);
  installEvents(f.db);
  opt(f);
  const first=await f.send();
  const until=Date.now()+600000;
  const {context_id}=await f.open({inbox_message_id:first});
  f.advance(590000);
  const p=probe(f);
  f.advance(100);
  // Let a replaced test linger unread, with no live verification in the inbox.
  f.db.prepare('DELETE FROM work_event_tests WHERE msg=?').run(p);
  const op={operation_id:randomUUID()};
  const sent=await f.reply(context_id,first,op);
  assert.equal(sent.inbox,undefined);
  assert.equal(f.db.prepare('SELECT count(*) n FROM work_wait_segments').get().n,0);
  assert.deepEqual(sent.standby,{action:'wait',after:0,active_until:until,wait_ms:9900});
  assert.match(sent.next_action,/inbox\.wait/);
  const idle=await wait(f,context_id);
  assert.deepEqual(ids(idle),[]);
  assert.deepEqual(idle.standby,sent.standby);
  assert.match(idle.next_action,/inbox\.wait/);
  assert.equal(state(f,p),undefined);
  const replay=await f.reply(context_id,first,op);
  assert.equal(replay.message_id,sent.message_id);
  noOffer(replay);
  f.advance(9900);
  const next=await f.send();
  assert.equal((await wait(f,context_id)).standby_ended,true);
  assert.equal((await wait(f,context_id)).standby_ended,true);
  assert.equal(state(f,next),undefined);
});

for(const change of ['no consent','replaced','expired','source muted','stopped','unoffered']) {
  test('an ordinary reply offers no automatic wait when '+change,async t=>{
    const f=await fixture(t);
    if(change==='stopped')installEvents(f.db);
    if(change!=='no consent')opt(f);
    const first=await f.send();
    const {context_id,work}=await f.open(change==='unoffered'?{}:{inbox_message_id:first});
    if(change==='replaced'){opt(f,false);opt(f)}
    if(change==='expired')f.advance(600000);
    if(change==='source muted')f.db.prepare('INSERT INTO work_silent VALUES(?,?)').run(f.actor,f.room_id);
    if(change==='stopped')f.db.prepare("UPDATE work_wake_decisions SET state='stopped' WHERE actor=? AND msg=?").run(f.actor,first);
    if(change==='no consent'||change==='unoffered')noOffer(work);
    if(change==='source muted') {
      await assert.rejects(f.reply(context_id,first));
      assert.equal((await wait(f,context_id)).standby_ended,true);
    } else noOffer(await f.reply(context_id,first));
  });
}

for(const change of ['replaced','cancelled','competing']) {
  test('an established main standby cannot be restarted after '+change,async t=>{
    const f=await fixture(t);
    opt(f);
    const first=await f.send();
    const {context_id}=await f.open({inbox_message_id:first});
    assert.ok((await f.reply(context_id,first)).standby);
    if(change==='replaced'){opt(f,false);opt(f)}
    if(change==='cancelled'){
      const controller=new AbortController();
      const pending=f.host.work.call({context_id,action:'wait',after:0,wait_ms:1000},controller.signal);
      controller.abort();
      await assert.rejects(pending);
    }
    if(change==='competing'){
      const controller=new AbortController();
      const other=await f.open({inbox_after:0});
      const pending=f.host.work.call({context_id:other.context_id,action:'wait',after:0,wait_ms:1000},controller.signal);
      assert.equal((await wait(f,context_id)).already_waiting,true);
      controller.abort();
      await assert.rejects(pending);
    }
    const next=await f.send();
    assert.equal((await wait(f,context_id)).standby_ended,true);
    assert.equal(state(f,next),undefined);
  });
}
