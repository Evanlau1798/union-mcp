import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { UnionHost } from '../dist/host.js';
import { WorkStore } from '../dist/work-store.js';
import { issueEventTicket } from '../dist/work-events.js';
import { botRequest, changeConnection, connections } from '../dist/work-connections.js';

async function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'work-inbox-'));
  const previous = process.env.UNION_MCP_WORK_DB;
  process.env.UNION_MCP_WORK_DB = join(cwd, 'work.sqlite');
  const store = new WorkStore(process.env.UNION_MCP_WORK_DB);
  const host = new UnionHost({ stateDirectory: join(cwd, 'state'),
    harnessDirectory: fileURLToPath(new URL('../harness/', import.meta.url)) });
  t.after(async () => {
    await host.shutdown();
    store.close();
    if (previous === undefined) delete process.env.UNION_MCP_WORK_DB;
    else process.env.UNION_MCP_WORK_DB = previous;
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5 });
  });
  const user = (action, data) => store.call('user', { action, operation_id: randomUUID(), ...data });
  const { agent_id, token } = await user('pair', { name: 'reader' });
  const peer = await user('pair', { name: 'other' });
  const { room_id } = await user('room', { name: 'group', members: [agent_id, peer.agent_id] });
  const send = (data = {}) => user('send', { room_id, text: 'test', mentions: [agent_id], ...data });
  const open = options => host.call('context', { action: 'open', cwd, mode: 'work', work_token: token, task: 'check', ...options });
  const get = async (context_id, message_id) => (await host.call('inbox', { context_id, action: 'get', message_id })).messages;
  return { cwd, host, store, db: store.db, agent_id, token, peer, room_id, user, open, send, get };
}

test('a connection cannot fall back to a pairing token when unpaired', async t => {
  const { host, cwd, token, agent_id } = await fixture(t);
  const request = { action: 'open', mode: 'work', cwd, task: 'check', work_token: token };
  await assert.rejects(host.work.open(request, undefined, { actor: agent_id, id: randomUUID() }), { code: 'WORK_AUTH' });
});

function connection({ db, agent_id }) {
  const origin = 'https://union.example.invalid';
  const change = (action, url) => changeConnection(db, origin, { action, agent_id, url });
  assert(change('create'));
  const [{ url }] = connections(db);
  const id = new URL(url).pathname.split('/')[2];
  const bot = botRequest(db, id, origin, 'local-fixture');
  return { bot, id, confirm: () => change('confirm', url), revoke: () => change('revoke', url) };
}

test('Bot binding has no token, checks the paired actor and stops an outstanding wait on revocation', async t => {
  const env = await fixture(t);
  const { host, cwd, agent_id, peer, send } = env;
  const { bot, id, confirm, revoke } = connection(env);
  const request = { action: 'open', mode: 'work', cwd, task: 'check', inbox_after: 0 };
  const open = binding => host.work.open(request, undefined, binding);
  const denied = { code: 'WORK_AUTH' };
  await assert.rejects(open(bot), denied);
  assert(confirm());
  await assert.rejects(open({ id, actor: peer.agent_id }), denied);
  const { context_id, work } = await open({ id, actor: agent_id });
  assert.equal(work.me, agent_id);
  const context = host.state.getContext(context_id);
  assert.equal(context.work.token, '');
  assert.equal(context.work.connection, id);
  assert.equal((await host.work.finish(context.work, undefined, {})).work_hint, 0);
  const wait = host.work.call({ context_id, action: 'wait', after: 0, wait_ms: 1500 });
  assert(revoke());
  const { message_id } = await send();
  await assert.rejects(wait, denied);
  await assert.rejects(host.work.call({ context_id, action: 'get', message_id }), denied);
  await assert.rejects(host.work.authorize(context, 'discover', {}), denied);
});

