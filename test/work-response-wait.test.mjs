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
  assert.equal(waiting(),false);
  const prior=await host.work.call(workTools.message.schema.parse(input));
  assert.equal(prior.message_id,sent.id);
  assert.equal(prior.inbox,undefined);
  assert.equal(waiting(),false);
  assert.deepEqual((await open({inbox_after:0})).work.messages,[]);
  const timing=db.prepare('SELECT * FROM work_wait_segments WHERE actor=?').all(actor);
  assert.equal(timing.length,1);
  assert.equal(timing[0].source,'reply');
  assert.equal(timing[0].outcome,'available');
  assert.equal(timing[0].reply_id,sent.id);
  assert.ok(!JSON.stringify(timing).includes('follow-up'));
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
