import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UnionHost } from '../dist/host.js';

const caller = '3c064b47-1def-4627-a286-5a08b42214ac';
const threadId = '20fc5a14-f113-47ec-81ad-759bf28056b4';
const harnessDirectory = fileURLToPath(new URL('../harness/', import.meta.url));

async function fixture(t, respond) {
  const root = await mkdtemp(path.join(tmpdir(), 'union-codex-'));
  const cwd = path.join(root, 'workspace');
  await mkdir(cwd);
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\union-codex-test-${randomUUID()}` : path.join(root, 'ipc.sock');
  const sockets = new Set();
  const requests = [];
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    let buffer = Buffer.alloc(0);
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length < 4 || buffer.length < buffer.readUInt32LE() + 4) return;
      const size = buffer.readUInt32LE();
      const message = JSON.parse(buffer.subarray(4, size + 4));
      buffer = buffer.subarray(size + 4);
      requests.push(message);
      const result = message.method === 'tools/list'
        ? { tools: ['list_threads', 'read_thread'].map(name => ({ name, namespace: 'codex_app' })) }
        : respond(message, cwd, socket, root);
      if (result === undefined) return;
      const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: message.id, ...(result?.error ? { error: result.error } : { result }) }));
      const header = Buffer.alloc(4);
      header.writeUInt32LE(body.length);
      socket.write(header.subarray(0, 2));
      setImmediate(() => { if (!socket.destroyed) socket.write(Buffer.concat([header.subarray(2), body])); });
    });
  });
  await new Promise((resolve, reject) => server.listen(pipe, resolve).once('error', reject));
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const host = new UnionHost({ harnessDirectory, stateDirectory: path.join(root, 'state'),
    codexDesktop: { pipe, callerThreadId: caller } });
  const opened = await host.call('context', { action: 'open', cwd, task: 'Read-only Codex fixture' });
  for (const doc of opened.required_documents) await readDoc(host, opened.context_id, doc.doc_id);
  return { host, cwd, context_id: opened.context_id, requests };
}

async function readDoc(host, context_id, doc_id) {
  let cursor;
  do {
    const page = await host.call('read', { context_id, source: { kind: 'document', doc_id }, ...(cursor ? { cursor } : {}) });
    cursor = page.next_cursor;
  } while (cursor);
}

const reply = data => ({ success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(data) }] });
const row = (cwd, fields = {}) => ({
  id: threadId, title: '可核對的完整標題', kind: 'codex', hostId: 'local', cwd, status: { type: 'notLoaded' }, ...fields,
});

test('Codex reads require the guide before opening the native pipe and preserve notLoaded', async t => {
  const { host, context_id, requests } = await fixture(t, (request, cwd) => {
    assert.equal(request.params.threadId, caller);
    assert.equal(request.params.tool, 'read_thread');
    assert.equal(request.params.arguments.includeOutputs, false);
    return reply({ thread: row(cwd), turns: [{ id: 'native-old', status: 'completed' }] });
  });
  const discovered = await host.call('discover', { context_id, kind: 'tools', query: 'codex_status' });
  assert.equal(discovered.tools[0]?.name, 'codex_status');
  await assert.rejects(host.call('codex_status', { context_id, thread_id: threadId }), { code: 'READ_REQUIRED' });
  assert.equal(requests.length, 0);
  await readDoc(host, context_id, 'guide:codex');
  const status = await host.call('codex_status', { context_id, thread_id: threadId });
  assert.equal(status.thread.status.type, 'notLoaded');
  assert.equal(status.live_status_confirmed, false);
  assert.equal(status.latest_turn.id, 'native-old');
  assert.equal(status.execution_backend, 'desktop');
  assert.deepEqual(requests.map(r => r.method), ['tools/list', 'tools/call']);
});

test('desktop list returns bounded previews, excludes remote results and reports an uncertain capped end', async t => {
  const { host, context_id } = await fixture(t, (request, cwd) => {
    assert.equal(request.params.tool, 'list_threads');
    assert.equal(request.params.arguments.limit, 50);
    const threads = Array.from({ length: 50 }, (_, i) => row(cwd, { id: randomUUID(), title: '字'.repeat(160), private: i }));
    const pinned = threads[0];
    threads[1].hostId = 'remote';
    return reply({ threads, pinnedThreads: [pinned] });
  });
  await readDoc(host, context_id, 'guide:codex');
  const listed = await host.call('codex_list', { context_id, limit: 5, offset: 46 });
  assert.equal(listed.threads.length, 3);
  assert.equal(listed.pagination.has_more, null);
  assert.equal(listed.pagination.native_cursor_supported, false);
  assert.equal(listed.threads[0].title, undefined);
  assert.equal(listed.threads[0].title_preview.length, 120);
  assert.equal(listed.threads[0].private, undefined);
});

test('desktop list caps large requests and offsets at the native fifty-thread limit', async t => {
  const { host, context_id, requests } = await fixture(t, (request, cwd) => {
    const limit = request.params.arguments.limit;
    if (limit > 50) return { error: { code: -32602, message: 'limit must be at most 50' } };
    return reply({ threads: Array.from({ length: limit }, () => row(cwd, { id: randomUUID() })), pinnedThreads: [] });
  });
  await readDoc(host, context_id, 'guide:codex');
  for (const [limit, offset, count] of [[100, 0, 50], [51, 0, 50], [50, 0, 50], [5, 49, 1], [5, 50, 0], [1, 99, 0]]) {
    const listed = await host.call('codex_list', { context_id, execution_backend: 'desktop', limit, offset });
    assert.equal(listed.threads.length, count);
    assert.equal(listed.pagination.next_offset, null);
    assert.equal(listed.pagination.has_more, null);
  }
  assert.ok(requests.filter(r => r.method === 'tools/call').every(r => r.params.arguments.limit === 50));
});

test('desktop list pages unique pins beyond fifty and preserves the bounded pinned response', async t => {
  let tooManyPins = false;
  const ids = Array.from({ length: 110 }, () => randomUUID());
  const { host, context_id } = await fixture(t, (request, cwd) => reply({
    threads: ids.slice(60, 60 + request.params.arguments.limit).map(id => row(cwd, { id })),
    pinnedThreads: Array.from({ length: tooManyPins ? 101 : 60 }, (_, i) => row(cwd, { id: ids[i] ?? randomUUID() })),
  }));
  await readDoc(host, context_id, 'guide:codex');
  const seen = [];
  let offset = 0;
  do {
    const result = await host.call('codex_list', { context_id, limit: 10, offset });
    seen.push(...result.threads.map(thread => thread.id));
    offset = result.pagination.next_offset;
    assert.equal(result.pagination.has_more, offset === null ? null : true);
  } while (offset !== null);
  assert.deepEqual(seen, ids.slice(0, 100));
  tooManyPins = true;
  await assert.rejects(host.call('codex_list', { context_id }), { code: 'CODEX_PROTOCOL_ERROR' });
});

test('desktop list scope filtering and offsets traverse the same bounded candidates without skips', async t => {
  const ids = Array.from({ length: 8 }, () => randomUUID());
  const { host, context_id } = await fixture(t, (request, cwd) => reply({
    threads: ids.slice(0, request.params.arguments.limit).map((id, i) => row(cwd, {
      id, ...(i === 1 || i === 4 ? { cwd: path.dirname(cwd) } : {}), ...(i === 6 ? { hostId: 'remote' } : {}),
    })), pinnedThreads: [],
  }));
  await readDoc(host, context_id, 'guide:codex');
  const seen = [];
  let offset = 0;
  do {
    const result = await host.call('codex_list', { context_id, limit: 2, offset });
    seen.push(...result.threads.map(thread => thread.id));
    if (offset === 0) assert.equal(result.threads.length, 2);
    offset = result.pagination.next_offset;
    assert.equal(result.pagination.has_more, offset !== null);
  } while (offset !== null);
  assert.deepEqual(seen, [ids[0], ids[2], ids[3], ids[5], ids[7]]);
});

test('desktop history passes the native cursor and returns public messages only with credential redaction', async t => {
  const { host, context_id, requests } = await fixture(t, (request, cwd) => {
    if (!request.params.arguments.cursor) return reply({ thread: row(cwd), turns: [] });
    assert.equal(request.params.arguments.cursor, 'native-1');
    return reply({ thread: row(cwd), turns: [{ id: 'turn-older', status: 'completed', items: [
      { type: 'reasoning', summary: ['private reasoning'] },
      { type: 'agentMessage', phase: 'analysis', text: 'analysis only' },
      { type: 'agentMessage', phase: 'final', text: 'API_KEY=fixture-secret-two' },
      { type: 'subAgentActivity', agentThreadId: caller },
    ] }], page: { hasMore: true, nextCursor: 'native-2' } });
  });
  await readDoc(host, context_id, 'guide:codex');
  const history = await host.call('codex_read', { context_id, thread_id: threadId, cursor: 'native-1' });
  assert.deepEqual(history.turns[0].messages, [{ role: 'assistant', phase: 'final', text: 'API_KEY=[REDACTED]' }]);
  assert.deepEqual(history.turns[0].subagents, [{ thread_id: caller }]);
  assert.equal(history.pagination.next_cursor, 'native-2');
  assert.ok(requests.every(r => !r.params?.tool || r.params.tool === 'read_thread'));
});

test('redacts a native message before applying the public character limit', async t => {
  const { host, context_id } = await fixture(t, (request, cwd) => {
    if (!request.params.arguments.cursor) return reply({ thread: row(cwd), turns: [] });
    const limit = request.params.arguments.maxOutputCharsPerItem;
    return reply({ thread: row(cwd), turns: [{ id: 'secret-fixture', status: 'completed', items: [
      { type: 'agentMessage', phase: 'final', text: 'sk-syntheticcredentialfortestonly'.slice(0, limit) },
    ] }], page: { hasMore: false } });
  });
  await readDoc(host, context_id, 'guide:codex');
  const result = await host.call('codex_read', { context_id, thread_id: threadId, cursor: 'native',
    max_chars: 12 });
  assert.equal(result.turns[0].messages[0].text, '[REDACTED]');
});

test('a native turn item cursor advances only within the exact thread and turn', async t => {
  let mismatch = false;
  const { host, context_id } = await fixture(t, (request, cwd) => {
    if (request.params.arguments.itemCursor) return reply({
      threadId, turnId: mismatch ? 'unrelated-turn' : 'turn-with-items',
      items: [{ type: 'userMessage', content: [{ type: 'text', text: 'Earlier message' }] }],
      nextItemCursor: 'items-3',
    });
    return reply({ thread: row(cwd), turns: [{ id: 'turn-with-items', nextItemCursor: 'items-2' }] });
  });
  await readDoc(host, context_id, 'guide:codex');
  const current = await host.call('codex_read', { context_id, thread_id: threadId });
  assert.equal(current.turns[0].next_item_cursor, 'items-2');
  const args = { context_id, thread_id: threadId, turn_id: 'turn-with-items', item_cursor: 'items-2' };
  const items = await host.call('codex_read', args);
  assert.equal(items.turns[0].messages[0].text, 'Earlier message');
  assert.equal(items.turns[0].next_item_cursor, 'items-3');
  mismatch = true;
  await assert.rejects(host.call('codex_read', args), { code: 'CODEX_THREAD_MISMATCH' });
});

test('mismatched target and connection loss never become a successful history or fallback', async t => {
  let lost = false;
  const { host, context_id, requests } = await fixture(t, (_request, cwd, socket) => {
    if (lost) { socket.end(); return; }
    return reply({ thread: row(cwd, { id: caller }), turns: [] });
  });
  await readDoc(host, context_id, 'guide:codex');
  await assert.rejects(host.call('codex_status', { context_id, thread_id: threadId }), { code: 'CODEX_THREAD_MISMATCH' });
  lost = true;
  await assert.rejects(host.call('codex_status', { context_id, thread_id: threadId }), { code: 'CODEX_DISCONNECTED' });
  assert.equal(requests.filter(r => r.method === 'tools/call').length, 2);
});

test('list and status redact credentials in titles and flag the projection', async t => {
  const { host, context_id } = await fixture(t, (request, cwd) => {
    const thread = row(cwd, { title: 'API_KEY=fixture-private' });
    return reply(request.params.tool === 'list_threads' ? { threads: [thread], pinnedThreads: [] } : { thread, turns: [] });
  });
  await readDoc(host, context_id, 'guide:codex');
  const list = await host.call('codex_list', { context_id });
  const status = await host.call('codex_status', { context_id, thread_id: threadId });
  for (const thread of [list.threads[0], status.thread]) {
    assert.equal(thread.title, 'API_KEY=[REDACTED]');
    assert.equal(thread.title_redacted, true);
  }
});

test('native item pagination cannot skip public messages at the requested cap, and clips are explicit', async t => {
  const { host, context_id, requests } = await fixture(t, (request, cwd) => {
    const count = request.params.arguments.itemLimit;
    return reply({ thread: row(cwd), turns: [{
      id: 'whole-item-page', nextItemCursor: 'native-next',
      items: Array.from({ length: count }, (_, i) => ({ type: 'agentMessage', phase: 'final', text: 'extra text ' + i })),
    }] });
  });
  await readDoc(host, context_id, 'guide:codex');
  const read = await host.call('codex_read', { context_id, thread_id: threadId, item_limit: 32, message_limit: 1, max_chars: 5 });
  assert.equal(requests.at(-1).params.arguments.itemLimit, 1);
  assert.equal(read.turns[0].messages[0].text, 'extra');
  assert.equal(read.turns[0].messages[0].text_truncated, true);
  assert.equal(read.turns[0].next_item_cursor, 'native-next');
});

test('a legal JSON-RPC error is reported as a Desktop rejection', async t => {
  const { host, context_id } = await fixture(t, () => ({ error: { code: -32602, message: 'Fixture rejection' } }));
  await readDoc(host, context_id, 'guide:codex');
  await assert.rejects(host.call('codex_status', { context_id, thread_id: threadId }), { code: 'CODEX_REQUEST_REJECTED' });
});
