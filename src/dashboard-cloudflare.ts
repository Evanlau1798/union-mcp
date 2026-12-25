import type { IncomingMessage, ServerResponse } from 'node:http';
import * as z from 'zod/v4';
import { UnionError } from './errors.js';
import { readJsonBody, sendJson } from './dashboard-http.js';
import type { DashboardAuthManager, DashboardSession } from './dashboard-auth.js';
import type { DashboardChannelManager } from './dashboard-channels.js';
import { SLUG_PATTERN } from './dashboard-channel-contracts.js';
import type { TelemetryStore } from './telemetry-store.js';
import { validTunnelCredential } from './tunnel-credential.js';
import {
  cfCall,
  cfRequest,
  cfTokenSchema,
  inferSuggestedEmail,
  oauthConfig,
  platformDefaultRedirectUris,
  safeCfError,
  sanitizeAppForPut,
  validRedirectUri,
  type CloudflareTokenStore,
  type FetchLike,
} from './dashboard-cloudflare-token.js';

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
    { key: 'user_details', type: 'read' },
  ])) +
  '&accountId=*&zoneId=all&name=Union%20MCP%20Setup';

const inspectSchema = z.object({ api_token: cfTokenSchema.optional() }).strict();
const saveTokenSchema = z.object({ api_token: cfTokenSchema }).strict();

const provisionSchema = z.object({
  api_token: cfTokenSchema.optional(),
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

const redirectUriSchema = z.object({
  api_token: cfTokenSchema.optional(),
  account_id: z.string().regex(HEX32).optional(),
  app_id: z.string().regex(APP_UUID).optional(),
  hostname: z.string().trim().toLowerCase().regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/).optional(),
  redirect_uri: z.url().max(512).refine(validRedirectUri, 'Provide an exact HTTPS callback URI without wildcards or localhost.'),
}).strict().refine(v => Boolean((v.account_id && v.app_id) || v.hostname), 'Provide account_id + app_id or hostname.');

async function withResolvedToken<T>(
  explicitToken: string | undefined,
  tokenStore: CloudflareTokenStore | undefined,
  work: (token: string) => Promise<T>,
): Promise<T> {
  let token: string;
  let fromSaved = false;
  if (explicitToken) {
    token = explicitToken;
  } else if (tokenStore) {
    const resolved = await tokenStore.resolveToken();
    token = resolved.token;
    fromSaved = resolved.fromSaved;
  } else {
    throw new UnionError('CF_TOKEN_MISSING', 'Cloudflare API token is required.');
  }
  try {
    return await work(token);
  } catch (err) {
    if (fromSaved && err instanceof UnionError && err.code === 'CF_UNAUTHORIZED') {
      tokenStore?.markExpired();
      throw new UnionError('CF_TOKEN_EXPIRED', 'Saved Cloudflare API token has expired or been revoked.');
    }
    if (fromSaved && err instanceof UnionError && err.code === 'CF_FORBIDDEN') {
      tokenStore?.markForbidden();
    }
    throw err;
  }
}

async function lookupTeamDomain(fetchImpl: FetchLike, token: string, accountId: string): Promise<string | null> {
  const { status, data } = await cfRequest<{ auth_domain?: string }>(fetchImpl, token, 'GET', `/accounts/${accountId}/access/organizations`);
  if (status === 401) throw new UnionError('CF_UNAUTHORIZED', 'Cloudflare API token was rejected.');
  if (status === 403) throw new UnionError('CF_FORBIDDEN', 'Cloudflare API token lacks Access Organizations read permission.');
  const domain = typeof data.result?.auth_domain === 'string' ? data.result.auth_domain.trim().toLowerCase() : '';
  return TEAM_DOMAIN.test(domain) ? domain : null;
}

export async function inspectCloudflare(
  raw: unknown,
  fetchImpl: FetchLike = fetch,
  tokenStore?: CloudflareTokenStore,
  store?: TelemetryStore,
) {
  const { api_token } = inspectSchema.parse(raw ?? {});
  return await withResolvedToken(api_token, tokenStore, async token => {
    const [accountsRes, zonesRaw, userRes] = await Promise.all([
      cfRequest<{ id: string; name: string }[]>(fetchImpl, token, 'GET', '/accounts?per_page=50').catch(() => null),
      cfCall<{ id: string; name: string; status?: string; account?: { id?: string; name?: string } }[]>(fetchImpl, token, 'GET', '/zones?status=active&per_page=50'),
      cfRequest<{ email?: string }>(fetchImpl, token, 'GET', '/user').catch(() => null),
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
      team_domain: await lookupTeamDomain(fetchImpl, token, id),
    })));
    const existingEmails = store
      ? store.listChannels().filter(c => c.kind === 'http_cloudflare').map(c => c.config.allowed_email)
      : [];
    return {
      accounts,
      zones,
      suggested_email: inferSuggestedEmail(userRes?.data?.result?.email, accounts, existingEmails),
    };
  });
}

