import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { UnionHost } from '../dist/host.js';

const harnessDirectory = fileURLToPath(new URL('../harness/', import.meta.url));
const serverPath = fileURLToPath(new URL('../dist/server.js', import.meta.url));
const identityUri = 'fixture://project/info';
const serverId = 'fixture';
const privateMarker = 'synthetic-private-fixture';
const privateStructuredMarker = 'synthetic-private-structured-fixture';
const serverModule = import.meta.resolve('@modelcontextprotocol/server');
const stdioModule = import.meta.resolve('@modelcontextprotocol/server/stdio');

async function setup(t, { wire = false, modern = false, hostEnv = false } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'union-review-'));
  const cwd = path.join(root, 'project');
  const stateDirectory = path.join(root, 'state');
  const instructions = path.join(root, 'instructions.txt');
  const starts = path.join(root, 'starts.txt');
  const script = path.join(root, 'fixture.mjs');
  const config = path.join(root, 'mcp.json');
  await mkdir(cwd);
  await writeFile(instructions, 'Original instructions.');
  await writeFile(script, `
    import { appendFileSync, readFileSync } from 'node:fs';
    import { McpServer } from ${JSON.stringify(serverModule)};
    import { serveStdio } from ${JSON.stringify(stdioModule)};
    const boot = process.env.FIXTURE_STARTS;
    if (boot) appendFileSync(boot, process.pid + '\\n');
    const uri = ${JSON.stringify(identityUri)};
    serveStdio(() => {
      const server = new McpServer({ name: 'review-fixture', version: '1.0.0' },
        { instructions: readFileSync(process.env.FIXTURE_INSTRUCTIONS, 'utf8') });
      server.registerTool('mixed', {}, async () => ({
        isError: true,
        content: [{ type: 'text', text: ${JSON.stringify(privateMarker)} },
          { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' }],
        structuredContent: { privateValue: ${JSON.stringify(privateStructuredMarker)}, argvIntact: process.argv[2] === '--api-key=synthetic-fixture-key',
          inheritedSecret: Object.hasOwn(process.env, 'UNION_FIXTURE_HOST_SECRET') },
      }));
      server.registerTool('disconnect', {}, async () => { process.exit(2); });
      server.registerTool('progress', {}, async (ctx) => {
        const progressToken = ctx.mcpReq._meta?.progressToken;
        if (progressToken !== undefined) await ctx.mcpReq.notify({
          method: 'notifications/progress', params: { progressToken, progress: 1, total: 2 },
        });
        if (!ctx.mcpReq.signal.aborted) {
          await new Promise(resolve => {
            const timer = setTimeout(resolve, 800);
            ctx.mcpReq.signal.addEventListener('abort', () => {
              if (boot) appendFileSync(boot + '.cancelled', 'cancelled');
              clearTimeout(timer);
              resolve();
            }, { once: true });
          });
        }
        return { content: [{ type: 'text', text: 'Done' }] };
      });
      const intermediate = () => ({ resultType: 'input_required', requestState: 'synthetic-opaque-state' });
      server.registerTool('input', {}, async () => intermediate());
      server.registerResource('input', 'fixture://input', {}, async () => intermediate());
      server.registerPrompt('input', {}, async () => ({ ...intermediate(), inputRequests: {} }));
      server.registerResource('identity', uri, {}, async () => ({
        contents: [{ uri, text: JSON.stringify({ data: { projectRoot: process.cwd() } }) }],
      }));
      return server;
    }, { legacy: ${JSON.stringify(modern ? 'reject' : 'serve')} });
  `);
  const entry = { command: process.execPath, args: [script, '--api-key=synthetic-fixture-key'], cwd,
    project_identity_uri: identityUri, env: { FIXTURE_INSTRUCTIONS: instructions, FIXTURE_STARTS: starts } };
  await writeFile(config, JSON.stringify({ mcpServers: { [serverId]: entry } }));
  let host, client;
  t.after(async () => {
    await (client?.close() ?? host?.shutdown());
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  if (wire) {
    client = new Client({ name: 'review-client', version: '1.0.0' });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [serverPath],
      env: { UNION_MCP_TELEMETRY: 'off', UNION_MCP_STATE_DIR: stateDirectory, ...(hostEnv ? { UNION_FIXTURE_HOST_SECRET: 'synthetic' } : {}) },
      stderr: 'ignore' }));
  } else {
    host = new UnionHost({ harnessDirectory, stateDirectory });
  }
  const tool = (name, args, options) => client.callTool({ name, arguments: args }, options);
  const call = async (name, args) => {
    if (host) return host.call(name, args);
    const result = await tool(name, args);
    if (result.isError) throw Object.assign(new Error(result.structuredContent?.message), result.structuredContent);
    return result.structuredContent;
  };
  async function read(context_id, doc_id) {
    let cursor;
    let text = '';
    do {
      const page = await call('read', { context_id, source: { kind: 'document', doc_id }, ...(cursor ? { cursor } : {}) });
      text += page.text;
      cursor = page.next_cursor;
    } while (cursor);
    return text;
  }
  async function ready(directory = cwd) {
    const opened = await call('context', { action: 'open', task: 'Review fixture', cwd: directory });
    for (const doc of [...opened.required_documents.map(doc => doc.doc_id), 'guide:mcp', 'guide:native-exec', 'guide:skills']) {
      await read(opened.context_id, doc);
    }
    return opened.context_id;
  }
  async function connect(context_id, options = {}) {
    return call('mcp', { action: 'connect', context_id, server_id: serverId, project_root: cwd, ...options });
  }
  const context = await ready();
  const importSource = (context_id, source) => call('mcp', { action: 'import', context_id, sources: [{ path: source }] });
  await importSource(context, config);
  const argsFor = (connection, context_id, operation_id, tool_name = 'mixed') => ({
    action: 'call', context_id, operation_id, tool_name, server_id: serverId, instance_id: connection.instance_id,
    project_root: cwd, catalog_revision: connection.catalog_revision,
  });
  return { root, cwd, context, config, instructions, starts, stateDirectory, entry, call, tool, read, ready, connect, importSource, argsFor };
}

