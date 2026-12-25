import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  inspectCloudflare,
  provisionCloudflare,
  addCloudflareRedirectUri,
} from '../dist/dashboard-cloudflare.js';
import {
  CloudflareTokenStore,
  sanitizeAppForPut,
  oauthConfig,
  platformDefaultRedirectUris,
} from '../dist/dashboard-cloudflare-token.js';
import { deleteDpapiSecret } from '../dist/dashboard-secrets.js';
import { TelemetryStore } from '../dist/telemetry-store.js';
import { DashboardChannelManager } from '../dist/dashboard-channels.js';

const ACCOUNT_ID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const ZONE_ID = '09f8e7d6c5b4a39281706f5e4d3c2b1a';
const APP_ID = '11111111-2222-3333-4444-555555555555';
const TUNNEL_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const DNS_ID = '99999999888877776666555544443333';
const AUD_TAG = 'c'.repeat(64);
const API_TOKEN = 'cf_synthetic_review_token_1234567890';
const TUNNEL_TOKEN = 'eyJhIjoiMTIzNDU2Nzg5MCIsInQiOiJhYmNkZWYiLCJzIjoic3ludGhldGljIn0=';

function cfJson(result, status = 200) {
  return new Response(
    JSON.stringify({ success: status >= 200 && status < 300, errors: status >= 400 ? [{ code: status, message: 'cf error' }] : [], result }),
    { status, headers: { 'content-type': 'application/json' } },
  );
}

function makeManager(t, opts = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'union-cf-rev-'));
  const dash = path.join(root, 'dashboard');
  mkdirSync(dash, { recursive: true });
  mkdirSync(path.join(root, 'dist'), { recursive: true });
  mkdirSync(path.join(root, 'scripts'), { recursive: true });
  writeFileSync(path.join(root, 'dist', 'server.js'), '');
  writeFileSync(path.join(root, 'dist', 'http-server.js'), '');
  writeFileSync(path.join(root, 'scripts', 'profile.mjs'), '');
  const cfExe = path.join(root, 'cloudflared.exe');
  writeFileSync(cfExe, 'synthetic-cloudflared');
  const store = new TelemetryStore({ dbPath: path.join(dash, 'telemetry.sqlite') });
  t.after(() => {
    try { store.close(); } catch {}
    rmSync(root, { recursive: true, force: true });
  });
  const managedPath = path.join(dash, 'managed-services.json');
  const autostartPath = path.join(root, 'union-autostart.json');
  writeFileSync(managedPath, JSON.stringify({ services: [] }));
  writeFileSync(autostartPath, JSON.stringify({ services: [] }));
  let startCalls = 0;
  const manager = new DashboardChannelManager({
    store,
    repoRoot: root,
    artifactsRoot: root,
    dbPath: path.join(dash, 'telemetry.sqlite'),
    managedServicesPath: managedPath,
    autostartPath,
    nodeExecutable: process.execPath,
    secretWriter: async () => {},
    services: {
      listStatuses: async () => [],
      startService: async () => {
        startCalls++;
        if (opts.failStart) throw new Error('synthetic service start timeout');
        return { started: true };
      },
      stopService: async () => ({ stopped: true }),
      restartService: async () => ({ started: true }),
    },
  });
  return { root, store, manager, cfExe, getStartCalls: () => startCalls };
}

test('B2: addCloudflareRedirectUri rejects IPv6 literals, trailing-dot localhost, and single-label hosts', async () => {
  const fetchImpl = async () => { throw new Error('should never hit Cloudflare'); };
  for (const unsafe of [
    'https://[::1]/cb',
    'https://[2001:db8::1]/cb',
    'https://localhost./cb',
    'https://sub.localhost./cb',
    'https://intranet/cb',
    'https://.example.com/cb',
    'https://a..b.com/cb',
  ]) {
    await assert.rejects(
      addCloudflareRedirectUri({ api_token: API_TOKEN, account_id: ACCOUNT_ID, app_id: APP_ID, redirect_uri: unsafe }, fetchImpl),
    );
  }
});

