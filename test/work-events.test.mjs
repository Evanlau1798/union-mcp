import {confirmEventClient} from './work-event-fixture.mjs';
import './enable-work.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHmac, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { once, EventEmitter } from 'node:events';
import { createServer } from 'node:net';
import { Readable } from 'node:stream';
import https from 'node:https';
import dns from 'node:dns/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { workSettings } from '../dist/dashboard-work-settings.js';
import { serveHttp } from '../dist/http-server.js';
import { WorkStore } from '../dist/work-store.js';
import { UnionHost } from '../dist/host.js';
import { fileURLToPath } from 'node:url';

const names = ['work.mentioned', 'work.direct_message', 'work.task_assigned', 'work.steer',
  'work.message_created', 'work.task_completed'];
const secret = () => 'whsec_' + randomBytes(32).toString('base64');
const url = 'https://receiver.example.invalid/hook?callback=private';
const local = globalThis.fetch;
const params = (ticket, name = names[1]) => ({
  name, arguments: { ticket }, delivery: { mode: 'webhook', url, secret: secret() }, cursor: null,
});

async function endpoint(t, configured, host = {}) {
  const previous = process.env.UNION_MCP_WORK_DB;
  if (configured) process.env.UNION_MCP_WORK_DB = configured === true ? ':memory:' : configured;
  else delete process.env.UNION_MCP_WORK_DB;
  const restore = () => {
    if (previous === undefined) delete process.env.UNION_MCP_WORK_DB;
    else process.env.UNION_MCP_WORK_DB = previous;
  };
  t.after(restore);
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const config = { issuer: 'https://fixture.cloudflareaccess.com', public_url: 'https://union.example.invalid',
    audience: 'test', allowed_email: 'owner@example.invalid', port };
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = { ...publicKey.export({ format: 'jwk' }), kid: 'test' };
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = encode({ alg: 'RS256', kid: key.kid }) + '.' + encode({ iss: config.issuer, aud: config.audience,
    email: config.allowed_email, exp: Math.floor(Date.now() / 1000) + 60 });
  const token = body + '.' + sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url');
  t.mock.method(globalThis, 'fetch', async dest => {
    assert.equal(dest, config.issuer + '/cdn-cgi/access/certs');
    return Response.json({ keys: [key] });
  });
  const http = await serveHttp(host, config);
  t.after(() => http.close());
  const call = async (method, args = {}, auth = token, signal) => {
    const res = await local('http://127.0.0.1:' + port + '/mcp', {
      method: 'POST', signal, headers: { 'Cf-Access-Jwt-Assertion': auth, 'content-type': 'application/json',
        accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: args }),
    });
    return res.status === 403 ? 403 : res.json();
  };
  return Object.assign(call, { close: async () => { await http.close(); restore(); } });
}

test('HTTP disconnect cancels a paired inbox wait without consuming later deliveries', {timeout:7000}, async t=>{
  const cwd=mkdtempSync(join(tmpdir(),'work-poll-')), db=join(cwd,'work.sqlite');
  const host=new UnionHost({harnessDirectory:fileURLToPath(new URL('../harness/',import.meta.url)),stateDirectory:join(cwd,'state')});
  const store=new WorkStore(db);
  let call;
  try {
    const user=(action,input)=>store.call('user',{action,...input,operation_id:randomUUID()});
    const {agent_id,token:work_token}=await user('pair',{name:'waiting'});
    const {room_id}=await user('room',{peer_id:agent_id});
    const {promise:entered,resolve:start}=Promise.withResolvers(), done=Promise.withResolvers();
    call=await endpoint(t,db,{async call(name,args,options){
      try {return await host.call(name,args,options)}
      catch(error){done.resolve(error.code);throw error}
    }});
    const {context_id}=await host.call('context',{action:'open',mode:'work',work_token,cwd,task:'wait'});
    const pending=WorkStore.prototype.pending;
    t.mock.method(WorkStore.prototype,'pending',function(...args){start();return pending.apply(this,args)});
    const controller=new AbortController(), args={context_id,action:'wait',after:0,wait_ms:300000};
    const request=call('tools/call',{name:'inbox',arguments:args},undefined,controller.signal);
    await entered;
    controller.abort();
    await assert.rejects(request,{name:'AbortError'});
    assert.equal(await done.promise,'WORK_CANCELLED');
    const {message_id}=await user('send',{room_id,text:'after disconnect'});
    assert.equal((await host.call('inbox',{...args,wait_ms:0})).cursor,message_id);
    assert.equal(store.hint(agent_id),1);
  } finally {
    await call?.close();await host.shutdown();store.close();
    rmSync(cwd,{recursive:true,force:true,maxRetries:5});
  }
});

