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
    for (const auto_close_minutes of [0, null, '30', 'forever', 1441]) {
      assert.equal((await change({ ...enable, auto_close_minutes })).status, 400);
    }
    const before = Date.now();
    const start = await change(enable);
    assert.equal(start.status, 200);
    const info = await start.json();
    assert.ok(info.until >= before + 8 * 3600000 && info.until <= Date.now() + 8 * 3600000);
    assert.equal(info.url, 'https://' + address + ':' + server.port);
    const plain = info.url.replace('https:', 'http:');
    for (const method of ['GET', 'HEAD']) {
      const jump = await fetch(plain, { method, redirect: 'manual' });
      assert.equal(jump.status, 307);
      assert.equal(jump.headers.get('location'), info.url + '/');
      assert.equal(jump.headers.get('cache-control'), 'no-store');
      assert.equal(jump.headers.get('set-cookie'), null);
      assert.equal(await jump.text(), '');
    }
    for (const [path, method] of [['/api/auth/me', 'GET'], ['/', 'POST'], ['/?token=test', 'GET']]) {
      const denied = await fetch(plain + path, { method, redirect: 'manual' });
      assert.equal(denied.status, 403);
      assert.equal(denied.headers.get('location'), null);
      assert.equal(await denied.text(), '');
    }
    const remote = (path, body, extra = {}, method = body ? 'POST' : 'GET') =>
      new Promise((resolve, reject) => {
        const req = request(
          info.url + path,
          {
            method,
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
    assert.equal((await remote('/api/discovery', null, {origin:'https://union-mcp.evanlau1798.com'})).status,403);
    assert.equal((await remote('/api/site-theme', {theme:'dark'}, mobile, 'PUT')).status,403);
    assert.equal((await remote('/api/language', {language:'ja'}, mobile, 'PUT')).status,200);
    const shared = await fetch(server.url+'/api/language', {headers:local});
    assert.deepEqual(await shared.json(),{language:'ja',resolved:'ja'});
    assert.equal((await remote('/api/lan', enable, mobile)).status, 403);
    assert.equal((await remote('/api/auth/logout', {}, { cookie: mobile.cookie })).status, 403);
    const stream = await remote('/api/stream', null, mobile);
    assert.equal(stream.statusCode, 200);
    const closed = new Promise((resolve) => stream.once('close', resolve));
    stream.resume();
    assert.equal((await change({ enabled: false })).status, 200);
    await closed;
    await assert.rejects(remote('/api/auth/me'), { code: 'ECONNREFUSED' });
    const timed = await change({ ...enable, auto_close_minutes: 30 });
    assert.equal(timed.status, 200);
    const { until } = await timed.json();
    assert.ok(until - Date.now() > 29 * 60000 && until - Date.now() <= 30 * 60000);
    assert.equal((await read()).until, until);
    await change({ enabled: false });
    const open = await change({ ...enable, auto_close_minutes: 'never' });
    assert.equal(open.status, 200);
    assert.equal((await open.json()).until, null);
    assert.equal((await read()).until, null);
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
    for (const cause of ['expiry', 'network', 'manual']) {
      const { url, fingerprint } = await lan.change(network.address, cause === 'expiry' ? 30 : 'never');
      const response = await new Promise((resolve, reject) => {
        request(url, { rejectUnauthorized: false, agent: false }, resolve).on('error', reject).end();
      });
      response.resume();
      const closed = new Promise((resolve) => response.once('close', () => resolve(true)));
      if (cause === 'expiry') {
        t.mock.timers.tick(30 * 60000 - 1);
        assert.equal((await lan.status()).enabled, true);
        t.mock.timers.tick(1);
      } else {
        t.mock.timers.tick(2 * 86400000);
        assert.equal((await lan.status()).enabled, true);
        if (cause === 'network') changed();
        else {
          t.mock.timers.tick(18 * 86400000);
          const end = Date.now() + 10000;
          while ((await lan.status()).fingerprint === fingerprint && Date.now() < end) await delay(50);
          const renewed = await lan.status();
          assert.equal(renewed.enabled, true);
          assert.notEqual(renewed.fingerprint, fingerprint);
          const fresh = await new Promise((resolve, reject) => {
            request(url, { rejectUnauthorized: false, agent: false }, resolve).on('error', reject).end();
          });
          assert.equal(fresh.socket.getPeerCertificate().fingerprint256, renewed.fingerprint);
          fresh.destroy();
          await lan.change();
        }
      }
      assert.equal(await Promise.race([closed, delay(500, false)]), true, cause + ' left a live stream');
    }
  },
);

test('only a permanent LAN session on the same private network resumes after update', {
  skip: process.platform !== 'win32', timeout: 45000,
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'lan-update-'));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const file = join(dir,'resume.json');
  const network = { address:'127.0.0.2', prefix:8, name:'test', profile:'home' };
  const local = (profile='home') => {
    const lan = new DashboardLan(()=>0,()=>((_req,res)=>res.end()),async()=>[{...network,profile}],async()=>()=>{});
    t.after(()=>lan.close());
    return lan;
  };
  const first = local();
  await first.change(network.address,'never');
  first.close(file);
  const next = local();
  await next.resume(file);
  assert.equal((await next.status()).enabled,true);
  assert.equal((await next.status()).until,null);
  const duplicate = local();
  await duplicate.resume(file);
  assert.equal((await duplicate.status()).enabled,false);
  next.close(file);
  const other = local('public');
  await other.resume(file);
  assert.equal((await other.status()).enabled,false);
  await duplicate.resume(file);
  assert.equal((await duplicate.status()).enabled,false);
  await duplicate.change(network.address,30);
  duplicate.close(file);
  const timed = local();
  await timed.resume(file);
  assert.equal((await timed.status()).enabled,false);
});
