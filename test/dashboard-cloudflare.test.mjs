import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  inspectCloudflare,
  provisionCloudflare,
  addCloudflareRedirectUri,
  CLOUDFLARE_TOKEN_TEMPLATE_URL,
} from '../dist/dashboard-cloudflare.js';
import {
  CloudflareTokenStore,
  verifyCloudflareToken,
} from '../dist/dashboard-cloudflare-token.js';
import {
  writeDpapiSecret,
  readDpapiSecret,
  deleteDpapiSecret,
} from '../dist/dashboard-secrets.js';
import { previewAllows } from '../dist/dashboard-preview.js';
import { TelemetryStore } from '../dist/telemetry-store.js';
import { DashboardChannelManager } from '../dist/dashboard-channels.js';

const ACCOUNT_ID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const ZONE_ID = '09f8e7d6c5b4a39281706f5e4d3c2b1a';
const APP_ID = '11111111-2222-3333-4444-555555555555';
const TUNNEL_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const DNS_ID = '99999999888877776666555544443333';
const AUD_TAG = 'c'.repeat(64);
const API_TOKEN = 'cf_synthetic_setup_token_1234567890';
const TUNNEL_TOKEN = 'eyJhIjoiMTIzNDU2Nzg5MCIsInQiOiJhYmNkZWYiLCJzIjoic3ludGhldGljIn0=';

function cfJson(result, status = 200, extra = {}) {
  return new Response(
    JSON.stringify({ success: status >= 200 && status < 300, errors: status >= 400 ? [{ code: status, message: 'cf error' }] : [], result, ...extra }),
    { status, headers: { 'content-type': 'application/json' } },
  );
}