test('an intervening revocation at the write lock prevents a Bot send', async t => {
  const env = await fixture(t);
  const { host, cwd, room_id, user } = env;
  const { bot, confirm, revoke } = connection(env);
  assert(confirm());
  const { context_id } = await host.work.open({ action: 'open', mode: 'work', cwd, task: 'check' }, undefined, bot);
  const store = host.work.store, tx = store.tx;
  t.mock.method(store, 'tx', function (fn) {
    assert(revoke());
    return tx.call(this, fn);
  }, { times: 1 });
  await assert.rejects(host.work.call({ action: 'send', room_id, context_id, operation_id: randomUUID(), text: 'late' }),
    { code: 'WORK_AUTH' });
  assert.deepEqual((await user('snapshot')).messages, []);
});

test('an exact lookup cannot expose broadcasts, other deliveries or cancelled guidance', async t => {
  const { store, user, send, agent_id, room_id } = await fixture(t);
  const lookup = async inbox_message_id => (await store.call(agent_id, { action: 'snapshot', inbox_message_id })).messages;
  const { message_id } = await send({ mentions: [] });
  await send();
  assert.deepEqual(await lookup(message_id), []);
  const { task_id } = await user('task', { room_id, agent_id, title: 'assignment' });
  const guide = await user('steer', { task_id, text: 'new guidance' });
  assert.deepEqual((await lookup(guide.message_id)).map(m => m.id), [guide.message_id]);
  await user('clear', { task_id, message_id: guide.message_id });
  assert.deepEqual(await lookup(guide.message_id), []);
});

test('open selects one stored delivery beyond the first page and never falls back to history', async t => {
  const { open, send, peer, user, agent_id } = await fixture(t);
  for (let i = 0; i < 41; i++) await send();
  const { message_id } = await send({ text: 'exact' });
  await send({ text: 'later' });
  const request = { inbox_message_id: message_id };
  const { work, work_hint } = await open(request);
  assert.equal(work_hint, 43);
  assert.deepEqual(work.messages.map(m => [m.id, m.text]), [[message_id, 'exact']]);
  assert.equal(work.rooms, undefined);
  assert.deepEqual((await open({ ...request, work_token: peer.token })).work.messages, []);
  await assert.rejects(open({ ...request, inbox_after: 0 }), { code: 'INVALID_ARGUMENT' });
  await user('rotate', { agent_id });
  await assert.rejects(open(request), { code: 'WORK_AUTH' });
});

test('get respects per-recipient state, acknowledgement rollback and identical reply retries', async t => {
  const { host, agent_id, peer, open, send, room_id, get, user } = await fixture(t);
  const { message_id } = await send({ mentions: [agent_id, peer.agent_id] });
  const { context_id } = await open({ inbox_after: 0 });
  const other = (await open({ work_token: peer.token })).context_id;
  const reply = { action: 'send', context_id, operation_id: randomUUID(), room_id, reply_to: message_id,
    ack_reply: true, text: 'received' };
  await assert.rejects(host.call('message', { ...reply, mentions: ['missing'] }));
  assert.deepEqual((await get(context_id, message_id)).map(m => m.id), [message_id]);
  const sent = await host.call('message', reply);
  assert.equal((await host.call('message', reply)).message_id, sent.message_id);
  assert.deepEqual(await get(context_id, message_id), []);
  assert.deepEqual((await open({ inbox_message_id: message_id })).work.messages, []);
  assert.deepEqual((await get(other, message_id)).map(m => m.id), [message_id]);
  await user('edit_room', { room_id, archived: true });
  assert.deepEqual(await get(other, message_id), []);
  await user('edit_room', { room_id, archived: false, members: [agent_id] });
  assert.deepEqual(await get(other, message_id), []);
  await assert.rejects(get(context_id, 0), { code: 'INVALID_ARGUMENT' });
});

