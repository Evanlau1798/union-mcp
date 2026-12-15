import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,createHash} from 'node:crypto';
import {verifyBundle} from '../scripts/windows-bundle.mjs';

test('portable release must match trusted signature, tag, commit and exact bytes',()=>{
  const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const zip=Buffer.from('test');
  const release={tag:'v1.2.0',commit:'a'.repeat(40)};
  const data=Buffer.from(JSON.stringify({...release,file:'Union-MCP-win-x64.zip',sha256:createHash('sha256').update(zip).digest('hex'),size:zip.length}));
  const signature=sign('sha256',data,privateKey);
  verifyBundle(release,zip,data,signature,publicKey);
  assert.throws(()=>verifyBundle(release,zip,data,signature));
  assert.throws(()=>verifyBundle(release,Buffer.from('tEst'),data,signature,publicKey));
  assert.throws(()=>verifyBundle({...release,commit:'b'.repeat(40)},zip,data,signature,publicKey));
  assert.throws(()=>verifyBundle({...release,tag:'v1.1.1'},zip,data,signature,publicKey));
});

test('native profile preserves literal settings without evaluating PowerShell',async()=>{
  const {parseProfile}=await import('../scripts/profile.mjs');
  const call="& 'C:\\tools\\node.exe' 'C:\\tools\\dist\\server.js'";
  const text="\ufeff$ErrorActionPreference = 'Stop'\r\n$env:UNION_MCP_STATE_DIR = 'C:\\a''s folder'\r\n"+call;
  assert.deepEqual(parseProfile(text).env,{UNION_MCP_STATE_DIR:"C:\\a's folder"});
  for(const bad of ['Get-Content secret',"$env:NODE_OPTIONS = 'x'",call,"$env:UNION_HOME = $(whoami)"])assert.throws(()=>parseProfile(text+'\n'+bad));
});

test('first launch creates direct dashboard and tray registrations, preserves existing credentials',async t=>{
  const {mkdtempSync,writeFileSync,readFileSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const path=await import('node:path');
  const {initialize}=await import('../scripts/bootstrap.mjs');
  const root=mkdtempSync(path.join(tmpdir(),'union-launch-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const {config,auth,startup}=initialize(root,path.join(root,'runtime'));
  writeFileSync(auth,'existing');
  const before=readFileSync(config);
  initialize(root,path.join(root,'runtime'));
  assert.deepEqual(readFileSync(config),before);
  assert.equal(readFileSync(auth,'utf8'),'existing');
  const entry=JSON.parse(readFileSync(startup)).services[0];
  assert.equal(path.basename(entry.executable),'node.exe');
  assert.equal(entry.name,'union-dashboard');
});

test('parallel first-use setup never overwrites an existing account',async t=>{
  const {writeAuthFile,readAuthFile}=await import('../dist/dashboard-auth.js');
  const {mkdtempSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const path=await import('node:path');
  const root=mkdtempSync(path.join(tmpdir(),'union-auth-first-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=path.join(root,'auth.json');
  writeAuthFile(file,'first','password123',Date.now(),true);
  assert.throws(()=>writeAuthFile(file,'later','password123',Date.now(),true),{code:'EEXIST'});
  assert.equal(readAuthFile(file).username,'first');
});
