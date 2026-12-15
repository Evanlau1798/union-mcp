import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { WorkCodex } from '../dist/work-codex.js';

async function fixture(t, write = false) {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), 'work-codex-')));
  const cwd = path.join(home, 'project');
  await mkdir(cwd);
  const env = { CODEX_HOME: home, UNION_CODEX_DAEMON_EXECUTABLE: process.execPath,
    UNION_CODEX_DAEMON_HOME: home, UNION_MCP_WORK_ROOT: write ? cwd : undefined,
    CODEX_THREAD_ID: randomUUID(), UNION_CODEX_CALLER_THREAD_ID: randomUUID() };
  const previous = { ...process.env };
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  const thread = { id: randomUUID(), cwd, status: { type: 'idle' } };
  const turn = { id: randomUUID(), status: 'inProgress' };
  const task = { id: 'task', title: 'hello', cwd, thread_id: null };
  const sandbox = write ? { type: 'workspaceWrite', writableRoots: [], networkAccess: false,
    excludeTmpdirEnvVar: true, excludeSlashTmp: true } : { type: 'readOnly', networkAccess: false };
  const session = { thread, cwd, sandbox, approvalPolicy: 'never' };
  const replies = {
    initialize: { userAgent: 'codex/0.177.1', codexHome: home },
    'config/read': { config: { windows: null, sandbox_mode: null } },
    'thread/read': { thread: { ...thread, status: { type: 'notLoaded' } } },
    'thread/start': session, 'thread/resume': session, 'turn/start': { turn },
    'turn/steer': { turnId: turn.id }, 'turn/interrupt': {},
  };
  const calls = [], events = [], children = [];
  const send = data => children.at(-1).stdout.write(JSON.stringify(data) + '\n');
  const notify = (method, params) => send({ method, params: { threadId: thread.id, turnId: turn.id, ...params } });
  const spawn = t.mock.method(childProcess, 'spawn', (exe, args, options) => {
    assert.equal(exe, process.execPath);
    assert.equal(args[0], 'app-server');
    assert.ok(!options.shell && options.windowsHide);
    assert.equal(options.env.CODEX_THREAD_ID, undefined);
    assert.equal(options.env.UNION_CODEX_CALLER_THREAD_ID, undefined);
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), exitCode: null, signalCode: null,
      kill() { this.stdin.end(); },
    });
    children.push(child);
    createInterface({ input: child.stdin }).on('line', line => {
      const request = JSON.parse(line);
      calls.push(request);
      const reply = replies[request.method];
      if (typeof reply === 'function') reply(request);
      else if (reply) send({ id: request.id, result: reply });
    });
    child.stdin.once('end', () => {
      child.stdout.end();
      child.exitCode = 0;
      child.emit('close', 0);
    });
    return child;
  });
  syncBuiltinESMExports();
  const client = new WorkCodex();
  const start = () => client.start(task, event => events.push(event));
  t.after(async () => {
    try { await client.close(); }
    finally {
      spawn.mock.restore();
      syncBuiltinESMExports();
      for (const key of Object.keys(env)) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
      await rm(home, { recursive: true, force: true });
    }
    assert.ok(children.every(child => child.exitCode === 0));
  });
  return { home, cwd, thread, turn, task, sandbox, replies, calls, events, children, send, notify, client, start };
}

