import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { detectPortableInstall, runSystemUninstall, serveSystemUninstall } from '../dist/dashboard-uninstall.js';
import { previewAllows } from '../dist/dashboard-preview.js';
import { Readable } from 'node:stream';

const PS = 'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
const UNINSTALL_PS1 = path.resolve('scripts', 'uninstall.ps1');

function svc(name){return {name,executable:PS,identity_arguments:['fixture-'+name]};}

// Keep fixture roots canonical even when the runner exposes an 8.3 TEMP path.
function fixtureDir(prefix) {
  return realpathSync.native(mkdtempSync(path.join(tmpdir(), prefix)));
}

function makePortableLayout(t, opts = {}) {
  const base = fixtureDir('union-uninst-');
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const installRoot = path.join(base, 'Union MCP');
  const runtime = opts.versioned
    ? path.join(installRoot, 'versions', 'a'.repeat(40), 'runtime')
    : path.join(installRoot, 'runtime');
  const data = path.join(installRoot, 'data');
  mkdirSync(path.join(runtime, 'scripts'), { recursive: true });
  for(const file of ['manage-service.ps1','load-service-native.ps1','ServiceIdentity.cs','ServiceNative.cs']) writeFileSync(path.join(runtime,'scripts',file),'# synthetic');
  mkdirSync(path.join(data, 'dashboard'), { recursive: true });
  writeFileSync(path.join(installRoot, 'Union MCP.exe'), 'synthetic-launcher');
  if (opts.versioned) writeFileSync(path.join(installRoot, 'current.txt'), 'a'.repeat(40));
  writeFileSync(path.join(runtime, 'node.exe'), 'synthetic-node');
  writeFileSync(path.join(data, 'dashboard', 'auth.json'), '{"username":"demo"}');
  writeFileSync(path.join(data, 'union-autostart.json'), JSON.stringify({ services: [] }));
  writeFileSync(path.join(data, 'union-update.json'), JSON.stringify({
    portable_root: installRoot,
    startup_config: path.join(data, 'union-autostart.json'),
    targets: [],
  }));
  return { base, installRoot, runtime, data };
}

test('detectPortableInstall identifies valid portable layouts and rejects source checkouts', t => {
  const flat = makePortableLayout(t);
  assert.deepEqual(detectPortableInstall(flat.runtime, flat.data), {
    portable: true,
    installRoot: flat.installRoot,
  });

  const versioned = makePortableLayout(t, { versioned: true });
  assert.deepEqual(detectPortableInstall(versioned.runtime, versioned.data), {
    portable: true,
    installRoot: versioned.installRoot,
  });

  const repo = fixtureDir('union-uninst-repo-');
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  mkdirSync(path.join(repo, '.git'));
  mkdirSync(path.join(repo, '.artifacts'));
  writeFileSync(path.join(repo, 'package.json'), '{"name":"union-mcp"}');
  assert.deepEqual(detectPortableInstall(repo, path.join(repo, '.artifacts')), {
    portable: false,
    installRoot: null,
  });
});

test('preview mode blocks /api/system/uninstall', () => {
  assert.equal(previewAllows('onboarding', '/api/system/uninstall', 'POST'), false);
  assert.equal(previewAllows('work', '/api/system/uninstall', 'POST'), false);
  assert.equal(previewAllows(undefined, '/api/system/uninstall', 'POST'), true);
});

test('scripts/uninstall.ps1 removes portable install with data when -RemoveData is set and preserves data otherwise', { skip: process.platform !== 'win32' }, t => {
  // Case 1: RemoveData = true -> deletes entire portable install root
  const full = makePortableLayout(t, { versioned: true });
  const outFull = execFileSync(PS, [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', UNINSTALL_PS1,
    '-ArtifactsRoot', full.data,
    '-InstallRoot', full.installRoot,
    '-RemoveData', '-SkipTask', '-SkipShortcut', '-SkipProtocol',
  ], { encoding: 'utf8', windowsHide: true });
  const parsedFull = JSON.parse(outFull.trim());
  assert.equal(parsedFull.ok, true);
  assert.equal(parsedFull.removed_data, true);
  assert.equal(parsedFull.removed_install, true);
  assert.equal(existsSync(full.installRoot), false);

  // Case 2: RemoveData = false -> removes program binaries/runtime/versions, preserves data/
  const keep = makePortableLayout(t, { versioned: true });
  const outKeep = execFileSync(PS, [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', UNINSTALL_PS1,
    '-ArtifactsRoot', keep.data,
    '-InstallRoot', keep.installRoot,
    '-SkipTask', '-SkipShortcut', '-SkipProtocol',
  ], { encoding: 'utf8', windowsHide: true });
  const parsedKeep = JSON.parse(outKeep.trim());
  assert.equal(parsedKeep.ok, true);
  assert.equal(parsedKeep.removed_data, false);
  assert.equal(parsedKeep.removed_install, true);
  assert.equal(existsSync(path.join(keep.installRoot, 'Union MCP.exe')), false);
  assert.equal(existsSync(path.join(keep.installRoot, 'current.txt')), false);
  assert.equal(existsSync(path.join(keep.installRoot, 'versions')), false);
  assert.equal(existsSync(path.join(keep.data, 'dashboard', 'auth.json')), true);
});

