import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UnionHost } from '../dist/host.js';

test('default document reads fit a harness guide, and oversized inline rules remain gated', async t => {
  const { host, cwd, open } = await sandbox(t);
  const rules = '規則😀'.repeat(5200);
  const file = path.join(cwd, 'check.txt');
  await writeFile(file, 'allowed');
  await writeFile(path.join(cwd, 'AGENTS.md'), rules);
  const legacy = await host.call('context', open);
  const doc = await host.call('read', { context_id: legacy.context_id, source: { kind: 'document', doc_id: 'core' } });
  assert.equal(doc.eof, true);
  const opened = await host.call('context', { ...open, include_guides: [] });
  const rule = opened.required_documents.find(d => d.doc_id.startsWith('project:'));
  assert.deepEqual(opened.pending_document_ids, [rule.doc_id]);
  assert.equal(rule.complete, false);
  assert.equal(opened.inline_documents[0].text, doc.text);
  const args = { context_id: opened.context_id, source: { kind: 'file', path: file } };
  await assert.rejects(host.call('read', args), { code: 'READ_REQUIRED' });
  let cursor, body = '';
  do {
    const page = await host.call('read', { context_id: opened.context_id, source: { kind: 'document', doc_id: rule.doc_id }, cursor });
    body += page.text;
    cursor = page.next_cursor;
  } while (cursor);
  assert.equal(body, rules);
  assert.equal((await host.call('read', args)).text, 'allowed');
  await writeFile(path.join(cwd, 'AGENTS.md'), rules + '!');
  await assert.rejects(host.call('read', args), { code: 'DOCUMENT_STALE' });
});
async function sandbox(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'union-tools-'));
  const cwd = path.join(root, 'project');
  await mkdir(cwd);
  const host = new UnionHost({ harnessDirectory: fileURLToPath(new URL('../harness/', import.meta.url)), stateDirectory: path.join(root, 'state') });
  t.after(async () => { await host.shutdown(); await rm(root, { recursive: true, force: true, maxRetries: 5 }); });
  return { cwd, host, open: { action: 'open', task: 'Tool startup and response bounds', cwd } };
}

test('tool selection bundles only the requested domains and exposes an exact catalog subset', async t => {
  const { host, open } = await sandbox(t);
  const reply = await host.call('context', { ...open, for_tools: ['codex_status', 'codex_read', 'antigravity_read'] });
  assert.deepEqual(reply.inline_documents.map(d => d.doc_id), ['core','guide:codex','guide:antigravity']);
  const args = { context_id: reply.context_id, kind: 'schema', ids: ['codex_status', 'antigravity_read'] };
  const result = await host.call('discover', args);
  assert.deepEqual(result.tools.map(tool => tool.name).sort(), args.ids.sort());
  assert.ok(result.tools.every(tool => tool.inputSchema));
  await assert.rejects(host.call('context', { ...open, for_tools: ['codex_typo'] }), { code: 'INVALID_ARGUMENT' });
});

test('batched files keep individual gates, immutable cursors and request order', async t => {
  const { host, cwd, open } = await sandbox(t);
  const body = '檔案😀'.repeat(4300);
  await writeFile(path.join(cwd, 'a'), 'alpha');
  await writeFile(path.join(cwd, 'b'), body);
  const { context_id } = await host.call('context', { ...open, include_guides: [] });
  const paths = ['a', 'b', path.join(cwd, '..', 'outside')];
  await writeFile(paths[2], 'out of scope');
  const result = await host.call('read', { context_id, source: { kind: 'files', paths } });
  assert.equal(result.all_succeeded, false);
  const [first, second, refused] = result.items;
  assert.equal(first.text, 'alpha');
  assert.ok(second.next_cursor && second.byte_end + first.byte_end <= 40960);
  assert.equal(refused.error.code, 'SCOPE_CHANGED');
  assert.equal(refused.text, undefined);
  await writeFile(path.join(cwd, 'b'), 'changed');
  const tail = await host.call('read', { context_id, source: { kind: 'file', path: 'b' }, cursor: second.next_cursor, max_bytes: 40960 });
  assert.equal(second.text + tail.text, body);
  assert.equal(tail.sha256, second.sha256);
});

test('job read can wait for exit and return a complete selected stream with status', async t => {
  const { host, open } = await sandbox(t);
  const { context_id } = await host.call('context', { ...open, include_guides: ['guide:native-exec'] });
  const command = { context_id, operation_id: 'wait-for-output', yield_time_ms: 0,
    execution: {kind:'program', executable:process.execPath, args:['-e','setTimeout(()=>process.stdout.write("Q".repeat(12000)),250)']} };
  const start = await host.call('run', command);
  const read = await host.call('job', { action:'read', job_id:start.job_id, stream:'stdout', wait_ms:10000, max_bytes:16384 });
  assert.equal(read.status, 'completed');
  assert.equal(read.exit_code, 0);
  assert.equal(read.text, 'Q'.repeat(12000));
  assert.ok(read.eof && !read.truncated);
  const done = await host.call('job', {action:'status', job_id:start.job_id});
  assert.equal(done.output.preview_complete, false);
});

test('a complete preview can replace job read only when output was retained', async t => {
  const { host, open } = await sandbox(t);
  const { context_id } = await host.call('context', { ...open, for_tools: ['run'] });
  const run = operation_id => host.call('run', { context_id, operation_id, yield_time_ms: 10000,
    execution: { kind: 'program', executable: process.execPath, args: ['-e', 'process.stdout.write("ok")'] } });
  const success = await run('short');
  assert.equal(success.output.preview, 'ok');
  assert.equal(success.output.preview_complete, true);
  t.mock.method(host.state.store, 'appendOutput', () => { throw Error('spool unavailable'); });
  const failed = await run('lost');
  assert.equal(failed.error.code, 'OUTPUT_WRITE_FAILED');
  const page = await host.call('job', { action: 'read', job_id: failed.job_id });
  assert.equal(page.error.code, 'OUTPUT_WRITE_FAILED');
  assert.equal(page.truncated, true);
  assert.equal(failed.output.preview_complete, false);
});
