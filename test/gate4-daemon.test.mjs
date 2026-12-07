import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UnionHost } from '../dist/host.js';

const harnessDirectory = fileURLToPath(new URL('../harness/', import.meta.url));
const threadId = '09c0e855-adaa-4844-b76b-e9fd0eeab65b';
const windows = { skip: process.platform !== 'win32' };

async function fixture(t, { desktop = false, desktopUnavailable = false, timeoutMs = 3000, managedAlias = false } = {}) {
  const home = await mkdtemp(path.join(tmpdir(), 'union-daemon-'));
  const cwd = path.join(home, 'project');
  const daemon = path.join(home, 'app-server-daemon');
  const sessions = path.join(home, 'sessions');
  const bin = managedAlias ? path.join(home, 'release') : home;
  const executable = path.join(managedAlias ? path.join(home, 'current') : home, 'codex.exe');
  let host;
  await Promise.all([mkdir(cwd), mkdir(daemon), mkdir(sessions), mkdir(path.join(home, 'app-server-control'))]);
  const rollout = path.join(sessions, 'fixture.jsonl');
  await writeFile(rollout, JSON.stringify({
    type: 'turn_context',
    payload: { turn_id: 'historical-turn', cwd, model: 'existing-model', effort: 'low', approval_policy: 'never', sandbox_policy: {type:'read-only',network_access:false} },
  }) + '\n');
  if (managedAlias) { await mkdir(bin); await symlink(bin, path.join(home, 'current'), 'junction'); }
  await copyFile(process.execPath, path.join(bin, 'codex.exe'));
  const original = spawn(executable, ['-e', 'process.stdin.resume()'], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
  const exited = once(original, 'close');
  t.after(async () => {
    await host?.shutdown();
    original.stdin.end();
    await exited;
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const powerShell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const started = execFileSync(powerShell, ['-NoProfile', '-NonInteractive', '-Command',
    '(Get-Process -Id ([int]$env:UNION_TEST_PID)).StartTime.ToFileTimeUtc()'], {
    env: { ...process.env, UNION_TEST_PID: String(original.pid) }, encoding: 'utf8', windowsHide: true,
  }).trim();
  const marker = path.join(daemon, 'daemon.pid');
  await writeFile(marker, JSON.stringify({ pid: original.pid, processStartTime: started }));
  const calls = path.join(home, 'calls');
  const daemonState = path.join(home, 'owner-state');
  const modeFile = path.join(home, 'reply-mode');
  const proxyPidFile = path.join(home, 'proxy-pid');
  await writeFile(daemonState, 'notLoaded');
  await writeFile(modeFile, '');
  await writeFile(calls, '');
  await writeFile(path.join(home, 'app-server'), `
    const { createHash } = require('node:crypto');
    const { appendFileSync, readFileSync, writeFileSync } = require('node:fs');
    const args = process.argv.slice(2);
    if (args[0] !== 'proxy' || args[1] !== '--sock' || !args[2].endsWith('app-server-control.sock')) process.exit(2);
    writeFileSync(${JSON.stringify(proxyPidFile)}, String(process.pid));
    let buffer = Buffer.alloc(0);
    let upgraded = false;
    function send(value) {
      const data = Buffer.from(JSON.stringify(value));
      const header = data.length < 126 ? Buffer.from([129, data.length]) : Buffer.from([129, 126, data.length >> 8, data.length & 255]);
      process.stdout.write(Buffer.concat([header, data]));
    }
    process.stdin.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!upgraded) {
        const end = buffer.indexOf('\\r\\n\\r\\n');
        if (end < 0) return;
        const request = buffer.subarray(0, end).toString();
        buffer = buffer.subarray(end + 4);
        if (!request.startsWith('GET / HTTP/1.1\\r\\n')) process.exit(3);
        const key = /Sec-WebSocket-Key: ([^\\r\\n]+)/i.exec(request)[1];
        const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
        process.stdout.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n');
        upgraded = true;
      }
      while (buffer.length >= 6) {
        const op = buffer[0] & 15;
        if (op === 8) { process.stdin.pause(); return; }
        const extra = (buffer[1] & 127) === 126 ? 2 : 0;
        if (buffer.length < 6 + extra) return;
        const size = extra ? buffer.readUInt16BE(2) : buffer[1] & 127;
        const start = 6 + extra;
        if (buffer.length < start + size) return;
        const data = buffer.subarray(start, start + size);
        for (let i = 0; i < data.length; i++) data[i] ^= buffer[2 + extra + i % 4];
        buffer = buffer.subarray(start + size);
        const message = JSON.parse(data.toString());
        appendFileSync(${JSON.stringify(calls)}, message.method + '\\n');
        if (message.id === undefined) continue;
        const state = readFileSync(${JSON.stringify(daemonState)}, 'utf8');
        const mode = readFileSync(${JSON.stringify(modeFile)}, 'utf8');
        const thread = { id: ${JSON.stringify(threadId)}, name: 'Daemon title', cwd: ${JSON.stringify(cwd)}, status: { type: state },
          path: ${JSON.stringify(rollout)}, model: 'existing-model', modelProvider: 'fixture-provider', reasoningEffort: 'low' };
        if (mode === 'foreign-kind') thread.kind = 'chatgpt';
        if (mode === 'foreign-host') thread.hostId = 'other-host';
        if (mode === 'control-extended-path') thread.path = require('node:path').win32.toNamespacedPath(thread.path);
        const turnId = message.params.cursor === 'next-turn' ? 'older-turn' : state === 'active' && mode.startsWith('control') ? 'delivered-turn' : 'historical-turn';
        const results = {
          initialize: { serverInfo: { name: 'fixture daemon' } },
          'thread/list': { data: [mode === 'scoped-page' && !message.params.cursor ? {...thread, cwd: ${JSON.stringify(home)}} : thread], nextCursor: message.params.cursor ? null : 'daemon-more' },
          'thread/read': { thread },
          'thread/loaded/list': { data: state === 'notLoaded' ? [] : [thread.id], nextCursor: null },
          'thread/turns/list': { data: [{ id: turnId, status: turnId === 'delivered-turn' ? 'inProgress' : 'completed', items: [] }], nextCursor: message.params.cursor ? null : 'next-turn' },
          'thread/items/list': { data: [{ turnId: message.params.turnId, item: {type:'userMessage',content:[{type:'text',text:message.params.cursor ? 'Second item' : 'History only'}]} }], nextCursor: message.params.cursor ? null : 'next-item' },
          'thread/resume': { thread, cwd: thread.cwd, model: mode === 'control-wrong-settings' ? 'changed-model' : thread.model,
            modelProvider: thread.modelProvider, reasoningEffort: thread.reasoningEffort, approvalPolicy: 'never', sandbox: {type:'readOnly',networkAccess:false} },
          'turn/start': { turn: { id: 'delivered-turn', status: 'inProgress' } },
          'turn/steer': { turnId: 'delivered-turn' },
          'turn/interrupt': {},
          'thread/goal/get': { goal: null },
          'thread/backgroundTerminals/clean': {},
        };
        if (!Object.hasOwn(results, message.method)) process.exit(4);
        if (message.method === 'thread/resume') {
          if (message.params.threadId !== thread.id || message.params.excludeTurns !== true || Object.keys(message.params).length !== 2) process.exit(6);
          if (state === 'notLoaded') writeFileSync(${JSON.stringify(daemonState)}, 'idle');
        }
        if (message.method === 'turn/start') {
          if (message.params.threadId !== thread.id || state !== 'idle' || !message.params.input[0].text) process.exit(7);
          writeFileSync(${JSON.stringify(daemonState)}, 'active');
        }
        if (message.method === 'turn/steer' && (message.params.threadId !== thread.id || message.params.expectedTurnId !== 'delivered-turn')) process.exit(8);
        if (message.method === 'turn/interrupt') {
          if (message.params.threadId !== thread.id || message.params.turnId !== 'delivered-turn') process.exit(9);
          writeFileSync(${JSON.stringify(daemonState)}, 'idle');
          writeFileSync(${JSON.stringify(modeFile)}, 'control-interrupted');
        }
        if (mode === 'control-interrupted' && message.method === 'thread/turns/list') results[message.method].data = [{ id: 'delivered-turn', status: 'interrupted', items: [] }];
        if (mode === 'missing:' + message.method) delete results[message.method].nextCursor;
        if (message.method === 'thread/list') {
          if (mode === 'disconnect') process.exit(5);
          if (mode === 'timeout') continue;
          if (mode === 'restart') writeFileSync(${JSON.stringify(marker)}, JSON.stringify({pid:1,processStartTime:'100000000000000000'}));
          if (mode === 'oversize') {
            const head = Buffer.from([129,127,0,0,0,0,0,0,0,0]);
            head.writeBigUInt64BE(8388609n, 2);
            process.stdout.write(head);
            continue;
          }
        }
        send({ method: 'thread/status/changed', params: {} });
        send({ id: message.id, result: results[message.method] });
      }
    });
  `);
  const desktopState = { type: 'active' };
  const desktopOptions = desktop ? await desktopFixture(t, cwd, desktopState) : undefined;
  if (desktopUnavailable) desktopOptions.pipe += '-unavailable';
  host = new UnionHost({
    harnessDirectory, stateDirectory: path.join(home, 'union-state'), codexDaemon: { home, executable, timeoutMs },
    ...(desktopOptions ? { codexDesktop: desktopOptions } : {}),
  });
  const open = await host.call('context', { action: 'open', task: 'Observe a disposable app-server proxy', cwd });
  const context_id = open.context_id;
  for (const doc_id of [...open.required_documents.map(doc => doc.doc_id), 'guide:codex']) {
    let cursor;
    do {
      cursor = (await host.call('read', { context_id, source: { kind: 'document', doc_id }, ...(cursor ? { cursor } : {}) })).next_cursor;
    } while (cursor);
  }
  return { host, context_id, marker, original, calls, daemonState, desktopState, modeFile, proxyPidFile };
}

async function desktopFixture(t, cwd, status) {
  const pipe = '\\\\.\\pipe\\union-daemon-owner-' + randomUUID();
  const sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    let buffer = Buffer.alloc(0);
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length < 4 || buffer.length < buffer.readUInt32LE() + 4) return;
      const size = buffer.readUInt32LE();
      const request = JSON.parse(buffer.subarray(4, size + 4));
      buffer = buffer.subarray(size + 4);
      const data = { thread: { id: threadId, cwd, title: 'Daemon title', status }, turns: [] };
      const result = request.method === 'tools/list'
        ? { tools: [{ name: 'read_thread', namespace: 'codex_app' }] }
        : { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(data) }] };
      const body = Buffer.from(JSON.stringify({ id: request.id, jsonrpc: '2.0', result }));
      const header = Buffer.alloc(4);
      header.writeUInt32LE(body.length);
      socket.write(Buffer.concat([header, body]));
    });
  });
  await new Promise((resolve, reject) => server.listen(pipe, resolve).once('error', reject));
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  });
  return { callerThreadId: randomUUID(), pipe };
}