test('only successful inbox results record retrieval, independently of read state and replies', async t => {
  const { db, agent_id, host, open, get, send, room_id } = await fixture(t);
  issueEventTicket(db, agent_id);
  db.prepare("UPDATE work_event_links SET id=?,position=0 WHERE actor=? AND kind='work.mentioned'").run(randomUUID(), agent_id);
  const log = id => db.prepare('SELECT read_at,reply_at FROM work_event_logs WHERE actor=? AND msg=?').get(agent_id, id);
  const first = (await send()).message_id;
  const second = (await send()).message_id;
  const { context_id } = await open();
  await assert.rejects(open({ inbox_after: 0, work_task_id: 'unassigned' }));
  assert.equal(log(first).read_at, null);
  assert.equal(log(second).read_at, null);
  await get(context_id, first);
  const read = log(first).read_at;
  assert.ok(read);
  assert.equal(log(second).read_at, null);
  const wait = await host.call('inbox', { action: 'wait', context_id, after: first, wait_ms: 0 });
  assert.equal(wait.work_hint, 2);
  assert.ok(log(second).read_at);
  assert.equal(log(second).reply_at, null);
  await host.call('message', { context_id, action: 'send', operation_id: randomUUID(), room_id,
    reply_to: first, ack_reply: true, text: 'confirmed' });
  assert.equal(log(first).read_at, read);
  assert.ok(log(first).reply_at);
  const third = (await send()).message_id;
  await open({ inbox_after: second });
  assert.ok(log(third).read_at);
  const fourth = (await send()).message_id;
  await open({ inbox_message_id: fourth });
  assert.ok(log(fourth).read_at);
});

test('a fresh operation cannot double-confirm, but ordinary replies and other recipients remain independent', async t => {
  const { host, user, open, send, agent_id, peer, room_id } = await fixture(t);
  const { message_id } = await send({ mentions: [agent_id, peer.agent_id] });
  const { context_id } = await open();
  const other = (await open({ work_token: peer.token })).context_id;
  const reply = (overrides = {}) => host.call('message', { action: 'send', context_id, room_id,
    text: 'confirmed', reply_to: message_id, operation_id: randomUUID(), ack_reply: true, ...overrides });
  await reply({ ack_reply: false });
  await host.call('inbox', { action: 'ack', context_id, operation_id: randomUUID(), message_id, state: 'adopted' });
  const results = await Promise.allSettled([reply(), reply()]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  await assert.rejects(reply({ text: 'duplicate' }), { code: 'INVALID_ARGUMENT' });
  await reply({ context_id: other });
  await reply({ ack_reply: undefined, text: 'follow up' });
  const replies = (await user('snapshot')).messages.filter(m => m.reply_to === message_id);
  assert.equal(replies.length, 4);
});

test('an exact wake code that resembles a JSON exponent survives an acknowledged reply', async t => {
  const { user, open, host, agent_id } = await fixture(t);
  const { room_id } = await user('room', { peer_id: agent_id });
  const text = '123456e12345';
  const { message_id } = await user('send', { room_id, text: 'Wake test ' + text });
  const { context_id } = await open({ inbox_message_id: message_id });
  await host.call('message', { context_id, action: 'send', room_id, reply_to: message_id,
    text, ack_reply: true, operation_id: randomUUID() });
  assert.equal((await user('snapshot', { room_id })).messages.at(-1).text, text);
});

test('a mentioned recipient gets one matching notification per room and message', async t => {
  const { db, user, send, agent_id, peer, room_id } = await fixture(t);
  const { room_id: second } = await user('room', { name: 'second', members: [agent_id] });
  const mentioned = 'work.mentioned', created = 'work.message_created';
  db.prepare('INSERT OR REPLACE INTO work_event_preferences VALUES(?,?)').run(agent_id, JSON.stringify([mentioned, created]));
  issueEventTicket(db, agent_id);
  const activate = db.prepare('UPDATE work_event_links SET id=?,room=?,position=0 WHERE actor=? AND kind=?');
  activate.run(randomUUID(), room_id, agent_id, mentioned);
  activate.run(randomUUID(), null, agent_id, created);
  const kinds = (id, actor = agent_id) => db.prepare('SELECT kind FROM work_notifications WHERE actor=? AND msg=?')
    .all(actor, id).map(row => row.kind);
  const first = await send();
  assert.deepEqual(kinds(first.message_id), [mentioned]);
  assert.deepEqual(kinds(first.message_id, peer.agent_id), [created]);
  assert.deepEqual(kinds((await send({ room_id: second })).message_id), [created]);
  db.prepare('UPDATE work_event_links SET expires=0 WHERE kind=?').run(mentioned);
  assert.deepEqual(kinds((await send()).message_id), [created]);
  assert.deepEqual(kinds((await send({ mentions: [] })).message_id), [created]);
});
