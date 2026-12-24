import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,params} from './work-webhook-fixture.mjs';
import {attachReceipts,recordRetrieval} from '../dist/work-receipts.js';
import {WorkEvents} from '../dist/work-events.js';

import {fixture as socketFixture} from './work-wake-fixture.mjs';
import {timingReport} from '../dist/work-timing.js';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import dns from 'node:dns/promises';
import https from 'node:https';

process.env.UNION_MCP_WAKE_COORDINATION='enforce';
async function start(t,room='same',after=0,permission=true){
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  const {db,actor}=f;
  const pair=db.prepare('SELECT id,generation FROM work_connections JOIN work_identity USING(id) WHERE actor=?').get(actor);
  const controller=new AbortController();
  const waiter=f.store.wait(actor,{after,wait_ms:5000},controller.signal,undefined,
    {owner:'first',catchUp:true,connection:permission?pair.id:'not-the-current-pair',generation:pair.generation,
      ...(room!=='all'&&{chat:{room:room==='same'?f.room:room,after}})});
  const finish=async()=>{controller.abort();await waiter.catch(e=>assert.equal(e.name,'AbortError'))};
  t.after(finish);
  const id=(await f.user('send',{room_id:f.room,text:'test'})).message_id;
  return {...f,id,finish};
}

test('an active scoped reader gets 500 ms before any notification and cancels it on retrieval',async t=>{
  const f=await start(t);
  await f.service.deliver();
  assert.equal(f.fake.calls.length,0);
  f.fake.now+=320;
  recordRetrieval(f.db,f.actor,[f.id]);
  await f.finish();
  f.fake.now+=500;
  await new WorkEvents(f.db,'access').deliver();
  assert.equal(f.fake.calls.length,0);
});

test('a live main wait never suppresses a delayed delivery past its grace',async t=>{
  const f=await start(t,'all');
  f.fake.now+=499;
  assert.equal(await f.service.deliver(),1,'recheck when the grace expires, not at the next one-second poll');
  assert.equal(f.fake.calls.length,0);
  f.fake.now++;
  await f.service.deliver();
  assert.equal(f.fake.calls.length,1);
});

test('shadow mode observes a wait without altering the original webhook path',async t=>{
  const previous=process.env.UNION_MCP_WAKE_COORDINATION;
  t.after(()=>{if(previous===undefined)delete process.env.UNION_MCP_WAKE_COORDINATION;else process.env.UNION_MCP_WAKE_COORDINATION=previous});
  process.env.UNION_MCP_WAKE_COORDINATION='observe';
  const f=await start(t);
  await f.service.deliver();
  assert.equal(f.fake.calls.length,1);
  const vote=f.db.prepare('SELECT route FROM work_wake_decisions WHERE actor=? AND msg=?').get(f.actor,f.id);
  assert.equal(vote.route,'wait');
});

test('a refusal is distinct from a lost acknowledgement and neither can use another route',async t=>{
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  await f.user('send',{room_id:f.room,text:'test'});
  f.fake.status=403;
  await f.service.deliver();
  assert.equal(f.fake.calls.length,1);
  const row=f.db.prepare('SELECT msg,state FROM work_wake_decisions WHERE actor=?').get(f.actor);
  assert.equal(row.state,'refused');
  const message={id:row.msg,kind:'message',sender_id:'user'};
  attachReceipts(f.db,[message]);
  assert.equal(message.receipts[0].wake_stop,'refused');
  assert.equal((await f.view()).logs[0].wake_stop,'refused');
});

test('no late webhook follows a completed reply even if it did not mark the original read',async t=>{
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  const {message_id}=await f.user('send',{room_id:f.room,text:'test'});
  await f.reply(message_id,'reply',false);
  await f.service.deliver();
  assert.equal(f.fake.calls.length,0);
});
test('a disconnected waiter hands off without consuming the rest of its grace',async t=>{
  const f=await start(t);
  await f.service.deliver();
  assert.equal(f.fake.calls.length,0);
  await f.finish();
  await f.service.deliver();
  assert.equal(f.fake.calls.length,1);
});
for(const [label,room,bound,allowed] of [['another room','other',0,true],['later cursor','same',500,true],['different connection','same',0,false]]){
  test('no delay for '+label,async t=>{
    const f=await start(t,room,bound,allowed);
    await f.service.deliver();
    assert.equal(f.fake.calls.length,1);
  });
}