test('the pinned daemon proxy serves genuine cursors and notLoaded history without sending control commands', windows, async t => {
  const { host, context_id, calls } = await fixture(t);
  const query = { context_id, execution_backend: 'daemon' };
  const list = await host.call('codex_list', query);
  assert.equal(list.threads[0].id, threadId);
  assert.equal(list.pagination.next_cursor, 'daemon-more');
  const second = await host.call('codex_list', { ...query, cursor: list.pagination.next_cursor });
  assert.equal(second.pagination.has_more, false);
  const read = await host.call('codex_read', {
    ...query, thread_id: threadId, backend_instance_id: list.backend_instance_id,
  });
  assert.equal(read.thread.title, 'Daemon title');
  assert.equal(read.thread.status.type, 'notLoaded');
  assert.equal(read.live_status_confirmed, false);
  assert.equal(read.turns[0].messages[0].text, 'History only');
  assert.equal(read.turns[0].next_item_cursor, 'next-item');
  const older = await host.call('codex_read', { ...query, thread_id: threadId, cursor: read.pagination.next_cursor });
  assert.equal(older.turns[0].id, 'older-turn');
  assert.equal(older.pagination.has_more, false);
  const more = await host.call('codex_read', {
    ...query, thread_id: threadId, turn_id: read.turns[0].id, item_cursor: read.turns[0].next_item_cursor,
  });
  assert.equal(more.turns[0].messages[0].text, 'Second item');
  assert.equal(more.turns[0].next_item_cursor, null);
  const methods = await readFile(calls, 'utf8');
  assert.match(methods, /thread\/turns\/list/);
  assert.doesNotMatch(methods, /resume|turn\/start|compact/);
});

