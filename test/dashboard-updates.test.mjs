import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DashboardUpdateService} from '../dist/dashboard-updates.js';
import { UpdateChecker } from '../dist/updates.js';
const a='a'.repeat(40),b='b'.repeat(40);
async function fixture(t,run){
 const root=await mkdtemp(path.join(tmpdir(),'union-dash-update-'));const artifactsRoot=path.join(root,'.artifacts');
 await mkdir(path.join(root,'dist'),{recursive:true});await mkdir(artifactsRoot);
 await writeFile(path.join(root,'package.json'),JSON.stringify({version:'0.7.0'}));
 await writeFile(path.join(root,'dist','build-info.json'),JSON.stringify({repository:'https://github.com/Evanlau1798/union-mcp',commit:a,dirty:false}));
 await writeFile(path.join(artifactsRoot,'union-update.json'),'{}');
 const checker={snapshot:{repository:'https://github.com/Evanlau1798/union-mcp',installed_commit:a,status:'available',latest_commit:b},async check(){return this.snapshot;}};
 const options={repoRoot:root,artifactsRoot,checker,run};
 t.after(()=>rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:50}));
 return {service:new DashboardUpdateService(options),options,root,artifactsRoot};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('service version follows a verified launcher switch independently of the running dashboard', async t => {
  const f = await fixture(t);
  const launcher = path.join(f.root, 'service.ps1');
  const config = path.join(f.artifactsRoot, 'union-update.json');
  await writeFile(config, JSON.stringify({ targets: [{ launcher }] }));
  const select = root => writeFile(launcher, "& 'node' '" + path.join(root, 'dist', 'server.js') + "'");
  await select(f.root);
  const next = path.join(f.root, 'next');
  await mkdir(path.join(next, 'dist'), { recursive: true });
  await writeFile(path.join(next, 'package.json'), JSON.stringify({ version: '1.0.0' }));
  await writeFile(path.join(next, 'dist', 'build-info.json'), JSON.stringify({
    repository: f.options.checker.snapshot.repository, commit: b, dirty: false,
  }));
  const service = new DashboardUpdateService({ ...f.options, run: async () => { await select(next); return 'updated'; } });
  assert.equal(service.read().service_version, '0.7.0');
  await service.install();
  for (let i = 0; i < 100 && service.read().job.status === 'running'; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(service.read().service_version, '1.0.0');
  assert.equal(service.read().version, '0.7.0');
  assert.equal(service.read().versions_match, false);
  // The installed host has just reached the release. A subsequent check can
  // repair an older dashboard if its revision is a known ancestor.
  await writeFile(path.join(next,'dist','build-info.json'),JSON.stringify({
    repository:f.options.checker.snapshot.repository,commit:b,dirty:false,ancestors:[a],
  }));
  const checked = new DashboardUpdateService({...f.options,checker:{snapshot:{...f.options.checker.snapshot,status:'current',installed_commit:b}}});
  assert.equal(checked.read().can_install,true);
  const restart = () => new DashboardUpdateService({ ...f.options, checker: undefined }).read();
  assert.equal(restart().service_version, '1.0.0');
  assert.equal(new DashboardUpdateService({ ...f.options, repoRoot: next, checker: undefined }).read().versions_match, true);
  await writeFile(config, JSON.stringify({ targets: [{ launcher }, { launcher: path.join(next, 'missing.ps1') }] }));
  assert.equal(restart().service_version, null);
});
test('updates return promptly, use only the fixed script/config and pin the checked commit',async t=>{
 let release;const calls=[];const f=await fixture(t,(...args)=>{calls.push(args);return new Promise(resolve=>{release=resolve;});});
 const job=await f.service.install();assert.equal(job.status,'running');await tick();
 assert.equal(calls.length,1);assert.equal(calls[0][0],path.join(f.root,'scripts','update.mjs'));assert.equal(calls[0][1],path.join(f.artifactsRoot,'union-update.json'));assert.equal(calls[0][2],b);
 await assert.rejects(f.service.install(),error=>error.code==='UPDATE_BUSY');
 release('updated');await tick();
 assert.equal(f.service.read().job.status,'updated');assert.equal(f.service.read().can_install,false);
 assert.equal(f.service.read().check.installed_commit,b);
});
test('rollback outcome is durable and a synchronous launcher failure does not leave a permanent running job',async t=>{
 const rolled=await fixture(t,async()=> 'rolled_back');await rolled.service.install();await tick();
 assert.equal(new DashboardUpdateService(rolled.options).read().job.status,'rolled_back');
 const failed=await fixture(t,()=>{throw Error('synthetic launch failure');});
 await failed.service.install();await tick();assert.equal(failed.service.read().job.status,'failed');
});
test('after dashboard reconnect, an in-progress update is reconciled only from its bounded final receipt',async t=>{
 let finish;let log;const f=await fixture(t,(_s,_c,_commit,file)=>{log=file;return new Promise(resolve=>{finish=resolve;});});
 await f.service.install();await tick();const restored=new DashboardUpdateService(f.options);
 assert.equal(restored.read().job.status,'unknown');await assert.rejects(restored.install(),error=>error.code==='UPDATE_BUSY');
 await writeFile(log,JSON.stringify({status:'updated'}));
 assert.equal(restored.read().job.status,'updated');assert.equal(restored.read().check.installed_commit,b);
 finish('updated');await tick();
});

test('native updater inherits monitoring settings and keeps stderr progress separate from its receipt',async t=>{
 const f=await fixture(t);await mkdir(path.join(f.root,'scripts'));
 const previous = process.env.UNION_MCP_TELEMETRY;
 t.after(() => {
   if (previous === undefined) delete process.env.UNION_MCP_TELEMETRY;
   else process.env.UNION_MCP_TELEMETRY = previous;
 });
 delete process.env.UNION_MCP_TELEMETRY;
 await writeFile(path.join(f.root,'scripts','update.mjs'),`
   import assert from 'node:assert/strict';
   assert.equal(process.argv[3], '--release-commit');
   assert.equal(process.argv[4], ${JSON.stringify(b)});
   assert.equal(process.env.UNION_MCP_TELEMETRY, undefined, 'managed services must retain normal heartbeat reporting');
   console.error('union-mcp update: preparing isolated candidate');
   console.log(JSON.stringify({status:'updated'}));
 `);
 await f.service.install();
 const deadline=Date.now()+5000;
 while(f.service.read().job.status==='running'&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,25));
 assert.equal(f.service.read().job.status,'updated');
 assert.equal(new DashboardUpdateService(f.options).read().job.status,'updated');
});
test('service revision follows the configured launcher and failed receipts retain only safe diagnostics',async t=>{
 const f=await fixture(t);
 const target=path.join(f.root,'runtime','dist');
 await mkdir(target,{recursive:true});
 await writeFile(path.join(target,'build-info.json'),JSON.stringify({repository:f.options.checker.snapshot.repository,commit:b,dirty:false}));
 const launcher=path.join(f.root,'launch.ps1');
 await writeFile(launcher,"& 'node' '"+path.join(target,'server.js')+"'");
 await writeFile(path.join(f.artifactsRoot,'union-update.json'),JSON.stringify({targets:[{launcher}]}));
 const prod=new DashboardUpdateService({...f.options,checker:undefined});
 assert.equal(prod.read().check.installed_commit,b);
 await mkdir(path.join(f.root,'scripts'));
 await writeFile(path.join(f.root,'scripts','update.mjs'),"console.log(JSON.stringify({status:'failed',stage:'preflight',reason:'active_work',message:'secret'}));process.exitCode=1");
 await f.service.install();
 for(let i=0;i<100&&f.service.read().job.status==='running';i++)await new Promise(r=>setTimeout(r,50));
 const job=new DashboardUpdateService(f.options).read().job;
 assert.equal(job.stage,'preflight');assert.equal(job.reason,'active_work');assert.ok(!JSON.stringify(job).includes('secret'));
});
test('a failed rollback blocks another service switch across a dashboard restart',async t=>{
 const f=await fixture(t,async()=> 'rollback_failed');
 await f.service.install();await tick();
 const restored=new DashboardUpdateService(f.options);
 assert.equal(restored.read().can_install,false);
 await assert.rejects(restored.install(),error=>error.code==='UPDATE_BUSY');
});

