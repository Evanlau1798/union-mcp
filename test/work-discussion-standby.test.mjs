import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {fixture} from './work-handling-fixture.mjs';
import {setReplyWaiting} from '../dist/work-connections.js';
import {standby} from '../dist/work-handling.js';

async function setup(t,limit=3){
  const f=await fixture(t);
  assert.ok(setReplyWaiting(f.db,f.actor,f.url,true));
  const setLimit=max_chain=>f.user('group_limit',{...f.group,max_chain});
  await setLimit(limit);
  const start=(auto_turns=limit)=>f.send({...f.group,text:'A new topic',mentions:[f.actor,f.other.agent_id],auto_turns});
  const peer=reply_to=>f.store.call(f.other.agent_id,{...f.group,action:'send',operation_id:randomUUID(),
    text:'A point from the other Bot',reply_to,ack_reply:true});
  const open=(id,chat_only=false)=>f.open({inbox_message_id:id,...(chat_only?{chat_only}:{})});
  const reply=(context_id,id,fields={})=>f.reply(context_id,id,{...f.group,...fields});
  const wait=(context_id,opts={})=>f.host.work.call({context_id,action:'wait',after:0,wait_ms:1,...opts});
  const stop=root_id=>f.user('stop_group',{...f.group,root_id});
  return {...f,setLimit,start,peer,open,reply,wait,stop};
}

const ids=page=>page.messages.map(m=>m.id);
const ended={messages:[],standby_ended:true};
function noContinuation(receipt){
  assert.ok(receipt.message_id);
  assert.equal(receipt.standby,undefined);
  assert.equal(receipt.inbox,undefined);
  assert.equal(receipt.next_action,undefined);
}

for(const combined of [false,true])test(`the final discussion reply ends ${combined?'combined':'plain'} main standby`,async t=>{
  const f=await setup(t);
  const root=await f.start();
  const {context_id,work}=await f.open(root);
  assert.equal(work.delivery.discussion.turn,1);
  assert.equal(work.reply_wait_ms,20000);
  const first=await f.reply(context_id,root);
  assert.ok(first.standby);
  const idle=await f.wait(context_id);
  assert.deepEqual(ids(idle),[]);
  assert.deepEqual(idle.standby,first.standby,'keep waiting while the other Bot has the turn');
  const {message_id:lastTurn}=await f.peer(first.message_id);
  const next=await f.wait(context_id);
  assert.deepEqual(ids(next),[lastTurn]);
  assert.deepEqual(next.delivery.discussion,{root_id:root,turn:3,total:3,topic:'A new topic'});

  const dm=await f.send();
  const final=await f.reply(context_id,lastTurn,combined?{reply_wait_ms:5}:undefined);
  assert.equal(standby(f.db,f.actor,f.group.room_id).wait_ms,0);
  noContinuation(final);
  assert.deepEqual(await f.wait(context_id),ended);
  assert.equal(f.db.prepare('SELECT count(*) n FROM work_wait_segments WHERE reply_id=?').get(final.message_id).n,0);
  assert.deepEqual(ids((await f.open(dm)).work),[dm],'an independent DM is still available');
});

test('stopping a discussion during a combined wait cannot claim its replacement topic',async t=>{
  const f=await setup(t);
  const root=await f.start();
  const {context_id}=await f.open(root);
  const waiting=f.reply(context_id,root,{reply_wait_ms:1000});
  const lease=f.db.prepare('SELECT 1 FROM work_waiting WHERE actor=?');
  for(let i=0;i<20&&!lease.get(f.actor);i++)await delay(10);
  assert.ok(lease.get(f.actor));
  await f.stop(root);
  const replacement=await f.start();
  const receipt=await waiting;
  noContinuation(receipt);
  assert.equal(lease.get(f.actor),undefined);
  assert.equal(f.db.prepare('SELECT outcome FROM work_wait_segments WHERE reply_id=?').get(receipt.message_id).outcome,'stopped');
  assert.deepEqual(await f.wait(context_id),ended);
  const {work}=await f.open(replacement);
  assert.deepEqual(ids(work),[replacement]);
  assert.equal(work.reply_wait_ms,20000,'a fresh topic has its own authorization');
});