test('a real inbox retrieval that precedes the sender process prevents a late first webhook',async t=>{
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  const {message_id}=await f.user('send',{room_id:f.room,text:'test'});
  recordRetrieval(f.db,f.actor,[message_id]);
  await f.service.deliver();
  assert.equal(f.fake.calls.length,0);
});
test('a primary delivery owns its route through retries without fan-out',async t=>{
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  const second=params(undefined,f.room);
  second.delivery.url='https://fixture.invalid/another-callback';
  await f.run('events/subscribe',second);
  await f.user('send',{room_id:f.room,text:'test'});
  f.fake.status=429;
  await Promise.all([f.service.deliver(),new WorkEvents(f.db,'access').deliver()]);
  assert.equal(f.fake.calls.length,1);
  f.fake.now+=3000;
  f.fake.status=200;
  await f.service.deliver();
  assert.equal(f.fake.calls.length,2);
  assert.equal(f.fake.calls[0].eventId,f.fake.calls[1].eventId);
});
test('an HTTP refusal does not fall through to a second subscription',async t=>{
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  const second=params(undefined,f.room);
  second.delivery.url='https://fixture.invalid/alternate';
  await f.run('events/subscribe',second);
  await f.user('send',{room_id:f.room,text:'test'});
  f.fake.status=410;
  await f.service.deliver();
  f.fake.now+=600000;
  await f.service.deliver();
  assert.equal(f.fake.calls.length,1);
});

test('the last guard checks retrieval again after DNS, before any outbound bytes',async t=>{
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  const {message_id}=await f.user('send',{room_id:f.room,text:'test'});
  t.mock.method(dns,'lookup',async()=>{
    recordRetrieval(f.db,f.actor,[message_id]);
    return [{address:'8.8.8.8',family:4}];
  });
  await f.service.deliver();
  assert.equal(f.fake.calls.length,0);
  assert.equal(f.db.prepare('SELECT attempts FROM work_event_links').get().attempts,0);
});

test('a transport loss after dispatch is held, not retried on a new lease',async t=>{
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  await f.user('send',{room_id:f.room,text:'test'});
  let requests=0;
  t.mock.method(https,'request',()=>{requests++; throw Error('unconfirmed dispatch')});
  await f.service.deliver();
  f.fake.now+=50000;
  await f.service.deliver();
  assert.equal(requests,1);
  assert.equal(f.db.prepare('SELECT state FROM work_wake_decisions').get().state,'unknown');
});

test('a different generation cannot claim an existing notification',async t=>{
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  await f.user('send',{room_id:f.room,text:'test'});
  const position=f.db.prepare('SELECT position FROM work_event_links').get().position;
  f.db.exec('UPDATE work_identity SET generation=generation+1');
  await f.service.deliver();
  assert.equal(f.fake.calls.length,0);
  const held=f.db.prepare('SELECT position,pending FROM work_event_links').get();
  assert.equal(held.position,position);
  assert.ok(held.pending>position);
});

test('socket route is recorded before a receiver can start work', {timeout:8000},async t=>{
  const f=await socketFixture(t);
  await f.start();
  const key=await f.arm();
  const {message_id}=await f.send();
  const [data]=await once(f.dial(key),'message');
  assert.equal(JSON.parse(data).message_id,message_id);
  const row=f.db.prepare('SELECT route,state FROM work_wake_decisions WHERE actor=? AND msg=?').get(f.agent_id,message_id);
  assert.equal(row.route,'socket');
  assert.equal(row.state,'sent');
});

test('a late registration does not release a refused notification to the next automatic reader',async t=>{
  const old=process.env.UNION_MCP_WORK_TIMING;
  process.env.UNION_MCP_WORK_TIMING='1';
  t.after(()=>{if(old===undefined)delete process.env.UNION_MCP_WORK_TIMING;else process.env.UNION_MCP_WORK_TIMING=old});
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  const {message_id}=await f.user('send',{room_id:f.room,text:'hold'});
  f.fake.status=403;
  await f.service.deliver();
  const fresh=await f.user('send',{room_id:f.room,text:'next'});
  const list=await f.store.wait(f.actor,{},undefined,undefined,{owner:'new',catchUp:true});
  assert.deepEqual(list.messages.map(m=>m.id),[fresh.message_id]);
  const held=timingReport(f.db,f.actor).deliveries.find(d=>d.msg===message_id);
  assert.equal(f.store.hint(f.actor),1);
  assert.equal(held.stop,'refused');
  assert.equal(held.notification_route,'webhook');
  assert.equal(held.notify_accepted,null);
});

