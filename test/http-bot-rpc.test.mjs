import './enable-work.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { PROTOCOL_VERSION_META_KEY, CLIENT_CAPABILITIES_META_KEY } from '@modelcontextprotocol/client';
import { accessOwner, connectorProof } from '../dist/http-access.js';
import { serveHttp } from '../dist/http-server.js';
import { createHost } from '../dist/server-runtime.js';
import { WorkStore } from '../dist/work-store.js';
import { claimInbox, pairInbox } from './work-event-fixture.mjs';

const rpc = channel('union-mcp.bot-rpc');
const origin = 'https://union.invalid';

async function fixture(t, holdKeys = false, timing = true) {
  const root = mkdtempSync(join(process.cwd(), 'http-rpc-fixture-'));
  const previous = process.env;
  process.env = { ...previous, UNION_MCP_WORK_DB: join(root, 'work.sqlite'), UNION_MCP_WORK_ROOT: root,
    UNION_ANTIGRAVITY_ENABLED: '0', UNION_MCP_WORK_TIMING: timing ? '1' : '0' };
  const store = new WorkStore(process.env.UNION_MCP_WORK_DB);
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const config = { port, public_url: origin, issuer: 'https://synthetic.cloudflareaccess.com',
    audience: 'private-audience', allowed_email: 'private-account@example.invalid', state_directory: join(root, 'state') };
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const enc = object => Buffer.from(JSON.stringify(object)).toString('base64url');
  const jwt = client => {
    const body = enc({ alg: 'RS256', kid: 'fixture' }) + '.' + enc({ iss: config.issuer, aud: config.audience,
      email: config.allowed_email, exp: Date.now() / 1000 + 300, oauth: { client_id: client } });
    return body + '.' + sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url');
  };
  const keys = Promise.withResolvers(), keyRequested = Promise.withResolvers();
  const sendHttp = fetch;
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, config.issuer + '/cdn-cgi/access/certs');
    keyRequested.resolve();
    if (holdKeys) await keys.promise;
    return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'fixture' }] });
  });
  const user = (action, fields) => store.call('user', { action, operation_id: randomUUID(), ...fields });
  const makeBot = async (name, confirmed = true) => {
    const { agent_id: actor } = await user('pair', { name });
    const token = jwt(name), proof = connectorProof(token, config);
    const { room_id: room } = await user('room', { peer_id: actor });
    const link = (confirmed ? pairInbox : claimInbox)(store.db, actor, origin, proof, accessOwner(config));
    return { actor, room, token, url: link.url, id: link.id,
      send: async () => (await user('send', { room_id: room, text: 'private-message' })).message_id };
  };
  const first = await makeBot('private-client-a'), second = await makeBot('private-client-b');
  const pending = await makeBot('private-pending-client', false);
  const host = createHost({ stateDirectory: config.state_directory });
  const service = await serveHttp(host, config);
  const records = [], subscribe = record => records.push(record);
  rpc.subscribe(subscribe);
  t.after(async () => {
    rpc.unsubscribe(subscribe);
    keys.resolve();
    await service.close();
    await host.shutdown();
    store.close();
    process.env = previous;
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const raw = async (bot, method, params = {}, { token = bot.token, body, headers = {}, signal } = {}) => {
    const res = await sendHttp(bot.url.replace(origin, 'http://127.0.0.1:' + port), {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream',
        'cf-access-jwt-assertion': token, ...headers },
      body: body ?? JSON.stringify({ jsonrpc: '2.0', id: 'private-rpc-id', method, params }), signal });
    const text = await res.text();
    return { status: res.status, body: text && JSON.parse(text) };
  };
  const tool = async (bot, name, args) => (await raw(bot, 'tools/call', { name, arguments: args })).body.result;
  const open = (bot, args) => tool(bot, 'context', { action: 'open', task: 'private-task', ...args });
  return { first, second, pending, raw, tool, open, records, store, keys, keyRequested, subscribe, config };
}

function checkTimes(record, earliest = 0) {
  for (const key of ['arrived', 'access_verified', 'body_parsed', 'start', 'bot_verified', 'dispatched', 'responded', 'finished'])
    assert.ok(Number.isSafeInteger(record[key]), `${key} must be a local epoch timestamp`);
  assert.ok(record.arrived >= earliest);
  assert.ok(record.arrived <= record.access_verified && record.access_verified <= record.body_parsed);
  assert.ok(record.body_parsed <= record.start && record.start === record.bot_verified);
  assert.ok(record.start <= record.dispatched && record.dispatched <= record.responded && record.responded <= record.finished);
  assert.equal(record.ms, record.finished - record.start);
}

