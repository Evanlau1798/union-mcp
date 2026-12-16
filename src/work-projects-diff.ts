import {isUtf8} from 'node:buffer';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstatSync,realpathSync} from 'node:fs';
import path from 'node:path';
import {setImmediate} from 'node:timers/promises';
import {promisify} from 'node:util';
import type {DatabaseSync} from 'node:sqlite';
import {projectRoot} from './work-projects.js';
import {readBinarySnapshot} from './native.js';
import {redactStoredPreview} from './telemetry-display-redact.js';

const run=promisify(execFile);
const limit=128*1024;
const hidden=/(^|\/)(?:\.git|\.ssh|\.aws|\.gnupg|\.env(?:\..*)?|\.npmrc|\.netrc|\.pypirc|auth\.json|id_(?:rsa|ed25519|ecdsa)|[^/]*(?:secret|credential|password|token)[^/]*|[^/]*\.(?:key|pem|p12|pfx|kdbx|jks|sqlite|db))(\/|$)/i;
const unsafe=/(?:password|passwd|secret|api[_-]?key|token|authorization|cookie|private[_-]?key|credential)["']?\s*[:=]|-----BEGIN [^\r\n]*PRIVATE KEY|:\/\/[^\s/]+:[^\s/]+@/i;
type Blob={oid:string,size:number};
type Change={path:string,status:string,added:number,removed:number,omitted:boolean,origin?:string};

// Git supplies only the committed blobs and file names. Never let repo filters, textconv or
// external diff drivers process working files. Read those through the normal snapshot guard.
async function git(root:string,args:string[],maxBuffer=2*1024*1024,timeout=4000){
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^git_/i.test(key)));
  const {stdout}=await run('git',['--no-pager','--no-optional-locks','--no-replace-objects',
    '--git-dir='+path.join(root,'.git'),'--work-tree='+root,'-c','core.fsmonitor=false',
    '-c','core.untrackedCache=false','-c','core.hooksPath=/dev/null',...args],{
    encoding:'buffer',windowsHide:true,maxBuffer,timeout,
    env:{...env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',
      GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:'',GIT_NO_LAZY_FETCH:'1'},
  });
  return stdout;
}

function workingFile(root:string,relative:string){
  let current=root;
  const parts=relative.split('/');
  for(const [index,part] of parts.entries()){
    if(!part||part==='.'||part==='..'||/[\\:\x00-\x1f]|[. ]$/.test(part))throw Error();
    current=path.join(current,part);
    const info=lstatSync(current,{throwIfNoEntry:false});
    if(!info)return;
    if(index<parts.length-1){
      if(!info.isDirectory())throw Error();
    }else if(!info.isFile()||info.nlink!==1)throw Error();
  }
  return readBinarySnapshot(current,limit,current);
}

function text(data:Buffer){
  if(!isUtf8(data)||data.includes(0))throw Error();
  return data.toString().replace(/\r\n/g,'\n');
}

function sensitive(value:string){
  // Force prose handling so the redactor doesn't rewrite ordinary JSON or source syntax.
  return unsafe.test(value)||redactStoredPreview('source '+value)!=='source '+value;
}

function hash(data:Buffer,oid:string){
  return createHash(oid.length===64?'sha256':'sha1').update('blob '+data.length+'\0').update(data).digest('hex');
}

// Trim common edges before the bounded longest common subsequence. No private files on disk.
function compare(before:string,after:string){
  const a=before.match(/[^\n]*\n|[^\n]+$/g)??[];
  const b=after.match(/[^\n]*\n|[^\n]+$/g)??[];
  let from=0,last=a.length,end=b.length;
  while(from<last&&from<end&&a[from]===b[from])from++;
  while(last>from&&end>from&&a[last-1]===b[end-1]){last--;end--}
  const width=end-from+1;
  if((last-from+1)*width>1_000_000)throw Error();
  const lengths=new Uint32Array((last-from+1)*width);
  const at=(i:number,j:number)=>(i-from)*width+j-from;
  for(let i=last-1;i>=from;i--)for(let j=end-1;j>=from;j--){
    lengths[at(i,j)]=a[i]===b[j]?1+lengths[at(i+1,j+1)]:Math.max(lengths[at(i+1,j)],lengths[at(i,j+1)]);
  }
  let added=0,removed=0,i=from,j=from;
  const start=Math.max(0,from-3),tail=Math.min(a.length-last,3);
  const lines=['@@ -'+(start+1)+','+(last-start+tail)+' +'+(start+1)+','+(end-start+tail)+' @@\n'];
  const line=(sign:string,s:string)=>lines.push(sign+s+(s.endsWith('\n')?'':'\n\\ No newline at end of file\n'));
  for(let k=start;k<from;k++)line(' ',a[k]);
  while(i<last||j<end){
    if(i<last&&j<end&&a[i]===b[j]){line(' ',a[i++]);j++}
    else if(i<last&&(j===end||lengths[at(i+1,j)]>=lengths[at(i,j+1)])){removed++;line('-',a[i++])}
    else{added++;line('+',b[j++])}
  }
  for(let k=0;k<tail;k++)line(' ',a[last+k]);
  return {added,removed,diff:lines.join('')};
}

