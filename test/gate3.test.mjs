import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UnionHost } from '../dist/host.js';

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const harnessDir = fileURLToPath(new URL('../harness/', import.meta.url));

async function readDocToEof(host, contextId, docId) {
  let page = await host.call('read', { context_id: contextId, source: { kind: 'document', doc_id: docId } });
  let text = page.text;
  while (!page.eof) {
    page = await host.call('read', {
      context_id: contextId,
      source: { kind: 'document', doc_id: docId },
      cursor: page.next_cursor,
    });
    text += page.text;
  }
  return text;
}

async function openAndReady(host, cwd, extraDocs = []) {
  const opened = await host.call('context', { action: 'open', task: 'Gate 3 test', cwd });
  for (const doc of opened.required_documents) {
    await readDocToEof(host, opened.context_id, doc.doc_id);
  }
  for (const extra of extraDocs) {
    await readDocToEof(host, opened.context_id, extra);
  }
  return opened;
}

test('CP3-A: thin skills loader handles BOM, collisions, gated on-demand body/references, and selective refresh; MCP import parses JSON/TOML with zero execution or secret leakage', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'union-mcp-g3a-'));
  const stateDir = path.join(root, 'state');
  const globalSkills = path.join(root, 'global-skills');
  const workDir = path.join(root, 'workspace');
  const projectSkills = path.join(workDir, '.agents', 'skills');

  await mkdir(path.join(globalSkills, 'shared-skill', 'references'), { recursive: true });
  await mkdir(path.join(globalSkills, 'unused-skill'), { recursive: true });
  await mkdir(path.join(projectSkills, 'shared-skill'), { recursive: true });
  await mkdir(stateDir, { recursive: true });

  t.after(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  // BOM + frontmatter + reference file + same-name collision across global & project sources.
  const globalSkillFile = path.join(globalSkills, 'shared-skill', 'SKILL.md');
  await writeFile(
    globalSkillFile,
    '\uFEFF---\nname: shared-skill\ndescription: Global version of shared skill.\n---\n# Global Shared Skill\nSee references/guide.md.\n',
  );
  await writeFile(path.join(globalSkills, 'shared-skill', 'references', 'guide.md'), '# Global Reference\nDetail body.\n');
  await writeFile(
    path.join(globalSkills, 'unused-skill', 'SKILL.md'),
    '---\nname: unused-skill\ndescription: Unused skill.\n---\n# Unused\n',
  );
  await writeFile(
    path.join(projectSkills, 'shared-skill', 'SKILL.md'),
    '---\nname: shared-skill\ndescription: Project override version.\n---\n# Project Shared Skill\n',
  );

  const host = new UnionHost({
    harnessDirectory: harnessDir,
    stateDirectory: stateDir,
    skillSources: [{ source: 'global', root: globalSkills, scope: 'global' }],
  });
  const ready = await openAndReady(host, workDir, ['guide:mcp']);

  // Discover skills: metadata-only, collision surfaced without merging.
  const catalog = await host.call('discover', { context_id: ready.context_id, kind: 'skills' });
  assert.equal(catalog.status, 'ok');
  assert.equal(catalog.skills.length, 3);
  assert.equal(catalog.collisions.length, 1);
  assert.equal(catalog.collisions[0].name, 'shared-skill');
  assert.deepEqual(catalog.collisions[0].sources.sort(), ['global', 'project']);

  const globalEntry = catalog.skills.find((s) => s.id === 'skill:global:shared-skill');
  assert.ok(globalEntry);
  assert.deepEqual(globalEntry.references, ['references/guide.md']);

  // Reading skill body before guide:skills must fail with READ_REQUIRED.
  await assert.rejects(
    host.call('read', { context_id: ready.context_id, source: { kind: 'document', doc_id: globalEntry.doc_id } }),
    (err) => err.code === 'READ_REQUIRED',
  );

  // Read guide:skills -> skill body and relative reference now succeed; traversal outside skill root is blocked.
  await readDocToEof(host, ready.context_id, 'guide:skills');
  const skillBody = await readDocToEof(host, ready.context_id, globalEntry.doc_id);
  assert.ok(skillBody.includes('Global Shared Skill'));
  const refBody = await readDocToEof(host, ready.context_id, globalEntry.reference_doc_ids[0]);
  assert.ok(refBody.includes('Global Reference'));

  await assert.rejects(
    host.call('read', {
      context_id: ready.context_id,
      source: { kind: 'document', doc_id: 'skillref:global:shared-skill::../../workspace/escape.md' },
    }),
    (err) => err.code === 'SCOPE_CHANGED' || err.code === 'INVALID_PATH',
  );

  // Modifying an UNUSED skill does not invalidate readiness; modifying the SELECTED skill invalidates it.
  await writeFile(path.join(globalSkills, 'unused-skill', 'SKILL.md'), '---\nname: unused-skill\ndescription: Changed.\n---\n# Changed\n');
  const searchAfterUnused = await host.call('search', { context_id: ready.context_id, mode: 'files', pattern: '*' });
  assert.ok(Array.isArray(searchAfterUnused.matches));

  await writeFile(globalSkillFile, '\uFEFF---\nname: shared-skill\ndescription: Updated global.\n---\n# Updated Global\n');
  await assert.rejects(
    host.call('search', { context_id: ready.context_id, mode: 'files', pattern: '*' }),
    (err) => err.code === 'DOCUMENT_STALE',
  );
  // Re-reading updated skill restores readiness.
  const updatedBody = await readDocToEof(host, ready.context_id, globalEntry.doc_id);
  assert.ok(updatedBody.includes('Updated Global'));

  // Zero-execution MCP config import preview (JSON + Codex TOML): secrets redacted, !command flagged, never executed.
  const jsonCfg = path.join(workDir, 'mcp.json');
  const tomlCfg = path.join(workDir, 'codex.toml');
  await writeFile(jsonCfg, JSON.stringify({
    mcpServers: {
      'safe-srv': {
        command: process.execPath,
        args: ['server.js', '--api-key=SUPER_SECRET_123'],
        env: { API_TOKEN: 'TOP_SECRET_VALUE' },
      },
      'dynamic-srv': {
        command: '!echo SHOULD_NOT_RUN',
        args: ['${USER_INPUT}'],
      },
    },
  }));
  await writeFile(tomlCfg, [
    '[mcp_servers.unity_toml]',
    `command = "${process.execPath.replace(/\\/g, '\\\\')}"`,
    'args = ["unity-bridge.js"]',
    'protocol_era = "2026-07-28"',
    '',
    '[mcp_servers.unity_toml.env]',
    'UNITY_SECRET = "DO_NOT_LEAK_TOML"',
  ].join('\n'));

  const imported = await host.call('mcp', {
    action: 'import',
    context_id: ready.context_id,
    sources: [
      { path: jsonCfg, format: 'json' },
      { path: tomlCfg, format: 'toml' },
    ],
  });
  assert.equal(imported.executed_commands, false);
  assert.equal(imported.connected, false);
  const serialized = JSON.stringify(imported);
  assert.ok(!serialized.includes('SUPER_SECRET_123'));
  assert.ok(!serialized.includes('TOP_SECRET_VALUE'));
  assert.ok(!serialized.includes('DO_NOT_LEAK_TOML'));

  const dynSrv = imported.servers.find((s) => s.server_id === 'dynamic-srv');
  assert.equal(dynSrv.connectable, false);
  assert.ok(dynSrv.pending_issues.includes('dynamic_command_not_evaluated'));
  assert.ok(dynSrv.pending_issues.includes('interactive_placeholder_in_args'));

  const tomlSrv = imported.servers.find((s) => s.server_id === 'unity_toml');
  assert.equal(tomlSrv.protocol_era, '2026-07-28');
  assert.deepEqual(tomlSrv.env_names, ['UNITY_SECRET']);
  assert.equal(tomlSrv.connectable, true);
});

