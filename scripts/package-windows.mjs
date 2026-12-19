import { cpSync,copyFileSync,existsSync,mkdirSync,readFileSync,writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { sign,createPrivateKey } from 'node:crypto';
import path from 'node:path';
import { archive,sha256,verifyBundle } from './windows-bundle.mjs';

const privateKey=process.env.UNION_SIGNING_KEY;
const desktop=process.env.UNION_MCP_ENABLE_WORK==='1' ? process.env.UNION_GOOGLE_DESKTOP_JSON : undefined;
delete process.env.UNION_GOOGLE_DESKTOP_JSON;
delete process.env.UNION_SIGNING_KEY;
delete process.env.GH_TOKEN;
const version='node-v22.24.0-win-x64';
const stamp=JSON.parse(readFileSync('dist/build-info.json'));
const pkg=JSON.parse(readFileSync('package.json'));
const preview=process.argv[2]==='--preview';
if(!preview && (!privateKey || stamp.dirty!==false || stamp.commit!==process.env.RELEASE_SHA || 'v'+pkg.version!==process.env.RELEASE_TAG))throw Error('Expected a clean release build');
// Installed app credentials are visible to recipients. Never package the source JSON.
let installed;
if(desktop){
  const {clientConfig}=await import('../dist/mail-google.js');
  try{installed=clientConfig(desktop)}catch{throw Error('Invalid Google Desktop OAuth configuration')}
}else if(!preview && process.env.UNION_MCP_ENABLE_WORK==='1')throw Error('Configure UNION_GOOGLE_DESKTOP_JSON for a Work release');
const base=path.resolve('.artifacts',preview?'preview-'+process.pid:'windows-release');
const root=path.join(base,'portable'), runtime=path.join(root,'runtime');
if(existsSync(base))throw Error('Package destination already exists');
mkdirSync(runtime,{recursive:true});
const nodeZip=path.join(base,'node.zip');
if(preview&&existsSync('.artifacts/v12-node.zip'))copyFileSync('.artifacts/v12-node.zip',nodeZip);
else {
  const response=await fetch('https://nodejs.org/dist/v22.24.0/'+version+'.zip',{signal:AbortSignal.timeout(120000)});
  if(!response.ok)throw Error('Node download failed');
  writeFileSync(nodeZip,Buffer.from(await response.arrayBuffer()));
}
if(sha256(readFileSync(nodeZip))!=='4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366')throw Error('Node digest mismatch');
const run=(exe,args,cwd=process.cwd())=>execFileSync(exe,args,{cwd,stdio:'inherit',windowsHide:true});
const tar='C:/Windows/System32/tar.exe';
run(tar,['-xf',nodeZip,version+'/node.exe',version+'/LICENSE'],base);
copyFileSync(path.join(base,version,'node.exe'),path.join(runtime,'node.exe'));
copyFileSync(path.join(base,version,'LICENSE'),path.join(runtime,'NODE-LICENSE'));
for(const item of ['dist','harness','scripts','package.json','package-lock.json','LICENSE','NOTICE','THIRD_PARTY_NOTICES.md','TRADEMARK.md']){
  cpSync(item,path.join(runtime,item),{recursive:true,filter:f=>f!==path.join('dist','site')});
}
const npm=path.join(path.dirname(process.execPath),'node_modules/npm/bin/npm-cli.js');
run(process.execPath,[npm,'ci','--omit=dev','--ignore-scripts','--no-audit','--no-fund'],runtime);
if(installed)writeFileSync(path.join(runtime,'google-desktop.json'),JSON.stringify({installed}),{flag:'wx'});
const icon=path.join(base,'union.ico');
run('C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',['-NoProfile','-NonInteractive','-File','scripts/build-tray-icon.ps1','-Source',path.resolve('dashboard-ui/public/union.svg'),'-Output',icon]);
run('C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe',['/nologo','/target:winexe','/codepage:65001','/optimize+','/r:System.Windows.Forms.dll','/win32icon:'+icon,'/out:'+path.join(root,'Union MCP.exe'),path.resolve('scripts/UnionLauncher.cs')]);
run(path.join(runtime,'node.exe'),['scripts/bootstrap.mjs','--check'],runtime);
run(tar,['-a','-cf',path.join(base,archive),'Union MCP.exe','runtime'],root);
const zip=readFileSync(path.join(base,archive));
if(!preview){
  const data=Buffer.from(JSON.stringify({file:archive,size:zip.length,sha256:sha256(zip),tag:process.env.RELEASE_TAG,commit:stamp.commit}));
  const key=createPrivateKey({key:Buffer.from(privateKey,'base64'),type:'pkcs8',format:'der'});
  const signature=sign('sha256',data,key);
  verifyBundle({tag:process.env.RELEASE_TAG,commit:stamp.commit},zip,data,signature);
  writeFileSync(path.join(base,'manifest.json'),data);
  writeFileSync(path.join(base,'manifest.sig'),signature);
}
console.log('Package:',base,zip.length);
