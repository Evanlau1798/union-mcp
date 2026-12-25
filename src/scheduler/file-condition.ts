import {createHash} from 'node:crypto';
import {closeSync,constants,fstatSync,lstatSync,openSync,readSync,realpathSync} from 'node:fs';
import path from 'node:path';
import type {DatabaseSync} from 'node:sqlite';
import * as z from 'zod/v4';
import {privateProjectPath} from '../work-project-tools.js';
import {activeRoot} from '../work-projects.js';

export const fileConditionTriggerSchema=z.strictObject({
  type:z.literal('condition'),
  source:z.literal('condition.file'),
  project_id:z.uuid(),
  path:z.string().trim().min(1).max(512),
});
export type FileConditionTrigger=z.infer<typeof fileConditionTriggerSchema>;

export const FILE_COALESCE_MS=2000;
export const MAX_FILE_BYTES=4*1024*1024;

const IGNORED_DIRS=new Set([
  '.git','node_modules','.venv','venv','__pycache__','vendor','.hg','.svn',
  '.next','.nuxt','.cache','dist','build','target','.ssh','.gnupg','.aws',
  '.union-mcp','.artifacts',
]);
const IGNORED_FILES=new Set([
  '.env','auth.json','credentials.json','secrets.json','.npmrc','.pypirc','.netrc',
  'id_rsa','id_ed25519','id_ecdsa','id_dsa',
]);
const IGNORED_EXT=/\.(?:key|pem|p12|pfx|jks|kdbx|sqlite3?(?:-(?:wal|shm|journal))?|db(?:-(?:wal|shm|journal))?|tmp|part|crdownload)$/i;
const WIN_RESERVED=/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i;
const TRANSIENT_FS=new Set(['EBUSY','EAGAIN','EWOULDBLOCK']);
function fsFail(err:unknown):FileVerifyResult{
  const code=(err as NodeJS.ErrnoException)?.code;
  if(code==='ENOENT')return {ok:false,reason:'file_missing'};
  if(code&&TRANSIENT_FS.has(code))return {ok:false,reason:'retry'};
  return {ok:false,reason:'symlink_blocked'};
}

