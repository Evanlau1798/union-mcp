import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { AntigravityReader } from '../dist/antigravity-reader.js';
import { DashboardChannelManager, createChannelSchema, updateChannelSchema } from '../dist/dashboard-channels.js';
import { HostObserver } from '../dist/host-observer.js';
import { createHost, createServer } from '../dist/server-runtime.js';
import { TelemetryStore } from '../dist/telemetry-store.js';
import { parseProfile } from '../scripts/profile.mjs';

const historyTools = ['antigravity_list', 'antigravity_read', 'antigravity_status'];
const conversation_id = '11223344-aaaa-4444-bbbb-556677889900';
const disabled = { UNION_ANTIGRAVITY_ENABLED: '0' };

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'union-history-option-'));
  const history = join(dir, "history's root");
  const hosts = [];
  t.after(async () => {
    for (const host of hosts) await host.shutdown();
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  await mkdir(join(history, 'antigravity'), { recursive: true });
  const index = new DatabaseSync(join(history, 'antigravity', 'conversation_summaries.db'));
  try {
    index.exec('CREATE TABLE conversation_summaries(conversation_id TEXT,title TEXT,status TEXT,step_count INTEGER,last_modified_time TEXT,last_user_input_time TEXT,not_fully_idle INTEGER,killed INTEGER)');
    index.prepare('INSERT INTO conversation_summaries VALUES (?,?,?,0,NULL,NULL,0,0)').run(conversation_id, 'Synthetic only', 'DONE');
  } finally { index.close(); }
  const open = { action: 'open', task: 'Check the channel tools', cwd: dir };
  function launch(env = {}, bot) {
    const previous = process.env;
    try {
      process.env = { UNION_ANTIGRAVITY_ROOT: history, ...env };
      const host = createHost({ stateDirectory: join(dir, 'state-' + hosts.length) }, bot);
      hosts.push(host);
      return host;
    } finally { process.env = previous; }
  }
  return { dir, history, open, launch };
}

async function catalog(host) {
  const client = new Client({ name: 'channel-test', version: '1.0.0' });
  const server = createServer(host);
  const [local, remote] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(remote);
    await client.connect(local);
    const { tools } = await client.listTools();
    return { names: tools.map(tool => tool.name).sort(), instructions: client.getInstructions() };
  } finally { await client.close(); await server.close(); }
}

test('the host and its paired Bot omit history tools without changing another host or the default catalog', async t => {
  const { launch, open } = await fixture(t);
  const off = launch(disabled);
  const bot = launch(disabled, { actor: 'synthetic', id: 'fixture' });
  const on = launch({ UNION_ANTIGRAVITY_ENABLED: '1' });
  const legacy = launch();
  const normal = await catalog(legacy);
  assert.match(normal.instructions, /Antigravity/);
  assert.deepEqual(normal.names.filter(name => name.startsWith('antigravity_')), historyTools);
  for (const host of [off, bot]) {
    const result = await catalog(host);
    assert.deepEqual(result.names, normal.names.filter(name => !historyTools.includes(name)));
    assert.doesNotMatch(result.instructions, /antigravity/i);
    assert.match(result.instructions, /native OS account permissions/);
  }
  assert.deepEqual(await catalog(on), normal);
  const unavailable = await off.call('context', open);
  for (const host of [legacy, on]) {
    const ctx = await host.call('context', { ...open, for_tools: historyTools });
    assert.notEqual(ctx.manifest.revision, unavailable.manifest.revision);
    assert.ok(ctx.ready_capabilities.includes('antigravity.list'));
    const reply = await host.call('antigravity_list', { context_id: ctx.context_id });
    assert.equal(reply.conversations[0].title, 'Synthetic only');
    await assert.rejects(bot.call('antigravity_list', { context_id: ctx.context_id }), { code: 'INVALID_ARGUMENT' });
  }
});

