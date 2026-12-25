import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { UnionHost } from '../dist/host.js';
import { createServer } from '../dist/server-runtime.js';
import { UpdateChecker, installedCommit } from '../dist/updates.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const releaseMetadata={tag_name:'v0.7.0',draft:false,prerelease:false};
const githubResponse=(url,commit='b'.repeat(40))=>Response.json(String(url).endsWith('/releases/latest')?releaseMetadata:{object:{sha:commit,type:'commit'}});
const available = {
  status: 'available', installed_commit: 'a'.repeat(40), latest_commit: 'b'.repeat(40), commits_ahead: 2,
  repository: 'https://github.com/Evanlau1798/union-mcp',
  reminder: 'At task end, tell the user an update is available to install. Do not install it automatically.',
};

test('only an explicitly clean build revision is accepted', async t => {
  await mkdir(path.join(root, '.artifacts'), { recursive: true });
  const dir = await mkdtemp(path.join(root, '.artifacts', 'update-provenance-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'build-info.json');
  for (const dirty of [undefined, null, 'false', true, false]) {
    await writeFile(file, JSON.stringify({ repository: available.repository, commit: available.installed_commit, dirty }));
    assert.equal(installedCommit(file), dirty === false ? available.installed_commit : null, `dirty=${dirty}`);
  }
});

test('maintenance cannot pass an admitted request, and holds new calls until released', async t => {
  await mkdir(path.join(root, '.artifacts'), { recursive: true });
  const dir = await mkdtemp(path.join(root, '.artifacts', 'update-admission-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let release, started;
  const entered = new Promise(resolve => { started = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  const host = new UnionHost({ harnessDirectory: path.join(root, 'harness'), stateDirectory: dir,
    updateChecker: { snapshot: available, check: async () => { started(); await held; return available; } } });
  t.after(() => host.shutdown());
  const pending = host.call('context', { action: 'open', cwd: root, task: 'admitted before maintenance' });
  await entered;
  const lock = new DatabaseSync(path.join(dir, 'maintenance.sqlite'));
  try {
    assert.throws(() => lock.exec('BEGIN EXCLUSIVE'), /locked/);
  } finally { release(); }
  await pending;
  lock.exec('BEGIN EXCLUSIVE');
  try {
    await assert.rejects(host.call('context', { action: 'open', cwd: root, task: 'late request' }), { code: 'UPDATE_IN_PROGRESS' });
    const restarted = new UnionHost({ harnessDirectory: path.join(root, 'harness'), stateDirectory: dir });
    try { await assert.rejects(restarted.call('context', { action: 'open', cwd: root, task: 'candidate during readiness' }), { code: 'UPDATE_IN_PROGRESS' }); }
    finally { await restarted.shutdown(); }
  } finally { lock.close(); }
  assert.ok((await host.call('context', { action: 'open', cwd: root, task: 'after maintenance' })).context_id);
});

test('server instructions remain stable across update statuses for connector schema snapshots', async t => {
  const instructions = [];
  for (const status of ['available', 'current']) {
    const server = createServer({ updateStatus: { ...available, status } });
    const client = new Client({ name: 'static-update-instructions', version: '1' });
    const [local, remote] = InMemoryTransport.createLinkedPair();
    t.after(async () => { await client.close(); await server.close(); });
    await server.connect(remote);await client.connect(local);instructions.push(client.getInstructions());
  }
  assert.equal(instructions[0], instructions[1]);
  assert.match(instructions[0], /update_check/);
});

test('MCP initialization, context and task close report updates and the end-of-task user reminder', async t => {
  await mkdir(path.join(root, '.artifacts'), { recursive: true });
  const dir = await mkdtemp(path.join(root, '.artifacts', 'update-notice-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const host = new UnionHost({ harnessDirectory: path.join(root, 'harness'), stateDirectory: dir,
    updateChecker: { snapshot: available, check: async () => available } });
  const server = createServer(host), client = new Client({ name: 'update-notice', version: '1' });
  const [local, remote] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); await host.shutdown(); });
  await server.connect(remote); await client.connect(local);
  assert.match(client.getInstructions(), /update is available/i);
  const opened = await client.callTool({ name: 'context', arguments: { action: 'open', cwd: root, task: 'update notice' } });
  assert.deepEqual(opened.structuredContent.update_check, available);
  const closed = await client.callTool({ name: 'task_close', arguments: { context_id: opened.structuredContent.context_id } });
  assert.equal(closed.structuredContent.closed, true);
  assert.deepEqual(closed.structuredContent.update_check, available);
  assert.match(closed.structuredContent.agent_notice, /At task end/);
});

test('GitHub checks are bounded, coalesced, cached and require a verified newer descendant', async () => {
  let calls = 0, now = 1000;
  const urls = [];
  const checker = new UpdateChecker({ commit: 'a'.repeat(40), now: () => now, fetch: async url => {
    calls++; urls.push(String(url));
    return String(url).includes('/compare/') ? Response.json({ status: 'ahead', ahead_by: 2, behind_by: 0 }) : githubResponse(url,calls>3?'a'.repeat(40):'b'.repeat(40));
  } });
  const results = await Promise.all([checker.check(), checker.check(), checker.check()]);
  assert.ok(results.every(r => r.status === 'available' && r.commits_ahead === 2));
  assert.equal(calls, 3);
  assert.ok(urls[2].endsWith('?per_page=1&page=2'), 'omit file patches from the comparison');
  await checker.check(); assert.equal(calls, 3);
  now += 60 * 60 * 1000 + 1;
  assert.equal((await checker.check()).status, 'current'); assert.equal(calls, 5);
});

test('local-only and diverged commits are not advertised as installable updates', async () => {
  for (const [native, expected] of [['behind', 'local_ahead'], ['diverged', 'diverged']]) {
    const checker = new UpdateChecker({ commit: 'a'.repeat(40), fetch: async url => String(url).includes('/compare/') ? Response.json({ status: native, ahead_by: 1, behind_by: 2 }) : githubResponse(url) });
    const result = await checker.check(); assert.equal(result.status, expected); assert.equal(result.reminder, undefined);
  }
});

test('offline, HTTP failures, malformed or oversized responses and hard deadlines fail open without details leakage', async () => {
  for (const request of [async () => { throw new Error('SECRET=do-not-report'); }, async () => new Response('private', { status: 403 }),
    async () => Response.json({ sha: 'not-a-commit' }), async () => new Response('x'.repeat(70000))]) {
    const checker = new UpdateChecker({ commit: 'a'.repeat(40), fetch: request });
    const result = await checker.check(); assert.equal(result.status, 'unavailable');
    assert.ok(!JSON.stringify(result).includes('SECRET')); assert.equal(result.reminder, undefined);
  }
  const slow = new UpdateChecker({ commit: 'a'.repeat(40), timeoutMs: 15, fetch: () => new Promise(() => {}) });
  const started = Date.now(); assert.equal((await slow.check()).status, 'unavailable'); assert.ok(Date.now() - started < 500);
});

test('disabled and missing build revisions never perform network requests', async () => {
  const request = () => { assert.fail('network must remain unused'); };
  assert.equal((await new UpdateChecker({ commit: null, fetch: request }).check()).status, 'unknown_revision');
  assert.equal((await new UpdateChecker({ commit: 'a'.repeat(40), enabled: false, fetch: request }).check()).status, 'disabled');
});

test('failed refreshes clear stale availability and release error response bodies', async () => {
  let now = 1000, fail = false, cancelled = false;
  const checker = new UpdateChecker({ commit: 'a'.repeat(40), now: () => now, fetch: async url => {
    if (fail) return new Response(new ReadableStream({ cancel() { cancelled = true; } }), { status: 403 });
    return String(url).includes('/compare/') ? Response.json({ status: 'ahead', ahead_by: 1, behind_by: 0 }) : githubResponse(url);
  } });
  assert.equal((await checker.check()).status, 'available');now += 3600001;fail = true;
  const result = await checker.check();assert.equal(result.status, 'unavailable');
  assert.equal(result.latest_commit, undefined);assert.equal(result.commits_ahead, undefined);assert.equal(cancelled, true);
});

test('latest release resolves its tag, never the moving main target_commitish or commit file patches', async () => {
  const urls=[];
  const checker = new UpdateChecker({ commit: 'a'.repeat(40), fetch: async url => {
    urls.push(String(url));return githubResponse(url,'a'.repeat(40));
  } });
  const result=await checker.check();assert.equal(result.status,'current');assert.equal(result.latest_release,'v0.7.0');
  assert.deepEqual(urls,['https://api.github.com/repos/Evanlau1798/union-mcp/releases/latest','https://api.github.com/repos/Evanlau1798/union-mcp/git/ref/tags/v0.7.0']);
});

test('annotated release tags peel to an exact commit and unrelated main progress is ignored',async()=>{
 const checker=new UpdateChecker({commit:'a'.repeat(40),fetch:async url=>{
  url=String(url);if(url.endsWith('/releases/latest'))return Response.json({...releaseMetadata,target_commitish:'main'});
  if(url.includes('/git/ref/tags/'))return Response.json({object:{type:'tag',sha:'c'.repeat(40)}});
  if(url.includes('/git/tags/'))return Response.json({object:{type:'commit',sha:'a'.repeat(40)}});
  assert.fail('main or compare must not be consulted for an already installed release');
 }});assert.equal((await checker.check()).status,'current');
});

test('absent, draft, prerelease, unsafe and cyclic release tags cannot advertise an update',async()=>{
 for(const metadata of [null,{...releaseMetadata,draft:true},{...releaseMetadata,prerelease:true},{...releaseMetadata,tag_name:'../heads/main'},releaseMetadata]){
  let calls=0;const checker=new UpdateChecker({commit:'a'.repeat(40),fetch:async url=>{
   assert.ok(++calls<=7);return String(url).endsWith('/releases/latest')?(metadata?Response.json(metadata):new Response('',{status:404})):Response.json({object:{type:'tag',sha:'c'.repeat(40)}});
  }});const result=await checker.check();assert.equal(result.status,'unavailable');assert.equal(result.reminder,undefined);assert.equal(result.latest_commit,undefined);if(metadata===null)assert.equal(result.reason,'no_published_release');
 }
});
