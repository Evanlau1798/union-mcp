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
