import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,realpathSync,rmSync,mkdirSync,readFileSync,writeFileSync,existsSync,copyFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
const windows={skip:process.platform!=='win32'};
function lab(t){
  const parent=realpathSync.native(mkdtempSync(path.join(tmpdir(),"Union's menu ")));
  t.after(()=>rmSync(parent,{recursive:true,force:true,maxRetries:3}));
  const root=path.join(parent,'Union MCP'),programs=path.join(parent,'Programs'),app=path.join(root,'runtime'),scripts=path.join(app,'scripts');
  const data=path.join(root,'data'),launcher=path.join(root,'Union MCP.exe'),startup=path.join(data,'union-autostart.json');
  for(const dir of [programs,scripts,data])mkdirSync(dir,{recursive:true});
  writeFileSync(launcher,'stub');writeFileSync(path.join(app,'node.exe'),'stub');
  writeFileSync(startup,'{"services":[]}');
  writeFileSync(path.join(data,'union-update.json'),JSON.stringify({portable_root:root,startup_config:startup,node_executable:path.join(app,'node.exe')}));
  copyFileSync('scripts/install.ps1',path.join(scripts,'install.ps1'));
  const copy=path.join(root,'Union-Maintenance.ps1');
  const menu=path.join(scripts,'start-menu.ps1');
  copyFileSync('scripts/start-menu.ps1',menu);
  const ps=args=>execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',...args],{encoding:'utf8',windowsHide:true,env:{...process.env,MENU:programs}});
  function install(){ps(['-File',menu,'-InstallRoot',root,'-Programs',programs]);}
  const list=()=>JSON.parse(ps(['-Command',"[Console]::OutputEncoding=[Text.Encoding]::UTF8;$w=New-Object -ComObject WScript.Shell;ConvertTo-Json -Compress -InputObject @(Get-ChildItem $env:MENU -Filter *.lnk | ForEach-Object {$l=$w.CreateShortcut($_.FullName);@{target=$l.TargetPath;args=$l.Arguments}})"]));
  return {install,list,root,data,launcher,copy,programs,ps,startup};
}
test('per-user launch and offline maintenance links are idempotent and scoped to this installation',windows,t=>{
  const {install,list,launcher,copy,programs,ps,data,root,startup}=lab(t);
  install();install();
  const links=list();
  assert.equal(links.length,2);
  assert.equal(links.find(l=>l.target===launcher)?.args,'control');
  assert.ok(links.some(l=>l.target.endsWith('powershell.exe')&&l.args.endsWith('"'+copy+'"')));
  assert.ok(readFileSync(copy,'utf8').includes('function ShowMenu'));
  ps(['-File',path.resolve('scripts/uninstall.ps1'),'-ArtifactsRoot',data,'-InstallRoot',root,'-AutostartPath',startup,
    '-SkipTask','-SkipProtocol','-ShortcutPath',path.join(programs,'Union MCP.lnk')]);
  assert.equal(list().length,0);
  assert.ok(!existsSync(copy));
});
test('shortcut setup recognizes legacy trailing separators and refuses a different root',windows,t=>{
  const {install,list,data,root}=lab(t);
  const file=path.join(data,'union-update.json');
  const config=JSON.parse(readFileSync(file,'utf8'));
  writeFileSync(file,JSON.stringify({...config,portable_root:root+' copy\\'}));
  assert.throws(install);
  assert.equal(list().length,0);
  writeFileSync(file,JSON.stringify({...config,portable_root:root+'\\'}));
  install();
  assert.equal(list().length,2);
});
test('preview registration is skipped and foreign shortcuts are not replaced',windows,t=>{
  const {install,list,data,ps,copy}=lab(t);
  ps(['-Command',"$l=(New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $env:MENU 'Union MCP.lnk'));$l.TargetPath='C:\\Windows\\explorer.exe';$l.Save()"]);
  assert.throws(install);
  assert.ok(list().some(l=>l.target.toLowerCase()==='c:\\windows\\explorer.exe'));
  const preview=lab(t);
  writeFileSync(path.join(preview.data,'isolated-preview'),'55890');
  preview.install();
  assert.equal(preview.list().length,0);
  assert.ok(!existsSync(preview.copy));
});
