import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { once } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { accessKeys, readHttpConfig } from '../dist/http-access.js';
import { serveHttp } from '../dist/http-server.js';
import { Client, StreamableHTTPClientTransport, PROTOCOL_VERSION_META_KEY, CLIENT_CAPABILITIES_META_KEY } from '@modelcontextprotocol/client';

const root = fileURLToPath(new URL('../', import.meta.url));
test.before(() => mkdir(path.join(root, '.artifacts'), { recursive: true }));
const config = { issuer: 'https://fixture.cloudflareaccess.com', public_url: 'https://union-mcp.example.invalid',
  audience: 'fixture-aud', allowed_email: 'owner@example.invalid', port: 28328, state_directory: root };

async function fixture(t, call) {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = { ...publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'RS256' };
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = encode({ alg: 'RS256', kid: key.kid }) + '.' + encode({ iss: config.issuer, aud: config.audience,
    email: config.allowed_email, exp: Math.floor(Date.now() / 1000) + 60 });
  const token = body + '.' + sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url');
  const fetchOriginal = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) => url === config.issuer + '/cdn-cgi/access/certs'
    ? Promise.resolve(Response.json({ keys: [key] })) : fetchOriginal(url, options));
  const handle = await serveHttp({ call }, { ...config, port });
  t.after(() => handle.close());
  const url = `http://127.0.0.1:${port}/mcp`;
  const headers = { 'Cf-Access-Jwt-Assertion': token, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  const rpc = (method, params, { modern = false, signal, override = {}, auth = headers } = {}) => {
    const requestHeaders = new Headers({ ...auth, ...(modern ? { 'mcp-protocol-version': '2026-07-28', 'mcp-method': method,
      ...(params.name ? { 'mcp-name': params.name } : {}) } : {}) });
    for (const [key, value] of Object.entries(override)) {
      if (value === null) requestHeaders.delete(key);
      else requestHeaders.set(key, value);
    }
    return fetchOriginal(url, { method: 'POST', signal, headers: requestHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: modern ? { ...params, _meta: {
        [PROTOCOL_VERSION_META_KEY]: '2026-07-28', [CLIENT_CAPABILITIES_META_KEY]: {}, ...params._meta } } : params }),
    });
  };
  return { handle, rpc, url, headers, fetchOriginal, send: (signal, progressToken, modern = false) => rpc('tools/call', {
    name: 'job', arguments: { action: 'status', job_id: 'synthetic' }, ...(progressToken ? { _meta: { progressToken } } : {}),
  }, { signal, modern }) };
}

for (const modern of [false, true]) {
test(`HTTP disconnect reaches the protected provider signal and releases the request (${modern})`, { timeout: 5000 }, async t => {
  let entered, aborted, observed;
  const entry = new Promise(resolve => { entered = resolve; });
  const abortObserved = new Promise(resolve => { aborted = resolve; });
  const { send } = await fixture(t, async (_name, _args, { signal }) => {
    observed = signal;
    signal.addEventListener('abort', aborted, { once: true });
    entered();
    await Promise.race([abortObserved, delay(1000)]);
    return { status: 'stopped' };
  });
  const controller = new AbortController();
  const pending = send(controller.signal, undefined, modern);
  const settled = pending.catch(error => error);
  await Promise.race([entry, delay(1500).then(() => { throw Error('protected handler never entered'); })]);
  controller.abort(); await settled;
  await Promise.race([abortObserved, delay(250)]);
  assert.equal(observed.aborted, true, 'provider work must observe a disconnected request');
});

test(`HTTP shutdown aborts active requests and finishes without waiting for a stuck provider (${modern})`, { timeout: 5000 }, async t => {
  let entered, release, observed;
  const entry = new Promise(resolve => { entered = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  const { send, handle } = await fixture(t, async (_name, _args, { signal }) => {
    observed = signal; entered(); await held; return {};
  });
  const pending = send(undefined, undefined, modern).catch(() => undefined);
  await Promise.race([entry, delay(1500).then(() => { throw Error('protected handler never entered'); })]);
  try {
    const closed = await Promise.race([handle.close().then(() => true), delay(500).then(() => false)]);
    assert.equal(closed, true, 'shutdown must finish while an admitted provider remains stuck');
    assert.equal(observed.aborted, true);
  } finally { release(); await pending; }
  await handle.close();
});

test(`HTTP progress-token calls stream progress while ordinary calls keep JSON results (${modern})`, async t => {
  const { send } = await fixture(t, async (_name, _args, { onprogress }) => {
    if (onprogress) await onprogress({ progress: 1, total: 2 });
    return { status: 'completed' };
  });
  const ordinary = await send(undefined, undefined, modern);
  assert.match(ordinary.headers.get('content-type'), /application\/json/);
  assert.equal((await ordinary.json()).result.structuredContent.status, 'completed');
  const progress = await send(undefined, 'synthetic-progress', modern);
  const content = await progress.text();
  assert.match(content, /notifications\/progress/, 'progress must not be silently discarded');
  assert.match(progress.headers.get('content-type'), /text\/event-stream/);
  assert.match(content, /synthetic-progress/);
  assert.match(content, /completed/);
});
}

test('SDK auto-negotiation reaches the first tool in two POSTs without an initialize round trip', async t => {
  const { url, headers, fetchOriginal } = await fixture(t, async () => ({ status: 'completed' }));
  const methods = [];
  const client = new Client({ name: 'fixture', version: '1' }, { versionNegotiation: { mode: 'auto' } });
  const transport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers },
    fetch: async (url, init) => {
      if (init.method === 'POST') methods.push(JSON.parse(init.body).method);
      return fetchOriginal(url, init);
    } });
  t.after(() => client.close());
  await client.connect(transport);
  const result = await client.callTool({ name: 'job', arguments: { action: 'status', job_id: 'synthetic' } });
  assert.equal(result.structuredContent.status, 'completed');
  assert.deepEqual(methods, ['server/discover', 'tools/call']);
  assert.equal(transport.protocolVersion, '2026-07-28');
});

