import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const root = fileURLToPath(new URL('../', import.meta.url));
test.before(() => mkdir(path.join(root, '.artifacts'), { recursive: true }));
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'synthetic-access', alg: 'RS256', use: 'sig' };
const issuer = 'https://union-fixture.cloudflareaccess.com';
const claims = () => ({ iss: issuer, aud: ['union-audience'], email: 'owner@example.invalid', exp: Math.floor(Date.now() / 1000) + 600 });
function token(overrides = {}, header = {}) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = encode({ alg: 'RS256', kid: jwk.kid, ...header }) + '.' + encode({ ...claims(), ...overrides });
  return body + '.' + sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url');
}
function data(result) {
  assert.notEqual(result.isError, true, JSON.stringify(result));
  return result.structuredContent;
}
async function documents(client, context_id, ids) {
  for (const doc_id of ids) {
    let cursor;
    do {
      const page = data(await client.callTool({ name: 'read', arguments: {
        context_id, source: { kind: 'document', doc_id }, ...(cursor ? { cursor } : {}),
      } }));
      cursor = page.next_cursor;
    } while (cursor);
  }
}
async function port() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const selected = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return selected;
}

test('the packaged entry serves all tools over authenticated HTTP with durable shared contexts', { timeout: 30_000 }, async t => {
  const dir = await mkdtemp(path.join(root, '.artifacts/http-server-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const configPath = path.join(dir, 'http.json');
  const config = { issuer, audience: 'union-audience', allowed_email: 'owner@example.invalid',
    public_url: 'https://union-mcp.example.invalid', port: await port(), state_directory: path.join(dir, 'state') };
  await writeFile(configPath, JSON.stringify(config));
  // The child still verifies real signatures; only the remote key fetch uses a synthetic authority.
  const preload = path.join(dir, 'keys.mjs');
  await writeFile(preload, `globalThis.fetch = async url => {
    if (url !== ${JSON.stringify(issuer + '/cdn-cgi/access/certs')}) throw Error('Unexpected key URL');
    return new Response(${JSON.stringify(JSON.stringify({ keys: [jwk] }))}, {headers:{'content-type':'application/json'}});
  };`);
  let child, stderr = '';
  const start = () => {
    stderr = '';
    child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, path.join(root, 'dist/server.js')], {
      cwd: root, env: { ...process.env, UNION_MCP_TELEMETRY: 'off', UNION_MCP_HTTP_CONFIG: configPath,
        UNION_MCP_WORK_DB: path.join(dir, 'legacy-work.sqlite'), UNION_MCP_STATE_DIR: path.join(dir, 'unused-stdio') },
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    child.stderr.on('data', chunk => { stderr += chunk; });
  };
  const stop = async () => {
    if (child?.exitCode === null && child?.signalCode === null) {
      const exited = once(child, 'exit'); child.kill(); await exited;
    }
  };
  t.after(stop);
  const url = `http://127.0.0.1:${config.port}/mcp`;
  async function ready() {
    for (let i = 0; i < 60; i++) {
      try { const reply = await fetch(url); if (reply.status === 403) return; } catch {}
      if (child.exitCode !== null) break;
      await delay(30);
    }
    assert.fail('configured HTTP entry must listen and reject missing Access assertions; ' + stderr);
  }
  async function connect(jwt = token(), mode = 'legacy') {
    const client = new Client({ name: 'union-http-acceptance', version: '1.0.0' }, { versionNegotiation: { mode } });
    t.after(() => client.close());
    const transport = new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { 'Cf-Access-Jwt-Assertion': jwt } },
    });
    await client.connect(transport);
    if (mode === 'auto') assert.equal(transport.protocolVersion, '2026-07-28');
    else assert.match(transport.protocolVersion, /^2025-/);
    return client;
  }
  start(); await ready();

  await t.test('authentication, route and body limits apply before any tool invocation', async () => {
    for (const bad of [undefined, 'junk', token({ aud: 'another-app' }), token({ iss: 'https://attacker.invalid' }),
      token({ email: 'other@example.invalid' }), token({ exp: 1 }), token({ exp: null }), token({ nbf: 1e15 }),
      token({}, { alg: 'HS256' }), token({}, { kid: 'unknown' }), token().slice(0, -10) + 'AAAAAAAAAA']) {
      const response = await fetch(url, { method: 'POST', headers: bad ? { 'Cf-Access-Jwt-Assertion': bad } : {}, body: '{}' });
      assert.equal(response.status, 403);
    }
    const headers = { 'Cf-Access-Jwt-Assertion': token() };
    const malformed = await fetch(url, { method: 'POST', headers, body: '{' });
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).error.code, -32700);
    assert.equal((await fetch(url + '?other=1', { method: 'POST', headers })).status, 404);
    assert.equal((await fetch(url, { headers })).status, 405);
    assert.equal((await fetch(url, { method: 'POST', headers, body: 'x'.repeat(8 * 1024 * 1024 + 1) })).status, 413);
    assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, origin: 'https://attacker.invalid' }, body: '{}' })).status, 403);
  });

  const a = await connect(), b = await connect(token({ aud: 'union-audience', email: 'OWNER@example.invalid' }));
  const modern = await connect(token(), 'auto');
  const stdio = new Client({ name: 'union-stdio-parity', version: '1.0.0' });
  t.after(() => stdio.close());
  await stdio.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(root, 'dist/server.js')],
    cwd: root, env: { UNION_MCP_TELEMETRY: 'off', UNION_MCP_STATE_DIR: path.join(dir, 'stdio-state') }, stderr: 'pipe' }));
  assert.deepEqual(await a.listTools(), await stdio.listTools(), 'HTTP cannot replace or narrow the public catalog');
  assert.deepEqual((await modern.listTools()).tools, (await a.listTools()).tools);
  assert.equal(a.getInstructions(), stdio.getInstructions());
  assert.equal((await a.listTools()).tools.length, 22);
  assert.equal((await fetch(new URL('/bots/'+'a'.repeat(48)+'/mcp',url),{method:'POST'})).status,404);
  await assert.rejects(readFile(path.join(dir,'legacy-work.sqlite')), {code:'ENOENT'});
  const images = (await a.listResources()).resources;
  assert.ok(images.some(item => item.uri.startsWith('ui://union-mcp/')));
  const viewer = (await a.readResource({ uri: images[0].uri })).contents[0];
  assert.deepEqual((await modern.readResource({ uri: images[0].uri })).contents, [viewer]);
  assert.match(viewer.text, /tool-result/);
  assert.deepEqual(viewer._meta.ui.csp, { connectDomains: [], resourceDomains: ['data:'] });

  const open = client => client.callTool({ name: 'context', arguments: { action: 'open', cwd: dir, task: 'Full HTTP integration' } }).then(data);
  const ca = await open(a), cb = await open(b);
  assert.notEqual(ca.context_id, cb.context_id);
  const target = path.join(dir, 'roundtrip.txt');
  const operation_id = 'http-write-durable';
  const write = { context_id: ca.context_id, operation_id, path: target, content: '完整能力 😀' };
  const denied = await a.callTool({ name: 'write', arguments: write });
  assert.equal(denied.isError, true);
  assert.equal(denied.structuredContent.code, 'READ_REQUIRED');
  await documents(a, ca.context_id, ca.required_documents.map(doc => doc.doc_id));
  data(await a.callTool({ name: 'write', arguments: write }));
  assert.equal(await readFile(target, 'utf8'), write.content);
  data(await a.callTool({ name: 'write', arguments: write }));
  assert.equal(await readFile(target, 'utf8'), write.content);
  assert.equal((await b.callTool({ name: 'read', arguments: { context_id: cb.context_id, source: { kind: 'file', path: target } } })).isError, true);

  const large = '中'.repeat(1800000);
  const largePath = path.join(dir, 'large.txt');
  data(await modern.callTool({ name: 'write', arguments: {
    context_id: ca.context_id, operation_id: 'http-large-write', path: largePath, content: large,
  } }));
  assert.equal(await readFile(largePath, 'utf8'), large, 'the HTTP body limit must also reach the SDK transport');
  const modernHeaders = { 'Cf-Access-Jwt-Assertion': token(), 'mcp-protocol-version': '2026-07-28',
    'mcp-method': 'tools/call', 'mcp-name': 'write', 'content-type': 'application/json' };
  assert.equal((await fetch(url, { method: 'POST', headers: modernHeaders, body: 'x'.repeat(8 * 1024 * 1024 + 1) })).status, 413);

  await documents(a, ca.context_id, ['guide:native-exec']);
  const run = { context_id: ca.context_id, operation_id: 'http-concurrent-run', execution: { kind: 'program',
    executable: process.execPath, args: ['-e', 'setTimeout(()=>console.log("HTTP run complete"),700)'] },
    lifetime: 'oneshot', yield_time_ms: 6000, execution_deadline_ms: 8000 };
  let runSettled = false;
  const running = a.callTool({ name: 'run', arguments: run }).finally(() => { runSettled = true; });
  await delay(100);
  data(await b.callTool({ name: 'context', arguments: { action: 'status', context_id: cb.context_id } }));
  assert.equal(runSettled, false, 'another chat must progress during an active native request');
  const receipt = data(await running);
  assert.equal(receipt.status, 'completed');
  await a.close(); await b.close(); await modern.close();
  await stop(); start(); await ready();
  const recovered = await connect();
  const old = await recovered.callTool({ name: 'context', arguments: { action: 'status', context_id: ca.context_id } });
  assert.equal(old.isError, true);
  const saved = data(await recovered.callTool({ name: 'job', arguments: { action: 'status', operation_id: run.operation_id } }));
  assert.equal(saved.job_id, receipt.job_id);
  assert.equal(saved.status, 'completed');
  const output = data(await recovered.callTool({ name: 'job', arguments: { action: 'read', job_id: receipt.job_id, stream: 'stdout' } }));
  assert.match(output.text, /HTTP run complete/);
  await recovered.close(); await stop();
  await writeFile(configPath, JSON.stringify({ ...config, allowed_email: 'other@example.invalid' }));
  start(); await ready();
  const other = await connect(token({ email: 'other@example.invalid' }));
  const foreign = await other.callTool({ name: 'job', arguments: { action: 'status', job_id: receipt.job_id } });
  assert.equal(foreign.isError, true, 'changing the trusted principal cannot expose earlier receipts');
});

test('invalid HTTP configuration fails closed instead of opening stdio', { timeout: 10_000 }, async t => {
  const dir = await mkdtemp(path.join(root, '.artifacts/http-config-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'invalid.json');
  await writeFile(file, JSON.stringify({ issuer: 'https://attacker.invalid', private: 'DO-NOT-LOG-CONFIG' }));
  const child = spawn(process.execPath, [path.join(root, 'dist/server.js')], {
    env: { ...process.env, UNION_MCP_HTTP_CONFIG: file }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  let output = '', stdout = '';
  child.stdout.on('data', chunk => { stdout += chunk; output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const deadline = new AbortController();
  let status;
  try { status = await Promise.race([once(child, 'close'), delay(5000, null, { signal: deadline.signal })]); }
  finally { deadline.abort(); }
  assert.ok(status, 'invalid HTTP settings must terminate before serving requests');
  assert.equal(status[0], 1);
  assert.equal(stdout, '', 'invalid configuration must never open a stdio tool surface');
  assert.match(output, /startup failed/);
  assert.ok(!output.includes('DO-NOT-LOG-CONFIG'));
});