test('acknowledges the new turn, routes only its public items and preserves native message phases', async t => {
  const { start, client, task, calls, thread, turn, events, notify, replies, send } = await fixture(t);
  replies['turn/start'] = ({ id }) => {
    notify('item/completed', { item: { type: 'agentMessage', phase: 'commentary', text: '正在檢查' } });
    send({ id, result: { turn } });
  };
  await start();
  assert.deepEqual(calls.map(x => x.method), ['initialize', 'initialized', 'thread/start', 'turn/start']);
  assert.equal(calls[2].params.sandbox, 'read-only');
  assert.equal(calls[2].params.approvalPolicy, 'never');
  assert.equal(calls[3].params.threadId, thread.id);
  assert.equal(calls[3].params.input[0].text, task.title);
  assert.equal(events[0].status, 'running');
  assert.equal(events[0].thread_id, thread.id);
  await assert.rejects(start());
  await assert.rejects(client.start({ ...task, id: 'other', thread_id: thread.id }, () => {}));
  notify('turn/completed', { turn: { id: 'other', status: 'completed' } });
  const secret = { type: 'agentMessage', text: 'hidden' };
  notify('item/completed', { threadId: randomUUID(), item: secret });
  notify('item/completed', { turnId: 'other', item: secret });
  for (const item of [
    { ...secret, phase: 'analysis' }, { type: 'reasoning', text: 'hidden' },
    { type: 'agentMessage', text: 'hello' },
    { type: 'commandExecution', status: 'completed', command: 'pwd', aggregatedOutput: 'hidden' },
    { type: 'fileChange', status: 'completed', changes: [{ path: 'a.ts', diff: 'hidden' }] },
    { type: 'webSearch', query: 'typescript' },
    { type: 'mcpToolCall', status: 'completed', server: 'local', tool: 'read', arguments: 'hidden' },
    { type: 'plan', text: 'check' },
    { type: 'agentMessage', text: '完成', phase: 'final_answer' },
  ]) notify('item/completed', { item });
  notify('turn/completed', { turn: { ...turn, status: 'completed' } });
  assert.deepEqual(events.map(e => e.kind),
    ['status', 'commentary', 'message', 'tool', 'file', 'search', 'mcp', 'plan', 'result', 'status']);
  assert.equal(events[1].text, '正在檢查');
  assert.equal(events.at(-2).text, '完成');
  assert.equal(events.at(-1).status, 'completed');
  assert.doesNotMatch(JSON.stringify(events), /hidden/);
  await assert.rejects(client.steer(task.id, 'late'));
});

test('preflights history, bounds workspace writes and steers and stops the confirmed turn', async t => {
  const { client, task, calls, thread, turn, start, notify, events, sandbox } = await fixture(t, true);
  task.thread_id = thread.id;
  await start();
  assert.deepEqual(calls.filter(x => x.method !== 'config/read').map(x => x.method),
    ['initialize', 'initialized', 'thread/read', 'thread/resume', 'turn/start']);
  assert.equal(calls[2].params.threadId, thread.id);
  assert.equal(calls.at(-2).params.threadId, thread.id);
  assert.equal(calls.at(-2).params.sandbox, 'workspace-write');
  if (process.platform === 'win32') assert.equal(calls.at(-2).params.config['windows.sandbox'], 'unelevated');
  assert.deepEqual(calls.at(-1).params.sandboxPolicy, sandbox);
  await client.steer(task.id, 'update');
  assert.equal(calls.at(-1).params.expectedTurnId, turn.id);
  assert.equal(calls.at(-1).params.input[0].text, 'update');
  await client.stop(task.id);
  assert.equal(calls.at(-1).method, 'turn/interrupt');
  assert.deepEqual(calls.at(-1).params, { threadId: thread.id, turnId: turn.id });
  assert.ok(!events.some(event => event.status === 'stopped'));
  notify('turn/completed', { turn: { ...turn, status: 'interrupted' } });
  assert.equal(events.at(-1).status, 'stopped');
});

test('rejects invalid cwd, junction escape, invalid identity and an active or foreign history before resume', async t => {
  const { task, thread, replies, home, cwd, calls, start, children } = await fixture(t, true);
  const link = path.join(cwd, 'escape');
  await symlink(home, link, 'junction');
  for (task.cwd of [link, home, '.', path.join(cwd, 'missing')]) await assert.rejects(start());
  task.cwd = cwd;
  task.thread_id = 'oops';
  await assert.rejects(start());
  for (task.thread_id of [process.env.CODEX_THREAD_ID, process.env.UNION_CODEX_CALLER_THREAD_ID]) {
    await assert.rejects(start());
  }
  assert.equal(children.length, 0);
  task.thread_id = thread.id;
  for (const patch of [{ id: randomUUID() }, { cwd: home }, { hostId: 'remote' }, { status: { type: 'active' } }]) {
    replies['thread/read'] = { thread: { ...thread, ...patch } };
    await assert.rejects(start());
  }
  assert.equal(calls.filter(x => x.method === 'thread/read').length, 4);
  assert.ok(!calls.some(x => x.method === 'thread/resume'));
});

