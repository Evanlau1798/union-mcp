import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { UnionHost } from '../dist/host.js';

const program = code => ({ kind: 'program', executable: process.execPath, args: ['-e', code] });
async function fixture(t, options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'union-queue-'));
  const cwd = path.join(root, 'project');
  await mkdir(cwd);
  const stateDirectory = path.join(root, 'state');
  const host = new UnionHost({ stateDirectory, harnessDirectory: fileURLToPath(new URL('../harness/', import.meta.url)), maxConcurrentRuns: 1, ...options });
  const opened = await host.call('context', { action: 'open', task: 'Queue regression', cwd });
  const context_id = opened.context_id;
  for (const doc_id of [...opened.required_documents.map(doc => doc.doc_id), 'guide:native-exec']) {
    let cursor;
    do {
      const page = await host.call('read', { context_id, source: { kind: 'document', doc_id }, ...(cursor ? { cursor } : {}) });
      cursor = page.next_cursor;
    } while (cursor);
  }
  const blocker = await host.call('run', { context_id, operation_id: 'blocker', execution: program('process.stdin.resume()'), lifetime: 'interactive', yield_time_ms: 30 });
  const pending = [];
  const run = (operation_id, extra = {}) => {
    const promise = host.call('run', { context_id, operation_id, execution: program('console.log("QUEUED OUTPUT")'), yield_time_ms: 25, ...extra });
    pending.push(promise);
    return promise;
  };
  t.after(async () => {
    await host.call('task_close', { context_id, owned_jobs: 'cancel' });
    await Promise.allSettled(pending);
    await host.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  return { host, run, context_id, blocker, cwd, stateDirectory };
}

async function quick(promise) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('queued run failed to return within 500ms')), 500); })]);
  } finally { clearTimeout(timer); }
}
async function finished(host, job_id) {
  for (let i = 0; i < 50; i++) {
    const receipt = await host.call('job', { action: 'status', job_id, wait_ms: 100 });
    if (!['queued', 'running'].includes(receipt.status)) return receipt;
  }
  assert.fail('job did not settle');
}

test('a queued run returns a durable job before a slot is available and deduplicates', async t => {
  const { host, run, blocker, stateDirectory } = await fixture(t);
  const queued = await quick(run('queued'));
  assert.equal(queued.status, 'queued');
  assert.equal(queued.dispatch_state, 'reserved');
  assert.equal(queued.stdin.writable, false);
  const disk = JSON.parse(await readFile(path.join(stateDirectory, 'state.json'), 'utf8'));
  assert.equal(disk.jobs[queued.job_id].status, 'queued');
  assert.ok(Object.values(disk.operations).some(op => op.operation_id === 'queued' && op.job_id === queued.job_id));
  const duplicate = await quick(run('queued'));
  assert.equal(duplicate.job_id, queued.job_id);
  assert.equal(duplicate.deduplicated, true);
  assert.equal(host.stats.protectedSpawns, 1);
  const waited = await host.call('job', { action: 'status', operation_id: 'queued', wait_ms: 60 });
  assert.equal(waited.status, 'queued');
  await host.call('job', { action: 'cancel', job_id: blocker.job_id });
  const done = await finished(host, queued.job_id);
  assert.equal(done.status, 'completed');
  assert.match(done.output.preview, /QUEUED OUTPUT/);
  assert.equal(host.stats.protectedSpawns, 2);
});

test('queued cancellation is acknowledged, never spawns, and does not block the next waiter', async t => {
  const { host, run, blocker } = await fixture(t);
  const cancelled = await quick(run('cancelled'));
  const next = await quick(run('next'));
  const result = await host.call('job', { action: 'cancel', job_id: cancelled.job_id });
  assert.equal(result.status, 'cancelled');
  assert.equal(result.acknowledged, true);
  assert.equal(result.stop_observed, true);
  await host.call('job', { action: 'cancel', job_id: blocker.job_id });
  assert.equal((await finished(host, next.job_id)).status, 'completed');
  assert.equal(host.stats.protectedSpawns, 2);
  assert.equal((await host.call('job', { action: 'status', job_id: cancelled.job_id })).status, 'cancelled');
});

test('task_close cancels queued jobs before the blocker releases its slot', async t => {
  const { host, run, context_id } = await fixture(t);
  const queued = await quick(run('close-queued'));
  const closed = await host.call('task_close', { context_id, owned_jobs: 'cancel' });
  const item = closed.owned_jobs.find(job => job.job_id === queued.job_id);
  assert.equal(item.disposition, 'cancelled');
  assert.equal(item.status, 'cancelled');
  assert.equal(host.stats.protectedSpawns, 1);
});

