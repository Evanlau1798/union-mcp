import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CSRF_HEADER_NAME, writeAuthFile } from '../dist/dashboard-auth.js';
import { serveDashboard } from '../dist/dashboard-server.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Dashboard server enforces loopback auth/CSRF, manages channels, dispatches kill switches, and streams SSE', {
  skip: process.platform !== 'win32' ? 'Windows DPAPI test' : false,
  timeout: 30_000,
}, async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'union-dash-api-'));
  const artifactsRoot = path.join(dir, '.artifacts');
  const dashDir = path.join(artifactsRoot, 'dashboard');
  const authPath = path.join(dashDir, 'auth.json');
  const dbPath = path.join(dashDir, 'telemetry.sqlite');
  const autostartPath = path.join(artifactsRoot, 'union-autostart.json');
  const managedServicesPath = path.join(dashDir, 'managed-services.json');
  writeAuthFile(authPath, 'operator', 'OperatorPass#2026');

  const serviceOps = [];
  const fakeServices = {
    async listStatuses() { return []; },
    async startService(_cfg, name) { serviceOps.push(['start', name]); return { name, started: true }; },
    async stopService(_cfg, name) { serviceOps.push(['stop', name]); return { name, stopped: true }; },
    async restartService(_cfg, name) { serviceOps.push(['restart', name]); return { name, started: true }; },
  };

  const handle = await serveDashboard({
    port: 0,
    repoRoot,
    artifactsRoot,
    dbPath,
    authPath,
    autostartPath,
    managedServicesPath,
    staticDir: path.join(dir, 'static-empty'),
    services: fakeServices,
    streamIntervalMs: 120,
  });
  t.after(async () => {
    await handle.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  });

  const clip='0123456789';
  const assets=path.join(dir,'static-empty','assets');
  await mkdir(assets,{recursive:true});
  await writeFile(path.join(assets,'guide-123.mp4'),clip);
  const movie=handle.url+'/assets/guide-123.mp4';
  const full=await fetch(movie,{method:'HEAD'});
  assert.equal(full.headers.get('content-type'),'video/mp4');
  assert.equal(full.headers.get('accept-ranges'),'bytes');
  assert.equal(full.headers.get('content-length'),String(clip.length));
  assert.equal(await full.text(),'');
  for(const [range,body,offset] of [['bytes=0-1','01',0],['bytes=7-','789',7],['bytes=-4','6789',6],['bytes=6-200','6789',6]]){
    const part=await fetch(movie,{headers:{range}});
    assert.equal(part.status,206);
    assert.equal(part.headers.get('content-range'),'bytes '+offset+'-'+(offset+body.length-1)+'/10');
    assert.equal(await part.text(),body);
  }
  const invalid=await fetch(movie,{headers:{range:'bytes=30-100'}});
  assert.equal(invalid.status,416);
  assert.equal(invalid.headers.get('content-range'),'bytes */10');
  assert.equal(await (await fetch(movie)).text(),clip);

  const setup = await (await fetch(handle.url+'/api/auth/me')).json();
  assert.ok(setup.init_command.includes(process.execPath));
  assert.ok(setup.init_command.includes(authPath));

  const official = 'https://union-mcp.evanlau1798.com';
  for (const origin of [official, official+'.invalid', 'null']) {
    const response = await fetch(handle.url+'/api/discovery',{headers:{Origin:origin}});
    assert.equal(response.status,origin === official ? 200 : 403);
    assert.equal(response.headers.get('access-control-allow-origin'),origin === official ? official : null);
    if (response.ok) assert.deepEqual(await response.json(),{product:'union-mcp'});
    assert.equal(response.headers.get('access-control-allow-credentials'),null);
  }

  // 1. Unauthenticated overview & SSE refused
  const unauth = await fetch(`${handle.url}/api/overview`);
  assert.equal(unauth.status, 401);
  const unauthStream = await fetch(`${handle.url}/api/stream`);
  assert.equal(unauthStream.status, 401);

  // 2. Login succeeds and sets HttpOnly SameSite=Strict cookie
  const loginRes = await fetch(`${handle.url}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: handle.url },
    body: JSON.stringify({ username: 'operator', password: 'OperatorPass#2026' }),
  });
  assert.equal(loginRes.status, 200);
  const setCookie = loginRes.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  const cookie = setCookie.split(';')[0];
  const loginBody = await loginRes.json();
  assert.equal(loginBody.authenticated, true);
  const csrf = loginBody.csrf_token;
  assert.ok(typeof csrf === 'string' && csrf.length >= 24);

  const authHeaders = {
    cookie,
    origin: handle.url,
    'content-type': 'application/json',
    [CSRF_HEADER_NAME]: csrf,
  };

  // 3. Mutation without CSRF fails with 403
  const noCsrf = await fetch(`${handle.url}/api/control/freeze`, {
    method: 'POST',
    headers: { cookie, origin: handle.url, 'content-type': 'application/json' },
    body: JSON.stringify({ frozen: true }),
  });
  assert.equal(noCsrf.status, 403);

  // 4. Create local stdio channel -> returns copy-ready mcpServers snippet
  const createLocal = await fetch(`${handle.url}/api/channels`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ password: 'OperatorPass#2026', kind: 'stdio_local', name: 'Cursor Work', slug: 'cursor-work' }),
  });
  assert.equal(createLocal.status, 201);
  const localBody = await createLocal.json();
  assert.equal(localBody.channel.channel_id, 'cursor-work');
  assert.ok(localBody.channel.client_snippet.mcpServers['union-mcp-cursor-work']);

  // 5. Create HTTP + Cloudflare channel with Write-Only DPAPI secret -> never echoes plaintext token
  const rawSecret = 'SYNTHETIC-CF-TUNNEL-TOKEN-VALUE-9999';
  const createHttp = await fetch(`${handle.url}/api/channels`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      password: 'OperatorPass#2026',
      kind: 'http_cloudflare',
      name: 'Gemini Home',
      slug: 'gemini-home',
      port: 28440,
      issuer: 'https://demo.cloudflareaccess.com',
      public_url: 'https://mcp.demo.example',
      audience: 'aud-123456',
      allowed_email: 'owner@demo.example',
      cloudflare_tunnel_token: rawSecret,
      autostart: true,
    }),
  });
  const httpBody = await createHttp.json();
  assert.equal(createHttp.status, 201, JSON.stringify(httpBody));
  const httpRegistration=JSON.parse(readFileSync(managedServicesPath)).services.find(row=>row.name==='union-http-gemini-home');
  assert.equal(httpRegistration.executable,process.execPath);
  assert.equal(path.basename(httpRegistration.arguments[0]),'profile.mjs');
  assert.equal(JSON.stringify(httpBody).includes(rawSecret), false);
  assert.equal(httpBody.channel.secret_status.configured, true);
  assert.equal(existsSync(autostartPath), true);
  const autostartJson = JSON.parse(readFileSync(autostartPath, 'utf8'));
  assert.ok(autostartJson.services.some(s => s.name === 'union-http-gemini-home'));

  // 6. Service start action routes to service controller
  const svcStart = await fetch(`${handle.url}/api/channels/gemini-home/service/start`, {
    method: 'POST',
    headers: authHeaders,
    body: '{}',
  });
  assert.equal(svcStart.status, 200);
  assert.deepEqual(serviceOps[0], ['start', 'union-http-gemini-home']);

  // 7. Global freeze and channel pause work and persist
  const freezeRes = await fetch(`${handle.url}/api/control/freeze`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ frozen: true, reason: 'Drill test' }),
  });
  assert.equal(freezeRes.status, 200);
  const freezeData = await freezeRes.json();
  assert.equal(freezeData.control_state.global_freeze, true);

  // 8. SSE /api/stream pushes initial snapshot containing global_freeze=true and channels
  const sseAbort = new AbortController();
  const sseRes = await fetch(`${handle.url}/api/stream`, {
    headers: { cookie },
    signal: sseAbort.signal,
  });
  assert.equal(sseRes.status, 200);
  const reader = sseRes.body.getReader();
  const { value } = await reader.read();
  const text = new TextDecoder().decode(value);
  sseAbort.abort();
  assert.match(text, /event: snapshot/);
  assert.match(text, /"global_freeze":true/);
  assert.match(text, /"gemini-home"/);
  assert.equal(text.includes(rawSecret), false);
});
