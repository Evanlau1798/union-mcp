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

test('DashboardAuthManager enforces scrypt credentials, lockout after 5 failures, and session expiry', async (t) => {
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
    const fail = auth.login('admin', 'wrong-pass');
    assert.equal(fail.ok, false);
    assert.equal(fail.status, 401);
  }
  const locked = auth.login('admin', 'wrong-pass');
  assert.equal(locked.ok, false);
  assert.equal(locked.status, 429);
  assert.equal(locked.code, 'AUTH_LOCKED');

  // Even correct password is rejected while locked
  const duringLock = auth.login('admin', 'StrongPass#2026');
  assert.equal(duringLock.ok, false);
  assert.equal(duringLock.code, 'AUTH_LOCKED');

  // Advance past 5 min lockout
  now += 5 * 60 * 1000 + 10;
  const ok = auth.login('admin', 'StrongPass#2026');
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
