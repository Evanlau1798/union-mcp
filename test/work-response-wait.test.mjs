import './enable-work.mjs';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {fixture} from './work-handling-fixture.mjs';
import {workTools} from '../dist/work-mcp-contracts.js';
import * as connections from '../dist/work-connections.js';

async function armed(t) {
  const f=await fixture(t);
  const {actor,url,db}=f;
  const enable=(value,u=url)=>connections.setReplyWaiting(db,actor,u,value);
  assert.equal(enable(true,url+'-old'),false);
  assert.equal(enable(true),true);
  const waiting=()=>!!db.prepare('SELECT 1 FROM work_waiting WHERE actor=?').get(actor);
  const first=await f.send();
  const {work,context_id}=await f.open({inbox_message_id:first});
  assert.equal(work.reply_wait_ms,20000);
  const input={action:'send',context_id,operation_id:randomUUID(),room_id:f.room_id,text:'ready',reply_to:first,
    ack_reply:true,reply_wait_ms:1000};
  return {...f,enable,waiting,input};
}

test('an opt-in message reply is visible before returning the next delivery in one call',async t=>{
  const {db,host,send,open,actor,input,waiting}=await armed(t);
  const result=host.work.call(workTools.message.schema.parse(input));
  await delay(15);
  assert.ok(waiting());
  const sent=db.prepare('SELECT id FROM messages WHERE sender_id=? AND reply_to=?').get(actor,input.reply_to);
  assert.ok(sent?.id);
  const next=await send({text:'follow-up'});
  const done=await result;
  assert.equal(done.message_id,sent.id);
  assert.deepEqual(done.inbox.messages.map(m=>m.id),[next]);
  assert.equal(done.inbox.cursor,next);
  assert.match(done.next_action,/inbox\.messages.*before task_close/);
  assert.equal(done.inbox.messages[0].text,'follow-up');
  assert.equal(done.inbox.reply_wait_ms,20000);
  assert.equal(waiting(),false);
  const prior=await host.work.call(workTools.message.schema.parse(input));
  assert.equal(prior.message_id,sent.id);
  assert.equal(prior.inbox,undefined);
  assert.equal(prior.next_action,undefined);
  assert.equal(waiting(),false);
  assert.deepEqual((await open({inbox_after:0})).work.messages,[]);
  const timing=db.prepare('SELECT * FROM work_wait_segments WHERE actor=?').all(actor);
  assert.equal(timing.length,1);
  assert.equal(timing[0].source,'reply');
  assert.equal(timing[0].outcome,'available');
  assert.equal(timing[0].reply_id,sent.id);
  assert.ok(!JSON.stringify(timing).includes('follow-up'));
});

test('a reply wait timeout leaves no waiter and sends no follow-up action',async t=>{
  const {host,input,waiting}=await armed(t);
  const done=await host.work.call({...input,reply_wait_ms:40});
  assert.ok(done.message_id);
  assert.deepEqual(done.inbox.messages,[]);
  assert.equal(done.next_action,undefined);
  assert.equal(waiting(),false);
});

test('ordinary replies never extend waiting without opt-in, even with model-provided arguments',async t=>{
  const {host,send,open,room_id,db}=await fixture(t);
  const reply_to=await send();
  const {context_id,work}=await open({inbox_after:0});
  assert.equal(work.reply_wait_ms,undefined);
  const input={action:'send',context_id,room_id,reply_to,ack_reply:true,text:'reply',operation_id:randomUUID(),reply_wait_ms:300};
  for(const bad of [0,-1,20001,1.5])assert.equal(workTools.message.schema.safeParse({...input,reply_wait_ms:bad}).success,false);
  const result=await host.work.call(input);
  assert.ok(result.message_id);
  assert.equal(result.inbox,undefined);
  assert.equal(db.prepare('SELECT count(*) n FROM work_waiting').get().n,0);
});