test('a second context can read the current instruction revision and must reread after another context reconnects', async t => {
  const fx = await setup(t);
  const first = await fx.connect(fx.context, {inline:true});
  assert.equal(first.instructions_delivered, true);
  assert.equal(first.inline_documents[0].text, 'Original instructions.');
  const secondContext = await fx.ready();
  await assert.rejects(fx.call('mcp', fx.argsFor(first, secondContext, 'before-reading')),
    error => ['READ_REQUIRED', 'DOCUMENT_STALE'].includes(error.code)
      && error.details.required_documents.some(doc => doc.doc_id === first.instructions_doc_id));
  assert.equal(await fx.read(secondContext, first.instructions_doc_id), 'Original instructions.');
  await writeFile(fx.instructions, 'Replacement instructions.');
  const replacement = await fx.connect(secondContext);
  await assert.rejects(fx.call('mcp', fx.argsFor(replacement, fx.context, 'stale-instructions')),
    error => ['READ_REQUIRED', 'DOCUMENT_STALE'].includes(error.code));
  assert.equal(await fx.read(fx.context, replacement.instructions_doc_id), 'Replacement instructions.');
  const called = await fx.call('mcp', fx.argsFor(replacement, fx.context, 'current-instructions'));
  assert.equal(called.dispatch_state, 'completed');
});

test('project claim must match provider evidence and omitted instance is ambiguous even with default connected', async t => {
  const fx = await setup(t);
  const other = path.join(fx.cwd, 'other-project');
  await mkdir(other);
  await assert.rejects(fx.connect(fx.context, { project_root: other }), { code: 'PROJECT_MISMATCH' });
  const first = await fx.connect(fx.context);
  await fx.read(fx.context, first.instructions_doc_id);
  await fx.connect(fx.context, { instance_id: 'another' });
  const { instance_id, ...omitted } = fx.argsFor(first, fx.context, 'omitted');
  await assert.rejects(fx.call('mcp', omitted), { code: 'ROUTING_AMBIGUOUS' });
  await assert.rejects(fx.call('mcp', { ...omitted, instance_id: 'missing' }), { code: 'SERVER_NOT_CONNECTED' });
  const called = await fx.call('mcp', { ...omitted, instance_id: 'default', operation_id: 'explicit' });
  assert.equal(called.instance_id, 'default');
});

test('redacted preview keeps secrets private without corrupting private argv or inheriting broker credentials', async t => {
  const fx = await setup(t, { wire: true, hostEnv: true });
  const extra = path.join(fx.root, 'extra.json');
  const secret = 'synthetic-separate-secret';
  await writeFile(extra, JSON.stringify({ mcpServers: {
    'preview-stdio': { command: process.execPath, args: ['--token', secret] },
    'preview-http': { url: 'http://127.0.0.1:8080/sample?token=' + secret },
  } }));
  const preview = await fx.importSource(fx.context, extra);
  assert.equal(JSON.stringify(preview).includes(secret), false);
  const connection = await fx.connect(fx.context);
  await fx.read(fx.context, connection.instructions_doc_id);
  const out = await fx.tool('mcp', fx.argsFor(connection, fx.context, 'private-exec'));
  assert.deepEqual(out.structuredContent.structuredContent, { privateValue: privateStructuredMarker, argvIntact: true, inheritedSecret: false });
});

