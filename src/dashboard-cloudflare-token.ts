import path from 'node:path';
import { isIP } from 'node:net';
import * as z from 'zod/v4';
import { UnionError } from './errors.js';
import {
  deleteDpapiSecret,
  getSecretStatus,
  readDpapiSecret,
  writeDpapiSecret,
  type SecretStatus,
} from './dashboard-secrets.js';

export const CF_API = 'https://api.cloudflare.com/client/v4';
export const CF_TIMEOUT_MS = 15_000;

export const cfTokenSchema = z.string().trim().min(10).max(512).refine(
  v => !/[\s\x00-\x1f\x7f"'`$]/.test(v),
  'Invalid Cloudflare API token format.',
);

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
export type CfEnvelope<T> = { success?: boolean; errors?: { code?: number; message?: string }[]; result?: T };

// Cloudflare error text is untrusted and can echo tokens, URLs or submitted values.
export function cfErrorCodes(errors:unknown):number[] {
  return Array.isArray(errors)?[...new Set(errors.slice(0,32).map(e=>e?.code).filter(
    (code):code is number=>typeof code==='number'&&Number.isSafeInteger(code)&&code>=0&&code<=99_999_999))].slice(0,8):[];
}
export function safeCfError(errors:unknown,fallback:string) {
  const codes=cfErrorCodes(errors);
  return fallback+(codes.length?' Cloudflare error codes: '+codes.join(', ')+'.':'');
}
// Only diagnostics constructed from fixed templates and allowed metadata reach the HTTP details field.
export class CloudflareDiagnostic extends UnionError {}
export function cfHttpError(status:number,data:CfEnvelope<unknown>,fallback?:string):CloudflareDiagnostic {
  const code=status===401?'CF_UNAUTHORIZED':status===403?'CF_FORBIDDEN':'CF_UPSTREAM';
  const msg=status===401?'Cloudflare API token was rejected':status===403?'Cloudflare API token lacks required permissions':fallback??'Cloudflare API failed';
  return new CloudflareDiagnostic(code,safeCfError(data.errors,msg+' (HTTP '+status+').'),{http_status:status,cf_error_codes:cfErrorCodes(data.errors)});
}

type AppResult = {id?:unknown;domain?:unknown;aud?:unknown;oauth_configuration?:{
  enabled?:boolean;dynamic_client_registration?:{enabled?:boolean;allowed_uris?:unknown}
}};
export function confirmedCallbacks(app:AppResult,id:string){
  const oauth=app.oauth_configuration,dcr=oauth?.dynamic_client_registration;
  if(app.id!==id||oauth?.enabled!==true||dcr?.enabled!==true||!Array.isArray(dcr.allowed_uris))return [];
  return dcr.allowed_uris.filter((v):v is string=>typeof v==='string');
}
export async function updateCallback(fetchImpl:FetchLike,token:string,route:string,current:Record<string,unknown>,
  appId:string,uris:readonly string[],body:unknown,allowFallback=false){
  let result:AppResult|undefined;
  try{
    result=await cfCall<AppResult>(fetchImpl,token,'PUT',route,body);
  }catch(err){
    if(!(err instanceof UnionError)||err.code!=='CF_UPSTREAM')throw err;
    const status=Number(err.details.http_status);
    if(allowFallback&&status===400)return null;
    // An intermediary can time out after the provider has accepted the write.
    if(status>=400&&status<500&&status!==408)throw err;
  }
  const matches=(r:AppResult)=>{
    const oauth=r.oauth_configuration;
    return r.id===appId&&r.domain===current.domain&&r.aud===current.aud&&
      oauth?.enabled===true&&oauth.dynamic_client_registration?.enabled===true&&
      uris.every(uri=>confirmedCallbacks(r,appId).includes(uri));
  };
  if(result&&matches(result))return confirmedCallbacks(result,appId);
  // A missing response does not tell us whether the provider applied the update.
  const fresh=await cfCall<AppResult>(fetchImpl,token,'GET',route);
  const confirmed=confirmedCallbacks(fresh,appId);
  if(!matches(fresh))
    throw new UnionError('CF_UPSTREAM','Cloudflare did not confirm this callback. Check the application before retrying.');
  return confirmed;
}

export async function provisionedCallbacks(fetchImpl:FetchLike,token:string,account:string,id:string,
  hostname:string,audience:string,app:AppResult,requested:string[]){
  if(!requested.length)return [];
  if(!app.oauth_configuration){
    app=await cfCall<AppResult>(fetchImpl,token,'GET',`/accounts/${account}/access/apps/${id}`);
  }
  if(app.domain!==hostname||app.aud!==audience)return [];
  const confirmed=confirmedCallbacks(app,id);
  return requested.filter(uri=>confirmed.includes(uri));
}

export async function cfRequest<T>(
  fetchImpl: FetchLike,
  token: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  endpoint: string,
  body?: unknown,
): Promise<{ status: number; data: CfEnvelope<T> }> {
  let res:Response;
  try { res = await fetchImpl(CF_API + endpoint, {
    method,
    redirect: 'manual',
    signal: AbortSignal.timeout(CF_TIMEOUT_MS),
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }); } catch { throw new CloudflareDiagnostic('CF_UPSTREAM','Cloudflare request failed or timed out.',{cf_reason:'request_failed'}); }
  const parsed:unknown = await res.json().catch(() => ({}));
  const data = parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed as CfEnvelope<T>:{};
  return { status: res.status, data };
}

export async function cfCall<T>(
  fetchImpl: FetchLike,
  token: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  endpoint: string,
  body?: unknown,
): Promise<T> {
  const { status, data } = await cfRequest<T>(fetchImpl, token, method, endpoint, body);
  if (status < 200 || status >= 300 || data.success !== true || data.result == null) throw cfHttpError(status,data);
  return data.result as T;
}

export type CfTokenHealth = 'missing' | 'configured' | 'valid' | 'expired' | 'invalid' | 'forbidden' | 'unreachable';

export type CfTokenStatusResponse = {
  configured: boolean;
  status: CfTokenHealth;
  updated_at: number | null;
  expires_on: string | null;
};

export async function verifyCloudflareToken(
  token: string,
  fetchImpl: FetchLike = fetch,
  now: () => number = () => Date.now(),
): Promise<{ valid: boolean; status: Exclude<CfTokenHealth, 'missing' | 'configured'>; expires_on: string | null }> {
  try {
    const verifyRes = await cfRequest<{ id?: string; status?: string; expires_on?: string }>(
      fetchImpl, token, 'GET', '/user/tokens/verify',
    );
    const expiresOn = typeof verifyRes.data.result?.expires_on === 'string' && verifyRes.data.result.expires_on.trim()
      ? verifyRes.data.result.expires_on.trim()
      : null;

    if (verifyRes.status === 401) {
      return { valid: false, status: 'expired', expires_on: expiresOn };
    }
    if (verifyRes.status >= 200 && verifyRes.status < 300 && verifyRes.data.success === true) {
      const tokenState = typeof verifyRes.data.result?.status === 'string'
        ? verifyRes.data.result.status.trim().toLowerCase()
        : '';
      if (!tokenState || (verifyRes.data.result?.expires_on != null && (!expiresOn || !Number.isFinite(Date.parse(expiresOn)))))
        return { valid: false, status: 'unreachable', expires_on: null };
      if (tokenState === 'expired') return { valid: false, status: 'expired', expires_on: expiresOn };
      if (tokenState && tokenState !== 'active') return { valid: false, status: 'invalid', expires_on: expiresOn };
      if (expiresOn) {
        const expMs = Date.parse(expiresOn);
        if (Number.isFinite(expMs) && expMs <= now()) {
          return { valid: false, status: 'expired', expires_on: expiresOn };
        }
      }
    } else if (verifyRes.status !== 403 && verifyRes.status !== 404) {
      return { valid: false, status: 'unreachable', expires_on: expiresOn };
    }

    const zoneRes = await cfRequest<unknown>(fetchImpl, token, 'GET', '/zones?status=active&per_page=1');
    if (zoneRes.status === 401) return { valid: false, status: 'expired', expires_on: expiresOn };
    if (zoneRes.status === 403) return { valid: false, status: 'forbidden', expires_on: expiresOn };
    if (zoneRes.status >= 200 && zoneRes.status < 300 && zoneRes.data.success === true && Array.isArray(zoneRes.data.result)) {
      return { valid: true, status: 'valid', expires_on: expiresOn };
    }
    return { valid: false, status: 'unreachable', expires_on: expiresOn };
  } catch {
    return { valid: false, status: 'unreachable', expires_on: null };
  }
}

export type CloudflareTokenStoreOptions = {
  targetPath: string;
  allowedRoot: string;
  fetchImpl?: FetchLike;
  readSecret?: typeof readDpapiSecret;
  writeSecret?: typeof writeDpapiSecret;
  deleteSecret?: typeof deleteDpapiSecret;
  getStatus?: typeof getSecretStatus;
  now?: () => number;
  cacheTtlMs?: number;
};

type CachedCheck = {
  updated_at: number | null;
  checked_at: number;
  status: Exclude<CfTokenHealth, 'missing' | 'configured'>;
  expires_on: string | null;
};

export class CloudflareTokenStore {
  readonly targetPath: string;
  private readonly allowedRoot: string;
  private readonly fetchImpl: FetchLike;
  private readonly readSecret: typeof readDpapiSecret;
  private readonly writeSecret: typeof writeDpapiSecret;
  private readonly deleteSecret: typeof deleteDpapiSecret;
  private readonly getStatusFn: typeof getSecretStatus;
  private readonly now: () => number;
  private readonly cacheTtlMs: number;
  private cache: CachedCheck | null = null;

  constructor(opts: CloudflareTokenStoreOptions) {
    this.targetPath = opts.targetPath;
    this.allowedRoot = opts.allowedRoot;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.readSecret = opts.readSecret ?? readDpapiSecret;
    this.writeSecret = opts.writeSecret ?? writeDpapiSecret;
    this.deleteSecret = opts.deleteSecret ?? deleteDpapiSecret;
    this.getStatusFn = opts.getStatus ?? getSecretStatus;
    this.now = opts.now ?? (() => Date.now());
    this.cacheTtlMs = opts.cacheTtlMs ?? 60_000;
  }

  private isCacheFresh(st: SecretStatus): boolean {
    if (!this.cache || this.cache.updated_at !== st.updated_at) return false;
    if (this.now() - this.cache.checked_at >= this.cacheTtlMs) return false;
    if (this.cache.expires_on) {
      const expMs = Date.parse(this.cache.expires_on);
      if (Number.isFinite(expMs) && expMs <= this.now()) return false;
    }
    return true;
  }

  invalidateCache(): void {
    this.cache = null;
  }

  markExpired(): void {
    this.markStatus('expired');
  }

  markForbidden(): void {
    this.markStatus('forbidden');
  }

  private markStatus(status: 'expired' | 'forbidden'): void {
    const st = this.getStatusFn(this.targetPath);
    if (!st.configured) {
      this.cache = null;
      return;
    }
    this.cache = {
      updated_at: st.updated_at,
      checked_at: this.now(),
      status,
      expires_on: this.cache?.expires_on ?? null,
    };
  }

  async readToken(): Promise<string | null> {
    try {
      return await this.readSecret({ targetPath: this.targetPath, allowedRoot: this.allowedRoot });
    } catch {
      return null;
    }
  }

  async resolveToken(explicitToken?: string): Promise<{ token: string; fromSaved: boolean }> {
    if (typeof explicitToken === 'string' && explicitToken.trim().length > 0) {
      return { token: cfTokenSchema.parse(explicitToken), fromSaved: false };
    }
    const saved = await this.readToken();
    if (!saved) {
      throw new UnionError('CF_TOKEN_MISSING', 'No saved Cloudflare API token is available.');
    }
    return { token: cfTokenSchema.parse(saved), fromSaved: true };
  }

  async getStatus(opts?: { verify?: boolean; force?: boolean; fetchImpl?: FetchLike }): Promise<CfTokenStatusResponse> {
    const st = this.getStatusFn(this.targetPath);
    if (!st.configured) {
      this.cache = null;
      return { configured: false, status: 'missing', updated_at: null, expires_on: null };
    }
    if (!opts?.verify) {
      const fresh = this.isCacheFresh(st);
      return {
        configured: true,
        status: fresh ? this.cache!.status : 'configured',
        updated_at: st.updated_at,
        expires_on: fresh ? this.cache!.expires_on : null,
      };
    }
    if (!opts.force && this.isCacheFresh(st)) {
      return {
        configured: true,
        status: this.cache!.status,
        updated_at: st.updated_at,
        expires_on: this.cache!.expires_on,
      };
    }
    const token = await this.readToken();
    if (!token) {
      this.cache = null;
      return { configured: false, status: 'missing', updated_at: null, expires_on: null };
    }
    const check = await verifyCloudflareToken(token, opts.fetchImpl ?? this.fetchImpl, this.now);
    this.cache = {
      updated_at: st.updated_at,
      checked_at: this.now(),
      status: check.status,
      expires_on: check.expires_on,
    };
    return {
      configured: true,
      status: check.status,
      updated_at: st.updated_at,
      expires_on: check.expires_on,
    };
  }

  async saveToken(rawToken: string, fetchImpl?: FetchLike): Promise<CfTokenStatusResponse> {
    const token = cfTokenSchema.parse(rawToken);
    const check = await verifyCloudflareToken(token, fetchImpl ?? this.fetchImpl, this.now);
    if (check.status === 'expired' || check.status === 'invalid') {
      throw new UnionError('CF_UNAUTHORIZED', 'Cloudflare API token was rejected or expired.');
    }
    if (check.status === 'forbidden') {
      throw new UnionError('CF_FORBIDDEN', 'Cloudflare API token lacks required permissions.');
    }
    if (check.status === 'unreachable') {
      throw new UnionError('CF_UPSTREAM', 'Could not reach Cloudflare to verify this API token.');
    }
    const written = await this.writeSecret({
      targetPath: this.targetPath,
      allowedRoot: this.allowedRoot,
      secret: token,
    });
    const st = this.getStatusFn(this.targetPath);
    const updatedAt = st.updated_at ?? written.updated_at;
    this.cache = {
      updated_at: updatedAt,
      checked_at: this.now(),
      status: 'valid',
      expires_on: check.expires_on,
    };
    return {
      configured: true,
      status: 'valid',
      updated_at: updatedAt,
      expires_on: check.expires_on,
    };
  }

  deleteToken(): CfTokenStatusResponse & { deleted: boolean } {
    this.cache = null;
    const deleted = this.deleteSecret({ targetPath: this.targetPath, allowedRoot: this.allowedRoot });
    return { deleted, configured: false, status: 'missing', updated_at: null, expires_on: null };
  }
}

export function createCloudflareTokenStore(artifactsRoot: string): CloudflareTokenStore {
  return new CloudflareTokenStore({
    targetPath: path.join(artifactsRoot, 'dashboard', 'cloudflare-api-key.dpapi'),
    allowedRoot: artifactsRoot,
  });
}

export function validRedirectUri(raw: string) {
  if (raw.includes('*')) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password || u.hash) return false;
    const rawHost = u.hostname.toLowerCase();
    const h = rawHost.replace(/\.$/, '');
    if (rawHost.startsWith('[') || rawHost.endsWith(']') || rawHost.startsWith('.') || rawHost.includes('..') || !h || !h.includes('.') || h === 'localhost' || h.endsWith('.localhost') || isIP(h) !== 0) return false;
    return true;
  } catch {
    return false;
  }
}