test('an outstanding reply wait respects user cancellation, preserves the receipt and releases unread items',async t=>{
  const {host,send,open,enable,input,waiting}=await armed(t);
  const response=host.work.call(input);
  await delay(20);
  assert.ok(waiting());
  assert.equal(enable(false),true);
  const next=await send();
  const done=await response;
  assert.ok(done.message_id);
  assert.equal(done.inbox,undefined);
  assert.equal(done.next_action,undefined);
  assert.equal(waiting(),false);
  const {work}=await open({inbox_after:0});
  assert.deepEqual(work.messages.map(m=>m.id),[next]);
  assert.equal(work.reply_wait_ms,undefined);
});

test('a rotated identity interrupts a wait and inherits neither the delivery nor the option',async t=>{
  const {host,send,open,db,actor,bot,input,waiting}=await armed(t);
  const response=host.work.call(input);
  await delay(20);
  assert.ok(waiting());
  db.prepare('UPDATE work_identity SET generation=generation+1 WHERE id=?').run(bot.id);
  const next=await send();
  await assert.rejects(response,{code:'WORK_AUTH'});
  assert.equal(waiting(),false);
  assert.equal(connections.replyWaiting(db,actor),false);
  const other=await open({inbox_after:0},host,{...bot,generation:1});
  assert.deepEqual(other.work.messages.map(m=>m.id),[next]);
  assert.equal(other.work.reply_wait_ms,undefined);
});

test('wait cancellation after publishing cannot duplicate the sent reply or read a newer message on replay',async t=>{
  const {host,input,waiting,db,actor,send,open}=await armed(t);
  const controller=new AbortController();
  const response=host.work.call(input,controller.signal);
  await delay(20);
  assert.ok(waiting());
  controller.abort();
  await assert.rejects(response);
  assert.equal(waiting(),false);
  const next=await send();
  const again=await host.work.call(input);
  assert.equal(again.inbox,undefined);
  assert.ok(again.message_id);
  assert.equal(db.prepare('SELECT count(*) n FROM messages WHERE sender_id=? AND reply_to=?').get(actor,input.reply_to).n,1);
  assert.deepEqual((await open({inbox_after:0})).work.messages.map(m=>m.id),[next]);
});

test('replaying a published reply after a grant change cannot offer to wait again',async t=>{
  const {host,input,enable}=await armed(t);
  const request={...input,reply_wait_ms:10};
  const published=await host.work.call(request);
  assert.ok(enable(false)&&enable(true));
  const replay=await host.work.call(request);
  assert.equal(replay.message_id,published.message_id);
  assert.equal(replay.inbox,undefined);
  assert.equal(replay.standby,undefined);
});

test('a later inbox read cannot revive an expired offer in the same context',async t=>{
  const {host,input,enable,send}=await armed(t);
  assert.ok(enable(false)&&enable(true));
  const next=await send();
  const page=await host.work.call({action:'get',context_id:input.context_id,message_id:next});
  assert.equal(page.messages[0].id,next);
  assert.equal(page.reply_wait_ms,undefined);
  const result=await host.work.call({...input,reply_wait_ms:10});
  assert.ok(result.message_id);
  assert.equal(result.inbox,undefined);
});

test('a competing context.open wait does not take the delivery from the waiting reply',async t=>{
  const {host,send,open,create,input,waiting}=await armed(t);
  const other=create();
  const result=host.work.call(input);
  await delay(20);
  assert.ok(waiting());
  const msg=await send();
  const {work}=await open({inbox_after:0,inbox_wait_ms:600},other);
  assert.equal(work.already_waiting,true);
  const original=await result;
  assert.deepEqual(work.messages,[]);
  assert.deepEqual(original.inbox.messages.map(m=>m.id),[msg]);
});

test('pausing receipt ends the live wait promptly without forgetting the user preference',async t=>{
  const {db,actor,host,input,waiting}=await armed(t);
  const result=host.work.call({...input,reply_wait_ms:1800});
  await delay(20);
  assert.ok(waiting());
  db.prepare("INSERT INTO work_silent VALUES(?,'')").run(actor);
  await delay(500);
  const active=waiting();
  const sent=await result;
  assert.equal(active,false);
  assert.equal(sent.inbox,undefined);
  assert.equal(connections.replyWaiting(db,actor),true);
});

