import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TelemetryStore } from '../dist/telemetry-store.js';
import { DashboardChannelManager } from '../dist/dashboard-channels.js';
import { shouldAutoStartChannel, startAutostartChannels } from '../dist/dashboard-autostart.js';

function makeEnv(t, { runningNames = new Set(), failNames = new Set() } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'union-autostart-'));
  const dash = path.join(root, 'dashboard');
  mkdirSync(dash, { recursive: true });
  mkdirSync(path.join(root, 'dist'), { recursive: true });
  mkdirSync(path.join(root, 'scripts'), { recursive: true });
  writeFileSync(path.join(root, 'dist', 'server.js'), '');
  writeFileSync(path.join(root, 'scripts', 'profile.mjs'), '');
  const store = new TelemetryStore({ dbPath: path.join(dash, 'telemetry.sqlite') });
  t.after(() => {
    try { store.close(); } catch {}
    rmSync(root, { recursive: true, force: true });
  });
  const startedServices = [];
  const managedPath = path.join(dash, 'managed-services.json');
  const autostartPath = path.join(root, 'union-autostart.json');
  writeFileSync(managedPath, JSON.stringify({ services: [] }));
  writeFileSync(autostartPath, JSON.stringify({ services: [] }));
  const manager = new DashboardChannelManager({
    store,
    repoRoot: root,
    artifactsRoot: root,
    dbPath: path.join(dash, 'telemetry.sqlite'),
    managedServicesPath: managedPath,
    autostartPath,
    nodeExecutable: process.execPath,
    services: {
      listStatuses: async () => [...runningNames].map(name => ({
        name, running: true, pid: 1234, ambiguous: false, ready_port: null,
      })),
      startService: async (_file, name) => {
        if (failNames.has(name)) throw new Error('synthetic failure');
        startedServices.push(name);
        return { name, started: true };
      },
      stopService: async () => ({ stopped: true }),
      restartService: async () => ({ started: true }),
    },
  });
  return { root, store, manager, startedServices };
}

test('startAutostartChannels starts only stopped autostart non-paused channels with ready credentials', async t => {
  const { root, store, manager, startedServices } = makeEnv(t, { runningNames: new Set(['union-http-already-on']) });
  const secretFile = path.join(root, 'tok.dpapi');
  writeFileSync(secretFile, 'encrypted');

  // 1. Eligible HTTP + Cloudflare channel (stopped, autostart=true, secret exists)
  store.upsertChannel({
    channel_id: 'muse', name: 'Muse', kind: 'http_cloudflare', managed: true, autostart: true, paused: false,
    service_name: 'union-http-muse', state_directory: root,
    config: { dpapi_token_file: secretFile, service_names: ['union-http-muse', 'cloudflare-tunnel-muse'] },
  });
  // 2. Eligible external-tunnel HTTP channel (no cloudflare-tunnel service -> no DPAPI secret required)
  store.upsertChannel({
    channel_id: 'ext', name: 'External', kind: 'http_cloudflare', managed: true, autostart: true, paused: false,
    service_name: 'union-http-ext', state_directory: root,
    config: { service_names: ['union-http-ext'] },
  });
  // 3. Already running -> skip
  store.upsertChannel({
    channel_id: 'already-on', name: 'Running', kind: 'http_cloudflare', managed: true, autostart: true, paused: false,
    service_name: 'union-http-already-on', state_directory: root,
    config: { service_names: ['union-http-already-on'] },
  });
  // 4. autostart=false -> skip
  store.upsertChannel({
    channel_id: 'manual-only', name: 'Manual', kind: 'http_cloudflare', managed: true, autostart: false, paused: false,
    service_name: 'union-http-manual', state_directory: root,
    config: { service_names: ['union-http-manual'] },
  });
  // 5. paused=true -> skip
  store.upsertChannel({
    channel_id: 'paused-ch', name: 'Paused', kind: 'http_cloudflare', managed: true, autostart: true, paused: true,
    service_name: 'union-http-paused', state_directory: root,
    config: { service_names: ['union-http-paused'] },
  });
  // 6. Missing OpenAI DPAPI secret -> skip
  store.upsertChannel({
    channel_id: 'no-secret', name: 'No Secret', kind: 'stdio_openai_tunnel', managed: true, autostart: true, paused: false,
    service_name: 'openai-tunnel-no-secret', state_directory: root,
    config: { dpapi_token_file: path.join(root, 'missing.dpapi'), service_names: ['openai-tunnel-no-secret'] },
  });
  // 7. Local stdio -> skip
  store.upsertChannel({
    channel_id: 'local', name: 'Local', kind: 'stdio_local', managed: true, autostart: true, paused: false,
    service_name: null, state_directory: root, config: { service_names: [] },
  });

  let broadcasts = 0;
  const res = await startAutostartChannels({ store, channels: manager, onChannelStarted: () => { broadcasts++; } });
  assert.deepEqual(res.started.sort(), ['ext', 'muse']);
  assert.deepEqual(res.failed, []);
  assert.equal(broadcasts, 2);
  assert.deepEqual(startedServices, ['union-http-ext', 'union-http-muse', 'cloudflare-tunnel-muse']);
});