test('scripts/uninstall.ps1 refuses to delete a git repo or source directory', { skip: process.platform !== 'win32' }, t => {
  const repo = fixtureDir('union-uninst-guard-');
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  mkdirSync(path.join(repo, '.git'));
  writeFileSync(path.join(repo, 'package.json'), '{"name":"union-mcp"}');
  assert.throws(() => {
    execFileSync(PS, [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', UNINSTALL_PS1,
      '-ArtifactsRoot', repo,
      '-RemoveData', '-SkipTask', '-SkipShortcut', '-SkipProtocol',
    ], { encoding: 'utf8', windowsHide: true, stdio: 'pipe' });
  });
  assert.equal(existsSync(path.join(repo, 'package.json')), true);
});

test('runSystemUninstall stops non-dashboard services, signals tray, and schedules detached temp cleanup', async t => {
  const layout = makePortableLayout(t);
  writeFileSync(path.join(layout.runtime, 'scripts', 'uninstall.ps1'), '# synthetic uninstall script\n');
  const managedPath = path.join(layout.data, 'dashboard', 'managed-services.json');
  const autostartPath = path.join(layout.data, 'union-autostart.json');
  writeFileSync(managedPath, JSON.stringify({
    services: [
      svc('union-dashboard'),
      svc('union-tray'),
      svc('union-http-gemini'),
    ],
  }));
  writeFileSync(autostartPath, JSON.stringify({
    services: [
      svc('union-dashboard'),
      svc('cloudflare-tunnel-gemini'),
    ],
  }));

  const stopped = [];
  let traySignaled = false;
  let spawned = null;
  const result = await runSystemUninstall({
    repoRoot: layout.runtime,
    artifactsRoot: layout.data,
    managedServicesPath: managedPath,
    autostartPath,
    removeData: true,inspectData:async()=>true,
    services: {
      listStatuses: async () => [],
      startService: async () => ({ started: true }),
      stopService: async (file, name) => { stopped.push({ file, name }); return { stopped: true }; },
      restartService: async () => ({ started: true }),
    },
    signalTrayShutdown: async () => { traySignaled = true; return true; },
    spawnImpl: (exe, args, opts) => {
      spawned = { exe, args, opts };
      const child = new EventEmitter();
      child.unref = () => {};
      queueMicrotask(() => child.emit('spawn'));
      return child;
    },
  });

  assert.equal(result.uninstalling, true);
  assert.equal(result.state, 'accepted');
  assert.equal(result.remove_data, true);
  assert.equal(result.portable, true);
  assert.equal(traySignaled, true);
  assert.deepEqual(stopped.map(s => s.name).sort(), ['cloudflare-tunnel-gemini', 'union-http-gemini', 'union-tray']);
  assert.ok(spawned);
  assert.equal(spawned.opts.detached, true);
  assert.equal(spawned.opts.cwd, tmpdir());
  assert.ok(spawned.args.includes('-RemoveData'));
  assert.ok(spawned.args.includes('-SelfDelete'));
  const scriptIdx = spawned.args.indexOf('-File');
  assert.ok(scriptIdx >= 0);
  const tempScript = spawned.args[scriptIdx + 1];
  assert.ok(tempScript.startsWith(tmpdir()));
  assert.equal(readFileSync(tempScript, 'utf8'), '# synthetic uninstall script\n');
  rmSync(tempScript, { force: true });
});

