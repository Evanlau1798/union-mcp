import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  CSRF_HEADER_NAME,
  DashboardAuthManager,
  isValidLocalHostHeader,
  verifyMutationHeaders,
  writeAuthFile,
} from '../dist/dashboard-auth.js';

test('DashboardAuthManager enforces scrypt credentials, scoped lockout after 5 failures, and session expiry', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'union-dash-auth-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const authPath = path.join(dir, 'auth.json');
  let now = 1_700_000_000_000;
  const auth = new DashboardAuthManager(authPath, { now: () => now });
  assert.equal(auth.isConfigured(), false);
  assert.equal(auth.login('admin', 'password123').code, 'AUTH_NOT_CONFIGURED');

  writeAuthFile(authPath, 'admin', 'StrongPass#2026', now);
  assert.equal(auth.isConfigured(), true);

  for (let i = 0; i < 4; i++) {
    const fail = auth.login('admin', 'wrong-pass', 'client-a');
    assert.equal(fail.ok, false);
    assert.equal(fail.status, 401);
  }
  const locked = auth.login('admin', 'wrong-pass', 'client-a');
  assert.equal(locked.ok, false);
  assert.equal(locked.status, 429);
  assert.equal(locked.code, 'AUTH_LOCKED');
  assert.ok(locked.retryAfterMs >= 5 * 60 * 1000);
  assert.ok(locked.retryAfterMs <= 5 * 60 * 1000 + 30 * 1000);

  // Even correct password is rejected while locked
  const duringLock = auth.login('admin', 'StrongPass#2026', 'client-a');
  assert.equal(duringLock.ok, false);
  assert.equal(duringLock.code, 'AUTH_LOCKED');

  // Advance past the 5 min lockout and its maximum random jitter.
  now += 5 * 60 * 1000 + 30 * 1000 + 10;
  const ok = auth.login('admin', 'StrongPass#2026', 'client-a');
  assert.equal(ok.ok, true);
  assert.match(ok.setCookie, /HttpOnly/);
  assert.match(ok.setCookie, /SameSite=Strict/);

  const cookieHeader = ok.setCookie.split(';')[0];
  const fakeReq = { headers: { cookie: cookieHeader } };
  assert.equal(auth.getSession(fakeReq)?.username, 'admin');

  // Idle timeout expires session
  now += 8 * 60 * 60 * 1000 + 1;
  assert.equal(auth.getSession(fakeReq), null);
});

test('DashboardAuthManager isolates login throttles by source and username from session reauthentication', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'union-dash-auth-scope-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const authPath = path.join(dir, 'auth.json');
  writeAuthFile(authPath, 'admin', 'StrongPass#2026');
  const auth = new DashboardAuthManager(authPath);
  const established = auth.login('admin', 'StrongPass#2026', 'legitimate-client');
  assert.equal(established.ok, true);

  let attackerResult;
  for (let i = 0; i < 5; i++) attackerResult = auth.login('admin', 'wrong-pass', 'attacker-client');
  assert.equal(attackerResult.code, 'AUTH_LOCKED');
  assert.ok(auth.getLockoutRemainingMs('attacker-client') > 0);
  assert.equal(auth.login('admin', 'StrongPass#2026', 'other-client').ok, true);
  assert.equal(auth.reauthenticate(established.session, 'StrongPass#2026').ok, true);

  let otherUsernameResult;
  for (let i = 0; i < 5; i++) otherUsernameResult = auth.login('not-admin', 'wrong-pass', 'legitimate-client');
  assert.equal(otherUsernameResult.code, 'AUTH_LOCKED');
  assert.equal(auth.getLockoutRemainingMs('legitimate-client'), 0);
  assert.equal(auth.login('admin', 'StrongPass#2026', 'legitimate-client').ok, true);
});

test('many names from one source cannot exhaust counters or disable throttling for new logins', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'union-dash-auth-limit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const authPath = path.join(dir, 'auth.json');
  writeAuthFile(authPath, 'admin', 'StrongPass#2026');
  let now = Date.now();
  const auth = new DashboardAuthManager(authPath, { now: () => now });
  for (let i = 0; i < 8; i++) auth.login('name-' + i, 'wrong-pass', 'noisy');
  assert.equal(auth.login('another', 'wrong-pass', 'noisy').status, 429);
  assert.equal(auth.login('admin', 'StrongPass#2026', 'independent').ok, true);
  now += 5 * 60 * 1000 + 1;
  assert.equal(auth.login('admin', 'StrongPass#2026', 'noisy').ok, true);
});