test('refuses unverified home, changed thread, cwd or sandbox and unsupported operations without leaking errors', async t => {
  const { task, home, thread, replies, calls, start, send } = await fixture(t);
  const init = replies.initialize;
  replies.initialize = { ...init, codexHome: task.cwd };
  await assert.rejects(start());
  assert.equal(calls.length, 1);
  replies.initialize = init;
  task.thread_id = thread.id;
  const session = replies['thread/resume'];
  for (const patch of [{ thread: { ...thread, id: randomUUID() } }, { cwd: home },
    { sandbox: { type: 'dangerFullAccess' } }, { sandbox: { type: 'readOnly', networkAccess: true } }]) {
    replies['thread/resume'] = { ...session, ...patch };
    await assert.rejects(start());
  }
  assert.ok(!calls.some(x => x.method === 'turn/start'));
  replies['thread/resume'] = ({ id }) => send({ id, error: { code: -32601, message: 'hidden' } });
  await assert.rejects(start(), { code: 'UNSUPPORTED_CAPABILITY' });
});

test('denies approvals, rejects mismatched steer receipts and interrupts on close only once', async t => {
  const { start, task, calls, thread, turn, replies, client, send, events } = await fixture(t);
  await start();
  assert.equal(events[0]?.status, 'running');
  const params = { threadId: thread.id, turnId: turn.id };
  send({ id: 7, method: 'item/commandExecution/requestApproval', params });
  assert.equal(calls.at(-1).result.decision, 'decline');
  send({ id: 8, method: 'item/permissions/requestApproval', params });
  assert.deepEqual(calls.at(-1).result.permissions, {});
  send({ id: 9, method: 'unknown', params });
  assert.equal(calls.at(-1).error.code, -32601);
  assert.ok(events.some(e => e.kind === 'status' && /declin/i.test(e.text)));
  replies['turn/steer'] = { turnId: randomUUID() };
  await assert.rejects(client.steer(task.id, 'test'));
  await Promise.all([client.close(), client.close()]);
  assert.equal(calls.filter(x => x.method === 'turn/interrupt').length, 1);
  await assert.rejects(start());
});

test('reports a lost turn as unknown and never repeats the request', async t => {
  const { start, children, events, calls } = await fixture(t);
  await start();
  assert.equal(children.length, 1);
  children[0].stdout.write('broken\n');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(events.at(-1).status, 'unknown');
  assert.equal(calls.filter(x => x.method === 'turn/start').length, 1);
});

test('a closed output pipe ends the task even if the child is still alive', async t => {
  const { start, children, events } = await fixture(t);
  await start();
  children[0].stdout.end();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(events.at(-1).status, 'unknown');
  assert.equal(children[0].stdin.writableEnded, true);
});

test('a native interrupt event can precede the RPC receipt, with no duplicate terminal status', async t => {
  const { start, task, replies, notify, turn, client, events } = await fixture(t);
  replies['turn/interrupt'] = () => notify('turn/completed', { turn: { ...turn, status: 'interrupted' } });
  await start();
  await client.stop(task.id);
  await client.close();
  assert.deepEqual(events.map(e => e.status), ['running', 'stopped']);
});

test('never silently grants extra writable roots or hides read-only fallback', async t => {
  const { start, home, replies, events, calls } = await fixture(t, true);
  const session = replies['thread/start'];
  session.sandbox.writableRoots = [home];
  await assert.rejects(start());
  assert.ok(!calls.some(x => x.method === 'turn/start'));
  session.sandbox = { type: 'readOnly', networkAccess: false };
  await start();
  assert.match(events.map(event => event.text).join(' '), /read-only/i);
  assert.equal(calls.at(-1).params.sandboxPolicy.type, 'readOnly');
});