test('uninstall refuses a source checkout and its nested artifacts before stopping or deleting anything', { skip: process.platform !== 'win32' }, async t => {
  const repo = fixtureDir('union-uninst-source-');
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  mkdirSync(path.join(repo, '.git'));
  const artifacts = path.join(repo, '.artifacts');
  mkdirSync(path.join(artifacts, 'dashboard'), { recursive: true });
  mkdirSync(path.join(repo, 'scripts'));
  writeFileSync(path.join(artifacts, 'union-autostart.json'), JSON.stringify({ services: [svc('union-http-test')] }));
  const sentinel = path.join(artifacts, 'keep.txt');
  writeFileSync(sentinel, 'source fixture');
  writeFileSync(path.join(repo, 'scripts', 'uninstall.ps1'), '# synthetic');
  let sideEffects = 0;
  let tempScript;
  await assert.rejects(runSystemUninstall({
    repoRoot: repo, artifactsRoot: artifacts,
    managedServicesPath: path.join(artifacts, 'dashboard', 'managed-services.json'),
    autostartPath: path.join(artifacts, 'union-autostart.json'), removeData: true,
    services: {
      listStatuses: async () => [], startService: async () => ({}),
      stopService: async () => { sideEffects++; return { stopped: true }; },
      restartService: async () => ({}),
    },
    signalTrayShutdown: async () => { sideEffects++; return true; },
    spawnImpl: (_exe, args) => {
      sideEffects++; tempScript = args[args.indexOf('-File') + 1];
      return { unref() {} };
    },
  }).finally(() => { if (tempScript) rmSync(tempScript, { force: true }); }));
  assert.equal(sideEffects, 0);
  assert.throws(() => execFileSync(PS, [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', UNINSTALL_PS1,
    '-ArtifactsRoot', artifacts, '-RemoveData', '-SkipTask', '-SkipShortcut', '-SkipProtocol',
  ], { encoding: 'utf8', windowsHide: true, stdio: 'pipe' }));
  assert.equal(readFileSync(sentinel, 'utf8'), 'source fixture');
});

test('uninstall refuses data paths unrelated to the portable installation', t => {
  const layout = makePortableLayout(t);
  const other = path.join(layout.base, 'unrelated-data');
  mkdirSync(other);
  writeFileSync(path.join(other, 'union-update.json'), JSON.stringify({
    portable_root: layout.installRoot, startup_config: path.join(other, 'union-autostart.json'),
  }));
  assert.deepEqual(detectPortableInstall(layout.runtime, other), { portable: false, installRoot: null });
});

function makeLegacyLayout(t, sourceAncestor) {
  const base = fixtureDir('union-uninst-legacy-');
  t.after(() => rmSync(base, { recursive: true, force: true }));
  if (sourceAncestor) mkdirSync(path.join(base, '.git'));
  const data = path.join(base, sourceAncestor ? '.artifacts' : 'union-data');
  const installRoot = path.join(data, 'updates', 'portable');
  const runtime = path.join(installRoot, 'runtime');
  mkdirSync(runtime, { recursive: true });
  writeFileSync(path.join(installRoot, 'Union MCP.exe'), 'synthetic-launcher');
  writeFileSync(path.join(runtime, 'node.exe'), 'synthetic-node');
  writeFileSync(path.join(data, 'union-update.json'), JSON.stringify({
    portable_root: installRoot, startup_config: path.join(data, 'union-autostart.json'),
  }));
  writeFileSync(path.join(data, 'union-autostart.json'), JSON.stringify({ services: [] }));
  return { data, installRoot, runtime };
}

test('uninstall rejects a valid-looking legacy install nested inside source repository artifacts', { skip: process.platform !== 'win32' }, t => {
  const layout = makeLegacyLayout(t, true);
  const sentinel = path.join(layout.data, 'unrelated-project-artifact.txt');
  writeFileSync(sentinel, 'keep me');
  assert.deepEqual(detectPortableInstall(layout.runtime, layout.data), { portable: false, installRoot: null });
  assert.throws(() => execFileSync(PS, [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', UNINSTALL_PS1,
    '-ArtifactsRoot', layout.data, '-InstallRoot', layout.installRoot, '-RemoveData',
    '-SkipTask', '-SkipShortcut', '-SkipProtocol',
  ], { encoding: 'utf8', windowsHide: true, stdio: 'pipe' }));
  assert.equal(readFileSync(sentinel, 'utf8'), 'keep me');
  assert.equal(existsSync(path.join(layout.runtime, 'node.exe')), true);
});

