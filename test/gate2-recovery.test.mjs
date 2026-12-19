import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { UnionHost } from '../dist/host.js';
import { DurableStore } from '../dist/store.js';

const harnessDirectory = fileURLToPath(new URL('../harness/', import.meta.url));

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'union-recovery-'));
  const cwd = path.join(root, 'project');
  await mkdir(cwd);
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return { cwd, harnessDirectory, stateDirectory: path.join(root, 'state') };
}

async function ready(host, cwd) {
  const opened = await host.call('context', { action: 'open', task: 'Test job recovery', cwd });
  const context_id = opened.context_id;
  for (const doc_id of [...opened.required_documents.map(doc => doc.doc_id), 'guide:native-exec']) {
    let cursor;
    do {
      const page = await host.call('read', { context_id, source: { kind: 'document', doc_id }, ...(cursor ? { cursor } : {}) });
      cursor = page.next_cursor;
    } while (cursor);
  }
  return context_id;
}

const program = (code) => ({ kind: 'program', executable: process.execPath, args: ['-e', code] });

test('a host with a stale durable state cannot dispatch over another host’s receipts', async t => {
  const options = await fixture(t);
  const hostA = new UnionHost(options);
  const hostB = new UnionHost(options);
  const contextA = await ready(hostA, options.cwd);
  const contextB = await ready(hostB, options.cwd);
  await hostA.call('write', { context_id: contextA, operation_id: 'first', path: 'first.txt', content: 'first' });
  await assert.rejects(hostB.call('write', {
    context_id: contextB, operation_id: 'second', path: 'second.txt', content: 'second',
  }), { code: 'STATE_CONFLICT' });
  await assert.rejects(readFile(path.join(options.cwd, 'second.txt')), { code: 'ENOENT' });
  const reopened = new UnionHost(options);
  const receipt = await reopened.call('job', { action: 'status', operation_id: 'first' });
  assert.equal(receipt.dispatch_state, 'completed');
});

test('a post-spawn receipt failure still drains, settles and releases the run slot', async t => {
  const options = await fixture(t);
  const host = new UnionHost({ ...options, maxConcurrentRuns: 1 });
  const context_id = await ready(host, options.cwd);
  const updateJob = DurableStore.prototype.updateJob;
  const patch = t.mock.method(DurableStore.prototype, 'updateJob', function (jobId, fields) {
    if (fields.status === 'running') {
      patch.mock.restore();
      throw new Error('fixture receipt write failure');
    }
    return updateJob.call(this, jobId, fields);
  });
  await assert.rejects(host.call('run', {
    context_id, operation_id: 'receipt-failure', execution: program('console.log("supervised")'),
  }), /fixture receipt write failure/);
  const keepAlive = setTimeout(() => {}, 10000);
  t.after(() => clearTimeout(keepAlive));
  const next = await host.call('run', {
    context_id, operation_id: 'next', execution: program('console.log("next")'),
    execution_deadline_ms: 8000, yield_time_ms: 6000,
  });
  assert.equal(next.status, 'completed');
  const prior = await host.call('job', { action: 'status', operation_id: 'receipt-failure' });
  assert.equal(prior.status, 'completed');
  assert.match(prior.output.preview, /supervised/);
});

test('an active job’s output remains pageable across the initial retention deadline', async t => {
  const options = await fixture(t);
  let now = 100;
  const host = new UnionHost({ ...options, now: () => now, retentionMs: 50, pageBytes: 1024 });
  const context_id = await ready(host, options.cwd);
  const run = await host.call('run', {
    context_id, operation_id: 'long-lived', lifetime: 'interactive', yield_time_ms: 30,
    execution: program('process.stdout.write("x".repeat(3000)); process.stdin.resume();'),
  });
  try {
    let status;
    for (let attempt = 0; attempt < 20; attempt++) {
      status = await host.call('job', { action: 'status', job_id: run.job_id });
      if (status.output.stdout_bytes === 3000) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(status.output.stdout_bytes, 3000);
    now = 151;
    const request = { action: 'read', job_id: run.job_id, stream: 'stdout' };
    const first = await host.call('job', request);
    assert.equal(first.eof, false);
    const second = await host.call('job', { ...request, cursor: first.next_cursor });
    assert.equal(second.byte_start, 1024);
    await host.call('job', { action: 'cancel', job_id: run.job_id });
    const last = await host.call('job', { ...request, cursor: second.next_cursor });
    assert.equal(last.byte_end, 3000);
  } finally {
    await host.call('job', { action: 'cancel', job_id: run.job_id });
  }
});
