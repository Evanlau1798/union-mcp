import './enable-work.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture} from './work-handling-fixture.mjs';
import {setReplyWaiting} from '../dist/work-connections.js';
import {botContextSchema} from '../dist/contracts.js';
import {workTools} from '../dist/work-mcp-contracts.js';
import {toJSONSchema} from 'zod/v4';

test('message schema explains the offered wait for a bounded chat_only reply',()=>{
  const send=toJSONSchema(workTools.message.schema).anyOf.find(x=>x.properties.action.const==='send');
  assert.equal(send.properties.reply_wait_ms.maximum,20000);
  assert.match(send.properties.reply_wait_ms.description,/chat_only/);
});

const auto={chat_only:true,inbox_wait_ms:5,inbox_standby_ms:90000};
const denied=e=>['WORK_DENIED','WORK_AUTH','INVALID_ARGUMENT'].includes(e.code);
const wait=(host,context_id,offer,opts={})=>host.work.call({context_id,action:'wait',
  after:offer.after,wait_ms:5,...opts});

test('bounded DM standby requires a paired chat request, explicit duration and existing consent',async t=>{
  const {open,db,actor,url}=await fixture(t);
  const schema=fields=>botContextSchema.safeParse({action:'open',task:'listen',...auto,...fields}).success;
  assert(schema({}));
  for(const ms of [0,600001,0.5])assert(!schema({inbox_standby_ms:ms}));
  await assert.rejects(open(auto),denied);
  assert(setReplyWaiting(db,actor,url,true));
  await assert.rejects(open({...auto,chat_only:false,inbox_after:0}),denied);
  await assert.rejects(open({chat_only:true,inbox_message_id:1,inbox_standby_ms:90000}),denied);
  assert.equal((await open({chat_only:true,inbox_wait_ms:5})).work.standby,undefined);
});

test('empty windows resume across idle gaps, without reading history or losing a gap DM',async t=>{
  const {open,db,actor,url,send,reply,host,group,advance}=await fixture(t);
  setReplyWaiting(db,actor,url,true);
  const old=await send();
  const {context_id:c,work}=await open(auto);
  assert.deepEqual(work.messages,[]);
  assert.match(work.next_action,/inbox\.wait/);
  assert.equal(work.standby.active_until,Date.now()+90000);
  assert.equal(work.standby.after,0);
  await assert.rejects(reply(c,old),denied);
  await assert.rejects(wait(host,c,work.standby,{after:old}),denied);
  await send({room_id:group.room_id});
  advance(21000);
  const empty=await wait(host,c,work.standby);
  assert.deepEqual(empty.messages,[]);
  assert.deepEqual(empty.standby,work.standby);
  assert.equal(empty.next_action,work.next_action);
  const first=await send();
  const inbox=await wait(host,c,empty.standby);
  assert.deepEqual(inbox.messages.map(m=>m.id),[first]);
  assert.equal(inbox.standby,undefined);
  await assert.rejects(wait(host,c,work.standby),denied);
  const op={operation_id:randomUUID()};
  const sent=await reply(c,first,op);
  assert.equal(sent.standby.after,first);
  assert.equal(sent.next_action,work.next_action);
  assert.equal(sent.standby.active_until,work.standby.active_until);
  assert.equal((await reply(c,first,op)).standby,undefined);
  const next=await send();
  assert.deepEqual((await wait(host,c,sent.standby)).messages.map(m=>m.id),[next]);
  advance(70000);
  assert.equal((await reply(c,next)).standby,undefined);
});

test('revocation or expiry terminates a continuation before delivery even if reenabled',async t=>{
  const {open,db,actor,url,host,advance,send}=await fixture(t);
  for(const mode of ['off-on','expire','mute']){
    setReplyWaiting(db,actor,url,true);
    const {context_id,work}=await open(auto);
    if(mode==='off-on'){
      setReplyWaiting(db,actor,url,false);
      setReplyWaiting(db,actor,url,true);
    }else if(mode==='expire')advance(90001);
    else db.prepare("INSERT INTO work_silent(actor,room) VALUES(?,'')").run(actor);
    await send();
    const result=await wait(host,context_id,work.standby);
    assert.equal(result.standby_ended,true);
    assert.deepEqual(result.messages,[]);
    await assert.rejects(wait(host,context_id,work.standby),denied);
  }
});

