import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, openSync, closeSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, writeFile, unlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
const exec = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const starter = path.join(root, 'scripts/start-services.ps1');
const updater = path.join(root, 'scripts/update.mjs');
const controller = path.join(root, 'scripts/update-services.ps1');
const git = execFileSync('where.exe', ['git.exe'], { encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/)[0];
const quote = s => "'" + s.replaceAll("'", "''") + "'";
const options = { windowsHide: true, env: { ...process.env, PSModulePath: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules' }, timeout: 120000 };
const sdk = import.meta.resolve('@modelcontextprotocol/server');
const stdio = import.meta.resolve('@modelcontextprotocol/server/stdio');
const zod = import.meta.resolve('zod/v4');

async function fixture(t) {
  await mkdir(path.join(root, '.artifacts'), { recursive: true });
  const dir = await mkdtemp(path.join(root, '.artifacts', 'updater-'));
  const repo = path.join(dir, 'repo space 中文 & test');await mkdir(repo);
  const remote = path.join(dir, 'remote.git');await exec(git, ['init', '--bare', remote], options);
  const runGit = (...args) => exec(git, ['-C', repo, ...args], options);
  await runGit('init', '-b', 'main');await runGit('config', 'user.email', 'fixture@example.invalid');await runGit('config', 'user.name', 'Updater Fixture');
  await runGit('remote', 'add', 'origin', remote);
  await runGit('config', `url.${remote.replaceAll('\\', '/')}.insteadOf`, 'https://github.com/Evanlau1798/union-mcp');
  await mkdir(path.join(repo, 'scripts'));await mkdir(path.join(repo, '.artifacts'));
  const source = `import {readFileSync,writeFileSync} from 'node:fs';import {DatabaseSync} from 'node:sqlite';import {createServer} from 'node:http';import {McpServer} from ${JSON.stringify(sdk)};import {serveStdio} from ${JSON.stringify(stdio)};import * as z from ${JSON.stringify(zod)};
const version=readFileSync(new URL('./version.txt',import.meta.url),'utf8').trim();
if(process.env.FIXTURE_PORT){if(version==='tamper'){writeFileSync(process.env.FIXTURE_LAUNCHER,'external launcher change');process.exit(17);}if(version==='broken')process.exit(17);if(process.env.FIXTURE_DELAY_FILE)await new Promise(r=>setTimeout(r,Number(readFileSync(process.env.FIXTURE_DELAY_FILE,'utf8'))));createServer((q,r)=>{let lease;try{if(q.url==='/work'){lease=new DatabaseSync(process.env.FIXTURE_STATE+'/maintenance.sqlite');lease.exec('BEGIN; SELECT count(*) FROM sqlite_schema;');}r.end(JSON.stringify({version,pid:process.pid}));}catch{r.statusCode=503;r.end(JSON.stringify({blocked:true}));}finally{lease?.close();}}).listen(Number(process.env.FIXTURE_PORT),'127.0.0.1');}
else{const s=new McpServer({name:'update-fixture',version:'1'});for(const name of ['context','read','task_close'])s.registerTool(name,{inputSchema:z.object({}).passthrough()},()=>({content:[{type:'text',text:'fixture'}],structuredContent:name==='task_close'?{closed:true}:{context_id:'fixture-context'}}));serveStdio(()=>s);}
`;
  const build = `import{mkdirSync,copyFileSync,writeFileSync,readFileSync}from'node:fs';import{execFileSync}from'node:child_process';mkdirSync('dist',{recursive:true});copyFileSync('entry.mjs','dist/server.js');copyFileSync('version.txt','dist/version.txt');writeFileSync('dist/build-info.json',JSON.stringify({repository:'https://github.com/Evanlau1798/union-mcp',dirty:readFileSync('version.txt','utf8')==='unstamped'?undefined:false,maintenance_protocol:1,commit:execFileSync(${JSON.stringify(git)},['rev-parse','HEAD'],{encoding:'utf8',windowsHide:true}).trim()}));`;
  const pkg = { name: 'union-update-fixture', version: '1.0.0', type: 'module', scripts: { build: 'node build.mjs' } };
  for (const [file, body] of Object.entries({ 'package.json': JSON.stringify(pkg), 'package-lock.json': JSON.stringify({ name: pkg.name, version: pkg.version, lockfileVersion: 3, packages: { '': pkg } }), '.gitignore': 'dist/\nnode_modules/\n.artifacts/\n', 'version.txt': 'old', 'entry.mjs': source, 'build.mjs': build })) await writeFile(path.join(repo, file), body);
  await runGit('add', '.');await runGit('commit', '-m', 'fixture: old');const old = (await runGit('rev-parse', 'HEAD')).stdout.trim();
  await exec(process.execPath, ['build.mjs'], { ...options, cwd: repo });
  const listener = createServer();await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));const port = listener.address().port;await new Promise(resolve => listener.close(resolve));
  const launcher = path.join(repo, '.artifacts', 'launcher.ps1');
  const oldEntry = path.join(repo, 'dist/server.js');
  const launcherBytes = Buffer.from(`\ufeff$env:FIXTURE_PORT = '${port}'\r\n$env:FIXTURE_STATE = ${quote(path.join(repo, '.artifacts/state'))}\r\n$env:FIXTURE_LAUNCHER = ${quote(launcher)}\r\n& ${quote(process.execPath)} ${quote(oldEntry)}\r\n`);
  await writeFile(launcher, launcherBytes);
  const state = path.join(repo, '.artifacts/state');await mkdir(state);await writeFile(path.join(state, 'state.json'), JSON.stringify({ version: 1, jobs: {}, operations: {} }));
  const startup = path.join(dir, 'startup.json');
  await writeFile(startup, JSON.stringify({ services: [{ name: 'fixture', executable: ps, arguments: ['-NoProfile', '-File', launcher], identity_arguments: ['-File', launcher], working_directory: repo, stdout: path.join(dir, 'out.log'), stderr: path.join(dir, 'err.log'), ready_port: port }] }));
  const config = path.join(dir, 'update.json');
  // Match production readiness: two Windows identity probes can each take over eight seconds.
  await writeFile(config, JSON.stringify({ repository: repo, node_executable: process.execPath, git_executable: git, startup_config: startup, targets: [{ service: 'fixture', launcher, state_directory: state }], ready_timeout_ms: 45000 }));
  const startedFile = path.join(dir, 'startup.stdout'), errorFile = path.join(dir, 'startup.stderr');
  const out = openSync(startedFile, 'wx'), err = openSync(errorFile, 'wx');let startCode;
  try {
    const child = spawn(ps, ['-NoProfile', '-File', starter, '-ConfigPath', startup], { ...options, stdio: ['ignore', out, err] });
    startCode = await new Promise((resolve, reject) => { child.once('error', reject);child.once('exit', resolve); });
  } finally {closeSync(out);closeSync(err);}
  assert.equal(startCode, 0, await readFile(errorFile, 'utf8'));
  const rootPid = JSON.parse((await readFile(startedFile, 'utf8')).trim()).services[0].process_id;
  const current = async () => (await fetch(`http://127.0.0.1:${port}`)).json();
  const initial = await current();
  t.after(async () => {
    if (existsSync(controller)) await exec(ps, ['-NoProfile', '-File', controller, '-Mode', 'Stop', '-ConfigPath', config], options).catch(() => {});
    const loader = path.join(root, 'scripts/load-service-native.ps1');
    for(const pid of [initial.pid, rootPid])await exec(ps,['-NoProfile','-Command',`. ${quote(loader)}; Use-UnionServiceNative; $p=[UnionServiceNative]::GetProcess(${pid});if($p -and $p.CommandLine -and ($p.CommandLine.Contains(${quote(oldEntry)}) -or $p.CommandLine.EndsWith(${quote('"'+launcher+'"')}))){Stop-Process -Id ${pid} -Force}`],options).catch(()=>{});
  });
  const metadataFile=path.join(dir,'release.json'),preload=path.join(dir,'release-fetch.mjs');
  await writeFile(preload,`import{readFileSync}from'node:fs';const originalFetch=globalThis.fetch;globalThis.fetch=async (url,init)=>{if(String(url).startsWith('http://127.0.0.1:'))return originalFetch(url,init);const r=JSON.parse(readFileSync(${JSON.stringify(metadataFile)},'utf8'));if(String(url)==='https://api.github.com/repos/Evanlau1798/union-mcp/releases/latest')return Response.json({tag_name:r.tag,draft:false,prerelease:false});if(String(url)==='https://api.github.com/repos/Evanlau1798/union-mcp/git/ref/tags/'+r.tag)return Response.json({object:{type:'commit',sha:r.commit}});throw Error('Unexpected release URL');};`);
  let releaseNumber=0;
  const publish = async (version, failBuild = false, push = true, released = true) => {
    await writeFile(path.join(repo, 'version.txt'), version);
    if (failBuild) await writeFile(path.join(repo, 'build.mjs'), 'throw new Error("fixture build failure");');
    await runGit('add', '.');await runGit('commit', '-m', 'fixture: candidate');if(push)await runGit('push', 'origin', 'main');
    const commit=(await runGit('rev-parse', 'HEAD')).stdout.trim();
    if(push&&released){const tag=`v0.0.${++releaseNumber}`;await runGit('tag',tag,commit);await runGit('push','origin',tag);await writeFile(metadataFile,JSON.stringify({tag,commit}));}
    return commit;
  };
  const run = async (timeout = 120000, commit, releaseCommit) => {try { const r = await exec(process.execPath, ['--import',pathToFileURL(preload).href,updater, config, ...(commit?['--commit',commit]:releaseCommit?['--release-commit',releaseCommit]:[])], { ...options, timeout });return { code: 0, result: JSON.parse(r.stdout.trim()) }; } catch(e) { assert.ok(e.stdout?.trim(),e.stderr??e.message);return { code: e.code, result: JSON.parse(e.stdout.trim()) }; }};
  const work = async () => (await fetch(`http://127.0.0.1:${port}/work`)).json();
  return { dir, repo, config, startup, launcher, launcherBytes, oldEntry, old, initial, state, publish, current, run, work };
}

async function unselectedService(t, f) {
  const marker = path.join(f.dir, path.basename(f.dir) + '-not-selected.pid');
  const source = `require('node:fs').writeFileSync(${JSON.stringify(marker)},String(process.pid));setInterval(()=>{},1000);`;
  const config = JSON.parse(await readFile(f.startup, 'utf8'));
  config.services.push({ name: 'not-selected', executable: process.execPath, arguments: ['-e', source], identity_arguments: ['-e', source], working_directory: f.dir, stdout: path.join(f.dir, 'excluded.out'), stderr: path.join(f.dir, 'excluded.err') });
  await writeFile(f.startup, JSON.stringify(config));
  t.after(async () => {
    if (!existsSync(marker)) return;
    const pid = Number(await readFile(marker, 'utf8'));assert.ok(Number.isSafeInteger(pid) && pid > 0);
    const loader = path.join(root, 'scripts/load-service-native.ps1');
    await exec(ps, ['-NoProfile', '-Command', `. ${quote(loader)}; Use-UnionServiceNative; $p=[UnionServiceNative]::GetProcess(${pid});if($p -and $p.ExecutablePath -eq ${quote(process.execPath)} -and $p.CommandLine -and $p.CommandLine.Contains(${quote(path.basename(marker))})){Stop-Process -Id ${pid} -Force}`], options);
  });
  return marker;
}

test('Windows updater builds the fetched commit in isolation and restarts only its managed service', { skip: process.platform !== 'win32', timeout: 180000 }, async t => {
  const f = await fixture(t);const latest = await f.publish('new');
  await f.publish('unreleased-main',false,true,false);
  const excluded = await unselectedService(t, f);
  let probing = true, blocked = false;
  const probes = (async () => { while (probing) { try { blocked ||= (await f.work()).blocked === true; } catch {} await new Promise(resolve => setTimeout(resolve, 200)); } })();
  let outcomes;
  try { outcomes = await Promise.all([f.run(), f.run()]); }
  finally { probing = false;await probes; }
  assert.equal(blocked, true, 'late work must be rejected throughout runtime switching and readiness');
  assert.equal(outcomes.filter(r => r.result.status === 'updated').length, 1);
  assert.equal(outcomes.filter(r => r.result.status === 'failed').length, 1);
  const result = outcomes.find(r => r.result.status === 'updated');assert.equal(result.code, 0);
  assert.equal(result.result.commit, latest);assert.equal((await f.current()).version, 'new');
  assert.notEqual((await f.current()).pid, f.initial.pid);
  assert.ok((await readFile(f.launcher, 'utf8')).includes('.artifacts'));
  assert.equal(JSON.parse(await readFile(path.join(path.dirname(f.oldEntry), 'build-info.json'), 'utf8')).commit, f.old);
  const newPid = (await f.current()).pid;assert.equal((await f.run()).result.status, 'current');assert.equal((await f.current()).pid, newPid);
  assert.equal((await f.work()).blocked, undefined, 'admission reopens after success');
  assert.equal(existsSync(excluded), false, 'updates must not start an unselected stopped service');
  const mismatch=await f.run(120000,undefined,'f'.repeat(40));assert.equal(mismatch.result.status,'failed');assert.equal(mismatch.result.stage,'release');assert.equal((await f.current()).pid,newPid);
});

test('read-only installations without state receipts can update', { skip: process.platform !== 'win32', timeout: 120000 }, async t => {
  const f = await fixture(t);await f.publish('new');await unlink(path.join(f.state, 'state.json'));
  assert.equal((await f.run()).result.status, 'updated');assert.equal((await f.current()).version, 'new');
});

test('explicit local commits update without publishing and retain automatic rollback', {skip:process.platform!=='win32',timeout:300000},async t=>{
  const f=await fixture(t),candidate=await f.publish('local-only',false,false);
  assert.equal((await f.run(120000,candidate)).result.status,'updated');
  assert.equal((await f.current()).version,'local-only');
  assert.equal((await f.run(120000,candidate)).result.status,'current');
  const before=await readFile(f.launcher),broken=await f.publish('broken',false,false);
  assert.equal((await f.run(120000,broken)).result.status,'rolled_back');
  assert.deepEqual(await readFile(f.launcher),before);assert.equal((await f.current()).version,'local-only');
  const head=(await exec(git,['-C',f.repo,'rev-parse','HEAD'],options)).stdout.trim();assert.equal(head,broken);
  assert.equal((await f.run(120000,'--bad-revision')).result.status,'failed');
});

test('preflight, controller, cleanliness, and busy-job guards refuse updates without switching services', { skip: process.platform !== 'win32', timeout: 240000 }, async t => {
  const f = await fixture(t);

  await t.test('controller refuses self-stop and trees containing another registered service', async () => {
    await assert.rejects(exec(ps, ['-NoProfile', '-File', controller, '-Mode', 'Stop', '-ConfigPath', f.config, '-UpdaterPid', String(f.initial.pid)], options));
    assert.equal((await f.current()).pid, f.initial.pid);
    const original = await readFile(f.startup), startup = JSON.parse(original);
    startup.services.push({ ...startup.services[0], name: 'separate-service', executable: process.execPath, arguments: [f.oldEntry], identity_arguments: [f.oldEntry] });
    await writeFile(f.startup, JSON.stringify(startup));
    try { await assert.rejects(exec(ps, ['-NoProfile', '-File', controller, '-Mode', 'Verify', '-ConfigPath', f.config, '-ExpectedEntry', f.oldEntry], options)); }
    finally { await writeFile(f.startup, original); }
    assert.equal((await f.current()).pid, f.initial.pid);
  });

  await t.test('unsupported durable state envelopes refuse updates before any service switch', async () => {
    await f.publish('new');
    const originalState = await readFile(path.join(f.state, 'state.json'));
    try {
      for (const state of [{ version: 2, jobs: {}, operations: {} }, { version: 1, jobs: [], operations: {} }, { version: 1, jobs: {}, operations: [] }]) {
        await writeFile(path.join(f.state, 'state.json'), JSON.stringify(state));
        const result = await f.run();assert.equal(result.result.status, 'failed');assert.equal(result.result.stage, 'preflight');
        assert.equal((await f.current()).pid, f.initial.pid);assert.deepEqual(await readFile(f.launcher), f.launcherBytes);
      }
    } finally {
      await writeFile(path.join(f.state, 'state.json'), originalState);
    }
  });

  await t.test('unknown installed or candidate cleanliness cannot switch services', async () => {
    await f.publish('unstamped');
    const file = path.join(path.dirname(f.oldEntry), 'build-info.json'), original = await readFile(file);
    const info = JSON.parse(original);delete info.dirty;await writeFile(file, JSON.stringify(info));
    const installed = await f.run();assert.equal(installed.result.status, 'failed');assert.equal(installed.result.stage, 'preflight');
    await writeFile(file, original);
    const candidate = await f.run();assert.equal(candidate.result.status, 'failed');assert.equal(candidate.result.stage, 'prepare');
    assert.equal((await f.current()).pid, f.initial.pid);assert.deepEqual(await readFile(f.launcher), f.launcherBytes);
  });

  await t.test('preparation errors and active jobs leave the original runtime and launcher untouched', async () => {
    await f.publish('new', true);
    const failed = await f.run();assert.notEqual(failed.code, 0);assert.equal(failed.result.status, 'failed');
    assert.equal((await f.current()).pid, f.initial.pid);assert.deepEqual(await readFile(f.launcher), f.launcherBytes);
    await writeFile(path.join(f.state, 'state.json'), JSON.stringify({ version: 1, jobs: { live: { status: 'running' } }, operations: {} }));
    const busy = await f.run();assert.notEqual(busy.code, 0);assert.equal(busy.result.status, 'failed');
    assert.equal((await f.current()).pid, f.initial.pid);assert.deepEqual(await readFile(f.launcher), f.launcherBytes);
  });
});

test('updates fetch the pinned official source even when checkout origin points elsewhere', { skip: process.platform !== 'win32', timeout: 120000 }, async t => {
  const f = await fixture(t);const latest = await f.publish('new');
  const unrelated = path.join(f.dir, 'unrelated.git');await exec(git, ['init', '--bare', unrelated], options);
  await exec(git, ['-C', f.repo, 'remote', 'set-url', 'origin', unrelated], options);
  await writeFile(path.join(f.repo,'version.txt'),'uncommitted');
  const result = await f.run();assert.equal(result.result.status, 'updated');assert.equal(result.result.commit, latest);
  assert.equal(await readFile(path.join(f.repo,'version.txt'),'utf8'),'uncommitted');
});

test('recovery preserves an externally changed launcher and reports unconfirmed rollback', { skip: process.platform !== 'win32', timeout: 120000 }, async t => {
  const f = await fixture(t);await f.publish('tamper');const result = await f.run();
  assert.notEqual(result.code, 0);assert.equal(result.result.status, 'rollback_failed');
  assert.equal(await readFile(f.launcher, 'utf8'), 'external launcher change');
});

test('Windows updater rolls back exact launcher bytes and the original runtime after candidate startup fails', { skip: process.platform !== 'win32', timeout: 180000 }, async t => {
  const f = await fixture(t);await f.publish('broken');
  const excluded = await unselectedService(t, f);
  const result = await f.run();assert.notEqual(result.code, 0);assert.equal(result.result.status, 'rolled_back');
  assert.deepEqual(await readFile(f.launcher), f.launcherBytes);assert.equal((await f.current()).version, 'old');
  assert.equal((await f.work()).blocked, undefined, 'admission reopens after verified recovery');
  assert.equal(existsSync(excluded), false, 'recovery must not start an unselected stopped service');
});

test('failed updates restore three sequential slow-start services without truncating rollback', { skip: process.platform !== 'win32', timeout: 360000 }, async t => {
  const f = await fixture(t), delayFile = path.join(f.dir, 'startup-delay.txt');await writeFile(delayFile, '0');
  const startup = JSON.parse(await readFile(f.startup, 'utf8')), config = JSON.parse(await readFile(f.config, 'utf8'));
  const base = startup.services[0], prefix = `\ufeff$env:FIXTURE_DELAY_FILE = ${quote(delayFile)}\r\n`;
  const original = prefix + f.launcherBytes.toString('utf8').replace(/^\ufeff/, '');
  await writeFile(f.launcher, original);
  const launchers = [{ path: f.launcher, bytes: Buffer.from(original) }];
  for (let i = 1; i < 3; i++) {
    const listener = createServer();await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));const port = listener.address().port;await new Promise(resolve => listener.close(resolve));
    const launcher = path.join(f.repo, '.artifacts', `slow-${i}.ps1`), name = `slow-${i}`;
    const text = original.replace(`$env:FIXTURE_PORT = '${base.ready_port}'`, `$env:FIXTURE_PORT = '${port}'`);
    await writeFile(launcher, text);launchers.push({ path: launcher, bytes: Buffer.from(text) });
    startup.services.push({ ...base, name, arguments: ['-NoProfile', '-File', launcher], identity_arguments: ['-File', launcher], stdout: path.join(f.dir, name + '.out'), stderr: path.join(f.dir, name + '.err'), ready_port: port });
    config.targets.push({ ...config.targets[0], service: name, launcher });
  }
  config.ready_timeout_ms = 45000;await writeFile(f.startup, JSON.stringify(startup));await writeFile(f.config, JSON.stringify(config));
  const out = openSync(path.join(f.dir, 'slow-start.out'), 'wx'), err = openSync(path.join(f.dir, 'slow-start.err'), 'wx');
  try {
    const child = spawn(ps, ['-NoProfile', '-File', starter, '-ConfigPath', f.startup], { ...options, stdio: ['ignore', out, err] });
    assert.equal(await new Promise((resolve, reject) => { child.once('error', reject);child.once('exit', resolve); }), 0);
  } finally { closeSync(out);closeSync(err); }
  await f.publish('broken');await writeFile(delayFile, '17000');
  const result = await f.run(300000);assert.equal(result.result.status, 'rolled_back', JSON.stringify(result.result));
  for (const launcher of launchers) assert.deepEqual(await readFile(launcher.path), launcher.bytes);
  for (const service of startup.services) assert.equal((await (await fetch(`http://127.0.0.1:${service.ready_port}`)).json()).version, 'old');
});

