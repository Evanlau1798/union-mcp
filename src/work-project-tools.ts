import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {closeSync,fstatSync,fsyncSync,lstatSync,opendirSync,openSync,realpathSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {readUtf8} from './native.js';

const string={type:'string'};
function tool(name:string,description:string,properties:Record<string,unknown>){
  return {name:'project_'+name,description,inputSchema:{type:'object',properties,
    required:Object.keys(properties),additionalProperties:false}};
}

export const projectTools=[
  tool('list','List a directory. Use . for the project root, otherwise project-relative paths with forward slashes.',{path:string}),
  tool('read','Read a project UTF-8 file and its revision. Use relative paths. Maximum 256 KiB.',{path:string}),
  tool('write','Write complete UTF-8 text to an existing project directory. Use the last read revision, or "new" to create a file. Maximum 256 KiB.',
    {path:string,text:string,revision:string}),
];

const limit=256*1024;
export const privateProjectPath=/(^|\/)(?:\.(?:git|codex|agents|union-mcp|artifacts|env(?:\..*)?|ssh|aws|gnupg|npmrc|netrc|pypirc|kube|config|docker|azure|cloudflared|gcloud|git-credentials|gitconfig|local|mozilla|password-store|vault-token|kaggle|terraform\.d|cargo|gradle|m2|nuget|gem|npm|cache|(?:bash|zsh|python|node_repl)_history)|AppData|NTUSER\.DAT|_netrc|auth\.json|credentials(?:\.[^/]*)?|id_(?:rsa|ed25519|ecdsa|dsa)|[^/]*\.(?:key|pem|p12|pfx|kdbx|jks|sqlite|db))(\/|$)/i;
const reserved=/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\..*)?$/i;
function safe(name:string){
  return !!name && !privateProjectPath.test(name) && !reserved.test(name) && !/[<>:"\\|?*/\x00-\x1f]|[. ]$/.test(name);
}

// Create an empty sibling with the same permissions before staging any private content.
const prepareWindows=`
$ErrorActionPreference='Stop'
$acl=[IO.File]::GetAccessControl($env:SOURCE)
$access=[Security.AccessControl.AccessControlSections]::All
$stream=[IO.FileStream]::new($env:STAGE,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::Write,[IO.FileShare]::None,4096,[IO.FileOptions]::None,$acl)
$stream.Dispose()
try {
  $copy=[IO.File]::GetAccessControl($env:STAGE)
  if ($copy.GetSecurityDescriptorSddlForm($access) -cne $acl.GetSecurityDescriptorSddlForm($access)) {
    $copy.SetSecurityDescriptorBinaryForm($acl.GetSecurityDescriptorBinaryForm(),[Security.AccessControl.AccessControlSections]::Access)
    [IO.File]::SetAccessControl($env:STAGE,$copy)
    $copy=[IO.File]::GetAccessControl($env:STAGE)
  }
  if ($copy.GetSecurityDescriptorSddlForm($access) -cne $acl.GetSecurityDescriptorSddlForm($access)) {throw 'ACL mismatch'}
} catch { [IO.File]::Delete($env:STAGE); throw }
`;

function rewrite(target:string,data:Buffer,revision:unknown){
  const file=lstatSync(target,{bigint:true});
  if(!file.isFile()||file.nlink!==1n||!file.ino)throw Error();
  const before=readUtf8(target,limit,target);
  if(before.includes(0)||revision!==digest(before))throw Error();
  const stage=path.join(path.dirname(target),'.union-mcp-'+randomUUID()+'.tmp');
  const windows=process.platform==='win32';
  if(windows){
    execFileSync('C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
      ['-NoProfile','-NonInteractive','-Command',prepareWindows],
      {windowsHide:true,timeout:5000,stdio:'ignore',env:{SystemRoot:process.env.SystemRoot,SOURCE:target,STAGE:stage}});
  }else writeFileSync(stage,'',{flag:'wx',mode:Number(file.mode&0o777n)});
  try{
    const fd=openSync(stage,'r+');
    try{
      const staged=fstatSync(fd,{bigint:true});
      if(!staged.isFile()||staged.nlink!==1n||staged.size!==0n||realpathSync.native(stage)!==stage||
         (!windows&&(staged.mode!==file.mode||staged.uid!==file.uid||staged.gid!==file.gid)))throw Error();
      writeFileSync(fd,data);
      fsyncSync(fd);
    }finally{closeSync(fd)}
    const current=lstatSync(target,{bigint:true});
    if(current.dev!==file.dev||current.ino!==file.ino||current.nlink!==1n||current.size!==file.size||
       current.ctimeNs!==file.ctimeNs||current.mtimeNs!==file.mtimeNs||realpathSync.native(target)!==target)throw Error();
    renameSync(stage,target);
  }catch(error){unlinkSync(stage);throw error}
}

const digest=(data:Buffer)=>createHash('sha256').update(data).digest('hex');

export function projectTool(root:string,params:Record<string,unknown>){
  const {tool,arguments:input}=params;
  if(!input||typeof input!=='object')throw Error();
  const {path:relative,text,revision}=input as Record<string,unknown>;
  if(typeof relative!=='string'||relative.length>4096)throw Error();
  const list=tool==='project_list';
  const parts=list&&relative==='.'?[]:relative.split('/');
  let target=root;
  for(const [i,name] of parts.entries()){
    if(!safe(name))throw Error();
    target=path.join(target,name);
    const stat=lstatSync(target,{throwIfNoEntry:false});
    if(!stat && i===parts.length-1 && tool==='project_write' && revision==='new')break;
    if(!stat||realpathSync.native(target)!==target)throw Error();
    if(list||i<parts.length-1){
      if(!stat.isDirectory())throw Error();
    }else if(!stat.isFile()||stat.nlink!==1)throw Error();
  }
  if(list){
    const entries:string[]=[];
    const dir=opendirSync(target);
    try{
      for(let i=0;i<500;i++){
        const entry=dir.readSync();
        if(!entry)return {entries};
        if(safe(entry.name)&&(entry.isFile()||entry.isDirectory()))entries.push(entry.name+(entry.isDirectory()?'/':''));
      }
      return {entries,truncated:true};
    }finally{dir.closeSync()}
  }
  if(tool==='project_read'){
    const data=readUtf8(target,limit,target);
    if(data.includes(0))throw Error();
    return {text:data.toString(),revision:digest(data)};
  }
  if(tool!=='project_write'||typeof text!=='string'||text.includes('\0')||Buffer.byteLength(text)>limit)throw Error();
  const data=Buffer.from(text);
  if(revision==='new')writeFileSync(target,data,{flag:'wx',mode:0o600});
  else rewrite(target,data,revision);
  return {revision:digest(data)};
}

export function projectConfig(settings:Record<string,unknown>){
  const disable=(list:unknown)=>Object.fromEntries(Object.keys(list??{}).map(key=>[key,{enabled:false}]));
  return {mcp_servers:disable(settings.mcp_servers),plugins:disable(settings.plugins),web_search:'disabled',
    'features.apps':false,'features.hooks':false,'features.shell_tool':false,'features.view_image':false,
    'features.multi_agent':false,'features.js_repl':false,'features.code_mode':false};
}
