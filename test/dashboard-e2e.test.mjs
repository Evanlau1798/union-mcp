import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { CSRF_HEADER_NAME, writeAuthFile } from '../dist/dashboard-auth.js';
import { serveDashboard } from '../dist/dashboard-server.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverEntry = path.join(repoRoot, 'dist', 'server.js');
const staticDir = path.join(repoRoot, 'dist', 'dashboard-public');

test('End-to-end: Dashboard serves built Liquid Glass bundle and observes/freezes a live stdio MCP process', {
  skip: process.platform !== 'win32' ? 'Windows end-to-end test' : false,
  timeout: 40_000,
}, async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'union-dash-e2e-'));
  const workDir = path.join(dir, 'work');
  const stateDir = path.join(dir, 'stdio-state');
  const artifactsRoot = path.join(dir, '.artifacts');
  const dashDir = path.join(artifactsRoot, 'dashboard');
  const dbPath = path.join(dashDir, 'telemetry.sqlite');
  const authPath = path.join(dashDir, 'auth.json');
  await mkdir(workDir, { recursive: true });
  writeAuthFile(authPath, 'e2e-admin', 'E2eSecret#2026');

  const dash = await serveDashboard({
    port: 0,
    repoRoot,
    artifactsRoot,
    dbPath,
    authPath,
    autostartPath: path.join(artifactsRoot, 'union-autostart.json'),
    managedServicesPath: path.join(dashDir, 'managed-services.json'),
    staticDir,
    services: {
      async listStatuses() { return []; },
      async startService() { return {}; },
      async stopService() { return {}; },
      async restartService() { return {}; },
    },
    streamIntervalMs: 120,
  });

  const client = new Client({ name: 'e2e-client', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverEntry],
    cwd: repoRoot,
    env: {
      ...process.env,
      UNION_MCP_TELEMETRY: 'on',
      UNION_MCP_UPDATE_CHECK: 'off',
      UNION_MCP_STATE_DIR: stateDir,
      UNION_MCP_DASHBOARD_DB: dbPath,
      UNION_MCP_CHANNEL_ID: 'e2e-stdio',
      UNION_MCP_CHANNEL_NAME: 'E2E Stdio',
      UNION_MCP_CHANNEL_KIND: 'stdio_local',
    },
    stderr: 'ignore',
  });

  t.after(async () => {
    try { await client.close(); } catch { /* Ignore close errors. */ }
    await dash.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });

  // 1. Static bundle served with strict CSP header
  const indexRes = await fetch(`${dash.url}/`);
  assert.equal(indexRes.status, 200);
  const csp = indexRes.headers.get('content-security-policy') ?? '';
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  const html = await indexRes.text();
  if (existsSync(path.join(staticDir, 'index.html'))) {
    assert.match(html, /Union MCP Dashboard/);
    assert.match(html, /\/assets\//);
  }

  // 2. Authenticate to dashboard
  const loginRes = await fetch(`${dash.url}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: dash.url },
    body: JSON.stringify({ username: 'e2e-admin', password: 'E2eSecret#2026' }),
  });
  assert.equal(loginRes.status, 200);
  const cookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0];
  const { csrf_token: csrf } = await loginRes.json();
  const headers = { cookie, origin: dash.url, 'content-type': 'application/json', [CSRF_HEADER_NAME]: csrf };

  // 3. Connect live stdio MCP host and open a session context
  await client.connect(transport);
  const opened = await client.callTool({
    name: 'context',
    arguments: { action: 'open', cwd: workDir, task: 'Live dashboard check' },
  });
  assert.notEqual(opened.isError, true);
  const contextId = opened.structuredContent.context_id;

  // 4. Dashboard overview sees the live stdio instance, active session, and context request
  const overviewRes = await fetch(`${dash.url}/api/overview`, { headers: { cookie } });
  assert.equal(overviewRes.status, 200);
  const overview = await overviewRes.json();
  assert.equal(overview.summary.online_instances, 1);
  assert.equal(overview.summary.active_sessions, 1);
  assert.ok(overview.active_contexts.some(c => c.context_id === contextId));

  const reqsRes = await fetch(`${dash.url}/api/requests?channel_id=e2e-stdio`, { headers: { cookie } });
  const reqs = await reqsRes.json();
  assert.ok(reqs.requests.some(r => r.tool === 'context' && r.status === 'completed'));

  // 5. Trigger Global Emergency Freeze from Dashboard API -> live stdio immediately refuses new calls
  const freezeRes = await fetch(`${dash.url}/api/control/freeze`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ frozen: true, reason: 'E2E emergency test' }),
  });
  assert.equal(freezeRes.status, 200);

  const blocked = await client.callTool({
    name: 'discover',
    arguments: { context_id: contextId, kind: 'tools' },
  });
  assert.equal(blocked.isError, true);
  assert.equal(blocked.structuredContent?.code, 'HOST_FROZEN');
});