test('a stamped local descendant recognizes the published release without sending its private SHA to compare', async t => {
  const f = await fixture(t);
  const stamp = path.join(f.root, 'dist', 'build-info.json');
  const launcher = path.join(f.root, 'service.ps1');
  await writeFile(launcher, "& 'node' '" + path.join(f.root, 'dist', 'server.js') + "'");
  await writeFile(path.join(f.artifactsRoot, 'union-update.json'), JSON.stringify({ targets: [{ launcher }] }));
  const env = process.env.UNION_MCP_UPDATE_CHECK;
  t.after(() => { if (env === undefined) delete process.env.UNION_MCP_UPDATE_CHECK; else process.env.UNION_MCP_UPDATE_CHECK = env; });
  process.env.UNION_MCP_UPDATE_CHECK = 'on';
  const urls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(url);
    if (url.includes('/compare/')) return new Response('', { status: 404 });
    return Response.json(url.endsWith('/releases/latest') ? { tag_name: 'v1', draft: false, prerelease: false } : { object: { type: 'commit', sha: b } });
  });
  const service = new DashboardUpdateService({ ...f.options, checker: undefined });
  const build = { repository: f.options.checker.snapshot.repository, commit: a, dirty: false };
  await writeFile(stamp, JSON.stringify({ ...build, ancestors: [b] }));
  const local = await service.check();
  assert.equal(local.check.status, 'local_ahead');
  assert.equal(local.check.latest_commit, b);
  assert.equal(local.can_install, false);
  assert.equal(urls.length, 2);
  for (const ancestors of [undefined, ['c'.repeat(40)], [b, 'malformed']]) {
    await writeFile(stamp, JSON.stringify({ ...build, ancestors }));
    const unknown = await service.check();
    assert.equal(unknown.check.status, 'unavailable');
    assert.equal(unknown.check.reason, 'comparison_unavailable');
    assert.equal(unknown.can_install, false);
  }
});