test('batch daemon snapshots preserve historical ownership, coverage and unavailable peer isolation', windows, async t => {
  const {host,context_id,calls}=await fixture(t,{desktop:true,desktopUnavailable:true});
  const r=await host.call('codex_status',{context_id,targets:[
    {thread_id:threadId,execution_backend:'daemon'}, {thread_id:threadId,execution_backend:'desktop'},
  ]});
  assert.equal(r.results[0].snapshot.native_state,'notLoaded');
  assert.equal(r.results[0].snapshot.public_text_state,'not_observed');
  assert.equal(r.results[0].snapshot.continuation.item_order,'desc');
  assert.equal(r.results[1].observation_state,'unavailable');
  assert.doesNotMatch(await readFile(calls,'utf8'),/resume|turn\/start|steer|interrupt|load|wake/);
});

test('a managed current junction still verifies the native executable identity without starting or waking threads', windows, async t => {
  const { host, context_id, calls } = await fixture(t, { managedAlias: true });
  const status = await host.call('codex_status', { context_id, thread_id: threadId, execution_backend: 'daemon' });
  assert.equal(status.thread.status.type, 'notLoaded');
  assert.doesNotMatch(await readFile(calls, 'utf8'), /resume|turn\/start|steer|interrupt|load|wake/);
});

