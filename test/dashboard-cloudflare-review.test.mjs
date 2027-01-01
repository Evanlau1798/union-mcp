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
        if (['cleanup403','cleanup500','cleanupnetwork'].includes(mode)) return cfJson({id:APP_ID,aud:''});
        if (mode === 'missing_aud') return cfJson({ id: APP_ID, aud: '' });
        return cfJson({ id: APP_ID, aud: AUD_TAG });
      }
      if (method === 'DELETE' && ['cleanup403','cleanup500'].includes(mode)) return cfJson(null,mode==='cleanup403'?403:500);
      if (method === 'DELETE' && mode === 'cleanupnetwork') throw Error('request failed');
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

  for (const mode of ['cleanup403','cleanup500','cleanupnetwork']) {
    await assert.rejects(provisionCloudflare({...base,api_token:API_TOKEN},{channels:manager,store,boundPort:55905,fetchImpl:makeFetch(mode).fetchImpl}),e=>{
      assert.match(e.message,/missing ID or AUD/); assert.match(e.message,/before retrying/);
      assert.equal(e.details.cleanup[0].resource,'access_app');
      assert.equal(e.details.cleanup[0].status,mode==='cleanup403'?403:mode==='cleanup500'?500:null); return true;
    });
  }

  // 3. start_immediately service failure keeps both Cloudflare resources and local channel intact (started: false)
  const startFail = makeFetch('ok');
  const res = await provisionCloudflare(
    { ...base, api_token: API_TOKEN },
    { channels: manager, store, boundPort: 55905, fetchImpl: startFail.fetchImpl },
  );
  assert.equal(res.started, false);
  assert.deepEqual(store.getChannel(res.channel.channel_id).config.cf_initial_redirect_uris, res.cloudflare.preconfigured_redirect_uris);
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
  assert.equal(fromChannel.suggested_email, null); // Legacy channel without verified account ownership.
});

test('provisionCloudflare only pre-registers ChatGPT callbacks; Gemini uses its exact personal callback', async t => {
  assert.deepEqual(platformDefaultRedirectUris('chatgpt'), [
    'https://chatgpt.com/connector_platform_oauth_redirect',
    'https://chatgpt.com/connector/oauth/*',
  ]);
  assert.deepEqual(platformDefaultRedirectUris('muse'), []);

  const { manager, store, cfExe } = makeManager(t);
  const postedOauth = [];
  let rejectWildcard = false, createdDomain;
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
      if (body?.oauth_configuration) {
        assert.equal(body.oauth_configuration.enabled, true);
        assert.equal(body.oauth_configuration.dynamic_client_registration.enabled, true);
        assert.equal(body.oauth_configuration.dynamic_client_registration.allow_any_on_localhost, false);
        assert.equal(body.oauth_configuration.dynamic_client_registration.allow_any_on_loopback, false);
        postedOauth.push(uris);
      }
      createdDomain=body.domain;
      return cfJson({ id: APP_ID, aud: AUD_TAG, domain: body.domain, name: body.name, type: 'self_hosted' });
    }
    if (method === 'GET' && u.pathname.endsWith(`/access/apps/${APP_ID}`)) {
      return cfJson({ id: APP_ID, aud: AUD_TAG, name: 'Union MCP', domain: createdDomain, type: 'self_hosted' });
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

  const base = {
    api_token: API_TOKEN, account_id: ACCOUNT_ID, zone_id: ZONE_ID,
    allowed_email: 'owner@example.com', autostart: false, start_immediately: false, cloudflared_executable: cfExe,
  };
  const provision = (subdomain, port, name, onboarding_platform) => provisionCloudflare(
    { ...base, subdomain, port, name, onboarding_platform }, { channels: manager, store, boundPort: 55905, fetchImpl: makeFetch() });
  await provision('union-mcp-chatgpt', 28581, 'ChatGPT CF', 'chatgpt');
  assert.deepEqual(postedOauth.at(-1), [
    'https://chatgpt.com/connector_platform_oauth_redirect',
    'https://chatgpt.com/connector/oauth/*',
  ]);

  rejectWildcard = true;
  await provision('union-mcp-chatgpt-2', 28591, 'ChatGPT CF 2', 'chatgpt');
  assert.deepEqual(postedOauth.at(-1), ['https://chatgpt.com/connector_platform_oauth_redirect']);

  const gemini = await provision('union-mcp-gemini', 28601, 'Gemini CF', 'gemini');
  assert.deepEqual(postedOauth.at(-1), []);
  assert.deepEqual(gemini.cloudflare.preconfigured_redirect_uris, []);
  assert.deepEqual(gemini.channel.config.cf_initial_redirect_uris, []);
  assert.deepEqual(platformDefaultRedirectUris('gemini'), []);
});

