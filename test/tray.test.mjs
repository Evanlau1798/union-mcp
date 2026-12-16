import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { CSRF_HEADER_NAME, writeAuthFile } from '../dist/dashboard-auth.js';
import { serveDashboard } from '../dist/dashboard-server.js';
import { resolveDefaultDashboardDbPath } from '../dist/host-observer.js';

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const trayExe = path.join(repoRoot, 'dist', 'union-tray.exe');
const installScript = path.join(repoRoot, 'scripts', 'install-tray.ps1');
const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

test('Windows shell and tray use the same multi-size Union icon', {
  skip: process.platform !== 'win32',
}, async () => {
  const { stdout } = await execFileAsync(powershell, ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Drawing
    $path = $env:UNION_TEST_TRAY_EXE
    $shell = [Drawing.Icon]::ExtractAssociatedIcon($path).ToBitmap()
    $assembly = [Reflection.Assembly]::LoadFile($path)
    $type = $assembly.GetType('UnionMcpTray.TrayApplicationContext', $true)
    $load = $type.GetMethod('LoadBrandBitmap', [Reflection.BindingFlags]'NonPublic,Static')
    $tray = $load.Invoke($null, @($shell.Width))
    if ($tray.GetPixel($tray.Width / 2, $tray.Height / 2).A -ne 0) { throw 'Union mark has an opaque background' }
    $theme = $type.GetMethod('ThemeBitmap', [Reflection.BindingFlags]'NonPublic,Static')
    foreach ($light in $true,$false) {
      $mark = $theme.Invoke($null, @($light))
      $ink = $mark.GetPixel(25,12)
      if ($mark.GetPixel(16,16).A -ne 0 -or $ink.A -ne 255 -or $ink.R -ne $(if($light){0}else{255})) { throw 'Invalid tray contrast' }
      $mark.Dispose()
    }
    for ($y=0; $y -lt $shell.Height; $y++) {
      for ($x=0; $x -lt $shell.Width; $x++) {
        if ($tray.GetPixel($x,$y) -ne $shell.GetPixel($x,$y)) { throw 'Shell and tray icons differ' }
      }
    }
    foreach ($size in 16,32,48) { $load.Invoke($null, @($size)).Width }
  `], { windowsHide: true, env: { ...process.env, UNION_TEST_TRAY_EXE: trayExe } });
  assert.deepEqual(stdout.trim().split(/\s+/).map(Number), [16, 32, 48]);
});

test('Native Windows union-tray.exe enforces single-instance mutex, reads tray-status.json, and exits cleanly on authenticated Web UI shutdown', {
  skip: process.platform !== 'win32' ? 'Windows native tray test' : false,
  timeout: 45_000,
}, async (t) => {
  assert.equal(existsSync(trayExe), true, 'dist/union-tray.exe must be compiled by npm run build');

  const dir = await mkdtemp(path.join(tmpdir(), 'union-tray-test-'));
  let dash, primary;
  t.after(async () => {
    if (primary && primary.exitCode === null) {
      const stopped = new Promise(resolve => primary.once('close', resolve));
      primary.kill();
      await stopped;
    }
    await dash?.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
  });
  const artifactsRoot = path.join(dir, '.artifacts');
  const dashDir = path.join(artifactsRoot, 'dashboard');
  const dbPath = path.join(dashDir, 'telemetry.sqlite');
  const authPath = path.join(dashDir, 'auth.json');
  const statusPath = path.join(dashDir, 'tray-status.json');
  await mkdir(dashDir, { recursive: true });
  writeAuthFile(authPath, 'tray-admin', 'TrayPass#2026');

  const suffix = String(Date.now()) + '-' + String(process.pid);
  const shutdownEvent = `Local\\UnionMcp.Tray.TestShutdown.${suffix}`;
  const mutexName = `Local\\UnionMcp.Tray.TestMutex.${suffix}`;
  let shutdownCalled = false;

  dash = await serveDashboard({
    port: 0,
    repoRoot,
    artifactsRoot,
    dbPath,
    authPath,
    autostartPath: path.join(artifactsRoot, 'union-autostart.json'),
    managedServicesPath: path.join(dashDir, 'managed-services.json'),
    staticDir: path.join(repoRoot, 'dist', 'dashboard-public'),
    trayStatusPath: statusPath,
    trayShutdownEventName: shutdownEvent,
    onSystemShutdown: () => {
      shutdownCalled = true;
      void dash.close();
    },
    services: {
      async listStatuses() { return []; },
      async startService() { return {}; },
      async stopService() { return {}; },
      async restartService() { return {}; },
    },
    streamIntervalMs: 120,
  });

  // Seed one active session into telemetry store and verify tray-status.json updates
  dash.store.upsertChannel({ channel_id: 'ch-tray', name: 'Gemini Web', kind: 'http_cloudflare', managed: true });
  dash.store.syncInstanceSnapshot(
    {
      backend_instance: 'backend_tray_1',
      channel_id: 'ch-tray',
      channel_name: 'Gemini Web',
      transport: 'http',
      owner_hash: 'deadbeef',
      pid: process.pid,
      started_at: Date.now(),
      last_heartbeat_at: Date.now(),
      status: 'online',
      http_in_flight: 1,
      http_auth_failures: 0,
      providers: {},
      update_status: null,
      metrics: {
        active_contexts: 1, live_jobs: 0, queued_jobs: 0, active_run_slots: 0,
        max_concurrent_runs: 4, downstream_mcp: 0, codex_watches: 0, retained_bytes: 0, in_flight_tools: 1,
      },
    },
    {
      contexts: [{
        context_id: 'ctx_tray_1',
        backend_instance: 'backend_tray_1',
        channel_id: 'ch-tray',
        task: 'Verify tray session visibility',
        cwd: dir,
        state: 'active',
        docs_required: 2,
        docs_complete: 2,
        expires_at: Date.now() + 600_000,
        updated_at: Date.now(),
      }],
      jobs: [],
      downstream: [],
    },
  );

  // Observe export readiness rather than assuming a cold native query finishes within two seconds.
  let trayStatus = null;
  const exportDeadline = performance.now() + 10_000;
  while (performance.now() < exportDeadline) {
    if (existsSync(statusPath)) {
      const parsed = JSON.parse(await readFile(statusPath, 'utf8'));
      if (parsed.active_sessions?.length === 1) {
        trayStatus = parsed;
        break;
      }
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(trayStatus, 'tray-status.json must be written with active session summary');
  assert.equal(trayStatus.active_sessions[0].channel_name, 'Gemini Web');
  assert.equal(trayStatus.active_sessions[0].task, 'Verify tray session visibility');

  // Spawn isolated tray instance
  const trayArgs = [
    '--status-file', statusPath,
    '--dashboard-url', dash.url,
    '--shutdown-event', shutdownEvent,
    '--mutex-name', mutexName,
    '--no-browser-on-duplicate',
  ];
  primary = spawn(trayExe, trayArgs, { windowsHide: true, stdio: 'ignore' });
  const primaryExit = new Promise((resolve, reject) => {
    primary.once('error', reject);
    primary.once('exit', code => resolve(code));
  });

  // A live process or acquired mutex does not prove WinForms finished initializing the event.
  // Open and dispose it without signaling; the authenticated endpoint must still deliver the signal.
  const eventReady = await execFileAsync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    '$timer=[Diagnostics.Stopwatch]::StartNew(); do { try { $event=[Threading.EventWaitHandle]::OpenExisting($env:UNION_TEST_TRAY_EVENT); $event.Dispose(); exit 0 } catch { Start-Sleep -Milliseconds 100 } } while ($timer.ElapsedMilliseconds -lt 10000); throw "Synthetic tray event was not created"'], {
    windowsHide: true, timeout: 15_000, env: { ...process.env, UNION_TEST_TRAY_EVENT: shutdownEvent },
  });
  assert.equal(eventReady.stderr, '');
  assert.equal(primary.exitCode, null, 'Primary tray process should stay running');

  // Spawning a duplicate tray with the same mutex exits immediately with code 0
  const dup = spawn(trayExe, trayArgs, { windowsHide: true, stdio: 'ignore' });
  const dupCode = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { dup.kill(); reject(new Error('Duplicate tray did not exit promptly')); }, 8000);
    dup.once('error', err => { clearTimeout(timer); reject(err); });
    dup.once('exit', code => { clearTimeout(timer); resolve(code); });
  });
  assert.equal(dupCode, 0);
  assert.equal(primary.exitCode, null, 'Primary tray must remain alive after duplicate exits');

  // Unauthenticated /api/system/shutdown is refused (401)
  const unauth = await fetch(`${dash.url}/api/system/shutdown`, { method: 'POST', body: '{}' });
  assert.equal(unauth.status, 401);

  // Login and trigger authenticated Web UI shutdown with CSRF token
  const loginRes = await fetch(`${dash.url}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: dash.url },
    body: JSON.stringify({ username: 'tray-admin', password: 'TrayPass#2026' }),
  });
  assert.equal(loginRes.status, 200);
  const cookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0];
  const { csrf_token: csrf } = await loginRes.json();

  const shutRes = await fetch(`${dash.url}/api/system/shutdown`, {
    method: 'POST',
    headers: { cookie, origin: dash.url, 'content-type': 'application/json', [CSRF_HEADER_NAME]: csrf },
    body: '{}',
  });
  assert.equal(shutRes.status, 200);
  const shutBody = await shutRes.json();
  assert.equal(shutBody.shutting_down, true);
  assert.equal(shutBody.tray_signaled, true, JSON.stringify(shutBody));

  // Primary tray must receive Named Event and exit gracefully with code 0
  const exitCode = await Promise.race([
    primaryExit,
    new Promise((_, reject) => setTimeout(() => reject(new Error('Primary tray did not exit after shutdown signal')), 10000)),
  ]);
  assert.equal(exitCode, 0, JSON.stringify({ exitCode, shutBody }));
  await new Promise(resolve => setTimeout(resolve, 350));
  assert.equal(shutdownCalled, true);
});

