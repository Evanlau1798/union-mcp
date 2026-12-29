import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {fixture} from './work-handling-fixture.mjs';
import {setReplyWaiting} from '../dist/work-connections.js';
import {install as installEvents} from '../dist/work-events-monitor.js';

const chat=id=>({chat_only:true,inbox_message_id:id});
const ids=page=>page.messages.map(m=>m.id);
const opt=(f,value=true)=>assert.ok(setReplyWaiting(f.db,f.actor,f.url,value));
const read=(f,id)=>f.db.prepare('SELECT retrieved_at FROM work_reads WHERE msg=? AND actor=?').get(id,f.actor)?.retrieved_at;
const waits=f=>f.db.prepare("SELECT count(*) n FROM work_wait_segments WHERE actor=? AND source='reply'").get(f.actor).n;
const wait=(f,context_id,after,signal)=>f.host.work.call({action:'wait',context_id,after,wait_ms:1},signal);
const noOffer=page=>{
  for(const key of ['reply_wait_ms','reply_next','next_action','standby','inbox'])assert.equal(page[key],undefined,key);
};
const offer=(page,room_id,reply_to,reply_wait_ms=20000)=>{
  assert.equal(page.reply_wait_ms,reply_wait_ms);
  assert.equal(page.reply_next?.tool,'message');
  assert.deepEqual(page.reply_next.arguments,{action:'send',room_id,reply_to,ack_reply:true,reply_wait_ms});
  assert.match(page.next_action,/user enabled continued waiting/i);
  assert.match(page.next_action,/reply_wait_ms/);
  assert.match(page.next_action,/result\.inbox.*task_close/);
};
const standby=(page,id,until,ms=20000)=>{
  assert.deepEqual(ids(page),[]);
  assert.deepEqual(page.standby,{action:'wait',after:id,active_until:until,wait_ms:ms});
  assert.match(page.next_action,/inbox\.wait/);
  assert.match(page.next_action,/active_until/);
};
const mark=(f,id,state)=>f.db.prepare(`INSERT INTO work_wake_decisions(actor,msg,route,state,decided)
  VALUES(?,?,'webhook',?,?)`).run(f.actor,id,state,Date.now());

test('an exact chat opens with an explicit reply action, but omitting its wait still sends only once',async t=>{
  const f=await fixture(t);
  opt(f);
  const first=await f.send();
  const {context_id,work,next_action}=await f.open(chat(first));
  offer(work,f.room_id,first);
  assert.match(next_action,/work\.reply_next\.arguments/);
  assert.equal(work.active_until,Date.now()+600000);
  const pending=await f.send();
  const op={operation_id:randomUUID()};
  const sent=await f.reply(context_id,first,op);
  assert.ok(sent.message_id);
  noOffer(sent);
  assert.equal(waits(f),0);
  assert.equal(read(f,pending),undefined);
  await assert.rejects(wait(f,context_id,first),{code:'WORK_DENIED'});
  noOffer(await f.reply(context_id,first,op));
  await f.host.call('task_close',{context_id});
  assert.deepEqual(ids((await f.open(chat(first))).work),[]);
  const fresh=await f.open(chat(pending));
  offer(fresh.work,f.room_id,pending);
});