test('modern requests require matching version, method and name and do not fall back on malformed envelopes', async t => {
  let count = 0;
  const { rpc, headers } = await fixture(t, async () => { count++; return {}; });
  const params = { name: 'job', arguments: { action: 'status', job_id: 'synthetic' } };
  for (const override of [{ 'mcp-method': 'ping' }, { 'mcp-name': 'context' }, { 'mcp-protocol-version': '2025-06-18' },
    { 'mcp-method': '' }, { 'mcp-name': '' }, { 'mcp-method': null }, { 'mcp-name': null }, { 'mcp-protocol-version': null }]) {
    const res = await rpc('tools/call', params, { modern: true, override });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, -32020);
  }
  const malformed = await rpc('tools/call', { ...params, _meta: { [CLIENT_CAPABILITIES_META_KEY]: null } }, { modern: true });
  assert.equal(malformed.status, 400);
  const unknown = await rpc('tools/call', { ...params, _meta: { [PROTOCOL_VERSION_META_KEY]: '2027-07-28' } }, {
    modern: true, override: { 'mcp-protocol-version': '2027-07-28' },
  });
  assert.equal(unknown.status, 400);
  assert.equal((await rpc('tools/call', params, { modern: true, override: { 'content-type': 'text/plain' } })).status, 415);
  const noEnvelope = await rpc('tools/call', params, { override: { 'mcp-protocol-version': '2026-07-28' } });
  assert.equal(noEnvelope.status, 400);
  assert.equal((await rpc('tools/call', params, { modern: true, auth: {} })).status, 403);
  assert.equal((await rpc('tools/call', params, { modern: true, override: { ...headers, origin: 'https://other.example.invalid' } })).status, 403);
  assert.equal(count, 0);
  assert.equal((await rpc('tools/call', params, { modern: true })).status, 200);
  assert.equal(count, 1);
});

test('temporary Access key failures are retryable and successful in-flight loads are shared', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls === 1) throw Error('temporary key service outage');
    return Response.json({ keys: [{ kid: 'recovered', kty: 'RSA' }] });
  });
  const keys = accessKeys(config);
  await assert.rejects(keys(), /temporary/);
  const [a, b] = await Promise.all([keys(), keys()]);
  assert.deepEqual(a, [{ kid: 'recovered', kty: 'RSA' }]);
  assert.equal(a, b);
  assert.equal(calls, 2);
  assert.equal(await keys(), a);
  assert.equal(calls, 2);
});

test('HTTP trust configuration requires fixed HTTPS origins and an absolute dedicated state path', async t => {
  const dir = await mkdtemp(path.join(root, '.artifacts/http-config-validation-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'config.json');
  await writeFile(file, JSON.stringify(config));
  assert.equal((await readHttpConfig(file)).issuer, config.issuer);
  for (const change of [{ issuer: 'http://fixture.cloudflareaccess.com' }, { issuer: 'https://fixture.cloudflareaccess.com.attacker.invalid' },
    { issuer: 'https://user@fixture.cloudflareaccess.com' }, { issuer: config.issuer + '/path' },
    { public_url: 'https://union-mcp.example.invalid/mcp' }, { state_directory: 'relative' },
    { allowed_email: '' }, { audience: '' }, { port: 80 }, { port: 65536 }, { allow_all: true }]) {
    await writeFile(file, JSON.stringify({ ...config, ...change }));
    await assert.rejects(readHttpConfig(file));
  }
  await assert.rejects(readHttpConfig('relative.json'));
});
