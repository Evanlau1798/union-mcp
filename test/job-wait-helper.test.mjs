import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { waitForJob } from './support/wait-for-job.mjs';

test('completion checks follow yielded receipts without repeating run or accepting active jobs', async () => {
  const calls = [];
  const states = ['running', 'completed'];
  const host = { async call(tool, args) {
    calls.push({ tool, args });
    return { job_id: 'owned', status: states.shift(), output: { preview: 'CMD-BATCH-OK' } };
  } };
  const result = await waitForJob(host, { job_id: 'owned', status: 'queued' });
  assert.equal(result.status, 'completed');
  assert.equal(result.output.preview, 'CMD-BATCH-OK');
  assert.equal(calls.length, 2);
  assert.ok(calls.every(({ tool, args }) => tool === 'job' && args.action === 'status' && args.job_id === 'owned' && args.wait_ms > 0 && args.wait_ms <= 1000));
});

test('completion checks preserve terminal failure and completed receipts without polling', async () => {
  const host = { call() { assert.fail('terminal receipts must not poll'); } };
  for (const status of ['completed', 'failed', 'cancelled', 'orphaned']) {
    const receipt = { job_id: 'owned', status };
    assert.equal(await waitForJob(host, receipt), receipt);
  }
});

test('completion checks fail within a bounded deadline if the job never settles', async () => {
  const host = { async call() { await delay(5); return { job_id: 'owned', status: 'running' }; } };
  await assert.rejects(waitForJob(host, { job_id: 'owned', status: 'running' }, 20), /owned.*did not settle/);
});