test('a stale daemon PID-file identity refuses before starting a proxy', windows, async t => {
  const { host, context_id, marker, original, calls } = await fixture(t);
  await writeFile(marker, JSON.stringify({ pid: original.pid, processStartTime: '100000000000000000' }));
  await assert.rejects(host.call('codex_list', { context_id, execution_backend: 'daemon' }),
    { code: 'CODEX_DAEMON_IDENTITY_UNCONFIRMED' });
  assert.equal(await readFile(calls, 'utf8'), '');
});

test('explicit readonly Desktop queries survive an unverified daemon without weakening controls', windows, async t => {
  const { host, context_id, marker, original, calls } = await fixture(t, { desktop: true });
  await writeFile(marker, JSON.stringify({ pid: original.pid, processStartTime: '100000000000000000' }));
  const query = { context_id, thread_id: threadId, execution_backend: 'desktop' };
  let status;
  for (const tool of ['codex_status', 'codex_read']) {
    const observed = await host.call(tool, query);
    assert.equal(observed.execution_backend, 'desktop');
    assert.equal(observed.thread.id, threadId);
    assert.equal(observed.live_status_confirmed, true);
    status = observed;
  }
  await assert.rejects(host.call('codex_status', { ...query, backend_instance_id: 'desktop:stale' }), { code: 'CODEX_BACKEND_CHANGED' });
  await assert.rejects(host.call('codex_read', { ...query, thread_id: randomUUID() }), { code: 'CODEX_THREAD_MISMATCH' });
  for (const execution_backend of [undefined, 'daemon']) {
    await assert.rejects(host.call('codex_status', { ...query, execution_backend }), { code: 'CODEX_DAEMON_IDENTITY_UNCONFIRMED' });
  }
  const target = { ...query, backend_instance_id: status.backend_instance_id, expected_title: status.thread.title, expected_baseline_turn_id: null };
  await assert.rejects(host.call('codex_send', { ...target, operation_id: 'unverified-peer-send', message: 'Never sent' }), { code: 'CODEX_DAEMON_IDENTITY_UNCONFIRMED' });
  await assert.rejects(host.call('codex_watch', { ...target, operation_id: 'unverified-peer-watch', native_turn_id: 'never-watched' }), { code: 'CODEX_DAEMON_IDENTITY_UNCONFIRMED' });
  assert.equal(await readFile(calls, 'utf8'), '', 'Desktop-only observations must not start a daemon proxy');
});