test('stdio forwards original image blocks and error status and retains private output only in bounded host memory', async t => {
  const fx = await setup(t, { wire: true });
  const connection = await fx.connect(fx.context);
  await fx.read(fx.context, connection.instructions_doc_id);
  const args = fx.argsFor(connection, fx.context, 'wire-output');
  const first = await fx.tool('mcp', args);
  const duplicate = await fx.tool('mcp', args);
  for (const result of [first, duplicate]) {
    assert.equal(result.isError, true);
    const receipt = JSON.parse(result.content[0].text);
    assert.equal(receipt.operation_id, args.operation_id, 'text-only consumers must retain the original operation identity');
    assert.equal(receipt.dispatch_state, 'completed');
    assert.equal(receipt.isError, true);
    assert.equal(receipt.structuredContent.argvIntact, true, 'downstream structured data must also reach text-only consumers');
    assert.equal(receipt.structuredContent.privateValue, privateStructuredMarker);
    assert.deepEqual(receipt, result.structuredContent);
    assert.equal(result.content[1].text, privateMarker, 'original provider text must be preserved separately');
    assert.equal(result.content.find(block => block.type === 'image')?.mimeType, 'image/png');
  }
  assert.equal(duplicate.structuredContent.deduplicated, true);
  assert.equal(JSON.parse(duplicate.content[0].text).deduplicated, true);
  const persisted = await readFile(path.join(fx.stateDirectory, 'state.json'), 'utf8');
  assert.equal(persisted.includes(privateMarker), false);
  assert.equal(persisted.includes(privateStructuredMarker), false);
  assert.equal(persisted.includes('iVBORw0KGgo='), false);
});

test('modern pin negotiates with a modern-only stdio server and preserves genuine intermediate results', async t => {
  const fx = await setup(t, { modern: true });
  const connection = await fx.connect(fx.context, { protocol_mode: 'pin_2026_07_28' });
  assert.equal(connection.protocol_version, '2026-07-28');
  assert.equal(connection.probe_spawns, 0);
  assert.equal((await readFile(fx.starts, 'utf8')).trim().split(/\r?\n/).length, 1);
  await fx.read(fx.context, connection.instructions_doc_id);
  const { operation_id, tool_name, ...target } = fx.argsFor(connection, fx.context, 'mrtr');
  for (const args of [
    { ...target, action: 'call', operation_id, tool_name: 'input' },
    { ...target, action: 'read_resource', uri: 'fixture://input' },
    { ...target, action: 'get_prompt', name: 'input' },
  ]) {
    await assert.rejects(fx.call('mcp', args), error => {
      assert.equal(error.code, 'UNSUPPORTED_CAPABILITY');
      assert.equal(error.details.requestState, 'synthetic-opaque-state');
      if (args.action === 'get_prompt') assert.deepEqual(error.details.inputRequests, {});
      else assert.equal(Object.hasOwn(error.details, 'inputRequests'), false);
      return true;
    });
  }
  const auto = await fx.connect(fx.context, { instance_id: 'auto', protocol_mode: 'auto' });
  assert.equal(auto.protocol_version, '2026-07-28');
  assert.equal(auto.probe_spawns, 1);
  assert.equal((await readFile(fx.starts, 'utf8')).trim().split(/\r?\n/).length, 3);
});

test('disconnect after dispatch leaves a durable unknown receipt and a duplicate never replays', async t => {
  const fx = await setup(t);
  const connection = await fx.connect(fx.context);
  await fx.read(fx.context, connection.instructions_doc_id);
  const args = fx.argsFor(connection, fx.context, 'disconnect', 'disconnect');
  await assert.rejects(fx.call('mcp', args), { code: 'DOWNSTREAM_OUTCOME_UNKNOWN' });
  const receipt = await fx.call('job', { action: 'status', operation_id: args.operation_id });
  assert.equal(receipt.dispatch_state, 'unknown');
  const duplicate = await fx.call('mcp', args);
  assert.equal(duplicate.deduplicated, true);
  assert.equal(duplicate.dispatch_state, 'unknown');
});

