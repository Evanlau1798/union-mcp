import {createCipheriv,createDecipheriv,randomBytes,randomUUID} from 'node:crypto';
import {isUtf8} from 'node:buffer';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {dirname} from 'node:path';
import type {DatabaseSync} from 'node:sqlite';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {baseSecurityHeaders,readJsonBody,sendJson} from './dashboard-http.js';
import {dpapi,validImage} from './dashboard-media.js';
import {check,num,str,type Row} from './work-data.js';
import {UnionError} from './errors.js';

const MB=1048576, maxFile=25*MB, maxBatch=50*MB, stageLifetime=3600000;
type Metadata={id:string,name:string,size:number,mime:string};
type Share=(actor:string,messageId:number)=>boolean;

export function initAttachments(db:DatabaseSync){
  db.exec(`
    CREATE TABLE IF NOT EXISTS work_attachment_policy(id INTEGER PRIMARY KEY,days INTEGER,capacity_mb INTEGER,wrapped BLOB);
    INSERT OR IGNORE INTO work_attachment_policy VALUES(1,30,5120,NULL);
    CREATE TABLE IF NOT EXISTS work_attachments(
      id TEXT PRIMARY KEY,name TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER NOT NULL,created INTEGER NOT NULL,
      msg INTEGER REFERENCES messages(id) ON DELETE CASCADE,position INTEGER,payload BLOB,UNIQUE(msg,position));
    CREATE INDEX IF NOT EXISTS work_attachment_age ON work_attachments(created) WHERE payload IS NOT NULL;
  `);
  cleanupAttachments(db);
}

function policy(db:DatabaseSync){
  const row=db.prepare('SELECT days,capacity_mb FROM work_attachment_policy WHERE id=1').get()!;
  return {days:Number(row.days),capacity_mb:Number(row.capacity_mb)};
}
function used(db:DatabaseSync){
  return Number(db.prepare('SELECT sum(size) n FROM work_attachments WHERE payload IS NOT NULL').get()?.n??0);
}
function cutoff(db:DatabaseSync){
  const {days}=policy(db);
  return days?Date.now()-days*86400000:-1;
}
export function cleanupAttachments(db:DatabaseSync){
  db.prepare('DELETE FROM work_attachments WHERE msg IS NULL AND created<=?').run(Date.now()-stageLifetime);
  db.prepare('UPDATE work_attachments SET payload=NULL WHERE payload IS NOT NULL AND created<=?').run(cutoff(db));
}
function write(db:DatabaseSync,fn:()=>void){
  db.exec('BEGIN IMMEDIATE');
  try{fn();db.exec('COMMIT')}
  catch(e){db.exec('ROLLBACK');throw e}
}

// Must run inside the transaction that inserted the user message, before its receipt.
export function bindAttachments(db:DatabaseSync,messageId:unknown,input:unknown){
  const msg=num(messageId);
  check(Array.isArray(input)&&input.length<=10&&db.isTransaction!==false);
  if(!input.length)return;
  check(db.prepare("SELECT 1 FROM messages WHERE id=? AND sender_id='user'").get(msg));
  const ids=input.map(id=>str(id));
  check(new Set(ids).size===ids.length);
  const staged=db.prepare('SELECT size FROM work_attachments WHERE id=? AND msg IS NULL AND created>? AND payload IS NOT NULL');
  const since=Date.now()-stageLifetime;
  let total=0;
  for(const id of ids){
    const row=staged.get(id,since);
    check(row,'Attachment unavailable.');
    total+=num(row.size,maxFile);
  }
  check(total<=maxBatch,'Attachment limit exceeded.');
  const attach=db.prepare('UPDATE work_attachments SET msg=?,position=? WHERE id=? AND msg IS NULL');
  ids.forEach((id,pos)=>check(attach.run(msg,pos,id).changes));
}

function metadata(row:Row):Metadata{
  return {id:String(row.id),name:String(row.name),size:Number(row.size),mime:String(row.mime)};
}
export function messageAttachments(db:DatabaseSync,msg:number){
  return db.prepare('SELECT id,name,size,mime,payload IS NULL OR created<=? AS expired FROM work_attachments WHERE msg=? ORDER BY position')
    .all(cutoff(db),msg).map(row=>row.expired?{...metadata(row),expired:true}:metadata(row));
}