test('a dedicated legacy data directory remains a supported uninstall layout', { skip: process.platform !== 'win32' }, t => {
  const layout = makeLegacyLayout(t, false);
  assert.deepEqual(detectPortableInstall(layout.runtime, layout.data), { portable: true, installRoot: layout.installRoot });
  const out = execFileSync(PS, [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', UNINSTALL_PS1,
    '-ArtifactsRoot', layout.data, '-InstallRoot', layout.installRoot, '-RemoveData',
    '-SkipTask', '-SkipShortcut', '-SkipProtocol',
  ], { encoding: 'utf8', windowsHide: true });
  assert.equal(JSON.parse(out.trim()).ok, true);
  assert.equal(existsSync(layout.data), false);
});

test('uninstall refuses a data junction outside the installation before scheduling cleanup', { skip: process.platform !== 'win32' }, t => {
  const layout = makePortableLayout(t);
  const external = path.join(layout.base, 'external-data');
  renameSync(layout.data, external);
  symlinkSync(external, layout.data, 'junction');
  assert.deepEqual(detectPortableInstall(layout.runtime, layout.data), { portable: false, installRoot: null });
  assert.equal(existsSync(path.join(external, 'dashboard', 'auth.json')), true);
});

test('uninstall does not launch cleanup when a managed service stop is unconfirmed', async t => {
  const layout = makePortableLayout(t);
  writeFileSync(path.join(layout.runtime, 'scripts', 'uninstall.ps1'), '# synthetic');
  const autostartPath = path.join(layout.data, 'union-autostart.json');
  const managedServicesPath = path.join(layout.data, 'dashboard', 'managed-services.json');
  writeFileSync(autostartPath, JSON.stringify({ services: [svc('union-http-test')] }));
  let launched = false;
  let tempScript;
  await assert.rejects(runSystemUninstall({
    repoRoot: layout.runtime, artifactsRoot: layout.data, autostartPath, managedServicesPath, removeData: true,inspectData:async()=>true,
    services: {
      listStatuses: async () => [], startService: async () => ({}),
      stopService: async () => ({ stopped: false }), restartService: async () => ({}),
    },
    signalTrayShutdown: async () => true,
    spawnImpl: (_exe, args) => {
      launched = true; tempScript = args[args.indexOf('-File') + 1];
      return { unref() {} };
    },
  }).finally(() => { if (tempScript) rmSync(tempScript, { force: true }); }));
  assert.equal(launched, false);
});