test('a full set of locked sources still tracks failures for the next source', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'union-dash-auth-capacity-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const authPath = path.join(dir, 'auth.json');
  writeAuthFile(authPath, 'admin', 'StrongPass#2026');
  const auth = new DashboardAuthManager(authPath, { now: () => 0 });
  // Seed full capacity without performing thousands of password derivations.
  for (let i = 0; i < 512; i++) {
    auth.loginFailures.set('locked-' + i, { failedAttempts: 0, lockedUntil: 10000, expiresAt: 10000 });
  }
  for (let i = 0; i < 4; i++) assert.equal(auth.login('admin', 'wrong-pass', 'new').status, 401);
  assert.equal(auth.login('admin', 'wrong-pass', 'new').status, 429);
  assert.equal(auth.login('admin', 'StrongPass#2026', 'new').status, 429);
  assert.equal(auth.login('admin', 'StrongPass#2026', 'independent').ok, true);
  assert.equal(auth.loginFailures.size, 512);
  // With a partial counter available, keep older locks intact.
  auth.login('admin', 'wrong-pass', 'partial');
  const oldestLock = auth.loginFailures.keys().next().value;
  auth.login('admin', 'wrong-pass', 'other');
  assert.ok(auth.loginFailures.has(oldestLock));
  assert.equal(auth.loginFailures.size, 512);
});

test('DashboardAuthManager expires partial login failure counters', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'union-dash-auth-expiry-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const authPath = path.join(dir, 'auth.json');
  let now = 1_700_000_000_000;
  writeAuthFile(authPath, 'admin', 'StrongPass#2026', now);
  const auth = new DashboardAuthManager(authPath, { now: () => now });
  for (let i = 0; i < 4; i++) {
    assert.equal(auth.login('admin', 'wrong-pass', 'client-a').status, 401);
  }
  now += 5 * 60 * 1000 + 1;
  assert.equal(auth.login('admin', 'wrong-pass', 'client-a').status, 401);
});

test('verifyMutationHeaders blocks DNS rebinding, cross-origin, cross-site, and invalid CSRF tokens', () => {
  assert.equal(isValidLocalHostHeader('127.0.0.1:28330', 28330), true);
  assert.equal(isValidLocalHostHeader('localhost:28330', 28330), true);
  assert.equal(isValidLocalHostHeader('evil.example:28330', 28330), false);
  assert.equal(isValidLocalHostHeader('192.168.1.5:28330', 28330), false);

  const session = {
    sessionId: 's1',
    username: 'admin',
    csrfToken: 'expected-csrf-token',
    createdAt: 1,
    lastSeenAt: 1,
  };

  assert.equal(
    verifyMutationHeaders({ headers: { host: 'evil.example:28330' } }, 28330, session).code,
    'INVALID_HOST',
  );
  assert.equal(
    verifyMutationHeaders({ headers: { host: '127.0.0.1:28330', origin: 'https://attacker.test' } }, 28330, session).code,
    'INVALID_ORIGIN',
  );
  assert.equal(
    verifyMutationHeaders({
      headers: { host: '127.0.0.1:28330', origin: 'http://127.0.0.1:28330', 'sec-fetch-site': 'cross-site' },
    }, 28330, session).code,
    'CROSS_SITE_REFUSED',
  );
  assert.equal(
    verifyMutationHeaders({
      headers: { host: '127.0.0.1:28330', origin: 'http://127.0.0.1:28330', 'sec-fetch-site': 'same-origin' },
    }, 28330, session).code,
    'INVALID_CSRF',
  );
  assert.equal(
    verifyMutationHeaders({
      headers: {
        host: '127.0.0.1:28330',
        origin: 'http://127.0.0.1:28330',
        'sec-fetch-site': 'same-origin',
        [CSRF_HEADER_NAME]: 'expected-csrf-token',
      },
    }, 28330, session).ok,
    true,
  );
});
