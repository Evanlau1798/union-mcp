import * as z from 'zod/v4';
import { UnionError } from './errors.js';
import { accessAppRoute } from './dashboard-cloudflare-access.js';
import { cfCall, cfTokenSchema, confirmedCallbacks, withResolvedToken,
  type CloudflareTokenStore, type FetchLike } from './dashboard-cloudflare-token.js';
import type { ChannelRecord } from './telemetry-types.js';

type Row = Record<string, unknown>;
type Options = {
  channel: (id: string) => ChannelRecord | undefined | null;
  config: (id: string) => Row;
  active: () => boolean;
  tokenStore: CloudflareTokenStore;
  fetchImpl?: FetchLike;
};

const inputSchema = z.strictObject({
  channel_id: z.string().min(1), created_at: z.int(),
  hostname: z.string().max(253), account_id: z.string().regex(/^[0-9a-f]{32}$/i).optional(),
  app_id: z.string().regex(/^[0-9a-f-]{8,64}$/i).optional(), api_token: cfTokenSchema.optional(),
  redirect_uri: z.string().max(256).regex(/^https:\/\/oauth-redirect\.googleusercontent\.com\/r\/user_bound_custom-mcp-[a-zA-Z0-9_-]{1,128}$/),
});
const teamOrigin = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com\/?$/i;
const registrationPath = '/cdn-cgi/access/oauth/registration';
const maxBytes = 64 * 1024;
const mismatch = (): never => { throw new UnionError('CF_NOT_FOUND', 'Recheck the selected Cloudflare application.'); };
const callback = (): never => { throw new UnionError('GEMINI_CALLBACK_REQUIRED', 'Check the exact Gemini redirect URI.'); };
const unavailable = (): never => { throw new UnionError('GEMINI_DCR_UNAVAILABLE', 'Dedicated Gemini registration is unavailable.'); };
const uncertain = (): never => { throw new UnionError('GEMINI_DCR_UNCERTAIN', 'Registration could not be confirmed. Check before retrying.'); };

// Only the credentials Gemini needs may cross the local dashboard boundary.
const credential = z.string().min(1).max(4096).regex(/^[\x21-\x7e]+$/);
const receiptSchema = z.object({
  client_id: credential, client_secret: credential, redirect_uris: z.tuple([z.string()]),
  token_endpoint_auth_method: z.literal('client_secret_post'),
  grant_types: z.array(z.enum(['authorization_code','refresh_token'])).optional(),
  response_types: z.tuple([z.literal('code')]).optional(),
});
// One token store belongs to one dashboard, including sessions opened after login renewal.
const recentlySubmitted = new WeakMap<CloudflareTokenStore, Map<string, number>>();

async function readJson(res: Response): Promise<unknown> {
  if (!res.body || Number(res.headers.get('content-length')) > maxBytes) {
    await res.body?.cancel();
    throw new Error('Invalid OAuth reply.');
  }
  const reader = res.body.getReader();
  const buffer = Buffer.alloc(maxBytes);
  let offset = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      if (offset + value.byteLength > maxBytes) {
        await reader.cancel();
        throw new Error('Oversize OAuth reply.');
      }
      buffer.set(value, offset);
      offset += value.byteLength;
    }
    return JSON.parse(buffer.toString('utf8',0,offset));
  } finally { reader.releaseLock(); }
}

async function discover(http: FetchLike, origin: string) {
  try {
    const response = await http(origin + '/.well-known/oauth-authorization-server', {
      method: 'GET', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(10_000),
      headers: { Accept: 'application/json' },
    });
    if (response.status !== 200) { await response.body?.cancel(); return unavailable(); }
    const meta = await readJson(response) as Row;
    if (meta?.issuer !== origin || meta.registration_endpoint !== origin + registrationPath ||
        !Array.isArray(meta.token_endpoint_auth_methods_supported) ||
        !meta.token_endpoint_auth_methods_supported.includes('client_secret_post')) return unavailable();
  } catch { return unavailable(); }
}