test('uninstall registration predicates distinguish two portable installations without touching the registry or tasks', { skip: process.platform !== 'win32' }, () => {
  const out = execFileSync(PS, ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop'\n$tokens=$null; $errors=$null\n$ast=[System.Management.Automation.Language.Parser]::ParseFile($env:UNION_UNINSTALL_TEST_SCRIPT,[ref]$tokens,[ref]$errors)\nif ($errors.Count) { throw 'Invalid script syntax' }\n$names=@('Test-SamePath','Test-OwnedStarter','Test-OwnedTaskAction','Test-OwnedProtocolCommand','Test-OwnedShortcut')\n$functions=$ast.FindAll({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $names -contains $n.Name},$false)\nif ($functions.Count -ne $names.Count) { throw 'Missing ownership predicates' }\nforeach ($f in $functions) { . ([scriptblock]::Create($f.Extent.Text)) }\n$a='C:\\Union MCP'\n$b='C:\\Union MCP-other'\n$start=Join-Path $a 'data\\union-autostart.json'\n$starter=Join-Path $a 'runtime\\scripts\\start-services.ps1'\n$otherStarter=Join-Path $b 'runtime\\scripts\\start-services.ps1'\n$otherStart=Join-Path $b 'data\\union-autostart.json'\nfunction TaskFixture($File,$Config) {\n  return [pscustomobject]@{Execute=(Join-Path $PSHOME 'powershell.exe'); Arguments=('-NoProfile -WindowStyle Hidden -File \"'+$File+'\" -ConfigPath \"'+$Config+'\"'); WorkingDirectory=([IO.Path]::GetDirectoryName($File))}\n}\n$owned=TaskFixture $starter $start\n$other=TaskFixture $otherStarter $otherStart\n$wrongConfig=TaskFixture $starter $otherStart\n$wrongStarter=TaskFixture $otherStarter $start\n$launcher=Join-Path $a 'Union MCP.exe'\n$otherLauncher=Join-Path $b 'Union MCP.exe'\n[pscustomobject]@{\n  ownTask=(Test-OwnedTaskAction $owned $a $start)\n  otherTask=(Test-OwnedTaskAction $other $a $start)\n  wrongConfig=(Test-OwnedTaskAction $wrongConfig $a $start)\n  wrongStarter=(Test-OwnedTaskAction $wrongStarter $a $start)\n  noInstallTask=(Test-OwnedTaskAction $owned '' $start)\n  ownProtocol=(Test-OwnedProtocolCommand ('\"'+$launcher+'\" \"%1\"') $a)\n  otherProtocol=(Test-OwnedProtocolCommand ('\"'+$otherLauncher+'\" \"%1\"') $a)\n  noInstallProtocol=(Test-OwnedProtocolCommand ('\"'+$launcher+'\" \"%1\"') '')\n  ownShortcut=(Test-OwnedShortcut ([pscustomobject]@{TargetPath=$launcher;Arguments=''}) $a (Join-Path $a 'data'))\n  otherShortcut=(Test-OwnedShortcut ([pscustomobject]@{TargetPath=$otherLauncher;Arguments=''}) $a (Join-Path $a 'data'))\n} | ConvertTo-Json -Compress"], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, UNION_UNINSTALL_TEST_SCRIPT: UNINSTALL_PS1 },
  });
  assert.deepEqual(JSON.parse(out.trim()), {
    ownTask: true, otherTask: false, wrongConfig: false, wrongStarter: false, noInstallTask: false,
    ownProtocol: true, otherProtocol: false, noInstallProtocol: false,
    ownShortcut: true, otherShortcut: false,
  });
});

test('clear-data uninstall preserves unexpected siblings in an otherwise verified installation', { skip: process.platform !== 'win32' }, t => {
  const layout = makePortableLayout(t);
  const marker = path.join(layout.installRoot, 'user-kept.txt');
  writeFileSync(marker, 'keep');
  const out = execFileSync(PS, [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', UNINSTALL_PS1,
    '-ArtifactsRoot', layout.data, '-InstallRoot', layout.installRoot,
    '-RemoveData', '-SkipTask', '-SkipShortcut', '-SkipProtocol',
  ], { encoding: 'utf8', windowsHide: true });
  assert.equal(JSON.parse(out.trim()).ok, true);
  assert.equal(readFileSync(marker, 'utf8'), 'keep');
  assert.equal(existsSync(layout.data), false);
  assert.equal(existsSync(layout.runtime), false);
});

test('uninstall reports a spawn failure and removes only its own temporary script', async t => {
  const layout = makePortableLayout(t);
  writeFileSync(path.join(layout.runtime, 'scripts', 'uninstall.ps1'), '# synthetic');
  const autostartPath = path.join(layout.data, 'union-autostart.json');
  let script;
  await assert.rejects(runSystemUninstall({
    repoRoot: layout.runtime, artifactsRoot: layout.data, autostartPath,
    managedServicesPath: path.join(layout.data, 'dashboard', 'managed-services.json'), removeData: true,inspectData:async()=>true,
    services: {
      listStatuses: async () => [], startService: async () => ({}),
      stopService: async () => ({ stopped: true }), restartService: async () => ({}),
    },
    signalTrayShutdown: async () => true,
    spawnImpl: (_exe, args) => {
      script = args[args.indexOf('-File') + 1];
      const child = new EventEmitter();
      child.unref = () => {};
      queueMicrotask(() => child.emit('error', new Error('synthetic launch failure')));
      return child;
    },
  }), /could not be started/);
  assert.ok(script);
  assert.equal(existsSync(script), false);
  assert.equal(existsSync(path.join(layout.data, 'dashboard', 'auth.json')), true);
});

