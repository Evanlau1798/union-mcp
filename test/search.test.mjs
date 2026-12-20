import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { UnionHost } from '../dist/host.js';

test('search accepts a single native file without widening the request to its siblings', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'union-mcp-search-'));
  const cwd = path.join(root, '中文 data');
  await mkdir(cwd);
  const host = new UnionHost({
    stateDirectory: path.join(root, 'state'), harnessDirectory: fileURLToPath(new URL('../harness/', import.meta.url)),
  });
  t.after(async () => {
    await host.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const csv = path.join(cwd, 'items.csv');
  const outside = path.join(root, 'other.csv');
  await writeFile(csv, 'item,amount\r\nTea,9\r\nTea,11');
  await writeFile(path.join(cwd, 'same.csv'), 'Tea,22');
  await writeFile(outside, 'Tea,33');
  const { context_id } = await host.call('context', { action: 'open', cwd, task: 'Find Tea', for_tools: ['search'] });
  const search = options => host.call('search', { context_id, path: 'items.csv', pattern: 'Tea', ...options });
  const canonical = await realpath(csv);
  const content = await search({ max_results: 1 });
  assert.equal(content.root, canonical);
  assert.deepEqual(content.matches, [{ path: canonical, line: 2, column: 1, preview: 'Tea,9' }]);
  assert.equal(content.visited_files, 1);
  assert.equal(content.truncated, true);
  assert.deepEqual((await search({ path: csv, mode: 'files', pattern: '*.csv' })).matches, [{ path: canonical }]);
  assert.deepEqual((await search({ pattern: 'Tea,22' })).matches, []);
  await assert.rejects(search({ path: outside }), { code: 'SCOPE_CHANGED' });
});