test('M2: sanitizeAppForPut preserves inline and reusable Access policies while stripping read-only metadata', () => {
  const raw = {
    id: APP_ID,
    uid: APP_ID,
    aud: AUD_TAG,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-02T00:00:00Z',
    name: 'Union MCP',
    domain: 'muse.example.com',
    type: 'self_hosted',
    policies: [
      {
        id: 'inline-1',
        uid: 'inline-1',
        name: 'Owner Allow',
        decision: 'allow',
        include: [{ email: { email: 'owner@example.com' } }],
        reusable: false,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
      {
        id: 'reusable-1',
        uid: 'reusable-1',
        name: 'Shared Allow',
        decision: 'allow',
        precedence: 2,
        reusable: true,
        include: [{ email: { email: 'other@example.com' } }],
      },
    ],
  };
  const out = sanitizeAppForPut(raw, oauthConfig(undefined, 'https://agent.meta.ai/api/hatch/oauth/callback'));
  assert.equal('id' in out, false);
  assert.equal('uid' in out, false);
  assert.equal('aud' in out, false);
  assert.equal('created_at' in out, false);
  assert.equal('updated_at' in out, false);
  assert.deepEqual(out.policies, [
    {
      id: 'inline-1',
      name: 'Owner Allow',
      decision: 'allow',
      include: [{ email: { email: 'owner@example.com' } }],
    },
    { id: 'reusable-1', precedence: 2 },
  ]);
  assert.deepEqual(out.oauth_configuration.dynamic_client_registration.allowed_uris, [
    'https://agent.meta.ai/api/hatch/oauth/callback',
  ]);
});

test('B3 & M1: provisionCloudflare maps 401/403 on firstTry, rolls back missing aud, and keeps channel if start_immediately fails', async t => {
  const { manager, store, cfExe } = makeManager(t, { failStart: true });
  const base = {
    account_id: ACCOUNT_ID,
    zone_id: ZONE_ID,
    subdomain: 'b3-test',
    allowed_email: 'owner@example.com',
    port: 28571,
    name: 'B3 Test',
    autostart: true,
    start_immediately: true,
    cloudflared_executable: cfExe,
  };

  // 1. 403 on Access App POST marks saved token forbidden and returns CF_FORBIDDEN (not 502 CF_UPSTREAM)
  let savedStatus = 'valid';
  const tokenStore = new CloudflareTokenStore({
    targetPath: path.join(tmpdir(), 'unused-b3.dpapi'),
    allowedRoot: tmpdir(),
    getStatus: () => ({ configured: true, updated_at: 1 }),
    readSecret: async () => API_TOKEN,
    fetchImpl: async () => cfJson({ id: 'tok', status: 'active' }),
  });
  const makeFetch = (mode) => {
    const calls = [];
    const fetchImpl = async (url, init = {}) => {
      const u = new URL(String(url));
      const method = (init.method || 'GET').toUpperCase();
      calls.push({ method, path: u.pathname + u.search });
      if (method === 'GET' && u.pathname === `/client/v4/zones/${ZONE_ID}`) return cfJson({ id: ZONE_ID, name: 'example.com', status: 'active', account: { id: ACCOUNT_ID } });
      if (method === 'GET' && u.pathname.endsWith('/access/organizations')) return cfJson({ auth_domain: 'team.cloudflareaccess.com' });
      if (method === 'GET' && u.pathname.endsWith('/dns_records')) return cfJson([]);
      if (method === 'GET' && u.pathname.endsWith('/access/apps')) return cfJson([]);
      if (method === 'POST' && u.pathname.endsWith('/access/apps')) {
        if (mode === '403') return cfJson(null, 403);
        if (mode === '401') return cfJson(null, 401);
        if (mode === 'missing_aud') return cfJson({ id: APP_ID, aud: '' });
        return cfJson({ id: APP_ID, aud: AUD_TAG });
      }
      if (method === 'DELETE') return cfJson({ id: 'deleted' });
      if (method === 'POST' && u.pathname.endsWith('/policies')) return cfJson({ id: 'pol-1' });
      if (method === 'POST' && u.pathname.endsWith('/cfd_tunnel')) return cfJson({ id: TUNNEL_ID });
      if (method === 'PUT' && u.pathname.endsWith('/configurations')) return cfJson({});
      if (method === 'GET' && u.pathname.endsWith('/token')) return cfJson(TUNNEL_TOKEN);
      if (method === 'POST' && u.pathname.endsWith('/dns_records')) return cfJson({ id: DNS_ID });
      return cfJson(null, 404);
    };
    return { calls, fetchImpl };
  };

  await assert.rejects(
    provisionCloudflare(base, { channels: manager, store, boundPort: 55905, fetchImpl: makeFetch('403').fetchImpl, tokenStore }),
    e => e.code === 'CF_FORBIDDEN',
  );
  savedStatus = (await tokenStore.getStatus({ verify: false })).status;
  assert.equal(savedStatus, 'forbidden');

  await assert.rejects(
    provisionCloudflare(base, { channels: manager, store, boundPort: 55905, fetchImpl: makeFetch('401').fetchImpl, tokenStore }),
    e => e.code === 'CF_TOKEN_EXPIRED',
  );
  assert.equal((await tokenStore.getStatus({ verify: false })).status, 'expired');

  // 2. Missing aud still rolls back the newly created Access App
  const missAud = makeFetch('missing_aud');
  await assert.rejects(
    provisionCloudflare({ ...base, api_token: API_TOKEN }, { channels: manager, store, boundPort: 55905, fetchImpl: missAud.fetchImpl }),
    e => e.code === 'CF_UPSTREAM',
  );
  assert.ok(missAud.calls.some(c => c.method === 'DELETE' && c.path.endsWith(`/access/apps/${APP_ID}`)));

  // 3. start_immediately service failure keeps both Cloudflare resources and local channel intact (started: false)
  const startFail = makeFetch('ok');
  const res = await provisionCloudflare(
    { ...base, api_token: API_TOKEN },
    { channels: manager, store, boundPort: 55905, fetchImpl: startFail.fetchImpl },
  );
  assert.equal(res.started, false);
  assert.equal(startFail.calls.some(c => c.method === 'DELETE'), false);
  assert.ok(store.getChannel(res.channel.channel_id));
});

test('I2: deleteDpapiSecret refuses ancestor symlink/junction pointing outside allowedRoot', async t => {
  const outer = mkdtempSync(path.join(tmpdir(), 'union-dpapi-outer-'));
  const root = mkdtempSync(path.join(tmpdir(), 'union-dpapi-root-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outer, { recursive: true, force: true });
  });
  const victim = path.join(outer, 'secret.dpapi');
  writeFileSync(victim, 'do-not-delete');
  const linkDir = path.join(root, 'linked');
  symlinkSync(outer, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(
    () => deleteDpapiSecret({ targetPath: path.join(linkDir, 'secret.dpapi'), allowedRoot: root }),
    e => e.code === 'INVALID_PATH',
  );
});

test('inspectCloudflare falls back to Cloudflare default account email name and existing channels when /user is 403', async t => {
  const { store } = makeManager(t);
  const fetchWithAccountEmail = async (url) => {
    const u = new URL(String(url));
    if (u.pathname === '/client/v4/accounts') return cfJson([{ id: ACCOUNT_ID, name: "owner.fallback@example.com's Account" }]);
    if (u.pathname === '/client/v4/zones') return cfJson([{ id: ZONE_ID, name: 'example.com', status: 'active', account: { id: ACCOUNT_ID } }]);
    if (u.pathname.endsWith('/access/organizations')) return cfJson({ auth_domain: 'team.cloudflareaccess.com' });
    if (u.pathname === '/client/v4/user') return cfJson(null, 403);
    return cfJson(null, 404);
  };
  const fromAccount = await inspectCloudflare({ api_token: API_TOKEN }, fetchWithAccountEmail, undefined, store);
  assert.equal(fromAccount.suggested_email, 'owner.fallback@example.com');

  store.upsertChannel({
    channel_id: 'existing-cf',
    name: 'Existing CF',
    kind: 'http_cloudflare',
    managed: true,
    autostart: true,
    paused: false,
    service_name: 'union-http-existing-cf',
    state_directory: null,
    config: { allowed_email: 'saved.channel@example.com', public_url: 'https://old.example.com' },
  });
  const fetchNoAccountEmail = async (url) => {
    const u = new URL(String(url));
    if (u.pathname === '/client/v4/accounts') return cfJson([{ id: ACCOUNT_ID, name: 'Workspace Org' }]);
    if (u.pathname === '/client/v4/zones') return cfJson([{ id: ZONE_ID, name: 'example.com', status: 'active', account: { id: ACCOUNT_ID } }]);
    if (u.pathname.endsWith('/access/organizations')) return cfJson({ auth_domain: 'team.cloudflareaccess.com' });
    if (u.pathname === '/client/v4/user') return cfJson(null, 403);
    return cfJson(null, 404);
  };
  const fromChannel = await inspectCloudflare({ api_token: API_TOKEN }, fetchNoAccountEmail, undefined, store);
  assert.equal(fromChannel.suggested_email, 'saved.channel@example.com');
});

test('provisionCloudflare pre-registers ChatGPT and Gemini OAuth redirect URIs and falls back if wildcard rejected', async t => {
  assert.deepEqual(platformDefaultRedirectUris('chatgpt'), [
    'https://chatgpt.com/connector_platform_oauth_redirect',
    'https://chatgpt.com/connector/oauth/*',
  ]);
  assert.deepEqual(platformDefaultRedirectUris('gemini'), [
    'https://vertexaisearch.cloud.google.com/oauth-redirect',
  ]);
  assert.deepEqual(platformDefaultRedirectUris('muse'), []);

  const { manager, store, cfExe } = makeManager(t);
  const postedOauth = [];
  let rejectWildcard = false;
  const makeFetch = () => async (url, init = {}) => {
    const u = new URL(String(url));
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    if (method === 'GET' && u.pathname === `/client/v4/zones/${ZONE_ID}`) return cfJson({ id: ZONE_ID, name: 'example.com', status: 'active', account: { id: ACCOUNT_ID } });
    if (method === 'GET' && u.pathname.endsWith('/access/organizations')) return cfJson({ auth_domain: 'team.cloudflareaccess.com' });
    if (method === 'GET' && u.pathname.endsWith('/dns_records')) return cfJson([]);
    if (method === 'GET' && u.pathname.endsWith('/access/apps')) return cfJson([]);
    if (method === 'POST' && u.pathname.endsWith('/access/apps')) {
      const uris = body?.oauth_configuration?.dynamic_client_registration?.allowed_uris ?? [];
      if (rejectWildcard && uris.some(item => item.includes('*'))) return cfJson(null, 400);
      if (body?.oauth_configuration) postedOauth.push(uris);
      return cfJson({ id: APP_ID, aud: AUD_TAG, domain: body.domain, name: body.name, type: 'self_hosted' });
    }
    if (method === 'GET' && u.pathname.endsWith(`/access/apps/${APP_ID}`)) {
      return cfJson({ id: APP_ID, aud: AUD_TAG, name: 'Union MCP', domain: 'union-mcp-chatgpt.example.com', type: 'self_hosted' });
    }
    if (method === 'PUT' && u.pathname.endsWith(`/access/apps/${APP_ID}`)) {
      const uris = body?.oauth_configuration?.dynamic_client_registration?.allowed_uris ?? [];
      if (rejectWildcard && uris.some(item => item.includes('*'))) return cfJson(null, 400);
      postedOauth.push(uris);
      return cfJson({ id: APP_ID, aud: AUD_TAG, ...body });
    }
    if (method === 'POST' && u.pathname.endsWith('/policies')) return cfJson({ id: 'pol-1' });
    if (method === 'POST' && u.pathname.endsWith('/cfd_tunnel')) return cfJson({ id: TUNNEL_ID });
    if (method === 'PUT' && u.pathname.endsWith('/configurations')) return cfJson({});
    if (method === 'GET' && u.pathname.endsWith('/token')) return cfJson(TUNNEL_TOKEN);
    if (method === 'POST' && u.pathname.endsWith('/dns_records')) return cfJson({ id: DNS_ID });
    return cfJson(null, 404);
  };

  await provisionCloudflare(
    {
      api_token: API_TOKEN, account_id: ACCOUNT_ID, zone_id: ZONE_ID, subdomain: 'union-mcp-chatgpt',
      allowed_email: 'owner@example.com', port: 28581, name: 'ChatGPT CF',
      onboarding_platform: 'chatgpt', autostart: false, start_immediately: false, cloudflared_executable: cfExe,
    },
    { channels: manager, store, boundPort: 55905, fetchImpl: makeFetch() },
  );
  assert.deepEqual(postedOauth.at(-1), [
    'https://chatgpt.com/connector_platform_oauth_redirect',
    'https://chatgpt.com/connector/oauth/*',
  ]);

  rejectWildcard = true;
  await provisionCloudflare(
    {
      api_token: API_TOKEN, account_id: ACCOUNT_ID, zone_id: ZONE_ID, subdomain: 'union-mcp-chatgpt-2',
      allowed_email: 'owner@example.com', port: 28591, name: 'ChatGPT CF 2',
      onboarding_platform: 'chatgpt', autostart: false, start_immediately: false, cloudflared_executable: cfExe,
    },
    { channels: manager, store, boundPort: 55905, fetchImpl: makeFetch() },
  );
  assert.deepEqual(postedOauth.at(-1), ['https://chatgpt.com/connector_platform_oauth_redirect']);
});
