import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync,mkdtempSync,writeFileSync,readFileSync,mkdirSync,rmSync,existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const windows={skip:process.platform!=='win32'};
function fixture(t) {
  const base=mkdtempSync(path.join(tmpdir(),'union-maint-'));
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  const root=path.join(base,'Union MCP'),data=path.join(root,'data'),node=path.join(root,'runtime/node.exe');
  const put=(name,value)=>{const file=path.join(root,name);mkdirSync(path.dirname(file),{recursive:true});writeFileSync(file,typeof value==='string'?value:JSON.stringify(value));};
  const setup=()=>{
    put('data/union-update.json',{portable_root:root,startup_config:path.join(data,'union-autostart.json'),node_executable:node,targets:[]});
    put('data/union-autostart.json',{services:[{name:'union-dashboard',ready_port:55891,executable:node}]});
    put('data/dashboard/auth.json','unchanged');
    put('runtime/package.json',{version:'1.3.0',name:'union-mcp'});
    put('runtime/dist/build-info.json',{commit:'a'.repeat(40),dirty:false});
    put('Union MCP.exe','stub');
  };
  function run(keys,lang='en-US',exe='powershell.exe',redirected=false){
    const cmd="[Console]::OutputEncoding=[Text.Encoding]::UTF8;[Threading.Thread]::CurrentThread.CurrentUICulture='"+lang+"';"+
      "$global:answers=[Collections.Queue]::new();foreach($k in $env:KEYS.Split(',')){$global:answers.Enqueue($k)};"+
      "function Read-Host($Prompt){[Console]::WriteLine($Prompt);if(!$global:answers.Count){throw 'unexpected prompt'};$global:answers.Dequeue()};"+
      "function Invoke-RestMethod($Uri){if($env:KEYS -notlike '2,*'){throw 'unexpected download'};if($Uri -like '*latest'){return @{tag_name='v1.3.0'}};@{object=@{type='commit';sha=('a'*40)}}};function Start-Process{throw 'unexpected start'};"+
      "$code=[IO.File]::ReadAllText((Resolve-Path 'scripts/install.ps1'));"+
      (redirected?"":"$code=$code.Replace('$readonlyInput = $true','$readonlyInput = $false').Replace('$readonlyInput = [Console]::IsInputRedirected','$readonlyInput = $false');")+
      "try{Invoke-Expression $code;'caller-alive'}catch{[Console]::WriteLine($_.Exception.Message);exit 5}";
    const result=spawnSync(exe,['-NoProfile','-NonInteractive','-Command',cmd],{timeout:20000,env:{...process.env,LOCALAPPDATA:base,KEYS:keys},encoding:'utf8'});
    assert.equal(result.status,0,result.stdout+result.stderr);
    assert.match(result.stdout,/caller-alive/);
    assert.doesNotMatch(result.stdout,/Setup interrupted|unexpected prompt/);
    return result.stdout;
  }
  return {root,put,setup,run};
}
test('existing installation offers maintenance without downloading or opening a browser',windows,t=>{
  const {setup,run}=fixture(t);setup();
  const text=run('0');
  assert.match(text,/1\.3\.0/);
  for(const label of ['Open dashboard','update','repair','Uninstall'])assert.ok(text.toLowerCase().includes(label.toLowerCase()),text);
});
test('legacy portable root may end in separators without adopting a different directory',windows,t=>{
  const {setup,run,root,put}=fixture(t);setup();
  const file=path.join(root,'data/union-update.json');
  const config=JSON.parse(readFileSync(file,'utf8'));
  for(const suffix of ['\\','/']){
    put('data/union-update.json',{...config,portable_root:root+suffix});
    const original=readFileSync(file,'utf8');
    assert.match(run('0'),/Open dashboard/);
    assert.equal(readFileSync(file,'utf8'),original);
  }
  for(const portable_root of [root+' copy\\',root+'\\other\\..\\',[root]]){
    put('data/union-update.json',{...config,portable_root});
    assert.match(run('0'),/cannot verify/i);
  }
});
test('retained data offers reinstallation, refusal preserves account and does not fetch',windows,t=>{
  const {root,setup,run}=fixture(t);setup();
  rmSync(path.join(root,'runtime'),{recursive:true});rmSync(path.join(root,'Union MCP.exe'));
  assert.match(run('n'),/reinstall/i);
  assert.equal(readFileSync(path.join(root,'data/dashboard/auth.json'),'utf8'),'unchanged');
  assert.ok(!existsSync(path.join(root,'runtime')));
});
test('foreign directory and incorrect portable root are never adopted',windows,t=>{
  const {root,put,setup,run}=fixture(t);put('other.txt','keep');
  assert.match(run('0'),/cannot verify/i);
  setup();put('data/union-update.json',{portable_root:tmpdir()});
  assert.match(run('0'),/cannot verify/i);
  assert.equal(readFileSync(path.join(root,'other.txt'),'utf8'),'keep');
});
test('offline inspection names missing runtime, never launches an unverified binary',windows,t=>{
  const {setup,run}=fixture(t);setup();
  assert.match(run('3,n,0'),/node\.exe/);
});

