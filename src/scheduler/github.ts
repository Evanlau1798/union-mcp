import {createHash,createHmac,randomUUID,timingSafeEqual} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import * as z from 'zod/v4';
import {dpapi} from '../dashboard-media.js';
import {destination} from '../work-events-webhook.js';
import {ScheduleError} from './errors.js';
import {audit} from './grants.js';

export const GITHUB_ACTIONS=['opened','reopened','labeled','closed'] as const;
export type GitHubAction=(typeof GITHUB_ACTIONS)[number];
export const githubActionSchema=z.enum(GITHUB_ACTIONS);

export const githubEventTriggerSchema=z.strictObject({
  type:z.literal('event'),
  source:z.literal('github.issues'),
  repo_id:z.int().positive(),
  actions:z.array(githubActionSchema).min(1).max(4).refine(a=>new Set(a).size===a.length).optional(),
});
export type GitHubEventTrigger=z.infer<typeof githubEventTriggerSchema>;

export type SecretCodec={
  protect:(plain:Buffer)=>Promise<Buffer>;
  unprotect:(cipher:Buffer)=>Promise<Buffer>;
};
const defaultCodec:SecretCodec={
  protect:buf=>dpapi(buf,'Protect'),
  unprotect:buf=>dpapi(buf,'Unprotect'),
};

const MAX_BODY_BYTES=262144;
const GLOBAL_RATE_MAX=60;
const REPO_RATE_MAX=30;
const RATE_WINDOW_MS=60000;
const STALE_WINDOW_MS=900000;
const FUTURE_SKEW_MS=300000;
const RFC3339=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const installed=new WeakSet<DatabaseSync>();