test('a main continuation can still take a different room while the original discussion is live',async t=>{
  const f=await setup(t);
  const root=await f.start();
  const {context_id}=await f.open(root);
  await f.reply(context_id,root);
  const dm=await f.send();
  const next=await f.wait(context_id);
  assert.deepEqual(ids(next),[dm]);
  assert.equal(next.reply_next.arguments.reply_to,dm);
  await f.stop(root);
  assert.ok((await f.reply(context_id,dm,{room_id:f.room_id})).standby,'the independently claimed DM has its own window');
});

test('the repeated-answer cutoff also ends a main continuation',async t=>{
  const f=await setup(t,10);
  let id=await f.start();
  for(let turn=1;turn<=5;turn++){
    if(turn%2===0){
      id=(await f.peer(id)).message_id;
      continue;
    }
    const {context_id,work}=await f.open(id);
    assert.equal(work.delivery.discussion.turn,turn);
    const receipt=await f.reply(context_id,id);
    id=receipt.message_id;
    if(turn<5)assert.ok(receipt.standby);
    else{
      assert.equal(standby(f.db,f.actor,f.group.room_id).wait_ms,0);
      noContinuation(receipt);
      assert.deepEqual(await f.wait(context_id),ended);
    }
  }
});

for(const chatOnly of [false,true])test(`an offered reply respects a discussion about to expire (chat_only=${chatOnly})`,async t=>{
  const f=await setup(t);
  const root=await f.start();
  const expires=Date.now()+3000;
  f.db.prepare('UPDATE work_discussion SET expires=? WHERE msg=?').run(expires,root);
  const {work}=await f.open(root,chatOnly);
  assert.equal(work.reply_wait_ms,3000);
  assert.equal(work.active_until,expires);
});

for(const change of ['new topic','changed limit','expired'])test(`main standby ends before claiming new mail after ${change}`,async t=>{
  const f=await setup(t);
  const root=await f.start();
  const {context_id}=await f.open(root);
  const first=await f.reply(context_id,root);
  assert.ok(first.standby);
  if(change==='new topic')await f.start();
  if(change==='changed limit')await f.setLimit(1);
  if(change==='expired')f.db.prepare('UPDATE work_discussion SET expires=? WHERE msg=?').run(Date.now(),first.message_id);
  const otherRoom=await f.user('room',{name:'Another group',members:[f.actor,f.other.agent_id]});
  const other=await f.send({...otherRoom,mentions:[f.actor]});
  assert.deepEqual(await f.wait(context_id),ended);
  assert.deepEqual(await f.wait(context_id),ended);
  const {context_id:independent,work}=await f.open(other);
  assert.deepEqual(ids(work),[other]);
  assert.ok((await f.reply(independent,other,otherRoom)).standby);
});

test('the live discussion deadline caps the advertised continuation window',async t=>{
  const f=await setup(t);
  const root=await f.start();
  const {context_id}=await f.open(root);
  const first=await f.reply(context_id,root);
  const expires=Date.now()+3000;
  f.db.prepare('UPDATE work_discussion SET expires=? WHERE msg=?').run(expires,first.message_id);
  const idle=await f.wait(context_id);
  assert.deepEqual(ids(idle),[]);
  assert.deepEqual(idle.standby,{action:'wait',after:0,active_until:expires,wait_ms:3000});
  f.advance(3000);
  assert.deepEqual(await f.wait(context_id),ended);
});

test('a chat-only final reply cannot borrow standby from earlier activity in the same room',async t=>{
  const f=await setup(t);
  await f.send({...f.group,text:'Earlier ordinary activity'});
  const root=await f.start();
  const first=await f.reply((await f.open(root,true)).context_id,root);
  const {message_id:lastTurn}=await f.peer(first.message_id);
  const {context_id,work}=await f.open(lastTurn,true);
  assert.equal(work.reply_wait_ms,20000);
  const last=await f.reply(context_id,lastTurn,{reply_wait_ms:1});
  assert.ok(standby(f.db,f.actor,f.group.room_id).wait_ms>0);
  noContinuation(last);
});

test('chat-only standby also ends when a fresh same-room topic replaces its discussion',async t=>{
  const f=await setup(t);
  const root=await f.start();
  const {context_id}=await f.open(root,true);
  const {inbox}=await f.reply(context_id,root,{reply_wait_ms:1});
  assert.ok(inbox.standby);
  const replacement=await f.start();
  assert.deepEqual(await f.wait(context_id,{after:inbox.standby.after}),ended);
  assert.deepEqual(ids((await f.open(replacement,true)).work),[replacement]);
});
