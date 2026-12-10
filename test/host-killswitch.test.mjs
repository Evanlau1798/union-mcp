import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { UnionHost } from '../dist/host.js';
import { HostObserver } from '../dist/host-observer.js';
import { TelemetryStore } from '../dist/telemetry-store.js';

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const harnessDirectory = path.join(repoRoot, 'harness');
const serverPath = fileURLToPath(new URL('../dist/server.js', import.meta.url));

async function readRequiredDocs(host, contextId, docs) {
  for (const doc of docs) {
    let cursor = undefined;
    for (;;) {
      const page = await host.call('read', {
        context_id: contextId,
        source: { kind: 'document', doc_id: doc.doc_id },
        ...(cursor ? { cursor } : {}),
      });
      if (page.eof) break;
      cursor = page.next_cursor;
    }
  }
}

test('HostObserver tracks requests, executes control commands, and enforces Global Freeze on live runs', {
  skip: process.platform !== 'win32' ? 'Windows native execution test' : false,
  timeout: 30_000,
}, async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'union-killswitch-'));
  const workDir = path.join(dir, 'work');
  const stateDir = path.join(dir, 'state');
  const dbPath = path.join(dir, 'telemetry.sqlite');
  await mkdir(workDir, { recursive: true });
  await writeFile(path.join(workDir, 'AGENTS.md'), '# Test rule\n');

  const host = new UnionHost({ harnessDirectory, stateDirectory: stateDir, owner: 'test-owner' });
  const observer = new HostObserver(host, {
    dbPath,
    transport: 'stdio',
    channelId: 'ch-test',
    channelName: 'Test Channel',
    managed: true,
    pollIntervalMs: 0,
  });
  host.setObserver(observer);
  observer.start();

  const adminStore = new TelemetryStore({ dbPath });
  t.after(async () => {
    await host.shutdown();
    adminStore.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const opened = await host.call('context', { action: 'open', cwd: workDir, task: 'Kill switch test' });
  const contextId = String(opened.context_id);
  assert.equal(adminStore.listActiveContexts('ch-test').length, 1);

  await readRequiredDocs(host, contextId, opened.required_documents);
  await readRequiredDocs(host, contextId, [{ doc_id: 'guide:native-exec' }, { doc_id: 'guide:output' }]);

  // Start a long-running node child process
  const started = await host.call('run', {
    context_id: contextId,
    operation_id: 'op-long-run',
    cwd: workDir,
    execution: { kind: 'program', executable: process.execPath, args: ['-e', 'setTimeout(() => {}, 30000)'] },
    yield_time_ms: 150,
  });
  assert.equal(started.status, 'running');
  assert.equal(adminStore.listActiveJobs('ch-test').length, 1);

  // Trigger Global Freeze from dashboard store
  adminStore.setGlobalFreeze(true, 'Suspected unauthorized activity');
  await observer.pollTick();

  // Verify live job was cancelled and context closed
  assert.equal(adminStore.listActiveJobs('ch-test').length, 0);
  const ctxAfter = adminStore.listActiveContexts('ch-test');
  assert.ok(ctxAfter.every(item => item.state !== 'active'));

  // Subsequent tool call is immediately blocked with HOST_FROZEN and recorded in requests
  await assert.rejects(
    () => host.call('discover', { context_id: contextId, kind: 'tools' }),
    (err) => err.code === 'HOST_FROZEN',
  );
  const blocked = adminStore.listRequests({ channelId: 'ch-test', status: 'blocked_frozen' });
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0].tool, 'discover');

  // Unfreeze and verify control command (close_context) works cleanly
  adminStore.setGlobalFreeze(false);
  await observer.pollTick();
  const reopened = await host.call('context', { action: 'open', cwd: workDir, task: 'Command test' });
  const cmd = adminStore.enqueueCommand(host.backendInstance, 'close_context', {
    context_id: reopened.context_id,
    cancel_jobs: true,
  });
  await observer.pollTick();
  const recentCmds = adminStore.listRecentCommands(5);
  assert.equal(recentCmds.find(item => item.command_id === cmd.command_id)?.status, 'acked');
});

test('Per-channel pause persists across stdio child process restarts', {
  skip: process.platform !== 'win32' ? 'Windows native execution test' : false,
  timeout: 30_000,
}, async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'union-pause-restart-'));
  const workDir = path.join(dir, 'work');
  const stateDir = path.join(dir, 'state');
  const dbPath = path.join(dir, 'telemetry.sqlite');
  await mkdir(workDir, { recursive: true });

  const adminStore = new TelemetryStore({ dbPath });
  t.after(async () => {
    adminStore.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });

  const spawnClient = async () => {
    const client = new Client({ name: 'pause-test', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [serverPath],
      cwd: repoRoot,
      env: {
        ...process.env,
        UNION_MCP_TELEMETRY: 'on',
        UNION_MCP_UPDATE_CHECK: 'off',
        UNION_MCP_STATE_DIR: stateDir,
        UNION_MCP_DASHBOARD_DB: dbPath,
        UNION_MCP_CHANNEL_ID: 'chatgpt-tunnel',
        UNION_MCP_CHANNEL_NAME: 'ChatGPT Tunnel',
        UNION_MCP_CHANNEL_KIND: 'stdio_openai_tunnel',
      },
      stderr: 'ignore',
    });
    await client.connect(transport);
    return { client, close: async () => { await client.close(); } };
  };

  // Pause the channel BEFORE spawning process #1
  adminStore.upsertChannel({
    channel_id: 'chatgpt-tunnel',
    name: 'ChatGPT Tunnel',
    kind: 'stdio_openai_tunnel',
    managed: true,
    paused: true,
  });

  const first = await spawnClient();
  try {
    const res1 = await first.client.callTool({
      name: 'context',
      arguments: { action: 'open', cwd: workDir, task: 'Should be blocked' },
    });
    assert.equal(res1.isError, true);
    assert.equal(res1.structuredContent?.code, 'CHANNEL_PAUSED');
  } finally {
    await first.close();
  }

  // Respawn a brand-new process #2 on the same channel -> still blocked!
  const second = await spawnClient();
  try {
    const res2 = await second.client.callTool({
      name: 'context',
      arguments: { action: 'open', cwd: workDir, task: 'Still blocked after restart' },
    });
    assert.equal(res2.isError, true);
    assert.equal(res2.structuredContent?.code, 'CHANNEL_PAUSED');

    // Unpause -> immediately allowed without restarting process #2!
    adminStore.setChannelPaused('chatgpt-tunnel', false);
    const res3 = await second.client.callTool({
      name: 'context',
      arguments: { action: 'open', cwd: workDir, task: 'Allowed after resume' },
    });
    assert.notEqual(res3.isError, true);
    assert.ok(typeof res3.structuredContent?.context_id === 'string');
  } finally {
    await second.close();
  }

  const allReqs = adminStore.listRequests({ channelId: 'chatgpt-tunnel' });
  assert.ok(allReqs.some(r => r.status === 'blocked_paused'));
  assert.ok(allReqs.some(r => r.status === 'completed' && r.tool === 'context'));
});