test('a reply wait uses the original human timestamp despite later Bot activity and renews only on a retrieved follow-up',async t=>{
  const f=await fixture(t);
  opt(f);
  const first=await f.send();
  const until=Date.now()+600000;
  f.advance(590000);
  await f.store.call(f.actor,{action:'send',room_id:f.room_id,text:'Unrelated Bot text',operation_id:randomUUID()});
  const foreign=await f.send({room_id:f.group.room_id});
  const {context_id,work}=await f.open(chat(first));
  assert.equal(work.active_until,until);
  offer(work,f.room_id,first,10000);
  f.advance(100);
  const request={operation_id:randomUUID(),reply_wait_ms:1};
  const receipt=await f.reply(context_id,first,request);
  standby(receipt.inbox,first,until,9900);
  assert.match(receipt.next_action,/inbox\.standby.*active_until/);
  noOffer(await f.reply(context_id,first,request));
  f.advance(4900);
  standby(await wait(f,context_id,first),first,until,5000);
  const second=await f.send();
  const renewed=Date.now()+600000;
  f.advance(50);
  const newPage=await wait(f,context_id,first);
  assert.deepEqual(ids(newPage),[second]);
  offer(newPage,f.room_id,second);
  assert.equal(newPage.active_until,renewed);
  f.advance(500000);
  standby((await f.reply(context_id,second,{reply_wait_ms:1})).inbox,second,renewed);
  assert.equal(read(f,foreign),undefined);
  f.advance(99950);
  const untouched=await f.send();
  assert.equal((await wait(f,context_id,second)).standby_ended,true);
  assert.equal(read(f,untouched),undefined);
  await assert.rejects(wait(f,context_id,second),{code:'WORK_DENIED'});
});

test('the combined result explicitly directs the next reply, preserving the nested arguments',async t=>{
  const f=await fixture(t);
  opt(f);
  const first=await f.send();
  const {context_id,work}=await f.open(chat(first));
  f.advance(250);
  const second=await f.send();
  const receipt=await f.reply(context_id,first,{reply_wait_ms:1});
  assert.deepEqual(ids(receipt.inbox),[second]);
  offer(receipt.inbox,f.room_id,second);
  assert.match(receipt.next_action,/inbox\.reply_next\.arguments/);
  assert.match(receipt.next_action,/reply_wait_ms/);
  assert.match(receipt.next_action,/result\.inbox.*task_close/);
  assert.equal(receipt.inbox.active_until,Date.now()+600000);
  assert.notEqual(receipt.inbox.active_until,work.active_until);
  await assert.rejects(wait(f,context_id,second),{code:'WORK_DENIED'});
});

for(const mode of ['expired before opening','expired before sending','no grant at open','replaced grant','stopped','refused','unknown','failed']){
  test(`an exact chat never starts an unauthorized reply wait (${mode})`,async t=>{
    const f=await fixture(t);
    if(mode!=='no grant at open')opt(f);
    const first=await f.send();
    if(mode==='expired before opening')f.advance(600000);
    if(mode==='unknown'||mode==='failed')mark(f,first,mode);
    const later=mode==='expired before opening'?await f.send():undefined;
    const {context_id,work}=await f.open(chat(first));
    if(['expired before opening','no grant at open','unknown','failed'].includes(mode))noOffer(work);
    if(mode==='expired before sending')f.advance(600000);
    if(mode==='no grant at open')opt(f);
    if(mode==='replaced grant'){opt(f,false);opt(f)}
    if(mode==='stopped'||mode==='refused')mark(f,first,mode);
    const next=later??await f.send();
    const receipt=await f.reply(context_id,first,{reply_wait_ms:1});
    assert.ok(receipt.message_id);
    noOffer(receipt);
    assert.equal(waits(f),0);
    assert.equal(read(f,next),undefined);
    await assert.rejects(wait(f,context_id,first),{code:'WORK_DENIED'});
  });
}

test('a manual stop during an exact combined wait ends it before another message can be claimed',async t=>{
  const f=await fixture(t);
  opt(f);
  const first=await f.send();
  const {context_id}=await f.open(chat(first));
  const pending=f.reply(context_id,first,{reply_wait_ms:1000});
  for(let i=0;i<50&&!f.db.prepare('SELECT 1 FROM work_waiting WHERE actor=?').get(f.actor);i++)await delay(10);
  assert.ok(f.db.prepare('SELECT 1 FROM work_waiting WHERE actor=?').get(f.actor));
  mark(f,first,'stopped');
  const next=await f.send();
  noOffer(await pending);
  assert.equal(read(f,next),undefined);
  assert.equal(f.db.prepare('SELECT outcome FROM work_wait_segments').get().outcome,'stopped');
  assert.equal(f.db.prepare('SELECT 1 FROM work_waiting WHERE actor=?').get(f.actor),undefined);
});