test('the HTTP clock includes slow identity verification before the existing start, without inferring a pickup from discovery', async t => {
  const f = await fixture(t, true);
  const msg = await f.first.send();
  const earliest = Date.now();
  const discover = f.raw(f.first, 'server/discover');
  await f.keyRequested.promise;
  await delay(40);
  const released = Date.now();
  assert.deepEqual(f.records, [], 'do not publish a completed observation before verification');
  f.keys.resolve();
  assert.equal((await discover).status, 200);
  const [trace] = f.records;
  checkTimes(trace, earliest);
  assert.ok(trace.arrived < released && trace.access_verified >= released);
  assert.equal(trace.actor, f.first.actor);
  assert.equal(trace.method, 'server/discover');
  assert.deepEqual(trace.pickups, []);
  const modern = await f.raw(f.first, 'tools/call', { name: 'context',
    arguments: { action: 'open', task: 'private-task', inbox_message_id: msg },
    _meta: { [PROTOCOL_VERSION_META_KEY]: '2026-07-28', [CLIENT_CAPABILITIES_META_KEY]: {} },
  }, { headers: { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/call', 'mcp-name': 'context' } });
  assert.equal(modern.status, 200);
  const result = modern.body.result;
  assert.equal(result.structuredContent.work.messages[0].id, msg);
  const pickup = f.records.at(-1);
  checkTimes(pickup, earliest);
  assert.equal(pickup.tool, 'context');
  assert.deepEqual(pickup.pickups.map(p => [p.msg, p.path]), [[msg, 'open']]);
  assert.ok(pickup.dispatched <= pickup.pickups[0].started && pickup.pickups[0].started <= pickup.pickups[0].retrieved);
  assert.ok(pickup.pickups[0].retrieved <= pickup.finished);
});

test('concurrent requests, waiting, repeated retrieval, empty and rejected requests have exact independent observations', async t => {
  const f = await fixture(t);
  const waiting = f.open(f.first, { inbox_after: 0, inbox_wait_ms: 5000 });
  const deadline = Date.now() + 3000;
  while (!f.store.db.prepare('SELECT 1 FROM work_waiting WHERE actor=?').get(f.first.actor)) {
    assert.ok(Date.now() < deadline, 'waiting did not reach the real inbox');
    await delay(10);
  }
  assert.equal((await f.raw(f.first, 'server/discover')).status, 200);
  const other = await f.second.send();
  const otherResult = await f.open(f.second, { inbox_message_id: other });
  assert.equal(otherResult.structuredContent.work.messages[0].id, other);
  const first = await f.first.send();
  const waited = await waiting;
  assert.equal(waited.structuredContent.work.messages[0].id, first);
  const [discovery, otherTrace, waitTrace] = f.records;
  assert.deepEqual(discovery.pickups, []);
  assert.deepEqual(otherTrace.pickups.map(p => p.msg), [other]);
  assert.equal(otherTrace.actor, f.second.actor);
  assert.deepEqual(waitTrace.pickups.map(p => [p.msg, p.path]), [[first, 'open_wait']]);
  assert.equal(waitTrace.actor, f.first.actor);
  assert.ok(waitTrace.arrived <= discovery.arrived && otherTrace.finished <= waitTrace.finished);
  checkTimes(waitTrace);
  const replay = await f.tool(f.first, 'inbox', { action: 'get', message_id: first, context_id: waited.structuredContent.context_id });
  assert.equal(replay.structuredContent.messages[0].id, first);
  assert.deepEqual(f.records.at(-1).pickups.map(p => [p.msg, p.path]), [[first, 'get']]);
  assert.equal(f.store.db.prepare('SELECT calls FROM work_pickups WHERE actor=? AND msg=?').get(f.first.actor, first).calls, 2);

  const empty = await f.open(f.first, { inbox_after: first });
  assert.deepEqual(empty.structuredContent.work.messages, []);
  assert.deepEqual(f.records.at(-1).pickups, []);
  const foreign = await f.open(f.first, { inbox_message_id: other });
  assert.deepEqual(foreign.structuredContent.work.messages, []);
  assert.deepEqual(f.records.at(-1).pickups, []);
  const invalid = await f.tool(f.first, 'inbox', { action: 'get', message_id: first, context_id: otherResult.structuredContent.context_id });
  assert.equal(invalid.isError, true);
  assert.deepEqual(f.records.at(-1).pickups, []);
  const reply = await f.tool(f.second, 'message', { action: 'send', context_id: otherResult.structuredContent.context_id,
    room_id: f.second.room, reply_to: other, ack_reply: true, text: 'private-reply', operation_id: randomUUID() });
  assert.ok(reply.structuredContent.message_id);
  assert.equal(f.records.at(-1).tool, 'message');
  assert.deepEqual(f.records.at(-1).pickups, []);
  assert.equal((await f.raw(f.first, 'tools/call', {}, { token: 'private-bad-token' })).status, 403);
  assert.equal(f.records.at(-1).status, 403);
  assert.equal(f.records.at(-1).access_verified, undefined);
  assert.equal(f.records.at(-1).dispatched, undefined);
  assert.deepEqual(f.records.at(-1).pickups, []);
  assert.equal((await f.raw(f.pending, 'tools/call', { name: 'context' })).status, 403);
  assert.equal(f.records.at(-1).status, 403);
  assert.equal(f.records.at(-1).dispatched, undefined);
  assert.deepEqual(f.records.at(-1).pickups, []);
  assert.equal((await f.raw(f.first, 'tools/call', {}, { body: 'private-malformed-body' })).status, 400);
  assert.equal(f.records.at(-1).status, 400);
  assert.deepEqual(f.records.at(-1).pickups, []);
  await f.raw(f.first, 'private-unknown-method');
  await f.raw(f.first, 'tools/call', { name: 'private-unknown-tool' });
  const observed = JSON.stringify(f.records);
  for (const value of ['private-', f.first.id, f.second.id, f.pending.id, f.first.room, f.second.room,
    f.first.token, f.second.token, f.config.public_url, f.config.allowed_email])
    assert.ok(!observed.includes(value), `private value leaked: ${value.slice(0, 12)}`);
  assert.equal(f.records.at(-2).method, undefined);
  assert.equal(f.records.at(-1).tool, undefined);
});

test('the existing subscription opts in to in-memory observations only; unsubscribed requests keep ordinary pickup behavior', async t => {
  const f = await fixture(t, false, false);
  const first = await f.first.send();
  const result = await f.open(f.first, { inbox_message_id: first });
  assert.equal(result.structuredContent.work.messages[0].id, first);
  assert.deepEqual(f.records.at(-1).pickups.map(p => p.msg), [first]);
  assert.equal(f.store.db.prepare("SELECT 1 FROM sqlite_master WHERE name='work_pickups'").get(), undefined);
  const count = f.records.length;
  rpc.unsubscribe(f.subscribe);
  const second = await f.second.send();
  const unobserved = await f.open(f.second, { inbox_message_id: second });
  assert.equal(unobserved.structuredContent.work.messages[0].id, second);
  assert.equal(f.records.length, count);
  assert.equal(f.store.db.prepare("SELECT 1 FROM sqlite_master WHERE name='work_pickups'").get(), undefined);
});

test('a disconnected waiting request has no completed response or pickup, and the next request remains independent', async t => {
  const f = await fixture(t);
  const controller = new AbortController();
  const waiting = f.raw(f.first, 'tools/call', { name: 'context', arguments: {
    action: 'open', task: 'private-task', inbox_after: 0, inbox_wait_ms: 5000,
  } }, { signal: controller.signal });
  const rejected = assert.rejects(waiting, { name: 'AbortError' });
  const deadline = Date.now() + 3000;
  const pending = () => f.store.db.prepare('SELECT 1 FROM work_waiting WHERE actor=?').get(f.first.actor);
  while (!pending()) { assert.ok(Date.now() < deadline); await delay(10); }
  controller.abort();
  await rejected;
  while (!f.records.length || pending()) { assert.ok(Date.now() < deadline); await delay(10); }
  assert.equal(f.records.length, 1);
  const [closed] = f.records;
  assert.equal(closed.actor, f.first.actor);
  assert.ok(closed.closed >= closed.dispatched);
  assert.equal(closed.finished, undefined);
  assert.deepEqual(closed.pickups, []);
  const msg = await f.first.send();
  const result = await f.open(f.first, { inbox_message_id: msg });
  assert.equal(result.structuredContent.work.messages[0].id, msg);
  assert.equal(f.records.length, 2);
  assert.deepEqual(f.records.at(-1).pickups.map(p => p.msg), [msg]);
});
