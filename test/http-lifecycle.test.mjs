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
  return { handle, send: (signal, progressToken) => fetchOriginal(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST', signal,
    headers: { 'Cf-Access-Jwt-Assertion': token, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'job',
      arguments: { action: 'status', job_id: 'synthetic' }, ...(progressToken ? { _meta: { progressToken } } : {}) } }),
  }) };
}

test('HTTP disconnect reaches the protected provider signal and releases the request', { timeout: 5000 }, async t => {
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
  const pending = send(controller.signal);
  const settled = pending.catch(error => error);
  await Promise.race([entry, delay(1500).then(() => { throw Error('protected handler never entered'); })]);
  controller.abort(); await settled;
  await Promise.race([abortObserved, delay(250)]);
  assert.equal(observed.aborted, true, 'provider work must observe a disconnected request');
});

test('HTTP shutdown aborts active requests and finishes without waiting for a stuck provider', { timeout: 5000 }, async t => {
  let entered, release, observed;
  const entry = new Promise(resolve => { entered = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  const { send, handle } = await fixture(t, async (_name, _args, { signal }) => {
    observed = signal; entered(); await held; return {};
  });
  const pending = send().catch(() => undefined);
  await entry;
  try {
    const closed = await Promise.race([handle.close().then(() => true), delay(500).then(() => false)]);
    assert.equal(closed, true, 'shutdown must finish while an admitted provider remains stuck');
    assert.equal(observed.aborted, true);
  } finally { release(); await pending; }
  await handle.close();
});

test('HTTP progress-token calls stream progress while ordinary calls keep JSON results', async t => {
  const { send } = await fixture(t, async (_name, _args, { onprogress }) => {
    if (onprogress) await onprogress({ progress: 1, total: 2 });
    return { status: 'completed' };
  });
  const ordinary = await send();
  assert.match(ordinary.headers.get('content-type'), /application\/json/);
  assert.equal((await ordinary.json()).result.structuredContent.status, 'completed');
  const progress = await send(undefined, 'synthetic-progress');
  const content = await progress.text();
  assert.match(content, /notifications\/progress/, 'progress must not be silently discarded');
  assert.match(progress.headers.get('content-type'), /text\/event-stream/);
  assert.match(content, /synthetic-progress/);
  assert.match(content, /completed/);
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