test('close racing a turn receipt cannot emit running after shutdown', async t => {
  const { start, client, replies, send, turn, events } = await fixture(t);
  let closed;
  replies['turn/start'] = ({ id }) => {
    send({ id, result: { turn } });
    closed = client.close();
  };
  await assert.rejects(start());
  await closed;
  assert.equal(events.length, 0);
});

test('filters server requests from notifications and keeps private phases, MCP results and tokens out of events', async t => {
  const { start, thread, turn, notify, send, events } = await fixture(t);
  await start();
  const params = { threadId: thread.id, turnId: turn.id };
  send({ id: 1, method: 'turn/completed', params: { ...params, turn: { ...turn, status: 'completed' } } });
  notify('turn/plan/updated', { plan: [{ step: 'verify' }] });
  notify('item/completed', { item: { type: 'agentMessage', phase: 'private', text: 'hidden' } });
  notify('item/completed', { item: { type: 'agentMessage', text: 'uw_' + 'a'.repeat(64) } });
  notify('item/completed', { item: { type: 'mcpToolCall', server: 'test', tool: 'show', result: 'hidden' } });
  notify('turn/completed', { turn: { ...turn, status: 'failed', error: { message: 'hidden' } } });
  assert.equal(events.at(-1).status, 'failed');
  assert.ok(events.some(e => e.kind === 'plan' && e.text === 'verify'));
  assert.doesNotMatch(JSON.stringify(events), /hidden|uw_aaa/);
});

test('a rejected interrupt does not block a later explicit stop or trigger a replay', async t => {
  const { start, replies, send, calls, task, client } = await fixture(t);
  await start();
  replies['turn/interrupt'] = ({ id }) => send({ id, error: { code: -32602, message: 'denied' } });
  await assert.rejects(client.stop(task.id), { code: 'CODEX_REQUEST_REJECTED' });
  assert.equal(calls.filter(call => call.method === 'turn/interrupt').length, 1);
  replies['turn/interrupt'] = {};
  await client.stop(task.id);
  assert.equal(calls.filter(call => call.method === 'turn/interrupt').length, 2);
});

test('keeps an existing Windows sandbox and explicit read-only setting', { skip: process.platform !== 'win32' }, async t => {
  const { start, replies, calls, notify, turn, events } = await fixture(t, true);
  replies['config/read'].config = { windows: { sandbox: 'elevated' }, sandbox_mode: 'read-only' };
  replies['thread/start'].sandbox = { type: 'readOnly', networkAccess: false };
  await start();
  assert.equal(calls.at(-2).params.config['windows.sandbox'], undefined);
  assert.equal(calls.at(-2).params.sandbox, 'read-only');
  notify('turn/completed', { turn: { ...turn, status: 'completed' } });
  assert.equal(events.at(-1).status, 'unknown');
  assert.match(events.at(-1).text, /read-only/i);
});

test('summarizes failed patches and command exits without exposing raw diagnostics or declaring work successful', async t => {
  const { start, notify, turn, events } = await fixture(t);
  await start();
  notify('item/fileChange/outputDelta', { itemId: 'patch', delta: 'Access denied: hidden private path' });
  notify('item/completed', { item: { type: 'fileChange', id: 'patch', changes: [{ path: 'demo.js' }], status: 'failed' } });
  notify('item/completed', { item: { type: 'commandExecution', command: 'run --token hidden',
    status: 'completed', exitCode: 7, aggregatedOutput: 'File not found: hidden' } });
  notify('item/completed', { item: { type: 'fileChange', changes: [{ path: 'other.js' }], status: 'completed' } });
  notify('turn/completed', { turn: { ...turn, status: 'completed' } });
  assert.match(events[1].text, /failed.*access denied/i);
  assert.match(events[1].text, /demo.js/);
  assert.match(events[2].text, /failed.*7.*not found/i);
  assert.match(events[3].text, /success/i);
  assert.doesNotMatch(JSON.stringify(events), /hidden/);
  assert.equal(events.at(-1).status, 'unknown');
  assert.match(events.at(-1).text, /turn completed.*work/i);
});