test('a configured dashboard must be verified even when the service commit is current', {skip:process.platform!=='win32',timeout:180000},async t=>{
  const f=await fixture(t);
  const startup=JSON.parse(await readFile(f.startup,'utf8'));
  const file=path.join(f.dir,'start-dashboard.ps1');
  startup.services.push({...startup.services[0], name:'union-dashboard', identity_arguments:['-File',file]});
  await writeFile(f.startup,JSON.stringify(startup));
  const outcome=await f.run(120000,f.old);
  assert.equal(outcome.result.status,'failed');
  assert.equal((await f.current()).pid,f.initial.pid);
  assert.deepEqual(await readFile(f.launcher),f.launcherBytes);
});

test('a managed dashboard switches with the service and both recover on a bad dashboard', {skip:process.platform!=='win32',timeout:600000},async t=>{
  const f=await fixture(t);
  const listener=createServer();
  await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));
  const port=listener.address().port;
  await new Promise(resolve=>listener.close(resolve));
  const pkg=JSON.parse(await readFile(path.join(f.repo,'package.json'),'utf8'));
  pkg.scripts['dashboard:build']='node ui.mjs';
  await writeFile(path.join(f.repo,'package.json'),JSON.stringify(pkg));
  await mkdir(path.join(f.repo,'dashboard-ui'));
  for(const file of ['package.json','package-lock.json'])
    await writeFile(path.join(f.repo,'dashboard-ui',file),await readFile(path.join(f.repo,file)));
  await writeFile(path.join(f.repo,'ui.mjs'),"import{mkdirSync,copyFileSync}from'node:fs';mkdirSync('dist/dashboard-public',{recursive:true});copyFileSync('version.txt','dist/dashboard-public/index.html');copyFileSync('dashboard.mjs','dist/dashboard.js');");
  await writeFile(path.join(f.repo,'dashboard.mjs'),"import {createServer} from 'node:http';import {readFileSync} from 'node:fs';const version=readFileSync(new URL('./version.txt',import.meta.url),'utf8').trim();createServer((q,r)=>r.end(q.url==='/'?version:JSON.stringify({configured:true,project_root:version==='bad-ui'?'wrong':import.meta.dirname.slice(0,-5)}))).listen("+port+",'127.0.0.1');");
  await exec(process.execPath,['ui.mjs'],{...options,cwd:f.repo});
  const launcher=path.join(f.repo,'.artifacts/start-dashboard.ps1');
  await writeFile(launcher,"\ufeff# Managed dashboard\r\n& "+quote(process.execPath)+" "+quote(path.join(f.repo,'dist/dashboard.js'))+"\r\n");
  const config=JSON.parse(await readFile(f.startup,'utf8'));
  config.services.push({...config.services[0],name:'union-dashboard',arguments:['-NoProfile','-File',launcher],identity_arguments:['-File',launcher],stdout:path.join(f.dir,'dash.out'),stderr:path.join(f.dir,'dash.err'),ready_port:port});
  await writeFile(f.startup,JSON.stringify(config));
  const args=['-ConfigPath',f.startup,'-ServiceName','union-dashboard'];
  t.after(()=>exec(ps,['-NoProfile','-File',path.join(root,'scripts/manage-service.ps1'),'-Mode','Stop',...args],options));
  const out=openSync(path.join(f.dir,'dash.start'),'wx');
  try {
    const child=spawn(ps,['-NoProfile','-File',starter,...args],{...options,stdio:['ignore',out,out]});
    assert.equal(await new Promise(resolve=>child.once('exit',resolve)),0);
  } finally {closeSync(out);}
  const ui=async()=> (await fetch('http://127.0.0.1:'+port)).text();
  assert.equal(await ui(),'old');
  const updated=await f.run(240000,await f.publish('unified',false,false));
  assert.equal(updated.result.status,'updated',JSON.stringify(updated.result));
  assert.equal(await ui(),'unified');
  assert.equal((await f.current()).version,'unified');
  const before=await readFile(launcher);
  const recovered=await f.run(300000,await f.publish('bad-ui',false,false));
  assert.equal(recovered.result.status,'rolled_back',JSON.stringify(recovered.result));
  assert.equal(recovered.result.stage,'dashboard_switch');
  assert.deepEqual(await readFile(launcher),before);
  assert.equal(await ui(),'unified');
  assert.equal((await f.current()).version,'unified');
});
