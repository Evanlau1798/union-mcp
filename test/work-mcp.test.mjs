import './enable-work.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { PNG } from 'pngjs';
import { UnionHost } from '../dist/host.js';
import { HostObserver } from '../dist/host-observer.js';
import { createServer } from '../dist/server-runtime.js';
import { TelemetryStore } from '../dist/telemetry-store.js';
import { WorkStore } from '../dist/work-store.js';
import { toolDefinitions } from '../dist/contracts.js';

const harnessDirectory = fileURLToPath(new URL('../harness/', import.meta.url));
const token = 'secret-pairing-token';
const work = { mode: 'work', work_token: token };
const names = ['work', 'inbox', 'message', 'agent', 'steer', 'codex_start', 'read_chat', 'schedule'];
const own = { id: 'mine', agent_id: 'me', status: 'running' };
function sandbox(t, options = {}) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'union-mcp-work-'));
  const previous = process.env.UNION_MCP_WORK_DB;
  const db = path.join(cwd, 'preview.sqlite');
  process.env.UNION_MCP_WORK_DB = db;
  const host = new UnionHost({ harnessDirectory, stateDirectory: path.join(cwd, 'state'), ...options });
  const cleanup = [];
  t.after(async () => {
    for (const close of cleanup) await close();
    await host.shutdown();
    if (previous === undefined) delete process.env.UNION_MCP_WORK_DB;
    else process.env.UNION_MCP_WORK_DB = previous;
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5 });
  });
  return { cwd, db, host, cleanup };
}

function fixture(t, options) {
  const { cwd, db, host } = sandbox(t, options);
  const calls = [];
  const decisions = [];
  const snapshot = { me: 'me', tasks: [own], messages: [{ text: 'private-inbox' }] };
  const auth = t.mock.method(WorkStore.prototype, 'authenticate', value => {
    if (value !== token) throw Error('invalid token');
    return 'me';
  });
  t.mock.method(WorkStore.prototype, 'hint', actor => {
    assert.equal(actor, 'me');
    return 37;
  });
  t.mock.method(WorkStore.prototype, 'call', async (actor, input, signal) => {
    calls.push({ actor, input, signal });
    if (input.action === 'authorize') return decisions.shift() ?? { pending: true, id: 'ask' };
    if (input.action === 'snapshot') return snapshot;
    if (input.action === 'image') return { data: 'YWJj', mimeType: 'image/png' };
    if (input.action === 'pair') return { token: 'private-child-token' };
    return { pending: true, id: 'approved-later' };
  });
  const open = data => host.call('context', { action: 'open', task: 'private-task', cwd, ...data });
  return { host, db, open, calls, auth, snapshot, decisions };
}

test('normal contexts avoid Work storage and guides, and preview access fails closed', async t => {
  const { host, open, auth, db } = fixture(t);
  const regular = await open({ include_guides: [] });
  assert(!regular.manifest.documents.some(d => d.doc_id === 'guide:work'));
  assert(!('work' in regular || 'work_hint' in regular));
  assert(!existsSync(db));
  delete process.env.UNION_MCP_WORK_DB;
  await assert.rejects(open(work), { code: 'WORK_DISABLED' });
  await assert.rejects(host.call('work', { context_id: regular.context_id, action: 'snapshot' }), { code: 'WORK_REQUIRED' });
  assert.equal(auth.mock.callCount(), 0);
  assert(!existsSync(db));
});