export function platformDefaultRedirectUris(platform?: string): string[] {
  if (platform === 'chatgpt') {
    return [
      'https://chatgpt.com/connector_platform_oauth_redirect',
      'https://chatgpt.com/connector/oauth/*',
    ];
  }
  if (platform === 'gemini') {
    return ['https://vertexaisearch.cloud.google.com/oauth-redirect'];
  }
  return [];
}

export function inferSuggestedEmail(
  userEmail: unknown,
  accounts: readonly { name: string }[],
  existingEmails: readonly unknown[] = [],
): string | null {
  const validEmail = (candidate: unknown): string | null => {
    if (typeof candidate !== 'string') return null;
    const trimmed = candidate.trim();
    return trimmed && z.email().safeParse(trimmed).success ? trimmed : null;
  };
  const direct = validEmail(userEmail);
  if (direct) return direct;
  const choices = new Map<string, string>();
  for (const acc of accounts) {
    const match = /^([^\s'’]+@[^\s'’]+)['’]s\s+account$/i.exec(acc.name.trim());
    const parsed = validEmail(match?.[1]);
    if (parsed) choices.set(parsed.toLowerCase(), parsed);
  }
  for (const existing of existingEmails) {
    const parsed = validEmail(existing);
    if (parsed) choices.set(parsed.toLowerCase(), parsed);
  }
  if (choices.size === 1) return [...choices.values()][0];
  return null;
}

export function oauthConfig(existing?: Record<string, unknown>, addUris?: string | readonly string[]) {
  const prevDcr = (existing?.dynamic_client_registration && typeof existing.dynamic_client_registration === 'object'
    ? existing.dynamic_client_registration : {}) as Record<string, unknown>;
  const prevUris = Array.isArray(prevDcr.allowed_uris)
    ? prevDcr.allowed_uris.filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
    : [];
  const toAdd = typeof addUris === 'string' ? [addUris] : Array.isArray(addUris) ? addUris : [];
  const allowed_uris = [...prevUris];
  for (const uri of toAdd) {
    if (uri && !allowed_uris.includes(uri)) allowed_uris.push(uri);
  }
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

export function sanitizeAppForPut(current: Record<string, unknown>, nextOauth: Record<string, unknown>): Record<string, unknown> {
  const { id: _id, uid: _uid, aud: _aud, created_at: _c, updated_at: _u, policies, ...rest } = current;
  const cleanedPolicies = Array.isArray(policies)
    ? policies.map(item => {
      if (!item || typeof item !== 'object') return item;
      const p = item as Record<string, unknown>;
      if (p.reusable === true && typeof p.id === 'string') {
        return { id: p.id, ...(typeof p.precedence === 'number' ? { precedence: p.precedence } : {}) };
      }
      const { uid: _pu, created_at: _pc, updated_at: _pu2, reusable: _pr, ...inline } = p;
      return inline;
    })
    : undefined;
  return {
    ...rest,
    ...(cleanedPolicies ? { policies: cleanedPolicies } : {}),
    oauth_configuration: nextOauth,
  };
}

export async function withResolvedToken<T>(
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
    const code=err instanceof UnionError?(err.code==='CF_CLEANUP_INCOMPLETE'?err.details.original_code:err.code):null;
    if (fromSaved && code==='CF_UNAUTHORIZED') {
      tokenStore?.markExpired();
      if(err instanceof UnionError&&err.code==='CF_UNAUTHORIZED')throw new CloudflareDiagnostic('CF_TOKEN_EXPIRED', 'Saved Cloudflare API token has expired or been revoked.',err instanceof CloudflareDiagnostic?err.details:{});
    }
    if (fromSaved && code==='CF_FORBIDDEN') tokenStore?.markForbidden();
    throw err;
  }
}
