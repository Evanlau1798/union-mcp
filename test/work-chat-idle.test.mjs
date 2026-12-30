import assert from 'node:assert/strict';
import test from 'node:test';
import {fixture} from './work-handling-fixture.mjs';
import {setReplyWaiting} from '../dist/work-connections.js';
import {install} from '../dist/work-events-monitor.js';

async function setup(t,{platform='ChatGPT Dots',native=true}={}) {
  const f=await fixture(t);
  f.db.prepare('UPDATE agents SET platform=? WHERE id=?').run(platform,f.actor);
  assert(setReplyWaiting(f.db,f.actor,f.url,true));
  if(native){
    install(f.db);
    f.db.prepare(`INSERT INTO work_event_links(actor,kind,owner,ticket,expires,id,sealed,verified,position)
      VALUES(?,'work.direct_message','access','auto:fixture',?,'fixture',zeroblob(8),?,0)`)
      .run(f.actor,Date.now()+3600000,Date.now());
  }
  return f;
}

async function reply(f,id,context_id) {
  const result=await f.reply(context_id,id,{reply_wait_ms:1});
  assert(result.inbox.standby);
  return result.inbox;
}

function automatic(f,context_id,after) {
  return f.host.work.call({context_id,action:'wait',after,wait_ms:1});
}

async function start(f) {
  const id=await f.send();
  const {context_id}=await f.open({chat_only:true,inbox_message_id:id});
  await reply(f,id,context_id);
  return {id,context_id,next:()=>automatic(f,context_id,id)};
}

function ended(page){
  assert.equal(page.standby_ended,true,'return to verified native delivery after three empty continuation calls');
  assert.deepEqual(page.messages,[]);
  for(const k of ['standby','next_action','wait_ms','active_until','reply_next'])assert.equal(page[k],undefined,k);
}

test('native Dots DM spends at most three further empty waits and leaves the next delivery for its event',async t=>{
  const f=await setup(t);
  const {next,id}=await start(f);
  assert((await next()).standby);
  assert((await next()).standby);
  ended(await next());
  const newId=await f.send();
  await assert.rejects(next(),{code:'WORK_DENIED'});
  const nextOpen=await f.open({chat_only:true,inbox_message_id:newId});
  assert.equal(nextOpen.work.messages[0].id,newId);
  assert.equal(f.db.prepare('SELECT count(*) n FROM messages WHERE reply_to=?').get(id).n,1);
  assert.equal(f.db.prepare('SELECT count(*) n FROM work_waiting').get().n,0);
});

test('a new human message during the third wait gets a fresh allowance without losing the delivery',async t=>{
  const f=await setup(t);
  const {next,context_id}=await start(f);
  await next();await next();
  const id=await f.send();
  assert.equal((await next()).messages[0].id,id);
  await reply(f,id,context_id);
  for(let i=0;i<2;i++)assert((await automatic(f,context_id,id)).standby);
  ended(await automatic(f,context_id,id));
});

for(const mode of ['other platform','no subscription','unverified','different room','expired soon','ticket','retrying','unsubscribed','disabled preference']){
  test('ordinary waiting continues without a verified alternative in this DM: '+mode,async t=>{
    const f=await setup(t,{platform:mode==='other platform'?'Muse':'ChatGPT Dots',native:mode!=='no subscription'});
    const {next}=await start(f);
    await next();await next();
    if(mode==='unverified')f.db.exec('UPDATE work_event_links SET verified=NULL');
    if(mode==='different room')f.db.prepare('UPDATE work_event_links SET room=?').run(f.group.room_id);
    if(mode==='expired soon')f.db.prepare('UPDATE work_event_links SET expires=?').run(Date.now()+100);
    if(mode==='ticket')f.db.exec("UPDATE work_event_links SET ticket='legacy'");
    if(mode==='retrying')f.db.exec('UPDATE work_event_links SET attempts=1');
    if(mode==='unsubscribed')f.db.exec('DELETE FROM work_event_links');
    if(mode==='disabled preference')f.db.prepare("INSERT OR REPLACE INTO work_event_preferences(actor,events) VALUES(?,'[]')").run(f.actor);
    for(let i=0;i<2;i++)assert((await next()).standby);
  });
}

test('a terminal webhook failure with a reset retry counter is not a working fallback until the next ACK',async t=>{
  const f=await setup(t);
  const {id,next,context_id}=await start(f);
  const failure=f.db.prepare("UPDATE work_event_logs SET sent_at=created+1,http_status=403,error='http' WHERE subscription='fixture' AND msg=?").run(id);
  assert.equal(failure.changes,1);
  for(let i=0;i<3;i++)assert((await next()).standby,'do not end on an undeliverable route');
  const fresh=await f.send();
  assert.equal((await next()).messages[0].id,fresh);
  await reply(f,fresh,context_id);
  const success=f.db.prepare("UPDATE work_event_logs SET sent_at=created+1,ack_at=created+2,http_status=200 WHERE subscription='fixture' AND msg=?").run(fresh);
  assert.equal(success.changes,1);
  for(let i=0;i<2;i++)assert((await automatic(f,context_id,fresh)).standby);
  ended(await automatic(f,context_id,fresh));
});

test('an explicitly requested same-room session keeps its original deadline',async t=>{
  const f=await setup(t);
  const {context_id,work}=await f.open({chat_only:true,inbox_wait_ms:1,inbox_standby_ms:60000});
  const {after,active_until}=work.standby;
  for(let i=0;i<4;i++)assert.equal((await automatic(f,context_id,after)).standby.active_until,active_until);
});

test('a DM subscription cannot end a main inbox that also covers other rooms',async t=>{
  const f=await setup(t);
  const id=await f.send();
  const {context_id}=await f.open({inbox_message_id:id});
  await reply(f,id,context_id);
  for(let i=0;i<4;i++)assert((await automatic(f,context_id,0)).standby);
  const group=await f.send({room_id:f.group.room_id});
  assert.equal((await automatic(f,context_id,0)).messages[0].id,group);
});