test('a delayed second subscriber cannot erase an accepted route or replace its reminder',async t=>{
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  await f.run('events/subscribe',params(undefined,f.room));
  await f.user('send',{room_id:f.room,text:'test'});
  await f.service.deliver();
  f.fake.now+=180001;
  await f.service.deliver();
  assert.equal(f.fake.calls.length,2);
  assert.equal(f.db.prepare('SELECT count(*) cnt FROM work_event_logs WHERE sent_at IS NOT NULL').get().cnt,1);
  const history=await f.view();
  assert.equal(history.logs.length,1);
  const message={id:f.fake.calls[0].data.message_id,kind:'message',sender_id:'user'};
  attachReceipts(f.db,[message]);
  assert.equal(message.receipts[0].status,'delayed');
});

test('a confirmed refusal is never revived when opting into observation after restart',async t=>{
  t.after(()=>{process.env.UNION_MCP_WAKE_COORDINATION='enforce'});
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  const {message_id}=await f.user('send',{room_id:f.room,text:'hold'});
  f.db.prepare("UPDATE work_wake_decisions SET state='stopped' WHERE msg=?").run(message_id);
  process.env.UNION_MCP_WAKE_COORDINATION='observe';
  await new WorkEvents(f.db,'access').deliver();
  assert.equal(f.fake.calls.length,0);
});

test('socket and webhook on the same store share one owner, even after reconnect',async t=>{
  const http=await fixture(t);
  const f=await socketFixture(t);
  await f.start();
  const key=await f.arm();
  const service=new WorkEvents(f.db,'socket-lab');
  await service.request('events/subscribe',params(),undefined,f.agent_id);
  const ws=f.dial(key);
  await once(ws,'open');
  const {message_id}=await f.send();
  const result=once(ws,'message',{signal:AbortSignal.timeout(4000)});
  await service.deliver();
  const [frame]=await result;
  assert.equal(JSON.parse(frame).message_id,message_id);
  await service.deliver();
  assert.equal(http.fake.calls.length,0);
  const row=f.db.prepare('SELECT * FROM work_wake_decisions WHERE msg=?').get(message_id);
  assert.equal(row.route,'socket');
});

test('no reminder from a stale worker after a replacement lease reported an unknown result',async t=>{
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  await f.user('send',{room_id:f.room,text:'test'});
  let takeover;
  const request=https.request;
  t.mock.method(https,'request',(...args)=>{
    f.fake.now+=46000;
    takeover=new WorkEvents(f.db,'access').deliver();
    return request(...args);
  });
  await f.service.deliver();
  await takeover;
  f.fake.now+=180001;
  await f.service.deliver();
  assert.equal(f.fake.calls.length,1);
  assert.equal(f.db.prepare('SELECT state FROM work_wake_decisions').get().state,'unknown');
});

test('late approval checks cannot cross connection generation in observer mode',async t=>{
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  await f.user('send',{room_id:f.room,text:'test'});
  f.db.exec("UPDATE work_wake_decisions SET state='stopped';UPDATE work_identity SET generation=generation+1");
  t.after(()=>{process.env.UNION_MCP_WAKE_COORDINATION='enforce'});
  process.env.UNION_MCP_WAKE_COORDINATION='observe';
  await f.service.deliver();
  assert.equal(f.fake.calls.length,0);
});

test('a refused wake recorded during the request is not reversed by a late 2xx',async t=>{
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  await f.user('send',{room_id:f.room,text:'test'});
  const request=https.request;
  t.mock.method(https,'request',(...args)=>{
    f.db.exec("UPDATE work_wake_decisions SET state='stopped'");
    return request(...args);
  });
  await f.service.deliver();
  assert.equal(f.db.prepare("SELECT state FROM work_wake_decisions").get().state,'stopped');
  f.fake.now+=181000;
  await f.service.deliver();
  assert.equal(f.fake.calls.length,1);
});

test('a paused sender cannot resume after expiry just because another worker has not polled',async t=>{
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  await f.user('send',{room_id:f.room,text:'test'});
  const lookup=dns.lookup;
  t.mock.method(dns,'lookup',async(...args)=>{f.fake.now+=46000;return lookup(...args)});
  await f.service.deliver();
  assert.equal(f.fake.calls.length,0);
});