test('the confirmation pins the release and only the initiating dashboard receives its notes', async t => {
  const f = await fixture(t, async () => 'updated');
  const body = '## Changes\n- Literal <img src=x> and Unicode 版本';
  const checker = new UpdateChecker({commit:a, fetch:async url => Response.json(
    url.endsWith('/releases/latest') ? {tag_name:'v1.1.0',draft:false,prerelease:false,body} :
    url.includes('/compare/') ? {status:'ahead',ahead_by:1,behind_by:0} : {object:{type:'commit',sha:b}}
  )});
  const service = new DashboardUpdateService({...f.options,checker});
  assert.equal((await service.check()).can_install,true);
  await assert.rejects(service.install('c'.repeat(40)), {code:'UPDATE_NOT_AVAILABLE'});
  assert.equal(service.read().job,null);
  const requestId = crypto.randomUUID();
  const start = await service.install(b,requestId);
  assert.equal(service.read().job.request_id,requestId);
  assert.equal(start.release_notes,body);
  assert.equal(start.target_commit,b);
  await tick();
  assert.equal(service.read().job.status,'updated');
  assert.equal(service.read(requestId).release_notes,body);
  const reloaded = new DashboardUpdateService({...f.options,checker});
  assert.equal(reloaded.read(requestId).release_notes,body);
  assert.equal(reloaded.read(crypto.randomUUID()).release_notes,undefined);
  assert.equal(service.read(crypto.randomUUID()).release_notes,undefined);
  assert.ok(!JSON.stringify(service.read()).includes('Literal'));
  assert.ok(!JSON.stringify(checker.snapshot).includes('Literal'));
  const journal = await readFile(path.join(f.artifactsRoot,'dashboard','update-job.json'),'utf8');
  assert.ok(!journal.includes('Literal'));
  assert.equal(new DashboardUpdateService({...f.options,checker}).read().job.request_id,requestId);
});