test('only one simultaneous connection can reserve and launch a given instance', async t => {
  const fx = await setup(t);
  const results = await Promise.allSettled([fx.connect(fx.context), fx.connect(fx.context)]);
  assert.deepEqual(results.map(result => result.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(results.find(result => result.status === 'rejected').reason.code, 'CONNECTION_BUSY');
  assert.equal((await readFile(fx.starts, 'utf8')).trim().split(/\r?\n/).length, 1);
});

test('a catalog setup failure closes its real stdio child and releases the reservation for a new connection', async t => {
  const fx = await setup(t);
  const catalog = t.mock.method(Client.prototype, 'listTools', async () => { throw new Error('catalog fixture failure'); });
  await assert.rejects(fx.connect(fx.context), { code: 'MCP_CONNECT_FAILED' });
  catalog.mock.restore();
  const pid = Number((await readFile(fx.starts, 'utf8')).trim());
  assert.ok(pid > 0);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  assert.equal((await fx.connect(fx.context)).instance_id, 'default');
});

test('request-scoped progress and cancellation reach the downstream tool without closing its server', async t => {
  const fx = await setup(t, { wire: true });
  const connection = await fx.connect(fx.context);
  await fx.read(fx.context, connection.instructions_doc_id);
  const args = fx.argsFor(connection, fx.context, 'progress', 'progress');
  const controller = new AbortController();
  const seen = [];
  await assert.rejects(fx.tool('mcp', args, { signal: controller.signal, timeout: 2000,
    onprogress: progress => { seen.push(progress.progress); controller.abort(); },
  }));
  assert.deepEqual(seen, [1]);
  for (let attempt = 0; attempt < 30; attempt++) {
    const observed = await readFile(fx.starts + '.cancelled', 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (observed) break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(await readFile(fx.starts + '.cancelled', 'utf8'), 'cancelled');
  const stillOpen = await fx.tool('mcp', fx.argsFor(connection, fx.context, 'still-open'));
  assert.equal(stillOpen.structuredContent.dispatch_state, 'completed');
});

test('selected skill and reference edits require rereading, while removal can be reconciled by catalog refresh', async t => {
  const fx = await setup(t);
  const skill = path.join(fx.cwd, '.agents', 'skills', 'sample');
  const body = path.join(skill, 'SKILL.md');
  const ref = path.join(skill, 'references', 'project.md');
  await mkdir(path.dirname(ref), { recursive: true });
  await writeFile(body, '---\nname: sample\ndescription: >-\n  A folded description.\n---\nOriginal');
  await writeFile(ref, 'Reference');
  const skillId = 'skill:project:sample';
  const refId = 'skillref:project:sample::references/project.md';
  const search = () => fx.call('search', { context_id: fx.context, mode: 'files', pattern: '*' });
  const refresh = () => fx.call('discover', { context_id: fx.context, kind: 'skills', refresh: true });
  await assert.rejects(fx.read(fx.context, refId), { code: 'READ_REQUIRED' });
  assert.equal((await refresh()).skills[0].description, 'A folded description.');
  await fx.read(fx.context, skillId);
  await fx.read(fx.context, refId);
  await writeFile(body, 'Updated');
  await assert.rejects(search(), { code: 'DOCUMENT_STALE' });
  await assert.rejects(search(), error => ['DOCUMENT_STALE', 'READ_REQUIRED'].includes(error.code));
  await fx.read(fx.context, skillId);
  await search();
  await unlink(body);
  await assert.rejects(search(), { code: 'DOCUMENT_STALE' });
  assert.equal((await refresh()).skills.length, 0);
  await search();
});

test('TOML config supports quoted names, multiline arguments and inline env and refuses invalid types and source collisions', async t => {
  const fx = await setup(t);
  const cfg = path.join(fx.root, 'settings.toml');
  await writeFile(cfg, '[mcp_servers."quoted name"]\ncommand = "node"\nargs = [\n "fixture.mjs",\n]\nenv = { MODE = "preview" }\n');
  const preview = await fx.importSource(fx.context, cfg);
  assert.deepEqual(preview.servers.map(({ server_id, args, env_names }) => [server_id, args, env_names]),
    [['quoted name', ['fixture.mjs'], ['MODE']]]);
  const bad = path.join(fx.root, 'bad.toml');
  await writeFile(bad, '[mcp_servers.bad]\ncommand = "node"\nenabled = "false"\n');
  await assert.rejects(fx.importSource(fx.context, bad), { code: 'INVALID_CONFIG' });
  const duplicate = path.join(fx.root, 'duplicate.json');
  await writeFile(duplicate, JSON.stringify({ mcpServers: { fixture: fx.entry } }));
  await assert.rejects(fx.importSource(fx.context, duplicate), { code: 'CONFIG_CONFLICT' });
});