test('install-tray.ps1 idempotently writes sibling configs and Start Menu shortcut without disturbing existing services', {
  skip: process.platform !== 'win32' ? 'Windows native installer test' : false,
  timeout: 30_000,
}, async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'union-tray-install-'));
  const artifactsRoot = path.join(dir, '.artifacts');
  const shortcutPath = path.join(dir, 'Union MCP.lnk');
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 }));

  const args = [
    '-NoProfile', '-NonInteractive', '-File', installScript,
    '-ArtifactsRoot', artifactsRoot,
    '-Port', '28399',
    '-ShortcutPath', shortcutPath,
    '-SkipAuth', '-SkipAutostart', '-NoStart',
  ];
  const first = await execFileAsync(powershell, args, { windowsHide: true, timeout: 20_000 });
  const receipt = JSON.parse(first.stdout.trim());
  assert.equal(receipt.dashboard_url, 'http://127.0.0.1:28399');
  assert.equal(existsSync(shortcutPath), true);
  assert.equal(existsSync(receipt.autostart_config), true);
  assert.equal(existsSync(receipt.managed_services), true);

  const autostart = JSON.parse(await readFile(receipt.autostart_config, 'utf8'));
  assert.deepEqual(autostart.services.map(s => s.name).sort(), ['union-dashboard', 'union-tray']);

  // Second run is idempotent and does not duplicate services
  const second = await execFileAsync(powershell, args, { windowsHide: true, timeout: 20_000 });
  assert.equal(JSON.parse(second.stdout.trim()).dashboard_url, 'http://127.0.0.1:28399');
  const autostart2 = JSON.parse(await readFile(receipt.autostart_config, 'utf8'));
  assert.equal(autostart2.services.length, 2);
});

test('resolveDefaultDashboardDbPath maps isolated updater release worktrees back to shared .artifacts/dashboard/telemetry.sqlite', () => {
  const worktreeModule = pathToFileURL('C:\\repo\\.artifacts\\updates\\abc123\\source\\dist\\host-observer.js').href;
  const resolved = resolveDefaultDashboardDbPath(worktreeModule, {});
  assert.equal(resolved, path.resolve('C:\\repo\\.artifacts\\dashboard\\telemetry.sqlite'));

  const normalModule = pathToFileURL('C:\\repo\\dist\\host-observer.js').href;
  assert.equal(resolveDefaultDashboardDbPath(normalModule, {}), path.resolve('C:\\repo\\.artifacts\\dashboard\\telemetry.sqlite'));
  assert.equal(resolveDefaultDashboardDbPath(normalModule, { UNION_MCP_TELEMETRY: 'off' }), undefined);
});