test('CP3-B & CP3-C: real downstream stdio MCP server enforces instructions gate, mixed content, input_required fidelity, dedup, and Unity dual-project isolation', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'union-mcp-g3bc-'));
  const stateDir = path.join(root, 'state');
  const workDir = path.join(root, 'work');
  const projA = path.join(workDir, 'UnityProjectA');
  const projB = path.join(workDir, 'UnityProjectB');
  await mkdir(stateDir, { recursive: true });
  await mkdir(projA, { recursive: true });
  await mkdir(projB, { recursive: true });

  // Create a real minimal downstream MCP server fixture using the pinned official SDK.
  const fixtureServerPath = path.join(root, 'downstream-mcp.mjs');
  const serverModuleUrl = import.meta.resolve('@modelcontextprotocol/server');
  const stdioModuleUrl = import.meta.resolve('@modelcontextprotocol/server/stdio');
  const zodModuleUrl = import.meta.resolve('zod/v4');

  await writeFile(fixtureServerPath, `
import { McpServer } from ${JSON.stringify(serverModuleUrl)};
import { serveStdio } from ${JSON.stringify(stdioModuleUrl)};
import * as z from ${JSON.stringify(zodModuleUrl)};

const label = process.env.DOWNSTREAM_PROJECT_LABEL || 'unknown';
let callCount = 0;

function createServer() {
  const server = new McpServer(
    { name: 'fixture-unity-mcp', version: '1.0.0' },
    { instructions: 'Downstream instructions for ' + label + ': verify project binding before invoking tools.' },
  );

  server.registerTool('echo_mixed', {
    description: 'Returns text, native image block, and structuredContent.',
    inputSchema: z.object({ msg: z.string() }),
  }, async ({ msg }) => {
    callCount += 1;
    return {
      content: [
        { type: 'text', text: label + ':' + msg + ':count=' + callCount },
        { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' },
      ],
      structuredContent: { project: label, msg, count: callCount },
    };
  });

  server.registerTool('need_input', {
    description: 'Returns MCP 2026 input_required intermediate result.',
    inputSchema: z.object({ step: z.string() }),
  }, async ({ step }) => {
    return {
      resultType: 'input_required',
      requestState: 'opaque-state-token-xyz:' + step,
    };
  });

  server.registerResource('project-info', 'unity://project/info', { mimeType: 'text/plain' }, async () => ({
    contents: [{ uri: 'unity://project/info', mimeType: 'text/plain', text: 'INFO:' + label }],
  }));
  server.registerResource('project-identity', 'unity://project/identity', {}, async () => ({
    contents: [{ uri: 'unity://project/identity', text: JSON.stringify({ projectRoot: process.cwd() }) }],
  }));

  server.registerPrompt('scene-check', { description: 'Prompt template' }, async () => ({
    messages: [{ role: 'user', content: { type: 'text', text: 'Check scene in ' + label } }],
  }));

  return server;
}

const handle = serveStdio(createServer);
process.on('SIGINT', () => { void handle.close(); });
process.on('SIGTERM', () => { void handle.close(); });
`);

  const cfgPath = path.join(workDir, 'servers.json');
  await writeFile(cfgPath, JSON.stringify({
    mcpServers: {
      'unity-alpha-srv': {
        command: process.execPath,
        args: [fixtureServerPath],
        project_identity_uri: 'unity://project/identity',
        env: { DOWNSTREAM_PROJECT_LABEL: 'ALPHA' },
      },
      'unity-beta-srv': {
        command: process.execPath,
        args: [fixtureServerPath],
        project_identity_uri: 'unity://project/identity',
        env: { DOWNSTREAM_PROJECT_LABEL: 'BETA' },
      },
      'npx-blocked': {
        command: 'npx',
        args: ['-y', 'some-package'],
      },
    },
  }));

  const host = new UnionHost({ harnessDirectory: harnessDir, stateDirectory: stateDir });
  t.after(async () => {
    await host.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  const ready = await openAndReady(host, workDir, ['guide:mcp', 'guide:native-exec']);
  await host.call('mcp', { action: 'import', context_id: ready.context_id, sources: [{ path: cfgPath }] });

  // Implicit npx must be refused.
  await assert.rejects(
    host.call('mcp', { action: 'connect', context_id: ready.context_id, server_id: 'npx-blocked' }),
    (err) => err.code === 'UNSUPPORTED_CAPABILITY',
  );

  // Connect two distinct Unity project instances under the same logical server or separate servers.
  const connA = await host.call('mcp', {
    action: 'connect',
    context_id: ready.context_id,
    server_id: 'unity-alpha-srv',
    instance_id: 'unity-a',
    protocol_mode: 'legacy',
    project_id: 'proj-alpha',
    project_root: projA,
  });
  assert.equal(connA.probe_spawns, 0);
  assert.equal(connA.instructions_delivered, false);
  assert.equal(connA.instructions_doc_id, 'mcp_instructions:unity-alpha-srv:unity-a');

  const connB = await host.call('mcp', {
    action: 'connect',
    context_id: ready.context_id,
    server_id: 'unity-beta-srv',
    instance_id: 'unity-b',
    protocol_mode: 'pin_2026_07_28',
    project_id: 'proj-beta',
    project_root: projB,
  });

  // Calling before reading acquired instructions must fail with READ_REQUIRED!
  await assert.rejects(
    host.call('mcp', {
      action: 'call',
      context_id: ready.context_id,
      operation_id: 'op-mcp-before-instr',
      server_id: 'unity-alpha-srv',
      instance_id: 'unity-a',
      project_id: 'proj-alpha',
      project_root: projA,
      tool_name: 'echo_mixed',
      catalog_revision: connA.catalog_revision,
      arguments: { msg: 'blocked' },
    }),
    (err) => err.code === 'READ_REQUIRED',
  );
  assert.equal(host.stats.protectedMcpCalls, 0);

  // Read instructions for both instances via read(document).
  const instrA = await readDocToEof(host, ready.context_id, connA.instructions_doc_id);
  assert.ok(instrA.includes('ALPHA'));
  await readDocToEof(host, ready.context_id, connB.instructions_doc_id);

  // Wrong project_id or project_root must be rejected with PROJECT_MISMATCH (zero cross-project calls!).
  await assert.rejects(
    host.call('mcp', {
      action: 'call',
      context_id: ready.context_id,
      operation_id: 'op-mcp-wrong-proj',
      server_id: 'unity-alpha-srv',
      instance_id: 'unity-a',
      project_id: 'proj-beta',
      project_root: projA,
      tool_name: 'echo_mixed',
      catalog_revision: connA.catalog_revision,
      arguments: { msg: 'wrong' },
    }),
    (err) => err.code === 'PROJECT_MISMATCH',
  );

  // Stale catalog_revision must be rejected with CATALOG_STALE.
  await assert.rejects(
    host.call('mcp', {
      action: 'call',
      context_id: ready.context_id,
      operation_id: 'op-mcp-stale-cat',
      server_id: 'unity-alpha-srv',
      instance_id: 'unity-a',
      project_id: 'proj-alpha',
      project_root: projA,
      tool_name: 'echo_mixed',
      catalog_revision: 'stale-rev',
      arguments: { msg: 'stale' },
    }),
    (err) => err.code === 'CATALOG_STALE',
  );
  assert.equal(host.stats.protectedMcpCalls, 0);

  // Exact routed calls to Alpha and Beta preserve mixed content (text + image + structuredContent) and stay isolated.
  const resA = await host.call('mcp', {
    action: 'call',
    context_id: ready.context_id,
    operation_id: 'op-mcp-alpha-1',
    server_id: 'unity-alpha-srv',
    instance_id: 'unity-a',
    project_id: 'proj-alpha',
    project_root: projA,
    tool_name: 'echo_mixed',
    catalog_revision: connA.catalog_revision,
    arguments: { msg: 'hi-a' },
  });
  assert.equal(resA.structuredContent.project, 'ALPHA');
  assert.equal(resA.structuredContent.count, 1);
  assert.equal(resA.content.find((b) => b.type === 'image').mimeType, 'image/png');

  // Duplicate operation_id returns original receipt without calling downstream again!
  const resADup = await host.call('mcp', {
    action: 'call',
    context_id: ready.context_id,
    operation_id: 'op-mcp-alpha-1',
    server_id: 'unity-alpha-srv',
    instance_id: 'unity-a',
    project_id: 'proj-alpha',
    project_root: projA,
    tool_name: 'echo_mixed',
    catalog_revision: connA.catalog_revision,
    arguments: { msg: 'hi-a-again' },
  });
  assert.equal(resADup.deduplicated, true);
  assert.equal(resADup.structuredContent.count, 1);
  assert.equal(host.stats.protectedMcpCalls, 1);

  const resB = await host.call('mcp', {
    action: 'call',
    context_id: ready.context_id,
    operation_id: 'op-mcp-beta-1',
    server_id: 'unity-beta-srv',
    instance_id: 'unity-b',
    project_id: 'proj-beta',
    project_root: projB,
    tool_name: 'echo_mixed',
    catalog_revision: connB.catalog_revision,
    arguments: { msg: 'hi-b' },
  });
  assert.equal(resB.structuredContent.project, 'BETA');

  // Resource read and prompt template get work cleanly without auto-execution.
  const resource = await host.call('mcp', {
    action: 'read_resource',
    context_id: ready.context_id,
    server_id: 'unity-alpha-srv',
    instance_id: 'unity-a',
    uri: 'unity://project/info',
    project_root: projA,
    catalog_revision: connA.catalog_revision,
  });
  assert.equal(resource.result.contents[0].text, 'INFO:ALPHA');

  const prompt = await host.call('mcp', {
    action: 'get_prompt',
    context_id: ready.context_id,
    server_id: 'unity-beta-srv',
    instance_id: 'unity-b',
    name: 'scene-check',
    project_root: projB,
    catalog_revision: connB.catalog_revision,
  });
  assert.ok(prompt.result.messages[0].content.text.includes('BETA'));

  // MCP 2026 input_required returns UNSUPPORTED_CAPABILITY while preserving inputRequests & opaque requestState verbatim.
  await assert.rejects(
    host.call('mcp', {
      action: 'call',
      context_id: ready.context_id,
      operation_id: 'op-mcp-input-req',
      server_id: 'unity-beta-srv',
      instance_id: 'unity-b',
      project_id: 'proj-beta',
      project_root: projB,
      tool_name: 'need_input',
      catalog_revision: connB.catalog_revision,
      arguments: { step: 'scene-save' },
    }),
    (err) => err.code === 'UNSUPPORTED_CAPABILITY'
      && err.details.resultType === 'input_required'
      && err.details.requestState === 'opaque-state-token-xyz:scene-save'
      && !Object.hasOwn(err.details, 'inputRequests'),
  );

  // Closing unity-a does not kill unity-b.
  const closedA = await host.call('mcp', {
    action: 'close',
    context_id: ready.context_id,
    server_id: 'unity-alpha-srv',
    instance_id: 'unity-a',
  });
  assert.equal(closedA.closed, true);
  const resB2 = await host.call('mcp', {
    action: 'call',
    context_id: ready.context_id,
    operation_id: 'op-mcp-beta-2',
    server_id: 'unity-beta-srv',
    instance_id: 'unity-b',
    project_id: 'proj-beta',
    project_root: projB,
    tool_name: 'echo_mixed',
    catalog_revision: connB.catalog_revision,
    arguments: { msg: 'still-alive' },
  });
  assert.equal(resB2.structuredContent.project, 'BETA');
});
