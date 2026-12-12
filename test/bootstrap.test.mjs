import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UnionHost } from '../dist/host.js';

test('default document reads fit a harness guide, and oversized inline rules remain gated', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'union-bundle-'));
  const cwd = path.join(root, 'project');
  await mkdir(cwd);
  const host = new UnionHost({
    harnessDirectory: fileURLToPath(new URL('../harness/', import.meta.url)),
    stateDirectory: path.join(root, 'state'),
  });
  t.after(async () => {
    await host.shutdown();
    await rm(root, { recursive: true, force: true });
  });
  const rules = '規則😀'.repeat(5200);
  const file = path.join(cwd, 'check.txt');
  await writeFile(file, 'allowed');
  await writeFile(path.join(cwd, 'AGENTS.md'), rules);
  const open = { action: 'open', task: 'bounded startup', cwd };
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