const keys=new WeakMap<DatabaseSync,Promise<Buffer>>();
async function loadKey(db:DatabaseSync){
  const read=()=>db.prepare('SELECT wrapped FROM work_attachment_policy WHERE id=1').get()!.wrapped as Uint8Array|null;
  let wrapped=read();
  if(!wrapped){
    const key=randomBytes(32);
    const protectedKey=await dpapi(key,'Protect');
    if(db.prepare('UPDATE work_attachment_policy SET wrapped=? WHERE id=1 AND wrapped IS NULL').run(protectedKey).changes)return key;
    key.fill(0);
    wrapped=read();
  }
  check(wrapped);
  return dpapi(Buffer.from(wrapped),'Unprotect');
}
function keyFor(db:DatabaseSync){
  let key=keys.get(db);
  if(!key){
    key=loadKey(db).catch(e=>{keys.delete(db);throw e});
    keys.set(db,key);
  }
  return key;
}

function mimeType(data:Buffer){
  if(data.subarray(0,5).toString()==='%PDF-')return 'application/pdf';
  for(const type of ['image/png','image/jpeg','image/webp'])if(validImage(data,type))return type;
  return isUtf8(data)&&!data.includes(0)?'text/plain':'application/octet-stream';
}
function tooLarge():never{
  throw new UnionError('PAYLOAD_TOO_LARGE','Attachment limit exceeded.');
}
let pendingBytes=0;
async function upload(db:DatabaseSync,name:string,req:IncomingMessage){
  check(!/[\\/:*?"<>|\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(name)&&!name.endsWith('.'));
  if(Number(req.headers['content-length'])>maxFile)tooLarge();
  let size=0;
  const chunks:Buffer[]=[];
  try{
    for await(const chunk of req){
      if(size+chunk.length>maxFile||pendingBytes+chunk.length>maxBatch)tooLarge();
      pendingBytes+=chunk.length;
      size+=chunk.length;
      chunks.push(chunk);
    }
    check(size>0);
    return save(db,name,Buffer.concat(chunks,size),await keyFor(db));
  }finally{pendingBytes-=size}
}
function save(db:DatabaseSync,name:string,data:Buffer,key:Buffer){
  const size=data.length;
  const meta:Metadata={id:randomUUID(),name,size,mime:mimeType(data)};
  const iv=randomBytes(12),created=Date.now();
  const cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(Buffer.from(JSON.stringify([meta,created])));
  const payload=Buffer.concat([iv,cipher.update(data),cipher.final(),cipher.getAuthTag()]);
  write(db,()=>{
    cleanupAttachments(db);
    if(used(db)+size>policy(db).capacity_mb*MB)tooLarge();
    db.prepare('INSERT INTO work_attachments(id,name,size,mime,created,payload) VALUES(?,?,?,?,?,?)')
      .run(meta.id,name,size,meta.mime,created,payload);
  });
  return meta;
}

function authorized(db:DatabaseSync,actor:string,id:string,share?:Share){
  const row=db.prepare("SELECT msg,room_id FROM work_attachments a JOIN messages m ON m.id=a.msg WHERE a.id=? AND m.state IS NOT 'cancelled' AND a.payload IS NOT NULL AND a.created>?")
    .get(id,cutoff(db));
  check(row,'Attachment unavailable.');
  if(actor!=='user')check(db.prepare('SELECT 1 FROM agents WHERE id=? AND NOT archived').get(actor));
  if(share)check(share(actor,Number(row.msg))===true);
  else check(actor==='user'||db.prepare('SELECT 1 FROM members WHERE room=? AND actor=?').get(String(row.room_id),actor));
}
async function decrypt(db:DatabaseSync,actor:string,id:string,share?:Share){
  authorized(db,actor,id,share);
  const key=await keyFor(db);
  authorized(db,actor,id,share);
  const row=db.prepare('SELECT * FROM work_attachments WHERE id=?').get(id);
  check(row?.payload);
  const meta=metadata(row),payload=Buffer.from(row.payload as Uint8Array);
  const decipher=createDecipheriv('aes-256-gcm',key,payload.subarray(0,12));
  decipher.setAAD(Buffer.from(JSON.stringify([meta,row.created])));
  decipher.setAuthTag(payload.subarray(-16));
  const data=Buffer.concat([decipher.update(payload.subarray(12,-16)),decipher.final()]);
  return {meta,data};
}

// The runtime supplies only IDs from its already authorized message.
export async function attachmentImage(db:DatabaseSync,id:string){
  const file=await decrypt(db,'user',id).catch(()=>undefined);
  if(file&&validImage(file.data,file.meta.mime))return {data:file.data,mime:file.meta.mime};
}

let pdfReaders=0;
async function pdfPage(data:Buffer,offset:number,limit:number){
  check(pdfReaders<2,'PDF reader busy.');
  const script=fileURLToPath(new URL('./work-attachments-pdf.js',import.meta.url));
  const library=dirname(dirname(fileURLToPath(import.meta.resolve('unpdf/pdfjs'))));
  pdfReaders++;
  try{
    return await new Promise<{text:string,next:number|null}>((resolve,reject)=>{
      const failure=()=>reject(new UnionError('INVALID_ARGUMENT','PDF text unavailable.'));
      const child=execFile(process.execPath,['--permission','--allow-fs-read='+script,'--allow-fs-read='+library,
        '--disallow-code-generation-from-strings','--max-old-space-size=160',script,String(offset),String(limit)],
        {windowsHide:true,env:{SystemRoot:process.env.SystemRoot},timeout:12000,maxBuffer:128*1024},
        (error,output)=>{
          if(error)return failure();
          try{resolve(JSON.parse(output))}catch{failure()}
        });
      child.stdin?.on('error',()=>child.kill());
      child.stdin?.end(data);
    });
  }finally{pdfReaders--}
}

export async function readAttachment(db:DatabaseSync,actor:string,id:string,offset=0,limit=8000,share?:Share){
  num(offset);
  check(num(limit,16000)>0);
  const {meta,data}=await decrypt(db,actor,id,share);
  if(meta.mime==='application/pdf'){
    const page=await pdfPage(data,offset,limit);
    authorized(db,actor,id,share);
    return {...meta,offset,...page};
  }
  check(meta.mime==='text/plain','Text unavailable.');
  let text='',index=0;
  for(const char of data.toString('utf8')){
    if(index>=offset+limit)return {...meta,text,offset,next:index};
    if(index++>=offset)text+=char;
  }
  return {...meta,text,offset,next:null};
}

// Only reached after the dashboard's session and mutation-header checks.
export async function serveAttachments(db:DatabaseSync,url:URL,req:IncomingMessage,res:ServerResponse,
  confirmPassword:(body:unknown)=>boolean,local:boolean){
  const {pathname}=url;
  if(pathname==='/api/work/attachment-policy'&&(req.method==='GET'||req.method==='PUT')){
    if(req.method==='PUT'){
      const input=await readJsonBody(req) as Row;
      if(!confirmPassword(input))return true;
      const days=num(input.days),mb=num(input.capacity_mb,102400);
      check([0,1,7,30,90,365].includes(days)&&mb>=100);
      write(db,()=>{
        cleanupAttachments(db);
        db.prepare('UPDATE work_attachment_policy SET days=?,capacity_mb=? WHERE id=1').run(days,mb);
        cleanupAttachments(db);
      });
    }else cleanupAttachments(db);
    sendJson(res,200,{...policy(db),used_bytes:used(db),local});
    return true;
  }
  if(pathname==='/api/work/attachments'&&req.method==='POST'){
    try{sendJson(res,200,await upload(db,str(url.searchParams.get('name'),255),req))}
    catch(e){
      if(!(e instanceof UnionError))throw e;
      sendJson(res,e.code==='PAYLOAD_TOO_LARGE'?413:400,{code:e.code});
    }
    return true;
  }
  const file=/^\/api\/work\/attachments\/([a-f0-9-]{36})$/.exec(pathname);
  if(file&&req.method==='GET'){
    const result=await decrypt(db,'user',file[1]).catch(()=>undefined);
    if(!result){sendJson(res,404,{code:'ATTACHMENT_UNAVAILABLE'});return true}
    const encoded=encodeURIComponent(result.meta.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16));
    const preview=req.headers['sec-fetch-dest']==='image'&&validImage(result.data,result.meta.mime);
    res.writeHead(200,{...baseSecurityHeaders(),'Content-Type':preview?result.meta.mime:'application/octet-stream','Cache-Control':'no-store',
      'Cross-Origin-Resource-Policy':'same-origin',
      'Content-Disposition':preview?'inline':"attachment; filename=\"download\"; filename*=UTF-8''"+encoded,
      'Content-Security-Policy':"default-src 'none'; sandbox"});
    res.end(result.data);
    return true;
  }
  return false;
}
