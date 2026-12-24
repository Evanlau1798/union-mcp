import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pkg from '../package.json' with { type: 'json' };
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const root = fileURLToPath(new URL('../', import.meta.url));

test('the complete Union catalog discloses external effects and cancellation consistently', async t => {
  await mkdir(path.join(root, '.artifacts'), { recursive: true });
  const dir = await mkdtemp(path.join(root, '.artifacts/tool-disclosure-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const client = new Client({ name: 'tool-disclosure', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [path.join(root, 'dist/server.js')], cwd: root,
    env: { UNION_MCP_ENABLE_WORK: '1', UNION_MCP_TELEMETRY: 'off', UNION_MCP_STATE_DIR: path.join(dir, 'state') }, stderr: 'pipe',
  }));
  assert.equal(client.getServerVersion().version, pkg.version);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    'agent', 'antigravity_list', 'antigravity_read', 'antigravity_status',
    'browser_use', 'codex_list', 'codex_read', 'codex_resume', 'codex_send', 'codex_start', 'codex_status', 'codex_stop', 'codex_watch',
    'computer_use', 'context', 'discover', 'edit', 'inbox', 'job', 'mcp', 'message', 'read', 'read_chat', 'run', 'schedule', 'search', 'steer', 'task_close', 'work', 'write',
  ]);
  const byName = new Map(tools.map(tool => [tool.name, tool]));
  const disclosures = {
    context: [/verify/, /one-time (?:dashboard )?code/, /records (?:a |the )?(?:successful )?connection/, /without opening a task/],
    run: [/native OS permissions/, /filesystem, process and network effects/, /oneshot, interactive and service/],
    mcp: [/downstream/, /tools/, /resources/, /prompts/, /modify local files/],
    browser_use: [/JavaScript/, /TaskSpace/, /signed-in pages/, /submit changes to remote services/],
    computer_use: [/capture/, /type/, /focus_app/, /modify application data/, /Background and foreground/],
    codex_send: [/agent thread/, /agent work/, /external-service effects/],
    codex_resume: [/agent thread/, /autonomous agent work/, /external-service effects/],
    job: [/stdin/, /terminate an owned process tree/, /arbitrary actions/],
    task_close: [/owned_jobs=retain/, /owned_jobs=cancel/, /terminate owned process trees/],
    work: [/paired Work/, /assign/, /commentary/],
    agent: [/authorized child/, /secret agent token/],
    codex_start: [/Codex/, /external-service effects/, /approval/],
    schedule: [/paired Work/, /draft/, /approval/, /external-service effects/],
  };
  for (const [name, phrases] of Object.entries(disclosures)) {
    for (const phrase of phrases) assert.match(byName.get(name).description, phrase, `${name} must disclose its effects`);
  }
  for (const phrase of [/native OS account permissions/, /not an OS sandbox/, /file reading\/search\/writing\/editing/,
    /native programs and shell commands/, /downstream MCP/, /Codex agent thread/, /Ego Browser/, /desktop capture\/input/, /guide:work/]) {
    assert.match(client.getInstructions(), phrase, 'initialize must disclose the complete capability and permission context');
  }
  for (const name of ['run', 'mcp', 'browser_use', 'computer_use', 'codex_send', 'codex_resume', 'codex_stop', 'job', 'task_close',
    'work', 'inbox', 'agent', 'message', 'steer', 'codex_start', 'schedule']) {
    assert.equal(byName.get(name).annotations.openWorldHint, true, `${name} can affect processes, applications or external services`);
    assert.equal(byName.get(name).annotations.destructiveHint, true, `${name} includes actions that can modify state or stop running work`);
    assert.equal(byName.get(name).annotations.readOnlyHint, false);
  }
  for (const name of ['read', 'search', 'discover', 'codex_list', 'codex_read', 'codex_status', 'antigravity_list', 'antigravity_read', 'antigravity_status']) {
    assert.equal(byName.get(name).annotations.readOnlyHint, true);
    assert.equal(byName.get(name).annotations.destructiveHint, false);
    if (name.startsWith('antigravity_')) assert.equal(byName.get(name).annotations.openWorldHint, false);
  }
  const opened = await client.callTool({ name: 'context', arguments: { action: 'open', cwd: dir, task: 'Catalog disclosure check' } });
  assert.notEqual(opened.isError, true);
  const context_id = opened.structuredContent.context_id;
  const discovery = await client.callTool({ name: 'discover', arguments: { context_id, kind: 'tools' } });
  assert.notEqual(discovery.isError, true);
  assert.equal(discovery.structuredContent.catalog_revision, `union-mcp-${pkg.version}`);
  for (const tool of discovery.structuredContent.tools) {
    assert.deepEqual(tool.annotations, byName.get(tool.name).annotations);
    assert.equal(tool.description, byName.get(tool.name).description);
  }
  assert.notEqual((await client.callTool({ name: 'task_close', arguments: { context_id } })).isError, true);
});
