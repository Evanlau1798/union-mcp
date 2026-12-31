import './enable-work.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {fixture} from './work-handling-fixture.mjs';
import {setReplyWaiting} from '../dist/work-connections.js';
import {roomReceivers,directReceivers} from '../dist/dashboard-work-settings.js';
import {managedWorkSource} from '../dist/work-wake.js';
import {install} from '../dist/work-events-monitor.js';

for(const change of ['old account','old subscription','current account','changed generation']){
  test('long DM continuations require the currently paired Dots account: '+change,async t=>{
    const {actor,db,send,url,open,reply,bot}=await fixture(t);
    db.prepare("UPDATE agents SET platform='ChatGPT Dots' WHERE id=?").run(actor);
    install(db);
    db.prepare(`INSERT INTO work_event_links(actor,kind,owner,ticket,expires,id,sealed,verified,position)
      VALUES(?,'work.direct_message','user','auto:test',?,'fixture',zeroblob(8),?,0)`)
      .run(actor,Date.now()+3600000,Date.now());
    assert(setReplyWaiting(db,actor,url,true));
    const id=await send(),{context_id}=await open({chat_only:true,inbox_message_id:id});
    if(change==='old account')db.prepare("UPDATE work_identity SET account='new-account' WHERE id=?").run(bot.id);
    if(change==='old subscription')db.prepare("UPDATE work_event_links SET owner='old-account' WHERE actor=?").run(actor);
    if(change==='changed generation')db.prepare('UPDATE work_identity SET generation=generation+1 WHERE id=?').run(bot.id);
    const sent=reply(context_id,id,{reply_wait_ms:1});
    if(change==='changed generation')return assert.rejects(sent,{code:'WORK_AUTH'});
    const {standby}= (await sent).inbox;
    assert.equal(standby.wait_ms,change==='current account'?30000:20000);
  });
}

const accessDenied = {code:'WORK_DENIED'};
test('only the room covered by a text wait advertises a waiting receiver',async t=>{
  const {actor,db,send,open,reply,group,url,room_id}=await fixture(t);
  managedWorkSource.set(db,origin=>({public_url:origin}));
  assert(setReplyWaiting(db,actor,url,true));
  for(const room of [room_id,group.room_id]){
    const first=await send({room_id:room,mentions:room===room_id?[]:[actor]});
    const {context_id}=await open(chat(first));
    const waiting=reply(context_id,first,{room_id:room,reply_wait_ms:120});
    await delay(20);
    const actual=[roomReceivers({db},room_id)[actor],roomReceivers({db},group.room_id)[actor],directReceivers({db})[actor]];
    await waiting;
    assert.deepEqual(actual.map(x=>x==='waiting'),[room===room_id,room!==room_id,room===room_id]);
    assert.notEqual(roomReceivers({db},room)[actor],'waiting');
  }
});

test('an unconfirmed close is visible only for its current recipient until a new claim',async t=>{
  const {host,db,open,user,group,actor,send,other,advance}=await fixture(t);
  const m=await send({room_id:group.room_id,mentions:[actor]});
  const receipt=async id=>(await user('snapshot',{room_id:group.room_id})).messages.find(r=>r.id===m).receipts.find(r=>r.actor===id);
  const {context_id}=await open(chat(m));
  assert.equal((await receipt(actor)).closed_unconfirmed_at,undefined);
  advance(9000);
  const rev=()=>db.prepare('SELECT rev FROM config').get().rev;
  const before=rev();
  await host.call('task_close',{context_id});
  const closed=await receipt(actor);
  assert.equal(closed.closed_unconfirmed_at,Date.now());
  assert.equal(closed.read,undefined);
  assert.equal(closed.replied_at,undefined);
  assert.ok(rev()>before);
  assert.equal((await receipt(other.agent_id)).closed_unconfirmed_at,undefined);
  const recovery=await open({inbox_after:0});
  const page=await host.call('inbox',{context_id:recovery.context_id,action:'get',message_id:m});
  assert.equal(page.messages[0].id,m);
  assert.equal((await receipt(actor)).closed_unconfirmed_at,undefined);
});

test('a follow-up left unconfirmed is distinct from the message already answered in the same context',async t=>{
  const {host,actor,send,user,wait,context_id,first,room_id,advance}=await idle(t);
  const next=await send();
  assert.equal((await wait()).messages[0].id,next);
  advance(9000);
  await host.call('task_close',{context_id});
  const {messages}=await user('snapshot',{room_id});
  const receipt=id=>messages.find(r=>r.id===id).receipts.find(r=>r.actor===actor);
  assert.ok(receipt(first).replied_at);
  assert.equal(receipt(first).closed_unconfirmed_at,undefined);
  assert.equal(receipt(next).closed_unconfirmed_at,Date.now());
});
const chat = id => ({inbox_message_id:id,chat_only:true});
test('a clean close ends a typing indicator without implying the Bot read or replied',async t=>{
  const {host,open,send,user,room_id,actor}=await fixture(t);
  const message_id=await send();
  const {context_id}=await open({inbox_message_id:message_id});
  const receipt=async()=>(await user('snapshot',{room_id})).messages[0].receipts.find(r=>r.actor===actor);
  await host.call('inbox',{context_id,action:'typing',message_id,active:true,operation_id:randomUUID()});
  assert.ok((await receipt()).replying_until);
  await host.call('task_close',{context_id});
  const stopped=await receipt();
  assert.equal(stopped.replying_until,undefined);
  assert.equal(stopped.read,undefined);
  assert.ok(stopped.closed_unconfirmed_at);
});
async function idle(t) {
  const f=await fixture(t);
  assert(setReplyWaiting(f.db,f.actor,f.url,true));
  const first=await f.send();
  const {context_id}=await f.open(chat(first));
  const input={reply_wait_ms:10,operation_id:randomUUID()};
  const result=await f.reply(context_id,first,input);
  const wait=(extra={},signal)=>f.host.call('inbox',{action:'wait',context_id,after:first,wait_ms:10,...extra},{signal});
  return {...f,first,context_id,input,result,wait};
}