test('unknown version pointer and preview markers fail closed',windows,t=>{
  const {setup,put,run}=fixture(t);setup();
  put('current.txt','..\\runtime');
  assert.match(run('1'),/cannot verify/i);
});
test('PowerShell 7 uses the same maintenance choices and supports cancelling before network',windows,t=>{
  const {setup,run}=fixture(t);setup();
  const output=run('3,n,0','ja-JP','pwsh.exe');
  assert.match(output,/修復/);
  assert.match(output,/インストール/);
});
test('an isolated preview cannot claim the current user installation',windows,t=>{
  const {setup,run,put}=fixture(t);setup();
  put('data/isolated-preview','55892');
  assert.match(run('2'),/cannot verify/i);
});
test('after full removal an empty directory permits installation without touching foreign files',windows,t=>{
  const {root,run}=fixture(t);
  mkdirSync(root);
  assert.match(run('n'),/Download and install/);
});
test('retained startup directory locked during removal does not start reinstallation',windows,t=>{
  const {root,setup,put,run}=fixture(t);setup();
  rmSync(path.join(root,'runtime'),{recursive:true});rmSync(path.join(root,'Union MCP.exe'));
  put('data/union-autostart.json.update.lock','active');
  assert.match(run('n'),/in progress/);
});
test('check, removal choices and declining deletion stay in one maintenance session',windows,t=>{
  const {root,put,setup,run}=fixture(t);setup();
  copyFileSync(process.execPath,path.join(root,'runtime/node.exe'));
  for (const name of ['dashboard','server']) put('runtime/dist/'+name+'.js','');
  put('runtime/scripts/bootstrap.mjs','');
  copyFileSync('scripts/uninstall.ps1',path.join(root,'runtime/scripts/uninstall.ps1'));
  put('runtime/scripts/maintenance.mjs',"if(process.argv[3]==='status')console.log('Dashboard off');else if(process.argv[3]!=='check')process.exit(3)");
  const output=run('2,4,0,4,1,n,4,2,no,3,n,0');
  assert.match(output,/No newer version/);
  assert.match(output,/0 Cancel and return/);
  assert.match(output,/confirmation/i);
  assert.match(output,/Checking startup files/);
  assert.match(output,/Stop and remove.*keep accounts, channels and chats/i);
  assert.match(output,/Startup files passed.*try opening/i);
  assert.equal(output.match(/Choose 1-4/g)?.length,6);
});
test('legacy portable builds explain how to gain local maintenance support',windows,t=>{
  const {root,put,setup,run}=fixture(t);setup();
  for(const file of ['node.exe','scripts/bootstrap.mjs','dist/dashboard.js','dist/server.js'])put('runtime/'+file,'');
  assert.match(run('0'),/update.*maintenance/i);
});
test('redirected input cannot consent to download or removal',windows,t=>{
  const {run}=fixture(t);
  const output=run('yes','en-US','powershell.exe',true);
  assert.match(output,/interactive PowerShell/);
  assert.doesNotMatch(output,/Download and install/);
});
test('maintenance respects the saved dashboard language without trusting an unknown language',windows,t=>{
  const {run,setup,put}=fixture(t);setup();
  put('data/dashboard/language.json',{language:'zh-TW'});
  assert.match(run('0'),/解除安裝/);
  put('data/dashboard/language.json',{language:'other'});
  assert.match(run('0'),/Uninstall/);
});