export function parseRelativeProjectPath(raw:string):string[]|null{
  if(!raw||raw.length>512)return null;
  if(/^[\\/]|[\\/]$|[:*?"<>|\x00-\x1f\x7f]/.test(raw))return null;
  const parts=raw.split(/[\\/]/);
  if(!parts.length)return null;
  for(const part of parts){
    if(!part||part==='.'||part==='..'||part.endsWith(' ')||part.endsWith('.')||WIN_RESERVED.test(part))return null;
    if(IGNORED_DIRS.has(part.toLowerCase()))return null;
  }
  if(privateProjectPath.test(parts.join('/')))return null;
  const leaf=parts[parts.length-1].toLowerCase();
  if(IGNORED_FILES.has(leaf)||leaf.startsWith('.env.')||leaf.startsWith('id_rsa.')||leaf.startsWith('id_ed25519.')||
    leaf.startsWith('id_ecdsa.')||leaf.startsWith('id_dsa.')||
    leaf.startsWith('work.sqlite')||leaf.startsWith('telemetry.sqlite')||IGNORED_EXT.test(leaf))return null;
  return parts;
}

export type VerifiedProject={id:string;root:string;identity:string};
export function verifiedProject(db:DatabaseSync,projectId:string):VerifiedProject|undefined{
  const root=activeRoot(db,projectId);
  if(!root)return undefined;
  const row=db.prepare('SELECT identity FROM work_projects WHERE id=? AND root=? AND archived=0').get(projectId,root);
  if(!row)return undefined;
  return {id:projectId,root,identity:String(row.identity)};
}

export type FileVerifyResult=
  |{ok:true;root:string;identity:string;parentDir:string;fileName:string;digest:string}
  |{ok:false;reason:'path_denied'|'project_revoked'|'symlink_blocked'|'file_missing'|'file_too_large'|'retry'};

export function verifyFileTarget(db:DatabaseSync,trigger:FileConditionTrigger):FileVerifyResult{
  const parts=parseRelativeProjectPath(trigger.path);
  if(!parts)return {ok:false,reason:'path_denied'};
  const proj=verifiedProject(db,trigger.project_id);
  if(!proj)return {ok:false,reason:'project_revoked'};
  const {root,identity}=proj;
  let current=root;
  for(let i=0;i<parts.length-1;i++){
    current=path.join(current,parts[i]);
    let st;
    try{st=lstatSync(current)}catch(err){return fsFail(err)}
    if(st.isSymbolicLink()||!st.isDirectory())return {ok:false,reason:'symlink_blocked'};
    let realStep:string;
    try{realStep=realpathSync.native(current)}catch(err){return fsFail(err)}
    if(path.relative(realStep,current)!=='')return {ok:false,reason:'symlink_blocked'};
  }
  const targetPath=path.join(current,parts[parts.length-1]);
  let st;
  try{st=lstatSync(targetPath,{bigint:true})}catch(err){return fsFail(err)}
  if(st.isSymbolicLink()||!st.isFile()||st.nlink!==1n||!st.ino)return {ok:false,reason:'symlink_blocked'};
  let realTarget:string;
  try{realTarget=realpathSync.native(targetPath)}catch(err){return fsFail(err)}
  if(path.relative(realTarget,targetPath)!=='')return {ok:false,reason:'symlink_blocked'};
  const rel=path.relative(root,realTarget);
  if(!rel||rel.startsWith('..')||path.isAbsolute(rel))return {ok:false,reason:'symlink_blocked'};
  if(st.size>BigInt(MAX_FILE_BYTES))return {ok:false,reason:'file_too_large'};
  let fd:number|undefined;
  try{
    const openFlags=constants.O_RDONLY|(process.platform==='win32'?0:(constants.O_NOFOLLOW|constants.O_NONBLOCK));
    fd=openSync(realTarget,openFlags);
    const fdStat=fstatSync(fd,{bigint:true});
    if(!fdStat.isFile()||fdStat.nlink!==1n||!fdStat.ino)return {ok:false,reason:'symlink_blocked'};
    if(fdStat.size>BigInt(MAX_FILE_BYTES))return {ok:false,reason:'file_too_large'};
    if(fdStat.ino!==st.ino||fdStat.dev!==st.dev)return {ok:false,reason:'retry'};
    if(realpathSync.native(targetPath)!==realTarget)return {ok:false,reason:'symlink_blocked'};
    if(activeRoot(db,trigger.project_id)!==root)return {ok:false,reason:'project_revoked'};
    const hasher=createHash('sha256');
    const buf=Buffer.allocUnsafe(65536);
    let total=0;
    for(;;){
      const n=readSync(fd,buf,0,buf.length,null);
      if(n<=0)break;
      total+=n;
      if(total>MAX_FILE_BYTES)return {ok:false,reason:'file_too_large'};
      hasher.update(buf.subarray(0,n));
    }
    const after=fstatSync(fd,{bigint:true});
    if(!after.isFile()||after.nlink!==1n)return {ok:false,reason:'symlink_blocked'};
    if(after.dev!==fdStat.dev||after.ino!==fdStat.ino||after.size!==fdStat.size||
      after.mtimeNs!==fdStat.mtimeNs||after.ctimeNs!==fdStat.ctimeNs||total!==Number(fdStat.size))
      return {ok:false,reason:'retry'};
    if(realpathSync.native(targetPath)!==realTarget)return {ok:false,reason:'symlink_blocked'};
    if(activeRoot(db,trigger.project_id)!==root)return {ok:false,reason:'project_revoked'};
    return {ok:true,root,identity,parentDir:path.dirname(realTarget),fileName:parts[parts.length-1],digest:hasher.digest('hex')};
  }catch(err){
    return fsFail(err);
  }finally{if(fd!==undefined)closeSync(fd)}
}