test('an opted-in text reply hands off an idle wait in the same room without reopening or re-sending',async t=>{
  const {result,wait,context_id,first,send,group,open,reply,input,advance}=await idle(t);
  const until=Date.now()+600000;
  assert.deepEqual(result.inbox.standby,{action:'wait',after:first,wait_ms:20000,active_until:until});
  assert.equal((await reply(context_id,first,input)).inbox,undefined);
  advance(590000);
  const foreign=await send({room_id:group.room_id});
  const empty=await wait();
  assert.deepEqual(empty.messages,[]);
  assert.deepEqual(empty.standby,{action:'wait',after:first,wait_ms:10000,active_until:until});
  const waiting=wait({wait_ms:1600});
  await delay(25);
  const next=await send({text:'follow up'});
  const page=await waiting;
  assert.deepEqual(page.messages.map(m=>m.id),[next]);
  assert.equal(page.delivery.message_id,next);
  assert.equal(page.standby,undefined);
  await assert.rejects(wait({after:next}),accessDenied);
  assert.ok((await reply(context_id,next)).message_id);
  assert.equal((await open(chat(foreign))).work.messages[0].id,foreign);
});

test('continuation requires an explicit opted-in wait and exact cursor, never a general inbox scan',async t=>{
  const {wait,open,send,reply}=await idle(t);
  for(const extra of [{after:0},{wait_ms:0},{wait_ms:20001},{standby_until:Date.now()+10}])
    await assert.rejects(wait(extra),accessDenied);
  const other=await send();
  const packet=await open(chat(other));
  await reply(packet.context_id,other);
  await assert.rejects(wait({context_id:packet.context_id,after:other}),accessDenied);
});

test('an expired text window cannot be restarted by newer traffic or another room',async t=>{
  const {wait,advance,send,open,group}=await idle(t);
  advance(600001);
  await send({room_id:group.room_id});
  const id=await send();
  assert.equal((await wait()).standby_ended,true);
  assert.equal((await open(chat(id))).work.messages[0].id,id);
});

test('closing after the wait resolves but before collection never takes the follow-up',async t=>{
  const {host,db,actor,wait,context_id,send}=await idle(t);
  const id=await send();
  const store=host.work.store;
  const original=store.wait.bind(store);
  let closing;
  t.mock.method(store,'wait',(...args)=>{
    const ready=original(...args);
    // Share the resolution with the client closing the context on the next microtask.
    ready.then(()=>queueMicrotask(()=>{closing=host.jobs.close({context_id})}));
    return ready;
  });
  await assert.rejects(wait(),{code:'CONTEXT_CLOSED'});
  await closing;
  assert.equal(db.prepare('SELECT count(*) n FROM work_reads WHERE actor=? AND msg=?').get(actor,id).n,0);
});

test('one idle offer cannot start competing waits in the same context',async t=>{
  const {wait,send}=await idle(t);
  const first=wait({wait_ms:1600});
  await assert.rejects(wait(),accessDenied);
  const id=await send();
  assert.deepEqual((await first).messages.map(m=>m.id),[id]);
});

for (const change of ['revoke','reenable','leave','mute','cancel','archive','rotate']){
  test('text continuation releases the waiter and claims nothing on '+change,async t=>{
    const {actor,room_id,db,url,wait,send,bot}=await idle(t);
    const controller=new AbortController();
    const waiting=wait({wait_ms:1600},controller.signal);
    const observed=waiting.then(value=>value,e=>({error:e.code||e.name}));
    await delay(20);
    const count=()=>db.prepare('SELECT count(*) n FROM work_waiting WHERE actor=?').get(actor).n;
    assert.equal(count(),1);
    const id=await send();
    if(change==='revoke')assert(setReplyWaiting(db,actor,url,false));
    if(change==='reenable'){
      assert(setReplyWaiting(db,actor,url,false));
      assert(setReplyWaiting(db,actor,url,true));
    }
    if(change==='leave')db.prepare('DELETE FROM members WHERE actor=? AND room=?').run(actor,room_id);
    if(change==='mute')db.prepare('INSERT INTO work_silent VALUES(?,?)').run(actor,room_id);
    if(change==='archive')db.prepare('UPDATE rooms SET archived=1 WHERE id=?').run(room_id);
    if(change==='rotate')db.prepare('UPDATE work_identity SET generation=generation+1 WHERE id=?').run(bot.id);
    if(change==='cancel')controller.abort();
    const result=await observed;
    if(change==='rotate')assert.equal(result.error,'WORK_AUTH');
    else if(change==='cancel')assert.ok(result.error);
    else assert.equal(result.standby_ended,true);
    assert.equal(count(),0);
    assert.equal(db.prepare('SELECT count(*) n FROM work_reads WHERE actor=? AND msg=?').get(actor,id).n,0);
    if(change!=='rotate')await assert.rejects(wait(),accessDenied);
  });
}