test('UX60 scopes suggested email and partial Organization permissions to the selected account', async () => {
  const B='b'.repeat(32), A='a'.repeat(32);
  const mock=async url=>{
    const p=new URL(url).pathname;
    if(p.endsWith('/accounts'))return cfJson([{id:A,name:"one@example.com's Account"},{id:B,name:'Org B'}]);
    if(p.endsWith('/zones'))return cfJson([]);
    if(p.endsWith('/user'))return cfJson({email:'not-trusted@example.com'},403);
    if(p.includes('/'+A+'/'))return cfJson({auth_domain:'one.cloudflareaccess.com'});
    if(p.includes('/'+B+'/'))return cfJson(null,403);
    throw Error('unexpected');
  };
  const r=await inspectCloudflare({api_token:API_TOKEN},mock,undefined,{listChannels:()=>[
    {kind:'http_cloudflare',config:{cf_account_id:A,allowed_email:'one@example.com'}},
    {kind:'http_cloudflare',config:{allowed_email:'never@example.com'}}]});
  assert.equal(r.suggested_email,null);
  assert.equal(r.accounts[0].suggested_email,'one@example.com');
  assert.equal(r.accounts[1].suggested_email,null);
  assert.equal(r.accounts[1].organization_status,'forbidden');
});

test('UX60 compensation retains sanitized upstream and local-save causes when deletion also fails',async t=>{
  const {manager,store,cfExe}=makeManager(t);
  let stage='remote';
  const marker='raw error https://example.test/?token=DO_NOT_DISCLOSE';
  const mock=async(url,init={})=>{
    const p=new URL(url).pathname,m=init.method||'GET';
    if(m==='GET'&&p==='/client/v4/zones/'+ZONE_ID)return cfJson({id:ZONE_ID,name:'example.com',status:'active',account:{id:ACCOUNT_ID}});
    if(m==='GET'&&p.endsWith('/access/organizations'))return cfJson({auth_domain:'team.cloudflareaccess.com'});
    if(m==='GET'&&(p.endsWith('/dns_records')||p.endsWith('/access/apps')))return cfJson([]);
    if(m==='POST'&&p.endsWith('/access/apps'))return cfJson({id:APP_ID,aud:AUD_TAG});
    if(m==='POST'&&p.endsWith('/policies')){if(stage==='remote')throw Error(marker);return cfJson({id:'pol-1'});}
    if(m==='POST'&&p.endsWith('/cfd_tunnel'))return cfJson({id:TUNNEL_ID});
    if(m==='PUT'&&p.endsWith('/configurations'))return cfJson({});
    if(m==='GET'&&p.endsWith('/token'))return cfJson(TUNNEL_TOKEN);
    if(m==='POST'&&p.endsWith('/dns_records'))return cfJson({id:DNS_ID});
    if(m==='DELETE')return cfJson(null,403);
    throw Error('unexpected fixture call');
  };
  const input={api_token:API_TOKEN,account_id:ACCOUNT_ID,zone_id:ZONE_ID,subdomain:'cause-check',
    allowed_email:'owner@example.com',port:28571,name:'Cause Check',autostart:false,start_immediately:false,cloudflared_executable:cfExe};
  const cause=async expected=>assert.rejects(provisionCloudflare(input,{channels:manager,store,boundPort:55905,fetchImpl:mock,
     mutate:async()=>{throw Error(marker);}}),e=>{
      assert.equal(e.code,'CF_CLEANUP_INCOMPLETE');assert.equal(e.details.original_stage,expected);
      assert.equal(e.details.original_type,expected==='access_policy'?'request_failed':'local_save_failed');
      assert.match(e.message,expected==='access_policy'?/Access policy/i:/local channel/i);
      assert.ok(e.details.cleanup.every(c=>c.status===403&&!c.removed));
      assert.doesNotMatch(JSON.stringify({message:e.message,details:e.details}),/DO_NOT_DISCLOSE|https:\/\/example.test/);return true;
  });
  await cause('access_policy');stage='local';await cause('local_channel');
});

test('UX60 Cloudflare direct HTTP and transport failures never surface upstream error text',async()=>{
  const {cfCall}=await import('../dist/dashboard-cloudflare-token.js');
  const marker='synthetic credential CF_CANARY_R3 https://secret.invalid/a?token=CF_CANARY_R3';
  const safe=e=>{
    assert.doesNotMatch(JSON.stringify({message:e.message,details:e.details}),/CF_CANARY_R3|https:\/\/secret.invalid/);
    return true;
  };
  for(const status of [401,403,500,200]){
    const response=()=>new Response(JSON.stringify({success:false,errors:[null,{code:10001,message:marker},{code:marker,message:marker}],result:null}),{status});
    await assert.rejects(cfCall(async()=>response(),API_TOKEN,'GET','/zones'),e=>{
      safe(e);assert.equal(e.code,status===401?'CF_UNAUTHORIZED':status===403?'CF_FORBIDDEN':'CF_UPSTREAM');
      assert.match(e.message,new RegExp('HTTP '+status));assert.equal(e.details.http_status,status);return true;
    });
  }
  for(const error of [new Error(marker),new (await import('../dist/errors.js')).UnionError('CF_UPSTREAM',marker,{unsafe:marker})]){
    await assert.rejects(cfCall(async()=>{throw error},API_TOKEN,'GET','/zones'),e=>safe(e)&&e.code==='CF_UPSTREAM'&&e.details.cf_reason==='request_failed');
  }
});

