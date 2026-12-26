import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,mkdirSync,writeFileSync,existsSync,rmSync,readFileSync} from 'node:fs';
import {spawnSync,execFileSync} from 'node:child_process';
import * as boot from '../scripts/bootstrap.mjs';

const windows={skip:process.platform!=='win32'};
function folder(t){
  const dir=mkdtempSync(path.join(tmpdir(),"union's launcher "));
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5}));
  return dir;
}
test('migration resolves the stable EXE and existing account instead of creating portable/data',windows,async t=>{
  const data=folder(t),root=path.join(data,'updates/portable');
  const app=path.join(root,'versions','a'.repeat(40),'runtime');
  mkdirSync(app,{recursive:true});
  const auth=path.join(data,'existing.json');
  const config=path.join(data,'dashboard/config.json');
  mkdirSync(path.dirname(config));
  const startup=path.join(data,'existing-startup.json');
  writeFileSync(path.join(data,'union-update.json'),JSON.stringify({portable_root:root,startup_config:startup}));
  writeFileSync(config,JSON.stringify({artifacts_root:data,auth_path:auth,port:31003}));
  writeFileSync(auth,'unchanged');
  writeFileSync(path.join(root,'current.txt'),'a'.repeat(40));
  const info=boot.initialize(root,app);
  assert.equal(info.auth,auth);
  assert.equal(info.url,'http://127.0.0.1:31003');
  assert.equal(info.startup,startup);
  assert.ok(!existsSync(path.join(root,'data')));
  writeFileSync(path.join(app,'../Union MCP.exe'),'signed candidate');
  const edit=await boot.launcherEdit({root,app,plain:async file=>file});
  assert.equal(edit.file,path.join(root,'Union MCP.exe'));
  assert.equal(edit.before,null);
  assert.equal(edit.after.toString(),'signed candidate');
  assert.equal(readFileSync(auth,'utf8'),'unchanged');
});

test('portable login returns a stable escaped password reset command', windows,async t=>{
  const {serveDashboard}=await import('../dist/dashboard-server.js');
  const root=folder(t),repoRoot=path.join(root,'versions','a'.repeat(40),'runtime');
  mkdirSync(repoRoot,{recursive:true});
  const launcher=path.join(root,'Union MCP.exe');
  writeFileSync(launcher,'fixture');
  const artifactsRoot=path.join(root,'data');
  const dash=await serveDashboard({port:0,repoRoot,artifactsRoot,authPath:path.join(artifactsRoot,'dashboard/auth.json'),
    dbPath:path.join(root,'db.sqlite'),autostartPath:path.join(root,'startup.json'),managedServicesPath:path.join(root,'managed.json'),
    staticDir:repoRoot,services:{async listStatuses(){return [];}}});
  try{
    const info=await (await fetch(dash.url+'/api/auth/me')).json();
    assert.equal(info.init_command,"& '"+launcher.replaceAll("'","''")+"' init-auth");
  }finally{await dash.close();}
});

test('Windows installer asks for confirmation in the Windows display language before network access',windows, t=>{
  const env={...process.env,LOCALAPPDATA:folder(t)};
  const command="[Console]::OutputEncoding=[Text.Encoding]::UTF8; [Threading.Thread]::CurrentThread.CurrentUICulture='ja-JP'; function Read-Host($Prompt){[Console]::WriteLine($Prompt);'n'}; function Invoke-RestMethod {throw 'unexpected download'}; $errors=$null; $script=[Management.Automation.Language.Parser]::ParseFile((Resolve-Path 'scripts/install.ps1'),[ref]$null,[ref]$errors); if($errors){throw 'Invalid PowerShell script'}; & $script.GetScriptBlock()";
  assert.match(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{env,encoding:'utf8'}),/インストール/);
});

test('native protocol rejects command injection and routes only exact actions',windows,t=>{
  const root=folder(t),exe=path.join(root,'Union MCP.exe');
  execFileSync('C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe',['/nologo','/target:winexe','/r:System.Windows.Forms.dll','/out:'+exe,path.resolve('scripts/UnionLauncher.cs')]);
  for(const arg of ['union-mcp://control','union-mcp://repair?path=evil','union-mcp://init-auth','union-mcp://dashboard/extra'])
    assert.equal(spawnSync(exe,[arg],{timeout:3000}).status,2);
  const runtime=path.join(root,'runtime');
  mkdirSync(path.join(runtime,'scripts'),{recursive:true});
  const node=path.join(runtime,'node.exe');
  const src=path.join(root,'probe.cs');
  writeFileSync(src,'class Probe {static void Main(string[] args){System.IO.File.WriteAllText("action.txt",string.Join(" ",args));}}');
  execFileSync('C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe',['/nologo','/out:'+node,src]);
  for(const [arg,action] of [['union-mcp://repair/','repair'],['init-auth','init-auth'],['union-mcp://dashboard','dashboard'],['control','control']]){
    assert.equal(spawnSync(exe,[arg],{timeout:5000,windowsHide:true}).status,0);
    assert.equal(readFileSync(path.join(runtime,'action.txt'),'utf8'),'scripts/bootstrap.mjs '+action);
  }
});
test('repair requires consent, stable identity and an exclusive update lock',async t=>{
  const startup=path.join(folder(t),'startup.json');
  let changed=0;
  let state={pid:32,owner:32,healthy:false};
  const recover=async(approve)=>boot.recover({startup,inspect:async()=>({...state}),approve,repair:async()=>{changed++;state.healthy=true;}});
  assert.equal(await recover(()=>false),false);
  await assert.rejects(recover(()=>{state.pid=31;state.owner=31;return true;}));
  state.owner=99;
  await assert.rejects(recover(()=>true));
  state.owner=31;
  assert.equal(changed,0);
  assert.equal(await recover(()=>true),true);
  assert.equal(await recover(()=>assert.fail('already healthy')),true);
  assert.equal(changed,1);
  writeFileSync(startup+'.update.lock','held');
  await assert.rejects(recover(()=>true));
  assert.equal(readFileSync(startup+'.update.lock','utf8'),'held');
});

