import './enable-work.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { once, EventEmitter } from 'node:events';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import https from 'node:https';
import dns from 'node:dns/promises';
import { PROTOCOL_VERSION_META_KEY, CLIENT_CAPABILITIES_META_KEY } from '@modelcontextprotocol/client';
import { changeConnection, connections, issueClaim, setReplyWaiting } from '../dist/work-connections.js';
import { serveHttp } from '../dist/http-server.js';
import { createHost } from '../dist/server-runtime.js';
import { WorkStore } from '../dist/work-store.js';
import { activeEvents } from '../dist/work-events.js';

for (const modern of [false, true]) test(`Bot pairing, events, long wait and revocation over HTTP (${modern})`, { timeout: 20000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'http-work-protocol-'));
  const previous = process.env;
  process.env = { ...previous, UNION_MCP_WORK_DB: join(root, 'work.sqlite'), UNION_MCP_WORK_ROOT: root };
  const store = new WorkStore(process.env.UNION_MCP_WORK_DB);
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const origin = 'https://fixture.example.invalid';
  const config = { port, public_url: origin, issuer: 'https://fixture.cloudflareaccess.com',
    audience: 'test', allowed_email: 'owner@example.invalid', state_directory: join(root, 'state') };
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const fetchOriginal = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, config.issuer + '/cdn-cgi/access/certs');
    return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test' }] });
  });
  const jwt = client => {
    const enc = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    const body = enc({ alg: 'RS256', kid: 'test' }) + '.' + enc({ iss: config.issuer, aud: config.audience,
      email: config.allowed_email, exp: Date.now() / 1000 + 600, oauth: { client_id: client, client_redirect_uri: 'https://callback.example.invalid' } });
    return body + '.' + sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url');
  };
  const received = [];
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  t.mock.method(https, 'request', (_, respond) => {
    const req = new EventEmitter();
    req.end = bytes => {
      const data = JSON.parse(bytes);
      if (data.eventId) received.push(data.data);
      const res = Readable.from([Buffer.from(JSON.stringify({ challenge: data.challenge }))]);
      res.statusCode = 200;
      respond(res);
    };
    return req;
  });
  const host = createHost({ stateDirectory: config.state_directory });
  const service = await serveHttp(host, config);
  t.after(async () => {
    await service.close(); await host.shutdown(); store.close(); process.env = previous;
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const user = (action, data) => store.call('user', { ...data, action, operation_id: randomUUID() });
  const { agent_id } = await user('pair', { name: 'Synthetic Bot' });
  const { room_id } = await user('room', { peer_id: agent_id });
  const act = fields => changeConnection(store.db, origin, { agent_id, ...fields });
  assert.ok(act({ action: 'create' }));
  const { url } = connections(store.db)[0];
  const rpc = async (method, params = {}, { client = 'paired', signal, headers = {}, endpoint = url } = {}) => {
    const res = await fetchOriginal(endpoint.replace(origin, `http://127.0.0.1:${port}`), {
      method: 'POST', signal, headers: { 'cf-access-jwt-assertion': jwt(client), 'content-type': 'application/json',
        accept: 'application/json, text/event-stream', ...(modern ? { 'mcp-protocol-version': '2026-07-28', 'mcp-method': method,
          ...(method === 'tools/call' ? { 'mcp-name': params.name } : {}) } : {}), ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: modern ? { ...params, _meta: {
        [PROTOCOL_VERSION_META_KEY]: '2026-07-28', [CLIENT_CAPABILITIES_META_KEY]: {} } } : params }),
    });
    if (res.status === 403) return res.status;
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal(res.headers.get('mcp-session-id'), null);
    assert.equal(res.headers.get('cache-control'), null);
    const body = await res.json();
    assert.ok(body.result, JSON.stringify(body.error));
    return body.result;
  };
  const tool = (name, args, options) => rpc('tools/call', { name, arguments: args }, options);
  const open = { action: 'open', task: 'Check inbox', inbox_after: 0 };
  const sub = { name: 'work.direct_message', arguments: {}, delivery: { mode: 'webhook',
    url: 'https://callback.example.invalid/events', secret: 'whsec_' + randomBytes(32).toString('base64') } };
  const discover = options => modern ? rpc('server/discover', {}, options) : rpc('initialize', {
    protocolVersion: '2025-06-18', clientInfo: { name: 'fixture', version: '1' }, capabilities: {},
  }, options);
  const list = options => rpc('tools/list', {}, options);
  const assertHint = (result, ttlMs, cacheScope) => {
    assert.deepEqual({ ttlMs: result.ttlMs, cacheScope: result.cacheScope }, { ttlMs, cacheScope });
  };
  const assertNoReuse = result => assertHint(result, modern ? 0 : undefined, modern ? 'private' : undefined);
  const discovery = await discover();
  const listing = await list();
  assert.ok(discovery.capabilities.events);
  assert.ok(listing.tools.some(x => x.name === 'inbox'));
  assertNoReuse(discovery);
  assertNoReuse(listing);
  const ordinary = { endpoint: origin + '/mcp' };
  assertNoReuse(await discover(ordinary));
  assertNoReuse(await list(ordinary));
  assert.ok((await rpc('events/list')).events.some(x => x.name === sub.name));
  assert.equal(await tool('context', open), 403);
  assert.equal(await rpc('events/subscribe', sub), 403);
  assert.equal(await tool('context', open, { headers: { host: 'wrong.example.invalid' } }), 403);
  const { code, id } = issueClaim(store.db, origin, agent_id, url);
  assert.equal((await tool('context', { action: 'claim', code })).structuredContent.claimed, true);
  assertNoReuse(await discover());
  assertNoReuse(await list());
  assert.ok(act({ action: 'confirm', url, claim_id: id }));
  assert.equal(await tool('context', open, { client: 'other' }), 403);
  const confirmedDiscovery = await discover();
  const confirmedListing = await list();
  for (const result of [confirmedDiscovery, confirmedListing]) {
    assertHint(result, modern ? 30000 : undefined, modern ? 'private' : undefined);
  }
  const withoutHint = ({ ttlMs, cacheScope, ...result }) => result;
  assert.deepEqual(withoutHint(confirmedDiscovery), withoutHint(discovery));
  assert.deepEqual(withoutHint(confirmedListing), withoutHint(listing));
  assertNoReuse(await rpc('resources/list'));
  assertHint(await rpc('events/list'), undefined, undefined);
  const subscription = await rpc('events/subscribe', sub);
  assert.ok(subscription.id);
  assertHint(subscription, undefined, undefined);
  assert.equal((await rpc('events/subscribe', sub)).id, subscription.id);
  assert.deepEqual(activeEvents(store.db, agent_id), [sub.name]);
  const cancellation = new AbortController();
  const cancelled = Promise.withResolvers(), released = Promise.withResolvers();
  const original = WorkStore.prototype.wait;
  t.mock.method(WorkStore.prototype, 'wait', async function (...args) {
    cancelled.resolve();
    try { return await original.apply(this, args); }
    finally { released.resolve(); }
  });
  const interrupted = tool('context', { ...open, inbox_wait_ms: 10000 }, { signal: cancellation.signal });
  await Promise.race([cancelled.promise, delay(3000).then(() => { throw Error('cancelled wait never entered'); })]);
  cancellation.abort();
  await assert.rejects(interrupted, { name: 'AbortError' });
  await Promise.race([released.promise, delay(3000).then(() => { throw Error('cancelled wait did not release'); })]);
  const { promise: entered, resolve: start } = Promise.withResolvers();
  t.mock.method(WorkStore.prototype, 'wait', function (...args) { start(); return original.apply(this, args); });
  const pending = tool('context', { ...open, inbox_wait_ms: 10000 });
  await Promise.race([entered, delay(3000).then(() => { throw Error('inbox wait never entered'); })]);
  const { message_id } = await user('send', { room_id, text: 'Synthetic delivery' });
  const delivery = await pending;
  assertHint(delivery, undefined, undefined);
  const packet = delivery.structuredContent;
  assert.equal(packet.work.messages[0].id, message_id);
  for (let i = 0; i < 50 && !received.length; i++) await delay(100);
  assert.deepEqual(received, [{ room_id, message_id }]);
  const reply = await tool('message', { action: 'send', context_id: packet.context_id, room_id, reply_to: message_id,
    text: 'Synthetic reply', ack_reply: true, operation_id: randomUUID() });
  assert.ok(reply.structuredContent.message_id);
  assert.ok(store.db.prepare('SELECT replied_at FROM work_reads WHERE actor=? AND msg=?').get(agent_id, message_id).replied_at);
  assert.ok(setReplyWaiting(store.db,agent_id,url,true));
  const {message_id: exactId} = await user('send',{room_id,text:'An ordinary event'});
  for(let i=0;i<50&&received.length<2;i++)await delay(100);
  assert.deepEqual(received[1],{room_id,message_id:exactId});
  const event=(await tool('context',{action:'open',task:open.task,inbox_message_id:exactId})).structuredContent;
  const {tool:replyTool,arguments:replyArgs}=event.work.reply_next;
  assert.equal(replyTool,'message');
  assert.deepEqual(replyArgs,{action:'send',room_id,reply_to:exactId,ack_reply:true,reply_wait_ms:20000});
  const continued=(await tool(replyTool,{...replyArgs,context_id:event.context_id,text:'Synthetic event reply',
    operation_id:randomUUID(),reply_wait_ms:1})).structuredContent;
  assert.ok(continued.message_id);
  assert.deepEqual(continued.inbox.messages,[]);
  assert.equal(continued.inbox.standby.after,0);
  // The same event may use the paired text-only exact context. Check both the SDK's
  // structured result and the text that a connector can give to its model.
  const payload=result=>{
    assert.ok(!result.isError,JSON.stringify(result.structuredContent));
    const body=JSON.parse(result.content[0].text);
    assert.deepEqual(body,result.structuredContent);
    return body;
  };
  const {message_id:chatId}=await user('send',{room_id,text:'An ordinary chat event'});
  for(let i=0;i<50&&!received.some(x=>x.message_id===chatId);i++)await delay(100);
  assert.ok(received.some(x=>x.message_id===chatId&&x.room_id===room_id));
  const chat=payload(await tool('context',{action:'open',task:open.task,inbox_message_id:chatId,chat_only:true}));
  assert.equal(chat.chat_only,true);
  assert.equal(chat.work.messages[0].id,chatId);
  assert.equal(chat.work.reply_next.tool,'message');
  assert.deepEqual(chat.work.reply_next.arguments,{action:'send',room_id,reply_to:chatId,ack_reply:true,reply_wait_ms:20000});
  assert.match(chat.next_action,/user enabled continued waiting/i);
  assert.match(chat.next_action,/work\.reply_next\.arguments/);
  const {message_id:followup}=await user('send',{room_id,text:'Exact same-room follow-up'});
  const sendChat=async(args,waiting=true)=>{
    const {reply_wait_ms,...rest}=args;
    return payload(await tool('message',{...rest,...(waiting?{reply_wait_ms:1}:{}),context_id:chat.context_id,
      text:'Synthetic chat reply',operation_id:randomUUID()}));
  };
  const follow=await sendChat(chat.work.reply_next.arguments);
  assert.deepEqual(follow.inbox.messages.map(x=>x.id),[followup]);
  assert.deepEqual(follow.inbox.reply_next.arguments,{action:'send',room_id,reply_to:followup,ack_reply:true,reply_wait_ms:20000});
  assert.match(follow.next_action,/inbox\.reply_next\.arguments/);
  assert.match(follow.next_action,/result\.inbox.*task_close/);
  const idle=await sendChat(follow.inbox.reply_next.arguments);
  assert.deepEqual(idle.inbox.messages,[]);
  assert.equal(idle.inbox.standby.after,followup);
  assert.equal(idle.inbox.standby.active_until,follow.inbox.active_until);
  assert.match(idle.next_action,/inbox\.wait.*inbox\.standby/);
  const {message_id:resumedId}=await user('send',{room_id,text:'After the empty wait'});
  const resumed=payload(await tool('inbox',{context_id:chat.context_id,action:'wait',after:idle.inbox.standby.after,wait_ms:1}));
  assert.deepEqual(resumed.messages.map(x=>x.id),[resumedId]);
  assert.deepEqual(resumed.reply_next.arguments,{action:'send',room_id,reply_to:resumedId,ack_reply:true,reply_wait_ms:20000});
  assert.match(resumed.next_action,/reply_next\.arguments/);
  const plain=await sendChat(resumed.reply_next.arguments,false);
  assert.equal(plain.inbox,undefined);
  assert.equal(plain.standby,undefined);
  assert.equal(plain.next_action,undefined);
  assert.ok(!JSON.stringify([chat,follow,idle,resumed]).includes(url),'never expose the connector URL');
  await tool('task_close',{context_id:chat.context_id});
  const stop = { ...sub, delivery: { mode: 'webhook', url: sub.delivery.url } };
  await rpc('events/unsubscribe', stop);
  assert.deepEqual(activeEvents(store.db, agent_id), []);
  await rpc('events/subscribe', sub);
  const second = Promise.withResolvers();
  t.mock.method(WorkStore.prototype, 'wait', function (...args) { second.resolve(); return original.apply(this, args); });
  const revoked = tool('context', { ...open, inbox_after: exactId, inbox_wait_ms: 10000 });
  await Promise.race([second.promise, delay(3000).then(() => { throw Error('second wait never entered'); })]);
  assert.ok(act({ action: 'revoke', url }));
  assert.equal(await revoked, 403);
  // Reuse the prior list directly, without refreshing discovery or listing tools again.
  assert.equal(await tool(confirmedListing.tools.find(x => x.name === 'context').name, open), 403);
  assert.deepEqual(activeEvents(store.db, agent_id), []);
});
