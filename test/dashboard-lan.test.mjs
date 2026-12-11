import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:https';
import { DashboardLan, sameSubnet } from '../dist/dashboard-lan.js';
import { serveDashboard } from '../dist/dashboard-server.js';
import { writeAuthFile } from '../dist/dashboard-auth.js';

test('LAN access stays inside the selected IPv4 prefix', () => {
  const network = { address: '192.168.20.132', prefix: 25 };
  assert.equal(sameSubnet(network, '192.168.20.200'), true);
  assert.equal(sameSubnet(network, '192.168.20.127'), false);
  assert.equal(sameSubnet(network, '::1'), false);
});

test(
  'temporary LAN listener requires local confirmation, isolates sessions and closes live connections',
  {
    skip: process.platform !== 'win32',
    timeout: 45000,
  },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'dashboard-lan-'));
    const authPath = join(dir, 'auth.json');
    const credentials = { username: 'operator', password: 'DashboardTest#2026' };
    writeAuthFile(authPath, credentials.username, credentials.password);
    const address = '127.0.0.2';
    let profile = 'home';
    const server = await serveDashboard({
      port: 0,
      repoRoot: dir,
      artifactsRoot: dir,
      authPath,
      dbPath: join(dir, 'telemetry.sqlite'),
      autostartPath: join(dir, 'start.json'),
      managedServicesPath: join(dir, 'services.json'),
      staticDir: dir,
      services: {
        async listStatuses() {
          return [];
        },
      },
      lanInterfaces: async () => [{ address, prefix: 8, name: 'Test', profile }],
    });
    t.after(async () => {
      await server.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    });
    const endpoint = server.url + '/api/lan';
    const headers = { origin: server.url, 'content-type': 'application/json' };
    const login = await fetch(server.url + '/api/auth/login', { method: 'POST', headers, body: JSON.stringify(credentials) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const local = { ...headers, cookie, 'x-union-csrf': (await login.json()).csrf_token };
    const change = (body, auth = local) => fetch(endpoint, { method: 'POST', headers: auth, body: JSON.stringify(body) });
    assert.equal((await fetch(endpoint)).status, 401);
    const read = async () => (await fetch(endpoint, { headers: local })).json();
    assert.equal((await read()).enabled, false);
    const enable = { enabled: true, address, password: credentials.password };
    assert.equal((await change(enable, { ...headers, cookie })).status, 403);
    assert.equal((await change({ ...enable, password: 'wrong' })).status, 403);
    assert.equal((await change({ ...enable, address: '0.0.0.0' })).status, 400);
    const start = await change(enable);
    assert.equal(start.status, 200);
    const info = await start.json();
    assert.equal(info.url, 'https://' + address + ':' + server.port);
    const remote = (path, body, extra = {}) =>
      new Promise((resolve, reject) => {
        const req = request(
          info.url + path,
          {
            method: body ? 'POST' : 'GET',
            rejectUnauthorized: false,
            agent: false,
            headers: { origin: info.url, 'content-type': 'application/json', ...extra },
          },
          (res) => {
            if (path === '/api/stream') {
              resolve(res);
              return;
            }
            const fingerprint = res.socket.getPeerCertificate().fingerprint256;
            let text = '';
            res.on('data', (d) => {
              text += d;
            });
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text, fingerprint }));
          },
        );
        req.on('error', reject);
        req.end(body ? JSON.stringify(body) : undefined);
      });
    const me = await remote('/api/auth/me');
    assert.equal(me.fingerprint, info.fingerprint);
    assert.ok(!me.text.includes('project_root') && !me.text.includes('init_command'));
    assert.equal((await remote('/api/overview', null, { cookie })).status, 401);
    assert.equal((await remote('/api/auth/login', credentials, { origin: server.url })).status, 403);
    assert.equal((await remote('/api/auth/login', credentials, { host: 'localhost:' + server.port })).status, 403);
    const logged = await remote('/api/auth/login', credentials);
    assert.equal(logged.status, 200);
    const secure = logged.headers['set-cookie'][0];
    assert.match(secure, /; Secure/);
    const mobile = { cookie: secure.split(';')[0], 'x-union-csrf': JSON.parse(logged.text).csrf_token };
    assert.equal((await remote('/api/overview', null, mobile)).status, 200);
    assert.equal((await remote('/api/lan', enable, mobile)).status, 403);
    assert.equal((await remote('/api/auth/logout', {}, { cookie: mobile.cookie })).status, 403);
    const stream = await remote('/api/stream', null, mobile);
    assert.equal(stream.statusCode, 200);
    const closed = new Promise((resolve) => stream.once('close', resolve));
    stream.resume();
    assert.equal((await change({ enabled: false })).status, 200);
    await closed;
    await assert.rejects(remote('/api/auth/me'), { code: 'ECONNREFUSED' });
    assert.equal((await change(enable)).status, 200);
    assert.equal((await remote('/api/overview', null, mobile)).status, 401);
    profile = 'other';
    assert.equal((await read()).enabled, false);
    await assert.rejects(remote('/api/auth/me'), { code: 'ECONNREFUSED' });
  },
);

test(
  'LAN deadline and Windows network notifications revoke existing streams without a status poll',
  { skip: process.platform !== 'win32', timeout: 30000 },
  async (t) => {
    let changed;
    const network = { address: '127.0.0.2', prefix: 8, name: 'test', profile: 'home' };
    const { createServer } = await import('node:net');
    const reserve = createServer();
    await new Promise((resolve) => reserve.listen(0, network.address, resolve));
    const port = reserve.address().port;
    await new Promise((resolve) => reserve.close(resolve));
    const lan = new DashboardLan(
      () => port,
      () => (_req, res) => {
        res.writeHead(200);
        res.write('live');
      },
      async () => [network],
      async (notify) => {
        changed = notify;
        return () => {};
      },
    );
    t.after(() => lan.close());
    const delay = (await import('node:timers/promises')).setTimeout;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    for (const cause of ['expiry', 'network']) {
      const { url } = await lan.change(network.address);
      const response = await new Promise((resolve, reject) => {
        request(url, { rejectUnauthorized: false, agent: false }, resolve).on('error', reject).end();
      });
      response.resume();
      const closed = new Promise((resolve) => response.once('close', () => resolve(true)));
      if (cause === 'expiry') t.mock.timers.tick(8 * 3600000);
      else changed();
      assert.equal(await Promise.race([closed, delay(500, false)]), true, cause + ' left a live stream');
    }
  },
);