test('a Bot can find routing and wait parameters before the inline harness, without losing required guides',async t=>{
  const {actor,other,group,db,url,open,send}=await fixture(t);
  assert.ok(connections.setReplyWaiting(db,actor,url,true));
  const topic='How can we simplify setup?';
  const msg=await send({room_id:group.room_id,discussion:true,mentions:[actor,other.agent_id],text:topic});
  const result=await open({inbox_message_id:msg});
  assert.equal(result.work.delivery.discussion.topic,topic);
  assert.equal(result.work.reply_wait_ms,20000);
  assert.ok(result.inline_documents.some(doc=>doc.doc_id==='guide:work'||doc.id==='guide:work'));
  assert.ok(result.manifest.documents.length>0);
  const wire=JSON.stringify(result);
  const header=wire.slice(0,wire.indexOf('"manifest":'));
  assert.ok(header.includes(JSON.stringify(result.context_id)) && header.includes(JSON.stringify(result.work)),
    'an event response must present the context, delivery and wait window before the bulk document catalog');
});

test('paired main reply offers bounded standby on idle and returns the next delivery once',async t=>{
  const {host,send,input,advance,open}=await armed(t);
  const reply=await host.work.call({...input,reply_wait_ms:10});
  const until=Date.now()+600000;
  assert.deepEqual(reply.inbox.standby,{action:'wait',after:0,wait_ms:20000,active_until:until});
  const wait={action:'wait',after:0,wait_ms:10,context_id:input.context_id};
  advance(593000);
  const empty=await host.work.call(wait);
  assert.deepEqual(empty.standby,{action:'wait',after:0,wait_ms:7000,active_until:until});
  const id=await send();
  const page=await host.work.call(wait);
  assert.deepEqual(page.messages.map(m=>m.id),[id]);
  assert.equal(page.standby,undefined);
  assert.deepEqual((await open({inbox_after:0})).work.messages,[]);
});

test('replacing a main reply wait grant during the poll cannot claim new mail',async t=>{
  const {host,input,waiting,enable,send,open}=await armed(t);
  const response=host.work.call(input);
  await delay(20);
  assert.ok(waiting());
  assert.ok(enable(false)&&enable(true));
  const next=await send();
  const result=await response;
  assert.ok(result.message_id);
  assert.equal(result.inbox,undefined);
  assert.deepEqual((await open({inbox_after:0})).work.messages.map(m=>m.id),[next]);
});

for(const stop of ['replaced','expired','paused'])test('main standby ends before claiming a delivery when '+stop,async t=>{
  const {host,input,enable,advance,actor,db,send,open}=await armed(t);
  await host.work.call({...input,reply_wait_ms:10});
  if(stop==='replaced')assert.ok(enable(false)&&enable(true));
  if(stop==='expired')advance(600001);
  if(stop==='paused')db.prepare("INSERT INTO work_silent VALUES(?,'')").run(actor);
  const id=await send();
  const page=await host.work.call({context_id:input.context_id,action:'wait',after:0,wait_ms:10});
  assert.deepEqual(page,{messages:[],standby_ended:true});
  if(stop==='paused')db.prepare("DELETE FROM work_silent WHERE actor=?").run(actor);
  assert.deepEqual((await open({inbox_after:0})).work.messages.map(m=>m.id),[id]);
});

test('turning reply waiting off and back on invalidates the original offer before send',async t=>{
  const {host,input,enable,send,open}=await armed(t);
  assert.ok(enable(false)&&enable(true));
  const next=await send();
  const result=await host.work.call({...input,reply_wait_ms:25});
  assert.ok(result.message_id);
  assert.equal(result.inbox,undefined);
  assert.equal(result.standby,undefined);
  assert.deepEqual((await open({inbox_after:0})).work.messages.map(m=>m.id),[next]);
});
