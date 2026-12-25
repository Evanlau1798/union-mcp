import {watch,type FSWatcher} from 'node:fs';
import {cpus,freemem,totalmem} from 'node:os';
import type {DatabaseSync} from 'node:sqlite';
import * as z from 'zod/v4';
import {ScheduleError} from './errors.js';
import {
  FILE_COALESCE_MS,MAX_FILE_BYTES,fileConditionTriggerSchema,parseRelativeProjectPath,verifiedProject,verifyFileTarget,
  type FileConditionTrigger,type FileVerifyResult,type VerifiedProject,
} from './file-condition.js';
import {audit} from './grants.js';

export {
  FILE_COALESCE_MS,MAX_FILE_BYTES,fileConditionTriggerSchema,parseRelativeProjectPath,verifiedProject,verifyFileTarget,
  type FileConditionTrigger,type FileVerifyResult,type VerifiedProject,
};

export const SYSTEM_METRICS=['cpu_percent','memory_percent'] as const;
export type SystemMetric=(typeof SYSTEM_METRICS)[number];
export type SystemSampler=(metric:SystemMetric)=>number|null;

export const systemConditionTriggerSchema=z.strictObject({
  type:z.literal('condition'),
  source:z.literal('condition.system'),
  metric:z.enum(SYSTEM_METRICS),
  high:z.number().min(1).max(99.9),
  low:z.number().min(0.1).max(99),
  for_ms:z.int().min(10000).max(3600000).default(180000),
  cooldown_ms:z.int().min(10000).max(3600000).default(120000),
}).refine(t=>t.low<t.high,{message:'low must be less than high'});
export type SystemConditionTrigger=z.infer<typeof systemConditionTriggerSchema>;

export const conditionTriggerSchema=z.discriminatedUnion('source',[fileConditionTriggerSchema,systemConditionTriggerSchema]);
export type ConditionTrigger=z.infer<typeof conditionTriggerSchema>;

export const SYSTEM_SAMPLE_MS=10000;
export const MAX_SAMPLE_GAP_MS=35000;

const installed=new WeakSet<DatabaseSync>();

