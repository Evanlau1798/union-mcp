import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, mkdir, copyFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
const root = fileURLToPath(new URL('../', import.meta.url));

test('stamping includes untracked source and never claims clean after a Git status failure', async t => {
  const dir = await mkdtemp(path.join(root, '.artifacts', 'stamp-provenance-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'scripts'));
  const script = path.join(dir, 'scripts/stamp-build.mjs');await copyFile(path.join(root, 'scripts/stamp-build.mjs'), script);
  const git = (...args) => execFileSync('git', args, { cwd: dir, windowsHide: true, stdio: 'pipe' });
  git('init');git('config', 'user.email', 'fixture@example.invalid');git('config', 'user.name', 'Stamp Fixture');
  await writeFile(path.join(dir, '.gitignore'), 'dist/\n');git('add', '.');git('commit', '-m', 'fixture: stamp');
  const stamp = async (extra = []) => {
    execFileSync(process.execPath, [...extra, script], { cwd: dir, windowsHide: true });
    return JSON.parse(await readFile(path.join(dir, 'dist/build-info.json'), 'utf8'));
  };
  assert.equal((await stamp()).dirty, false);
  await writeFile(path.join(dir, 'untracked.ts'), 'export const changed = true;');
  const untracked = await stamp();
  await t.test('untracked source marks a build dirty', () => assert.equal(untracked.dirty, true));
  const preload = path.join(dir, 'status-failure.mjs');
  await writeFile(preload, `import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';const original=cp.execFileSync;cp.execFileSync=(file,args,options)=>{if(args[0]==='status')throw new Error('status unavailable');return original(file,args,options)};syncBuiltinESMExports();`);
  const failed = await stamp(['--import', pathToFileURL(preload).href]);
  assert.notEqual(failed.dirty, false);assert.equal(failed.commit, null);
});

test('an archive nested inside another checkout never inherits that parent repository revision', async t => {
  const dir = await mkdtemp(path.join(root, '.artifacts', 'stamp-archive-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'scripts'));
  const script = path.join(dir, 'scripts/stamp-build.mjs');await copyFile(path.join(root, 'scripts/stamp-build.mjs'), script);
  execFileSync(process.execPath, [script], { cwd: dir, windowsHide: true });
  assert.equal(JSON.parse(await readFile(path.join(dir, 'dist/build-info.json'), 'utf8')).commit, null);
});

test('normal build stamps the packaged runtime revision instead of relying on the caller cwd', async () => {
  const file = path.join(root, 'dist/build-info.json');
  assert.equal(existsSync(file), true, 'npm run build must stamp the installed commit');
  const info = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(info.commit, execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true }).trim());
  assert.equal(info.repository, 'https://github.com/Evanlau1798/union-mcp');
});

test('real stdio initialization and task receipts disclose a disabled update check without launching probes', async t => {
  const state = await mkdtemp(path.join(root, '.artifacts', 'update-startup-'));
  const client = new Client({ name: 'update-startup', version: '1' });
  t.after(async () => { await client.close(); await rm(state, { recursive: true, force: true }); });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(root, 'dist/server.js')], cwd: state,
    stderr: 'ignore', env: { UNION_MCP_TELEMETRY: 'off', UNION_MCP_STATE_DIR: state, UNION_MCP_UPDATE_CHECK: 'off' } }));
  assert.match(client.getInstructions(), /update_check/);
  const opened = await client.callTool({ name: 'context', arguments: { action: 'open', cwd: root, task: 'offline startup' } });
  assert.equal(opened.structuredContent.update_check.status, 'disabled');
  const closed = await client.callTool({ name: 'task_close', arguments: { context_id: opened.structuredContent.context_id } });
  assert.equal(closed.structuredContent.closed, true);
  assert.equal(closed.structuredContent.update_check.status, 'disabled');
});