function makeFakeCf(overrides = {}) {
  const calls = [];
  const state = {
    dnsRecords: overrides.dnsRecords ?? [],
    apps: overrides.apps ?? [],
    authDomain: overrides.authDomain === undefined ? 'demo-team.cloudflareaccess.com' : overrides.authDomain,
    oauthOnCreate: overrides.oauthOnCreate ?? true,
    failStep: overrides.failStep ?? null,
    appAllowedUris: overrides.appAllowedUris ?? ['https://existing.example/cb'],
  };
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    assert.equal(init.headers?.Authorization, 'Bearer ' + API_TOKEN);
    calls.push({ method, path: u.pathname + u.search, body });

    if (method === 'GET' && u.pathname === '/client/v4/user/tokens/verify') {
      if (overrides.verifyStatus) return cfJson({ id: 'tok-1', status: overrides.verifyStatus, expires_on: overrides.expiresOn ?? '2099-01-01T00:00:00Z' });
      return cfJson({ id: 'tok-1', status: 'active', expires_on: overrides.expiresOn ?? '2099-01-01T00:00:00Z' });
    }
    if (method === 'GET' && u.pathname === '/client/v4/accounts') {
      return cfJson([{ id: ACCOUNT_ID, name: 'Demo Account' }]);
    }
    if (method === 'GET' && u.pathname === '/client/v4/zones') {
      return cfJson([{ id: ZONE_ID, name: 'example.com', status: 'active', account: { id: ACCOUNT_ID } }]);
    }
    if (method === 'GET' && u.pathname === `/client/v4/zones/${ZONE_ID}`) {
      return cfJson({ id: ZONE_ID, name: 'example.com', status: 'active', account: { id: ACCOUNT_ID } });
    }
    if (method === 'GET' && u.pathname === '/client/v4/user') {
      return cfJson({ email: 'owner@example.com' });
    }
    if (method === 'GET' && u.pathname === `/client/v4/accounts/${ACCOUNT_ID}/access/organizations`) {
      if (!state.authDomain) return cfJson(null, 404);
      return cfJson({ name: 'Demo', auth_domain: state.authDomain });
    }
    if (method === 'GET' && u.pathname === `/client/v4/zones/${ZONE_ID}/dns_records`) {
      return cfJson(state.dnsRecords);
    }
    if (method === 'GET' && u.pathname === `/client/v4/accounts/${ACCOUNT_ID}/access/apps`) {
      return cfJson(state.apps);
    }
    if (method === 'POST' && u.pathname === `/client/v4/accounts/${ACCOUNT_ID}/access/apps`) {
      if (!state.oauthOnCreate && body?.oauth_configuration) {
        return cfJson(null, 400);
      }
      state.createdDomain=body.domain;
      return cfJson({ id: APP_ID, aud: AUD_TAG, domain: body.domain, name: body.name, type: 'self_hosted' });
    }
    if (method === 'GET' && u.pathname === `/client/v4/accounts/${ACCOUNT_ID}/access/apps/${APP_ID}`) {
      return cfJson({
        id: APP_ID,
        aud: AUD_TAG,
        name: 'Union MCP - muse.example.com',
        domain: state.createdDomain??state.apps.find(a=>a.id===APP_ID)?.domain??'muse.example.com',
        type: 'self_hosted',
        session_duration: '24h',
        oauth_configuration: {
          enabled: true,
          dynamic_client_registration: {
            enabled: true,
            allow_any_on_localhost: false,
            allow_any_on_loopback: false,
            allowed_uris: [...state.appAllowedUris],
          },
        },
      });
    }
    if (method === 'PUT' && u.pathname === `/client/v4/accounts/${ACCOUNT_ID}/access/apps/${APP_ID}`) {
      if (state.failStep === 'oauth_put') return cfJson(null, 500);
      state.appAllowedUris = body?.oauth_configuration?.dynamic_client_registration?.allowed_uris ?? state.appAllowedUris;
      return cfJson({ id: APP_ID, aud: AUD_TAG, ...body });
    }
    if (method === 'POST' && u.pathname === `/client/v4/accounts/${ACCOUNT_ID}/access/apps/${APP_ID}/policies`) {
      if (state.failStep === 'policy') return cfJson(null, 500);
      return cfJson({ id: 'pol-1', decision: body.decision, include: body.include });
    }
    if (method === 'DELETE' && u.pathname === `/client/v4/accounts/${ACCOUNT_ID}/access/apps/${APP_ID}`) {
      return cfJson({ id: APP_ID });
    }
    if (method === 'POST' && u.pathname === `/client/v4/accounts/${ACCOUNT_ID}/cfd_tunnel`) {
      if (state.failStep === 'tunnel') return cfJson(null, 500);
      return cfJson({ id: TUNNEL_ID, name: body.name });
    }
    if (method === 'PUT' && u.pathname === `/client/v4/accounts/${ACCOUNT_ID}/cfd_tunnel/${TUNNEL_ID}/configurations`) {
      if (state.failStep === 'ingress') return cfJson(null, 500);
      return cfJson({ config: body.config });
    }
    if (method === 'GET' && u.pathname === `/client/v4/accounts/${ACCOUNT_ID}/cfd_tunnel/${TUNNEL_ID}/token`) {
      return cfJson(TUNNEL_TOKEN);
    }
    if (method === 'DELETE' && u.pathname === `/client/v4/accounts/${ACCOUNT_ID}/cfd_tunnel/${TUNNEL_ID}`) {
      return cfJson({ id: TUNNEL_ID });
    }
    if (method === 'POST' && u.pathname === `/client/v4/zones/${ZONE_ID}/dns_records`) {
      if (state.failStep === 'dns') return cfJson(null, 500);
      return cfJson({ id: DNS_ID, name: body.name, content: body.content });
    }
    if (method === 'DELETE' && u.pathname === `/client/v4/zones/${ZONE_ID}/dns_records/${DNS_ID}`) {
      return cfJson({ id: DNS_ID });
    }
    return cfJson(null, 404);
  };
  return { calls, state, fetchImpl };
}