test('tray opens only the configured local dashboard root and reloads saved language',windows,t=>{
  const dir=folder(t);
  const probe=path.join(dir,'probe.cs');
  const exe=path.join(dir,'probe.exe');
  writeFileSync(probe,`using System; using System.IO; using UnionMcpTray; class Probe { static void Main() {
    Console.OutputEncoding=new System.Text.UTF8Encoding(false);
    foreach(var url in new[]{"http://127.0.0.1:55901","http://localhost:28330/path?q=1#x","https://union-mcp.evanlau1798.com/dashboard","http://user@localhost:28330","http://192.168.1.10:28330"}) {
      Console.WriteLine(TrayApplicationContext.DashboardTarget(url)??"refused");
    }
    foreach(var lang in new[]{"zh-TW","en","ja","zh-CN"}) {
      File.WriteAllText("language.json","{\\"language\\":\\""+lang+"\\"}");
      Console.WriteLine(TrayApplicationContext.TextFor(TrayApplicationContext.Language(Path.GetFullPath("tray-status.json")), "Open", "開啟", "打开", "開く"));
    }
  }}`);
  execFileSync('C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe',['/nologo','/codepage:65001','/main:Probe','/r:System.Windows.Forms.dll','/r:System.Web.Extensions.dll','/r:System.Drawing.dll','/out:'+exe,probe,...['TrayActions','TrayHost','UnionTray'].map(s=>path.resolve('src/tray/'+s+'.cs'))]);
  assert.deepEqual(execFileSync(exe,[],{cwd:dir,encoding:'utf8'}).trim().split(/\r?\n/),['http://127.0.0.1:55901/','http://localhost:28330/','refused','refused','refused','開啟','Open','開く','打开']);
});
test('repair verifies the replacement again if the old connection closed during restart',async t=>{
  const startup=path.join(folder(t),'startup.json');
  let probes=0,restarts=0;
  const inspect=async()=>({pid:8+restarts,owner:8+restarts,healthy:restarts>0&&++probes===2});
  assert.equal(await boot.recover({startup,inspect,approve:()=>true,repair:()=>{restarts++;}}),true);
  assert.equal(restarts,1);
  assert.equal(probes,2);
});

test('opening the dashboard serializes startup with updates and releases on failure',async t=>{
  const startup=path.join(folder(t),'startup.json');
  await assert.rejects(boot.withStartupLock(startup,async()=>{
    assert.equal(JSON.parse(readFileSync(startup+'.update.lock','utf8')).pid,process.pid);
    await assert.rejects(boot.withStartupLock(startup,()=>assert.fail('entered twice')),/busy/);
    throw Error('startup failed');
  }),/startup failed/);
  assert.equal(existsSync(startup+'.update.lock'),false);
});

test('first login shows setup prompts without database warnings', t=>{
  const dir=folder(t);
  writeFileSync(path.join(dir,'language.json'),JSON.stringify({language:'zh-TW'}));
  const result=spawnSync(process.execPath,['--input-type=module','-e',`
    import {launcherLanguage} from './scripts/bootstrap.mjs';
    const language=await launcherLanguage(process.argv[1]);
    await import('./dist/dashboard-auth.js');
    console.log(language);
  `,path.join(dir,'auth.json')],{encoding:'utf8',env:{...process.env,NODE_NO_WARNINGS:'0',NODE_OPTIONS:''}});
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.stdout.trim(),'zh-TW');
  assert.equal(result.stderr,'');
});

test('launcher can open and repair with a damaged language preference',async t=>{
  const dir=folder(t),auth=path.join(dir,'auth.json');
  const expected=await boot.launcherLanguage(auth);
  assert.ok(['en','zh-TW','zh-CN','ja'].includes(expected));
  writeFileSync(path.join(dir,'language.json'),'{');
  assert.equal(await boot.launcherLanguage(auth),expected);
  assert.equal(readFileSync(path.join(dir,'language.json'),'utf8'),'{');
});

