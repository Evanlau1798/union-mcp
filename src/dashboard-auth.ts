import { createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { type IncomingMessage } from 'node:http';
import path from 'node:path';
import * as z from 'zod/v4';
import { UnionError } from './errors.js';

export const SESSION_COOKIE_NAME = process.env.UNION_MCP_WORK_PREVIEW==='1' ? 'union_work_preview' : 'union_dash_session';
export const CSRF_HEADER_NAME = 'x-union-csrf';

const USERNAME_PATTERN = /^[A-Za-z0-9._-]{2,64}$/;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, keylen: 64 } as const;
const MAX_SESSIONS = 32;
const IDLE_TTL_MS = 8 * 60 * 60 * 1000;
const ABSOLUTE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 5 * 60 * 1000;
const LOCKOUT_JITTER_MS = 30 * 1000;
const FAILURE_WINDOW_MS = 5 * 60 * 1000;
const MAX_LOGIN_FAILURE_BUCKETS = 512;
const MAX_NAMES_PER_SOURCE = 8;
const MAX_REAUTH_FAILURE_BUCKETS = MAX_SESSIONS;
const DEFAULT_AUTH_SOURCE = 'local';

const authFileSchema = z.object({
  version: z.literal(1),
  username: z.string().regex(USERNAME_PATTERN),
  salt_hex: z.string().regex(/^[0-9a-f]{64}$/),
  hash_hex: z.string().regex(/^[0-9a-f]{128}$/),
  scrypt: z.object({
    N: z.number().int().min(16384),
    r: z.number().int().min(8),
    p: z.number().int().min(1),
    keylen: z.literal(64),
  }).strict(),
  updated_at: z.number().int().nonnegative(),
}).strict();

export type AuthFileRecord = z.infer<typeof authFileSchema>;

export type DashboardSession = {
  sessionId: string;
  username: string;
  csrfToken: string;
  createdAt: number;
  lastSeenAt: number;
};

export function validateCredentialsFormat(username: string, password: string): void {
  if (!USERNAME_PATTERN.test(username)) {
    throw new UnionError('INVALID_ARGUMENT', 'Username must be 2-64 characters of letters, digits, ., _, or -.');
  }
  if (typeof password !== 'string' || password.length < 8 || password.length > 256) {
    throw new UnionError('INVALID_ARGUMENT', 'Password must be between 8 and 256 characters.');
  }
}

export function createAuthRecord(username: string, password: string, now = Date.now()): AuthFileRecord {
  validateCredentialsFormat(username, password);
  const salt = randomBytes(32);
  const derived = scryptSync(password, salt, SCRYPT_PARAMS.keylen, {
    N: SCRYPT_PARAMS.N,
    r: SCRYPT_PARAMS.r,
    p: SCRYPT_PARAMS.p,
  });
  return {
    version: 1,
    username,
    salt_hex: salt.toString('hex'),
    hash_hex: derived.toString('hex'),
    scrypt: { ...SCRYPT_PARAMS },
    updated_at: now,
  };
}

