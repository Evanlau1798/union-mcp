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
      contexts: [{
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
      }],
      jobs: [{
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
      }],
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