function accountPrompt(root,action,input){
  const preload=`
    import {PassThrough} from 'node:stream';
    import cp from 'node:child_process';
    import {syncBuiltinESMExports} from 'node:module';
    // Do not start real services, dialogs or a browser from the test.
    cp.spawn=()=>process.exit(42);
    cp.execFileSync=(_,args,opts)=>process.exit(args.includes('scripts/start-services.ps1')?
      (opts.env.UNION_DASHBOARD_RECOVERY==='1'&&args.at(-1)==='union-dashboard'?43:44):42);
    syncBuiltinESMExports();
    const tty=new PassThrough();
    tty.isTTY=true;
    Object.defineProperty(process,'stdin',{value:tty});
    const steps=${JSON.stringify(input.split(/(?<=\r)/))};
    function typeNext(){
      if(steps.length>1){tty.write(steps.shift());setImmediate(typeNext);}
      else tty.end(steps[0]);
    }
    tty.once('resume',()=>setImmediate(typeNext));
  `;
  return spawnSync(process.execPath,[
    '--import','data:text/javascript,'+encodeURIComponent(preload),'scripts/bootstrap.mjs',action,
  ],{encoding:'utf8',timeout:10000,env:{...process.env,NODE_OPTIONS:'',UNION_INSTALL_ROOT:root}});
}

test('cancelling account setup exits cleanly without starting services or changing credentials',windows,t=>{
  const root=folder(t);
  const {auth}=boot.initialize(root,boot.runtime);
  for(const action of ['open','init-auth']){
    if(action==='init-auth')writeFileSync(auth,'original');
    for(const input of ['\x03','test-user\r\x03','test-user\rtest-only\r\x03','']){
      const result=accountPrompt(root,action,input);
      assert.match(result.stdout,/2-64, A-Z/);
      if(input.includes('\r'))assert.match(result.stdout,/8-256/);
      assert.equal(result.status,0,result.stderr);
      if(action==='open')assert.equal(existsSync(auth),false);
      else assert.equal(readFileSync(auth,'utf8'),'original');
    }
  }
});

test('first launch can resume after cancellation and save before starting services',windows,t=>{
  const root=folder(t);
  const {auth}=boot.initialize(root,boot.runtime);
  assert.equal(accountPrompt(root,'open','\x03').status,0);
  const result=accountPrompt(root,'open','test-user\rtest-only\rtest-only\r');
  assert.equal(result.status,43,result.stderr);
  assert.doesNotMatch(result.stdout,/test-only/);
  assert.equal(JSON.parse(readFileSync(auth,'utf8')).username,'test-user');
});
test('opening a stopped dashboard with local recovery does not prompt or enable channels',async t=>{
  const startup=path.join(folder(t),'startup.json');
  let state={pid:null,owner:null,healthy:false},prompts=0,starts=0;
  const result=await boot.recover({startup,autoStart:true,inspect:async()=>({...state}),approve:()=>{prompts++;return false;},
    repair:async()=>{starts++;state={pid:47,owner:47,healthy:true};}});
  assert.deepEqual({result,prompts,starts},{result:true,prompts:0,starts:1});
});
test('automatic recovery still requests consent for a hung dashboard and rejects another owner',async t=>{
  const startup=path.join(folder(t),'startup.json');
  let prompts=0;
  const attempt=owner=>boot.recover({startup,autoStart:true,inspect:async()=>({pid:32,owner,healthy:false}),
    approve:()=>{prompts++;return false;},repair:()=>assert.fail('unapproved')});
  assert.equal(await attempt(32),false);
  assert.equal(prompts,1);
  await assert.rejects(attempt(33),/port/);
  assert.equal(prompts,1);
});
test('tray recovery is installation scoped and never selects a user channel',async t=>{
  const root=folder(t),app=boot.runtime;
  const {startup}=boot.initialize(root,app);
  const config=JSON.parse(readFileSync(startup));
  config.services.unshift({name:'openai-tunnel-example'});
  writeFileSync(startup,JSON.stringify(config));
  const calls=[];
  await boot.ensureTray(startup,app,args=>calls.push(args));
  assert.deepEqual(calls,[['-ConfigPath',startup,'-ServiceName','union-tray']]);
  config.services.find(s=>s.name==='union-tray').executable=path.join(root,'unrelated.exe');
  writeFileSync(startup,JSON.stringify(config));
  await assert.rejects(boot.ensureTray(startup,app,()=>assert.fail('unrelated binary')),/changed/);
});
test('local control resumes cancelled first account setup without enabling autostart',windows,t=>{
  const root=folder(t);
  const {auth}=boot.initialize(root,boot.runtime);
  assert.equal(accountPrompt(root,'control','\x03').status,0);
  assert.equal(existsSync(auth),false);
  assert.equal(accountPrompt(root,'control','test-user\rtest-only\rtest-only\r').status,43);
});
