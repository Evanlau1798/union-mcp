import './enable-work.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import https from 'node:https';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { setImmediate as flush, setTimeout as delay } from 'node:timers/promises';
import { accessKeys, accessOwner, connectorProof } from '../dist/http-access.js';
import { serveHttp } from '../dist/http-server.js';
import { createHost } from '../dist/server-runtime.js';
import { botRequest, changeConnection, connections } from '../dist/work-connections.js';
import { issueEventTicket } from '../dist/work-events.js';
import { WorkStore } from '../dist/work-store.js';
import { confirmEventClient, pairInbox } from './work-event-fixture.mjs';

const dm = 'work.direct_message', mention = 'work.mentioned';

async function waitFor(check, description) {
  for (let i = 0; i < 240; i++) {
    if (check()) return;
    await delay(25);
  }
  assert.fail(description);
}

async function fixture(t, { legacy = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'http-access-wake-'));
  const previous = process.env;
  process.env = { ...previous, UNION_MCP_WORK_DB: join(root, 'work.sqlite'), UNION_MCP_WORK_ROOT: root };
  const store = new WorkStore(process.env.UNION_MCP_WORK_DB);
  let service, host;
  t.after(async () => {
    await service?.close();
    await host?.shutdown();
    store.close();
    process.env = previous;
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  const origin = 'https://receiver.example.invalid';
  const config = { port, public_url: origin, issuer: 'https://fixture.cloudflareaccess.com',
    audience: 'fixture', allowed_email: 'owner@example.invalid', state_directory: join(root, 'state') };
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const enc = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const jwt = (key = privateKey, client = 'test-bot') => {
    const body = enc({ alg: 'RS256', kid: 'fixture' }) + '.' + enc({ iss: config.issuer, aud: config.audience,
      email: config.allowed_email, exp: Date.now() / 1000 + 300, oauth: { client_id: client } });
    return body + '.' + sign('RSA-SHA256', Buffer.from(body), key).toString('base64url');
  };
  const fetchHttp = globalThis.fetch;
  const certRequests = [], webhooks = [];
  const certs = () => Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'fixture' }] });
  const { db } = store;
  const pending = { certs, webhook: (_, ack) => ack(200) };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, config.issuer + '/cdn-cgi/access/certs');
    assert.deepEqual(Object.keys(init).sort(), ['redirect', 'signal']);
    assert.equal(init.redirect, 'error');
    const acks = db.prepare('SELECT msg FROM work_event_logs WHERE ack_at IS NOT NULL ORDER BY msg').all();
    certRequests.push(acks.map(row => row.msg));
    return pending.certs();
  });
  t.mock.method(https, 'request', (options, respond) => {
    assert.equal(options.hostname, '8.8.8.8');
    const req = new EventEmitter();
    req.end = bytes => {
      const body = JSON.parse(bytes);
      const ack = status => {
        const res = Readable.from([Buffer.from(JSON.stringify({ challenge: body.challenge }))]);
        res.statusCode = status;
        respond(res);
      };
      webhooks.push(body);
      if (body.eventId) pending.webhook(body, ack);
      else {
        pending.beforeChallengeAck?.();
        ack(200);
      }
    };
    return req;
  });
  host = createHost({ stateDirectory: config.state_directory });
  service = await serveHttp(host, config);
  const user = (action, data) => store.call('user', { ...data, action, operation_id: randomUUID() });
  const { agent_id: actor } = await user('pair', { name: 'Synthetic Bot' });
  const { url } = legacy ? confirmEventClient(db, actor, origin)
    : pairInbox(db, actor, origin, connectorProof(jwt(), config), accessOwner(config));
  const { room_id: room } = await user('room', { peer_id: actor });
  const { room_id: group } = await user('room', { name: 'Synthetic group', members: [actor] });
  const raw = (method, params = {}, token = jwt()) => fetchHttp(legacy ? `http://127.0.0.1:${port}/mcp` :
    url.replace(origin, `http://127.0.0.1:${port}`), {
    method: 'POST', headers: { 'cf-access-jwt-assertion': token, 'content-type': 'application/json',
      accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const rpc = async (...args) => {
    const res = await raw(...args);
    assert.equal(res.status, 200, await res.clone().text());
    const body = await res.json();
    assert.ok(body.result, JSON.stringify(body.error));
    return body.result;
  };
  const delivery = { mode: 'webhook', url: 'https://8.8.8.8/events', secret: 'whsec_' + randomBytes(32).toString('base64') };
  const subscribe = name => rpc('events/subscribe', { name, delivery,
    arguments: legacy ? { ticket: issueEventTicket(db, actor).ticket } : {} });
  const tool = (name, args) => rpc('tools/call', { name, arguments: args });
  const send = async (room_id = room) => (await user('send', { room_id, text: 'Synthetic Wake',
    mentions: room_id === group ? [actor] : [] })).message_id;
  const outcome = msg => db.prepare('SELECT http_status FROM work_event_logs WHERE msg=?').get(msg)?.http_status;
  const replace = () => {
    const connectionId = new URL(url).pathname.split('/')[2];
    botRequest(db, connectionId, origin, connectorProof(jwt(privateKey, 'replacement'), config), accessOwner(config));
    const { recovery } = connections(db).find(link => link.agent_id === actor);
    return changeConnection(db, origin, { action: 'recover', agent_id: actor, url, request_id: recovery.id });
  };
  return { db, actor, room, group, subscribe, tool, raw, rpc, send, outcome, jwt, certs, certRequests, webhooks, pending,
    close: service.close, replace, revoke: () => changeConnection(db, origin, { action: 'revoke', agent_id: actor, url }),
    expireCache: () => { now += 60001; } };
}

test('committed automatic DM and mention receipts prepare and share Access keys before the Bot replies', async t => {
  const f = await fixture(t);
  await f.subscribe(dm);
  await f.subscribe(mention);
  assert.equal(f.webhooks.filter(body => body.type === 'verification').length, 1);
  assert.deepEqual(f.certRequests, [[]], 'subscription verification does not prepare keys');
  f.expireCache();
  const keys = Promise.withResolvers();
  f.pending.certs = () => keys.promise;
  let dmId, mentionId;
  try {
    dmId = await f.send();
    await waitFor(() => f.outcome(dmId) === 200, 'DM did not receive its HTTP ACK');
    assert.deepEqual(f.certRequests, [[], [dmId]], 'request keys after the committed ACK and before Bot HTTP');
    mentionId = await f.send(f.group);
    await waitFor(() => f.outcome(mentionId) === 200, 'mention ACK must not wait for keys');
    assert.deepEqual(f.certRequests, [[], [dmId]], 'a second wake shares the in-flight fetch');
  } finally {
    keys.resolve(f.certs());
  }
  const badKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  assert.equal((await f.raw('ping', {}, f.jwt(badKey))).status, 403);
  const turn = await f.tool('context', { action: 'open', task: 'Check inbox', inbox_message_id: dmId });
  assert.equal(turn.structuredContent.work.messages[0].id, dmId);
  const reply = await f.tool('message', { action: 'send', context_id: turn.structuredContent.context_id, room_id: f.room,
    reply_to: dmId, ack_reply: true, text: 'Synthetic answer', operation_id: randomUUID() });
  assert.ok(reply.structuredContent.message_id);
  assert.deepEqual(f.certRequests, [[], [dmId]], 'verified RPCs use the prepared keys');

  f.expireCache();
  const secondMention = await f.send(f.group);
  await waitFor(() => f.outcome(secondMention) === 200, 'second mention did not receive its HTTP ACK');
  assert.deepEqual(f.certRequests, [[], [dmId], [dmId, mentionId, secondMention]], 'a cold mention also prepares keys');
});

test('a failed speculative fetch is best effort and subsequent wakes do not retry it at high frequency', async t => {
  const f = await fixture(t);
  await f.subscribe(dm);
  await f.subscribe(mention);
  f.expireCache();
  f.pending.certs = () => Promise.reject(new Error('synthetic issuer outage'));
  const first = await f.send();
  await waitFor(() => f.outcome(first) === 200, 'first webhook ACK was lost');
  assert.deepEqual(f.certRequests, [[], [first]]);
  const second = await f.send(f.group);
  await waitFor(() => f.outcome(second) === 200, 'second webhook ACK was lost');
  assert.deepEqual(f.certRequests, [[], [first]], 'an optional fetch failure must not trigger repeated fetches');
  f.pending.certs = f.certs;
  assert.ok((await f.rpc('events/list')).events.some(event => event.name === dm));
  assert.deepEqual(f.certRequests, [[], [first], [first, second]], 'authentication can load keys immediately');
});

test('an Access cache that expires during a subscription challenge stays cold', async t => {
  const f = await fixture(t);
  f.pending.beforeChallengeAck = f.expireCache;
  await f.subscribe(dm);
  assert.equal(f.webhooks[0].type, 'verification');
  assert.deepEqual(f.certRequests, [[]]);
});

test('RPCs already waiting on a failed prefetch share one normal verification fetch', async t => {
  const first = Promise.withResolvers();
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls === 1) return first.promise;
    return Response.json({ keys: [{ kid: 'recovered' }] });
  });
  const keys = accessKeys({ issuer: 'https://fixture.cloudflareaccess.com' });
  keys.prefetch();
  const verification = Promise.all([keys(), keys()]);
  assert.equal(calls, 1);
  first.reject(new Error('synthetic transport failure'));
  const [a, b] = await verification;
  assert.deepEqual(a, [{ kid: 'recovered' }]);
  assert.equal(a, b);
  assert.equal(calls, 2);
});