test('Work pairing binds one actor, injects guide and snapshot, and checks rotation on each request', async t => {
  const { host, open, auth, calls, snapshot } = fixture(t);
  const invalid = { code: 'INVALID_ARGUMENT' };
  await assert.rejects(open({ mode: 'work' }), invalid);
  await assert.rejects(open({ work_token: token }), invalid);
  await assert.rejects(open({ ...work, work_token: 'invalid' }), { code: 'WORK_AUTH' });
  assert.equal(host.inspectRuntimeSnapshot().contexts.length, 0);
  const reply = await open(work);
  const { context_id } = reply;
  assert.deepEqual(reply.work, snapshot);
  assert(!JSON.stringify(reply).includes(token));
  assert.match(reply.inline_documents.find(doc => doc.doc_id === 'guide:work').text, /commentary/);
  assert.equal(reply.work_hint, 37);
  const query = { action: 'snapshot', room_id: 'r', before: 5, search: 'term' };
  const signal = new AbortController().signal;
  await host.call('work', { context_id, ...query }, { signal });
  assert.deepEqual(calls.at(-1), { actor: 'me', input: query, signal });
  await host.call('context', { action: 'refresh', context_id });
  auth.mock.mockImplementation(() => 'different-actor');
  const count = calls.length;
  await assert.rejects(host.call('work', { context_id, ...query }), { code: 'WORK_AUTH' });
  await assert.rejects(host.call('discover', { context_id, kind: 'tools' }), { code: 'WORK_AUTH' });
  assert.equal(calls.length, count);
  await host.call('task_close', { context_id });
  await assert.rejects(host.call('work', { context_id, ...query }), { code: 'CONTEXT_CLOSED' });
});

test('Work schemas cover closed routes, pending receipts, UUIDs, media limits and task-bound pairing', async t => {
  const { host, open, calls } = fixture(t);
  const ids = Object.keys(toolDefinitions);
  assert.equal(ids.length, 30);
  const { context_id, cwd } = await open({ ...work, for_tools: ids });
  const tools = await host.call('discover', { kind: 'schema', context_id, ids });
  assert.equal(tools.tools.length, 30);
  for (const name of names) assert(tools.tools.some(tool => tool.name === name));
  const task_id = own.id, room_id = 'r';
  const pair = { action: 'pair', name: 'child', platform: 'Dots', task_id };
  const send = { action: 'send', room_id, text: 'private-body' };
  const report = { action: 'report', task_id, text: 'public' };
  for (const [name, action] of [
    ['work', { action: 'task', room_id, agent_id: 'me', title: 'new' }],
    ['work', { ...report, kind: 'commentary' }], ['work', { ...report, kind: 'result', status: 'completed' }],
    ['inbox', { action: 'ack', message_id: 8, state: 'adopted' }],
    ['message', send], ['agent', { action: 'wake_report', wake_status: 'scheduled' }],
    ['steer', { action: 'steer', task_id, text: 'adjust' }],
    ['codex_start', { action: 'codex_start', title: 'work', room_id, cwd }],
  ]) {
    const input = { operation_id: randomUUID(), ...action };
    const reply = await host.call(name, { context_id, ...input });
    assert.equal(reply.pending, true);
    assert.deepEqual(calls.at(-1).input, input);
    await assert.rejects(host.call(name, { context_id, ...action }), { code: 'INVALID_ARGUMENT' });
  }
  await host.call('agent', { context_id, ...pair, operation_id: randomUUID() });
  assert.equal(calls.at(-1).input.parent_id, 'me');
  const count = calls.length;
  for (const [name, data] of [
    ['agent', { ...pair, task_id: undefined }], ['agent', { ...pair, parent_id: 'other' }],
    ['message', { ...send, actor: 'user' }], ['message', { ...send, operation_id: 'invalid' }],
    ['message', { ...send, image: 'data:image/png;base64,' + Buffer.alloc(2 * 1024 * 1024 + 1).toString('base64') }],
    ['work', { ...report, kind: 'reasoning' }], ['work', send],
  ]) await assert.rejects(host.call(name, { context_id, operation_id: randomUUID(), ...data }));
  assert.equal(calls.length, count);
});

