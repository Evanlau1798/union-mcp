import type { IncomingMessage, ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import * as z from 'zod/v4';
import { UnionError } from './errors.js';
import { readJsonBody, sendJson } from './dashboard-http.js';
import type { DashboardAuthManager, DashboardSession } from './dashboard-auth.js';
import type { DashboardChannelManager } from './dashboard-channels.js';
import { SLUG_PATTERN } from './dashboard-channel-contracts.js';
import type { TelemetryStore } from './telemetry-store.js';
import { validTunnelCredential } from './tunnel-credential.js';

const CF_API = 'https://api.cloudflare.com/client/v4';
const CF_TIMEOUT_MS = 15_000;
const HEX32 = /^[0-9a-f]{32}$/i;
const APP_UUID = /^[0-9a-f-]{8,64}$/i;
const SUBDOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TEAM_DOMAIN = /^[a-z0-9-]+\.cloudflareaccess\.com$/i;

export const CLOUDFLARE_TOKEN_TEMPLATE_URL =
  'https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=' +
  encodeURIComponent(JSON.stringify([
    { key: 'argotunnel', type: 'edit' },
    { key: 'access', type: 'edit' },
    { key: 'access_acct', type: 'read' },
    { key: 'zone', type: 'read' },
    { key: 'dns', type: 'edit' },
  ])) +
  '&accountId=*&zoneId=all&name=Union%20MCP%20Setup';

const cfTokenSchema = z.string().trim().min(10).max(512).refine(
  v => !/[\s\x00-\x1f\x7f"'`$]/.test(v),
  'Invalid Cloudflare API token format.',
);

const inspectSchema = z.object({ api_token: cfTokenSchema }).strict();

const provisionSchema = z.object({
  api_token: cfTokenSchema,
  account_id: z.string().regex(HEX32),
  zone_id: z.string().regex(HEX32),
  subdomain: z.string().trim().toLowerCase().regex(SUBDOMAIN),
  allowed_email: z.email().max(320),
  port: z.number().int().min(1024).max(65535),
  name: z.string().trim().min(1).max(80).regex(/^[^\x00-\x1f\x7f]+$/),
  slug: z.string().regex(SLUG_PATTERN).optional(),
  autostart: z.boolean().default(true),
  start_immediately: z.boolean().default(true),
  onboarding_platform: z.enum(['chatgpt', 'muse', 'grok', 'gemini', 'other']).optional(),
  cloudflared_executable: z.string().min(1).max(1024).optional(),
}).strict();

function validRedirectUri(raw: string) {
  if (raw.includes('*')) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password || u.hash) return false;
    const h = u.hostname.toLowerCase();
    if (!h || h === 'localhost' || h.endsWith('.localhost') || isIP(h)) return false;
    return true;
  } catch {
    return false;
  }
}

const redirectUriSchema = z.object({
  api_token: cfTokenSchema,
  account_id: z.string().regex(HEX32).optional(),
  app_id: z.string().regex(APP_UUID).optional(),
  hostname: z.string().trim().toLowerCase().regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/).optional(),
  redirect_uri: z.url().max(512).refine(validRedirectUri, 'Provide an exact HTTPS callback URI without wildcards or localhost.'),
}).strict().refine(v => Boolean((v.account_id && v.app_id) || v.hostname), 'Provide account_id + app_id or hostname.');

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
type CfEnvelope<T> = { success?: boolean; errors?: { code?: number; message?: string }[]; result?: T };

function safeCfError(errors: { code?: number; message?: string }[] | undefined, fallback: string) {
  const msg = errors?.map(e => typeof e.message === 'string' ? e.message.trim() : '').filter(Boolean).join('; ');
  return msg ? msg.slice(0, 220) : fallback;
}