test('startAutostartChannels respects global freeze and isolates individual channel failures', async t => {
  const { root, store, manager, startedServices } = makeEnv(t, { failNames: new Set(['union-http-bad']) });
  store.upsertChannel({
    channel_id: 'bad', name: 'Bad', kind: 'http_cloudflare', managed: true, autostart: true, paused: false,
    service_name: 'union-http-bad', state_directory: root, config: { service_names: ['union-http-bad'] },
  });
  store.upsertChannel({
    channel_id: 'good', name: 'Good', kind: 'http_cloudflare', managed: true, autostart: true, paused: false,
    service_name: 'union-http-good', state_directory: root, config: { service_names: ['union-http-good'] },
  });

  // Frozen -> starts nothing
  store.setGlobalFreeze(true, 'test');
  const frozenRes = await startAutostartChannels({ store, channels: manager });
  assert.deepEqual(frozenRes.started, []);
  assert.deepEqual(startedServices, []);

  // Unfrozen -> bad fails gracefully, good still starts
  store.setGlobalFreeze(false);
  const res = await startAutostartChannels({ store, channels: manager });
  assert.deepEqual(res.failed, ['bad']);
  assert.deepEqual(res.started, ['good']);
  assert.deepEqual(startedServices, ['union-http-good']);
  assert.equal(shouldAutoStartChannel({
    channel_id: 'a', name: 'A', kind: 'http_cloudflare', managed: true, autostart: true, paused: false,
    service_name: 's', state_directory: root, config: {}, created_at: 1, updated_at: 1,
    service_names: ['s'], service_statuses: [{ name: 's', running: false, pid: null, ambiguous: true, ready_port: null }],
    secret_status: null, client_snippet: null,
  }), false);
});

test('I3: startAutostartChannels respects canRun, runExclusive, and re-checks live paused/autostart state mid-loop', async t => {
  const { root, store, manager, startedServices } = makeEnv(t);
  store.upsertChannel({
    channel_id: 'ch1', name: 'One', kind: 'http_cloudflare', managed: true, autostart: true, paused: false,
    service_name: 'union-http-ch1', state_directory: root, config: { service_names: ['union-http-ch1'] },
  });
  store.upsertChannel({
    channel_id: 'ch2', name: 'Two', kind: 'http_cloudflare', managed: true, autostart: true, paused: false,
    service_name: 'union-http-ch2', state_directory: root, config: { service_names: ['union-http-ch2'] },
  });

  // Blocked by canRun() (e.g. restarting or maintenance lock)
  const blocked = await startAutostartChannels({ store, channels: manager, canRun: () => false });
  assert.deepEqual(blocked.started, []);
  assert.deepEqual(startedServices, []);

  // Mid-loop pause on ch2 before its exclusive turn skips ch2 cleanly
  let exclusiveCalls = 0;
  const res = await startAutostartChannels({
    store,
    channels: manager,
    canRun: () => true,
    runExclusive: async work => {
      exclusiveCalls++;
      if (exclusiveCalls === 2) {
        const ch2 = store.getChannel('ch2');
        store.upsertChannel({ ...ch2, paused: true });
      }
      return await work();
    },
  });
  assert.deepEqual(res.started, ['ch1']);
  assert.deepEqual(res.skipped, ['ch2']);
  assert.deepEqual(startedServices, ['union-http-ch1']);
});