test('serveSystemUninstall enforces local-only, password confirmation, busy lock, and returns 202', async () => {
  const makeReq = (body) => Readable.from([Buffer.from(JSON.stringify(body))]);
  const makeRes = () => {
    const out = { status: 0, headers: {}, body: '' };
    return {
      out,
      writeHead(status, headers) { out.status = status; out.headers = headers; },
      end(chunk) { out.body = String(chunk ?? ''); },
    };
  };

  // Remote LAN rejected
  const r1 = makeRes();
  await serveSystemUninstall(makeReq({ password: 'secret', remove_data: true }), r1, {
    remote: true, busy: () => false, confirmPassword: () => true,
    markLifecycleBusy: () => {}, clearLifecycleBusy: () => {},
    uninstall: async () => ({ uninstalling: true }), shutdown: () => {},
  });
  assert.equal(r1.out.status, 403);
  assert.equal(JSON.parse(r1.out.body).code, 'LOCAL_ONLY');

  // Missing/wrong password rejected
  const r2 = makeRes();
  let calledUninstall = false;
  await serveSystemUninstall(makeReq({ password: 'wrong', remove_data: true }), r2, {
    remote: false, busy: () => false,
    confirmPassword: () => { r2.writeHead(403, {}); r2.end(JSON.stringify({ code: 'PASSWORD_REQUIRED' })); return false; },
    markLifecycleBusy: () => {}, clearLifecycleBusy: () => {},
    uninstall: async () => { calledUninstall = true; return { uninstalling: true }; }, shutdown: () => {},
  });
  assert.equal(r2.out.status, 403);
  assert.equal(calledUninstall, false);

  // Valid local request calls uninstall with remove_data=false and schedules shutdown
  const r3 = makeRes();
  let gotRemoveData = null;
  let markedBusy = false;
  let shutdownCalled = false;
  await serveSystemUninstall(makeReq({ password: 'ok', remove_data: false }), r3, {
    remote: false, busy: () => false, confirmPassword: () => true,
    markLifecycleBusy: () => { markedBusy = true; }, clearLifecycleBusy: () => {},
    uninstall: async (rd) => { gotRemoveData = rd; return { uninstalling: true, remove_data: rd, portable: false }; },
    shutdown: () => { shutdownCalled = true; },
  });
  assert.equal(r3.out.status, 202);
  assert.equal(markedBusy, true);
  assert.equal(gotRemoveData, false);
  assert.equal(JSON.parse(r3.out.body).remove_data, false);
  await new Promise(resolve => setTimeout(resolve, 350));
  assert.equal(shutdownCalled, true);
});

test('UX60 preflight parses every service list before any side effect; later failures report a safe recovery plan', async t => {
  const l = makePortableLayout(t);
  writeFileSync(path.join(l.runtime, 'scripts', 'uninstall.ps1'), '# synthetic');
  const a = path.join(l.data, 'union-autostart.json'), m = path.join(l.data, 'dashboard', 'managed-services.json');
  writeFileSync(m, JSON.stringify({services:[svc('alpha'),svc('beta'),svc('gamma')]}));
  const side = [];
  const opts = {repoRoot:l.runtime,artifactsRoot:l.data,managedServicesPath:m,autostartPath:a,removeData:false,
    services:{stopService:async (_p,n)=>{side.push(n); return {stopped:n!=='beta'};}},
    signalTrayShutdown:async()=>{side.push('tray');return true;},spawnImpl:()=>{side.push('spawn');throw Error('unexpected');}};
  for (const malformed of ['{','{"services":"oops"}','{"services":[{}]}']) {
    writeFileSync(a,malformed);
    await assert.rejects(runSystemUninstall(opts));
    assert.deepEqual(side,[]);
  }
  writeFileSync(a,'{"services":[]}');
  const {maintenanceFailure}=await import('../scripts/maintenance.mjs');
  await assert.rejects(runSystemUninstall(opts),e=> {
    const notice=maintenanceFailure(e);
    for(const service of ['alpha','beta','gamma','Union MCP'])assert.ok(notice.includes(service));
    assert.ok(!maintenanceFailure(Error('private information')).includes('private information'));
    assert.ok(!maintenanceFailure({...e,details:{...e.details,stopped_services:['private\nunsafe']}}).includes('unsafe'));
    assert.deepEqual(e.details.stopped_services,['alpha']);
    assert.deepEqual(e.details.unconfirmed_services,['beta']);
    assert.deepEqual(e.details.not_attempted_services,['gamma']);
    assert.match(e.message,/restart/i); return true;
  });
  assert.deepEqual(side,['tray','alpha','beta']);
});