test('a competing listener cannot be resumed and revoking the initial wait stops it',async t=>{
  const {open,db,actor,url}=await fixture(t);
  setReplyWaiting(db,actor,url,true);
  const pending=open({...auto,inbox_wait_ms:750});
  await new Promise(r=>setTimeout(r,60));
  const other=await open(auto);
  assert.equal(other.work.already_waiting,true);
  assert.equal(other.work.standby,undefined);
  setReplyWaiting(db,actor,url,false);
  setReplyWaiting(db,actor,url,true);
  const stopped=await pending;
  assert.equal(stopped.work.standby,undefined);
  assert.equal(stopped.work.standby_ended,true);
});

test('delivery during first wait supports one next window and stops when the user turns it off',async t=>{
  const {open,db,actor,url,send,host,reply}=await fixture(t);
  setReplyWaiting(db,actor,url,true);
  const opening=open({...auto,inbox_wait_ms:2000});
  await new Promise(r=>setTimeout(r,50));
  const first=await send();
  const {context_id,work}=await opening;
  assert.equal(work.messages[0].id,first);
  assert.equal(work.standby,undefined);
  const sent=await reply(context_id,first);
  const pending=wait(host,context_id,sent.standby,{wait_ms:2000});
  await assert.rejects(wait(host,context_id,sent.standby),denied);
  setReplyWaiting(db,actor,url,false);
  const next=await send();
  assert.equal((await pending).standby_ended,true);
  assert.equal((await open({chat_only:true,inbox_message_id:next})).work.messages[0].id,next);
});

test('a bounded session can arm the next wait as it publishes without an extra model turn',async t=>{
  const {open,db,actor,url,send,host,reply,advance,group}=await fixture(t);
  setReplyWaiting(db,actor,url,true);
  const {context_id:c,work}=await open(auto);
  const first=await send();
  const page=await wait(host,c,work.standby);
  assert.equal(page.reply_wait_ms,20000);
  const op={reply_wait_ms:1200,operation_id:randomUUID()};
  const sending=reply(c,first,op);
  await new Promise(r=>setTimeout(r,50));
  assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE reply_to=?").get(first).n,1);
  assert.equal(db.prepare("SELECT count(*) n FROM work_waiting WHERE actor=?").get(actor).n,1);
  await send({room_id:group.room_id});
  const second=await send();
  const receipt=await sending;
  assert.deepEqual(receipt.inbox.messages.map(m=>m.id),[second]);
  assert.equal((await reply(c,first,op)).inbox,undefined);
  advance(85000);
  const next=await reply(c,second,{reply_wait_ms:5});
  assert.equal(next.inbox.standby.wait_ms,5000);
  assert.equal(next.inbox.standby.active_until,work.standby.active_until);
  advance(5100);
  assert.equal((await wait(host,c,next.inbox.standby)).standby_ended,true);
});

test('an old session grant cannot be replaced by cycling consent before a combined reply',async t=>{
  const {open,db,actor,url,send,host,reply}=await fixture(t);
  setReplyWaiting(db,actor,url,true);
  const {context_id:c,work}=await open(auto);
  const first=await send();
  await wait(host,c,work.standby);
  setReplyWaiting(db,actor,url,false);
  setReplyWaiting(db,actor,url,true);
  const result=await reply(c,first,{reply_wait_ms:5});
  assert(result.message_id);
  assert.equal(result.inbox,undefined);
  assert.equal(result.standby,undefined);
  assert.equal(db.prepare("SELECT count(*) n FROM work_wait_segments WHERE source='reply'").get().n,0);
});