test('telemetry excludes Work input, output and hints, while ordinary calls send only public tool status', async t => {
  const { host, open, calls } = fixture(t);
  const seen = [];
  host.setObserver({
    assertAllowed: (...data) => seen.push(data),
    beginCall: (...data) => { seen.push(data); return {}; },
    endCall: (...data) => seen.push(data),
    close() {},
  });
  const { context_id } = await open(work);
  await host.call('agent', { context_id, operation_id: randomUUID(), action: 'pair', name: 'private-child', platform: 'Dots', task_id: own.id });
  await host.call('context', { action: 'status', context_id });
  await host.call('message', { context_id, operation_id: randomUUID(), action: 'send', room_id: 'r', text: 'private-body' });
  const reply = await host.call('search', { context_id, pattern: 'secret-path' });
  assert.equal(reply.work_hint, 37);
  await assert.rejects(host.call('read', { context_id, source: { kind: 'file', path: 'secret-missing' } }));
  assert(JSON.stringify(seen).includes('secret-path'));
  assert.doesNotMatch(JSON.stringify([seen, host.inspectRuntimeSnapshot()]), /private-|secret-pairing-token|work_hint|approved-later/);
  const reports = calls.map(c => c.input).filter(i => i.kind === 'tool');
  assert(reports.some(i => i.text.includes('search') && i.text.includes('completed') && i.text.includes('matches')));
  assert(reports.some(i => i.text.includes('read') && i.text.includes('failed')));
  assert.doesNotMatch(JSON.stringify(reports), /secret-|private-/);
  for (const item of reports) {
    assert.equal(item.task_id, own.id);
    assert.equal(item.action, 'report');
    assert.match(item.operation_id, /^[0-9a-f-]{36}$/);
  }
  assert.equal(new Set(reports.map(i => i.operation_id)).size, reports.length);
});

test('Work messages forward bounded image data and retrieve native image blocks by id', async t => {
  const { host, open, calls } = fixture(t);
  const { context_id } = await open(work);
  const image = 'data:image/png;base64,' + Buffer.alloc(2 * 1024 * 1024).toString('base64');
  await host.call('message', { context_id, action: 'send', operation_id: randomUUID(), room_id: 'r', text: 'ok', image });
  assert.equal(calls.at(-1).input.image, image);
  const result = await host.call('message', { context_id, action: 'image', image_id: 'media' });
  assert.deepEqual(result.content, [{ type: 'image', mimeType: 'image/png', data: 'YWJj' }]);
  assert(!('data' in result));
});

test('Work gates documents, selects only an assigned task and preserves normal receipts on reporting failure', async t => {
  const { host, open, snapshot, calls } = fixture(t, { pageBytes: 4096 });
  snapshot.tasks.push({ ...own, id: 'other', agent_id: 'other' });
  await assert.rejects(open({ ...work, work_task_id: 'other' }));
  const { context_id, pending_document_ids } = await open({ ...work, work_task_id: own.id });
  assert(pending_document_ids.includes('guide:work'));
  await assert.rejects(host.call('work', { context_id, action: 'snapshot' }), { code: 'READ_REQUIRED' });
  for (const doc_id of pending_document_ids) {
    let cursor;
    do {
      const page = await host.call('read', { context_id, source: { kind: 'document', doc_id }, cursor });
      cursor = page.next_cursor;
    } while (cursor);
  }
  await host.call('work', { context_id, action: 'snapshot' });
  assert(!calls.some(c => c.input.kind === 'tool' && c.input.task_id === 'other'));
  WorkStore.prototype.call.mock.mockImplementation(async () => { throw Error('private-error'); });
  const reply = await host.call('discover', { kind: 'tools', context_id });
  assert.equal(reply.tools.length, 30);
  assert.equal(reply.work_hint, 37);
});