test('an exact system wake test has no reply instructions and cannot borrow another message’s grant',async t=>{
  const f=await fixture(t);
  opt(f);
  installEvents(f.db);
  const code='012345abcdef';
  const probe=()=>{
    f.store.sendWakeTest(f.actor,f.room_id,'Union MCP · Wake test. Reply to this message within 120 seconds with only this code: '+code);
    return Number(f.db.prepare('SELECT msg FROM work_event_tests WHERE actor=?').get(f.actor).msg);
  };
  const old=probe();
  f.advance(120001);
  const live=probe();
  const ordinary=await f.send();
  for(const id of [old,live]){
    const {context_id,work,next_action}=await f.open(chat(id));
    assert.deepEqual(ids(work),[id]);
    noOffer(work);
    assert.equal(next_action,undefined);
    noOffer(await f.reply(context_id,id,{text:code,reply_wait_ms:1}));
  }
  assert.equal(read(f,ordinary),undefined);
  assert.equal(waits(f),0);
  const {work}=await f.open(chat(ordinary));
  offer(work,f.room_id,ordinary);
});

test('the human text continuation leaves a scheduled question for its own exact reply-only context',async t=>{
  const f=await fixture(t);
  const prior=process.env.UNION_MCP_WAKE_COORDINATION;
  process.env.UNION_MCP_WAKE_COORDINATION='enforce';
  t.after(()=>{if(prior===undefined)delete process.env.UNION_MCP_WAKE_COORDINATION;else process.env.UNION_MCP_WAKE_COORDINATION=prior});
  opt(f);
  const first=await f.send();
  const {context_id}=await f.open(chat(first));
  const scheduled=await f.send({text:'Scheduled question'});
  f.db.prepare("UPDATE messages SET sender_id='automation' WHERE id=?").run(scheduled);
  f.db.prepare('INSERT INTO work_scheduled_mail VALUES(?,?,?,?,?)').run(scheduled,f.actor,f.bot.id,f.bot.generation??0,Date.now()+60000);
  const ordinary=await f.send({text:'Human follow-up'});
  const receipt=await f.reply(context_id,first,{reply_wait_ms:1});
  assert.deepEqual(ids(receipt.inbox),[ordinary]);
  offer(receipt.inbox,f.room_id,ordinary);
  assert.equal(read(f,scheduled),undefined);
  const special=await f.open(chat(scheduled));
  assert.deepEqual(ids(special.work),[scheduled]);
  assert.equal(special.work.delivery.scope,'reply_only');
  noOffer(special.work);
  await assert.rejects(f.reply(special.context_id,scheduled,{reply_wait_ms:1}),{code:'WORK_DENIED'});
});

test('a live challenge remains separate from an exact human continuation, even when an ordinary message quotes the format',async t=>{
  const f=await fixture(t);
  opt(f);
  installEvents(f.db);
  const first=await f.send();
  const {context_id}=await f.open(chat(first));
  const text='Union MCP · Wake test. Reply to this message within 120 seconds with only this code: 012345abcdef';
  f.store.sendWakeTest(f.actor,f.room_id,text);
  const probe=Number(f.db.prepare('SELECT msg FROM work_event_tests WHERE actor=?').get(f.actor).msg);
  standby((await f.reply(context_id,first,{reply_wait_ms:1})).inbox,first,Date.now()+600000);
  assert.equal(read(f,probe),undefined);
  const ordinary=await f.send({text});
  const followed=await wait(f,context_id,first);
  assert.deepEqual(ids(followed),[ordinary]);
  offer(followed,f.room_id,ordinary);
  assert.ok(!JSON.stringify(followed.reply_next).includes('012345abcdef'));
  assert.deepEqual(ids((await f.open(chat(probe))).work),[probe]);
});