const hasTable=(db:DatabaseSync,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
function bumpRev(db:DatabaseSync){
  if(hasTable(db,'automation_control'))db.exec('UPDATE automation_control SET revision=revision+1 WHERE id=1');
  if(hasTable(db,'config'))db.exec('UPDATE config SET rev=rev+1 WHERE id=1');
}
function safeAudit(db:DatabaseSync,source:'owner'|'system',action:string,outcome:string,reason?:string){
  if(hasTable(db,'automation_audit'))audit(db,null,null,source,action,outcome,reason);
}
function safeAuditRateLimit(db:DatabaseSync,now:number){
  if(!hasTable(db,'automation_audit'))return;
  if(db.prepare("SELECT 1 FROM automation_audit WHERE action='github_ingest' AND reason='rate_limited' AND created>=? ORDER BY created DESC LIMIT 1").get(now-RATE_WINDOW_MS))return;
  audit(db,null,null,'system','github_ingest','rejected','rate_limited',now);
}

export function installGitHub(db:DatabaseSync){
  if(installed.has(db))return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS automation_github_intake(
      id INTEGER PRIMARY KEY CHECK(id=1),endpoint_url TEXT,enabled INTEGER NOT NULL DEFAULT 0,updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS automation_github_repos(
      repo_id INTEGER PRIMARY KEY,secret_enc TEXT NOT NULL,actions TEXT NOT NULL,epoch TEXT NOT NULL DEFAULT '',updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS automation_github_deliveries(
      repo_id INTEGER NOT NULL,delivery_id TEXT NOT NULL,body_digest TEXT NOT NULL,
      status TEXT NOT NULL,received_at INTEGER NOT NULL,source_time INTEGER,
      PRIMARY KEY(repo_id,delivery_id));
    CREATE INDEX IF NOT EXISTS automation_gh_body ON automation_github_deliveries(repo_id,body_digest);
    CREATE TABLE IF NOT EXISTS automation_github_review(
      id TEXT PRIMARY KEY,delivery_id TEXT NOT NULL,repo_id INTEGER NOT NULL,
      issue_number INTEGER,action TEXT NOT NULL,reason TEXT NOT NULL,received_at INTEGER NOT NULL,reviewed_at INTEGER);
    CREATE TABLE IF NOT EXISTS automation_github_rate(
      seq INTEGER PRIMARY KEY AUTOINCREMENT,at INTEGER NOT NULL,bucket TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS automation_gh_rate_idx ON automation_github_rate(bucket,at);
  `);
  const hasEpoch=()=>(db.prepare('PRAGMA table_info(automation_github_repos)').all() as Array<{name:string}>).some(c=>c.name==='epoch');
  if(!hasEpoch()||db.prepare("SELECT 1 FROM automation_github_repos WHERE epoch='' LIMIT 1").get()){
    const migrate=()=>{
      if(!hasEpoch())db.exec("ALTER TABLE automation_github_repos ADD COLUMN epoch TEXT NOT NULL DEFAULT ''");
      const rows=db.prepare("SELECT repo_id FROM automation_github_repos WHERE epoch=''").all() as Array<{repo_id:number}>;
      const upd=db.prepare('UPDATE automation_github_repos SET epoch=? WHERE repo_id=?');
      for(const r of rows)upd.run(randomUUID(),r.repo_id);
    };
    if(db.isTransaction)migrate();
    else{
      db.exec('BEGIN IMMEDIATE');
      try{migrate();db.exec('COMMIT')}finally{if(db.isTransaction)db.exec('ROLLBACK')}
    }
  }
  if(hasTable(db,'automation_audit')){
    db.exec("CREATE INDEX IF NOT EXISTS automation_gh_rl_audit ON automation_audit(created DESC) WHERE action='github_ingest' AND reason='rate_limited'");
  }
  if(!db.isTransaction)installed.add(db);
}

function hostKey(raw:unknown){
  if(typeof raw!=='string'||!raw)return '';
  try{return new URL(raw).hostname.replace(/\.$/,'').toLowerCase()}catch{return ''}
}

type DedicatedEndpoint={normHref:string;targetHost:string;hostDigest:string};
function parseDedicatedEndpoint(raw:string):DedicatedEndpoint{
  let parsedUrl:URL;
  try{parsedUrl=destination(raw).url}
  catch{throw new ScheduleError(400,'INVALID_ENDPOINT')}
  if(parsedUrl.search||raw.includes('?'))throw new ScheduleError(400,'INVALID_ENDPOINT');
  let decoded=parsedUrl.pathname;
  for(let i=0;i<4&&decoded.includes('%');i++){
    let next:string;
    try{next=decodeURIComponent(decoded)}
    catch{throw new ScheduleError(400,'INVALID_ENDPOINT')}
    if(next===decoded)break;
    decoded=next;
  }
  if(decoded.includes('%')||/[\x00-\x20\x7f\\?#]/.test(decoded))throw new ScheduleError(400,'INVALID_ENDPOINT');
  let resolved:URL;
  try{resolved=new URL(decoded.replace(/\/+/g,'/'),parsedUrl.origin)}
  catch{throw new ScheduleError(400,'INVALID_ENDPOINT')}
  if(resolved.origin!==parsedUrl.origin||resolved.search||resolved.hash)throw new ScheduleError(400,'INVALID_ENDPOINT');
  const normPath=resolved.pathname.replace(/\/+/g,'/').toLowerCase();
  if(/^\/(?:api|mcp|bots|event)(?:\/|$)/.test(normPath))throw new ScheduleError(400,'INVALID_ENDPOINT');
  const targetHost=hostKey(parsedUrl.href);
  if(!targetHost)throw new ScheduleError(400,'INVALID_ENDPOINT');
  return {normHref:resolved.href,targetHost,hostDigest:createHash('sha256').update(targetHost).digest('hex')};
}

function isEndpointIsolated(db:DatabaseSync,ep:DedicatedEndpoint){
  for(const tbl of ['work_connections','work_wake','work_wake_listener']){
    if(!hasTable(db,tbl))continue;
    const rows=db.prepare(`SELECT DISTINCT origin FROM ${tbl} WHERE origin IS NOT NULL`).all();
    if(rows.some(r=>hostKey(r.origin)===ep.targetHost))return false;
  }
  if(hasTable(db,'work_event_callback_digests')&&
    db.prepare('SELECT 1 FROM work_event_callback_digests WHERE digest=? LIMIT 1').get(ep.hostDigest))return false;
  return true;
}

export function hasVerifiedGitHubIntake(db:DatabaseSync){
  if(!hasTable(db,'automation_github_intake')||!hasTable(db,'automation_github_repos'))return false;
  const intake=db.prepare('SELECT endpoint_url,enabled FROM automation_github_intake WHERE id=1').get();
  if(!intake||Number(intake.enabled)!==1||!intake.endpoint_url)return false;
  let ep:DedicatedEndpoint;
  try{ep=parseDedicatedEndpoint(String(intake.endpoint_url))}catch{return false}
  if(!isEndpointIsolated(db,ep))return false;
  return !!db.prepare('SELECT 1 FROM automation_github_repos LIMIT 1').get();
}

const intakeInput=z.strictObject({endpointUrl:z.string().trim().min(1).max(1024),enabled:z.boolean()});
export function configureGitHubIntake(db:DatabaseSync,raw:unknown,local:boolean){
  if(!local)throw new ScheduleError(403,'LOCAL_ONLY');
  installGitHub(db);
  const input=intakeInput.parse(raw);
  const ep=parseDedicatedEndpoint(input.endpointUrl);
  const apply=()=>{
    const now=Date.now();
    if(input.enabled&&!isEndpointIsolated(db,ep))throw new ScheduleError(400,'INVALID_ENDPOINT');
    db.prepare('INSERT OR REPLACE INTO automation_github_intake(id,endpoint_url,enabled,updated) VALUES(1,?,?,?)')
      .run(ep.normHref,Number(input.enabled),now);
    if(!input.enabled&&hasTable(db,'automation_sources')){
      db.prepare("UPDATE automation_sources SET enabled=0,updated=? WHERE source='github.issues'").run(now);
    }
    safeAudit(db,'owner','github:intake',input.enabled?'enabled':'disabled');
    bumpRev(db);
  };
  if(db.isTransaction){apply();return}
  db.exec('BEGIN IMMEDIATE');
  try{apply();db.exec('COMMIT')}finally{if(db.isTransaction)db.exec('ROLLBACK')}
}

const repoInput=z.strictObject({
  repoId:z.int().positive(),
  secret:z.string().min(16).max(256),
  actions:z.array(githubActionSchema).min(1).max(4).refine(a=>new Set(a).size===a.length).default([...GITHUB_ACTIONS]),
});
export async function registerGitHubRepo(db:DatabaseSync,raw:unknown,local:boolean,codec:SecretCodec=defaultCodec){
  if(!local)throw new ScheduleError(403,'LOCAL_ONLY');
  installGitHub(db);
  const input=repoInput.parse(raw);
  const plain=Buffer.from(input.secret,'utf8');
  let cipher:Buffer;
  try{cipher=await codec.protect(plain)}finally{plain.fill(0)}
  const enc=cipher.toString('base64');
  const epoch=randomUUID();
  const apply=()=>{
    const now=Date.now();
    db.prepare('INSERT OR REPLACE INTO automation_github_repos(repo_id,secret_enc,actions,epoch,updated) VALUES(?,?,?,?,?)')
      .run(input.repoId,enc,JSON.stringify(input.actions),epoch,now);
    safeAudit(db,'owner','github:repo','registered','repo:'+input.repoId);
    bumpRev(db);
  };
  if(db.isTransaction){apply();return}
  db.exec('BEGIN IMMEDIATE');
  try{apply();db.exec('COMMIT')}finally{if(db.isTransaction)db.exec('ROLLBACK')}
}

export function removeGitHubRepo(db:DatabaseSync,repoId:number,local:boolean){
  if(!local)throw new ScheduleError(403,'LOCAL_ONLY');
  if(!Number.isSafeInteger(repoId)||repoId<=0)throw new ScheduleError(400,'INVALID_RULE');
  installGitHub(db);
  const apply=()=>{
    const now=Date.now();
    db.prepare('DELETE FROM automation_github_repos WHERE repo_id=?').run(repoId);
    if(hasTable(db,'automation_event_cursors')&&hasTable(db,'automation_events')&&hasTable(db,'automation_rules')){
      const tail=Number(db.prepare("SELECT coalesce(max(seq),0) m FROM automation_events WHERE source_id='github.issues'").get()!.m);
      db.prepare(`UPDATE automation_event_cursors SET last_seq=max(last_seq,?)
        WHERE source_id='github.issues'
          AND rule_id IN (SELECT id FROM automation_rules WHERE json_extract(trigger,'$.source')='github.issues' AND json_extract(trigger,'$.repo_id')=?)`)
        .run(tail,repoId);
    }
    if(!db.prepare('SELECT 1 FROM automation_github_repos LIMIT 1').get()&&hasTable(db,'automation_sources')){
      db.prepare("UPDATE automation_sources SET enabled=0,updated=? WHERE source='github.issues'").run(now);
    }
    safeAudit(db,'owner','github:repo','removed','repo:'+repoId);
    bumpRev(db);
  };
  if(db.isTransaction){apply();return}
  db.exec('BEGIN IMMEDIATE');
  try{apply();db.exec('COMMIT')}finally{if(db.isTransaction)db.exec('ROLLBACK')}
}

function headerValue(headers:Record<string,string|string[]|undefined>,name:string){
  const lower=name.toLowerCase();
  for(const [k,v] of Object.entries(headers)){
    if(k.toLowerCase()===lower)return typeof v==='string'?v.trim():undefined;
  }
}

function takeRateSlot(db:DatabaseSync,bucket:string,limit:number,now:number){
  const cutoff=now-RATE_WINDOW_MS;
  const peek=Number(db.prepare('SELECT count(*) n FROM automation_github_rate WHERE bucket=? AND at>=?').get(bucket,cutoff)!.n);
  if(peek>=limit)return false;
  let allowed=false;
  const apply=()=>{
    db.prepare('DELETE FROM automation_github_rate WHERE at<?').run(cutoff);
    const n=Number(db.prepare('SELECT count(*) n FROM automation_github_rate WHERE bucket=? AND at>=?').get(bucket,cutoff)!.n);
    if(n<limit){
      db.prepare('INSERT INTO automation_github_rate(at,bucket) VALUES(?,?)').run(now,bucket);
      allowed=true;
    }
  };
  if(db.isTransaction){apply();return allowed}
  db.exec('BEGIN IMMEDIATE');
  try{apply();db.exec('COMMIT');return allowed}finally{if(db.isTransaction)db.exec('ROLLBACK')}
}

export type GitHubWebhookRequest={
  headers:Record<string,string|string[]|undefined>;
  rawBody:Buffer|Uint8Array;
  now?:number;
  external?:boolean;
  dedicatedIntake?:boolean;
};
export type GitHubWebhookReply={
  status:number;code:string;delivery_id?:string;event_key?:string;duplicate?:boolean;reason?:string;review_id?:string;
};

export async function ingestGitHubWebhook(db:DatabaseSync,req:GitHubWebhookRequest,codec:SecretCodec=defaultCodec):Promise<GitHubWebhookReply>{
  const now=req.now??Date.now();
  if(!req.external)return {status:403,code:'ISOLATED'};
  if(!req.dedicatedIntake)return {status:403,code:'INTAKE_DISABLED'};
  if(!hasVerifiedGitHubIntake(db))return {status:403,code:'INTAKE_DISABLED'};
  const sourceOn=hasTable(db,'automation_sources')&&
    Number(db.prepare("SELECT enabled FROM automation_sources WHERE source='github.issues'").get()?.enabled??0)===1;
  if(!sourceOn)return {status:403,code:'SOURCE_DISABLED'};

  if(req.rawBody.byteLength===0)return {status:400,code:'INVALID_PAYLOAD'};
  if(req.rawBody.byteLength>MAX_BODY_BYTES)return {status:413,code:'PAYLOAD_TOO_LARGE'};
  // Copy into an isolated Buffer so caller mutations cannot race across async secret unprotect.
  const rawBuf=Buffer.from(req.rawBody);

  const deliveryId=headerValue(req.headers,'x-github-delivery');
  if(!deliveryId||!/^[A-Za-z0-9._-]{1,128}$/.test(deliveryId))return {status:400,code:'INVALID_DELIVERY'};
  const eventName=headerValue(req.headers,'x-github-event');
  if(eventName!=='issues')return {status:400,code:'UNSUPPORTED_EVENT'};
  const sigHeader=headerValue(req.headers,'x-hub-signature-256');
  const sigMatch=sigHeader&&/^sha256=([0-9a-f]{64})$/i.exec(sigHeader);
  if(!sigMatch)return {status:401,code:'INVALID_SIGNATURE'};

  if(!takeRateSlot(db,'global',GLOBAL_RATE_MAX,now)){
    safeAuditRateLimit(db,now);
    return {status:429,code:'RATE_LIMITED'};
  }

  let parsed:Record<string,unknown>;
  try{
    const value=JSON.parse(rawBuf.toString('utf8'));
    if(!value||typeof value!=='object'||Array.isArray(value))return {status:400,code:'INVALID_PAYLOAD'};
    parsed=value as Record<string,unknown>;
  }catch{return {status:400,code:'INVALID_PAYLOAD'}}

  const repoObj=parsed.repository as Record<string,unknown>|undefined;
  const repoId=typeof repoObj?.id==='number'&&Number.isSafeInteger(repoObj.id)&&repoObj.id>0?repoObj.id:undefined;
  if(!repoId)return {status:400,code:'INVALID_PAYLOAD'};
  const repoRow=db.prepare('SELECT secret_enc,actions,epoch FROM automation_github_repos WHERE repo_id=?').get(repoId) as
    {secret_enc:string;actions:string;epoch:string}|undefined;
  if(!repoRow){
    safeAudit(db,'system','github_ingest','rejected','repo_denied');
    return {status:403,code:'REPO_NOT_ALLOWED'};
  }

  if(!takeRateSlot(db,'repo:'+repoId,REPO_RATE_MAX,now)){
    safeAuditRateLimit(db,now);
    return {status:429,code:'RATE_LIMITED'};
  }

  // Verify HMAC-SHA256 over the exact raw body bytes before trusting delivery_id or payload fields.
  let secretBuf:Buffer;
  try{secretBuf=await codec.unprotect(Buffer.from(repoRow.secret_enc,'base64'))}
  catch{return {status:503,code:'SECRET_UNAVAILABLE'}}
  let sigOk=false;
  try{
    if(secretBuf.byteLength<16)return {status:503,code:'SECRET_UNAVAILABLE'};
    const expected=createHmac('sha256',secretBuf).update(rawBuf).digest();
    const actual=Buffer.from(sigMatch[1],'hex');
    sigOk=expected.length===actual.length&&timingSafeEqual(expected,actual);
  }finally{secretBuf.fill(0)}
  if(!sigOk){
    safeAudit(db,'system','github_ingest','rejected','bad_signature');
    return {status:401,code:'INVALID_SIGNATURE'};
  }

  const action=typeof parsed.action==='string'?parsed.action:'';
  const issueObj=parsed.issue as Record<string,unknown>|undefined;
  const issueNumber=typeof issueObj?.number==='number'&&Number.isSafeInteger(issueObj.number)&&issueObj.number>0?issueObj.number:undefined;
  const issueState=typeof issueObj?.state==='string'&&['open','closed'].includes(issueObj.state)?issueObj.state:'unknown';
  const rawTime=typeof issueObj?.updated_at==='string'?issueObj.updated_at:typeof issueObj?.created_at==='string'?issueObj.created_at:undefined;
  const sourceTime=rawTime&&RFC3339.test(rawTime)?Date.parse(rawTime):NaN;
  const bodyDigest=createHash('sha256').update(rawBuf).digest('hex');

  const commit=():GitHubWebhookReply=>{
    // Re-verify intake, source, secret version and action allowlist atomically after async unprotect.
    if(!hasVerifiedGitHubIntake(db))return {status:403,code:'INTAKE_DISABLED'};
    if(Number(db.prepare("SELECT enabled FROM automation_sources WHERE source='github.issues'").get()?.enabled??0)!==1)
      return {status:403,code:'SOURCE_DISABLED'};
    const liveRepo=db.prepare('SELECT secret_enc,actions,epoch FROM automation_github_repos WHERE repo_id=?').get(repoId) as
      {secret_enc:string;actions:string;epoch:string}|undefined;
    if(!liveRepo)return {status:403,code:'REPO_NOT_ALLOWED'};
    if(!liveRepo.epoch)return {status:503,code:'SECRET_UNAVAILABLE'};
    if(liveRepo.secret_enc!==repoRow.secret_enc)return {status:401,code:'INVALID_SIGNATURE'};
    if(!(JSON.parse(liveRepo.actions) as string[]).includes(action))return {status:400,code:'ACTION_NOT_ALLOWED'};
    if(liveRepo.epoch!==repoRow.epoch)return {status:401,code:'INVALID_SIGNATURE'};
    if(!issueNumber)return {status:400,code:'INVALID_PAYLOAD'};

    const existingId=db.prepare('SELECT status,body_digest FROM automation_github_deliveries WHERE repo_id=? AND delivery_id=?')
      .get(repoId,deliveryId) as {status:string;body_digest:string}|undefined;
    if(existingId){
      if(existingId.body_digest===bodyDigest)return {status:200,code:'DUPLICATE_DELIVERY',delivery_id:deliveryId,duplicate:true};
      const reviewId=randomUUID();
      db.prepare('INSERT INTO automation_github_review VALUES(?,?,?,?,?,?,?,NULL)')
        .run(reviewId,deliveryId,repoId,issueNumber,action,'delivery_id_conflict',now);
      safeAudit(db,'system','github_held','held','delivery_id_conflict');
      return {status:202,code:'HELD_FOR_REVIEW',delivery_id:deliveryId,reason:'delivery_id_conflict',review_id:reviewId};
    }

    const existingBody=db.prepare('SELECT delivery_id FROM automation_github_deliveries WHERE repo_id=? AND body_digest=? LIMIT 1')
      .get(repoId,bodyDigest);
    if(existingBody){
      const reviewId=randomUUID();
      db.prepare('INSERT INTO automation_github_deliveries VALUES(?,?,?,?,?,?)')
        .run(repoId,deliveryId,bodyDigest,'held_replay',now,Number.isFinite(sourceTime)?sourceTime:null);
      db.prepare('INSERT INTO automation_github_review VALUES(?,?,?,?,?,?,?,NULL)')
        .run(reviewId,deliveryId,repoId,issueNumber,action,'duplicate_body',now);
      safeAudit(db,'system','github_held','held','duplicate_body');
      return {status:202,code:'HELD_FOR_REVIEW',delivery_id:deliveryId,reason:'duplicate_body',review_id:reviewId};
    }

    if(!Number.isFinite(sourceTime)||now-sourceTime>STALE_WINDOW_MS||sourceTime-now>FUTURE_SKEW_MS){
      const reviewId=randomUUID();
      db.prepare('INSERT INTO automation_github_deliveries VALUES(?,?,?,?,?,?)')
        .run(repoId,deliveryId,bodyDigest,'held_stale',now,Number.isFinite(sourceTime)?sourceTime:null);
      db.prepare('INSERT INTO automation_github_review VALUES(?,?,?,?,?,?,?,NULL)')
        .run(reviewId,deliveryId,repoId,issueNumber,action,'stale_or_untrusted_time',now);
      safeAudit(db,'system','github_held','held','stale');
      return {status:202,code:'HELD_FOR_REVIEW',delivery_id:deliveryId,reason:'stale_or_untrusted_time',review_id:reviewId};
    }

    const eventKey=`gh:${repoId}:${deliveryId}`;
    db.prepare('INSERT INTO automation_github_deliveries VALUES(?,?,?,?,?,?)')
      .run(repoId,deliveryId,bodyDigest,'accepted',now,sourceTime);
    db.prepare(`INSERT OR IGNORE INTO automation_events(
      source_id,event_key,entity_id,action,room_id,actor_id,source_time,received_at,payload,expires_at,root_run,lineage,depth,automation_origin
    ) VALUES('github.issues',?,?,?,NULL,NULL,?,?,?,?,NULL,'[]',0,0)`)
      .run(eventKey,`${repoId}#${issueNumber}`,action,sourceTime,now,
        JSON.stringify({repo_id:repoId,repo_epoch:liveRepo.epoch,issue_number:issueNumber,action,state:issueState}),Math.min(now,sourceTime)+STALE_WINDOW_MS);
    safeAudit(db,'system','github_ingest','accepted','repo:'+repoId);
    bumpRev(db);
    return {status:202,code:'ACCEPTED',delivery_id:deliveryId,event_key:eventKey};
  };

  if(db.isTransaction)return commit();
  db.exec('BEGIN IMMEDIATE');
  try{const out=commit();db.exec('COMMIT');return out}finally{if(db.isTransaction)db.exec('ROLLBACK')}
}