test('explicit readonly daemon queries survive a disconnected Desktop without falling back', windows, async t => {
  const { host, context_id, calls } = await fixture(t, { desktop: true, desktopUnavailable: true });
  const query = { context_id, thread_id: threadId, execution_backend: 'daemon' };
  let status;
  for (const tool of ['codex_status', 'codex_read']) {
    const observed = await host.call(tool, query);
    assert.equal(observed.execution_backend, 'daemon');
    assert.equal(observed.thread.id, threadId);
    status = observed;
  }
  await assert.rejects(host.call('codex_status', { ...query, backend_instance_id: 'daemon:stale' }), { code: 'CODEX_BACKEND_CHANGED' });
  for (const execution_backend of [undefined, 'desktop']) {
    await assert.rejects(host.call('codex_status', { ...query, execution_backend }), { code: 'CODEX_DISCONNECTED' });
  }
  await assert.rejects(host.call('codex_send', { ...query, backend_instance_id: status.backend_instance_id,
    expected_title: status.thread.title, expected_baseline_turn_id: 'historical-turn', operation_id: 'disconnected-peer-send', message: 'Never sent' }),
  { code: 'CODEX_DISCONNECTED' });
  assert.doesNotMatch(await readFile(calls, 'utf8'), /thread\/resume|turn\/start/);
});

test('automatic queries reject competing owners while explicit reads inspect only the selected backend', windows, async t => {
  const { host, context_id, daemonState, desktopState } = await fixture(t, { desktop: true });
  const query = { context_id, thread_id: threadId };
  assert.equal((await host.call('codex_status', query)).execution_backend, 'desktop');
  await writeFile(daemonState, 'idle');
  await assert.rejects(host.call('codex_status', query), { code: 'CODEX_BACKEND_OWNER_CONFLICT' });
  for (const execution_backend of ['desktop', 'daemon']) {
    const selected = await host.call('codex_status', { ...query, execution_backend });
    assert.equal(selected.execution_backend, execution_backend);
    assert.equal(selected.thread.status.type, execution_backend === 'desktop' ? 'active' : 'idle');
  }
  desktopState.type = 'notLoaded';
  const result = await host.call('codex_status', query);
  assert.equal(result.execution_backend, 'daemon');
  assert.equal(result.live_status_confirmed, true);
  const history = await host.call('codex_status', { ...query, execution_backend: 'desktop' });
  assert.equal(history.live_status_confirmed, false);
  assert.equal(history.thread.status.type, 'notLoaded');
});

test('daemon pages require an explicit native continuation field, including at EOF', windows, async t => {
  const { host, context_id, modeFile } = await fixture(t);
  const query = { context_id, execution_backend: 'daemon' };
  for (const method of ['thread/list', 'thread/turns/list', 'thread/items/list']) {
    await writeFile(modeFile, 'missing:' + method);
    const call = method === 'thread/list' ? host.call('codex_list', query) : host.call('codex_read', { ...query, thread_id: threadId });
    await assert.rejects(call, { code: 'CODEX_DAEMON_PROTOCOL_ERROR' });
  }
});