test('two independent senders with overlapping subscriptions emit one webhook',async t=>{
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  const extra=params(undefined,f.room);
  extra.delivery.url='https://fixture.invalid/another-owner';
  await f.run('events/subscribe',extra);
  await f.user('send',{room_id:f.room,text:'one'});
  const worker=`
    import {WorkStore} from '${new URL('../dist/work-store.js',import.meta.url)}';
    import {WorkEvents} from '${new URL('../dist/work-events.js',import.meta.url)}';
    import https from 'node:https';
    import dns from 'node:dns/promises';
    import {Readable} from 'node:stream';
    import {EventEmitter,once} from 'node:events';
    const store=new WorkStore(process.env.UNION_MCP_WORK_DB);
    const service=new WorkEvents(store.db,'access');
    dns.lookup=async()=>[{address:'8.8.8.8',family:4}];
    let sent=0;
    https.request=(_,cb)=>{
      const req=new EventEmitter();
      req.end=()=>{sent++;cb(Object.assign(Readable.from([]),{statusCode:204}))};
      return req;
    };
    const go=once(process,'message');
    process.send('ready');
    await go;
    await service.deliver();
    store.close();
    process.send(sent);
    process.disconnect();
  `;
  const processes=[1,2].map(()=>spawn(process.execPath,['--input-type=module','-e',worker],
    {stdio:['ignore','ignore','inherit','ipc'],windowsHide:true}));
  const signal=AbortSignal.timeout(15000);
  try{
    await Promise.all(processes.map(p=>once(p,'message',{signal})));
    const reports=processes.map(p=>once(p,'message',{signal}));
    const ended=processes.map(p=>once(p,'exit',{signal}));
    for(const p of processes)p.send('run');
    const [[n],[m]]=await Promise.all(reports);
    assert.equal(n+m,1);
    for(const [code] of await Promise.all(ended))assert.equal(code,0);
  }finally{for(const p of processes)if(p.exitCode==null)p.kill()}
});

test('a legacy outbox without a verifiable identity cannot be silently consumed during cutover',async t=>{
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  const pos=f.db.prepare('SELECT position FROM work_event_links').get().position;
  await f.user('send',{room_id:f.room,text:'pending at upgrade'});
  f.db.exec('DELETE FROM work_wake_decisions');
  const {openWorkEvents}=await import('../dist/work-events.js');
  const previous=process.env.UNION_MCP_WORK_DB;
  const closed=t.mock.method(f.store.constructor.prototype,'close');
  try{
    process.env.UNION_MCP_WORK_DB=f.db.location();
    assert.throws(()=>openWorkEvents('access'),/legacy outbox/);
    assert.equal(closed.mock.callCount(),1);
  }finally{
    if(previous===undefined)delete process.env.UNION_MCP_WORK_DB;
    else process.env.UNION_MCP_WORK_DB=previous;
    closed.mock.restore();
  }
  await f.service.deliver();
  assert.equal(f.db.prepare('SELECT position FROM work_event_links').get().position,pos);
  assert.equal(f.fake.calls.length,0);
  process.env.UNION_MCP_WAKE_COORDINATION='observe';
  try{await f.service.deliver();assert.equal(f.fake.calls.length,1)}
  finally{process.env.UNION_MCP_WAKE_COORDINATION='enforce'}
});
for(const status of [400,404]){
  test('terminal response '+status+' prevents another notification path',async t=>{
    const f=await fixture(t);
    await f.run('events/subscribe',params());
    await f.user('send',{room_id:f.room,text:'test'});
    f.fake.status=status;
    await f.service.deliver();
    assert.equal(f.db.prepare('SELECT state FROM work_wake_decisions').get().state,'refused');
  });
}

for(const result of ['sent','unknown']){
  test('a '+result+' backup does not block the next independent notification',async t=>{
    const f=await fixture(t);
    await f.run('events/subscribe',params());
    const {initMail}=await import('../dist/work-mail.js');
    initMail(f.db);
    const first=(await f.user('send',{room_id:f.room,text:'backed up'})).message_id;
    f.db.prepare("INSERT INTO work_mail_routes(actor,account_id,sender_key,recipient,masked,delay_seconds) VALUES(?,'x','x',x'00','x',60)").run(f.actor);
    const batch=f.db.prepare("INSERT INTO work_mail_attempts(actor,sender_key,msg,kind,created,result) VALUES(?,'x',?,'unread',?,?)")
      .run(f.actor,first,Date.now(),result).lastInsertRowid;
    f.db.prepare("INSERT INTO work_mail_pending VALUES(?,?,?,?,'unread',?)").run(f.actor,first,f.room,Date.now(),batch);
    const second=(await f.user('send',{room_id:f.room,text:'independent'})).message_id;
    f.fake.now+=60000;
    for(let i=0;i<3;i++)await f.service.deliver();
    assert.equal(f.fake.calls.length,1);
    assert.equal(f.db.prepare("SELECT msg FROM work_wake_decisions WHERE state='accepted'").get().msg,second);
  });
}

