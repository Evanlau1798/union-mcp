import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

test('public stdio run returns a queued receipt while all four native slots are occupied', { timeout: 30000 }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'union-stdio-queue-'));
  const client = new Client({ name: 'queue-regression', version: '1' });
  let context_id;
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    return result.structuredContent;
  };
  t.after(async () => {
    try { if (context_id) await call('task_close', { context_id, owned_jobs: 'cancel' }); }
    finally {
      await client.close();
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });
  await client.connect(new StdioClientTransport({ command: process.execPath,
    args: [fileURLToPath(new URL('../dist/server.js', import.meta.url))], stderr: 'ignore',
    env: { ...process.env, UNION_MCP_STATE_DIR: path.join(root, 'state'), UNION_MCP_UPDATE_CHECK: 'off' },
  }));
  const opened = await call('context', { action: 'open', cwd: root, task: 'Public queued run regression' });
  context_id = opened.context_id;
  for (const doc_id of [...opened.required_documents.map(doc => doc.doc_id), 'guide:native-exec']) {
    let cursor;
    do {
      const page = await call('read', { context_id, source: { kind: 'document', doc_id }, ...(cursor ? { cursor } : {}) });
      cursor = page.next_cursor;
    } while (cursor);
  }
  const run = (operation_id, code) => call('run', { context_id, operation_id, yield_time_ms: 30,
    execution: { kind: 'program', executable: process.execPath, args: ['-e', code] }, lifetime: 'interactive' });
  const blockers = [];
  for (let i = 0; i < 4; i++) {
    const job = await run(`stdio-block-${i}`, 'process.stdin.resume()');
    assert.equal(job.status, 'running');
    blockers.push(job);
  }
  const started = performance.now();
  const queued = await run('stdio-queued', 'console.log("STDIO QUEUE COMPLETE")');
  assert.ok(performance.now() - started < 1000, 'queued receipt exceeded the bounded transport wait');
  assert.equal(queued.status, 'queued');
  assert.equal(queued.dispatch_state, 'reserved');
  assert.equal((await call('job', { action: 'status', operation_id: 'stdio-queued' })).job_id, queued.job_id);
  const duplicate = await run('stdio-queued', 'console.log("MUST NOT RUN")');
  assert.equal(duplicate.job_id, queued.job_id);
  assert.equal(duplicate.deduplicated, true);
  await call('job', { action: 'cancel', job_id: blockers[0].job_id });
  const completed = await call('job', { action: 'status', job_id: queued.job_id, wait_ms: 3000 });
  assert.equal(completed.status, 'completed');
  assert.match(completed.output.preview, /STDIO QUEUE COMPLETE/);
  assert.doesNotMatch(completed.output.preview, /MUST NOT RUN/);
});