const fingerprint=(input:string|Buffer)=>createHash('sha256').update(input).digest('base64url');

async function inventory(root:string,timeout=4000){
    const metadata=path.join(root,'.git');
    if(!lstatSync(metadata).isDirectory()||realpathSync.native(metadata)!==metadata)return;
    const [tree,names]=await Promise.all([
      git(root,['ls-tree','-rlz','HEAD'],undefined,timeout),
      git(root,['ls-files','-z','--cached','--others','--exclude-standard'],undefined,timeout),
    ]);
    if(!isUtf8(tree)||!isUtf8(names))return;
    const entries=new Map<string,Blob|undefined>();
    for(const row of tree.toString().split('\0')){
      const match=/^100(?:644|755) blob ([0-9a-f]{40,64}) +(\d+)\t(.+)$/.exec(row);
      if(match)entries.set(match[3],{oid:match[1],size:Number(match[2])});
    }
    for(const name of names.toString().split('\0'))if(name&&!entries.has(name))entries.set(name,undefined);
    return {entries,head:fingerprint(tree)};
}

function turn(db:DatabaseSync,task:string,root:string){
  return db.prepare("SELECT t.status,d.ended,p.identity FROM dev_turns d JOIN tasks t ON d.task=t.id JOIN work_projects p ON t.cwd=p.root WHERE d.task=? AND t.native AND t.creator_id='user' AND t.cwd=? AND p.archived=0")
    .get(task,root);
}

// Store only bounded digests, never source, file names or command output.
export async function captureTurnBaseline(db:DatabaseSync,task:string,root:string){
  try{
    const row=turn(db,task,root);
    if(row?.status!=='queued'||projectRoot(db,root)!==root)return;
    const deadline=Date.now()+1200;
    const snapshot=await inventory(root,1000);
    if(!snapshot)return;
    const hashes:Record<string,string>={};
    let bytes=0,count=0,complete=true;
    for(const name of snapshot.entries.keys()){
      if(++count>1000||bytes>8*1024*1024||Date.now()>deadline){complete=false;break}
      if(count%25===0)await setImmediate();
      if(hidden.test(name))continue;
      try{
        const data=workingFile(root,name);
        bytes+=data?.length??0;
        hashes[fingerprint(name)]=data?fingerprint(data):'missing';
      }catch{hashes[fingerprint(name)]='unavailable'}
    }
    const current=turn(db,task,root);
    if(current?.status!=='queued'||row.identity!==current.identity||projectRoot(db,root)!==root)return;
    db.exec('CREATE TABLE IF NOT EXISTS work_baselines(task TEXT PRIMARY KEY,identity TEXT,head TEXT,captured INTEGER,complete INTEGER,hashes TEXT)');
    db.prepare('INSERT OR IGNORE INTO work_baselines VALUES(?,?,?,?,?,?)')
      .run(task,row.identity,snapshot.head,Date.now(),Number(complete),JSON.stringify(hashes));
    db.exec('DELETE FROM work_baselines WHERE rowid <= (SELECT rowid FROM work_baselines ORDER BY rowid DESC LIMIT 1 OFFSET 128)');
  }catch{ /* Missing Git, timeouts and unsupported projects leave attribution unknown. */ }
}