for (const enabled of [false, true]) test('HTTP discovery, configured Work = ' + enabled, async t => {
  const call = await endpoint(t, enabled);
  assert.equal(await call('events/list', {}, 'invalid'), 403);
  const init = await call('initialize', { protocolVersion: '2025-03-26', capabilities: {},
    clientInfo: { name: 'test', version: '1' } });
  assert.ok(init.result.capabilities.tools);
  assert.deepEqual(init.result.capabilities.events, enabled ? {} : undefined);
  const reply = await call('events/list');
  if (!enabled) return assert.equal(reply.error.code, -32601);
  assert.deepEqual(reply.result.events.map(e => e.name), names);
  for (const event of reply.result.events) {
    assert.deepEqual(event.delivery, ['webhook']);
    assert.deepEqual(event.inputSchema.required, ['ticket']);
    assert.deepEqual(Object.keys(event.payloadSchema.properties).sort(), ['message_id', 'room_id']);
  }
  const invalid = params('uw_' + 'a'.repeat(64));
  for (const method of ['events/subscribe', 'events/unsubscribe']) {
    const error = (await call(method, invalid)).error;
    assert.equal(error.code, -32602);
    for (const field of [invalid.arguments.ticket, invalid.delivery.secret, url])
      assert.ok(!JSON.stringify(error).includes(field));
  }
});

test('concurrent copies of a subscribe share one verification and one resulting subscription', async t => {
  const { subscribe, issue, fake, active, db, events } = await setup(t);
  const p = params(issue().ticket);
  const replies = await Promise.all([subscribe(p), subscribe(p)]);
  assert.deepEqual(replies[0], replies[1]);
  assert.equal(fake.calls.length, 1);
  assert.deepEqual(active(), [p.name]);
  const other = new events.WorkEvents(db, 'another owner');
  await assert.rejects(other.request('events/subscribe', { ...p, name: names[0] }), { code: -32602 });
});

