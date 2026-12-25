import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {openSync,closeSync} from 'node:fs';
import {promisify} from 'node:util';
import {copyFile,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';

const exec=promisify(execFile),root=fileURLToPath(new URL('../',import.meta.url));
const powershell='C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const starter=path.join(root,'scripts/start-services.ps1');
const quote=value=>"'"+value.replaceAll("'","''")+"'";
const options={windowsHide:true,timeout:45000,env:{...process.env,PSModulePath:path.join(path.dirname(powershell),'Modules')}};
const native={skip:process.platform!=='win32',timeout:120000};

async function fixture(t){
  await mkdir(path.join(root,'.artifacts'),{recursive:true});
  const folder=await mkdtemp(path.join(root,'.artifacts','daemon-startup-'));
  const home=path.join(folder,'home 中文'),executable=path.join(home,'codex.exe');
  await mkdir(home);await copyFile(process.execPath,executable);await writeFile(path.join(home,'package.json'),'{"type":"commonjs"}');
  const calls=path.join(folder,'calls.jsonl'),records=path.join(folder,'service.jsonl');
  const mode=path.join(home,'mode'),worker=path.join(folder,'service.mjs');
  await writeFile(mode,'success');await writeFile(calls,'');await writeFile(records,'');
  await writeFile(path.join(home,'app-server'),`
const fs=require('node:fs'),path=require('node:path');
const mode=fs.readFileSync('mode','utf8');
fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify({args:process.argv.slice(2),home:process.env.CODEX_HOME,cwd:process.cwd()})+'\\n');
if(mode==='fail'){console.error('SYNTHETIC-PRIVATE-ERROR');process.exit(7);}
if(mode==='invalid'){console.log('{}');process.exit();}
console.log(JSON.stringify({status:'alreadyRunning',backend:'pid',managedCodexPath:process.execPath,
 socketPath:path.join(process.env.CODEX_HOME,'app-server-control','app-server-control.sock'),appServerVersion:'fixture'}));
`);
  await writeFile(worker,`import{appendFileSync}from'node:fs';appendFileSync(${JSON.stringify(records)},JSON.stringify({pid:process.pid})+'\\n');setInterval(()=>{},1000);`);
  const configFile=path.join(folder,'startup.json');
  const config={codex_daemon:{home,executable},services:[{name:'fixture',executable:process.execPath,
    arguments:[worker],identity_arguments:[worker],working_directory:folder,
    stdout:path.join(folder,'service.stdout'),stderr:path.join(folder,'service.stderr')}]};
  t.after(async()=>{
    const loader=path.join(root,'scripts/load-service-native.ps1');
    await exec(powershell,['-NoProfile','-Command',`. ${quote(loader)}; Use-UnionServiceNative; [UnionServiceNative]::ListProcesses() | Where-Object { $_.ExecutablePath -eq ${quote(process.execPath)} -and $_.CommandLine -and $_.CommandLine.Contains(${quote(worker)}) } | ForEach-Object { Stop-Process -Id $_.ProcessId -ErrorAction Stop }`],options);
    await rm(folder,{recursive:true,force:true,maxRetries:8,retryDelay:100});
  });
  const rows=async file=>(await readFile(file,'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
  let sequence=0;
  const run=async()=>{
    await writeFile(configFile,JSON.stringify(config));
    const out=path.join(folder,`run-${++sequence}.stdout`),err=out+'.stderr';
    const stdout=openSync(out,'wx'),stderr=openSync(err,'wx');let code;
    try{
      const child=spawn(powershell,['-NoProfile','-NonInteractive','-File',starter,'-ConfigPath',configFile],{...options,stdio:['ignore',stdout,stderr]});
      code=await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>{child.kill();reject(Error('Startup root timed out'));},30000);
        child.once('error',e=>{clearTimeout(timer);reject(e);});child.once('exit',value=>{clearTimeout(timer);resolve(value);});
      });
    }finally{closeSync(stdout);closeSync(stderr);}
    const result={stdout:await readFile(out,'utf8'),stderr:await readFile(err,'utf8')};
    if(code!==0)throw Object.assign(Error('Startup failed: '+result.stderr.trim()),result,{code});return result;
  };
  return{folder,home,executable,calls,records,mode,config,rows,run};
}

test('explicit managed-daemon prerequisite runs before services and repeated startup preserves service identity',native,async t=>{
  const f=await fixture(t);
  const first=JSON.parse((await f.run()).stdout),second=JSON.parse((await f.run()).stdout);
  assert.equal((await f.rows(f.calls)).length,2,'each explicit startup must ensure the managed daemon');
  for(const row of await f.rows(f.calls)){
    assert.deepEqual(row.args,['daemon','start']);assert.equal(row.home,f.home);assert.equal(row.cwd,f.home);
  }
  assert.equal(first.codex_daemon.status,'alreadyRunning');
  assert.equal(first.services[0].process_id,second.services[0].process_id);
  assert.equal(second.services[0].status,'already_running');assert.equal((await f.rows(f.records)).length,1);
});

test('daemon startup failures and malformed readiness prevent service launch without exposing provider stderr',native,async t=>{
  const f=await fixture(t);
  for(const mode of ['fail','invalid']){
    await writeFile(f.mode,mode);
    await assert.rejects(f.run(),error=>{assert.doesNotMatch(error.stderr,/SYNTHETIC-PRIVATE-ERROR/);return true;});
    assert.equal((await f.rows(f.records)).length,0);
  }
});

test('daemon prerequisite rejects invalid config and protected log collisions before executing native commands',native,async t=>{
  const f=await fixture(t),original=structuredClone(f.config);
  for(const daemon of [{home:'relative',executable:f.executable},{home:f.home,executable:path.join(f.home,'missing.exe')},{home:f.home,executable:f.executable,extra:true},null]){
    f.config.codex_daemon=daemon;await assert.rejects(f.run());
  }
  f.config.codex_daemon=original.codex_daemon;
  f.config.services[0].stdout=f.executable;
  await assert.rejects(f.run());
  assert.equal((await f.rows(f.calls)).length,0);assert.equal((await f.rows(f.records)).length,0);
});