function evidence(db:DatabaseSync,task:string,root:string,head:string){
  const row=turn(db,task,root);
  if(!row)return;
  const baseline=db.prepare("SELECT 1 FROM sqlite_master WHERE name='work_baselines'").get()
    && db.prepare('SELECT * FROM work_baselines WHERE task=? AND identity=? AND head=?').get(task,row.identity,head);
  const hashes=baseline?JSON.parse(String(baseline.hashes)):{};
  const until=Number(row.ended??Date.now());
  return (name:string,current:Buffer|undefined)=>{
    if(!baseline)return 'unknown';
    const previous=hashes[fingerprint(name)];
    if(previous==='unavailable')return 'unknown';
    if(previous===(current?fingerprint(current):'missing'))return 'preexisting';
    if(!current||(!row.ended&&row.status!=='running'&&row.status!=='waiting'))return 'unknown';
    const stat=lstatSync(path.join(root,name));
    const start=Number(baseline.captured);
    if(!previous&&(!baseline.complete||stat.birthtimeMs<=start))return 'unknown';
    return stat.mtimeMs>start&&stat.mtimeMs<=until&&stat.ctimeMs>start&&stat.ctimeMs<=until?'during':'unknown';
  };
}

export async function projectDiff(db:DatabaseSync,root:string,requested:string|null,task:string|null){
  try{
    if(task!==null&&!turn(db,task,root))return;
    if(requested!==null&&(!requested||hidden.test(requested)||/[\\:\x00-\x1f]|(?:^|\/)\.\.?(?:\/|$)|^\//.test(requested)))return;
    const snapshot=await inventory(root);
    if(!snapshot)return;
    const {entries,head}=snapshot;
    const classify=task!==null?evidence(db,task,root,head):undefined;
    if(task!==null&&!classify)return;
    if(requested!==null&&!entries.has(requested))return;
    const files:Change[]=[];
    let truncated=false,bytes=0,calls=0,visited=0;
    const deadline=Date.now()+6000;
    for(const [name,blob] of entries){
      if(requested!==null&&requested!==name)continue;
      if(++visited>4000||files.length>=150||bytes>32*1024*1024||Date.now()>deadline){truncated=true;break}
      if(visited%40===0)await setImmediate();
      if(hidden.test(name)){truncated=true;continue}
      try{
        const current=workingFile(root,name);
        if(!blob&&!current)continue;
        bytes+=current?.length??0;
        if(blob&&current&&hash(current,blob.oid)===blob.oid)continue;
        const after=current?text(current):'';
        if(blob&&current&&hash(Buffer.from(after),blob.oid)===blob.oid)continue;
        if(blob&&(blob.size>limit||++calls>48)){truncated=true;continue}
        const origin=classify?.(name,current);
        const old=blob?await git(root,['cat-file','blob',blob.oid],limit):Buffer.alloc(0);
        if(blob&&hash(old,blob.oid)!==blob.oid)throw Error();
        const before=text(old);
        if(current&&blob&&before===after)continue;
        const status=blob?(current?'modified':'deleted'):'added';
        const omitted=sensitive(before)||sensitive(after);
        if(omitted){
          files.push({path:name,status,added:0,removed:0,omitted:true,origin:task?'unknown':undefined});
          continue;
        }
        const {diff,added,removed}=compare(before,after);
        if(requested!==null)return {path:name,diff:diff.slice(0,limit),truncated:diff.length>limit,origin};
        files.push({path:name,status,added,removed,omitted:false,origin});
      }catch{truncated=true}
    }
    if(requested===null)return {files,truncated};
  }catch{ /* No repository, inaccessible metadata or Git unavailable. Never forward stderr. */ }
}

// Offer paths only. The file remains in the project until the user sends a reference.
export async function projectFiles(root:string,query:string){
  try{
    const tree=await inventory(root,1500);
    if(!tree)return;
    const files:string[]=[];
    const needle=query.toLowerCase().slice(0,160);
    let visited=0;
    for(const name of tree.entries.keys()){
      if(!name.toLowerCase().includes(needle)||hidden.test(name)||/[`\r\n]/.test(name))continue;
      if(++visited>80||files.length>=12)break;
      try{
        const data=workingFile(root,name);
        if(data&&!sensitive(text(data)))files.push(name);
      }catch{ /* Unavailable or unsafe entry. */ }
    }
    return {files};
  }catch{return}
}
