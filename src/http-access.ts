import { createPublicKey, verify, type JsonWebKey } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import * as z from 'zod/v4';
import { sha256 } from './documents.js';
import { absolutePath } from './native.js';

const httpsOrigin = z.url().refine(value => {
  const url = new URL(value);
  return url.protocol === 'https:' && url.origin === value;
});
const configSchema = z.object({
  issuer: httpsOrigin.refine(value => /^[a-z0-9-]+\.cloudflareaccess\.com$/.test(new URL(value).host)),
  public_url: httpsOrigin,
  audience: z.string().min(1).max(256),
  allowed_email: z.email().max(320),
  port: z.number().int().min(1024).max(65535),
  state_directory: z.string().transform(value => absolutePath(value)),
}).strict();
export type HttpConfig = z.infer<typeof configSchema>;
type AccessKey = JsonWebKey & { kid?: string; alg?: string; use?: string };

export async function readHttpConfig(configPath: string): Promise<HttpConfig> {
  return configSchema.parse(JSON.parse(await readFile(absolutePath(configPath), 'utf8')));
}

// Only call after verifying the Access assertion. A refreshed session without a client claim needs a new pairing.
export function connectorProof(token:string,config:HttpConfig) {
  const claims=JSON.parse(Buffer.from(token.split('.')[1],'base64url').toString('utf8'));
  const client=claims.oauth?.client_id??claims.client_id??claims.azp;
  const identity=typeof client==='string'&&client?['client',client]:['session',token];
  return sha256(JSON.stringify([accessOwner(config),claims.sub,...identity]));
}

export function accessOwner(config: HttpConfig): string {
  return 'cloudflare:' + sha256(JSON.stringify([config.issuer, config.audience, config.allowed_email.toLowerCase()]));
}

export async function authorized(token: unknown, config: HttpConfig, loadKeys: () => Promise<AccessKey[]>): Promise<boolean> {
  if (typeof token !== 'string' || token.length > 16384 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return false;
  try {
    const [header, claims, signature] = token.split('.');
    const decode = (value: string) => JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    const { alg, kid, crit } = decode(header), data = decode(claims), now = Date.now() / 1000;
    if (alg !== 'RS256' || typeof kid !== 'string' || crit !== undefined || data.iss !== config.issuer ||
      !(Array.isArray(data.aud) ? data.aud : [data.aud]).includes(config.audience) ||
      !Number.isFinite(data.exp) || data.exp <= now ||
      (data.nbf !== undefined && (!Number.isFinite(data.nbf) || data.nbf > now)) ||
      typeof data.email !== 'string' || data.email.toLowerCase() !== config.allowed_email.toLowerCase()) return false;
    const key = (await loadKeys()).find(item => item.kid === kid && item.kty === 'RSA' &&
      (!item.alg || item.alg === 'RS256') && (!item.use || item.use === 'sig'));
    return Boolean(key && verify('RSA-SHA256', Buffer.from(header + '.' + claims),
      createPublicKey({ key, format: 'jwk' }), Buffer.from(signature, 'base64url')));
  } catch { return false; }
}

export function accessKeys(config: HttpConfig) {
  const ttl = 60_000;
  let keys: Promise<AccessKey[]> | undefined, expires = 0, prefetchAfter = 0, speculative = false;
  const load = (prefetch = false) => {
    if (!keys || expires <= Date.now()) {
      expires = Infinity; // Share a pending request until it settles.
      speculative = prefetch;
      keys = fetch(config.issuer + '/cdn-cgi/access/certs', { redirect: 'error', signal: AbortSignal.timeout(5000) })
        .then(async response => {
          if (!response.ok) throw Error('Access keys unavailable');
          const body = await response.json() as { keys?: AccessKey[] };
          if (!Array.isArray(body.keys)) throw Error('Invalid Access keys');
          expires = Date.now() + ttl;
          speculative = false;
          return body.keys;
        }).catch(error => {
          keys = undefined;
          throw error;
        });
    }
    return keys;
  };
  return Object.assign(() => {
    const current = load();
    // An RPC that joined a failed prefetch still gets its normal verification fetch.
    return speculative ? current.catch(() => load()) : current;
  }, {
    prefetch() {
      const now = Date.now();
      if (now < prefetchAfter || (keys && now < expires)) return;
      prefetchAfter = now + ttl;
      void load(true).catch(() => {});
    },
  });
}