async function submit(http: FetchLike, origin: string, uri: string) {
  try {
    const res = await http(origin + registrationPath, {
      method: 'POST', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(18_000),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        client_name: 'Gemini', redirect_uris: [uri], token_endpoint_auth_method: 'client_secret_post',
        grant_types: ['authorization_code','refresh_token'], response_types: ['code'],
      }),
    });
    if (res.status !== 201) {
      await res.body?.cancel();
      if ([400,401,403,404,405,429].includes(res.status)) return undefined;
      return uncertain();
    }
    const result = receiptSchema.safeParse(await readJson(res));
    if (!result.success || result.data.redirect_uris[0] !== uri ||
        (result.data.grant_types && !result.data.grant_types.includes('authorization_code'))) return uncertain();
    const {client_id,client_secret} = result.data;
    return {client_id,client_secret};
  } catch { return uncertain(); }
}

export async function registerGeminiClient(raw: unknown, options: Options) {
  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success) return callback();
  const input = parsed.data;
  const binding = () => {
    if (!options.active()) return mismatch();
    const c = options.channel(input.channel_id);
    if (c?.kind !== 'http_cloudflare' || !c.managed || c.paused || c.created_at !== input.created_at) return mismatch();
    const cfg = options.config(input.channel_id);
    if (typeof cfg.issuer !== 'string' || !teamOrigin.test(cfg.issuer) || typeof cfg.audience !== 'string' || !cfg.audience ||
        cfg.cf_account_id !== input.account_id || cfg.cf_access_app_id !== input.app_id ||
        typeof cfg.public_url !== 'string' || !URL.canParse(cfg.public_url)) return mismatch();
    const url = new URL(cfg.public_url);
    if (url.protocol !== 'https:' || url.hostname !== input.hostname || url.username || url.password) return mismatch();
    return {domain: url.hostname, issuer: new URL(cfg.issuer).hostname, aud: cfg.audience,
      account: cfg.cf_account_id, id: cfg.cf_access_app_id};
  };
  const target = binding();
  const origin = 'https://' + target.issuer;
  const http = options.fetchImpl ?? fetch;
  try {
    await withResolvedToken(input.api_token, options.tokenStore, async token => {
      const get = <T>(route: string) => cfCall<T>(http, token, 'GET', route);
      const {id,route} = await accessAppRoute(target,get);
      const app = await get<Row>(route);
      if (app.id !== id || app.type !== 'self_hosted' || app.domain !== target.domain || app.aud !== target.aud) return mismatch();
      if (!confirmedCallbacks(app,id).includes(input.redirect_uri)) return callback();
    });
  } catch (error) {
    if (error instanceof UnionError && ['CF_TOKEN_MISSING','CF_TOKEN_EXPIRED','CF_UNAUTHORIZED','CF_FORBIDDEN',
      'CF_NOT_FOUND','GEMINI_CALLBACK_REQUIRED'].includes(error.code)) throw error;
    return unavailable();
  }
  await discover(http,origin);
  const current = () => {
    try { return JSON.stringify(binding()) === JSON.stringify(target); }
    catch { return false; }
  };
  if (!current()) return mismatch();

  // A lost response may still have created a client. Don't replay the POST or retain secrets for retries.
  const recent = recentlySubmitted.get(options.tokenStore) ?? new Map<string, number>();
  recentlySubmitted.set(options.tokenStore,recent);
  const key = JSON.stringify([target,input.redirect_uri]);
  const now = Date.now();
  for (const [k,until] of recent) if (until <= now) recent.delete(k);
  if (recent.has(key)) return uncertain();
  recent.set(key,now + 60_000);
  const result = await submit(http,origin,input.redirect_uri);
  if (!result) {
    recent.delete(key);
    return unavailable();
  }
  if (!current()) return uncertain();
  return result;
}