test('a success receipt cannot override a different installed launcher revision', async t => {
  const f = await fixture(t, async () => 'updated');
  const launcher = path.join(f.root, 'service.ps1');
  await writeFile(launcher, "& 'node' '" + path.join(f.root, 'dist', 'server.js') + "'");
  await writeFile(path.join(f.artifactsRoot,'union-update.json'),JSON.stringify({targets:[{launcher}]}));
  const previous = process.env.UNION_MCP_UPDATE_CHECK;
  t.after(() => { if (previous === undefined) delete process.env.UNION_MCP_UPDATE_CHECK; else process.env.UNION_MCP_UPDATE_CHECK = previous; });
  process.env.UNION_MCP_UPDATE_CHECK = 'on';
  const service = new DashboardUpdateService({...f.options, checker:undefined});
  t.mock.method(globalThis, 'fetch', async url => Response.json(
    url.endsWith('/releases/latest') ? {tag_name:'v1.1.0',draft:false,prerelease:false} :
    url.includes('/compare/') ? {status:'ahead',ahead_by:1,behind_by:0} : {object:{type:'commit',sha:b}}
  ));
  await service.check();
  await service.install(b);
  await tick();
  assert.equal(service.read().check.installed_commit,a);
  assert.equal(service.read().can_install,false);
});

test('replaying a lost installation response cannot re-run a failed update', async t => {
  let runs = 0;
  const f = await fixture(t, async () => { runs++; return 'failed'; });
  const requestId = crypto.randomUUID();
  const start = await f.service.install(b, requestId);
  assert.equal((await f.service.install(b, requestId)).id, start.id);
  await tick();
  const restored = new DashboardUpdateService(f.options);
  assert.equal((await restored.install(b, requestId)).status, 'failed');
  assert.equal(runs, 1);
  await restored.install(b, crypto.randomUUID());
  await tick();
  assert.equal(runs, 2);
});
test('current source install offers signed migration once, then reads portable identity even without channels',async t=>{
 const f=await fixture(t);
 const file=path.join(f.artifactsRoot,'union-update.json');
 const launcher=path.join(f.root,'server.ps1');
 await writeFile(launcher,"& 'node' '"+path.join(f.root,'dist','server.js')+"'");
 const current={...f.options.checker.snapshot,status:'current',latest_commit:a,latest_release:'v0.7.0'};
 f.options.checker.snapshot=current;
 await writeFile(file,JSON.stringify({targets:[{launcher}],startup_config:path.join(f.artifactsRoot,'startup.json'),repository:f.root}));
 const service=new DashboardUpdateService(f.options);
 assert.equal(service.read().can_migrate,true);
 assert.equal(service.read().can_install,true);
 await writeFile(file,JSON.stringify({portable_root:f.root,node_executable:path.join(f.root,'node.exe'),targets:[]}));
 const portable=new DashboardUpdateService(f.options).read();
 assert.equal(portable.can_migrate,false);
 assert.equal(portable.can_install,false);
 assert.equal(portable.service_version,'0.7.0');
});
test('a restarted dashboard preserves the original service failure after rollback',async t=>{
  const f=await fixture(t);
  const dir=path.join(f.artifactsRoot,'dashboard'),id='1'.repeat(24);
  await mkdir(dir);
  await writeFile(path.join(dir,'update-job.json'),JSON.stringify({id,status:'running',started_at:new Date().toISOString()}));
  await writeFile(path.join(dir,'update-'+id+'.log'),JSON.stringify({status:'rolled_back',stage:'health',reason:'tunnel_failed',message:'local details'}));
  const job=new DashboardUpdateService(f.options).read().job;
  assert.equal(job.status,'rolled_back');
  assert.equal(job.stage,'health');
  assert.equal(job.reason,'tunnel_failed');
  assert.ok(!JSON.stringify(job).includes('local details'));
});
