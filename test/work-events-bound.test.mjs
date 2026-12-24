import {confirmEventClient} from './work-event-fixture.mjs';
import './enable-work.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import https from 'node:https';
import dns from 'node:dns/promises';
import { WorkStore } from '../dist/work-store.js';
import { WorkEvents, openWorkEvents, issueEventTicket, activeEvents, revokeEventTickets, pruneNotifications } from '../dist/work-events.js';
import { workSettings } from '../dist/dashboard-work-settings.js';

const names = ['work.mentioned', 'work.direct_message', 'work.task_assigned', 'work.steer'];
const invalid = { code: -32602 };
const subscribe = 'events/subscribe';
const unsubscribe = 'events/unsubscribe';
const url = 'https://fixture.invalid/private-path';
const params = (name = names[1], room_id) => ({
  name, arguments: room_id ? { room_id } : {},
  delivery: { mode: 'webhook', url, secret: 'whsec_' + randomBytes(32).toString('base64') },
});

test('a burst on one paired webhook waits for the prior wake to be consumed, then drains in order',async t=>{
  const {run,service,user,reply,room,fake,db}=await fixture(t);
  await run(subscribe,params());
  const messages=[];
  for(const text of ['one','two','three'])messages.push((await user('send',{room_id:room,text})).message_id);
  await service.deliver();
  const restarted=new WorkEvents(db,'access');
  fake.now+=2000;
  await restarted.deliver();
  const ids=()=>fake.calls.map(c=>c.data.message_id);
  assert.deepEqual(ids(),messages.slice(0,1));
  await reply(messages[0],'one');
  await restarted.deliver();
  assert.deepEqual(ids(),messages.slice(0,2));
  fake.now+=15000;
  await restarted.deliver();
  assert.deepEqual(ids(),messages);
});

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'work-events-bound-'));
  const file = join(dir, 'work.sqlite');
  const store = new WorkStore(file);
  const previous = { ...process.env };
  process.env.UNION_MCP_WORK_DB = file;
  process.env.UNION_MCP_WORK_EVENT_TTL_SECONDS = '240';
  t.after(() => {
    for (const key of ['UNION_MCP_WORK_DB', 'UNION_MCP_WORK_EVENT_TTL_SECONDS']) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const user = (action, data) => store.call('user', { action, ...data, operation_id: randomUUID() });
  const { agent_id: actor } = await user('pair', { name: 'Bot' });
  const { agent_id: other } = await user('pair', { name: 'Other' });
  confirmEventClient(store.db,actor);
  confirmEventClient(store.db,other);
  const { room_id: room } = await user('room', { peer_id: actor });
  const fake = { status: 200, calls: [], now: Date.now() };
  t.mock.method(Date, 'now', () => fake.now);
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  t.mock.method(https, 'request', (_, respond) => {
    const req = new EventEmitter();
    req.end = bytes => {
      const body = JSON.parse(bytes);
      const res = Readable.from([Buffer.from(JSON.stringify({ challenge: body.challenge }))]);
      if (body.eventId) {fake.calls.push(body);fake.now+=fake.latency??0;}
      res.statusCode = body.eventId ? fake.status : 200;
      respond(res);
    };
    return req;
  });
  const settings = async data => {
    let body;
    const req = Object.assign(Readable.from(data ? [JSON.stringify({ agent_id: actor, ...data })] : []),
      { method: data ? 'POST' : 'GET' });
    await workSettings(store, '/api/work/events', req, {
      writeHead: status => assert.equal(status, 200), end: json => { body = JSON.parse(json); },
    }, true, () => true);
    return body;
  };
  const view = async data => (await settings(data)).subscriptions.find(row => row.agent_id === actor);
  const { db } = store;
  const service = new WorkEvents(db, 'access');
  const run = (method, args, bot = actor) => service.request(method, args, undefined, bot);
  const reply = (reply_to, text, ack_reply = true) => store.call(actor, {
    action: 'send', reply_to, text, room_id: room, operation_id: randomUUID(), ack_reply,
  });
  return { actor, other, db, room, user, service, run, fake, settings, view, reply };
}

test('register uses only its verified Bot, survives restart and refreshes without tickets', async t => {
  const { actor, other, db, fake, room, user } = await fixture(t);
  let events;
  const register = bot => {
    const handlers = {};
    events.register({ server: { registerCapabilities() {}, setRequestHandler(name, _, fn) { handlers[name] = fn; } } },
      new AbortController().signal, bot);
    return (method, args) => handlers[method](args);
  };
  try {
    events = openWorkEvents('access');
    const call = register(actor), second = register(other);
    const list = await call('events/list', {});
    assert.ok(list.events.every(e => !e.inputSchema.properties.ticket));
    assert.ok(events.db.prepare('SELECT 1 FROM agents WHERE id=?').get(actor));
    const input = params();
    delete input.arguments;
    const [one, two] = await Promise.all([call(subscribe, input), second(subscribe, input)]);
    assert.notEqual(one.id, two.id);
    assert.equal(Date.parse(one.refreshBefore), fake.now + 240000);
    events.close();
    events = openWorkEvents('access');
    const resume = register(actor);
    fake.now += 180000;
    const renewed = await resume(subscribe, { ...input, arguments: {}, ttlMs: 99999999 });
    assert.equal(renewed.id, one.id);
    assert.equal(Date.parse(renewed.refreshBefore), fake.now + 240000);
    fake.now += 61000;
    assert.deepEqual(activeEvents(db, other), []);
    assert.deepEqual(activeEvents(db, actor), [names[1]]);
    await user('send', { room_id: room, text: 'after first expiry' });
    await new WorkEvents(db, 'access').deliver();
    assert.equal(fake.calls.length, 1);
    revokeEventTickets(db, actor);
    assert.deepEqual(activeEvents(db, actor), []);
    await assert.rejects(resume(subscribe, input), invalid);
  } finally { events?.close(); }
});

test('bound defaults, permissions, room-specific unsubscribe and pending revocation', async t => {
  const { actor, other, db, run, user, fake, settings, view, service } = await fixture(t);
  assert.deepEqual((await view())?.events, names);
  assert.equal((await view())?.name, 'Bot');
  const group = async name => (await user('room', { name, members: [actor] })).room_id;
  const a = await group('A'), b = await group('B');
  const first = params(names[0], a), second = params(names[0], b);
  const ticket = issueEventTicket(db, other).ticket;
  for (const bad of [{ ...first, arguments: { ticket } }, params('work.message_created'), params(names[0], 'missing')])
    await assert.rejects(run(subscribe, bad), invalid);
  await assert.rejects(run(subscribe, first, other), invalid);
  await assert.rejects(run(subscribe, first, 'codex'), invalid);
  await assert.rejects(service.request(subscribe, first), invalid);
  await run(subscribe, params(names[3]));
  const x = await run(subscribe, first), y = await run(subscribe, second);
  assert.notEqual(x.id, y.id);
  const stop = { ...first, delivery: { mode: 'webhook', url } };
  await run(unsubscribe, stop, other);
  assert.ok(activeEvents(db, actor, a).includes(names[0]));
  await run(unsubscribe, stop);
  for (const room_id of [a, b]) await user('send', { room_id, mentions: [actor], text: 'notify' });
  await service.deliver();
  assert.deepEqual(fake.calls.map(c => c.data.room_id), [b]);
  const result = await settings({ action: 'subscribe', events: [names[1]], manual: false });
  assert.equal(result.ticket, undefined);
  assert.deepEqual(activeEvents(db, actor), []);
  await assert.rejects(run(subscribe, second), invalid);
  t.mock.method(dns, 'lookup', async () => {
    revokeEventTickets(db, actor);
    return [{ address: '8.8.8.8', family: 4 }];
  });
  await assert.rejects(run(subscribe, params()));
  assert.deepEqual(activeEvents(db, actor), []);
});

test('a wake test cannot expose its message or notification before the test record commits', async t => {
  const { db, room, run, view, service, fake } = await fixture(t);
  await run(subscribe, params());
  db.exec(`CREATE TEMP TRIGGER fail_test BEFORE INSERT ON work_event_tests
    BEGIN SELECT RAISE(ABORT,'test storage unavailable'); END`);
  await assert.rejects(view({ action: 'test' }), /test storage unavailable/);
  await service.deliver();
  assert.equal(fake.calls.length, 0);
  assert.equal(db.prepare('SELECT count(*) n FROM messages WHERE room_id=?').get(room).n, 0);
});

test('durable sanitized delivery distinguishes HTTP acknowledgement, read, reply and verified code', async t => {
  const { db, actor, room, user, fake, service, reply, view } = await fixture(t);
  const p = params();
  p.arguments.ticket = issueEventTicket(db, actor).ticket;
  await service.request(subscribe, p);
  assert.equal((await view())?.can_test, true);
  const { test: wake } = await view({ action: 'test' });
  assert.equal(wake.status, 'pending');
  assert.equal(wake.expires_at, fake.now + 120000);
  const { text } = db.prepare('SELECT text FROM messages WHERE id=?').get(wake.message_id);
  const code = text.match(/[0-9a-f]{12}$/)?.[0];
  assert.ok(code);
  fake.status = 503;
  await service.deliver();
  const error = (await view()).logs[0];
  assert.equal(error.http_status, 503);
  assert.equal(error.error, 'http');
  assert.equal(error.retry_at, fake.now + 2000);
  assert.equal(error.ack_at, null);
  fake.now += 2000;
  fake.status = 202;
  await new WorkEvents(db, 'access').deliver();
  pruneNotifications(db);
  const ack = (await view()).logs[0];
  assert.equal(ack.http_status, 202);
  assert.equal(ack.ack_at, fake.now);
  assert.equal(ack.attempts, 2);
  assert.equal(ack.read_at, null);
  assert.equal(ack.reply_at, null);
  assert.equal(ack.error, null);
  const { recordEventRead } = await import('../dist/work-events-monitor.js');
  fake.now += 100;
  recordEventRead(db, 'another', [wake.message_id]);
  assert.equal((await view()).logs[0].read_at, null);
  recordEventRead(db, actor, [wake.message_id]);
  const read = fake.now;
  fake.now++;
  recordEventRead(db, actor, [wake.message_id]);
  assert.equal((await view()).logs[0].read_at, read);
  await reply(wake.message_id, 'wrong ' + code, false);
  assert.equal((await view()).test.status, 'pending');
  assert.equal((await view()).logs[0].reply_at, fake.now);
  const other = await user('send', { room_id: room, text: 'unrelated' });
  await reply(other.message_id, code);
  assert.equal((await view()).test.status, 'pending');
  fake.now = wake.expires_at - 1;
  await reply(wake.message_id, code);
  assert.equal((await view()).test.passed_at, fake.now);
  fake.now++;
  assert.equal((await view()).test.status, 'passed');
  const second = (await view({ action: 'test' })).test;
  const code2 = db.prepare('SELECT text FROM messages WHERE id=?').get(second.message_id).text.slice(-12);
  assert.notEqual(code, code2);
  fake.now = second.expires_at;
  await reply(second.message_id, code2);
  assert.equal((await view()).test.status, 'timeout');
  assert.equal((await view()).logs[0].read_at, null, 'a reply or state acknowledgement alone is not a retrieval');
  for (const secret of [code, code2, p.delivery.secret, url, p.arguments.ticket, 'unrelated']) {
    assert.ok(!JSON.stringify(await view()).includes(secret));
    assert.ok(!JSON.stringify(fake.calls).includes(secret));
  }
});

test('live guard blocks subscription changes without blocking discovery', async t => {
  const { actor, db } = await fixture(t);
  let permitted = false;
  const handlers = {}, events = openWorkEvents('access');
  try {
    events.register({ server: { registerCapabilities() {}, setRequestHandler(name, _, fn) { handlers[name] = fn; } } },
      new AbortController().signal, actor, () => permitted);
    assert.ok((await handlers['events/list']({})).events.length);
    const input = params();
    await assert.rejects(handlers[subscribe](input), invalid);
    permitted = true;
    await handlers[subscribe](input);
    permitted = false;
    const stop = { ...input, delivery: { mode: 'webhook', url } };
    await assert.rejects(handlers[unsubscribe](stop), invalid);
    assert.deepEqual(activeEvents(db, actor), [input.name]);
    permitted = true;
    await handlers[unsubscribe](stop);
    assert.deepEqual(activeEvents(db, actor), []);
    t.mock.method(dns, 'lookup', async () => {
      permitted = false;
      return [{ address: '8.8.8.8', family: 4 }];
    });
    await assert.rejects(handlers[subscribe](input));
    assert.deepEqual(activeEvents(db, actor), []);
  } finally { events.close(); }
});

test('terminal 410 remains visible after pruning without a false ACK', async t => {
  const { db, actor, service, fake, room, user, view } = await fixture(t);
  const p = params();
  p.arguments.ticket = issueEventTicket(db, actor).ticket;
  await service.request(subscribe, p);
  await user('send', { room_id: room, text: 'private' });
  fake.status = 410;
  await service.deliver();
  pruneNotifications(db);
  assert.equal((await view())?.logs[0].http_status, 410);
  const row = (await view()).logs[0];
  assert.equal(row.ack_at, null);
  assert.equal(row.error, 'http');
  assert.equal(row.retry_at, null);
  assert.deepEqual(activeEvents(db, actor), []);
});

test('manual dashboard tickets cannot be expanded by a later preference change', async t => {
  const { settings, service } = await fixture(t);
  const { ticket } = await settings({ action: 'subscribe', events: [names[0]] });
  await settings({ action: 'subscribe', events: names, manual: false });
  const input = params();
  input.arguments.ticket = ticket;
  await assert.rejects(service.request(subscribe, input), invalid);
  await service.request(subscribe, { ...input, name: names[0] });
});

test('existing queued notifications survive an upgrade and log DNS errors without leaking details', async t => {
  const { db, room, user, run, service, fake, view } = await fixture(t);
  await run(subscribe, params());
  const { message_id } = await user('send', { room_id: room, text: 'previous version' });
  db.exec('DELETE FROM work_event_logs');
  t.mock.method(dns, 'lookup', async () => { throw new Error('private dns detail'); });
  await service.deliver();
  const failed = (await view()).logs[0];
  assert.equal(failed?.message_id, message_id);
  assert.equal(failed.error, 'dns_failed');
  assert.equal(failed.sent_at, null);
  assert.equal(failed.http_status, null);
  assert.equal(failed.retry_at, fake.now + 2000);
  assert.ok(!JSON.stringify(await view()).includes('private dns detail'));
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  fake.now += 2000;
  await service.deliver();
  const ok = (await view()).logs[0];
  assert.equal(ok.sent_at, fake.now);
  assert.equal(ok.ack_at, fake.now);
  assert.equal(ok.attempts, 2);
  assert.equal(ok.error, null);
  db.prepare('DELETE FROM messages WHERE id=?').run(message_id);
  assert.deepEqual((await view()).logs, []);
});

test('accepted but unread events get two bounded reminders across refresh and restart',async t=>{
  const {service,run,room,user,db,fake,view,actor}=await fixture(t);
  const p=params();
  await run(subscribe,p);
  const {message_id}=await user('send',{room_id:room,text:'missed'});
  await service.deliver();
  pruneNotifications(db);
  fake.now+=179999;
  await service.deliver();
  assert.equal(fake.calls.length,1);
  fake.now++;
  await new WorkEvents(db,'access').deliver();
  assert.equal(fake.calls.length,2);
  assert.notEqual(fake.calls[0].eventId,fake.calls[1].eventId);
  fake.now+=420000;
  await run(subscribe,p);
  await service.deliver();
  fake.now+=20000;
  await service.deliver();
  assert.deepEqual(fake.calls.map(c=>c.data.message_id),Array(3).fill(message_id));
  assert.equal((await view()).logs[0].reminders,2);
  db.prepare('INSERT INTO work_reads(msg,actor,read_at) VALUES(?,?,?)').run(message_id,actor,fake.now);
  fake.now+=600000;
  await run(subscribe,p);
  await service.deliver();
  assert.equal(fake.calls.length,4,'one reminder after late retrieval');
  fake.now+=600000;
  await run(subscribe,p);
  await service.deliver();
  assert.equal(fake.calls.length,4);
});

test('recover only subscription gaps, skip muted groups and user pauses',async t=>{
  const {service,run,user,db,actor,fake,settings,room}=await fixture(t);
  const p=params();
  await user('send',{room_id:room,text:'old'});
  await run(subscribe,p);
  fake.now+=250000;
  await service.deliver();
  const {message_id}=await user('send',{room_id:room,text:'gap'});
  pruneNotifications(db);
  await run(subscribe,p);
  await service.deliver();
  assert.deepEqual(fake.calls.map(c=>c.data.message_id),[message_id]);
  await settings({action:'pause',paused:true});
  await user('send',{room_id:room,text:'paused'});
  await settings({action:'pause',paused:false});
  const {room_id}=await user('room',{name:'group',members:[actor]});
  await run(subscribe,params(names[0]));
  await settings({action:'mute_room',room_id,muted:true});
  await user('send',{room_id,text:'silent',mentions:[actor]});
  await settings({action:'mute_room',room_id,muted:false});
  fake.now+=20000;
  await service.deliver();
  assert.equal(fake.calls.length,1);
  assert.deepEqual(db.prepare('SELECT DISTINCT msg FROM work_event_logs').all().map(r=>r.msg),[message_id]);
});

test('manual reminders use original id and never revive a completed or muted delivery',async t=>{
  const {service,run,user,fake,room,settings,reply,view}=await fixture(t);
  await run(subscribe,params());
  const {message_id}=await user('send',{room_id:room,text:'waiting'});
  await service.deliver();
  fake.now+=60001;
  assert.equal((await view()).logs[0].status,'delayed');
  assert.equal((await user('snapshot')).messages.find(m=>m.id===message_id).receipts[0].status,'delayed');
  await settings({action:'remind',message_id});
  await service.deliver();
  assert.deepEqual(fake.calls.map(c=>c.data.message_id),[message_id,message_id]);
  await reply(message_id,'done');
  await assert.rejects(settings({action:'remind',message_id}));
  assert.equal((await view()).logs[0].status,'replied');
});

test('accepted group events without retrieval time out even with an HTTP 200',async t=>{
  const {db,actor,run,user,service,fake,view}=await fixture(t);
  const kind='work.message_created';
  db.prepare('INSERT INTO work_event_preferences VALUES(?,?)').run(actor,JSON.stringify([kind]));
  const {room_id}=await user('room',{name:'news',members:[actor]});
  await run(subscribe,params(kind));
  await user('send',{room_id,text:'news',mentions:[]});
  await service.deliver();
  fake.now+=1800001;
  const {logs,delayed}=await view();
  assert.equal(logs[0].http_status,200);
  assert.equal(logs[0].status,'failed');
  assert.equal(delayed,1);
});

test('resuming a paused subscription does not offer to remind discarded messages',async t=>{
  const {run,user,room,service,settings,view}=await fixture(t);
  await run(subscribe,params());
  await user('send',{room_id:room,text:'hi'});
  await service.deliver();
  assert.equal((await view()).logs[0].can_remind,true);
  await settings({action:'pause',paused:true});
  await settings({action:'pause',paused:false});
  assert.equal((await view()).logs[0].can_remind,false);
});
test('committed messages wake the local dispatcher without waiting for the fallback poll',async t=>{
  const {room,user}=await fixture(t);
  const dispatch=t.mock.method(WorkEvents.prototype,'deliver',async()=>{});
  const events=openWorkEvents('access');
  try{
    await user('send',{room_id:room,text:'hello'});
    await new Promise(r=>setTimeout(r,20));
    assert.equal(dispatch.mock.callCount(),1);
  }finally{events.close()}
});

test('interrupted discussion turns cannot trigger initial webhooks or delayed reminders',async t=>{
  const {actor,other,db,run,user,service,fake}=await fixture(t);
  db.exec('UPDATE work_preferences SET max_chain=5');
  const members=[actor,other];
  const {room_id}=await user('room',{name:'ideas',members});
  const send=mentions=>user('send',{room_id,discussion:true,mentions,text:'Topic'});
  await run(subscribe,params(names[0]));
  await send(members);
  await send([...members].reverse());
  await service.deliver();
  assert.equal(fake.calls.length,0);
  const current=await send(members);
  await service.deliver();
  assert.deepEqual(fake.calls.map(c=>c.data.message_id),[current.message_id]);
  await send([...members].reverse());
  fake.now+=90000;
  await service.deliver();
  assert.equal(fake.calls.length,1);
});

test('timing distinguishes a failed webhook retry and delayed 2xx from any actual pickup',async t=>{
  const before=process.env.UNION_MCP_WORK_TIMING;
  process.env.UNION_MCP_WORK_TIMING='1';
  t.after(()=>{if(before===undefined)delete process.env.UNION_MCP_WORK_TIMING;else process.env.UNION_MCP_WORK_TIMING=before});
  const {timingReport}=await import('../dist/work-timing.js');
  const {run,service,user,room,fake,db,actor}=await fixture(t);
  await run(subscribe,params());
  const now=fake.now;
  await user('send',{room_id:room,text:'private'});
  fake.latency=125;
  fake.status=503;
  await service.deliver();
  fake.status=200;
  fake.now+=2500;
  await new WorkEvents(db,'access').deliver();
  const [info]=timingReport(db,actor).deliveries;
  assert.equal(info.notify_sent,now);
  assert.equal(info.notify_accepted,now+2750);
  assert.equal(info.retrieved,null);
  assert.equal(info.acknowledged,null);
  assert.equal(info.replied,null);
  assert.deepEqual(info.attempts.map(a=>[a.transport,a.http_status,a.finished-a.sent]),[['webhook',503,125],['webhook',200,125]]);
  assert.equal(fake.calls.length,2);
});
