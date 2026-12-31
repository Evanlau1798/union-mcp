import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import dns from 'node:dns/promises';
import https from 'node:https';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {fixture} from './work-handling-fixture.mjs';
import {setReplyWaiting} from '../dist/work-connections.js';
import {install} from '../dist/work-events-monitor.js';
import {WorkEvents} from '../dist/work-events.js';
import {params} from './work-webhook-fixture.mjs';

async function setup(t,{platform='ChatGPT Dots',native=true}={}) {
  const f=await fixture(t);
  f.db.prepare('UPDATE agents SET platform=? WHERE id=?').run(platform,f.actor);
  assert(setReplyWaiting(f.db,f.actor,f.url,true));
  if(native){
    install(f.db);
    f.db.prepare(`INSERT INTO work_event_links(actor,kind,owner,ticket,expires,id,sealed,verified,position)
      VALUES(?,'work.direct_message','user','auto:fixture',?,'fixture',zeroblob(8),?,0)`)
      .run(f.actor,Date.now()+3600000,Date.now());
    f.db.exec("INSERT INTO work_event_callback_digests VALUES('fixture','same-host')");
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
  const page=await reply(f,id,context_id);
  return {id,context_id,page,next:()=>automatic(f,context_id,id)};
}

function ended(page){
  assert.equal(page.standby_ended,true,'return to verified native delivery after exhausting the idle allowance');
  assert.deepEqual(page.messages,[]);
  for(const k of ['standby','next_action','wait_ms','active_until','reply_next'])assert.equal(page[k],undefined,k);
}

function mentionSubscription(f){
  f.db.prepare(`INSERT INTO work_event_links(actor,kind,owner,ticket,expires,id,sealed,verified,position)
    VALUES(?,'work.mentioned','user','auto:mention',?,'mention',zeroblob(8),?,0)`)
    .run(f.actor,Date.now()+3600000,Date.now());
  f.db.exec("INSERT INTO work_event_callback_digests VALUES('mention','same-host')");
}

function webhookAck(f,id,subscription){
  assert.equal(f.db.prepare(`UPDATE work_event_logs SET sent_at=?,ack_at=?,http_status=200,attempts=1
    WHERE actor=? AND msg=? AND subscription=?`).run(Date.now(),Date.now(),f.actor,id,subscription).changes,1);
  assert.equal(f.db.prepare(`UPDATE work_wake_decisions SET route='webhook',state='observed'
    WHERE actor=? AND msg=?`).run(f.actor,id).changes,1);
}

async function mention(f){
  f.advance(3417);
  const id=await f.send({room_id:f.group.room_id,mentions:[f.actor],text:'separate group request'});
  webhookAck(f,id,'mention');
  return id;
}

async function openNativeDM(f){
  const id=await f.send();
  webhookAck(f,id,'fixture');
  const {context_id}=await f.open({chat_only:true,inbox_message_id:id});
  return {id,context_id};
}

function groupState(f,id){
  const rows=table=>f.db.prepare(`SELECT * FROM ${table} WHERE msg=? ORDER BY actor`).all(id);
  return {delivery:rows('delivery'),reads:rows('work_reads'),handling:rows('work_handling'),
    notifications:rows('work_notifications'),logs:rows('work_event_logs'),decisions:rows('work_wake_decisions'),
    recovery:rows('work_recovery'),messages:f.db.prepare(
      'SELECT * FROM messages WHERE room_id=(SELECT room_id FROM messages WHERE id=?) ORDER BY id').all(id)};
}

test('an acknowledged later group mention ends the combined idle DM wait without taking or resending it',async t=>{
  const f=await setup(t);
  mentionSubscription(f);
  const {id,context_id}=await openNativeDM(f);
  const group=await mention(f),before=groupState(f,group);
  const start=performance.now();
  const result=await f.reply(context_id,id,{reply_wait_ms:2500});
  assert.ok(performance.now()-start<1250,'an existing ACK ends the empty wait at its first check');
  assert.equal(result.inbox,undefined,'use the existing finished reply shape');
  assert.equal(result.next_action,undefined);
  assert.deepEqual(f.db.prepare('SELECT source,outcome FROM work_wait_segments WHERE actor=?').all(f.actor)
    .map(({source,outcome})=>({source,outcome})),[{source:'reply',outcome:'idle'}]);
  await assert.rejects(automatic(f,context_id,id),{code:'WORK_DENIED'});
  assert.deepEqual(groupState(f,group),before);
  assert.equal(f.db.prepare('SELECT count(*) n FROM messages WHERE reply_to=?').get(id).n,1);
});

test('two actual native subscriptions release after HTTP ACK, then yield the empty wait without picking up the group',async t=>{
  const f=await setup(t,{native:false}),calls=[];
  t.mock.method(dns,'lookup',async()=>[{address:'8.8.8.8',family:4}]);
  t.mock.method(https,'request',(_,respond)=>{
    const req=new EventEmitter();
    req.end=bytes=>{
      const body=JSON.parse(bytes);
      if(body.eventId)calls.push(body.data.message_id);
      const res=Readable.from([Buffer.from(JSON.stringify({challenge:body.challenge}))]);
      res.statusCode=200;
      respond(res);
    };
    return req;
  });
  const service=new WorkEvents(f.db,'user');
  for(const kind of ['work.direct_message','work.mentioned'])
    await service.request('events/subscribe',params(kind),undefined,f.actor);
  const id=await f.send();
  await service.deliver();
  f.advance(3417);
  const group=await f.send({room_id:f.group.room_id,mentions:[f.actor],text:'separate group request'});
  await service.deliver();
  assert.deepEqual(calls,[id,group]);
  const {context_id,work}=await f.open({chat_only:true,inbox_message_id:id});
  assert.deepEqual(work.messages.map(m=>m.id),[id]);
  await service.deliver();
  assert.deepEqual(calls,[id,group]);
  const before=groupState(f,group);
  assert.equal(before.logs[0].http_status,200);
  assert.equal(before.logs[0].read_at,null);
  const result=await f.reply(context_id,id,{reply_wait_ms:1});
  assert.equal(result.inbox,undefined);
  assert.equal(result.next_action,undefined);
  await assert.rejects(automatic(f,context_id,id),{code:'WORK_DENIED'});
  assert.deepEqual(groupState(f,group),before);
  assert.deepEqual(calls,[id,group]);
});

test('an ACK arriving during the wait can end that empty wait at a later checkpoint',async t=>{
  const f=await setup(t);
  mentionSubscription(f);
  const {id,context_id}=await openNativeDM(f);
  const start=performance.now(),waiting=f.reply(context_id,id,{reply_wait_ms:3500});
  await delay(100);
  const group=await mention(f),before=groupState(f,group);
  const result=await waiting;
  assert.ok(performance.now()-start<2500,'do not consume the full wait after a later ACK');
  assert.equal(result.inbox,undefined);
  assert.deepEqual(groupState(f,group),before);
});

test('a native group mention reply can yield an empty wait to an acknowledged new DM',async t=>{
  const f=await setup(t);
  mentionSubscription(f);
  const id=await mention(f);
  const {context_id}=await f.open({chat_only:true,inbox_message_id:id});
  f.advance(3417);
  const dm=await f.send();
  webhookAck(f,dm,'fixture');
  const before=f.db.prepare('SELECT * FROM work_event_logs WHERE msg=?').all(dm);
  const start=performance.now();
  const result=await f.reply(context_id,id,{room_id:f.group.room_id,reply_wait_ms:2500});
  assert.ok(performance.now()-start<1250);
  assert.equal(result.inbox,undefined);
  assert.equal(result.next_action,undefined);
  assert.deepEqual(f.db.prepare('SELECT * FROM work_event_logs WHERE msg=?').all(dm),before);
});

test('a later acknowledged group mention ends an extra empty wait with the usual standby end shape',async t=>{
  const f=await setup(t);
  mentionSubscription(f);
  const {id,context_id}=await openNativeDM(f);
  await reply(f,id,context_id);
  const group=await mention(f);
  f.db.prepare(`UPDATE work_wake_decisions SET state='accepted',subscription=CASE WHEN msg=? THEN 'mention' ELSE 'fixture' END
    WHERE actor=? AND msg IN (?,?)`).run(group,f.actor,id,group);
  const before=groupState(f,group);
  const page=await f.host.work.call({context_id,action:'wait',after:id,wait_ms:30000});
  assert.deepEqual(page,{messages:[],standby_ended:true});
  await assert.rejects(automatic(f,context_id,id),{code:'WORK_DENIED'});
  assert.deepEqual(groupState(f,group),before);
});

for (const situation of ['mention first','DM first','old history','delayed second','overlapping ACK','first retried','second retried','first read','earlier cancelled','same room ready']) {
  test('opposite wake after consecutive HTTP acknowledgements: '+situation,async t=>{
    const f=await setup(t);
    mentionSubscription(f);
    const direct=situation==='DM first';
    const sendMention=()=>f.send({room_id:f.group.room_id,mentions:[f.actor],text:'group task'});
    const first=direct?await f.send():await sendMention();
    f.advance(386);
    webhookAck(f,first,direct?'fixture':'mention');
    f.advance((situation==='old history'?20000:direct?3417:3406)-386);
    const second=direct?await sendMention():await f.send();
    f.advance(situation==='delayed second'?15546:500);
    webhookAck(f,second,direct?'mention':'fixture');
    if(situation==='overlapping ACK')f.db.prepare('UPDATE work_event_logs SET ack_at=? WHERE msg=?').run(Date.now()+1,first);
    f.advance(55000);
    if(situation==='first retried')f.db.prepare('UPDATE work_event_logs SET attempts=2 WHERE msg=?').run(first);
    if(situation==='second retried')f.db.prepare('UPDATE work_event_logs SET attempts=2 WHERE msg=?').run(second);
    if(situation==='first read')f.db.prepare("UPDATE delivery SET state='read' WHERE msg=? AND actor=?").run(first,f.actor);
    if(situation==='earlier cancelled')f.db.prepare("UPDATE messages SET state='cancelled' WHERE id=?").run(first);
    const {context_id}=await f.open({chat_only:true,inbox_message_id:second});
    const follow=situation==='same room ready'?await f.send():undefined;
    const before=groupState(f,first);
    const result=await f.reply(context_id,second,{reply_wait_ms:1,...(direct?{room_id:f.group.room_id}:{})});
    if(follow)assert.equal(result.inbox.messages[0].id,follow);
    else if(situation==='mention first'||direct||situation==='delayed second') {
      assert.equal(result.inbox?.standby,undefined,'a recent earlier delivery must not get stranded behind a same-room wait');
      assert.equal(result.inbox,undefined);
      await assert.rejects(automatic(f,context_id,second),{code:'WORK_DENIED'});
    }else assert(result.inbox.standby);
    assert.deepEqual(groupState(f,first),before);
  });
}

test('a same-room delivery takes priority over an acknowledged later group mention',async t=>{
  const f=await setup(t);
  mentionSubscription(f);
  const {id,context_id}=await openNativeDM(f);
  const group=await mention(f),before=groupState(f,group);
  const fresh=await f.send();
  const result=await f.reply(context_id,id,{reply_wait_ms:1});
  assert.deepEqual(result.inbox.messages.map(m=>m.id),[fresh]);
  assert.deepEqual(groupState(f,group),before);
});

for(const mode of ['unacknowledged','failed','unverified','expired','retrying','disabled preference','unsubscribed','different hostname',
  'reminder in flight','manual recovery source',
  'different owner','different account','old generation','old connection','old message','muted','cancelled','read',
  'retrieved','taken','event read','stopped','left group','archived','wrong room','not a mention','not user','manual ticket',
  'manual source','other platform','no direct subscription']){
  test('group activity does not shorten optional waiting: '+mode,async t=>{
    const f=await setup(t,{platform:mode==='other platform'?'Muse':'ChatGPT Dots'});
    mentionSubscription(f);
    const older=mode==='old message'?await mention(f):undefined;
    if(older)f.advance(20000);
    const {id,context_id}=await openNativeDM(f);
    const group=older??await mention(f);
    const update=(sql,...args)=>f.db.prepare(sql).run(...args);
    if(mode==='unacknowledged')update('UPDATE work_event_logs SET ack_at=NULL WHERE msg=?',group);
    if(mode==='failed')update("UPDATE work_event_logs SET error='http',http_status=403 WHERE msg=?",group);
    if(mode==='unverified')update("UPDATE work_event_links SET verified=NULL WHERE id='mention'");
    if(mode==='expired')update("UPDATE work_event_links SET expires=? WHERE id='mention'",Date.now());
    if(mode==='retrying')update("UPDATE work_event_links SET attempts=1 WHERE id='mention'");
    if(mode==='disabled preference')update("INSERT OR REPLACE INTO work_event_preferences(actor,events) VALUES(?,'[\"work.direct_message\"]')",f.actor);
    if(mode==='unsubscribed')update("DELETE FROM work_event_links WHERE id='mention'");
    if(mode==='reminder in flight')update("UPDATE work_event_logs SET sent_at=ack_at+1 WHERE msg=?",group);
    if(mode==='manual recovery source')update(`INSERT OR REPLACE INTO work_recovery(actor,msg,room,kind,created,reminders)
      VALUES(?,?,?,'work.direct_message',?,1)`,f.actor,id,f.room_id,Date.now());
    if(mode==='different owner')update("UPDATE work_event_links SET owner='another-account' WHERE id='mention'");
    if(mode==='different hostname')update("UPDATE work_event_callback_digests SET digest='other-host' WHERE id='mention'");
    if(mode==='different account')update("UPDATE work_identity SET account='another-account'");
    if(mode==='old generation')update('UPDATE work_wake_decisions SET generation=generation+1 WHERE actor=? AND msg=?',f.actor,group);
    if(mode==='old connection')update("UPDATE work_wake_decisions SET connection='former-connection' WHERE actor=? AND msg=?",f.actor,group);
    if(mode==='muted')update('INSERT INTO work_silent VALUES(?,?)',f.actor,f.group.room_id);
    if(mode==='cancelled')update("UPDATE messages SET state='cancelled' WHERE id=?",group);
    if(mode==='read')update("UPDATE delivery SET state='read' WHERE actor=? AND msg=?",f.actor,group);
    if(mode==='retrieved')update('INSERT INTO work_reads(msg,actor,read_at,retrieved_at) VALUES(?,?,?,?)',group,f.actor,Date.now(),Date.now());
    if(mode==='taken')update("INSERT INTO work_handling(msg,actor,owner) VALUES(?,?,'another-context')",group,f.actor);
    if(mode==='event read')update('UPDATE work_event_logs SET read_at=? WHERE msg=?',Date.now(),group);
    if(mode==='stopped')update("UPDATE work_wake_decisions SET state='stopped' WHERE actor=? AND msg=?",f.actor,group);
    if(mode==='left group')update('DELETE FROM members WHERE actor=? AND room=?',f.actor,f.group.room_id);
    if(mode==='archived')update('UPDATE rooms SET archived=1 WHERE id=?',f.group.room_id);
    if(mode==='wrong room')update("UPDATE work_event_links SET room=? WHERE id='mention'",f.room_id);
    if(mode==='not a mention')update("UPDATE messages SET mentions='[]' WHERE id=?",group);
    if(mode==='not user')update('UPDATE messages SET sender_id=? WHERE id=?',f.other.agent_id,group);
    if(mode==='manual ticket')update("UPDATE work_event_links SET ticket='manual' WHERE id='mention'");
    if(mode==='manual source')update('UPDATE work_event_logs SET ack_at=NULL,sent_at=NULL,http_status=NULL WHERE msg=?',id);
    if(mode==='no direct subscription')update("DELETE FROM work_event_links WHERE id='fixture'");
    const before=groupState(f,group);
    await reply(f,id,context_id);
    assert((await automatic(f,context_id,id)).standby);
    assert.deepEqual(groupState(f,group),before);
  });
}

test('an explicit DM standby keeps waiting even with a native group ACK',async t=>{
  const f=await setup(t);
  mentionSubscription(f);
  const {context_id,work}=await f.open({chat_only:true,inbox_wait_ms:1,inbox_standby_ms:60000});
  const id=await f.send();
  webhookAck(f,id,'fixture');
  assert.equal((await automatic(f,context_id,work.standby.after)).messages[0].id,id);
  const group=await mention(f),before=groupState(f,group);
  await reply(f,id,context_id);
  assert.equal((await automatic(f,context_id,id)).standby.active_until,work.standby.active_until);
  assert.deepEqual(groupState(f,group),before);
});

test('a main inbox can still collect a newer native group delivery during its reply wait',async t=>{
  const f=await setup(t);
  mentionSubscription(f);
  const id=await f.send();
  webhookAck(f,id,'fixture');
  const {context_id}=await f.open({inbox_message_id:id});
  const group=await mention(f);
  const result=await f.reply(context_id,id,{reply_wait_ms:1});
  assert.deepEqual(result.inbox.messages.map(m=>m.id),[group]);
});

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
    for(let i=0;i<2;i++)assert.equal((await next()).standby.wait_ms,20000);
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
  assert.equal(work.standby.wait_ms,20000);
  await assert.rejects(f.host.work.call({context_id,action:'wait',after,wait_ms:30000}),{code:'WORK_DENIED'});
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

// Exercise the actual delivery and completion path without sleeping for a minute.
function quickWaits(t,f){
  const store=f.host.work.store,wait=store.wait,durations=[];
  t.mock.method(store,'wait',(actor,input,...args)=>{
    durations.push(input.wait_ms);
    return wait.call(store,actor,{...input,wait_ms:Math.min(1,input.wait_ms)},...args);
  });
  return durations;
}

for(const durations of [[30000,30000],[20000,30000,10000],[1234,20000,30000]]){
  test('native Dots idle budget accepts shortened segments: '+durations.join('/'),async t=>{
    const f=await setup(t),{context_id,id,page}=await start(f);
    const actual=quickWaits(t,f),until=page.standby.active_until;
    let remaining=60000,current=page;
    for(const wait_ms of durations){
      assert.deepEqual(current.standby,{action:'wait',after:id,active_until:until,wait_ms:Math.min(30000,remaining)});
      await assert.rejects(f.host.work.call({context_id,action:'wait',after:id,wait_ms:30001}),{code:'WORK_DENIED'});
      current=await f.host.call('inbox',{context_id,action:'wait',after:id,wait_ms});
      remaining-=wait_ms;
    }
    ended(current);
    assert.deepEqual(actual,durations);
    await assert.rejects(automatic(f,context_id,id),{code:'WORK_DENIED'});
  });
}

test('a fresh same-room message resets the budget and a real 30 second wait only leases its own room',async t=>{
  const f=await setup(t),{context_id,id}=await start(f);
  const actual=quickWaits(t,f);
  const wait=(after,wait_ms)=>f.host.work.call({context_id,action:'wait',after,wait_ms});
  assert.equal((await wait(id,30000)).standby.wait_ms,30000);
  f.host.work.store.wait.mock.restore();
  const controller=new AbortController();
  const waiting=f.host.work.call({context_id,action:'wait',after:id,wait_ms:30000},controller.signal);
  try{
    const lease=f.db.prepare('SELECT until FROM work_waiting WHERE actor=?').get(f.actor);
    assert.ok(lease.until-Date.now()>29000);
    assert.equal(f.db.prepare('SELECT room FROM work_chat_waits WHERE actor=?').get(f.actor).room,f.room_id);
    await assert.rejects(wait(id,30000),{code:'WORK_DENIED'});
    const fresh=await f.send();
    assert.equal((await waiting).messages[0].id,fresh);
    assert.equal((await reply(f,fresh,context_id)).standby.wait_ms,30000);
    assert.deepEqual(actual,[30000]);
    quickWaits(t,f);
    assert.equal((await wait(fresh,30000)).standby.wait_ms,30000);
  }finally{controller.abort();await waiting.catch(()=>{});}
});

for(const concurrent of [false,true])test('restored native fallback observes the exhausted budget, concurrent waiter: '+concurrent,async t=>{
  const f=await setup(t),{id,context_id,page}=await start(f);
  assert.equal(page.standby.wait_ms,30000);
  const actual=quickWaits(t,f),wait=wait_ms=>f.host.work.call({context_id,action:'wait',after:id,wait_ms});
  assert.equal((await wait(30000)).standby.wait_ms,30000);
  f.db.exec('UPDATE work_event_links SET attempts=1');
  assert.equal((await wait(30000)).standby.wait_ms,20000);
  await assert.rejects(wait(30000),{code:'WORK_DENIED'});
  assert.equal((await wait(20000)).standby.wait_ms,20000);
  f.db.exec('UPDATE work_event_links SET attempts=0');
  if(concurrent)f.db.prepare('INSERT INTO work_waiting VALUES(?,?,?)').run(f.actor,'other-waiter',Date.now()+60000);
  const result=await wait(20000);
  if(concurrent)assert.deepEqual(result,{messages:[],cursor:id,already_waiting:true});else ended(result);
  assert.deepEqual(actual,concurrent?[30000,20000,20000]:[30000,20000,20000,0]);
});

test('ordinary standby cannot request a longer segment even if a native subscription becomes available later',async t=>{
  const f=await setup(t),{id,context_id,page}=await start(f);
  const actual=quickWaits(t,f),wait=wait_ms=>f.host.work.call({context_id,action:'wait',after:id,wait_ms});
  f.db.exec('UPDATE work_event_links SET attempts=1');
  assert.equal((await wait(30000)).standby.wait_ms,20000);
  f.db.exec('UPDATE work_event_links SET attempts=0');
  await assert.rejects(wait(30000),{code:'WORK_DENIED'});
  assert.equal((await wait(20000)).standby.wait_ms,20000);
  assert.deepEqual(actual,[20000,20000]);
  assert.equal(page.standby.wait_ms,30000);
});

test('the 30-second offer is still limited by the original deadline and revoked consent',async t=>{
  const f=await setup(t),{id,context_id,page}=await start(f);
  const actual=quickWaits(t,f),wait=wait_ms=>f.host.work.call({context_id,action:'wait',after:id,wait_ms});
  f.advance(590000);
  assert.equal((await wait(30000)).standby.wait_ms,10000);
  assert.deepEqual(actual,[10000]);
  assert.equal(page.standby.active_until,Date.now()+10000);
  assert(setReplyWaiting(f.db,f.actor,f.url,false));
  ended(await wait(10000));
  assert.deepEqual(actual,[10000]);
});

test('a legacy 20-second request cannot exceed a remaining budget of 10 seconds',async t=>{
  const f=await setup(t),{id,context_id}=await start(f);
  const actual=quickWaits(t,f),wait=wait_ms=>f.host.work.call({context_id,action:'wait',after:id,wait_ms});
  assert.equal((await wait(30000)).standby.wait_ms,30000);
  assert.equal((await wait(20000)).standby.wait_ms,10000);
  ended(await wait(20000));
  assert.deepEqual(actual,[30000,20000,10000]);
});

test('restored native fallback still gives priority to a pending same-room delivery on an exhausted budget',async t=>{
  const f=await setup(t),{id,context_id}=await start(f);
  const actual=quickWaits(t,f),wait=wait_ms=>f.host.work.call({context_id,action:'wait',after:id,wait_ms});
  f.db.exec('UPDATE work_event_links SET attempts=1');
  for(let i=0;i<3;i++)assert.equal((await wait(20000)).standby.wait_ms,20000);
  f.db.exec('UPDATE work_event_links SET attempts=0');
  const fresh=await f.send();
  assert.equal((await wait(20000)).messages[0].id,fresh);
  assert.deepEqual(actual,[20000,20000,20000,0]);
  assert.equal((await reply(f,fresh,context_id)).standby.wait_ms,30000);
});

test('revoked and renewed consent stops a live 30-second segment without claiming a waiting message',async t=>{
  const f=await setup(t),{id,context_id}=await start(f);
  const waiting=f.host.work.call({context_id,action:'wait',after:id,wait_ms:30000});
  assert(setReplyWaiting(f.db,f.actor,f.url,false));
  assert(setReplyWaiting(f.db,f.actor,f.url,true));
  const fresh=await f.send();
  assert.equal((await waiting).standby_ended,true);
  assert.equal(f.db.prepare('SELECT count(*) n FROM work_waiting').get().n,0);
  assert.equal(f.db.prepare('SELECT count(*) n FROM work_reads WHERE actor=? AND msg=?').get(f.actor,fresh).n,0);
  await assert.rejects(automatic(f,context_id,id),{code:'WORK_DENIED'});
});