async function connected(t, options) {
  const { cwd, db, host, cleanup } = sandbox(t, options);
  const dbPath = path.join(cwd, 'observer.sqlite'), channelId = 'work-test';
  const observer = new HostObserver(host, { dbPath, channelId, transport: 'stdio', pollIntervalMs: 0 });
  host.setObserver(observer); observer.start();
  const store = new WorkStore(db);
  const telemetry = new TelemetryStore({ dbPath });
  const server = createServer(host);
  const client = new Client({ name: 'work-local-test', version: '1' });
  cleanup.push(() => client.close(), () => server.close(), () => telemetry.close(), () => store.close());
  const [local, remote] = InMemoryTransport.createLinkedPair();
  await server.connect(remote);
  await client.connect(local);
  const user = (action, data) => store.call('user', { action, operation_id: randomUUID(), ...data });
  const { agent_id, token: work_token } = await user('pair', { name: 'private-member', platform: 'Dots' });
  const { room_id } = await user('room', { peer_id: agent_id });
  const call = async (name, args) => {
    const reply = await client.callTool({ name, arguments: args });
    assert.notEqual(reply.isError, true, reply.content[0].text);
    return reply.structuredContent;
  };
  return { host, client, call, user, telemetry, channelId, agent_id, room_id, work_token, cwd };
}

test('MCP accepts bounded long polls and an optional exact standby deadline',async t=>{
  const {call,user,client,cwd,work_token,agent_id,room_id}=await connected(t);
  const {context_id}=await call('context',{action:'open',cwd,task:'standby',mode:'work',work_token});
  const wake_at=Date.now(),until=wake_at+60000;
  await user('wake',{agent_id,wake_at,until});
  const args={action:'wait',context_id,after:0,wait_ms:300000};
  for(const change of [{wait_ms:300001},{wait_ms:-1},{wait_ms:0.5},{standby_until:'invalid'}]){
    assert.equal((await client.callTool({name:'inbox',arguments:{...args,...change}})).isError,true);
  }
  const {message_id}=await user('send',{room_id,text:'hello'});
  assert.equal((await call('inbox',args)).cursor,message_id);
  const delivery=await call('inbox',{...args,standby_until:until});
  assert.equal(delivery.work_hint,1);
  assert.equal(delivery.messages[0].id,message_id);
  await user('wake',{agent_id,wake_at:null});
  assert.equal((await call('inbox',{...args,standby_until:until})).standby_ended,true);
});