test('disabled channels reject direct calls before the reader and hide the tools from every discovery path', async t => {
  const { launch, open } = await fixture(t);
  const host = launch(disabled);
  const spy = t.mock.method(AntigravityReader.prototype, 'call');
  const ctx = await host.call('context', { ...open, include_guides: [] });
  const { context_id } = ctx;
  const guide = { kind: 'document', doc_id: 'guide:antigravity' };
  if (ctx.manifest.documents.some(doc => doc.doc_id === guide.doc_id)) await host.call('read', { context_id, source: guide });
  for (const name of historyTools) {
    const args = name === 'antigravity_list' ? { context_id } : { context_id, conversation_id };
    await assert.rejects(host.call(name, args), { code: 'INVALID_ARGUMENT' });
  }
  assert.equal(spy.mock.callCount(), 0);
  const discover = filter => host.call('discover', { context_id, kind: 'schema', ...filter });
  assert.deepEqual((await discover({ query: 'antigravity' })).tools, []);
  assert.deepEqual((await discover({ id: 'antigravity_list' })).tools, []);
  await assert.rejects(discover({ ids: ['read', 'antigravity_status'] }), { code: 'INVALID_ARGUMENT' });
  assert.deepEqual((await discover({ kind: 'tools' })).tools.map(tool => tool.name).sort(), (await catalog(host)).names);
  await assert.rejects(host.call('context', { ...open, for_tools: ['antigravity_list'] }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(host.call('context', { ...open, include_guides: [guide.doc_id] }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(host.call('read', { context_id, source: guide }), { code: 'INVALID_ARGUMENT' });
  for (const action of ['status', 'refresh']) {
    const snapshot = await host.call('context', { action, context_id });
    assert.ok(snapshot.ready_capabilities.includes('read.file'));
    assert.ok(!snapshot.ready_capabilities.some(name => name.startsWith('antigravity.')));
    assert.ok(!snapshot.manifest.documents.some(doc => doc.doc_id === guide.doc_id));
  }
});

test('heartbeat reports a disabled provider even when the history root exists', async t => {
  const { launch, dir } = await fixture(t);
  const host = launch(disabled);
  const dbPath = join(dir, 'heartbeat.sqlite');
  const observer = new HostObserver(host, { dbPath, channelId: 'synthetic', transport: 'stdio', pollIntervalMs: 0 });
  const store = new TelemetryStore({ dbPath });
  try {
    observer.start();
    assert.equal(store.listInstances()[0].providers.antigravity, false);
  } finally { observer.close(); store.close(); }
});

test('only string switches are valid and malformed runtime values never enable history', async t => {
  const { launch } = await fixture(t);
  for (const value of [true, false, 1, 0, '', 'true', '2', null]) {
    const providers = { antigravity_enabled: value };
    assert.equal(createChannelSchema.safeParse({ kind: 'stdio_local', name: 'Test', providers }).success, false);
    assert.equal(updateChannelSchema.safeParse({ providers }).success, false);
  }
  assert.throws(() => launch({ UNION_ANTIGRAVITY_ENABLED: 'false' }), { code: 'INVALID_CONFIG' });
});

test('managed profiles and client snippets preserve explicit 0/1 and quoted paths through editing and restart', async t => {
  const { dir, history, launch } = await fixture(t);
  const dbPath = join(dir, 'channels.sqlite');
  const store = new TelemetryStore({ dbPath });
  const restarted = [];
  const manager = new DashboardChannelManager({
    repoRoot: dir, artifactsRoot: dir, dbPath, store,
    autostartPath: join(dir, 'startup.json'), managedServicesPath: join(dir, 'services.json'),
    services: { restartService: async (_, name) => { restarted.push(name); return {}; } },
  });
  const executable = join(dir, 'synthetic.exe');
  await writeFile(executable, 'not executable');
  const providers = { antigravity_enabled: '0', antigravity_root: history, ego_browser_executable: executable };
  try {
    const { channel } = await manager.createChannel({
      kind: 'stdio_openai_tunnel', name: 'Test', slug: 'test', autostart: false,
      tunnel_id: 'fixture_1', openai_tunnel_executable: executable, providers,
    });
    const profile = async () => parseProfile(await readFile(channel.config.launcher_path, 'utf8')).env;
    assert.deepEqual(manager.getConfiguration('test').providers, providers);
    const env = await profile();
    assert.equal(env.UNION_ANTIGRAVITY_ENABLED, '0');
    assert.equal(env.UNION_ANTIGRAVITY_ROOT, history);
    assert.equal(env.UNION_EGO_BROWSER_EXECUTABLE, executable);
    assert.equal(launch(env).inspectRuntimeSnapshot().providers.antigravity, false);
    const updated = { ...providers, antigravity_enabled: '1' };
    await manager.updateChannel('test', { providers: updated });
    assert.equal(manager.getConfiguration('test').requires_restart, true);
    await manager.controlChannelServices('test', 'restart');
    assert.deepEqual(restarted, ['openai-tunnel-test']);
    assert.equal(manager.getConfiguration('test').requires_restart, false);
    assert.deepEqual(manager.getConfiguration('test').providers, updated);
    assert.equal((await profile()).UNION_ANTIGRAVITY_ENABLED, '1');
    assert.equal(launch(await profile()).inspectRuntimeSnapshot().providers.antigravity, true);
    const { channel: local } = await manager.createChannel({ kind: 'stdio_local', name: 'Client', providers });
    assert.equal(local.client_snippet.mcpServers['union-mcp-client'].env.UNION_ANTIGRAVITY_ENABLED, '0');
    assert.deepEqual(manager.getConfiguration('client').providers, providers);
  } finally { store.close(); }
});
