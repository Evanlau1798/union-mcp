import {execFile} from 'node:child_process';
import {opendir} from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {homeDirectory,identify} from './work-projects.js';

let drives:Promise<string[]>|undefined;
async function localDrives(){
  if(process.platform!=='win32')return ['/'];
  try{
    const {stdout}=await promisify(execFile)('C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
      ['-NoProfile','-NonInteractive','-Command','foreach($d in [IO.DriveInfo]::GetDrives()){if($d.DriveType -eq "Fixed"){$d.Name}}'],
      {windowsHide:true,timeout:5000});
    return stdout.split(/\s+/).filter(name=>/^[A-Z]:\\$/i.test(name));
  }catch{return [path.parse(homeDirectory()??process.cwd()).root]}
}

export async function directories(value:unknown){
  const requested=value??homeDirectory();
  if(typeof requested!=='string'||requested.length>32767)return;
  const roots=await (drives??=localDrives());
  if(!roots.some(root=>root.toLowerCase()===path.parse(requested).root.replace('/','\\').toLowerCase()||root===path.parse(requested).root))return;
  const current=identify(requested,true)?.root;
  if(!current)return;
  const dirs:{name:string;path:string}[]=[];
  let truncated=false;
  try{
    for await(const entry of await opendir(current)){
      if(!entry.isDirectory()||entry.isSymbolicLink())continue;
      if(dirs.length===1000){truncated=true;break}
      dirs.push({name:entry.name,path:path.join(current,entry.name)});
    }
  }catch{return}
  dirs.sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true}));
  return {path:current,parent:current===path.dirname(current)?null:path.dirname(current),dirs,roots,truncated};
}