test('no events are sent past expiry or after removing a preference and opting back in', async t => {
  const { db, actor, room, subscribe, issue, fake, user, handler } = await setup(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  await subscribe({ ...params(issue().ticket), ttlMs: 1000 });
  await user({ action: 'send', room_id: room, text: 'Pending when expired' });
  now += 1000;
  await handler.deliver();
  assert.equal(fake.calls.length, 1);
  await subscribe(params(issue().ticket));
  db.prepare("INSERT INTO work_event_preferences VALUES(?,'[]')").run(actor);
  await user({ action: 'send', room_id: room, text: 'While disabled' });
  db.prepare('UPDATE work_event_preferences SET events=? WHERE actor=?').run(JSON.stringify(names), actor);
  await handler.deliver();
  assert.equal(fake.calls.length, 2);
});

function transport(t) {
  const fake = { calls: [], status: 204, addresses: ['8.8.8.8'] };
  t.mock.method(dns, 'lookup', async () => fake.addresses.map(address => ({ address, family: address.includes(':') ? 6 : 4 })));
  t.mock.method(https, 'request', (options, respond) => {
    const req = new EventEmitter();
    req.end = bytes => {
      const body = JSON.parse(bytes);
      fake.calls.push({ options, body, bytes, sent: Date.now() });
      const verify = body.type === 'verification';
      const res = Readable.from([Buffer.from(JSON.stringify({ challenge: fake.echo ?? body.challenge }))]);
      res.statusCode = verify ? (fake.verifyStatus ?? 200) : fake.status;
      respond(res);
    };
    return req;
  });
  return fake;
}

async function setup(t) {
  const store = new WorkStore(':memory:');
  t.after(() => store.close());
  const { db } = store;
  const user = input => store.call('user', { ...input, operation_id: randomUUID() });
  const { agent_id: actor } = await user({ action: 'pair', name: 'Synthetic' });
  confirmEventClient(db,actor);
  const { room_id: room } = await user({ action: 'room', peer_id: actor });
  const fake = transport(t);
  const events = await import('../dist/work-events.js');
  const handler = new events.WorkEvents(db, 'test');
  const issue = () => events.issueEventTicket(db, actor);
  const subscribe = p => handler.request('events/subscribe', p);
  const active = roomId => events.activeEvents(db, actor, roomId);
  return { db, handler, fake, events, actor, room, user, active, issue, subscribe };
}

function signed({ options, bytes, body, sent }, id, keys) {
  assert.equal(options.method, 'POST');
  assert.equal(options.hostname, '8.8.8.8');
  assert.equal(options.servername, new URL(url).hostname);
  assert.equal(options.path, '/hook?callback=private');
  assert.equal(options.agent, false);
  const h = options.headers;
  assert.equal(h['X-MCP-Subscription-Id'], id);
  assert.equal(h['webhook-timestamp'], String(Math.floor(sent / 1000)));
  assert.ok(h['webhook-id']);
  if (body.eventId) assert.equal(h['webhook-id'], body.eventId);
  const input = h['webhook-id'] + '.' + h['webhook-timestamp'] + '.';
  assert.deepEqual(h['webhook-signature'].split(' ').sort(), keys.map(k =>
    'v1,' + createHmac('sha256', Buffer.from(k.slice(6), 'base64')).update(input).update(bytes).digest('base64')).sort());
}

test('real user DM routes once, with opaque pairing, signed verification and encrypted persistent callback', async t => {
  const { db, fake, events, actor, room, user, active, issue, subscribe } = await setup(t);
  const send = () => user({ action: 'send', room_id: room, text: '測試通知' });
  await send();
  const { ticket } = issue();
  const p = params(ticket);
  p.arguments.room_id = room;
  const sub = await subscribe(p);
  assert.equal(sub.cursor, null);
  assert.equal(sub.truncated, false);
  assert.ok(Date.parse(sub.refreshBefore) > Date.now());
  assert.equal(fake.calls[0].body.type, 'verification');
  signed(fake.calls[0], sub.id, [p.delivery.secret]);
  assert.equal((await subscribe({ ...p, arguments: { room_id: room, ticket } })).id, sub.id);
  assert.deepEqual(active(room), [p.name]);
  assert.deepEqual(active('other'), []);
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'work_event%'").all();
  for (const { name } of rows) {
    const raw = JSON.stringify(db.prepare('SELECT * FROM ' + name).all());
    for (const field of [ticket, url, p.delivery.secret]) assert.ok(!raw.includes(field));
  }
  const { message_id } = await send();
  const restarted = new events.WorkEvents(db, 'test');
  await restarted.deliver();
  await restarted.deliver();
  assert.equal(fake.calls.length, 2);
  const event = fake.calls[1];
  signed(event, sub.id, [p.delivery.secret]);
  assert.deepEqual(event.body.data, { message_id, room_id: room });
  assert.equal(event.body.name, p.name);
  assert.equal(event.body.cursor, null);
  assert.equal(Date.parse(event.body.timestamp), db.prepare('SELECT created FROM work_notifications WHERE msg=?').get(message_id).created);
  assert.ok(!JSON.stringify(event.body).includes('測試通知'));
  assert.deepEqual(events.activeEvents(db, actor), [p.name]);
});

test('short-lived tickets, membership and preferences gate verification and active state', async t => {
  const { db, actor, fake, active, events, issue, subscribe, user, room } = await setup(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const ticket = issue();
  const p = params(ticket.ticket);
  assert.equal(ticket.expires_at, now + 300000);
  const denied = { code: -32602 };
  assert.throws(() => events.issueEventTicket(db, 'user'));
  assert.throws(() => events.issueEventTicket(db, 'codex'));
  for (const bad of [
    { name: 'other' }, { name: names[3] }, { arguments: { ...p.arguments, room_id: 'other' } },
    { arguments: { ...p.arguments, token: 'forbidden' } }, { token: 'forbidden' },
    { ttlMs: -1 }, { delivery: { ...p.delivery, mode: 'stream' } },
    ...[23, 65].map(n => ({ delivery: { ...p.delivery, secret: 'whsec_' + Buffer.alloc(n).toString('base64') } })),
    { delivery: { ...p.delivery, secret: p.delivery.secret + '!' } },
  ]) await assert.rejects(subscribe({ ...p, ...bad }), denied);
  now = ticket.expires_at;
  await assert.rejects(subscribe(p), denied);
  assert.equal(fake.calls.length, 0);
  const opt = val => db.prepare('INSERT OR REPLACE INTO work_event_preferences(actor,events) VALUES(?,?)').run(actor, val);
  opt('invalid');
  const other = params(issue().ticket, names[3]);
  await assert.rejects(subscribe(other), denied);
  opt(JSON.stringify([names[3]]));
  await subscribe(other);
  assert.deepEqual(active(room), [names[3]]);
  opt('[]');
  assert.deepEqual(active(), []);
  await assert.rejects(subscribe(other), denied);
  opt(JSON.stringify(names));
  assert.deepEqual(active(), [], 'restoring a preference cannot revive a revoked callback');
  const before = issue();
  await user({ action: 'rotate', agent_id: actor });
  await assert.rejects(subscribe(params(before.ticket)), denied);
  assert.deepEqual(active(), []);
});

test('callback validation blocks unsafe URLs, mixed DNS, redirects and bad challenges before activation', async t => {
  const { fake, active, issue, subscribe } = await setup(t);
  const p = params(issue().ticket);
  const error = { code: -32015 };
  for (const dest of ['http://receiver.example.invalid', 'https://user@receiver.example.invalid',
    url + '#', 'https://127.1/', 'https://[::ffff:127.0.0.1]/', 'https://[::1]/', 'https://localhost/']) {
    await assert.rejects(subscribe({ ...p, delivery: { ...p.delivery, url: dest } }), error);
  }
  for (const address of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '100.64.1.1', '192.168.1.1', '192.0.2.1',
    '224.0.0.1', '::1', '::ffff:10.0.0.1', 'fe80::1', 'fc00::1', '2001:db8::1', '2002:7f00:1::', '3fff::1']) {
    fake.addresses = ['8.8.8.8', address];
    await assert.rejects(subscribe(p), error);
  }
  assert.equal(fake.calls.length, 0);
  fake.addresses = ['8.8.8.8'];
  fake.verifyStatus = 302;
  await assert.rejects(subscribe(p), error);
  fake.verifyStatus = 200;
  fake.echo = 'wrong';
  await assert.rejects(subscribe(p), { code: -32015, data: { reason: 'challenge_failed' } });
  assert.equal(fake.calls.length, 2);
  assert.notEqual(fake.calls[0].body.challenge, fake.calls[1].body.challenge);
  assert.deepEqual(active(), []);
});

test('refresh is bound to identity after ticket expiry, unsubscribe is idempotent, expiry and revoke are final', async t => {
  const { db, actor, active, issue, subscribe, handler, events } = await setup(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const p = params(issue().ticket);
  const first = await subscribe(p);
  now += 310000;
  const refresh = await subscribe({ ...p, ttlMs: 60000 });
  assert.equal(first.id, refresh.id);
  assert.equal(Date.parse(refresh.refreshBefore), now + 60000);
  const denied = { code: -32602 };
  await assert.rejects(subscribe({ ...p, name: names[0] }), denied);
  await assert.rejects(subscribe({ ...p, delivery: { ...p.delivery, url: url + 'other' } }), denied);
  const other = new events.WorkEvents(db, 'another owner');
  await assert.rejects(other.request('events/subscribe', p), denied);
  const stop = { name: p.name, arguments: p.arguments, delivery: { mode: 'webhook', url } };
  await other.request('events/unsubscribe', stop);
  assert.deepEqual(active(), [p.name]);
  now += 60000;
  assert.deepEqual(active(), []);
  await assert.rejects(subscribe(p), denied);
  const second = params(issue().ticket);
  await subscribe(second);
  stop.arguments = second.arguments;
  for (let i = 0; i < 2; i++) assert.deepEqual(await handler.request('events/unsubscribe', stop), {});
  assert.deepEqual(active(), []);
  await assert.rejects(subscribe(second), denied);
  const third = params(issue().ticket);
  await subscribe(third);
  events.revokeEventTickets(db, actor);
  assert.deepEqual(active(), []);
  await assert.rejects(subscribe(third), denied);
});

test('delivery retries survive restart, retain identity, sign with rotated keys and stop on 413 or 410', async t => {
  const { db, fake, events, room, user, active, issue, subscribe, handler } = await setup(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const p = params(issue().ticket);
  const { id } = await subscribe(p);
  const next = { ...p, delivery: { ...p.delivery, secret: secret() } };
  assert.equal((await subscribe(next)).id, id);
  const send = () => user({ action: 'send', room_id: room, text: 'Test' });
  await send();
  const again = new events.WorkEvents(db, 'test');
  fake.status = 503;
  await Promise.all([handler.deliver(), again.deliver()]);
  const calls = () => fake.calls.filter(c => c.body.eventId);
  assert.equal(calls().length, 1);
  signed(calls()[0], id, [next.delivery.secret, p.delivery.secret]);
  events.pruneNotifications(db);
  await again.deliver();
  assert.equal(calls().length, 1);
  now += 10000;
  fake.status = 413;
  await again.deliver();
  assert.equal(calls().length, 2);
  assert.deepEqual(calls()[0].body, calls()[1].body);
  assert.notEqual(calls()[0].options.headers['webhook-signature'], calls()[1].options.headers['webhook-signature']);
  now += 305000;
  await handler.deliver();
  assert.equal(calls().length, 2);
  await send();
  fake.status = 410;
  await handler.deliver();
  signed(calls()[2], id, [next.delivery.secret]);
  assert.deepEqual(active(), []);
  await send();
  await handler.deliver();
  assert.equal(calls().length, 3);
});

test('a room filter cannot cross groups and bounded backoff eventually releases later messages', async t => {
  const { actor, fake, handler, user, subscribe, issue } = await setup(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const group = async name => (await user({ action: 'room', members: [actor], name })).room_id;
  const room = await group('Watch');
  const p = params(issue().ticket, names[0]);
  p.arguments.room_id = room;
  await subscribe(p);
  const send = room_id => user({ action: 'send', room_id, mentions: [actor], text: 'Test' });
  await send(await group('Ignore'));
  const first = await send(room);
  const second = await send(room);
  fake.status = 429;
  for (let attempt = 0; attempt < 6; attempt++) {
    await handler.deliver();
    assert.equal(fake.calls.length, attempt + 2);
    assert.equal(fake.calls.at(-1).body.data.message_id, first.message_id);
    if (attempt < 5) {
      now += 2000 * 2 ** attempt - 1;
      await handler.deliver();
      assert.equal(fake.calls.length, attempt + 2);
      now++;
    }
  }
  fake.status = 204;
  await handler.deliver();
  assert.equal(fake.calls.at(-1).body.data.message_id, second.message_id);
  await user({ action: 'archive_agent', agent_id: actor, archived: true });
  await user({ action: 'archive_agent', agent_id: actor, archived: false });
  await assert.rejects(subscribe(p), { code: -32602 });
});

test('delivery rechecks live DNS, owner, membership and revocation during lookup', async t => {
  const { db, fake, actor, events, room, user, issue, subscribe, handler } = await setup(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const send = () => user({ action: 'send', room_id: room, text: 'Test' });
  await subscribe(params(issue().ticket));
  await send();
  await new events.WorkEvents(db, 'other').deliver();
  fake.addresses = ['127.0.0.1'];
  await handler.deliver();
  fake.addresses = ['8.8.8.8'];
  now += 10000;
  db.prepare('DELETE FROM members WHERE actor=? AND room=?').run(actor, room);
  await handler.deliver();
  db.prepare('INSERT INTO members(actor, room) VALUES(?,?)').run(actor, room);
  await handler.deliver();
  assert.equal(fake.calls.length, 1);
  await send();
  t.mock.method(dns, 'lookup', async () => {
    events.revokeEventTickets(db, actor);
    return [{ address: '8.8.8.8', family: 4 }];
  });
  await handler.deliver();
  assert.equal(fake.calls.length, 1);
  assert.deepEqual(events.activeEvents(db, actor), []);
});

test('one dashboard ticket pairs the selected events over authenticated HTTP and the test button routes a DM', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'union-events-'));
  const file = join(dir, 'work.sqlite');
  const store = new WorkStore(file);
  const fake = transport(t);
  let call;
  try {
    const { agent_id } = await store.call('user', { action: 'pair', name: 'Test', operation_id: randomUUID() });
    confirmEventClient(store.db,agent_id);
    const settings = async data => {
      let result;
      const req = Object.assign(Readable.from([JSON.stringify({ agent_id, ...data })]), { method: 'POST' });
      await workSettings(store, '/api/work/events', req, {
        writeHead: status => assert.equal(status, 200), end: json => { result = JSON.parse(json); },
      }, true, () => true);
      return result;
    };
    const { ticket } = await settings({ action: 'subscribe', events: names.slice(0, 2) });
    await assert.rejects(settings({ action: 'test' }));
    call = await endpoint(t, file);
    const p = params(ticket);
    const bad = await call('events/subscribe', { ...p, delivery: { ...p.delivery, url: 'https://127.0.0.1/' } });
    assert.equal(bad.error.code, -32015);
    assert.equal(bad.error.data.reason, 'invalid_url');
    const sub = await call('events/subscribe', p);
    assert.ok(sub.result?.id, JSON.stringify(sub.error));
    const mention = await call('events/subscribe', { ...p, name: names[0] });
    assert.ok(mention.result?.id, JSON.stringify(mention.error));
    assert.notEqual(sub.result.id, mention.result.id);
    assert.equal(fake.calls.length, 1);
    assert.equal((await call('events/subscribe', { ...p, name: names[2] })).error.code, -32602);
    await call.close();
    call = await endpoint(t, file);
    await settings({ action: 'test' });
    for (let i = 0; i < 100 && fake.calls.length < 2; i++) await delay(100);
    assert.equal(fake.calls[1]?.body.name, names[1]);
    signed(fake.calls[1], sub.result.id, [p.delivery.secret]);
    const room_id=fake.calls[1].body.data.room_id;
    await store.call('user',{action:'edit_room',operation_id:randomUUID(),room_id,archived:true});
    const archived=await settings({action:'subscribe',events:names.slice(0,2)});
    assert.equal(archived.subscriptions[0].dm_archived,true);
    await assert.rejects(settings({action:'test'}));
    const stop = { name: p.name, arguments: p.arguments, delivery: { mode: 'webhook', url } };
    assert.deepEqual((await call('events/unsubscribe', stop)).result, {});
    await assert.rejects(settings({ action: 'test' }));
    await settings({ action: 'subscribe', events: [] });
  } finally {
    await call?.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test('cleared guidance is pruned before delivery without erasing conversation history',async t=>{
  const {db,events,actor,room,user,issue,subscribe}=await setup(t);
  db.prepare('INSERT INTO work_event_preferences VALUES(?,?)').run(actor,JSON.stringify(['work.steer']));
  await subscribe(params(issue().ticket,'work.steer'));
  const {task_id}=await user({action:'task',room_id:room,agent_id:actor,title:'test'});
  const {message_id}=await user({action:'steer',task_id,text:'old guidance'});
  const queued=()=>db.prepare('SELECT count(*) n FROM work_notifications WHERE msg=?').get(message_id).n;
  events.pruneNotifications(db);
  assert.equal(queued(),1);
  await user({action:'clear',task_id,message_id});
  events.pruneNotifications(db);
  assert.equal(queued(),0);
  assert.equal(db.prepare('SELECT state FROM messages WHERE id=?').get(message_id).state,'cancelled');
});