function makeManager(t, opts = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'union-cf-auto-'));
  const dash = path.join(root, 'dashboard');
  mkdirSync(dash, { recursive: true });
  const cfExe = path.join(root, 'cloudflared.exe');
  writeFileSync(cfExe, 'synthetic-cloudflared-binary');
  const store = new TelemetryStore({ dbPath: path.join(dash, 'telemetry.sqlite') });
  t.after(() => {
    try { store.close(); } catch {}
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(path.join(root, 'dist'), { recursive: true });
  mkdirSync(path.join(root, 'scripts'), { recursive: true });
  writeFileSync(path.join(root, 'dist', 'server.js'), '');
  writeFileSync(path.join(root, 'dist', 'http-server.js'), '');
  writeFileSync(path.join(root, 'scripts', 'profile.mjs'), '');
  const secrets = [];
  const manager = new DashboardChannelManager({
    store,
    repoRoot: root,
    artifactsRoot: root,
    dbPath: path.join(dash, 'telemetry.sqlite'),
    managedServicesPath: path.join(dash, 'managed-services.json'),
    autostartPath: path.join(root, 'union-autostart.json'),
    nodeExecutable: process.execPath,
    secretWriter: async ({ secret }) => {
      if (opts.failLocalCreate) throw new Error('synthetic dpapi failure');
      secrets.push(secret);
    },
    services: {
      listStatuses: async () => [],
      control: async () => [],
      restartAll: async () => [],
    },
  });
  return { root, store, manager, cfExe, secrets };
}

test('Cloudflare token template URL requests exact 6 minimal permissions including user email read', () => {
  const u = new URL(CLOUDFLARE_TOKEN_TEMPLATE_URL);
  assert.equal(u.origin + u.pathname, 'https://dash.cloudflare.com/profile/api-tokens');
  const perms = JSON.parse(u.searchParams.get('permissionGroupKeys'));
  assert.deepEqual(perms, [
    { key: 'argotunnel', type: 'edit' },
    { key: 'access', type: 'edit' },
    { key: 'access_acct', type: 'read' },
    { key: 'zone', type: 'read' },
    { key: 'dns', type: 'edit' },
    { key: 'user_details', type: 'read' },
  ]);
  assert.equal(previewAllows('onboarding', '/api/cloudflare/provision', 'POST'), true);
  assert.equal(previewAllows('onboarding', '/api/cloudflare/token', 'POST'), true);
  assert.equal(previewAllows('onboarding', '/api/cloudflare/token', 'DELETE'), true);
  assert.equal(previewAllows('work', '/api/cloudflare/provision', 'POST'), false);
  assert.equal(previewAllows('work', '/api/cloudflare/token', 'POST'), false);
  assert.equal(previewAllows('work', '/api/cloudflare/token', 'DELETE'), false);
});

test('inspectCloudflare returns non-secret accounts, team domain, active zones and suggested email', async () => {
  const cf = makeFakeCf();
  const out = await inspectCloudflare({ api_token: API_TOKEN }, cf.fetchImpl);
  assert.deepEqual(out, {
    accounts: [{ id: ACCOUNT_ID, name: 'Demo Account', team_domain: 'demo-team.cloudflareaccess.com', organization_status:'ready', email_source:'user', suggested_email:'owner@example.com' }],
    zones: [{ id: ZONE_ID, name: 'example.com', account_id: ACCOUNT_ID }],
    suggested_email: 'owner@example.com',
  });
  assert.equal(JSON.stringify(out).includes(API_TOKEN), false);

  // Scoped user tokens often return [] or 403 on /accounts while /zones carries zone.account.id.
  const baseFetch = cf.fetchImpl;
  const scopedFetch = async (url, init) => {
    const u = new URL(String(url));
    if (u.pathname === '/client/v4/accounts') return cfJson([]);
    if (u.pathname === '/client/v4/zones') {
      return cfJson([{ id: ZONE_ID, name: 'example.com', status: 'active', account: { id: ACCOUNT_ID, name: 'Zone Account' } }]);
    }
    return baseFetch(url, init);
  };
  const scoped = await inspectCloudflare({ api_token: API_TOKEN }, scopedFetch);
  assert.deepEqual(scoped.accounts, [{ id: ACCOUNT_ID, name: 'Zone Account', team_domain: 'demo-team.cloudflareaccess.com', organization_status:'ready', email_source:'user', suggested_email:'owner@example.com' }]);
  assert.equal(scoped.zones[0].account_id, ACCOUNT_ID);
});

test('provisionCloudflare creates Access + Owner Allow FIRST, then Tunnel, Ingress, DNS and local channel', async t => {
  const cf = makeFakeCf();
  const { manager, cfExe, secrets } = makeManager(t);
  const res = await provisionCloudflare(
    {
      api_token: API_TOKEN,
      account_id: ACCOUNT_ID,
      zone_id: ZONE_ID,
      subdomain: 'muse-p7',
      allowed_email: 'owner@example.com',
      port: 28561,
      name: 'Muse Auto',
      onboarding_platform: 'muse',
      autostart: false,
      start_immediately: false,
      cloudflared_executable: cfExe,
    },
    { channels: manager, boundPort: 55905, fetchImpl: cf.fetchImpl },
  );
  assert.equal(res.channel.kind, 'http_cloudflare');
  assert.equal(res.channel.config.public_url, 'https://muse-p7.example.com');
  assert.equal(res.channel.config.issuer, 'https://demo-team.cloudflareaccess.com');
  assert.equal(res.channel.config.onboarding_platform, 'muse');
  assert.equal(res.channel.config.cf_mode, 'auto');
  assert.equal(res.channel.config.cf_account_id, ACCOUNT_ID);
  assert.equal(res.channel.config.cf_access_app_id, APP_ID);
  const httpCfg = JSON.parse(readFileSync(res.channel.config.http_config_path, 'utf8'));
  assert.equal(httpCfg.audience, AUD_TAG);
  assert.deepEqual(secrets, [TUNNEL_TOKEN]);
  assert.equal(JSON.stringify(res).includes(API_TOKEN), false);
  assert.equal(JSON.stringify(res).includes(TUNNEL_TOKEN), false);

  // Strict security order: Access App -> Allow Policy -> Tunnel -> Ingress -> Token -> DNS
  const mutationPaths = cf.calls.filter(c => c.method !== 'GET').map(c => `${c.method} ${c.path}`);
  assert.deepEqual(mutationPaths, [
    `POST /client/v4/accounts/${ACCOUNT_ID}/access/apps`,
    `POST /client/v4/accounts/${ACCOUNT_ID}/access/apps/${APP_ID}/policies`,
    `POST /client/v4/accounts/${ACCOUNT_ID}/cfd_tunnel`,
    `PUT /client/v4/accounts/${ACCOUNT_ID}/cfd_tunnel/${TUNNEL_ID}/configurations`,
    `POST /client/v4/zones/${ZONE_ID}/dns_records`,
  ]);
  const appCall = cf.calls.find(c => c.method === 'POST' && c.path.endsWith('/access/apps'));
  assert.equal(appCall.body.oauth_configuration.enabled, true);
  assert.deepEqual(appCall.body.oauth_configuration.grant,{session_duration:'336h',access_token_lifetime:'15m'});
  assert.equal(appCall.body.oauth_configuration.dynamic_client_registration.allow_any_on_localhost, false);
  assert.equal(appCall.body.oauth_configuration.dynamic_client_registration.allow_any_on_loopback, false);
  const policyCall = cf.calls.find(c => c.method === 'POST' && c.path.endsWith('/policies'));
  assert.equal(policyCall.body.decision, 'allow');
  assert.deepEqual(policyCall.body.include, [{ email: { email: 'owner@example.com' } }]);
  const kept=await manager.updateChannel(res.channel.channel_id,{name:'new name'});
  assert.equal(kept.config.cf_access_app_id,APP_ID);
  const changed=await manager.updateChannel(res.channel.channel_id,{public_url:'https://changed.example.com'});
  for(const field of ['cf_account_id','cf_access_app_id','cf_initial_redirect_uris'])assert.equal(changed.config[field],undefined);
});

test('provisionCloudflare refuses existing DNS hostname or missing Zero Trust before creating any resource', async t => {
  const { manager, cfExe } = makeManager(t);
  const base = {
    api_token: API_TOKEN,
    account_id: ACCOUNT_ID,
    zone_id: ZONE_ID,
    subdomain: 'taken',
    allowed_email: 'owner@example.com',
    port: 28562,
    name: 'Taken',
    autostart: false,
    start_immediately: false,
    cloudflared_executable: cfExe,
  };
  const cfDns = makeFakeCf({ dnsRecords: [{ id: 'existing', name: 'taken.example.com' }] });
  await assert.rejects(
    provisionCloudflare(base, { channels: manager, boundPort: 55905, fetchImpl: cfDns.fetchImpl }),
    e => e.code === 'HOSTNAME_IN_USE',
  );
  assert.equal(cfDns.calls.some(c => c.method !== 'GET'), false);

  const cfNoZt = makeFakeCf({ authDomain: null });
  await assert.rejects(
    provisionCloudflare(base, { channels: manager, boundPort: 55905, fetchImpl: cfNoZt.fetchImpl }),
    e => e.code === 'ZERO_TRUST_REQUIRED',
  );
  assert.equal(cfNoZt.calls.some(c => c.method !== 'GET'), false);
});

test('provisionCloudflare rolls back Cloudflare resources in reverse order when a later step fails', async t => {
  const cfPol = makeFakeCf({ failStep: 'policy' });
  const m1 = makeManager(t);
  await assert.rejects(
    provisionCloudflare(
      {
        api_token: API_TOKEN, account_id: ACCOUNT_ID, zone_id: ZONE_ID, subdomain: 'rb1',
        allowed_email: 'owner@example.com', port: 28563, name: 'RB1',
        autostart: false, start_immediately: false, cloudflared_executable: m1.cfExe,
      },
      { channels: m1.manager, boundPort: 55905, fetchImpl: cfPol.fetchImpl },
    ),
  );
  assert.ok(cfPol.calls.some(c => c.method === 'DELETE' && c.path.endsWith(`/access/apps/${APP_ID}`)));
  assert.equal(cfPol.calls.some(c => c.path.includes('/cfd_tunnel')), false);

  const cfLocalFail = makeFakeCf();
  const m2 = makeManager(t, { failLocalCreate: true });
  await assert.rejects(
    provisionCloudflare(
      {
        api_token: API_TOKEN, account_id: ACCOUNT_ID, zone_id: ZONE_ID, subdomain: 'rb2',
        allowed_email: 'owner@example.com', port: 28564, name: 'RB2',
        autostart: false, start_immediately: false, cloudflared_executable: m2.cfExe,
      },
      { channels: m2.manager, boundPort: 55905, fetchImpl: cfLocalFail.fetchImpl },
    ),
  );
  const deletes = cfLocalFail.calls.filter(c => c.method === 'DELETE').map(c => c.path);
  assert.deepEqual(deletes, [
    `/client/v4/zones/${ZONE_ID}/dns_records/${DNS_ID}`,
    `/client/v4/accounts/${ACCOUNT_ID}/cfd_tunnel/${TUNNEL_ID}?cascade=true`,
    `/client/v4/accounts/${ACCOUNT_ID}/access/apps/${APP_ID}`,
  ]);
});

test('addCloudflareRedirectUri appends exact HTTPS callback without dropping existing URIs and rejects unsafe URIs', async () => {
  const cf = makeFakeCf({ appAllowedUris: ['https://keep.example/cb'], apps: [{ id: APP_ID, domain: 'muse.example.com' }] });
  const out = await addCloudflareRedirectUri(
    { api_token: API_TOKEN, account_id: ACCOUNT_ID, app_id: APP_ID, redirect_uri: 'https://muse.ai/oauth/callback' },
    cf.fetchImpl,
  );
  assert.deepEqual(out.allowed_uris, ['https://keep.example/cb', 'https://muse.ai/oauth/callback']);
  const byHost = await addCloudflareRedirectUri(
    { api_token: API_TOKEN, hostname: 'muse.example.com', redirect_uri: 'https://chatgpt.com/oauth/cb' },
    cf.fetchImpl,
  );
  assert.deepEqual(byHost.allowed_uris, ['https://keep.example/cb', 'https://muse.ai/oauth/callback', 'https://chatgpt.com/oauth/cb']);
  for (const unsafe of [
    'http://muse.ai/oauth/callback',
    'https://localhost/cb',
    'https://127.0.0.1/cb',
    'https://muse.ai/*',
    'https://user:pass@muse.ai/cb',
  ]) {
    await assert.rejects(
      addCloudflareRedirectUri({ api_token: API_TOKEN, account_id: ACCOUNT_ID, app_id: APP_ID, redirect_uri: unsafe }, cf.fetchImpl),
    );
  }
});

test('provisionCloudflare falls back to PUT for Managed OAuth when POST rejects oauth_configuration', async t => {
  const cf = makeFakeCf({ oauthOnCreate: false });
  const { manager, cfExe } = makeManager(t);
  const res = await provisionCloudflare(
    {
      api_token: API_TOKEN, account_id: ACCOUNT_ID, zone_id: ZONE_ID, subdomain: 'fallback',
      allowed_email: 'owner@example.com', port: 28565, name: 'Fallback',grant_days:7,
      autostart: false, start_immediately: false, cloudflared_executable: cfExe,
    },
    { channels: manager, boundPort: 55905, fetchImpl: cf.fetchImpl },
  );
  assert.equal(res.cloudflare.hostname, 'fallback.example.com');
  const putCall = cf.calls.find(c => c.method === 'PUT' && c.path.endsWith(`/access/apps/${APP_ID}`));
  assert.deepEqual(putCall.body.oauth_configuration.grant,{session_duration:'168h',access_token_lifetime:'15m'});
  assert.ok(putCall);
  assert.equal('id' in putCall.body, false);
  assert.equal('aud' in putCall.body, false);
});

test('CloudflareTokenStore verifies, caches, uses saved token across calls, detects expiry, and deletes cleanly', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'union-cf-tok-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let stored = null;
  let updatedAt = null;
  let nowMs = 1_700_000_000_000;
  let expired = false;
  let verifyHits = 0;

  const baseCf = makeFakeCf({ apps: [{ id: APP_ID, domain: 'saved.example.com' }] });
  const fetchImpl = async (url, init) => {
    const u = new URL(String(url));
    if (u.pathname === '/client/v4/user/tokens/verify') {
      verifyHits++;
      if (expired) return cfJson({ id: 'tok-1', status: 'expired' }, 200);
    }
    if (expired) return cfJson(null, 401);
    return baseCf.fetchImpl(url, init);
  };

  const store = new CloudflareTokenStore({
    targetPath: path.join(root, 'dashboard', 'cloudflare-api-key.dpapi'),
    allowedRoot: root,
    fetchImpl,
    now: () => nowMs,
    getStatus: () => stored ? { configured: true, updated_at: updatedAt } : { configured: false, updated_at: null },
    readSecret: async () => stored,
    writeSecret: async ({ secret }) => { stored = secret; updatedAt = nowMs; return { written: true, updated_at: updatedAt }; },
    deleteSecret: () => { const had = stored !== null; stored = null; updatedAt = null; return had; },
  });

  // Missing initially -> operations without api_token fail with CF_TOKEN_MISSING
  assert.equal((await store.getStatus({ verify: true })).status, 'missing');
  await assert.rejects(inspectCloudflare({}, fetchImpl, store), e => e.code === 'CF_TOKEN_MISSING');

  // Save token -> verifies and caches valid status, never exposes raw token
  const saved = await store.saveToken(API_TOKEN);
  assert.equal(saved.configured, true);
  assert.equal(saved.status, 'valid');
  assert.equal(saved.expires_on, '2099-01-01T00:00:00Z');
  assert.equal(JSON.stringify(saved).includes(API_TOKEN), false);
  assert.equal(verifyHits, 1);

  // Within cache TTL -> does not hit Cloudflare verify again unless force=true
  assert.equal((await store.getStatus({ verify: true })).status, 'valid');
  assert.equal(verifyHits, 1);
  assert.equal((await store.getStatus({ verify: true, force: true })).status, 'valid');
  assert.equal(verifyHits, 2);

  // Saved token powers inspect + redirect-uri with omitted api_token
  const inspected = await inspectCloudflare({}, fetchImpl, store);
  assert.equal(inspected.zones[0].name, 'example.com');
  const redir = await addCloudflareRedirectUri(
    { hostname: 'saved.example.com', redirect_uri: 'https://muse.ai/cb' },
    fetchImpl,
    store,
  );
  assert.ok(redir.allowed_uris.includes('https://muse.ai/cb'));
  const personal = 'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-000000000000000000000001';
  const addGemini = () => addCloudflareRedirectUri({ hostname: 'saved.example.com', redirect_uri: personal }, fetchImpl, store);
  const expected = [...redir.allowed_uris, personal];
  assert.deepEqual((await addGemini()).allowed_uris, expected);
  const beforeRetry = baseCf.calls.length;
  assert.deepEqual((await addGemini()).allowed_uris, expected);
  assert.ok(baseCf.calls.slice(beforeRetry).every(c => c.method === 'GET'));
  // Upstream 401 marks store expired and surfaces CF_TOKEN_EXPIRED
  expired = true;
  await assert.rejects(
    addCloudflareRedirectUri({ account_id: ACCOUNT_ID, app_id: APP_ID, redirect_uri: 'https://muse.ai/cb2' }, fetchImpl, store),
    e => e.code === 'CF_TOKEN_EXPIRED',
  );
  assert.equal((await store.getStatus({ verify: true })).status, 'expired');

  // Direct expiry check detects past expires_on timestamp
  const pastCheck = await verifyCloudflareToken(
    API_TOKEN,
    async () => cfJson({ id: 'tok-2', status: 'active', expires_on: '2020-01-01T00:00:00Z' }),
    () => nowMs,
  );
  assert.equal(pastCheck.status, 'expired');

  // Delete clears token and status
  const del = store.deleteToken();
  assert.equal(del.deleted, true);
  assert.equal(del.configured, false);
  assert.equal((await store.getStatus({ verify: true })).status, 'missing');
});

test('Windows DPAPI secret write, read, and delete round-trip', { skip: process.platform !== 'win32' }, async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'union-dpapi-rt-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'dashboard', 'cloudflare-api-key.dpapi');
  assert.equal(await readDpapiSecret({ targetPath: file, allowedRoot: root }), null);
  await writeDpapiSecret({ targetPath: file, allowedRoot: root, secret: API_TOKEN });
  assert.notEqual(readFileSync(file, 'utf8').includes(API_TOKEN), true);
  const decrypted = await readDpapiSecret({ targetPath: file, allowedRoot: root });
  assert.equal(decrypted, API_TOKEN);
  assert.equal(deleteDpapiSecret({ targetPath: file, allowedRoot: root }), true);
  assert.equal(deleteDpapiSecret({ targetPath: file, allowedRoot: root }), false);
  assert.equal(await readDpapiSecret({ targetPath: file, allowedRoot: root }), null);
  await assert.rejects(
    readDpapiSecret({ targetPath: path.join(root, '..', 'outside.dpapi'), allowedRoot: root }),
    e => e.code === 'INVALID_PATH',
  );
});