for (const scenario of ['legacy ticket', 'HTTP failure', 'expired lease', 'cancellation', 'revocation',
  'replaced connector', 'receiver closed']) {
  test(`no Access prefetch on ${scenario}`, async t => {
    const f = await fixture(t, { legacy: scenario === 'legacy ticket' });
    await f.subscribe(dm);
    f.expireCache();
    const delivered = Promise.withResolvers();
    f.pending.webhook = (event, ack) => delivered.resolve({ id: event.data.message_id, ack });
    const msg = await f.send();
    await waitFor(() => f.webhooks.some(event => event.data?.message_id === msg), 'webhook did not start');
    const { id, ack } = await delivered.promise;
    assert.equal(id, msg);
    assert.deepEqual(f.certRequests, [[]], 'do not prepare keys before the ACK');

    if (scenario === 'expired lease') f.db.exec('UPDATE work_event_links SET due=1 WHERE lease IS NOT NULL');
    if (scenario === 'cancellation') f.db.prepare("UPDATE messages SET state='cancelled' WHERE id=?").run(msg);
    if (scenario === 'revocation') assert.ok(f.revoke());
    if (scenario === 'replaced connector') assert.ok(f.replace());
    if (scenario === 'receiver closed') await f.close();
    const status = scenario === 'HTTP failure' ? 503 : 200;
    ack(status);
    if (scenario === 'revocation' || scenario === 'receiver closed') {
      await flush();
      assert.equal(f.outcome(msg), null);
    } else {
      await waitFor(() => f.outcome(msg) === status, 'expected a committed webhook outcome');
    }
    assert.deepEqual(f.certRequests, [[]]);
  });
}
