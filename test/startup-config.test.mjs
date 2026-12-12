import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const root = fileURLToPath(new URL('../', import.meta.url));
test.before(() => mkdir(path.join(root, '.artifacts'), { recursive: true }));
const server = path.join(root, 'dist/server.js');
const data = result => {
  assert.notEqual(result.isError, true, JSON.stringify(result));
  return result.structuredContent;
};
async function document(client, context_id, doc_id) {
  let cursor, body = '';
  do {
    const page = data(await client.callTool({ name: 'read', arguments: {
      context_id, source: { kind: 'document', doc_id }, ...(cursor ? { cursor } : {}),
    } }));
    body += page.text; cursor = page.next_cursor;
  } while (cursor);
  return body;
}

test('the package entry discovers configured global skills with exact namespaces and retains project sources', async t => {
  const dir = await mkdtemp(path.join(root, '.artifacts/startup-skills-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cwd = path.join(dir, 'project');
  const global = path.join(dir, 'global');
  const local = path.join(cwd, '.agents', 'skills');
  for (const folder of [global, local]) {
    await mkdir(path.join(folder, 'shared', 'references'), { recursive: true });
    await writeFile(path.join(folder, 'shared', 'SKILL.md'), '---\nname: shared\ndescription: Synthetic startup skill.\n---\n' + folder);
    await writeFile(path.join(folder, 'shared', 'references', 'detail.md'), 'Exact source reference: ' + folder);
  }
  const client = new Client({ name: 'startup-skills', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], cwd: root, stderr: 'pipe', env: {
    UNION_MCP_TELEMETRY: 'off', UNION_MCP_STATE_DIR: path.join(dir, 'state'),
    UNION_MCP_SKILL_SOURCES: JSON.stringify([{ source: 'global-test', root: global, scope: 'global' }]),
    UNION_CODEX_DAEMON_HOME: dir, UNION_CODEX_DAEMON_EXECUTABLE: process.execPath,
    UNION_AGENT_DESKTOP_EXECUTABLE: process.execPath, UNION_AGENT_DESKTOP_SHA256: '0'.repeat(64),
    UNION_CUA_DRIVER_EXECUTABLE: process.execPath, UNION_CUA_DRIVER_SHA256: '0'.repeat(64),
  } }));
  const opened = data(await client.callTool({ name: 'context', arguments: { action: 'open', cwd, task: 'Configured skill delivery' } }));
  const context_id = opened.context_id;
  const catalog = data(await client.callTool({ name: 'discover', arguments: { context_id, kind: 'skills' } }));
  assert.deepEqual(catalog.skills.map(skill => skill.id).sort(), ['skill:global-test:shared', 'skill:project:shared']);
  assert.equal(catalog.collisions.length, 1);
  const selected = catalog.skills.find(skill => skill.source === 'global-test');
  const denied = await client.callTool({ name: 'read', arguments: { context_id, source: { kind: 'document', doc_id: selected.doc_id } } });
  assert.equal(denied.isError, true);
  assert.equal(denied.structuredContent.code, 'READ_REQUIRED');
  for (const entry of opened.required_documents) await document(client, context_id, entry.doc_id);
  await document(client, context_id, 'guide:skills');
  assert.match(await document(client, context_id, selected.doc_id), /Synthetic startup skill/);
  assert.equal(await document(client, context_id, selected.reference_doc_ids[0]), 'Exact source reference: ' + global);
  data(await client.callTool({ name: 'task_close', arguments: { context_id } }));
});

test('invalid skill configuration and incomplete provider pairs refuse startup without printing configuration', { timeout: 60_000 }, async t => {
  const dir = await mkdtemp(path.join(root, '.artifacts/startup-refusal-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const valid = { source: 'configured', root: dir, scope: 'global' };
  const invalidSkills = ['{DO-NOT-LOG-CONFIG', {}, [{ ...valid, root: 'relative' }],
    [{ ...valid, source: 'project' }], [{ ...valid, source: 'invalid:namespace' }], [valid, valid],
    [{ ...valid, execute: 'DO-NOT-LOG-CONFIG' }], [{ ...valid, scope: 'arbitrary' }]];
  const settings = [
    ...invalidSkills.map(value => ({ UNION_MCP_SKILL_SOURCES: typeof value === 'string' ? value : JSON.stringify(value) })),
    { UNION_CODEX_DAEMON_HOME: dir },
    { UNION_CODEX_DAEMON_EXECUTABLE: process.execPath },
    { UNION_AGENT_DESKTOP_EXECUTABLE: process.execPath },
    { UNION_AGENT_DESKTOP_SHA256: '0'.repeat(64) },
    { UNION_CUA_DRIVER_EXECUTABLE: process.execPath },
    { UNION_CUA_DRIVER_SHA256: '0'.repeat(64) },
    { UNION_ANTIGRAVITY_ROOT: 'relative-history' },
    { UNION_ANTIGRAVITY_ROOT: '' },
  ];
  for (const [index, vars] of settings.entries()) {
    await t.test(`reject configuration ${index}: ${Object.keys(vars)[0]}`, async () => {
      const child = spawn(process.execPath, [server], { cwd: root, windowsHide: true,
        env: { SystemRoot: process.env.SystemRoot, UNION_MCP_STATE_DIR: path.join(dir, String(index)), ...vars },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let output = '';
      child.stdout.on('data', chunk => { output += chunk; });
      child.stderr.on('data', chunk => { output += chunk; });
      const ended = once(child, 'exit');
      const timeout = new AbortController();
      try {
        const result = await Promise.race([ended, delay(3000, null, { signal: timeout.signal })]);
        assert.ok(result, `invalid startup configuration ${index} must terminate`);
        assert.notEqual(result[0], 0);
        assert.ok(!output.includes('DO-NOT-LOG-CONFIG'));
      } finally {
        timeout.abort();
        if (child.exitCode === null && child.signalCode === null) { child.kill(); await ended; }
      }
    });
  }
});