const hasTable=(db:DatabaseSync,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
function bumpRev(db:DatabaseSync){
  if(hasTable(db,'automation_control'))db.exec('UPDATE automation_control SET revision=revision+1 WHERE id=1');
  if(hasTable(db,'config'))db.exec('UPDATE config SET rev=rev+1 WHERE id=1');
}
function safeAudit(db:DatabaseSync,ruleId:string|null,version:number|null,action:string,outcome:string,reason?:string){
  if(hasTable(db,'automation_audit'))audit(db,ruleId,version,'system',action,outcome,reason);
}
function sourceEnabled(db:DatabaseSync,source:'condition.file'|'condition.system'){
  if(!hasTable(db,'automation_sources'))return false;
  return Number(db.prepare('SELECT enabled FROM automation_sources WHERE source=?').get(source)?.enabled??0)===1;
}

export function installConditions(db:DatabaseSync){
  if(installed.has(db))return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS automation_conditions(
      rule_id TEXT PRIMARY KEY REFERENCES automation_rules(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,status TEXT NOT NULL,reason TEXT,ordinal INTEGER NOT NULL DEFAULT 0,
      last_digest TEXT,pending_at INTEGER,notify_seq INTEGER NOT NULL DEFAULT 0,
      since INTEGER,rearm_required INTEGER NOT NULL DEFAULT 0,
      last_sample_at INTEGER,last_value REAL,updated INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS automation_cond_pending
      ON automation_conditions(kind,pending_at) WHERE status='armed' AND pending_at IS NOT NULL;
    CREATE INDEX IF NOT EXISTS automation_cond_sys
      ON automation_conditions(kind,last_sample_at) WHERE kind='system' AND status!='paused';
    CREATE TRIGGER IF NOT EXISTS automation_cond_rule_inactive AFTER UPDATE OF state ON automation_rules
      WHEN new.state IN ('paused','ended') AND old.state!=new.state BEGIN
        UPDATE automation_conditions SET status='paused',reason=NULL,pending_at=NULL,since=NULL,
          rearm_required=0,last_sample_at=NULL WHERE rule_id=new.id;
      END;
  `);
  const hasSeq=()=>(db.prepare('PRAGMA table_info(automation_conditions)').all() as Array<{name:string}>).some(c=>c.name==='notify_seq');
  if(!hasSeq()){
    const add=()=>{if(!hasSeq())db.exec('ALTER TABLE automation_conditions ADD COLUMN notify_seq INTEGER NOT NULL DEFAULT 0')};
    if(db.isTransaction)add();
    else{db.exec('BEGIN IMMEDIATE');try{add();db.exec('COMMIT')}finally{if(db.isTransaction)db.exec('ROLLBACK')}}
  }
  if(!db.isTransaction)installed.add(db);
}

function projectRowMatches(db:DatabaseSync,id:string,root:string,identity:string){
  if(!hasTable(db,'work_projects'))return false;
  return !!db.prepare('SELECT 1 FROM work_projects WHERE id=? AND root=? AND identity=? AND archived=0').get(id,root,identity);
}

export function validateConditionTrigger(db:DatabaseSync,trigger:ConditionTrigger,preProject?:VerifiedProject|null){
  if(trigger.source==='condition.file'){
    if(!parseRelativeProjectPath(trigger.path))throw new ScheduleError(400,'INVALID_RULE');
    const proj=preProject===undefined?verifiedProject(db,trigger.project_id):preProject;
    if(!proj||proj.id!==trigger.project_id||!projectRowMatches(db,proj.id,proj.root,proj.identity))
      throw new ScheduleError(409,'CONDITION_UNAVAILABLE');
  }
}

export function armConditionRule(db:DatabaseSync,ruleId:string,trigger:ConditionTrigger,now:number,preVerified?:FileVerifyResult){
  installConditions(db);
  if(trigger.source==='condition.file'){
    const res=preVerified??verifyFileTarget(db,trigger);
    if(!res.ok||!projectRowMatches(db,trigger.project_id,res.root,res.identity))throw new ScheduleError(409,'CONDITION_UNAVAILABLE');
    db.prepare(`INSERT INTO automation_conditions(rule_id,kind,status,reason,ordinal,last_digest,pending_at,notify_seq,since,rearm_required,last_sample_at,last_value,updated)
      VALUES(?,'file','armed',NULL,0,?,NULL,0,NULL,0,NULL,NULL,?)
      ON CONFLICT(rule_id) DO UPDATE SET kind='file',status='armed',reason=NULL,last_digest=excluded.last_digest,
      pending_at=NULL,since=NULL,rearm_required=0,last_sample_at=NULL,last_value=NULL,updated=excluded.updated`)
      .run(ruleId,res.digest,now);
  }else{
    db.prepare(`INSERT INTO automation_conditions(rule_id,kind,status,reason,ordinal,last_digest,pending_at,notify_seq,since,rearm_required,last_sample_at,last_value,updated)
      VALUES(?,'system','armed',NULL,0,NULL,NULL,0,NULL,0,NULL,NULL,?)
      ON CONFLICT(rule_id) DO UPDATE SET kind='system',status='armed',reason=NULL,last_digest=NULL,
      pending_at=NULL,since=NULL,rearm_required=0,last_sample_at=NULL,last_value=NULL,updated=excluded.updated`)
      .run(ruleId,now);
  }
}

export function pauseConditionRule(db:DatabaseSync,ruleId:string,now:number){
  if(!hasTable(db,'automation_conditions'))return;
  db.prepare("UPDATE automation_conditions SET status='paused',reason=NULL,pending_at=NULL,since=NULL,rearm_required=0,last_sample_at=NULL,updated=? WHERE rule_id=?")
    .run(now,ruleId);
}

export function resetActiveConditionWindows(db:DatabaseSync,now:number,kind?:'file'|'system'){
  if(!hasTable(db,'automation_conditions'))return;
  if(!kind||kind==='file'){
    // Clear last_digest as well so changes occurring during global pause/disable re-baseline rather than firing on resume.
    db.prepare("UPDATE automation_conditions SET pending_at=NULL,last_digest=NULL,updated=? WHERE kind='file' AND status='armed'").run(now);
  }
  if(!kind||kind==='system'){
    db.prepare(`UPDATE automation_conditions SET
      status=CASE WHEN status='rising' THEN 'armed' WHEN status='cooling' THEN 'fired' ELSE status END,
      since=NULL,last_sample_at=NULL,updated=?
      WHERE kind='system' AND status NOT IN ('paused','unavailable')`).run(now);
  }
}

export function deleteConditionRule(db:DatabaseSync,ruleId:string){
  if(hasTable(db,'automation_conditions'))db.prepare('DELETE FROM automation_conditions WHERE rule_id=?').run(ruleId);
}

export function publicConditionState(db:DatabaseSync,ruleId:string){
  if(!hasTable(db,'automation_conditions'))return {};
  const row=db.prepare('SELECT status,reason,updated FROM automation_conditions WHERE rule_id=?').get(ruleId);
  if(!row)return {};
  return {condition_state:{status:String(row.status),reason:row.reason==null?null:String(row.reason),updated:Number(row.updated)}};
}

export function notifyFileChange(db:DatabaseSync,ruleId:string,now=Date.now()){
  if(!hasTable(db,'automation_conditions')||!sourceEnabled(db,'condition.file'))return false;
  if(hasTable(db,'automation_control')&&db.prepare('SELECT paused FROM automation_control WHERE id=1').get()?.paused)return false;
  const apply=()=>{
    if(!sourceEnabled(db,'condition.file'))return false;
    if(hasTable(db,'automation_control')&&db.prepare('SELECT paused FROM automation_control WHERE id=1').get()?.paused)return false;
    const row=db.prepare(`SELECT c.pending_at FROM automation_conditions c JOIN automation_rules r ON r.id=c.rule_id
      WHERE c.rule_id=? AND r.state='active' AND c.kind='file' AND c.status='armed'`).get(ruleId);
    if(!row)return false;
    const started=row.pending_at==null;
    db.prepare('UPDATE automation_conditions SET pending_at=coalesce(pending_at,?),notify_seq=notify_seq+1,updated=? WHERE rule_id=?')
      .run(now,now,ruleId);
    if(started)bumpRev(db);
    return started;
  };
  if(db.isTransaction)return apply();
  db.exec('BEGIN IMMEDIATE');
  try{const ok=apply();db.exec('COMMIT');return ok}finally{if(db.isTransaction)db.exec('ROLLBACK')}
}

export function reportFileWatchLoss(db:DatabaseSync,ruleId:string,reason='watch_lost',now=Date.now()){
  if(!hasTable(db,'automation_conditions'))return;
  const apply=()=>{
    const row=db.prepare(`SELECT r.version FROM automation_conditions c JOIN automation_rules r ON r.id=c.rule_id
      WHERE c.rule_id=? AND r.state='active' AND c.kind='file' AND c.status='armed'`).get(ruleId);
    if(!row)return;
    db.prepare("UPDATE automation_conditions SET status='unavailable',reason=?,pending_at=NULL,updated=? WHERE rule_id=?")
      .run(reason,now,ruleId);
    safeAudit(db,ruleId,Number(row.version),'condition_unavailable','unavailable',reason);
    bumpRev(db);
  };
  if(db.isTransaction){apply();return}
  db.exec('BEGIN IMMEDIATE');
  try{apply();db.exec('COMMIT')}finally{if(db.isTransaction)db.exec('ROLLBACK')}
}

export function nextConditionDueAt(db:DatabaseSync,now=Date.now()):number|undefined{
  if(!hasTable(db,'automation_conditions'))return undefined;
  if(hasTable(db,'automation_control')&&db.prepare('SELECT paused FROM automation_control WHERE id=1').get()?.paused)return undefined;
  let earliest:number|undefined;
  if(sourceEnabled(db,'condition.file')){
    if(db.prepare(`SELECT 1 FROM automation_conditions c JOIN automation_rules r ON r.id=c.rule_id
      WHERE r.state='active' AND c.kind='file' AND c.status='armed' AND c.pending_at>? LIMIT 1`).get(now))return 0;
    const f=db.prepare(`SELECT min(c.pending_at) p FROM automation_conditions c JOIN automation_rules r ON r.id=c.rule_id
      WHERE r.state='active' AND c.kind='file' AND c.status='armed' AND c.pending_at IS NOT NULL`).get();
    if(f?.p!=null)earliest=Number(f.p)+FILE_COALESCE_MS;
  }
  if(sourceEnabled(db,'condition.system')){
    if(db.prepare(`SELECT 1 FROM automation_conditions c JOIN automation_rules r ON r.id=c.rule_id
      WHERE r.state='active' AND c.kind='system' AND c.status!='paused' AND c.last_sample_at>? LIMIT 1`).get(now))return 0;
    const s=db.prepare(`SELECT min(coalesce(c.last_sample_at+${SYSTEM_SAMPLE_MS},0)) t FROM automation_conditions c
      JOIN automation_rules r ON r.id=c.rule_id WHERE r.state='active' AND c.kind='system' AND c.status!='paused'`).get();
    if(s?.t!=null)earliest=earliest===undefined?Number(s.t):Math.min(earliest,Number(s.t));
  }
  return earliest;
}

let prevCpu:{idle:number;total:number;at:number}|undefined;
let cachedCpu:{value:number;at:number}|undefined;
export function sampleSystemMetric(metric:SystemMetric):number|null{
  if(metric==='memory_percent'){
    const total=totalmem();
    if(!Number.isFinite(total)||total<=0)return null;
    const pct=((total-freemem())/total)*100;
    return Math.max(0,Math.min(100,Math.round(pct*10)/10));
  }
  const mono=performance.now();
  if(cachedCpu&&mono-cachedCpu.at<2000)return cachedCpu.value;
  const list=cpus();
  if(!list.length)return null;
  let idle=0,total=0;
  for(const c of list){
    idle+=c.times.idle;
    total+=c.times.user+c.times.nice+c.times.sys+c.times.idle+c.times.irq;
  }
  const prior=prevCpu;
  if(!prior||mono-prior.at>MAX_SAMPLE_GAP_MS){
    prevCpu={idle,total,at:mono};
    cachedCpu=undefined;
    return null;
  }
  const dTotal=total-prior.total,dIdle=idle-prior.idle;
  if(dTotal<=0)return cachedCpu&&mono-cachedCpu.at<=MAX_SAMPLE_GAP_MS?cachedCpu.value:null;
  prevCpu={idle,total,at:mono};
  const pct=Math.max(0,Math.min(100,Math.round(((1-dIdle/dTotal)*100)*10)/10));
  cachedCpu={value:pct,at:mono};
  return pct;
}

export type ConditionProbeBatch={
  files:Array<{ruleId:string;version:number;pendingAt:number;notifySeq:number;result:FileVerifyResult}>;
  systems:Array<{ruleId:string;version:number;metric:SystemMetric;value:number|null}>;
};

export function collectConditionProbes(db:DatabaseSync,now:number,sampler?:SystemSampler):ConditionProbeBatch{
  const files:ConditionProbeBatch['files']=[];
  const systems:ConditionProbeBatch['systems']=[];
  if(!hasTable(db,'automation_conditions'))return {files,systems};
  if(hasTable(db,'automation_control')&&db.prepare('SELECT paused FROM automation_control WHERE id=1').get()?.paused)return {files,systems};
  if(sourceEnabled(db,'condition.file')){
    const dueFiles=db.prepare(`SELECT c.rule_id,r.version,c.pending_at,c.notify_seq,r.trigger FROM automation_conditions c
      JOIN automation_rules r ON r.id=c.rule_id
      WHERE r.state='active' AND c.kind='file' AND c.status='armed' AND c.pending_at IS NOT NULL
        AND (c.pending_at+?<=? OR c.pending_at>?)
      ORDER BY c.pending_at,c.rule_id LIMIT 16`).all(FILE_COALESCE_MS,now,now) as
      Array<{rule_id:string;version:number;pending_at:number;notify_seq:number;trigger:string}>;
    for(const row of dueFiles){
      const trigger=JSON.parse(row.trigger) as FileConditionTrigger;
      let res=verifyFileTarget(db,trigger);
      if(!res.ok&&res.reason==='retry')res=verifyFileTarget(db,trigger);
      files.push({ruleId:row.rule_id,version:Number(row.version),pendingAt:Number(row.pending_at),notifySeq:Number(row.notify_seq),result:res});
    }
  }
  if(sourceEnabled(db,'condition.system')){
    const dueSys=db.prepare(`SELECT c.rule_id,r.version,r.trigger FROM automation_conditions c
      JOIN automation_rules r ON r.id=c.rule_id
      WHERE r.state='active' AND c.kind='system' AND c.status!='paused'
        AND (c.last_sample_at IS NULL OR c.last_sample_at+?<=? OR c.last_sample_at>?)
      ORDER BY coalesce(c.last_sample_at,0),c.rule_id LIMIT 16`).all(SYSTEM_SAMPLE_MS,now,now) as
      Array<{rule_id:string;version:number;trigger:string}>;
    if(dueSys.length){
      const sampleFn=sampler??sampleSystemMetric;
      const cache=new Map<SystemMetric,number|null>();
      for(const row of dueSys){
        const trigger=JSON.parse(row.trigger) as SystemConditionTrigger;
        if(!cache.has(trigger.metric))cache.set(trigger.metric,sampleFn(trigger.metric));
        systems.push({ruleId:row.rule_id,version:Number(row.version),metric:trigger.metric,value:cache.get(trigger.metric)??null});
      }
    }
  }
  return {files,systems};
}

type CondRow={
  status:string;reason:string|null;ordinal:number;last_digest:string|null;pending_at:number|null;
  notify_seq:number;since:number|null;rearm_required:number;last_sample_at:number|null;updated:number;
};

function stepSystem(row:CondRow,trigger:SystemConditionTrigger,value:number|null,now:number){
  if(value===null||!Number.isFinite(value)||value<0||value>100){
    return {status:'insufficient_samples',reason:'missing_samples',ordinal:row.ordinal,since:null,
      rearm_required:row.rearm_required,last_sample_at:now,last_value:null,fired:false};
  }
  const stale=row.last_sample_at!==null&&(now<row.last_sample_at||now-row.last_sample_at>MAX_SAMPLE_GAP_MS);
  if(stale&&(row.status==='rising'||row.status==='cooling')){
    return {status:'insufficient_samples',reason:'stale_samples',ordinal:row.ordinal,since:null,
      rearm_required:row.rearm_required,last_sample_at:now,last_value:value,fired:false};
  }
  let status=row.status;
  let since=row.since;
  let rearm=row.rearm_required;
  if(status==='insufficient_samples'||stale){status=rearm?'fired':'armed';since=null}
  let ordinal=row.ordinal,fired=false;
  if(status==='armed'){
    if(value>trigger.high){status='rising';since=now}
    else since=null;
  }else if(status==='rising'){
    if(value<=trigger.high){status='armed';since=null}
    else if(since!==null&&now-since>=trigger.for_ms){ordinal++;status='fired';since=null;rearm=1;fired=true}
  }else if(status==='fired'){
    if(value<trigger.low){status='cooling';since=now}
    else since=null;
  }else if(status==='cooling'){
    if(value>=trigger.low){status='fired';since=null}
    else if(since!==null&&now-since>=trigger.cooldown_ms){status='armed';since=null;rearm=0}
  }
  return {status,reason:null,ordinal,since,rearm_required:rearm,last_sample_at:now,last_value:value,fired};
}

export function commitConditionProbes(db:DatabaseSync,batch:ConditionProbeBatch,now:number){
  let changed=0;
  if(batch.files.length&&sourceEnabled(db,'condition.file')){
    for(const p of batch.files){
      const cur=db.prepare(`SELECT c.*,r.version,r.expires,r.used,r.quota FROM automation_conditions c JOIN automation_rules r ON r.id=c.rule_id
        WHERE c.rule_id=? AND r.state='active' AND c.kind='file' AND c.status='armed'`).get(p.ruleId) as
        (CondRow&{version:number;expires:number|null;used:number;quota:number|null})|undefined;
      if(!cur||Number(cur.version)!==p.version||cur.pending_at!==p.pendingAt)continue;
      if((cur.expires!==null&&now>=cur.expires)||(cur.quota!==null&&cur.used>=cur.quota)){
        db.prepare("UPDATE automation_rules SET state='ended',next_at=NULL,deferred=0 WHERE id=?").run(p.ruleId);
        changed++;
        continue;
      }
      if(cur.pending_at>now){
        db.prepare('UPDATE automation_conditions SET pending_at=?,updated=? WHERE rule_id=?').run(now,now,p.ruleId);
        continue;
      }
      const nextPending=cur.notify_seq>p.notifySeq?now:null;
      if(!p.result.ok){
        if(p.result.reason==='retry'){
          db.prepare('UPDATE automation_conditions SET pending_at=?,updated=? WHERE rule_id=?').run(now,now,p.ruleId);
          continue;
        }
        db.prepare("UPDATE automation_conditions SET status='unavailable',reason=?,pending_at=NULL,updated=? WHERE rule_id=?")
          .run(p.result.reason,now,p.ruleId);
        safeAudit(db,p.ruleId,cur.version,'condition_unavailable','unavailable',p.result.reason);
        changed++;
        continue;
      }
      if(cur.last_digest===null){
        // Re-baseline silently after global pause or source disable without replaying paused-period changes.
        db.prepare('UPDATE automation_conditions SET last_digest=?,pending_at=?,updated=? WHERE rule_id=?')
          .run(p.result.digest,nextPending,now,p.ruleId);
        continue;
      }
      if(p.result.digest===cur.last_digest){
        db.prepare('UPDATE automation_conditions SET pending_at=?,updated=? WHERE rule_id=?').run(nextPending,now,p.ruleId);
        continue;
      }
      const nextOrd=cur.ordinal+1;
      db.prepare('UPDATE automation_conditions SET ordinal=?,last_digest=?,pending_at=?,updated=? WHERE rule_id=?')
        .run(nextOrd,p.result.digest,nextPending,now,p.ruleId);
      db.prepare(`INSERT OR IGNORE INTO automation_events(
        source_id,event_key,entity_id,action,room_id,actor_id,source_time,received_at,payload,expires_at,root_run,lineage,depth,automation_origin
      ) VALUES('condition.file',?,?,'changed',NULL,NULL,?,?,?,?,NULL,'[]',0,0)`)
        .run(`cond:${p.ruleId}:${nextOrd}`,p.ruleId,now,now,
          JSON.stringify({rule_id:p.ruleId,ordinal:nextOrd,digest:p.result.digest.slice(0,16)}),now+900000);
      changed++;
    }
  }
  if(batch.systems.length&&sourceEnabled(db,'condition.system')){
    for(const p of batch.systems){
      const cur=db.prepare(`SELECT c.*,r.trigger,r.version,r.expires,r.used,r.quota FROM automation_conditions c JOIN automation_rules r ON r.id=c.rule_id
        WHERE c.rule_id=? AND r.state='active' AND c.kind='system' AND c.status!='paused'`).get(p.ruleId) as
        (CondRow&{trigger:string;version:number;expires:number|null;used:number;quota:number|null})|undefined;
      if(!cur||Number(cur.version)!==p.version)continue;
      if((cur.expires!==null&&now>=cur.expires)||(cur.quota!==null&&cur.used>=cur.quota)){
        db.prepare("UPDATE automation_rules SET state='ended',next_at=NULL,deferred=0 WHERE id=?").run(p.ruleId);
        changed++;
        continue;
      }
      const trigger=JSON.parse(cur.trigger) as SystemConditionTrigger;
      if(trigger.metric!==p.metric)continue;
      const next=stepSystem(cur,trigger,p.value,now);
      db.prepare(`UPDATE automation_conditions SET status=?,reason=?,ordinal=?,since=?,rearm_required=?,
        last_sample_at=?,last_value=?,updated=? WHERE rule_id=?`)
        .run(next.status,next.reason,next.ordinal,next.since,next.rearm_required,next.last_sample_at,next.last_value,now,p.ruleId);
      if(next.status!==cur.status||next.reason!==cur.reason)changed++;
      if(next.fired){
        db.prepare(`INSERT OR IGNORE INTO automation_events(
          source_id,event_key,entity_id,action,room_id,actor_id,source_time,received_at,payload,expires_at,root_run,lineage,depth,automation_origin
        ) VALUES('condition.system',?,?,'crossed',NULL,NULL,?,?,?,?,NULL,'[]',0,0)`)
          .run(`cond:${p.ruleId}:${next.ordinal}`,p.ruleId,now,now,
            JSON.stringify({rule_id:p.ruleId,metric:p.metric,ordinal:next.ordinal}),now+900000);
        changed++;
      }
    }
  }
  return changed;
}

export function startFileWatchers(db:DatabaseSync,onWake:()=>void,available=()=>true){
  const active=new Map<string,{version:number;trigger:string;dir:string;fileName:string;watcher:FSWatcher}>();
  const pendingNotify=new Map<string,number>();
  let closing=false;
  const drop=(ruleId:string)=>{
    const cur=active.get(ruleId);
    if(!cur)return;
    active.delete(ruleId);
    try{cur.watcher.close()}catch{/* already closed */}
  };
  const safeWake=()=>{try{if(!closing)onWake()}catch{/* best-effort */}};
  function sync():number|undefined{
    if(closing)return undefined;
    try{
      const paused=hasTable(db,'automation_control')&&!!db.prepare('SELECT paused FROM automation_control WHERE id=1').get()?.paused;
      const enabled=!paused&&hasTable(db,'automation_conditions')&&sourceEnabled(db,'condition.file');
      if(!enabled){
        for(const id of [...active.keys()])drop(id);
        pendingNotify.clear();
        return undefined;
      }
      if(!available()){
        for(const id of [...active.keys()])drop(id);
        const hasArmed=!!db.prepare(`SELECT 1 FROM automation_conditions c JOIN automation_rules r ON r.id=c.rule_id
          WHERE r.state='active' AND c.kind='file' AND c.status='armed' LIMIT 1`).get();
        return hasArmed?1000:undefined;
      }
      let retryMs:number|undefined;
      for(const [ruleId,at] of [...pendingNotify]){
        try{notifyFileChange(db,ruleId,at);pendingNotify.delete(ruleId)}
        catch{retryMs=1000}
      }
      const rows=db.prepare(`SELECT c.rule_id,c.last_digest,r.version,r.trigger FROM automation_conditions c JOIN automation_rules r ON r.id=c.rule_id
        WHERE r.state='active' AND c.kind='file' AND c.status='armed'`).all() as
        Array<{rule_id:string;last_digest:string|null;version:number;trigger:string}>;
      const wanted=new Set(rows.map(r=>r.rule_id));
      for(const id of [...active.keys()])if(!wanted.has(id))drop(id);
      for(const row of rows){
        const existing=active.get(row.rule_id);
        if(existing){
          if(existing.version===Number(row.version)&&existing.trigger===row.trigger&&row.last_digest!==null)continue;
          drop(row.rule_id);
        }
        const trigger=JSON.parse(row.trigger) as FileConditionTrigger;
        let res=verifyFileTarget(db,trigger);
        if(!res.ok&&res.reason==='retry')res=verifyFileTarget(db,trigger);
        if(!res.ok){
          if(res.reason==='retry'){retryMs=1000;continue}
          try{if(available())reportFileWatchLoss(db,row.rule_id,res.reason)}catch{retryMs=1000}
          continue;
        }
        if(row.last_digest===null){
          if(!available()){retryMs=1000;continue}
          try{
            db.prepare("UPDATE automation_conditions SET last_digest=?,updated=? WHERE rule_id=? AND status='armed' AND last_digest IS NULL")
              .run(res.digest,Date.now(),row.rule_id);
          }catch{retryMs=1000;continue}
        }
        try{
          const watcher=watch(res.parentDir,{persistent:false},(_ev,name)=>{
            if(closing||!available())return;
            try{
              const changed=name==null?true:String(name).toLowerCase()===res.fileName.toLowerCase();
              if(changed&&notifyFileChange(db,row.rule_id,Date.now()))safeWake();
            }catch{
              if(!pendingNotify.has(row.rule_id))pendingNotify.set(row.rule_id,Date.now());
              safeWake();
            }
          });
          watcher.on('error',()=>{
            drop(row.rule_id);
            if(closing||!available())return;
            try{reportFileWatchLoss(db,row.rule_id,'watch_lost')}catch{/* retry on next sync */}
            safeWake();
          });
          active.set(row.rule_id,{version:Number(row.version),trigger:row.trigger,dir:res.parentDir,fileName:res.fileName,watcher});
        }catch{
          try{if(available())reportFileWatchLoss(db,row.rule_id,'watch_lost')}catch{retryMs=1000}
        }
      }
      return retryMs;
    }catch{return 1000}
  }
  return {sync,close(){closing=true;pendingNotify.clear();for(const id of [...active.keys()])drop(id)}};
}