test('a legacy read recovery without an unread due date prevents unsafe cutover',async t=>{
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  const {message_id}=await f.user('send',{room_id:f.room,text:'needs work'});
  await f.service.deliver();
  await f.store.call(f.actor,{action:'ack',state:'read',message_id,operation_id:'seen'});
  const id=f.db.prepare('SELECT id FROM work_event_links').get().id;
  f.db.prepare("UPDATE work_event_links SET ticket='legacy'").run();
  f.db.prepare(`INSERT OR REPLACE INTO work_recovery(actor,msg,room,kind,created,source,owner)
    SELECT actor,?,?,'work.direct_message',?,position,? FROM work_event_links`).run(message_id,f.room,Date.now(),id);
  f.db.exec('DELETE FROM work_wake_decisions');
  f.fake.now+=121000;
  assert.throws(()=>new WorkEvents(f.db,'access'),/legacy outbox/);
});

test('a socket write followed by a transaction fault keeps a durable fence', {timeout:10000},async t=>{
  const f=await socketFixture(t);
  await f.start();
  const key=await f.arm();
  const {message_id}=await f.send();
  const {WebSocket}=await import('ws');
  const send=WebSocket.prototype.send;
  let wrote=false;
  t.mock.method(WebSocket.prototype,'send',function(...args){
    const ok=send.apply(this,args);
    if(JSON.parse(args[0]).message_id===message_id){
      wrote=true;
      if(f.db.isTransaction)f.db.exec('ROLLBACK');
      throw Error('lost after write');
    }
    return ok;
  });
  await once(f.dial(key),'close');
  assert.equal(wrote,true);
  const row=f.db.prepare('SELECT route,state FROM work_wake_decisions WHERE actor=? AND msg=?').get(f.agent_id,message_id);
  assert.equal(row.route,'socket');
  assert.ok(['sending','unknown'].includes(row.state));
});

test('unsubscribing before external writes frees the unused route for previously authorized backups',async t=>{
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  await f.user('send',{room_id:f.room,text:'before write'});
  const resolve=dns.lookup;
  t.mock.method(dns,'lookup',async(...args)=>{
    f.db.exec('DELETE FROM work_event_links');
    return resolve(...args);
  });
  await f.service.deliver();
  assert.equal(f.fake.calls.length,0);
  const row=f.db.prepare('SELECT * FROM work_wake_decisions').get();
  assert.equal(row.state,'queued');
  assert.equal(row.subscription,null);
});

test('socket cancellation between the durable fence and final check releases only the unused reservation',async t=>{
  const f=await socketFixture(t);
  await f.start();
  const key=await f.arm();
  const {message_id}=await f.send();
  f.db.exec(`CREATE TRIGGER cancel_socket AFTER UPDATE OF state ON work_wake_decisions WHEN new.state='sending'
    BEGIN DELETE FROM work_wake_pending WHERE msg=new.msg;END`);
  const socket=f.dial(key);
  let sent=false;
  socket.on('message',()=>sent=true);
  await once(socket,'open');
  for(let i=0;i<100&&f.db.prepare('SELECT 1 FROM work_wake_pending').get();i++)
    await new Promise(r=>setTimeout(r,20));
  socket.close();
  assert.equal(sent,false);
  assert.equal(f.db.prepare('SELECT state FROM work_wake_decisions WHERE msg=?').get(message_id).state,'queued');
});

test('default observation records a 403 without claiming the delivery or disabling approved backup',async t=>{
  delete process.env.UNION_MCP_WAKE_COORDINATION;
  t.after(()=>{process.env.UNION_MCP_WAKE_COORDINATION='enforce'});
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  const {message_id}=await f.user('send',{room_id:f.room,text:'observe'});
  f.fake.status=403;
  await f.service.deliver();
  assert.equal(f.fake.calls.length,1);
  const {blocksBackup}=await import('../dist/scheduler/wake.js');
  assert.equal(blocksBackup(f.db,f.actor,message_id),false);
  assert.equal((await f.store.wait(f.actor,{},undefined,undefined,{owner:'fresh',catchUp:true})).messages[0].id,message_id);
});
