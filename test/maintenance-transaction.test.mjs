import {execFileSync} from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import * as cli from '../scripts/maintenance.mjs';
import {maintenanceLease} from '../dist/maintenance.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,realpathSync,readFileSync,writeFileSync,rmSync,mkdirSync,existsSync} from 'node:fs';
import {portableUpdate} from '../scripts/portable-update.mjs';

function offline(t,opts={}){
  // Windows runners can expose TEMP through a short name. Model a canonical install.
  const root=realpathSync.native(mkdtempSync(path.join(tmpdir(),'Union repair ')));
  t.after(()=>rmSync(root,{force:true,recursive:true}));
  const app=path.join(root,'runtime'),data=path.join(root,'data'),configFile=path.join(data,'union-update.json');
  function put(name,content){
    mkdirSync(path.dirname(name),{recursive:true});
    writeFileSync(name,typeof content==='string'?content:JSON.stringify(content));
  }
  const startup=path.join(data,'union-autostart.json');
  const node=path.join(app,'node.exe'),profile=path.join(data,'dashboard/start-dashboard.ps1');
  const entry=path.join(app,'dist/dashboard.js'),launcher=path.join(root,'Union MCP.exe');
  const configuration={portable_root:root,node_executable:node,startup_config:startup,targets:[]};
  const release={commit:'a'.repeat(40),tag:'v1.3.0'};
  put(configFile,configuration);
  put(launcher,'old');
  put(profile,"& '"+node+"' '"+entry+"'\r\n");
  const stamp={commit:release.commit,repository:'https://github.com/Evanlau1798/union-mcp',dirty:false};
  put(path.join(app,'dist/build-info.json'),stamp);
  put(startup,{services:[{name:'union-dashboard',ready_port:55888,arguments:[path.join(app,'scripts/profile.mjs'),profile,entry],identity_arguments:[profile,entry],executable:node}]});
  const calls=[];
  const maintenance={action:'repair',previous:app,release,extract:async dir=>{
    put(path.join(dir,'Union MCP.exe'),'repaired');
    put(path.join(dir,'runtime/dist/build-info.json'),stamp);
    return path.join(dir,'runtime');
  }};
  const run=()=>portableUpdate({configFile,configuration,maintenance,expectedReleaseCommit:release.commit,
    plain:async file=>file,smoke:async()=>{},prepare:()=>{},idle:async()=>{},drain:async()=>{},progress:()=>{},
    powershell:async (script,args)=>{
      calls.push(args[1]);
      if(args[1]==='Private')return {};
      if(args[1]==='Status')return {services:[{name:'union-dashboard',running:false,pid:null,ambiguous:opts.ambiguous??(opts.changed===true&&calls.length>2)}]};
      throw Error('offline repair must not start or stop anything');
    }});
  t.mock.method(globalThis,'fetch',async()=>{throw Error('offline repair attempted network')});
  return {run,launcher,profile,configFile,root,release,maintenance,calls,startup};
}
test('same release repair with stopped dashboard uses verified local media and leaves services off',async t=>{
  const f=offline(t);
  assert.equal((await f.run()).status,'updated');
  assert.deepEqual(f.calls,['Private','Status','Status']);
  const current=readFileSync(path.join(f.root,'current.txt'),'utf8');
  assert.match(current,/^[a-f0-9]{40}$/);
  assert.ok(JSON.parse(readFileSync(f.configFile)).node_executable.includes(current));
  assert.ok(readFileSync(f.profile,'utf8').includes(current));
  assert.equal(readFileSync(f.launcher,'utf8'),'repaired');
  assert.equal(existsSync(f.startup+'.update.lock'),false);
});
test('repair cannot silently move to another release',async t=>{
  const f=offline(t);
  f.release.commit='b'.repeat(40);
  await assert.rejects(f.run,/revision|Release changed/);
  assert.equal(f.calls.length,0);
  assert.equal(readFileSync(f.launcher,'utf8'),'old');
});
test('ambiguous service identity precludes repair',async t=>{
  const f=offline(t,{ambiguous:true});
  await assert.rejects(f.run,/registration/);
  assert.equal(readFileSync(f.launcher,'utf8'),'old');
  assert.equal(existsSync(f.startup+'.update.lock'),false);
});
test('a second snapshot cannot clear the identity check by reporting a null pid',async t=>{
  const f=offline(t,{changed:true});
  await assert.rejects(f.run,/registration/);
  assert.equal(readFileSync(f.launcher,'utf8'),'old');
});
test('a verified update can replace a stopped installation without enabling its services',async t=>{
  const f=offline(t);
  f.maintenance.action='update';
  f.release.commit='b'.repeat(40);
  t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>({status:'ahead'})}));
  assert.equal((await f.run()).status,'updated');
  assert.deepEqual(f.calls,['Private','Status','Status']);
});
test('maintenance refuses to interrupt native Work and active MCP calls and releases the locks',async t=>{
  const f=offline(t);
  const data=path.join(f.root,'data'),dir=path.join(data,'channels/a/state');
  mkdirSync(dir,{recursive:true});
  const db=new DatabaseSync(path.join(data,'dashboard/work.sqlite'));
  try{
  db.exec("create table tasks(status text);insert into tasks values ('running')");
  await assert.rejects(f.run,/work/i);
  assert.equal(readFileSync(f.launcher,'utf8'),'old');
  db.exec('delete from tasks');
  }finally{db.close();}
  const lease=maintenanceLease(dir);
  let calls=0;
  const run=()=>cli.withRemovalLeases(cli.installation(f.root),async()=>{calls++});
  try {await assert.rejects(run,/draining|maintenance/i);} finally {lease.close();}
  writeFileSync(path.join(dir,'state.json'),JSON.stringify({version:1,jobs:{a:{status:'queued'}},operations:{}}));
  await assert.rejects(run,/work/i);
  assert.equal(calls,0);
  rmSync(path.join(dir,'state.json'));
  await run();
  assert.equal(calls,1);
  maintenanceLease(dir,true).close();
});
test('maintenance checks custom Work databases even if the maintenance shell differs',async t=>{
  const f=offline(t);
  const file=path.join(f.root,'external.sqlite');
  const old=process.env.UNION_MCP_WORK_DB;
  t.after(()=>{if(old===undefined)delete process.env.UNION_MCP_WORK_DB;else process.env.UNION_MCP_WORK_DB=old});
  process.env.UNION_MCP_WORK_DB=file;
  const db=new DatabaseSync(file);
  try{db.exec("create table tasks(status text);insert into tasks values ('running')")}finally{db.close()}
  await assert.rejects(f.run,/Active work/);
  const info=cli.installation(f.root);
  await assert.rejects(cli.withRemovalLeases(info,async()=>{}),/Active work/);
  const {DashboardChannelManager}=await import('../dist/dashboard-channels.js');
  const manager=new DashboardChannelManager({repoRoot:f.root,artifactsRoot:info.data,autostartPath:f.startup,
    managedServicesPath:info.managed,dbPath:path.join(info.data,'dashboard/telemetry.sqlite'),store:{listChannels:()=>[]}});
  manager.flagLegacyWorkProfiles();
  delete process.env.UNION_MCP_WORK_DB;
  await assert.rejects(f.run,/Work database/);
  assert.equal(f.calls.length,0);
});
test('a missing stamp can be repaired by a verified same-version bundle only',async t=>{
  const f=offline(t),app=f.maintenance.previous;
  rmSync(path.join(app,'dist/build-info.json'));
  const pkg=path.join(app,'package.json');
  writeFileSync(pkg,JSON.stringify({name:'union-mcp',version:'1.2.9'}));
  await assert.rejects(f.run,/revision/);
  writeFileSync(pkg,JSON.stringify({name:'union-mcp',version:'1.3.0'}));
  f.maintenance.action='update';
  await assert.rejects(f.run,/revision/);
  f.maintenance.action='repair';
  writeFileSync(path.join(app,'dist/build-info.json'),'{}');
  await assert.rejects(f.run,/revision/);
  rmSync(path.join(app,'dist/build-info.json'));
  assert.equal((await f.run()).status,'updated');
});
test('Work requests crossing a maintenance lock may read but not queue or grant tasks',async()=>{
  const {serveWork}=await import('../dist/dashboard-work.js');
  const {Readable}=await import('node:stream');
  const calls=[];
  for(const action of ['snapshot','enqueue','task','send','approve','delegate']){
    const req=Object.assign(Readable.from([JSON.stringify({action})]),{method:'POST'});
    let status;
    const res={once(){},writeHead(n){status=n},end(){}};
    const store={call:async(_actor,input)=>{calls.push(input.action);return {}}};
    await serveWork(store,new URL('http://localhost/api/work'),req,res,true,()=>false,()=>false);
    assert.equal(status,action==='snapshot'?200:409,action);
  }
  assert.deepEqual(calls,['snapshot']);
});
function prepareRemoval(t){
  const f=offline(t),data=path.join(f.root,'data'),repoRoot=path.join(f.root,'runtime');
  mkdirSync(path.join(repoRoot,'scripts'),{recursive:true});
  writeFileSync(path.join(repoRoot,'scripts/uninstall.ps1'),readFileSync('scripts/uninstall.ps1'));
  writeFileSync(path.join(repoRoot,'node.exe'),'fixture');
  const signals=[];
  const opts={repoRoot,artifactsRoot:data,autostartPath:f.startup,managedServicesPath:path.join(data,'dashboard/managed-services.json'),
    services:{},signalTrayShutdown:async()=>{signals.push('tray');return false},spawnImpl:()=>{throw Error('unexpected spawn')}};
  return {f,data,signals,opts};
}
function activeWork(data){
  const db=new DatabaseSync(path.join(data,'dashboard/work.sqlite'));
  try{db.exec("create table tasks(status text);insert into tasks values ('running')")}finally{db.close()}
}
test('ordinary dashboard updates check active Work before release discovery',async t=>{
  const {f,data}=prepareRemoval(t);
  activeWork(data);
  const configuration=JSON.parse(readFileSync(f.configFile));
  await assert.rejects(portableUpdate({configuration,configFile:f.configFile,plain:async p=>p,progress:()=>{}}),/Active work/);
  assert.equal(existsSync(f.startup+'.update.lock'),false);
});
test('dashboard removal refuses active Work before tray or service shutdown',async t=>{
  const {runSystemUninstall}=await import('../dist/dashboard-uninstall.js');
  const {data,opts,signals}=prepareRemoval(t);
  activeWork(data);
  await assert.rejects(runSystemUninstall({...opts,removeData:false}),/work/i);
  assert.deepEqual(signals,[]);
});
test('dashboard removal checks the real inventory before signalling shutdown',{skip:process.platform!=='win32'},async t=>{
  const {runSystemUninstall}=await import('../dist/dashboard-uninstall.js');
  const {data,opts,signals}=prepareRemoval(t);
  writeFileSync(path.join(data,'personal.txt'),'private');
  await assert.rejects(runSystemUninstall({...opts,removeData:true}),/unrecognized/i);
  assert.deepEqual(signals,[]);
});
test('the installer never replaces an unverified repair cache',{skip:process.platform!=='win32'},t=>{
  const {f}=prepareRemoval(t);
  const cache=path.join(f.root,'repair-cache'),stage=path.join(f.root,'stage');
  const names=['Union-MCP-win-x64.zip','manifest.sig','manifest.json'];
  for(const dir of [cache,stage]){
    mkdirSync(dir);
    for(const name of names)writeFileSync(path.join(dir,name),dir===cache?'personal':'replacement');
  }
  const text=readFileSync('scripts/install.ps1','utf8');
  const fn=text.slice(text.indexOf('    function SignedManifest('),text.indexOf('    function GetBundle('))+
    text.slice(text.indexOf('    function SaveCache('),text.indexOf('    function InvokeBundle('));
  const script=path.join(f.root,'save.ps1');
  // Windows PowerShell 5.1 uses the local ANSI code page without a BOM.
  writeFileSync(script,"\uFEFF$ErrorActionPreference='Stop'\nfunction AssertLocal($path){}\n"+fn+
    "\n$cache=Join-Path $PSScriptRoot 'repair-cache'\ntry {SaveCache (Join-Path $PSScriptRoot 'stage')}catch {exit 0}");
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script],{windowsHide:true});
  for(const name of names)assert.equal(readFileSync(path.join(cache,name),'utf8'),'personal');
});
test('removal leaves a foreign cache intact',{skip:process.platform!=='win32'},t=>{
  const {f,data}=prepareRemoval(t);
  const cache=path.join(f.root,'repair-cache');
  mkdirSync(cache);
  const names=['Union-MCP-win-x64.zip','manifest.sig','manifest.json'];
  for(const name of names)writeFileSync(path.join(cache,name),'personal');
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File','scripts/uninstall.ps1',
    '-ArtifactsRoot',data,'-InstallRoot',f.root,'-SkipTask','-SkipShortcut','-SkipProtocol'],{windowsHide:true});
  for(const name of names)assert.equal(readFileSync(path.join(cache,name),'utf8'),'personal');
});