test('queued deadlines settle with an error receipt and preserve failed-operation replay', async t => {
  const { host, run, cwd, stateDirectory } = await fixture(t);
  const queued = await quick(run('deadline', { yield_time_ms: 0, execution_deadline_ms: 150 }));
  const result = await finished(host, queued.job_id);
  assert.equal(result.status, 'timed_out');
  assert.equal(result.dispatch_state, 'failed');
  assert.equal(result.error.code, 'DEADLINE_EXCEEDED');
  assert.equal(result.cancel.stop_observed, true);
  await assert.rejects(run('deadline'), { code: 'DEADLINE_EXCEEDED' });
  assert.equal(host.stats.protectedSpawns, 1);
  // Copy the persisted store so restart reconciliation cannot disturb the original live blocker.
  const recoveredState = path.join(path.dirname(stateDirectory), 'recovered-state');
  await cp(stateDirectory, recoveredState, { recursive: true });
  const reopened = new UnionHost({ stateDirectory: recoveredState,
    harnessDirectory: fileURLToPath(new URL('../harness/', import.meta.url)), maxConcurrentRuns: 1 });
  try {
    const restored = await reopened.call('job', { action: 'status', job_id: queued.job_id });
    assert.equal(restored.status, 'timed_out');
    assert.equal(restored.dispatch_state, 'failed');
    assert.equal(restored.error.code, 'DEADLINE_EXCEEDED');
    const opened = await reopened.call('context', { action: 'open', cwd, task: 'Read retained failure only' });
    try {
      await assert.rejects(reopened.call('run', { context_id: opened.context_id, operation_id: 'deadline',
        execution: program('throw Error("MUST NOT REPLAY")') }), { code: 'DEADLINE_EXCEEDED' });
    } finally { await reopened.call('task_close', { context_id: opened.context_id }); }
    assert.equal(reopened.stats.protectedSpawns, 0);
    const originalBlocker = await reopened.call('job', { action: 'status', operation_id: 'blocker' });
    assert.equal(originalBlocker.status, 'orphaned');
    assert.equal(originalBlocker.dispatch_state, 'unknown');
  } finally { await reopened.shutdown(); }
});

test('rules changed while queued refuse before spawn and expose the original error', async t => {
  const { host, run, blocker, cwd } = await fixture(t);
  const queued = await quick(run('stale'));
  await writeFile(path.join(cwd, 'AGENTS.md'), '# Newly applicable rules\nDo not dispatch stale work.\n');
  await host.call('job', { action: 'cancel', job_id: blocker.job_id });
  const result = await finished(host, queued.job_id);
  assert.equal(result.status, 'failed');
  assert.ok(['DOCUMENT_STALE', 'READ_REQUIRED'].includes(result.error.code));
  assert.equal(host.stats.protectedSpawns, 1);
});

test('retaining a closed context cannot dispatch its queued job later', async t => {
  const { host, run, blocker, context_id } = await fixture(t);
  const queued = await quick(run('retained'));
  await host.call('task_close', { context_id, owned_jobs: 'retain' });
  await host.call('job', { action: 'cancel', job_id: blocker.job_id });
  const result = await finished(host, queued.job_id);
  assert.equal(result.status, 'failed');
  assert.equal(result.error.code, 'CONTEXT_CLOSED');
  assert.equal(host.stats.protectedSpawns, 1);
});

test('queue wait_ms observes completion across admission, not just the old queued state', async t => {
  const { host, run, blocker, context_id } = await fixture(t);
  const queued = await quick(run('wait'));
  assert.equal(queued.status, 'queued');
  const waiting = host.call('job', { action: 'status', job_id: queued.job_id, wait_ms: 2000 });
  await delay(40);
  // Release the interactive blocker without charging Windows taskkill startup to the wait budget.
  await host.call('job', {
    action: 'input', context_id, operation_id: 'release-blocker', job_id: blocker.job_id,
    backend_instance: blocker.backend_instance, process_generation: blocker.process_generation,
    text: '', close_stdin: true,
  });
  assert.equal((await waiting).status, 'completed');
});

test('scope refresh invalidates queued work even if its original cwd is still authorized', async t => {
  const { host, run, blocker, context_id } = await fixture(t);
  const queued = await quick(run('old-scope'));
  await host.call('context', { action: 'refresh', context_id, targets: [] });
  await host.call('job', { action: 'cancel', job_id: blocker.job_id });
  const result = await finished(host, queued.job_id);
  assert.equal(result.error.code, 'SCOPE_CHANGED');
  assert.equal(host.stats.protectedSpawns, 1);
});

test('the bounded queue refuses overflow without reserving it and still permits deduplication', async t => {
  const { host, run, stateDirectory } = await fixture(t);
  const queued = await Promise.all(Array.from({ length: 32 }, (_, i) => run(`bounded-${i}`, { yield_time_ms: 0 })));
  assert.ok(queued.every(job => job.status === 'queued'));
  assert.equal((await run('bounded-0')).job_id, queued[0].job_id);
  await assert.rejects(run('overflow'), { code: 'LIMIT_EXCEEDED' });
  const disk = JSON.parse(await readFile(path.join(stateDirectory, 'state.json'), 'utf8'));
  assert.equal(Object.values(disk.operations).some(op => op.operation_id === 'overflow'), false);
  assert.equal(host.stats.protectedSpawns, 1);
});

test('cancellation interrupts a pending pre-spawn hook without dispatching later', async t => {
  let block = false, entered;
  const enteredPromise = new Promise(resolve => { entered = resolve; });
  let resume;
  const hook = new Promise(resolve => { resume = resolve; });
  const { host, run, blocker } = await fixture(t, { beforeStart: async () => { if (block) { entered(); await hook; } } });
  block = true;
  const queued = await quick(run('hook', { yield_time_ms: 0 }));
  await host.call('job', { action: 'cancel', job_id: blocker.job_id });
  await enteredPromise;
  const result = await quick(host.call('job', { action: 'cancel', job_id: queued.job_id }));
  assert.equal(result.status, 'cancelled');
  resume();
  await delay(30);
  assert.equal(host.stats.protectedSpawns, 1);
});