for (const [action,code] of [['task_close','CONTEXT_CLOSED'],['refresh','SCOPE_CHANGED'],['expiry','CONTEXT_EXPIRED']]) {
test(action+' during a Work poll prevents subsequent delivery', {timeout:30000}, async t=>{
  let now=Date.now();
  const {call,user,client,cwd,work_token,room_id}=await connected(t,{now:()=>now,ttlMs:1000});
  const {context_id}=await call('context',{action:'open',cwd,task:'wait',mode:'work',work_token});
  const started=Promise.withResolvers();
  const pending=WorkStore.prototype.pending;
  t.mock.method(WorkStore.prototype,'pending',function(...args){
    started.resolve();
    return pending.apply(this,args);
  });
  const poll=client.callTool({name:'inbox',arguments:{context_id,action:'wait',after:0,wait_ms:2000}});
  await started.promise;
  if(action==='expiry')now+=1000;
  else if(action==='refresh')await call('context',{action,context_id});
  else await call(action,{context_id});
  await user('send',{room_id,text:'private after close'});
  const result=await poll;
  assert.equal(result.isError,true);
  assert.equal(result.structuredContent.code,code);
  assert.doesNotMatch(JSON.stringify(result),/private after close/);
});
}
test('real MCP transport pairs through the isolated SQLite store and protects previews even when paused', async t => {
  const { host, client, call, user, telemetry, channelId, agent_id, room_id, work_token, cwd } = await connected(t);
  const { task_id } = await user('task', { room_id, agent_id, title: 'private-assignment' });
  const open = inbox_after => call('context', { action: 'open', cwd, task: 'private-task', mode: 'work', work_token, inbox_after });
  const {work:inbox, context_id, work_hint} = await open(0);
  assert.equal(inbox.me, agent_id);
  assert.equal(work_hint, 1);
  assert.equal(inbox.messages[0].task_id, task_id);
  assert.equal(telemetry.listRequests({ channelId }).length, 1);
  assert.deepEqual((await open(inbox.cursor)).work.messages, []);
  const ack = await call('inbox', { action: 'ack', context_id, operation_id: randomUUID(), message_id: inbox.cursor, state: 'adopted' });
  assert.equal(ack.work_hint, 0);
  assert.deepEqual((await open(0)).work.messages, []);
  const send = { action: 'send', context_id, operation_id: randomUUID(), room_id, text: 'private-message' };
  const sent = await call('message', send);
  assert.equal((await call('message', send)).message_id, sent.message_id);
  await call('work', { context_id, action: 'report', operation_id: randomUUID(), task_id, text: 'private-progress', kind: 'commentary' });
  await call('discover', { context_id, kind: 'schema', ids: ['read'] });
  assert((await user('snapshot')).messages.some(m => m.kind === 'tool' && m.task_id === task_id && m.text.includes('discover')));
  await user('settings', { ask: true });
  const write = { context_id, operation_id: randomUUID(), path: 'sample.txt', content: 'sample' };
  const approval = await call('write', write);
  assert.equal(approval.pending, true);
  assert(!existsSync(path.join(cwd, write.path)));
  assert.equal((await call('write', write)).id, approval.id);
  await user('approve', { id: approval.id, allow: true });
  const changed = await client.callTool({ name: 'write', arguments: { ...write, content: 'altered' } });
  assert.equal(changed.isError, true);
  assert(!existsSync(path.join(cwd, write.path)));
  await call('write', write);
  assert.equal(readFileSync(path.join(cwd, write.path), 'utf8'), 'sample');
  const edit = { context_id, operation_id: randomUUID(), path: write.path, old_string: 'sample', new_string: 'change' };
  const next = await call('edit', edit);
  await user('approve', { id: next.id, allow: false });
  assert.equal((await call('edit', edit)).denied, true);
  assert.equal(readFileSync(path.join(cwd, write.path), 'utf8'), 'sample');
  await user('rotate', { agent_id });
  const denied = await client.callTool({ name: 'work', arguments: { context_id, action: 'snapshot' } });
  assert.equal(denied.structuredContent.code, 'WORK_AUTH');
  telemetry.setChannelPaused(channelId, true);
  await assert.rejects(host.call('message', send), { code: 'CHANNEL_PAUSED' });
  const logs = telemetry.listRequests({ channelId });
  assert(logs.some(r => r.tool === 'discover' && r.args_preview.includes('schema')));
  assert(logs.some(r => r.tool === 'message' && r.status === 'blocked_paused'));
  assert.doesNotMatch(JSON.stringify([logs, telemetry.listActiveContexts(channelId)]), /private-|uw_[a-f0-9]{64}|work_hint/);
});
test('native Work approval binds full input, context and operation before dispatch, with no execution until authorized', async t => {
  const { host, open, calls, decisions } = fixture(t);
  const { context_id, cwd } = await open(work);
  const args = { context_id, operation_id: 'secret-operation', path: 'secret-name.txt', content: 'secret-content' };
  const dest = path.join(cwd, args.path);
  const pending = await host.call('write', args);
  assert.equal(pending.pending, true);
  assert.equal(pending.id, 'ask');
  assert.match(pending.next_action, /same.*operation_id/);
  assert(!existsSync(dest));
  assert.equal(host.stats.protectedWrites, 0);
  decisions.push({ denied: true });
  assert.equal((await host.call('write', args)).denied, true);
  assert(!existsSync(dest));
  decisions.push({});
  await assert.rejects(host.call('write', { ...args, content: 'changed' }));
  assert(!existsSync(dest));
  decisions.push({ authorized: true });
  await host.call('write', args);
  assert.equal(readFileSync(dest, 'utf8'), args.content);
  const approvals = calls.filter(c => c.input.action === 'authorize').map(c => c.input);
  assert.equal(approvals.length, 4);
  assert.match(approvals[0].operation_id, /^native-[a-f0-9]{64}$/);
  assert.match(approvals[0].digest, /^[a-f0-9]{64}$/);
  assert.equal(approvals[0].tool, 'write');
  assert(approvals[0].summary);
  assert.doesNotMatch(JSON.stringify(approvals), /secret-|context_/);
  assert.deepEqual(approvals[0], approvals[1]);
  assert.deepEqual(approvals[0], approvals[3]);
  assert.equal(approvals[0].operation_id, approvals[2].operation_id);
  assert.notEqual(approvals[0].digest, approvals[2].digest);
  const second = await open(work);
  await host.call('write', { ...args, context_id: second.context_id });
  assert.notEqual(calls.filter(c => c.input.action === 'authorize').at(-1).input.operation_id, approvals[0].operation_id);
});
test('Work agent can update its own profile over MCP',async t=>{
  const {call,user,cwd,work_token,agent_id}=await connected(t);
  const {context_id}=await call('context',{action:'open',mode:'work',work_token,cwd,task:'profile'});
  await call('agent',{context_id,operation_id:randomUUID(),action:'profile',bio:'Build helper'});
  assert.equal((await user('snapshot')).agents.find(a=>a.id===agent_id).bio,'Build helper');
});
test('the dashboard alone gets sanitized command details for Work run reports',async t=>{
  const {call,user,cwd,work_token,agent_id,room_id}=await connected(t);
  const {task_id}=await user('task',{room_id,agent_id,title:'run'});
  const {context_id}=await call('context',{action:'open',mode:'work',work_token,cwd,task:'run',for_tools:['run']});
  await call('run',{context_id,operation_id:randomUUID(),execution:{kind:'program',executable:process.execPath,
    args:['-e','void 0','--','--token','sensitive-example']},env_overrides:{TEST_VALUE:'hidden-env'}});
  const sensitive=(await user('snapshot',{task_id})).messages.at(-1);
  assert.match(sensitive.detail,/REDACTED/);
  assert.doesNotMatch(sensitive.detail,/sensitive-example|hidden-env/);
  await call('run',{context_id,operation_id:randomUUID(),execution:{kind:'program',executable:process.execPath,args:['-e','void 0']}});
  const report=(await user('snapshot',{task_id})).messages.at(-1);
  assert.match(report.detail,/void 0/);
  assert.doesNotMatch(JSON.stringify(await call('work',{context_id,action:'snapshot'})),/void 0|sensitive-example|hidden-env/);
});
test('mixed native routes request Work approval only for actions with effects, including job cancellation', async t => {
  const { host, open, calls, decisions } = fixture(t);
  const { context_id } = await open({ ...work, for_tools: ['run'] });
  const operation_id = randomUUID();
  const native = { context_id, operation_id };
  const run = { ...native, execution: { kind: 'program', executable: process.execPath, args: ['-e', 'void 0'] } };
  const control = { ...native, thread_id: randomUUID(), execution_backend: 'desktop',
    backend_instance_id: 'secret-backend', expected_title: 'secret-title', expected_baseline_turn_id: null };
  for (const [tool, input] of [
    ['run', run],
    ['edit', { ...native, path: 'secret-file', old_string: 'old', new_string: 'new' }],
    ['codex_send', { ...control, message: 'secret-send' }], ['codex_stop', control],
    ['browser_use', { ...native, action: 'run', target: { kind: 'new', name: 'secret-browser' }, provider_instance_id: 'p', source: 'secret-src' }],
    ['computer_use', { ...native, action: 'key', keys: 'secret-keys', observation_id: 'o', provider_instance_id: 'p' }],
    ['mcp', { ...native, action: 'connect', server_id: 'secret-id' }],
    ['mcp', { ...native, action: 'close', server_id: 'secret-id' }],
    ['mcp', { ...native, action: 'call', server_id: 'secret-id', tool_name: 'secret-tool', catalog_revision: 'r' }],
    ['job', { ...native, action: 'input', job_id: 'j', process_generation: 'p', backend_instance: 'b', text: 'secret-input' }],
  ]) assert.equal((await host.call(tool, input)).pending, true, tool);
  assert.equal(host.stats.protectedSpawns, 0);
  assert.doesNotMatch(JSON.stringify(calls.filter(c => c.input.action === 'authorize')), /secret-/);
  decisions.push({ authorized: true });
  const job = await host.call('run', run);
  assert(job.job_id);
  assert.equal((await host.call('job', { action: 'cancel', job_id: job.job_id })).pending, true);
  const count = calls.filter(c => c.input.action === 'authorize').length;
  assert.equal((await host.call('job', { action: 'status', job_id: job.job_id })).work_hint, 37);
  await host.call('read', { context_id, source: { kind: 'document', doc_id: 'core' } });
  await host.call('discover', { context_id, kind: 'tools' });
  await host.call('task_close', { context_id });
  assert.equal(calls.filter(c => c.input.action === 'authorize').length, count);
});
test('after closing a paired context native calls retain standard context errors', async t => {
  const { host, open } = fixture(t);
  const { context_id } = await open(work);
  await host.call('task_close', { context_id });
  await assert.rejects(host.call('discover', { context_id, kind: 'tools' }), { code: 'CONTEXT_CLOSED' });
});
test('multiple tasks stay separate until the exact assignment is selected', async t => {
  const { open, host, snapshot, calls } = fixture(t);
  snapshot.tasks.push({ ...own, id: 'second' });
  const ordinary = await open(work);
  await host.call('discover', { context_id: ordinary.context_id, kind: 'schema', ids: ['read'] });
  assert(!calls.some(c => c.input.kind === 'tool'));
  const { context_id } = await open({ ...work, work_task_id: 'second' });
  await host.call('discover', { context_id, kind: 'schema', ids: ['read'] });
  assert.deepEqual(calls.filter(c => c.input.kind === 'tool').map(c => c.input.task_id), ['second']);
});
test('paired MCP image round trip uses Work storage and keeps all image bytes out of telemetry', {
  skip: process.platform !== 'win32' && 'Requires Windows DPAPI',
}, async t => {
  const { cwd, client, call, room_id, work_token, telemetry } = await connected(t);
  const { context_id } = await call('context', { action: 'open', task: 'fixture', cwd, mode: 'work', work_token });
  const bytes = PNG.sync.write(new PNG({ width: 4, height: 4 })).toString('base64');
  const sent = await client.callTool({ name: 'message', arguments: {
    action: 'send', context_id, room_id, operation_id: randomUUID(), image: 'data:image/png;base64,' + bytes, text: 'private-message',
  } });
  assert.notEqual(sent.isError, true);
  const reply = await client.callTool({ name: 'message', arguments: {
    action: 'image', context_id, image_id: sent.structuredContent.image_id,
  } });
  assert.deepEqual(reply.content.find(c => c.type === 'image'), { type: 'image', mimeType: 'image/png', data: bytes });
  assert(!JSON.stringify(reply.structuredContent).includes(bytes));
  const requests = telemetry.listRequests();
  assert(requests.every(r => !r.has_images && telemetry.media.list(r.request_id).length === 0));
  assert(!JSON.stringify(requests).includes(bytes));
});
test('MCP read_chat receives live shared results without granting access after revocation',async t=>{
  const {client,call,user,room_id,work_token,cwd}=await connected(t);
  const {room_id:source}=await user('room',{name:'Review'});
  const {context_id}=await call('context',{action:'open',cwd,task:'review',mode:'work',work_token,for_tools:['read_chat']});
  const args={context_id,session_id:'union://session/'+source};
  const link={session_id:source,target_id:room_id};
  await user('share_chat',link);
  await user('send',{room_id:source,text:'private-proof'});
  const result=await call('read_chat',{...args,session_id:args.session_id.toUpperCase()});
  assert.equal(result.messages.at(-1).text,'private-proof');
  await user('revoke_share',link);
  assert.equal((await client.callTool({name:'read_chat',arguments:args})).isError,true);
});
test('paired group peers can continue an addressed thread by message ID and read fresh shared progress',async t=>{
  const {call,user,client,agent_id,work_token,cwd}=await connected(t);
  const muse=await user('pair',{name:'peer',platform:'Muse'});
  const {room_id}=await user('room',{name:'QA',members:[agent_id,muse.agent_id]});
  const {room_id:source}=await user('room',{name:'Review'});
  const open=async token=>(await call('context',{action:'open',task:'review',cwd,mode:'work',work_token:token})).context_id;
  const dots=await open(work_token),peer=await open(muse.token);
  const send=(context_id,args)=>call('message',{action:'send',context_id,operation_id:randomUUID(),room_id,...args});
  const inbox=async (context_id,after)=>(await call('inbox',{action:'wait',context_id,after,wait_ms:0})).messages;
  const shared=await user('share_chat',{session_id:source,target_id:room_id});
  for(const context_id of [dots,peer]){
    assert.deepEqual((await inbox(context_id,0)).map(m=>m.id),[shared.message_id]);
    await call('inbox',{action:'ack',context_id,message_id:shared.message_id,state:'read',operation_id:randomUUID()});
  }
  const first=await send(dots,{text:'Check progress',mentions:[muse.agent_id]});
  let previous=first.message_id;
  for(let n=0;n<6;n++){
    const recipient=n%2?dots:peer;
    const messages=await inbox(recipient,previous-1);
    assert.deepEqual(messages.map(m=>m.id),[previous]);
    await user('send',{room_id:source,text:'progress '+n});
    const chat=await call('read_chat',{context_id:recipient,session_id:source});
    assert.equal(chat.messages.at(-1).text,'progress '+n);
    const reply={text:'ack '+n,mentions:[n%2?muse.agent_id:agent_id],reply_to:previous,ack_reply:true,operation_id:randomUUID()};
    if(!n){
      const bad=await client.callTool({name:'message',arguments:{action:'send',context_id:recipient,room_id,...reply,mentions:['missing']}});
      assert.equal(bad.isError,true);
      assert.deepEqual((await inbox(recipient,0)).map(m=>m.id),[previous]);
    }
    if(n===1)await call('inbox',{action:'ack',context_id:recipient,operation_id:randomUUID(),message_id:previous,state:'adopted'});
    previous=(await send(recipient,reply)).message_id;
    if(n===1)assert.equal((await user('snapshot',{room_id})).messages.find(m=>m.id===reply.reply_to).state,'adopted');
    assert.equal((await send(recipient,reply)).message_id,previous);
    assert.deepEqual(await inbox(recipient,0),[]);
  }
  const ordinary=await send(peer,{text:'group post',reply_to:previous,mentions:[]});
  const broadcast=await send(dots,{text:'notice'});
  const responseToAll=await send(peer,{text:'received',reply_to:broadcast.message_id,ack_reply:true});
  await assert.rejects(send(peer,{text:'duplicate',reply_to:broadcast.message_id,ack_reply:true}));
  assert.deepEqual((await inbox(dots,previous)).map(m=>m.id),[ordinary.message_id,responseToAll.message_id]);
  const foreign=await user('send',{room_id:source,text:'elsewhere'});
  const response=await client.callTool({name:'message',arguments:{action:'send',context_id:peer,room_id,
    text:'invalid',reply_to:foreign.message_id,operation_id:randomUUID()}});
  assert.equal(response.isError,true);
});