test('daemon can return a scoped empty page with native continuation', windows, async t => {
  const { host, context_id, modeFile } = await fixture(t);
  await writeFile(modeFile, 'scoped-page');
  const query = { context_id, execution_backend: 'daemon' };
  const first = await host.call('codex_list', query);
  assert.deepEqual(first.threads, []);
  assert.equal(first.pagination.has_more, true);
  const next = await host.call('codex_list', { ...query, cursor: first.pagination.next_cursor });
  assert.equal(next.threads[0].id, threadId);
});

test('daemon transport rejects an oversized payload from its header and reaps its proxy', windows, async t => {
  const { host, context_id, modeFile, proxyPidFile } = await fixture(t, { timeoutMs: 1000 });
  await writeFile(modeFile, 'oversize');
  await assert.rejects(host.call('codex_list', { context_id, execution_backend: 'daemon' }), { code: 'CODEX_DAEMON_PROTOCOL_ERROR' });
  await assertProxyGone(proxyPidFile);
});

test('daemon disconnect and timeout release the proxy, and a changed identity invalidates an in-flight result', windows, async t => {
  const { host, context_id, modeFile, proxyPidFile } = await fixture(t, { timeoutMs: 1000 });
  for (const [mode, code] of [['disconnect', 'CODEX_DAEMON_DISCONNECTED'], ['timeout', 'CODEX_DAEMON_TIMEOUT'], ['restart', 'CODEX_BACKEND_CHANGED']]) {
    await writeFile(modeFile, mode);
    await assert.rejects(host.call('codex_list', { context_id, execution_backend: 'daemon' }), { code });
    await assertProxyGone(proxyPidFile);
  }
});