async function cfRequest<T>(
  fetchImpl: FetchLike,
  token: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  endpoint: string,
  body?: unknown,
): Promise<{ status: number; data: CfEnvelope<T> }> {
  const res = await fetchImpl(CF_API + endpoint, {
    method,
    redirect: 'manual',
    signal: AbortSignal.timeout(CF_TIMEOUT_MS),
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({})) as CfEnvelope<T>;
  return { status: res.status, data };
}

async function cfCall<T>(
  fetchImpl: FetchLike,
  token: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  endpoint: string,
  body?: unknown,
): Promise<T> {
  const { status, data } = await cfRequest<T>(fetchImpl, token, method, endpoint, body);
  if (status === 401) throw new UnionError('CF_UNAUTHORIZED', 'Cloudflare API token was rejected.');
  if (status === 403) throw new UnionError('CF_FORBIDDEN', 'Cloudflare API token lacks required permissions: ' + safeCfError(data.errors, 'Forbidden'));
  if (status < 200 || status >= 300 || data.success === false) {
    throw new UnionError('CF_UPSTREAM', safeCfError(data.errors, `Cloudflare API failed (HTTP ${status}).`));
  }
  return data.result as T;
}

async function lookupTeamDomain(fetchImpl: FetchLike, token: string, accountId: string): Promise<string | null> {
  const { status, data } = await cfRequest<{ auth_domain?: string }>(fetchImpl, token, 'GET', `/accounts/${accountId}/access/organizations`);
  if (status === 401) throw new UnionError('CF_UNAUTHORIZED', 'Cloudflare API token was rejected.');
  if (status === 403) throw new UnionError('CF_FORBIDDEN', 'Cloudflare API token lacks Access Organizations read permission.');
  const domain = typeof data.result?.auth_domain === 'string' ? data.result.auth_domain.trim().toLowerCase() : '';
  return TEAM_DOMAIN.test(domain) ? domain : null;
}

export async function inspectCloudflare(raw: unknown, fetchImpl: FetchLike = fetch) {
  const { api_token } = inspectSchema.parse(raw);
  const [accountsRes, zonesRaw, userRes] = await Promise.all([
    cfRequest<{ id: string; name: string }[]>(fetchImpl, api_token, 'GET', '/accounts?per_page=50').catch(() => null),
    cfCall<{ id: string; name: string; status?: string; account?: { id?: string; name?: string } }[]>(fetchImpl, api_token, 'GET', '/zones?status=active&per_page=50'),
    cfRequest<{ email?: string }>(fetchImpl, api_token, 'GET', '/user').catch(() => null),
  ]);
  if (accountsRes?.status === 401) throw new UnionError('CF_UNAUTHORIZED', 'Cloudflare API token was rejected.');
  const accountMap = new Map<string, string>();
  const accountsFromList = accountsRes && accountsRes.status >= 200 && accountsRes.status < 300 && Array.isArray(accountsRes.data.result)
    ? accountsRes.data.result : [];
  for (const a of accountsFromList) {
    if (a?.id && HEX32.test(a.id)) accountMap.set(a.id.toLowerCase(), String(a.name || a.id).slice(0, 120));
  }
  const zones = (Array.isArray(zonesRaw) ? zonesRaw : [])
    .filter(z => HEX32.test(z.id) && typeof z.name === 'string' && z.account?.id && HEX32.test(z.account.id))
    .map(z => {
      const aid = z.account!.id!.toLowerCase();
      if (!accountMap.has(aid)) accountMap.set(aid, String(z.account?.name || aid).slice(0, 120));
      return { id: z.id, name: z.name.toLowerCase(), account_id: aid };
    });
  const accountList = [...accountMap.entries()].slice(0, 10);
  const accounts = await Promise.all(accountList.map(async ([id, name]) => ({
    id,
    name,
    team_domain: await lookupTeamDomain(fetchImpl, api_token, id),
  })));
  const email = typeof userRes?.data?.result?.email === 'string' ? userRes.data.result.email.trim() : '';
  return {
    accounts,
    zones,
    suggested_email: email && z.email().safeParse(email).success ? email : null,
  };
}

function oauthConfig(existing?: Record<string, unknown>, addUri?: string) {
  const prevDcr = (existing?.dynamic_client_registration && typeof existing.dynamic_client_registration === 'object'
    ? existing.dynamic_client_registration : {}) as Record<string, unknown>;
  const prevUris = Array.isArray(prevDcr.allowed_uris)
    ? prevDcr.allowed_uris.filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
    : [];
  const allowed_uris = addUri && !prevUris.includes(addUri) ? [...prevUris, addUri] : prevUris;
  return {
    ...(existing ?? {}),
    enabled: true,
    dynamic_client_registration: {
      ...prevDcr,
      enabled: true,
      allow_any_on_localhost: typeof prevDcr.allow_any_on_localhost === 'boolean' ? prevDcr.allow_any_on_localhost : false,
      allow_any_on_loopback: typeof prevDcr.allow_any_on_loopback === 'boolean' ? prevDcr.allow_any_on_loopback : false,
      allowed_uris,
    },
  };
}

export async function provisionCloudflare(
  raw: unknown,
  deps: {
    channels: DashboardChannelManager;
    store?: TelemetryStore;
    boundPort?: number;
    mutate?: <T>(work: () => Promise<T>) => Promise<T>;
    fetchImpl?: FetchLike;
  },
) {
  const input = provisionSchema.parse(raw);
  const fetchImpl = deps.fetchImpl ?? fetch;
  if (deps.boundPort && input.port === deps.boundPort) {
    throw new UnionError('UNSAFE_PORT', 'Never forward the dashboard port.');
  }

  const exe = input.cloudflared_executable || deps.channels.tunnelClients().cloudflared || undefined;
  if (!exe) {
    throw new UnionError('CLIENT_REQUIRED', 'Install cloudflared before provisioning.');
  }

  const zone = await cfCall<{ id: string; name: string; status?: string; account?: { id?: string } }>(
    fetchImpl, input.api_token, 'GET', `/zones/${input.zone_id}`,
  );
  if (!zone?.name || zone.status !== 'active' || zone.account?.id?.toLowerCase() !== input.account_id.toLowerCase()) {
    throw new UnionError('INVALID_ZONE', 'Selected domain is inactive or does not belong to this account.');
  }

  const hostname = `${input.subdomain}.${zone.name.toLowerCase()}`;
  const publicUrl = `https://${hostname}`;

  const existingChannels = deps.store ? deps.store.listChannels() : [];
  if (existingChannels.some(c => c.kind === 'http_cloudflare' && c.config.public_url === publicUrl)) {
    throw new UnionError('HOST_IN_USE', 'A channel already uses this hostname.');
  }
  if (existingChannels.some(c => c.kind === 'http_cloudflare' && c.config.port === input.port)) {
    throw new UnionError('PORT_CONFLICT', 'Selected local port is already used by another channel.');
  }
  if (input.slug && existingChannels.some(c => c.channel_id === input.slug)) {
    throw new UnionError('SLUG_IN_USE', 'Channel slug is already in use.');
  }

  const teamDomain = await lookupTeamDomain(fetchImpl, input.api_token, input.account_id);
  if (!teamDomain) {
    throw new UnionError('ZERO_TRUST_REQUIRED', 'Enable Cloudflare Zero Trust and configure a team domain first.');
  }

  const dnsExisting = await cfCall<{ id: string; name?: string }[]>(
    fetchImpl, input.api_token, 'GET', `/zones/${input.zone_id}/dns_records?name=${encodeURIComponent(hostname)}`,
  );
  if (Array.isArray(dnsExisting) && dnsExisting.length > 0) {
    throw new UnionError('HOSTNAME_IN_USE', `DNS record already exists for ${hostname}. Choose an unused subdomain.`);
  }

  const appsExisting = await cfCall<{ id: string; domain?: string }[]>(
    fetchImpl, input.api_token, 'GET', `/accounts/${input.account_id}/access/apps?per_page=100`,
  );
  if (Array.isArray(appsExisting) && appsExisting.some(a => typeof a.domain === 'string' && a.domain.toLowerCase() === hostname)) {
    throw new UnionError('ACCESS_APP_EXISTS', `An Access application already exists for ${hostname}. Choose a new subdomain.`);
  }

  let appId: string | undefined;
  let tunnelId: string | undefined;
  let dnsRecordId: string | undefined;

  try {
    // Step 1: Create Access Self-hosted app with Managed OAuth FIRST (never expose unprotected).
    const baseApp = {
      name: `Union MCP (${hostname})`.slice(0, 120),
      domain: hostname,
      type: 'self_hosted',
      session_duration: '24h',
    };
    let appResult: { id?: string; aud?: string };
    const firstTry = await cfRequest<{ id?: string; aud?: string }>(
      fetchImpl, input.api_token, 'POST', `/accounts/${input.account_id}/access/apps`,
      { ...baseApp, oauth_configuration: oauthConfig() },
    );
    if (firstTry.status >= 200 && firstTry.status < 300 && firstTry.data.success !== false && firstTry.data.result?.id) {
      appResult = firstTry.data.result;
    } else if (firstTry.status === 400) {
      appResult = await cfCall<{ id?: string; aud?: string }>(
        fetchImpl, input.api_token, 'POST', `/accounts/${input.account_id}/access/apps`, baseApp,
      );
      if (!appResult?.id) throw new UnionError('CF_UPSTREAM', 'Cloudflare Access app did not return an ID.');
      appId = appResult.id;
      const fetched = await cfCall<Record<string, unknown>>(
        fetchImpl, input.api_token, 'GET', `/accounts/${input.account_id}/access/apps/${appId}`,
      );
      const { created_at: _c, updated_at: _u, ...rest } = fetched;
      await cfCall(
        fetchImpl, input.api_token, 'PUT', `/accounts/${input.account_id}/access/apps/${appId}`,
        { ...rest, oauth_configuration: oauthConfig() },
      );
    } else {
      throw new UnionError('CF_UPSTREAM', safeCfError(firstTry.data.errors, `Failed to create Access app (HTTP ${firstTry.status}).`));
    }
    if (!appResult?.id || typeof appResult.aud !== 'string' || !appResult.aud.trim()) {
      throw new UnionError('CF_UPSTREAM', 'Cloudflare Access app missing ID or AUD tag.');
    }
    appId = appResult.id;
    const aud = appResult.aud.trim();

    // Step 2: Immediately attach Owner-Only Allow policy (zero Bypass/Everyone).
    await cfCall(
      fetchImpl, input.api_token, 'POST', `/accounts/${input.account_id}/access/apps/${appId}/policies`,
      { name: 'Union MCP Owner Allow', decision: 'allow', include: [{ email: { email: input.allowed_email } }] },
    );

    // Step 3: Create remotely-managed Cloudflare Tunnel.
    const tunnelName = `union-mcp-${input.subdomain}`.slice(0, 63);
    const createdTunnel = await cfCall<{ id?: string }>(
      fetchImpl, input.api_token, 'POST', `/accounts/${input.account_id}/cfd_tunnel`,
      { name: tunnelName, config_src: 'cloudflare' },
    );
    if (!createdTunnel?.id) throw new UnionError('CF_UPSTREAM', 'Cloudflare Tunnel creation did not return an ID.');
    tunnelId = createdTunnel.id;

    // Step 4: Configure Tunnel ingress to local loopback port.
    await cfCall(
      fetchImpl, input.api_token, 'PUT', `/accounts/${input.account_id}/cfd_tunnel/${tunnelId}/configurations`,
      { config: { ingress: [{ hostname, service: `http://127.0.0.1:${input.port}` }, { service: 'http_status:404' }] } },
    );

    // Step 5: Retrieve Tunnel runtime token.
    const tunnelToken = await cfCall<string>(
      fetchImpl, input.api_token, 'GET', `/accounts/${input.account_id}/cfd_tunnel/${tunnelId}/token`,
    );
    if (typeof tunnelToken !== 'string' || !validTunnelCredential(tunnelToken)) {
      throw new UnionError('CF_UPSTREAM', 'Cloudflare returned an invalid tunnel token.');
    }

    // Step 6: Create proxied DNS CNAME record.
    const dnsCreated = await cfCall<{ id?: string }>(
      fetchImpl, input.api_token, 'POST', `/zones/${input.zone_id}/dns_records`,
      { type: 'CNAME', name: hostname, content: `${tunnelId}.cfargotunnel.com`, proxied: true, ttl: 1 },
    );
    if (!dnsCreated?.id) throw new UnionError('CF_UPSTREAM', 'Cloudflare DNS CNAME creation failed.');
    dnsRecordId = dnsCreated.id;

    // Step 7: Create & start local Union MCP channel (encrypts only Tunnel Token via DPAPI).
    const create = () => deps.channels.createChannel({
      kind: 'http_cloudflare',
      name: input.name,
      ...(input.slug ? { slug: input.slug } : {}),
      autostart: input.autostart,
      start_immediately: input.start_immediately,
      port: input.port,
      public_url: publicUrl,
      issuer: `https://${teamDomain}`,
      audience: aud,
      allowed_email: input.allowed_email,
      ...(input.onboarding_platform ? { onboarding_platform: input.onboarding_platform } : {}),
      cf_account_id: input.account_id,
      cf_access_app_id: appId,
      cloudflared_executable: exe,
      cloudflare_tunnel_token: tunnelToken,
    });
    const created = await (deps.mutate ? deps.mutate(create) : create());
    return {
      channel: created.channel,
      started: created.started,
      cloudflare: { account_id: input.account_id, app_id: appId, tunnel_id: tunnelId, hostname, team_domain: teamDomain },
    };
  } catch (err) {
    // Best-effort reverse rollback so no orphan or unprotected Cloudflare resource remains.
    if (dnsRecordId) {
      await cfRequest(fetchImpl, input.api_token, 'DELETE', `/zones/${input.zone_id}/dns_records/${dnsRecordId}`).catch(() => {});
    }
    if (tunnelId) {
      await cfRequest(fetchImpl, input.api_token, 'DELETE', `/accounts/${input.account_id}/cfd_tunnel/${tunnelId}?cascade=true`).catch(() => {});
    }
    if (appId) {
      await cfRequest(fetchImpl, input.api_token, 'DELETE', `/accounts/${input.account_id}/access/apps/${appId}`).catch(() => {});
    }
    throw err;
  }
}

export async function addCloudflareRedirectUri(raw: unknown, fetchImpl: FetchLike = fetch) {
  const parsed = redirectUriSchema.parse(raw);
  let accountId = parsed.account_id;
  let appId = parsed.app_id;
  if (!accountId || !appId) {
    const inspected = await inspectCloudflare({ api_token: parsed.api_token }, fetchImpl);
    for (const acc of inspected.accounts) {
      const apps = await cfCall<{ id?: string; domain?: string }[]>(
        fetchImpl, parsed.api_token, 'GET', `/accounts/${acc.id}/access/apps?per_page=100`,
      );
      const found = (Array.isArray(apps) ? apps : []).find(
        a => typeof a.domain === 'string' && a.domain.toLowerCase() === parsed.hostname && typeof a.id === 'string',
      );
      if (found?.id) {
        accountId = acc.id;
        appId = found.id;
        break;
      }
    }
    if (!accountId || !appId) {
      throw new UnionError('CF_NOT_FOUND', 'Could not find a matching Cloudflare Access application for this hostname.');
    }
  }
  const current = await cfCall<Record<string, unknown>>(
    fetchImpl, parsed.api_token, 'GET', `/accounts/${accountId}/access/apps/${appId}`,
  );
  const existingOauth = (current.oauth_configuration && typeof current.oauth_configuration === 'object'
    ? current.oauth_configuration : undefined) as Record<string, unknown> | undefined;
  const nextOauth = oauthConfig(existingOauth, parsed.redirect_uri);
  const { created_at: _c, updated_at: _u, ...rest } = current;
  await cfCall(
    fetchImpl, parsed.api_token, 'PUT', `/accounts/${accountId}/access/apps/${appId}`,
    { ...rest, oauth_configuration: nextOauth },
  );
  return { app_id: appId, allowed_uris: nextOauth.dynamic_client_registration.allowed_uris };
}

const CF_STATUS: Record<string, number> = {
  CF_UNAUTHORIZED: 401,
  CF_FORBIDDEN: 403,
  HOSTNAME_IN_USE: 409,
  ACCESS_APP_EXISTS: 409,
  HOST_IN_USE: 409,
  PORT_CONFLICT: 409,
  SLUG_IN_USE: 409,
  ZERO_TRUST_REQUIRED: 412,
  CLIENT_REQUIRED: 412,
  INVALID_ZONE: 400,
  UNSAFE_PORT: 400,
  CF_NOT_FOUND: 404,
  CF_UPSTREAM: 502,
};

export async function serveCloudflare(
  pathname: string,
  req: IncomingMessage,
  res: ServerResponse,
  auth: DashboardAuthManager,
  session: DashboardSession,
  store: TelemetryStore,
  channels: DashboardChannelManager,
  mutate: <T>(work: () => Promise<T>) => Promise<T>,
  boundPort: number,
  local: boolean,
  afterMutate: () => void,
) {
  if (!auth.isActive(session)) {
    sendJson(res, 401, { code: 'UNAUTHORIZED', message: 'Authentication required.' });
    return;
  }
  if (!local) {
    sendJson(res, 403, { code: 'LOCAL_ONLY', message: 'Cloudflare auto-setup is only available on the host computer.' });
    return;
  }
  try {
    const body = await readJsonBody(req);
    if (pathname === '/api/cloudflare/inspect') {
      sendJson(res, 200, await inspectCloudflare(body));
      return;
    }
    if (pathname === '/api/cloudflare/provision') {
      const out = await provisionCloudflare(body, { channels, store, boundPort, mutate });
      afterMutate();
      sendJson(res, 201, out);
      return;
    }
    if (pathname === '/api/cloudflare/redirect-uri') {
      sendJson(res, 200, await addCloudflareRedirectUri(body));
      return;
    }
    sendJson(res, 404, { code: 'NOT_FOUND', message: 'Unknown Cloudflare route.' });
  } catch (err) {
    if (err instanceof UnionError && Object.hasOwn(CF_STATUS, err.code)) {
      sendJson(res, CF_STATUS[err.code]!, { code: err.code, message: err.message });
      return;
    }
    throw err;
  }
}
