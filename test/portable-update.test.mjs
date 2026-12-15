import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {rewriteTunnel,replaceChecked} from '../scripts/portable-update.mjs';

test('repoint only the registered OpenAI command and preserve the rest of the channel',()=>{
  const profile='C:\\User folder\\start-stdio.ps1';
  const cmd='"C:\\Windows\\powershell.exe" -NoProfile -File "'+profile+'"';
  const yaml='mcp:\r\n  command: '+JSON.stringify(cmd)+'\r\n  other: "kept"\r\n';
  const next=rewriteTunnel(yaml,profile,'C:\\New folder');
  assert.match(next,/profile\.mjs/);
  assert.ok(!JSON.parse(next.split('command: ')[1].split('\r')[0]).includes('\\'));
  assert.equal(rewriteTunnel(next,profile,'C:\\New folder'),next);
  assert.ok(next.endsWith('\r\n  other: "kept"\r\n'));
  assert.throws(()=>rewriteTunnel(yaml+yaml,profile,'C:\\New folder'));
  assert.throws(()=>rewriteTunnel(yaml,'C:\\other.ps1','C:\\New folder'));
  assert.throws(()=>rewriteTunnel(yaml.replace('-NoProfile','-Command custom'),'C:\\User folder\\start-stdio.ps1','C:\\New folder'));
});
test('updater refuses to replace an external edit, including during rollback',async t=>{
  const root=mkdtempSync(path.join(tmpdir(),'union-switch-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=path.join(root,'current.txt');
  writeFileSync(file,'before');
  const orig=Buffer.from('before'),next=Buffer.from('after');
  await replaceChecked(file,orig,next);
  assert.equal(readFileSync(file,'utf8'),'after');
  writeFileSync(file,'external');
  await assert.rejects(replaceChecked(file,next,orig));
  assert.equal(readFileSync(file,'utf8'),'external');
});
test('first migration limits ACL changes to the isolated version under the configured data root',{skip:process.platform!=='win32'},async t=>{
  const {execFileSync}=await import('node:child_process');
  const {mkdirSync}=await import('node:fs');
  const root=mkdtempSync(path.join(tmpdir(),'union-private-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const data=path.join(root,'custom'),file=path.join(data,'union-update.json');
  const dir=path.join(data,'updates','portable','versions','a'.repeat(40));
  mkdirSync(dir,{recursive:true});
  writeFileSync(file,JSON.stringify({repository:path.join(root,'repo')}));
  const secure=target=>execFileSync('powershell.exe',['-NoProfile','-File','scripts/update-services.ps1','-ConfigPath',file,'-Mode','Private','-DirectoryPath',target],{windowsHide:true,stdio:'pipe',env:{...process.env,PSModulePath:'C:/Windows/System32/WindowsPowerShell/v1.0/Modules'}});
  assert.throws(()=>secure(data));
  assert.throws(()=>secure(path.dirname(dir)));
  assert.equal(JSON.parse(secure(dir)).status,'private');
  const legacy=path.join(root,'repo','.artifacts','updates','b'.repeat(24));
  mkdirSync(legacy,{recursive:true});
  assert.equal(JSON.parse(secure(legacy)).status,'private');
});
test('startup needs two consecutive healthy samples and a finite retry budget',async()=>{
  const {waitHealthy}=await import('../scripts/portable-update.mjs');
  let calls=0;
  await waitHealthy(async()=>{if(++calls===2)throw Error('not ready');},5,0);
  assert.equal(calls,4);
  calls=0;
  await assert.rejects(waitHealthy(async()=>{calls++;throw Error('offline');},3,0),/offline/);
  assert.equal(calls,3);
});
test('offline bridge selects the registered dashboard rather than the downloaded tool',async t=>{
  const {migrationRoot}=await import('../scripts/portable-update.mjs');
  const root=mkdtempSync(path.join(tmpdir(),'union-bridge-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const profile=path.join(root,'start-dashboard.ps1'),startup_config=path.join(root,'startup.json');
  writeFileSync(profile,"& 'node.exe' '"+path.join(root,'dist/dashboard.js')+"'");
  writeFileSync(startup_config,JSON.stringify({services:[{name:'union-dashboard',identity_arguments:['-File',profile]}]}));
  assert.equal(await migrationRoot({startup_config},async x=>x),root);
  writeFileSync(profile,"& 'node.exe' '"+path.join(root,'dist/server.js')+"'");
  await assert.rejects(migrationRoot({startup_config},async x=>x));
});
test('health errors distinguish failed tunnel, missing service, and ambiguous identity',async()=>{
  const {healthReason}=await import('../scripts/portable-update.mjs');
  const active=[{service:'http'},{service:'openai'}];
  const http={name:'http',running:true}, tunnel={name:'openai',running:true};
  assert.equal(healthReason(active,[http,tunnel]),'health_failed');
  assert.equal(healthReason(active,[http,{name:'openai',running:false}]),'tunnel_failed');
  assert.equal(healthReason(active,[http,{name:'openai',ambiguous:true}]),'service_identity');
  assert.equal(healthReason(active,[tunnel]),'service_identity');
});