test('UX60 complete preflight rejects malformed second configuration, unsafe identity and missing helpers before stopping anything',async t=>{
  const l=makePortableLayout(t);
  writeFileSync(path.join(l.runtime,'scripts','uninstall.ps1'),'# synthetic');
  const a=path.join(l.data,'union-autostart.json'),m=path.join(l.data,'dashboard','managed-services.json');
  writeFileSync(m,JSON.stringify({services:[svc('alpha')]}));
  const side=[];
  const opts={repoRoot:l.runtime,artifactsRoot:l.data,managedServicesPath:m,autostartPath:a,removeData:false,
    services:{stopService:async(_p,n)=>{side.push(n);return {stopped:true}}},
    signalTrayShutdown:async()=>{side.push('tray');return true},spawnImpl:()=>{side.push('spawn');throw Error('unexpected')}};
  for(const entries of [
    [svc('bad name')],[svc(' leading')],[svc('trailing ')],[svc('beta'),svc('BETA')],
    [{...svc('beta'),identity_arguments:[]}],[{...svc('beta'),identity_arguments:undefined}],
    [{...svc('beta'),identity_arguments:[null]}],[{...svc('beta'),executable:'relative.exe'}],
    [{...svc('alpha'),identity_arguments:['different-registration']}]
  ]){
    writeFileSync(a,JSON.stringify({services:entries}));
    await assert.rejects(runSystemUninstall(opts));
    assert.deepEqual(side,[],'no stop on invalid second configuration: '+JSON.stringify(entries));
  }
  writeFileSync(a,JSON.stringify({services:[svc('alpha'),svc('beta')]}));
  for(const name of ['manage-service.ps1','load-service-native.ps1','ServiceIdentity.cs','ServiceNative.cs']){
    const p=path.join(l.runtime,'scripts',name);rmSync(p);
    await assert.rejects(runSystemUninstall(opts));assert.deepEqual(side,[]);writeFileSync(p,'# synthetic');
  }
  // A legitimate repeated registration across both files must still stop each service once.
  await assert.rejects(runSystemUninstall(opts),e=>{assert.deepEqual(e.details.stopped_services,['alpha','beta']);return true});
  assert.deepEqual(side,['tray','alpha','beta','spawn']);
});

test('maintenance outside the dashboard prepares synchronous cleanup after stopping the dashboard last',async t=>{
  const {data,runtime}=makePortableLayout(t);
  const startup=path.join(data,'union-autostart.json'),stopped=[];
  writeFileSync(path.join(runtime,'scripts','uninstall.ps1'),'# synthetic');
  writeFileSync(startup,JSON.stringify({services:[svc('union-dashboard'),svc('union-tray')]}));
  const maintenanceId=(await import('node:crypto')).randomBytes(16).toString('hex');
  const result=await runSystemUninstall({repoRoot:runtime,artifactsRoot:data,autostartPath:startup,
    managedServicesPath:path.join(data,'dashboard','managed-services.json'),removeData:false,maintenanceId,
    services:{stopService:async(_,name)=>{stopped.push(name);return {stopped:true};}},
    signalTrayShutdown:async()=>false,spawnImpl:()=>assert.fail('no detached process for TUI')});
  const prepared=path.join(tmpdir(),'union-uninstall-'+maintenanceId+'.ps1');
  t.after(()=>rmSync(prepared,{force:true}));
  assert.equal(result.state,'prepared');
  assert.equal(readFileSync(prepared,'utf8'),'# synthetic');
  assert.deepEqual(stopped,['union-tray','union-dashboard']);
});
test('erasure refuses unknown nested data and preserves the runnable installation', {skip:process.platform!=='win32'}, t=>{
  const {installRoot,data}=makePortableLayout(t);
  const extra=path.join(data,'dashboard','personal notes.txt');
  writeFileSync(extra,'private');
  assert.throws(()=>execFileSync(PS,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',UNINSTALL_PS1,
    '-ArtifactsRoot',data,'-InstallRoot',installRoot,'-RemoveData','-SkipTask','-SkipShortcut','-SkipProtocol'],{stdio:'pipe'}),/unrecognized/i);
  assert.equal(readFileSync(extra,'utf8'),'private');
  assert.ok(existsSync(path.join(installRoot,'Union MCP.exe')));
});