export async function provisionCloudflare(
  raw: unknown,
  deps: {
    channels: DashboardChannelManager;
    store?: TelemetryStore;
    boundPort?: number;
    mutate?: <T>(work: () => Promise<T>) => Promise<T>;
    fetchImpl?: FetchLike;
    tokenStore?: CloudflareTokenStore;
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

  return await withResolvedToken(input.api_token, deps.tokenStore, async token => {
    const zone = await cfCall<{ id: string; name: string; status?: string; account?: { id?: string } }>(
      fetchImpl, token, 'GET', `/zones/${input.zone_id}`,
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

    const teamDomain = await lookupTeamDomain(fetchImpl, token, input.account_id);
    if (!teamDomain) {
      throw new UnionError('ZERO_TRUST_REQUIRED', 'Enable Cloudflare Zero Trust and configure a team domain first.');
    }

    const dnsExisting = await cfCall<{ id: string; name?: string }[]>(
      fetchImpl, token, 'GET', `/zones/${input.zone_id}/dns_records?name=${encodeURIComponent(hostname)}`,
    );
    if (Array.isArray(dnsExisting) && dnsExisting.length > 0) {
      throw new UnionError('HOSTNAME_IN_USE', `DNS record already exists for ${hostname}. Choose an unused subdomain.`);
    }

    const appsExisting = await cfCall<{ id: string; domain?: string }[]>(
      fetchImpl, token, 'GET', `/accounts/${input.account_id}/access/apps?per_page=100`,
    );
    if (Array.isArray(appsExisting) && appsExisting.some(a => typeof a.domain === 'string' && a.domain.toLowerCase() === hostname)) {
      throw new UnionError('ACCESS_APP_EXISTS', `An Access application already exists for ${hostname}. Choose a new subdomain.`);
    }

    let appId: string | undefined;
    let tunnelId: string | undefined;
    let dnsRecordId: string | undefined;
    let created: Awaited<ReturnType<DashboardChannelManager['createChannel']>>;
    let appliedUris: string[] = [];

    try {
      const initialUris = platformDefaultRedirectUris(input.onboarding_platform);
      appliedUris = initialUris;
      const baseApp = {
        name: `Union MCP (${hostname})`.slice(0, 120),
        domain: hostname,
        type: 'self_hosted',
        session_duration: '24h',
      };
      let appResult: { id?: string; aud?: string };
      const firstTry = await cfRequest<{ id?: string; aud?: string }>(
        fetchImpl, token, 'POST', `/accounts/${input.account_id}/access/apps`,
        { ...baseApp, oauth_configuration: oauthConfig(undefined, initialUris) },
      );
      if (firstTry.status === 401) throw new UnionError('CF_UNAUTHORIZED', 'Cloudflare API token was rejected.');
      if (firstTry.status === 403) throw new UnionError('CF_FORBIDDEN', 'Cloudflare API token lacks required permissions: ' + safeCfError(firstTry.data.errors, 'Forbidden'));
      if (firstTry.status >= 200 && firstTry.status < 300 && firstTry.data.success !== false && firstTry.data.result?.id) {
        appResult = firstTry.data.result;
        appId = appResult.id;
      } else if (firstTry.status === 400) {
        appResult = await cfCall<{ id?: string; aud?: string }>(
          fetchImpl, token, 'POST', `/accounts/${input.account_id}/access/apps`, baseApp,
        );
        if (!appResult?.id) throw new UnionError('CF_UPSTREAM', 'Cloudflare Access app did not return an ID.');
        appId = appResult.id;
        const fetched = await cfCall<Record<string, unknown>>(
          fetchImpl, token, 'GET', `/accounts/${input.account_id}/access/apps/${appId}`,
        );
        const exactUris = initialUris.filter(u => !u.includes('*'));
        const candidates = initialUris.some(u => u.includes('*')) ? [initialUris, exactUris, []] : [initialUris, []];
        let applied = false;
        for (const uris of candidates) {
          const putTry = await cfRequest(
            fetchImpl, token, 'PUT', `/accounts/${input.account_id}/access/apps/${appId}`,
            sanitizeAppForPut(fetched, oauthConfig(undefined, uris)),
          );
          if (putTry.status === 401) throw new UnionError('CF_UNAUTHORIZED', 'Cloudflare API token was rejected.');
          if (putTry.status === 403) throw new UnionError('CF_FORBIDDEN', 'Cloudflare API token lacks required permissions: ' + safeCfError(putTry.data.errors, 'Forbidden'));
          if (putTry.status >= 200 && putTry.status < 300 && putTry.data.success !== false) {
            appliedUris = uris;
            applied = true;
            break;
          }
          if (putTry.status !== 400) {
            throw new UnionError('CF_UPSTREAM', safeCfError(putTry.data.errors, `Failed to configure Managed OAuth (HTTP ${putTry.status}).`));
          }
        }
        if (!applied) {
          throw new UnionError('CF_UPSTREAM', 'Failed to configure Managed OAuth on Cloudflare Access application.');
        }
      } else {
        throw new UnionError('CF_UPSTREAM', safeCfError(firstTry.data.errors, `Failed to create Access app (HTTP ${firstTry.status}).`));
      }
      if (!appId || typeof appResult.aud !== 'string' || !appResult.aud.trim()) {
        throw new UnionError('CF_UPSTREAM', 'Cloudflare Access app missing ID or AUD tag.');
      }
      const aud = appResult.aud.trim();

      await cfCall(
        fetchImpl, token, 'POST', `/accounts/${input.account_id}/access/apps/${appId}/policies`,
        { name: 'Union MCP Owner Allow', decision: 'allow', include: [{ email: { email: input.allowed_email } }] },
      );

      const tunnelName = `union-mcp-${input.subdomain}`.slice(0, 63);
      const createdTunnel = await cfCall<{ id?: string }>(
        fetchImpl, token, 'POST', `/accounts/${input.account_id}/cfd_tunnel`,
        { name: tunnelName, config_src: 'cloudflare' },
      );
      if (!createdTunnel?.id) throw new UnionError('CF_UPSTREAM', 'Cloudflare Tunnel creation did not return an ID.');
      tunnelId = createdTunnel.id;

      await cfCall(
        fetchImpl, token, 'PUT', `/accounts/${input.account_id}/cfd_tunnel/${tunnelId}/configurations`,
        { config: { ingress: [{ hostname, service: `http://127.0.0.1:${input.port}` }, { service: 'http_status:404' }] } },
      );

      const tunnelToken = await cfCall<string>(
        fetchImpl, token, 'GET', `/accounts/${input.account_id}/cfd_tunnel/${tunnelId}/token`,
      );
      if (typeof tunnelToken !== 'string' || !validTunnelCredential(tunnelToken)) {
        throw new UnionError('CF_UPSTREAM', 'Cloudflare returned an invalid tunnel token.');
      }

      const dnsCreated = await cfCall<{ id?: string }>(
        fetchImpl, token, 'POST', `/zones/${input.zone_id}/dns_records`,
        { type: 'CNAME', name: hostname, content: `${tunnelId}.cfargotunnel.com`, proxied: true, ttl: 1 },
      );
      if (!dnsCreated?.id) throw new UnionError('CF_UPSTREAM', 'Cloudflare DNS CNAME creation failed.');
      dnsRecordId = dnsCreated.id;

      const create = () => deps.channels.createChannel({
        kind: 'http_cloudflare',
        name: input.name,
        ...(input.slug ? { slug: input.slug } : {}),
        autostart: input.autostart,
        start_immediately: false,
        port: input.port,
        public_url: publicUrl,
        issuer: `https://${teamDomain}`,
        audience: aud,
        allowed_email: input.allowed_email,
        ...(input.onboarding_platform ? { onboarding_platform: input.onboarding_platform } : {}),
        cf_mode: 'auto',
        cf_account_id: input.account_id,
        cf_access_app_id: appId,
        cloudflared_executable: exe,
        cloudflare_tunnel_token: tunnelToken,
      });
      created = await (deps.mutate ? deps.mutate(create) : create());
    } catch (err) {
      if (dnsRecordId) {
        await cfRequest(fetchImpl, token, 'DELETE', `/zones/${input.zone_id}/dns_records/${dnsRecordId}`).catch(() => {});
      }
      if (tunnelId) {
        await cfRequest(fetchImpl, token, 'DELETE', `/accounts/${input.account_id}/cfd_tunnel/${tunnelId}?cascade=true`).catch(() => {});
      }
      if (appId) {
        await cfRequest(fetchImpl, token, 'DELETE', `/accounts/${input.account_id}/access/apps/${appId}`).catch(() => {});
      }
      throw err;
    }

    let started = false;
    if (input.start_immediately) {
      const start = () => deps.channels.controlChannelServices(created.channel.channel_id, 'start');
      try {
        await (deps.mutate ? deps.mutate(start) : start());
        started = true;
      } catch {
        started = false;
      }
    }
    return {
      channel: created.channel,
      started,
      cloudflare: {
        account_id: input.account_id, app_id: appId, tunnel_id: tunnelId,
        hostname, team_domain: teamDomain, preconfigured_redirect_uris: appliedUris,
      },
    };
  });
}

export async function addCloudflareRedirectUri(
  raw: unknown,
  fetchImpl: FetchLike = fetch,
  tokenStore?: CloudflareTokenStore,
) {
  const parsed = redirectUriSchema.parse(raw);
  return await withResolvedToken(parsed.api_token, tokenStore, async token => {
    let accountId = parsed.account_id;
    let appId = parsed.app_id;
    if (!accountId || !appId) {
      const inspected = await inspectCloudflare({ api_token: token }, fetchImpl);
      for (const acc of inspected.accounts) {
        const apps = await cfCall<{ id?: string; domain?: string }[]>(
          fetchImpl, token, 'GET', `/accounts/${acc.id}/access/apps?per_page=100`,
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
      fetchImpl, token, 'GET', `/accounts/${accountId}/access/apps/${appId}`,
    );
    const existingOauth = (current.oauth_configuration && typeof current.oauth_configuration === 'object'
      ? current.oauth_configuration : undefined) as Record<string, unknown> | undefined;
    const nextOauth = oauthConfig(existingOauth, parsed.redirect_uri);
    await cfCall(
      fetchImpl, token, 'PUT', `/accounts/${accountId}/access/apps/${appId}`,
      sanitizeAppForPut(current, nextOauth),
    );
    return { account_id: accountId, app_id: appId, allowed_uris: nextOauth.dynamic_client_registration.allowed_uris };
  });
}

const CF_STATUS: Record<string, number> = {
  CF_UNAUTHORIZED: 401,
  CF_TOKEN_EXPIRED: 401,
  CF_TOKEN_MISSING: 412,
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
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
  auth: DashboardAuthManager,
  session: DashboardSession,
  store: TelemetryStore,
  channels: DashboardChannelManager,
  tokenStore: CloudflareTokenStore,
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
  const method = req.method ?? 'GET';
  const pathname = url.pathname;
  try {
    if (pathname === '/api/cloudflare/token') {
      if (method === 'GET') {
        const verify = url.searchParams.get('verify') === '1';
        const force = url.searchParams.get('force') === '1';
        sendJson(res, 200, await tokenStore.getStatus({ verify, force }));
        return;
      }
      if (method === 'POST') {
        const body = saveTokenSchema.parse(await readJsonBody(req));
        sendJson(res, 200, await tokenStore.saveToken(body.api_token));
        return;
      }
      if (method === 'DELETE') {
        sendJson(res, 200, tokenStore.deleteToken());
        return;
      }
    }
    if (method === 'POST') {
      const body = await readJsonBody(req);
      if (pathname === '/api/cloudflare/inspect') {
        sendJson(res, 200, await inspectCloudflare(body, fetch, tokenStore, store));
        return;
      }
      if (pathname === '/api/cloudflare/provision') {
        const out = await provisionCloudflare(body, { channels, store, boundPort, mutate, tokenStore });
        afterMutate();
        sendJson(res, 201, out);
        return;
      }
      if (pathname === '/api/cloudflare/redirect-uri') {
        const out = await addCloudflareRedirectUri(body, fetch, tokenStore);
        sendJson(res, 200, out);
        return;
      }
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