export function writeAuthFile(authPath: string, username: string, password: string, now = Date.now(), createOnly=false): AuthFileRecord {
  const record = createAuthRecord(username, password, now);
  mkdirSync(path.dirname(authPath), { recursive: true });
  const temp = `${authPath}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(record, null, 2) + '\n', { encoding: 'utf8', mode: 0o600, flush: true });
    if (createOnly) linkSync(temp, authPath);
    else renameSync(temp, authPath);
  } finally {
    try { unlinkSync(temp); } catch { /* Consumed by rename. */ }
  }
  return record;
}

export function readAuthFile(authPath: string): AuthFileRecord | null {
  if (!existsSync(authPath)) return null;
  const raw = readFileSync(authPath, 'utf8');
  return authFileSchema.parse(JSON.parse(raw));
}

export function verifyPassword(username: string, password: string, record: AuthFileRecord): boolean {
  const userBuf = Buffer.from(username, 'utf8');
  const expectedUserBuf = Buffer.from(record.username, 'utf8');
  const userMatches = userBuf.length === expectedUserBuf.length && timingSafeEqual(userBuf, expectedUserBuf);
  const salt = Buffer.from(record.salt_hex, 'hex');
  const expectedHash = Buffer.from(record.hash_hex, 'hex');
  const actualHash = scryptSync(password, salt, record.scrypt.keylen, {
    N: record.scrypt.N,
    r: record.scrypt.r,
    p: record.scrypt.p,
  });
  const hashMatches = actualHash.length === expectedHash.length && timingSafeEqual(actualHash, expectedHash);
  return userMatches && hashMatches;
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

export function isValidLocalHostHeader(host: string | undefined, port: number): boolean {
  if (!host) return false;
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

export function isValidLocalOrigin(origin: string | undefined, port: number): boolean {
  if (origin === undefined) return true;
  return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
}

export function verifyMutationHeaders(
  req: IncomingMessage,
  port: number,
  session?: DashboardSession,
  httpsHost?: string,
): { ok: true } | { ok: false; status: number; code: string; message: string } {
  if (httpsHost ? req.headers.host !== httpsHost : !isValidLocalHostHeader(req.headers.host, port)) {
    return { ok: false, status: 403, code: 'INVALID_HOST', message: 'Host header is not an allowed loopback address.' };
  }
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  if (httpsHost ? origin !== 'https://' + httpsHost : !isValidLocalOrigin(origin, port)) {
    return { ok: false, status: 403, code: 'INVALID_ORIGIN', message: 'Cross-origin requests are refused.' };
  }
  const fetchSite = typeof req.headers['sec-fetch-site'] === 'string' ? req.headers['sec-fetch-site'] : undefined;
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return { ok: false, status: 403, code: 'CROSS_SITE_REFUSED', message: 'Cross-site requests are refused.' };
  }
  if (session) {
    const token = typeof req.headers[CSRF_HEADER_NAME] === 'string' ? req.headers[CSRF_HEADER_NAME] : '';
    const actual = Buffer.from(token, 'utf8');
    const expected = Buffer.from(session.csrfToken, 'utf8');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      return { ok: false, status: 403, code: 'INVALID_CSRF', message: 'Missing or invalid CSRF token.' };
    }
  }
  return { ok: true };
}

type AuthFailure={ok:false;status:number;code:string;message:string;retryAfterMs?:number};
type AuthFailureState={failedAttempts:number;lockedUntil:number;expiresAt:number};

export class DashboardAuthManager {
  private readonly cookieName: string;
  private readonly sessions = new Map<string, DashboardSession>();
  private readonly loginFailures = new Map<string, AuthFailureState>();
  private readonly reauthFailures = new Map<string, AuthFailureState>();
  private readonly now: () => number;

  constructor(readonly authPath: string, options: { now?: () => number } = {}) {
    this.now = options.now ?? Date.now;
    // Cookies ignore port numbers. Opt-in test installations must not log out the installed dashboard.
    this.cookieName = existsSync(path.resolve(authPath, '../../isolated-preview'))
      ? 'union_lab_' + createHash('sha256').update(path.resolve(authPath)).digest('hex').slice(0, 16)
      : SESSION_COOKIE_NAME;
  }

  isConfigured(): boolean {
    try {
      return readAuthFile(this.authPath) !== null;
    } catch {
      return false;
    }
  }

  getLockoutRemainingMs(source = DEFAULT_AUTH_SOURCE): number {
    const now = this.now();
    this.sweepFailureStates(this.loginFailures, now);
    let record:AuthFileRecord|null;
    try{record=readAuthFile(this.authPath);}catch{return 0;}
    if(!record)return 0;
    const remaining = this.lockedUntil(this.loginFailures, this.loginFailureKey(source,record.username), source) - now;
    return remaining > 0 ? remaining : 0;
  }

  private lockedUntil(failures: Map<string, AuthFailureState>, key: string, source?: string): number {
    const existing = failures.get(key);
    if (existing || source === undefined) return existing?.lockedUntil ?? 0;
    // Limit distinct names without blocking other clients or established sessions.
    const prefix = this.loginSourcePrefix(source);
    let count = 0;
    let earliest = Infinity;
    for (const [name, state] of failures) {
      if (!name.startsWith(prefix)) continue;
      count++;
      earliest = Math.min(earliest, state.expiresAt);
    }
    return count >= MAX_NAMES_PER_SOURCE ? earliest : 0;
  }

  private checkCredentials(
    username:string,
    password:string,
    failures:Map<string,AuthFailureState>,
    failureKey:string,
    maxBuckets:number,
    source?:string,
  ):{ok:true;record:AuthFileRecord}|AuthFailure {
    const now = this.now();
    this.sweepFailureStates(failures, now);
    const existing = failures.get(failureKey);
    const until = this.lockedUntil(failures, failureKey, source);
    if (now < until) {
      return {
        ok: false,
        status: 429,
        code: 'AUTH_LOCKED',
        message: 'Too many failed login attempts; temporarily locked.',
        retryAfterMs: until - now,
      };
    }
    let record: AuthFileRecord | null;
    try {
      record = readAuthFile(this.authPath);
    } catch {
      return {
        ok: false,
        status: 503,
        code: 'AUTH_CORRUPTED',
        message: 'Dashboard auth configuration is invalid; re-run init-auth in terminal.',
      };
    }
    if (!record) {
      return {
        ok: false,
        status: 503,
        code: 'AUTH_NOT_CONFIGURED',
        message: 'Dashboard credentials are not configured; run "node dist/dashboard.js init-auth" first.',
      };
    }
    if (typeof username !== 'string' || typeof password !== 'string' || !verifyPassword(username, password, record)) {
      const failedAttempts = (existing?.failedAttempts ?? 0) + 1;
      if (failedAttempts >= MAX_FAILED_ATTEMPTS) {
        const retryAfterMs = LOCKOUT_MS + randomInt(LOCKOUT_JITTER_MS + 1);
        this.setFailureState(failures, failureKey, {
          failedAttempts: 0,
          lockedUntil: now + retryAfterMs,
          expiresAt: now + retryAfterMs,
        }, maxBuckets);
        return {
          ok: false,
          status: 429,
          code: 'AUTH_LOCKED',
          message: 'Too many failed login attempts; temporarily locked.',
          retryAfterMs,
        };
      }
      this.setFailureState(failures, failureKey, {
        failedAttempts,
        lockedUntil: 0,
        expiresAt: now + FAILURE_WINDOW_MS,
      }, maxBuckets);
      return {
        ok: false,
        status: 401,
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid username or password.',
      };
    }

    failures.delete(failureKey);
    return {ok:true,record};
  }

  reauthenticate(session:DashboardSession,password:string):{ok:true}|AuthFailure {
    if(this.sessions.get(session.sessionId)!==session)return {ok:false,status:403,code:'REAUTH_FAILED',message:'Session is no longer valid.'};
    const result=this.checkCredentials(
      session.username,
      password,
      this.reauthFailures,
      session.sessionId,
      MAX_REAUTH_FAILURE_BUCKETS,
    );
    return result.ok?{ok:true}:{...result,status:result.status===401?403:result.status};
  }

  login(username:string,password:string,source=DEFAULT_AUTH_SOURCE):{ok:true;session:DashboardSession;setCookie:string}|AuthFailure {
    const failureKey=this.loginFailureKey(source,username);
    const result=this.checkCredentials(
      username,
      password,
      this.loginFailures,
      failureKey,
      MAX_LOGIN_FAILURE_BUCKETS,
      source,
    );
    if(!result.ok)return result;
    const {record}=result;const now=this.now();
    this.sweepSessions();
    while (this.sessions.size >= MAX_SESSIONS) {
      const oldest = this.sessions.keys().next().value;
      if (!oldest) break;
      this.sessions.delete(oldest);
    }
    const session: DashboardSession = {
      sessionId: randomBytes(32).toString('hex'),
      username: record.username,
      csrfToken: randomBytes(24).toString('hex'),
      createdAt: now,
      lastSeenAt: now,
    };
    this.sessions.set(session.sessionId, session);
    return {
      ok: true,
      session,
      setCookie: `${this.cookieName}=${session.sessionId}; HttpOnly; SameSite=Strict; Path=/`,
    };
  }

  isActive(session: DashboardSession) {
    this.sweepSessions();
    return this.sessions.get(session.sessionId) === session;
  }

  getSession(req: IncomingMessage): DashboardSession | null {
    this.sweepSessions();
    const cookies = parseCookies(req.headers.cookie);
    const id = cookies[this.cookieName];
    if (!id) return null;
    const session = this.sessions.get(id);
    if (!session) return null;
    const now = this.now();
    if (now - session.lastSeenAt > IDLE_TTL_MS || now - session.createdAt > ABSOLUTE_TTL_MS) {
      this.sessions.delete(id);
      return null;
    }
    session.lastSeenAt = now;
    return session;
  }

  logout(req: IncomingMessage): string {
    const cookies = parseCookies(req.headers.cookie);
    const id = cookies[this.cookieName];
    if (id) this.sessions.delete(id);
    return `${this.cookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
  }

  private sweepSessions(): void {
    const now = this.now();
    for (const [id, session] of this.sessions) {
      if (now - session.lastSeenAt > IDLE_TTL_MS || now - session.createdAt > ABSOLUTE_TTL_MS) {
        this.sessions.delete(id);
      }
    }
  }

  private sweepFailureStates(failures:Map<string,AuthFailureState>,now:number):void {
    for (const [key, state] of failures) {
      if (now >= state.expiresAt) failures.delete(key);
    }
  }

  private loginSourcePrefix(source: string): string {
    return `${source.length}:${source}:`;
  }

  private loginFailureKey(source:string,username:string):string {
    return this.loginSourcePrefix(source) + username;
  }

  private setFailureState(
    failures:Map<string,AuthFailureState>,
    key:string,
    state:AuthFailureState,
    maxBuckets:number,
  ):void {
    failures.delete(key);
    // Evict before insertion so the newly recorded failure cannot evict itself.
    if (failures.size >= maxBuckets) {
      const now = this.now();
      const unlocked = [...failures].find(([, candidate]) => candidate.lockedUntil <= now);
      const victim = unlocked?.[0] ?? failures.keys().next().value;
      if (victim !== undefined) failures.delete(victim);
    }
    failures.set(key,state);
  }
}
