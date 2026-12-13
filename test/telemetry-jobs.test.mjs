import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { HostObserver } from '../dist/host-observer.js';
import { TelemetryStore } from '../dist/telemetry-store.js';
import { jobOutcome } from '../dist/dashboard-connections.js';

const identity = { context_id: 'ctx-test', operation_id: 'op-test' };
const receipt = { ...identity, backend_instance: 'backend', job_id: 'job-test', status: 'running', deduplicated: false };

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'union-job-clock-'));
  const dbPath = path.join(dir, 'telemetry.sqlite');
  let time = 10000;
  const now = () => time;
  const job = { ...receipt, created_at: 10232, updated_at: 10300 };
  const host = {
    inspectJob: id => id === job.job_id ? job : undefined,
    inspectRuntimeSnapshot: () => ({
      backendInstance: 'backend', owner: 'owner', stateDirectory: dir,
      contexts: [], downstream: [], providers: {}, updateStatus: null,
      jobs: ['running', 'queued'].includes(job.status) ? [{ ...job, tool: 'run', executable: 'mock',
        cwd: dir, lifetime: 'context', pid: null, started_at: job.created_at, stdout_bytes: 0, stderr_bytes: 0 }] : [],
    }),
  };
  const store = new TelemetryStore({ dbPath, now });
  const observer = new HostObserver(host, { dbPath, channelId: 'local', transport: 'stdio', now, pollIntervalMs: 0 });
  t.after(async () => {
    observer.close();
    store.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 4 });
  });
  return { observer, job, store, setTime: n => time = n };
}

test('a yielded run retains its request identity through completion without job.status polling', async t => {
  const { observer, store, setTime, job } = await fixture(t);
  observer.start();
  const token = observer.beginCall('run', identity);
  setTime(11428);
  observer.endCall(token, { ok: true, data: receipt });
  const read = () => store.getRequest(token.requestId);
  assert.equal(read().status, 'running');
  assert.equal(read().duration_ms, null);
  job.status = 'completed';
  job.updated_at = 601157;
  setTime(609000);
  await observer.pollTick();
  assert.equal(read().finished_at, job.updated_at);
  assert.equal(read().duration_ms, 591157);
  assert.equal(read().first_response_ms, 1428);
  assert.equal(JSON.parse(read().result_preview).status, 'running');
  assert.equal(jobOutcome(read()), '已完成');
  const [row] = store.listRequests({ timeline: true, slow: true, since: 500000 });
  assert.equal(row.request_id, token.requestId);
  assert.equal(row.duration_ms, read().duration_ms);
  assert.equal(jobOutcome(row), '已完成');
});

test('a lost worker cannot supply a completion time for a queued browser round', async t => {
  const { observer, store, job, setTime } = await fixture(t);
  job.status = 'queued';
  observer.start();
  const token = observer.beginCall('browser_use', { ...identity, action: 'run' });
  setTime(11000);
  observer.endCall(token, { ok: true, data: { ...receipt, status: 'queued' } });
  setTime(600000);
  observer.close();
  const row = store.getRequest(token.requestId);
  assert.equal(row.status, 'aborted');
  assert.equal(row.duration_ms, null);
  assert.equal(row.first_response_ms, 1000);
});

test('recovery corrects only verified original receipts and preserves first response and replay timings', async t => {
  const { observer, store, job, setTime } = await fixture(t);
  job.updated_at = 21377;
  job.status = 'failed';
  setTime(999999);
  for (const [request_id, changes, data] of [
    ['original', {}, receipt], ['replay', {}, { ...receipt, deduplicated: true }],
    ['other', { backend_instance: 'other' }, receipt], ['foreign', { channel_id: 'foreign' }, receipt],
    ['poll', { tool: 'job', action: 'status' }, receipt], ['wrong-op', { operation_id: 'other' }, receipt],
    ['broken', {}, null], ['immediate', {}, { ...receipt, status: 'completed' }],
  ]) {
    store.recordRequestStart({ request_id, ...identity, backend_instance: 'backend', channel_id: 'local',
      channel_name: 'local', transport: 'stdio', tool: 'run', action: null, target_summary: null, args_preview: '{}',
      started_at: 10000, finished_at: 11428, duration_ms: 1428, status: 'completed',
      result_preview: data ? JSON.stringify(data) : '{', ...changes });
  }
  observer.start();
  const row = store.getRequest('original');
  assert.equal(row.duration_ms, 11377);
  assert.equal(row.first_response_ms, 1428);
  assert.equal(row.status, 'error');
  assert.equal(jobOutcome(row), '失敗');
  for (const other of store.listRequests().filter(r => r.request_id !== 'original')) {
    assert.equal(other.duration_ms, 1428, other.request_id);
  }
});
