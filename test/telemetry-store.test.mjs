import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TelemetryStore } from '../dist/telemetry-store.js';

test('TelemetryStore manages channels, control state, instances, requests, and bounded pruning', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'union-telemetry-store-'));

  let now = 1_700_000_000_000;
  const store = new TelemetryStore({
    dbPath: path.join(dir, 'telemetry.sqlite'),
    now: () => now,
    maxRequests: 5,
    retentionMs: 7 * 24 * 60 * 60 * 1000,
  });
  t.after(async () => {
    store.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const initial = store.getControlStatus('ch-http');
  assert.equal(initial.global_freeze, false);
  assert.equal(initial.channel_paused, false);

  store.upsertChannel({
    channel_id: 'ch-http',
    name: 'Gemini Web',
    kind: 'http_cloudflare',
    managed: true,
    autostart: true,
    service_name: 'union-http',
    state_directory: 'C:\\state\\http',
    config: { port: 28327 },
  });
  store.setChannelPaused('ch-http', true);
  assert.equal(store.getControlStatus('ch-http').channel_paused, true);

  store.setGlobalFreeze(true, 'Investigating alert');
  const frozen = store.getControlStatus('ch-http');
  assert.equal(frozen.global_freeze, true);
  assert.equal(frozen.freeze_reason, 'Investigating alert');
  assert.ok(frozen.revision >= 3);

  store.syncInstanceSnapshot(
    {
      backend_instance: 'backend_1',
      channel_id: 'ch-http',
      channel_name: 'Gemini Web',
      transport: 'http',
      owner_hash: 'abcd1234',
      pid: 999999,
      started_at: now,
      last_heartbeat_at: now,
      status: 'online',
      http_in_flight: 1,
      http_auth_failures: 2,
      providers: { antigravity: true },
      update_status: null,
      metrics: {
        active_contexts: 1,
        live_jobs: 1,
        queued_jobs: 0,
        active_run_slots: 1,
        max_concurrent_runs: 4,
        downstream_mcp: 0,
        codex_watches: 0,
        retained_bytes: 128,
        in_flight_tools: 1,
      },
    },
    {
      contexts: [
        {
          context_id: 'ctx_1',
          backend_instance: 'backend_1',
          channel_id: 'ch-http',
          task: 'Demo task',
          cwd: 'C:\\demo',
          state: 'active',
          docs_required: 2,
          docs_complete: 1,
          expires_at: now + 60_000,
          updated_at: now,
        },
      ],
      jobs: [
        {
          job_id: 'job_1',
          backend_instance: 'backend_1',
          channel_id: 'ch-http',
          context_id: 'ctx_1',
          operation_id: 'op_1',
          tool: 'run',
          executable: 'node.exe',
          cwd: 'C:\\demo',
          lifetime: 'oneshot',
          status: 'running',
          pid: 4321,
          stdout_bytes: 10,
          stderr_bytes: 0,
          started_at: now,
          updated_at: now,
        },
      ],
      downstream: [],
    },
  );
  assert.equal(store.listInstances().length, 1);
  assert.equal(store.listActiveContexts('ch-http').length, 1);
  assert.equal(store.listActiveJobs('ch-http').length, 1);

  for (let i = 0; i < 8; i++) {
    now += 1000;
    const id = `req_${i}`;
    store.recordRequestStart({
      request_id: id,
      backend_instance: 'backend_1',
      channel_id: 'ch-http',
      channel_name: 'Gemini Web',
      transport: 'http',
      tool: i % 2 === 0 ? 'read' : 'run',
      action: null,
      context_id: 'ctx_1',
      operation_id: null,
      target_summary: `file_${i}.txt`,
      started_at: now,
      args_preview: '{}',
    });
    if (i < 7) {
      store.recordRequestFinish({
        request_id: id,
        status: i === 3 ? 'error' : 'completed',
        error_code: i === 3 ? 'INVALID_PATH' : null,
        finished_at: now + 50,
        duration_ms: 50,
        result_preview: '{"ok":true}',
        response_bytes: 11,
        has_images: false,
      });
    }
  }

  assert.equal(store.listRequests({ status: 'errors' }).length, 1);
  assert.equal(store.listRequests({ search: 'file_6' }).length, 1);

  // Advance beyond stale heartbeat with dead PID -> marks instance offline, aborts running req_7, prunes to maxRequests (5)
  now += 20_000;
  const pruned = store.prune({ isPidAlive: () => false });
  assert.equal(pruned.markedOffline, 1);
  assert.equal(store.listInstances(false).length, 0);
  assert.equal(store.listActiveContexts().length, 0);
  assert.equal(store.listActiveJobs().length, 0);
  assert.equal(store.getRequest('req_7')?.status, 'aborted');
  assert.equal(store.countRequests(), 5);
});
test('images are shared encrypted, bounded, expired and removed with their request', { skip: process.platform !== 'win32' }, async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'union-image-'));
  let now = Date.now();
  const opts = { dbPath: path.join(dir, 'db.sqlite'), now: () => now, maxRequests: 1 };
  const host = new TelemetryStore(opts),
    viewer = new TelemetryStore(opts);
  t.after(async () => {
    host.close();
    viewer.close();
    audit.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 4 });
  });
  const { PNG } = await import('pngjs');
  const { randomFillSync } = await import('node:crypto');
  const image = new PNG({ width: 1500, height: 1500 });
  randomFillSync(image.data);
  const binary = PNG.sync.write(image),
    block = { mimeType: 'image/png', data: binary.toString('base64') };
  const start = (id) =>
    host.recordRequestStart({
      request_id: id,
      backend_instance: 'b',
      channel_id: 'c',
      channel_name: 'c',
      transport: 'http',
      tool: 'browser_use',
      action: null,
      context_id: null,
      operation_id: null,
      target_summary: null,
      started_at: now,
      finished_at: now,
      status: 'completed',
      args_preview: '{}',
      has_images: true,
    });
  start('1');
  viewer.media.update({ enabled: true, capacity_mb: 16, hours: 1, slow_ms: 1000 });
  await host.media.save('1', 'input', [block]);
  assert.deepEqual((await viewer.media.get('1', 0)).data, binary);
  const { readFile } = await import('node:fs/promises');
  for (const file of [opts.dbPath, opts.dbPath + '-wal']) assert.equal((await readFile(file)).includes(binary.subarray(512, 640)), false);
  const { DatabaseSync } = await import('node:sqlite');
  const audit = new DatabaseSync(opts.dbPath);

  const files = async () => Promise.all([opts.dbPath, opts.dbPath + '-wal'].map((f) => readFile(f)));
  const marker = () => audit.prepare('SELECT substr(payload,513,128) AS b FROM request_images').get().b;
  const absent = async (bytes) =>
    assert.ok(
      (await files()).every((f) => !f.includes(bytes)),
      'deleted image data must leave SQLite and WAL',
    );
  const first = marker();
  now++;
  await host.media.save('1', 'output', [block]);
  assert.deepEqual(
    viewer.media.list('1').map((r) => r.direction),
    ['output'],
  );
  await absent(first);
  const second = marker();
  now += 3600000;
  assert.equal(await viewer.media.get('1', 1), undefined);
  viewer.prune();
  assert.equal(viewer.media.usage(), 0);
  await absent(second);
  await host.media.save('1', 'input', [block]);
  audit.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const old = marker(),
    wrapped = audit.prepare('SELECT wrapped FROM media_policy').get().wrapped;
  assert.ok((await files()).some((f) => f.includes(old) && f.includes(wrapped)));
  const pending = host.media.save('1', 'input', [block]);
  viewer.media.clear();
  await pending;
  assert.equal(viewer.media.usage(), 0);
  assert.ok(audit.prepare('SELECT wrapped IS NULL AS erased FROM media_policy').get().erased);
  await absent(old);
  await absent(wrapped);
  await host.media.save('1', 'input', [block]);
  assert.ok(!Buffer.from(audit.prepare('SELECT wrapped FROM media_policy').get().wrapped).equals(wrapped));
  const fresh = new TelemetryStore(opts);
  try {
    assert.deepEqual((await fresh.media.get('1', 0)).data, binary);
  } finally {
    fresh.close();
  }
  const third = marker();
  start('2');
  viewer.prune();
  assert.equal(viewer.media.usage(), 0);
  await absent(third);
  await host.media.save('2', 'input', [block]);
  const fourth = marker();
  const previousKey = audit.prepare('SELECT wrapped FROM media_policy').get().wrapped;
  audit.exec('BEGIN; SELECT count(*) FROM request_images');
  try {
    assert.equal(viewer.media.clear(), false);
    viewer.close();
  } finally {
    audit.exec('ROLLBACK');
  }
  const restarted = new TelemetryStore(opts);
  try {
    restarted.prune();
    await absent(fourth);
    await absent(previousKey);
    restarted.media.update({ ...restarted.media.policy(), enabled: false });
  } finally {
    restarted.close();
  }
  await host.media.save('2', 'input', [block]);
  assert.equal(host.media.usage(), 0);
});