test('UX60 Cloudflare compensated and non-compensated typed failures retain safe stage, HTTP and cleanup facts',async t=>{
  const {manager,store,cfExe}=makeManager(t);
  const marker='CF_CANARY_R3 https://secret.invalid/v1?key=CF_CANARY_R3';
  const fail=status=>new Response(JSON.stringify({success:false,errors:[{code:10001,message:marker},{code:marker,message:marker}],result:null}),{status});
  const input={api_token:API_TOKEN,account_id:ACCOUNT_ID,zone_id:ZONE_ID,subdomain:'cause-safe',
    allowed_email:'owner@example.com',port:28571,name:'Cause Safe',autostart:false,start_immediately:false,cloudflared_executable:cfExe};
  const combinations=[];
  for(const origin of [403,500])for(const cleanup of [403,500,'network',200,null])combinations.push([origin,cleanup]);
  for(const [origin,cleanup] of combinations){
    const mock=async(url,init={})=>{
      const p=new URL(url).pathname,m=init.method||'GET';
      if(m==='GET'&&p==='/client/v4/zones/'+ZONE_ID)return cfJson({id:ZONE_ID,name:'example.com',status:'active',account:{id:ACCOUNT_ID}});
      if(m==='GET'&&p.endsWith('/access/organizations'))return cfJson({auth_domain:'team.cloudflareaccess.com'});
      if(m==='GET'&&(p.endsWith('/dns_records')||p.endsWith('/access/apps')))return cfJson([]);
      if(m==='POST'&&p.endsWith('/access/apps'))return cleanup===null?fail(origin):cfJson({id:APP_ID,aud:AUD_TAG});
      if(m==='POST'&&p.endsWith('/policies'))return fail(origin);
      if(m==='DELETE'){if(cleanup==='network')throw Error(marker);return cleanup===200?cfJson({id:APP_ID}):fail(cleanup);}
      throw Error('unexpected fixture call');
    };
    await assert.rejects(provisionCloudflare(input,{channels:manager,store,boundPort:55905,fetchImpl:mock}),e=>{
      assert.doesNotMatch(JSON.stringify({message:e.message,details:e.details}),/CF_CANARY_R3|https:\/\/secret.invalid/);
      const orig=origin===403?'CF_FORBIDDEN':'CF_UPSTREAM';
      assert.equal(e.details.original_stage,cleanup===null?'access_app':'access_policy');
      assert.equal(e.details.original_http_status,origin);
      assert.equal(e.details.original_code,orig);
      assert.equal(e.details.original_type,'reported_error');
      assert.match(e.message,new RegExp('HTTP '+origin));
      if(cleanup===null&&origin===500){
        assert.equal(e.code,'CF_CLEANUP_INCOMPLETE');assert.equal(e.details.cleanup[0].unknown,true);
      }else if(cleanup===200||cleanup===null)assert.equal(e.code,orig);
      else {assert.equal(e.code,'CF_CLEANUP_INCOMPLETE');assert.deepEqual(e.details.cleanup,[{resource:'access_app',id:APP_ID,status:cleanup==='network'?null:cleanup,removed:false}]);}
      return true;
    });
  }
  const {compensateCloudflare}=await import('../dist/dashboard-cloudflare-cleanup.js');
  const {UnionError}=await import('../dist/errors.js');
  for(const cleanup of [403,200])await assert.rejects(compensateCloudflare(async()=>cleanup===200?cfJson({id:APP_ID}):fail(cleanup),API_TOKEN,new UnionError('INVALID_CONFIG',marker,{unsafe:marker}),'local_channel',[{kind:'access_app',id:APP_ID,route:'/fake'}]),e=>{
    assert.doesNotMatch(JSON.stringify({message:e.message,details:e.details}),/CF_CANARY_R3|https:\/\/secret.invalid/);
    assert.equal(e.details.original_code,'INVALID_CONFIG');assert.equal(e.details.original_stage,'local_channel');return true;
  });
});

test('UX60 controller JSON error envelope exposes actual HTTP status, never raw upstream response text',async t=>{
  const {serveCloudflare}=await import('../dist/dashboard-cloudflare.js');
  const {Readable}=await import('node:stream');
  t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify({success:false,
    errors:[{code:10013,message:'synthetic CF_CANARY_R3 https://secret.invalid/?secret=CF_CANARY_R3'}],result:null}),{status:503}));
  const req=Readable.from([Buffer.from(JSON.stringify({api_token:API_TOKEN}))]);req.method='POST';
  const result={};
  await serveCloudflare(new URL('http://127.0.0.1/api/cloudflare/inspect'),req,
    {writeHead:status=>{result.status=status},end:body=>{result.body=JSON.parse(body)}},
    {isActive:()=>true},{},undefined,undefined,undefined,undefined,55905,true,()=>{});
  assert.equal(result.status,502);
  assert.equal(result.body.code,'CF_UPSTREAM');
  assert.deepEqual(result.body.details,{http_status:503,cf_error_codes:[10013]});
  assert.doesNotMatch(JSON.stringify(result),/CF_CANARY_R3|https:\/\/secret.invalid/);
});