async function assertProxyGone(pidFile) {
  const pid = Number(await readFile(pidFile, 'utf8'));
  for (let attempt = 0; attempt < 20; attempt++) {
    try { process.kill(pid, 0); }
    catch (error) {
      if (error.code === 'ESRCH') return;
      throw error;
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.fail('The owned proxy is still running after teardown.');
}

async function daemonControlTarget(host, context_id) {
  const before = await host.call('codex_status', { context_id, thread_id: threadId, execution_backend: 'daemon' });
  return {
    context_id, thread_id: threadId, execution_backend: 'daemon', backend_instance_id: before.backend_instance_id,
    expected_title: before.thread.title, expected_baseline_turn_id: before.latest_turn.id,
  };
}

test('daemon cold-load preserves settings and baseline, sends once, then steers and stops the original active turn', windows, async t => {
  const { host, context_id, modeFile, desktopState, calls } = await fixture(t, { desktop: true });
  desktopState.type = 'notLoaded';
  await writeFile(modeFile, 'control-extended-path');
  const target = await daemonControlTarget(host, context_id);
  const message = 'Authorized synthetic daemon delivery';
  const request = { ...target, operation_id: 'cold-resume', message };
  const sent = await host.call('codex_resume', request);
  assert.equal(sent.delivery_state, 'accepted');
  assert.equal(sent.native_turn_id, 'delivered-turn');
  assert.equal(sent.execution_complete, false);
  const duplicate = await host.call('codex_resume', { ...request, message: 'Do not deliver duplicate' });
  assert.equal(duplicate.deduplicated, true);
  const active = { ...target, expected_baseline_turn_id: sent.native_turn_id };
  const steered = await host.call('codex_send', { ...active, operation_id: 'active-steer', message });
  assert.equal(steered.native_turn_id, sent.native_turn_id);
  const stopped = await host.call('codex_stop', { ...active, operation_id: 'daemon-stop' });
  assert.equal(stopped.delivery_state, 'accepted');
  assert.equal(stopped.stop_confirmed, true);
  assert.equal(stopped.native_turn_id, sent.native_turn_id);
  assert.equal((await host.call('job', { action: 'status', operation_id: request.operation_id })).result.native_turn_id, 'delivered-turn');
  const methods = await readFile(calls, 'utf8');
  for (const method of ['turn/start', 'turn/steer', 'turn/interrupt']) assert.equal(methods.split('\n').filter(name => name === method).length, 1);
  assert.doesNotMatch(methods, /compact|thread\/start/);
});

test('the daemon sends no message when Desktop owns the target or restored settings differ', windows, async t => {
  const { host, context_id, modeFile, desktopState, calls } = await fixture(t, { desktop: true });
  const target = await daemonControlTarget(host, context_id);
  const request = { ...target, operation_id: 'settings-mismatch', message: 'Never delivered' };
  await assert.rejects(host.call('codex_resume', request), { code: 'CODEX_BACKEND_OWNER_CONFLICT' });
  assert.doesNotMatch(await readFile(calls, 'utf8'), /thread\/resume/);
  desktopState.type = 'notLoaded';
  await writeFile(modeFile, 'control-wrong-settings');
  const refused = await host.call('codex_resume', request);
  assert.equal(refused.delivery_state, 'not-sent');
  assert.equal(refused.error_code, 'CODEX_RESUME_SETTINGS_CHANGED');
  assert.doesNotMatch(await readFile(calls, 'utf8'), /turn\/start|turn\/steer/);
  assert.equal((await host.call('codex_resume', request)).deduplicated, true);
});

test('exact daemon reads and controls refuse nonlocal or non-Codex thread identities', windows, async t => {
  const { host, context_id, modeFile, desktopState, calls } = await fixture(t, { desktop: true });
  desktopState.type = 'notLoaded';
  const target = await daemonControlTarget(host, context_id);
  const query = { context_id, thread_id: threadId, execution_backend: 'daemon' };
  for (const mode of ['foreign-kind', 'foreign-host']) {
    await writeFile(modeFile, mode);
    await assert.rejects(host.call('codex_status', query), { code: 'CODEX_THREAD_MISMATCH' });
    await assert.rejects(host.call('codex_read', query), { code: 'CODEX_THREAD_MISMATCH' });
    await assert.rejects(host.call('codex_send', { ...target, operation_id: mode, message: 'Never dispatched' }), { code: 'CODEX_THREAD_MISMATCH' });
  }
  assert.doesNotMatch(await readFile(calls, 'utf8'), /thread\/resume|turn\/start/);
});

test('daemon watch polls the same proxy and releases it on observation cancellation', windows, async t => {
  const { host, context_id, daemonState, desktopState, modeFile, calls, proxyPidFile } = await fixture(t, { desktop: true });
  desktopState.type = 'notLoaded';
  await writeFile(modeFile, 'control-original');
  await writeFile(daemonState, 'active');
  const target = await daemonControlTarget(host, context_id);
  const watch = await host.call('codex_watch', {
    ...target, native_turn_id: 'delivered-turn', operation_id: 'persistent-observer', timeout_ms: 5000,
  });
  const prior = (await readFile(calls, 'utf8')).trim().split('\n');
  let methods;
  for (let attempt = 0; attempt < 40; attempt++) {
    methods = (await readFile(calls, 'utf8')).trim().split('\n');
    if (methods.filter(method => method === 'thread/turns/list').length > prior.filter(method => method === 'thread/turns/list').length) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(methods.length > prior.length, 'the watch must reach its next native poll');
  assert.equal(methods.filter(method => method === 'initialize').length, prior.filter(method => method === 'initialize').length);
  const cancelled = await host.call('job', { action: 'cancel', job_id: watch.job_id });
  assert.equal(cancelled.status, 'cancelled');
  await assertProxyGone(proxyPidFile);
});
