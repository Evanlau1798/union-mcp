import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UnionHost } from '../dist/host.js';

const harnessDirectory = fileURLToPath(new URL('../harness/', import.meta.url));
const thread_id = 'e7334e10-c282-4664-81da-06341bc74b36';
const title = 'Disposable Codex control fixture';
const baseline = 'terminal-baseline';

async function listen(pipe, respond) {
  const sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    let bytes = Buffer.alloc(0);
    socket.on('data', chunk => {
      bytes = Buffer.concat([bytes, chunk]);
      while (bytes.length >= 4 && bytes.length >= bytes.readUInt32LE() + 4) {
        const end = bytes.readUInt32LE() + 4;
        const request = JSON.parse(bytes.subarray(4, end));
        bytes = bytes.subarray(end);
        const response = respond(request, socket);
        if (!response) return;
        const body = Buffer.from(JSON.stringify(response));
        const header = Buffer.alloc(4);
        header.writeUInt32LE(body.length);
        socket.write(Buffer.concat([header, body]));
      }
    });
  });
  await new Promise((resolve, reject) => server.listen(pipe, resolve).once('error', reject));
  return async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  };
}

async function fixture(t, { disconnect = false, stop = false, ipc = true } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'union-codex-control-'));
  const cwd = path.join(root, 'project');
  await mkdir(cwd);
  const named = name => process.platform === 'win32' ? `\\\\.\\pipe\\union-control-${name}-${randomUUID()}` : path.join(root, name + '.sock');
  const pipe = named('app');
  const ipcPipe = named('ipc');
  const sends = [];
  const interrupts = [];
  const owner = randomUUID();
  const client = randomUUID();
  const turn = { id: baseline, status: stop ? 'inProgress' : 'completed' };
  const close = [await listen(pipe, (request, socket) => {
    let result;
    if (request.method === 'tools/list') {
      result = { tools: ['read_thread', 'send_message_to_thread'].map(name => ({ namespace: 'codex_app', name })) };
    } else if (request.params.tool === 'read_thread') {
      result = { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify({
        thread: { id: thread_id, title, cwd, kind: 'codex', hostId: 'local', status: { type: turn.status === 'inProgress' ? 'active' : 'idle' } },
        turns: [turn],
      }) }] };
    } else {
      sends.push(request.params.arguments);
      if (disconnect) { socket.destroy(); return; }
      result = { success: true, contentItems: [{ type: 'inputText', text: 'Message accepted by the fixture' }] };
    }
    return { jsonrpc: '2.0', id: request.id, result };
  })];
  if (stop && ipc) close.push(await listen(ipcPipe, request => {
    const envelope = { type: 'response', requestId: request.requestId, handledByClientId: owner, resultType: 'success' };
    if (request.method === 'initialize') return { ...envelope, result: { clientId: client } };
    if (request.method === 'thread-owner-discovery') return { ...envelope, result: {} };
    interrupts.push(request);
    turn.status = 'interrupted';
    return { ...envelope, result: { ok: true, interruptedTurnId: turn.id } };
  }));
  t.after(async () => {
    for (const server of close) await server();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const stateDirectory = path.join(root, 'state');
  const createHost = () => new UnionHost({ harnessDirectory, stateDirectory, codexDesktop: { callerThreadId: randomUUID(), pipe, ...(stop ? { ipcPipe } : {}) } });
  async function open(host, guide = true) {
    const { context_id, required_documents } = await host.call('context', { action: 'open', cwd, task: 'Disposable control contract' });
    for (const doc_id of [...required_documents.map(doc => doc.doc_id), ...(guide ? ['guide:codex'] : [])]) {
      let cursor;
      do {
        cursor = (await host.call('read', { context_id, source: { kind: 'document', doc_id }, ...(cursor ? { cursor } : {}) })).next_cursor;
      } while (cursor);
    }
    return context_id;
  }
  return { createHost, open, sends, stateDirectory, interrupts, owner, turn };
}

async function target(host, context_id) {
  const info = await host.call('codex_status', { context_id, thread_id });
  return {
    context_id, thread_id, execution_backend: 'desktop', backend_instance_id: info.backend_instance_id,
    expected_title: title, expected_baseline_turn_id: baseline, message: 'One authorized synthetic turn',
  };
}

test('Desktop control checks guide, exact identity and baseline before delivery and deduplicates the accepted request', async t => {
  const { createHost, open, sends, stateDirectory } = await fixture(t);
  const host = createHost();
  const context_id = await open(host);
  const catalog = await host.call('discover', { context_id, kind: 'tools', query: 'codex_' });
  assert.deepEqual(catalog.tools.map(tool => tool.name).sort(), [
    'codex_list', 'codex_read', 'codex_resume', 'codex_send', 'codex_start', 'codex_status', 'codex_stop', 'codex_watch',
  ]);
  const request = { ...await target(host, context_id), operation_id: 'desktop-send' };
  const unread = await open(host, false);
  await assert.rejects(host.call('codex_send', { ...request, context_id: unread }), { code: 'READ_REQUIRED' });
  await assert.rejects(host.call('codex_send', { ...request, expected_title: 'Wrong thread title' }), { code: 'CODEX_TITLE_MISMATCH' });
  await assert.rejects(host.call('codex_send', { ...request, expected_baseline_turn_id: 'older-turn' }), { code: 'CODEX_BASELINE_CHANGED' });
  await assert.rejects(host.call('codex_send', { ...request, backend_instance_id: 'retired-desktop' }), { code: 'CODEX_BACKEND_CHANGED' });
  assert.equal(sends.length, 0);
  const [first, second] = await Promise.all([
    host.call('codex_send', request),
    host.call('codex_send', { ...request, message: 'Duplicate text is not compared' }),
  ]);
  assert.equal(sends.length, 1);
  const accepted = [first, second].find(value => !value.deduplicated);
  const duplicate = [first, second].find(value => value.deduplicated);
  assert.equal(accepted.delivery_state, 'accepted');
  assert.equal(accepted.execution_complete, false);
  assert.equal(accepted.native_turn_id, null);
  assert.equal(duplicate.message_content_verified, false);
  const receipt = await host.call('job', { action: 'status', operation_id: request.operation_id });
  assert.equal(receipt.result.delivery_state, 'accepted');
  const persisted = await readFile(path.join(stateDirectory, 'state.json'), 'utf8');
  assert.doesNotMatch(persisted, /One authorized synthetic turn|Duplicate text is not compared/);
});

test('a Desktop disconnect after native dispatch leaves a recoverable unknown without resending', async t => {
  const { createHost, open, sends } = await fixture(t, { disconnect: true });
  const host = createHost();
  const request = { ...await target(host, await open(host)), operation_id: 'desktop-unknown' };
  const result = await host.call('codex_send', request);
  assert.equal(result.delivery_state, 'unknown');
  assert.equal(result.automatic_retry_safe, false);
  assert.equal(sends.length, 1);
  const restarted = createHost();
  const receipt = await restarted.call('job', { action: 'status', operation_id: request.operation_id });
  assert.equal(receipt.dispatch_state, 'unknown');
  assert.equal(receipt.result.delivery_state, 'unknown');
  const duplicate = await restarted.call('codex_send', { ...request, context_id: await open(restarted) });
  assert.equal(duplicate.delivery_state, 'unknown');
  assert.equal(duplicate.deduplicated, true);
  assert.equal(sends.length, 1);
});

test('watch cancellation stops observation only', async t => {
  const { createHost, open, interrupts } = await fixture(t, { stop: true });
  const host = createHost();
  const { message, ...request } = await target(host, await open(host));
  const watch = await host.call('codex_watch', {
    ...request, native_turn_id: baseline, operation_id: 'observe-before-stop',
  });
  assert.equal(watch.cancel_scope, 'observation_only');
  const cancelled = await host.call('job', { action: 'cancel', job_id: watch.job_id });
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(interrupts.length, 0);
  assert.equal((await host.call('codex_status', { context_id: request.context_id, thread_id })).thread.status.type, 'active');
});

test('explicit Desktop stop uses the discovered owner and deduplicates the interrupt', async t => {
  const { createHost, open, interrupts, owner } = await fixture(t, { stop: true });
  const host = createHost();
  const { message, ...request } = await target(host, await open(host));
  const control = { ...request, operation_id: 'explicit-stop' };
  const stopped = await host.call('codex_stop', control);
  assert.equal(stopped.delivery_state, 'accepted');
  assert.equal(stopped.native_turn_id, baseline);
  assert.equal(stopped.stop_confirmed, true);
  assert.equal(interrupts.length, 1);
  assert.equal(interrupts[0].method, 'thread-follower-interrupt-turn');
  assert.equal(interrupts[0].targetClientId, owner);
  assert.deepEqual(interrupts[0].params, { conversationId: thread_id, mode: 'user-stop' });
  assert.equal((await host.call('codex_stop', control)).deduplicated, true);
  assert.equal(interrupts.length, 1);
});

test('watch records only the exact native turn and pages durable observations', async t => {
  const { createHost, open, turn, interrupts } = await fixture(t, { stop: true });
  const host = createHost();
  const { message, ...request } = await target(host, await open(host));
  const operation_id = 'watch-native-terminal';
  const watch = await host.call('codex_watch', { ...request, operation_id, native_turn_id: baseline });
  assert.equal(watch.status, 'running');
  const first = await host.call('job', { action: 'read', job_id: watch.job_id });
  assert.deepEqual(first.events.map(event => event.native_status), ['inProgress']);
  assert.ok(first.next_cursor);
  turn.status = 'completed';
  const finished = await host.call('job', { action: 'status', job_id: watch.job_id, wait_ms: 3000 });
  assert.equal(finished.status, 'completed');
  assert.equal(finished.native_turn_id, baseline);
  const restarted = createHost();
  const second = await restarted.call('job', { action: 'read', job_id: watch.job_id, cursor: first.next_cursor });
  assert.deepEqual(second.events.map(event => event.native_status), ['completed']);
  assert.equal(second.eof, true);
  assert.equal(interrupts.length, 0);
});

test('an absent native Desktop stop pipe refuses before reserving a writer operation', async t => {
  const { createHost, open, interrupts } = await fixture(t, { stop: true, ipc: false });
  const host = createHost();
  const { message, ...request } = await target(host, await open(host));
  const operation_id = 'missing-desktop-stop';
  await assert.rejects(host.call('codex_stop', { ...request, operation_id }), { code: 'CODEX_CAPABILITY_UNAVAILABLE' });
  await assert.rejects(host.call('job', { action: 'status', operation_id }), { code: 'JOB_NOT_FOUND' });
  assert.equal(interrupts.length, 0);
});

test('a watch keeps its exact native identity if the initial state update fails after reserving', async t => {
  const { createHost, open } = await fixture(t, { stop: true });
  const host = createHost();
  const { message, ...request } = await target(host, await open(host));
  const operation_id = 'watch-failed-initial-update';
  host.state.store.updateOperation = () => { throw new Error('Synthetic persistence failure after reservation'); };
  await assert.rejects(host.call('codex_watch', { ...request, operation_id, native_turn_id: baseline }), /Synthetic persistence failure/);
  const restarted = createHost();
  const status = await restarted.call('job', { action: 'status', operation_id });
  assert.equal(status.status, 'unknown');
  assert.equal(status.native_turn_id, baseline);
  const first = await restarted.call('job', { action: 'read', job_id: status.job_id });
  assert.deepEqual(first.events.map(event => event.native_status), ['inProgress']);
});
