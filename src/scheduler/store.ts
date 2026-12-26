import {ackRun,advanceAgentGrant,attentionCount,audit,hasSafetyHold,installAgentGrants,permissionsSchema,publicAgentGrant,revokeAgentGrant,setContentEpoch,syncGrantOnEnable,unknownCond} from './grants.js';
import {armConditionRule,conditionTriggerSchema,deleteConditionRule,pauseConditionRule,publicConditionState,validateConditionTrigger,verifiedProject,verifyFileTarget,type ConditionTrigger,type FileVerifyResult,type VerifiedProject} from './conditions.js';
import {armEventRule,deleteEventRule,eventTriggerSchema,installEvents,isSourceEnabled,isTriggerAuthorized,type EventTrigger} from './events.js';
import {armRule,installControl} from './control.js';
import {installTargets,destination,privateRule,approveTarget,publicTarget,setTarget,grantFor,dispatchPrivate} from './private.js';
import {advanceStepGrants,approveSteps,attachRunSteps,deleteRuleSteps,dispatchChainRun,ensureStepCancelTrigger,hasSteps,installSteps,publicSteps,setSteps,stepsSpecSchema} from './steps.js';
import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import * as z from 'zod/v4';
import {calendarSchema,nextOccurrences,type Calendar} from './calendar.js';

import {ScheduleError} from './errors.js';
export {ScheduleError};
const installed=new WeakSet<DatabaseSync>();
export function installScheduler(db:DatabaseSync){
  if(installed.has(db))return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS automation_rules(
      id TEXT PRIMARY KEY,version INTEGER NOT NULL,state TEXT NOT NULL,title TEXT NOT NULL,
      trigger TEXT NOT NULL,approved INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL,
      modified INTEGER NOT NULL,next_at INTEGER,watermark INTEGER,used INTEGER NOT NULL DEFAULT 0,
      quota INTEGER,expires INTEGER,misfire TEXT NOT NULL,tz TEXT NOT NULL,deferred INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS automation_due ON automation_rules(next_at,id) WHERE state='active' AND next_at IS NOT NULL;
    CREATE INDEX IF NOT EXISTS automation_list ON automation_rules(modified DESC,id);
    CREATE TABLE IF NOT EXISTS automation_runs(
      seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,rule_id TEXT NOT NULL REFERENCES automation_rules,
      version INTEGER NOT NULL,occurrence_key TEXT NOT NULL,kind TEXT NOT NULL,scheduled_at INTEGER NOT NULL,
      queued_at INTEGER NOT NULL,state TEXT NOT NULL,reason TEXT,completed_at INTEGER,skipped INTEGER NOT NULL,
      UNIQUE(rule_id,occurrence_key));
    CREATE INDEX IF NOT EXISTS automation_history ON automation_runs(rule_id,seq DESC);
    CREATE INDEX IF NOT EXISTS automation_queued_runs ON automation_runs(seq) WHERE state='queued';
    CREATE TABLE IF NOT EXISTS automation_replays(
      op TEXT PRIMARY KEY,digest TEXT NOT NULL,rule_id TEXT NOT NULL REFERENCES automation_rules,
      action TEXT NOT NULL,created INTEGER NOT NULL,result TEXT);
    CREATE TABLE IF NOT EXISTS automation_control(
      id INTEGER PRIMARY KEY CHECK(id=1),owner TEXT,epoch INTEGER NOT NULL DEFAULT 0,until INTEGER,
      paused INTEGER NOT NULL DEFAULT 0,revision INTEGER NOT NULL DEFAULT 0);
    INSERT OR IGNORE INTO automation_control(id) VALUES(1);
  `);
  installTargets(db);
  installControl(db);
  installAgentGrants(db);
  installEvents(db);
  installSteps(db);
  // Snapshot only local reminder text. Never copy private prompts or guess pre-upgrade history.
  db.exec(`
    CREATE TABLE IF NOT EXISTS automation_run_labels(
      run_id TEXT PRIMARY KEY REFERENCES automation_runs(id) ON DELETE CASCADE,
      rule_id TEXT NOT NULL REFERENCES automation_rules(id) ON DELETE CASCADE,
      destination TEXT NOT NULL,title TEXT);
    CREATE INDEX IF NOT EXISTS automation_labels_rule ON automation_run_labels(rule_id);
    CREATE TRIGGER IF NOT EXISTS automation_label_run AFTER INSERT ON automation_runs BEGIN
      INSERT INTO automation_run_labels(run_id,rule_id,destination,title)
      SELECT new.id,new.rule_id,destination,CASE WHEN destination='local' THEN title END
      FROM (SELECT title,CASE
        WHEN EXISTS(SELECT 1 FROM automation_rule_steps WHERE rule_id=new.rule_id) THEN 'steps'
        WHEN EXISTS(SELECT 1 FROM automation_targets WHERE rule_id=new.rule_id) THEN 'private'
        ELSE 'local' END destination
        FROM automation_rules WHERE id=new.rule_id AND version=new.version AND state!='deleted');
    END;
    CREATE TRIGGER IF NOT EXISTS automation_forget_labels AFTER UPDATE OF state ON automation_rules
      WHEN new.state='deleted' BEGIN DELETE FROM automation_run_labels WHERE rule_id=new.id; END;
  `);
  installed.add(db);
}

export function transaction<T>(db:DatabaseSync,action:()=>T){
  db.exec('BEGIN IMMEDIATE');
  try{
    const result=action();
    db.exec('COMMIT');
    return result;
  }finally{if(db.isTransaction)db.exec('ROLLBACK')}
}

export const ruleTriggerSchema=z.union([calendarSchema,eventTriggerSchema,conditionTriggerSchema]);
export type RuleTrigger=Calendar|EventTrigger|ConditionTrigger;
const isNonCalendar=(t:RuleTrigger)=>t.type==='event'||t.type==='condition';

const form={
  target:destination.optional(),steps:stepsSpecSchema.optional(),title:z.string().trim().min(1).max(160),trigger:ruleTriggerSchema,
  limit:z.int().min(1).max(100000).optional(),expires:z.int().positive().max(253402300799999).optional(),
  misfire:z.enum(['latest','skip']).default('latest'),operation_id:z.uuid(),
};
const create=z.strictObject(form).refine(i=>!(i.target&&i.steps));
const edit=z.strictObject({...form,expected_version:z.int().positive()}).refine(i=>!(i.target&&i.steps));
const action=z.strictObject({operation_id:z.uuid(),expected_version:z.int().positive(),
  action:z.enum(['enable','pause','run','delete','cancel','ack']),run_id:z.uuid().optional(),
  permissions:permissionsSchema.optional()})
  .refine(i=>(i.action==='cancel'||i.action==='ack')===(i.run_id!==undefined))
  .refine(i=>i.permissions===undefined||i.action==='enable');
export type Rule={id:string,version:number,state:string,title:string,trigger:RuleTrigger,approved:number,
  deferred:number,next_at:number|null,watermark:number|null,used:number,quota:number|null,expires:number|null,misfire:'latest'|'skip',tz:string};
function parse(row:Record<string,unknown>){
  return {...row,trigger:JSON.parse(String(row.trigger))} as Rule;
}
export function findRule(db:DatabaseSync,id:string){
  const row=db.prepare("SELECT * FROM automation_rules WHERE id=? AND state!='deleted'").get(id);
  if(!row)throw new ScheduleError(404,'NOT_FOUND');
  const rule=parse(row);
  return {...rule,...publicTarget(db,id),...publicSteps(db,id),...publicAgentGrant(db,id,rule.version),
    ...(rule.trigger.type==='condition'?publicConditionState(db,id):{})};
}

export function listRules(db:DatabaseSync,params:URLSearchParams,id?:string){
  const limit=z.coerce.number().int().min(1).max(100).parse(params.get('limit')??30);
  const before=z.coerce.number().int().positive().parse(params.get('before')??Number.MAX_SAFE_INTEGER);
  const history=`SELECT r.*,l.title run_title,l.destination run_destination,(EXISTS(SELECT 1 FROM automation_notices n WHERE n.run_id=r.id) OR ${unknownCond(db)}) unseen,o.msg message_id,o.room room_id,o.reply_id,w.state transport,w.route,
      rd.retrieved_at,rd.acknowledged_at FROM automation_runs r
      LEFT JOIN automation_run_labels l ON l.run_id=r.id
      LEFT JOIN automation_origins o ON o.run_id=r.id
      LEFT JOIN work_wake_decisions w ON w.msg=o.msg AND w.actor=o.actor
      LEFT JOIN work_reads rd ON rd.msg=o.msg AND rd.actor=o.actor
      WHERE r.rule_id=?`;
  if(id){
    findRule(db,id);
    const runs=db.prepare(`${history} AND r.seq<? ORDER BY r.seq DESC LIMIT ?`)
      .all(id,before,limit+1);
    return {runs:runs.slice(0,limit).map(r=>attachRunSteps(db,r as Record<string,unknown>)!),next:runs.length>limit?runs[limit-1].seq:null};
  }
  const rows=db.prepare("SELECT rowid cursor,* FROM automation_rules WHERE state!='deleted' AND rowid<? ORDER BY rowid DESC LIMIT ?")
    .all(before,limit+1);
  const last=db.prepare(`${history} ORDER BY r.seq DESC LIMIT 1`);
  return {rules:rows.slice(0,limit).map(row=>{
    const parsed=parse(row);
    return {...parsed,...publicTarget(db,String(row.id)),...publicSteps(db,String(row.id)),...publicAgentGrant(db,String(row.id),parsed.version),
      ...(parsed.trigger.type==='condition'?publicConditionState(db,String(row.id)):{}),
      last:attachRunSteps(db,last.get(row.id) as Record<string,unknown>|undefined),unseen:attentionCount(db,String(row.id))};
  }),next:rows.length>limit?rows[limit-1].cursor:null};
}

export function invalidate(db:DatabaseSync){
  db.exec('UPDATE automation_control SET revision=revision+1 WHERE id=1;UPDATE config SET rev=rev+1 WHERE id=1');
}

function exhausted(rule:Rule,now:number){
  return (rule.quota!==null&&rule.used>=rule.quota)||(rule.expires!==null&&now>=rule.expires);
}

// A local reminder IS the run row. Completion and the quota charge are
// committed together; a restart cannot publish a second reminder.
export function recordRun(db:DatabaseSync,rule:Rule,key:string,scheduled:number,now:number,skipped:number,
  kind:'manual'|'scheduled'|'event',reason:string|null,external=true){
  const row=db.prepare(`INSERT INTO automation_runs
    (id,rule_id,version,occurrence_key,kind,scheduled_at,queued_at,state,reason,completed_at,skipped)
    VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(rule_id,occurrence_key) DO NOTHING RETURNING *`)
    .get(randomUUID(),rule.id,rule.version,key,kind,scheduled,now,reason?'missed':'completed',reason,now,skipped);
  if(row&&!reason){
    const target=grantFor(db,rule.id);
    if(target){
      const sent=dispatchPrivate(db,rule,String(row.id),target,now,external);
      const fresh=db.prepare('SELECT * FROM automation_runs WHERE id=?').get(row.id)!;
      if(!sent)return fresh;
      Object.assign(row,fresh);
    }else if(hasSteps(db,rule.id)){
      const sent=dispatchChainRun(db,rule,String(row.id),now,external);
      const fresh=db.prepare('SELECT * FROM automation_runs WHERE id=?').get(row.id)!;
      if(!sent)return fresh;
      Object.assign(row,fresh);
    }
    rule.used++;
    db.prepare('UPDATE automation_rules SET used=used+1 WHERE id=?').run(rule.id);
  }
  return row;
}

function nextTime(rule:Rule,now:number){
  if(isNonCalendar(rule.trigger))return null;
  return nextOccurrences(rule.trigger,Math.max(now,rule.watermark??0)).occurrences[0]?.at??null;
}
export function advance(db:DatabaseSync,rule:Rule,next:number|null,now=Date.now()){
  const nonCal=isNonCalendar(rule.trigger);
  const active=nonCal?!exhausted(rule,now):next!==null&&!exhausted(rule,next);
  db.prepare('UPDATE automation_rules SET next_at=?,state=?,watermark=?,tz=?,deferred=0 WHERE id=?').run(
    nonCal?null:active?next:null,active?'active':'ended',rule.watermark,process.versions.tz??'',rule.id);
}

export function changeRule(db:DatabaseSync,id:string|undefined,verb:'create'|'edit'|'action',body:unknown,local:boolean,available=()=>true,confirmed=false){
  const input=(verb==='create'?create:verb==='edit'?edit:action).parse(body);
  const op=input.operation_id;
  const name='action' in input?input.action:verb;
  const digest=createHash('sha256').update(JSON.stringify([local,id,verb,input])).digest('hex');
  // Perform file condition disk verification strictly outside the SQLite write transaction.
  let preProject:VerifiedProject|null|undefined;
  let preVerifiedFile:FileVerifyResult|undefined;
  if(local&&'trigger' in input&&input.trigger.type==='condition'&&input.trigger.source==='condition.file'){
    if(!db.prepare('SELECT 1 FROM automation_replays WHERE op=?').get(op)){
      preProject=verifiedProject(db,input.trigger.project_id)??null;
    }
  }else if(local&&available()&&name==='enable'&&id&&'expected_version' in input&&
    !db.prepare('SELECT 1 FROM automation_replays WHERE op=?').get(op)){
    const peek=db.prepare("SELECT version,state,trigger FROM automation_rules WHERE id=? AND state!='deleted'").get(id);
    if(peek&&Number(peek.version)===input.expected_version&&peek.state!=='active'){
      const trig=JSON.parse(String(peek.trigger)) as RuleTrigger;
      if(trig.type==='condition'&&trig.source==='condition.file'&&isSourceEnabled(db,'condition.file')){
        preVerifiedFile=verifyFileTarget(db,trig);
        if(!preVerifiedFile.ok&&preVerifiedFile.reason==='retry')preVerifiedFile=verifyFileTarget(db,trig);
      }
    }
  }
  return transaction(db,()=>{
    if(db.prepare('SELECT 1 FROM automation_control_log WHERE op=?').get(op))throw new ScheduleError(409,'OPERATION_CONFLICT');
    const existing=db.prepare('SELECT * FROM automation_replays WHERE op=?').get(op);
    if(existing){
      if(existing.digest!==digest||!existing.result)throw new ScheduleError(409,'OPERATION_CONFLICT');
      return JSON.parse(String(existing.result));
    }
    const mayDispatch=name==='enable'||name==='run';
    if(mayDispatch&&!available())throw new ScheduleError(409,'MAINTENANCE');
    const now=Date.now(),key=id??randomUUID();
    const rule=id?findRule(db,id):undefined;
    if(rule&&(!('expected_version' in input)||rule.version!==input.expected_version))throw new ScheduleError(409,'VERSION_CONFLICT');
    let run;
    if('trigger' in input){
      if((isNonCalendar(input.trigger)||(rule&&isNonCalendar(rule.trigger)))&&!local)throw new ScheduleError(403,'LOCAL_ONLY');
      if((input.target||input.steps)&&(input.limit===undefined||input.expires===undefined||input.limit>100||input.expires>now+30*86400000))
        throw new ScheduleError(400,'MISSING_BUDGET');
      if(rule&&db.prepare("SELECT 1 FROM automation_runs WHERE rule_id=? AND state IN ('queued','dispatched')").get(key))
        throw new ScheduleError(409,'IN_PROGRESS');
      if(input.trigger.type==='condition')validateConditionTrigger(db,input.trigger,preProject);
      if(isNonCalendar(input.trigger)){
        if(input.expires!==undefined&&input.expires<=now)throw new ScheduleError(400,'NO_FUTURE_OCCURRENCE');
      }else{
        const next=nextOccurrences(input.trigger,Math.max(now,rule?.watermark??0)).occurrences[0];
        if(!next||input.expires!==undefined&&next.at>=input.expires)throw new ScheduleError(400,'NO_FUTURE_OCCURRENCE');
      }
      if(rule&&db.prepare("SELECT 1 FROM automation_runs WHERE rule_id=? AND occurrence_key IN ('once','recover:once')").get(key))
        throw new ScheduleError(409,'ONCE_CONSUMED');
      const nextVer=rule?rule.version+1:1;
      db.prepare(`INSERT INTO automation_rules(id,version,state,title,trigger,created,modified,quota,expires,misfire,tz)
        VALUES(?,1,'draft',?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET version=version+1,state='draft',
        deferred=0,approved=0,title=excluded.title,trigger=excluded.trigger,next_at=NULL,modified=excluded.modified,
        quota=excluded.quota,expires=excluded.expires,misfire=excluded.misfire,tz=excluded.tz`)
        .run(key,input.title,JSON.stringify(input.trigger),now,now,input.limit??null,input.expires??null,input.misfire,process.versions.tz??'');
      setContentEpoch(db,key,nextVer);
      if(rule){deleteEventRule(db,key);pauseConditionRule(db,key,now)}
      const hadGrant=!!(rule&&db.prepare('SELECT 1 FROM automation_agent_grants WHERE rule_id=?').get(key));
      if(rule&&(grantFor(db,key)||hasSteps(db,key)))db.prepare('UPDATE automation_replays SET result=NULL WHERE rule_id=?').run(key);
      if(rule)revokeAgentGrant(db,key,true);
      setTarget(db,key,input.target,local);
      setSteps(db,key,input.steps,local);
      audit(db,key,nextVer,'owner',rule?'edit':'create','ok',hadGrant?'grant_revoked':undefined);
    }else if(rule){
      if('action' in input&&input.action==='ack'){
        if(!local&&(isNonCalendar(rule.trigger)||privateRule(db,key)||grantFor(db,key)||hasSteps(db,key)))throw new ScheduleError(403,'LOCAL_ONLY');
        if(!db.prepare('SELECT 1 FROM automation_runs WHERE rule_id=? AND id=?').get(key,input.run_id!))
          throw new ScheduleError(404,'NOT_FOUND');
        db.prepare('DELETE FROM automation_notices WHERE run_id=? AND rule_id=?').run(input.run_id!,key);
        ackRun(db,input.run_id!,now);
        audit(db,key,rule.version,'owner','ack','ok');
      }else if('action' in input&&input.action==='cancel'){
        ensureStepCancelTrigger(db);
        run=db.prepare(`UPDATE automation_runs SET state='cancelled',reason='stopped',completed_at=?
          WHERE id=? AND rule_id=? AND state IN ('queued','dispatched') RETURNING *`).get(now,input.run_id!,key);
        if(!run)throw new ScheduleError(409,'NOT_RUNNING');
        audit(db,key,rule.version,'owner','cancel','ok');
      }else if(name==='run'){
        if(!rule.approved||!local)throw new ScheduleError(403,'NOT_APPROVED');
        if(exhausted(rule,now))throw new ScheduleError(429,'LIMIT_REACHED');
        const pausedOnce=rule.state==='paused'&&rule.trigger.type==='once'&&nextTime(rule,now)===null;
        const recover=pausedOnce||rule.state==='ended'&&rule.trigger.type==='once'&&db.prepare(`
          SELECT 1 FROM automation_runs WHERE rule_id=? AND version=? AND occurrence_key='once'
          AND state='missed' AND reason='missed' AND NOT EXISTS(
            SELECT 1 FROM automation_runs WHERE rule_id=? AND occurrence_key='recover:once')`).get(key,rule.version,key);
        if(rule.state!=='active'&&!recover)throw new ScheduleError(409,'NOT_ACTIVE');
        if(db.prepare('SELECT paused FROM automation_control').get()?.paused)throw new ScheduleError(409,'PAUSED');
        if(hasSafetyHold(db,key))throw new ScheduleError(409,'SAFETY_HOLD');
        run=recordRun(db,rule,recover?'recover:once':'manual:'+op,now,now,0,'manual',null);
        if(recover&&run?.state==='held'){
          db.prepare('UPDATE automation_runs SET occurrence_key=? WHERE id=?').run('manual:'+op,run.id);
          run.occurrence_key='manual:'+op;
        }else if(recover||exhausted(rule,now))advance(db,rule,null,now);
        audit(db,key,rule.version,'owner','run',String(run?.state??'ok'));
      }else if(name==='delete'){
        if(!local)throw new ScheduleError(403,'LOCAL_ONLY');
        const nextVer=rule.version+1;
        db.prepare("UPDATE automation_targets SET revoked=1 WHERE rule_id=?").run(key);
        db.prepare("DELETE FROM automation_targets WHERE rule_id=?").run(key);
        deleteRuleSteps(db,key);
        db.prepare("DELETE FROM automation_armed WHERE rule_id=?").run(key);
        db.prepare("DELETE FROM automation_rule_epochs WHERE rule_id=?").run(key);
        deleteEventRule(db,key);
        deleteConditionRule(db,key);
        revokeAgentGrant(db,key,true);
        db.prepare(`UPDATE automation_rules SET version=?,state='deleted',approved=0,title='',trigger='{}',next_at=NULL WHERE id=?`).run(nextVer,key);
        db.prepare('UPDATE automation_replays SET result=NULL WHERE rule_id=?').run(key);
        audit(db,key,nextVer,'owner','delete','ok');
      }else{
        const enable=name==='enable';
        const perms='permissions' in input?input.permissions:undefined;
        if(perms!==undefined&&!local)throw new ScheduleError(403,'LOCAL_ONLY');
        if(perms!==undefined&&(isNonCalendar(rule.trigger)||hasSteps(db,key)))throw new ScheduleError(400,'INVALID_RULE');
        const hasGrant=!!db.prepare('SELECT 1 FROM automation_agent_grants WHERE rule_id=? AND revoked IS NULL').get(key);
        if(perms!==undefined&&(perms.length>0||!hasGrant)&&(!local||!confirmed))throw new ScheduleError(403,'CONFIRM_TARGET');
        if(enable&&!local&&(!rule.approved||isNonCalendar(rule.trigger)||privateRule(db,key)||grantFor(db,key)||hasSteps(db,key)))throw new ScheduleError(403,'LOCAL_ONLY');
        if(enable&&rule.state==='active'||!enable&&rule.state!=='active')throw new ScheduleError(409,'INVALID_STATE');
        if(enable&&rule.trigger.type==='event'){
          if(!isSourceEnabled(db,rule.trigger.source))throw new ScheduleError(409,'SOURCE_DISABLED');
          if(!isTriggerAuthorized(db,rule.trigger))throw new ScheduleError(409,'REPO_NOT_ALLOWED');
        }
        if(enable&&rule.trigger.type==='condition'&&!isSourceEnabled(db,rule.trigger.source))throw new ScheduleError(409,'SOURCE_DISABLED');
        if(enable&&hasSafetyHold(db,key))throw new ScheduleError(409,'SAFETY_HOLD');
        if(enable){approveTarget(db,rule,local&&confirmed);approveSteps(db,rule,local&&confirmed)}
        const next=enable?nextTime(rule,now):null;
        if(enable&&(isNonCalendar(rule.trigger)?exhausted(rule,now):(!next||exhausted(rule,next))))throw new ScheduleError(409,'NO_FUTURE_OCCURRENCE');
        if(enable&&rule.trigger.type==='condition')armConditionRule(db,key,rule.trigger,now,preVerifiedFile);
        db.prepare('UPDATE automation_rules SET state=?,version=version+1,modified=?,next_at=?,deferred=0,approved=1 WHERE id=?')
          .run(enable?'active':'paused',now,next,key);
        if(enable){
          armRule(db,key);
          if(isNonCalendar(rule.trigger))armEventRule(db,key,rule.trigger.source);
          if(!syncGrantOnEnable(db,rule,grantFor(db,key),rule.version+1,perms,now))
            audit(db,key,rule.version+1,'owner','enable','ok');
        }else{
          if(rule.trigger.type==='condition')pauseConditionRule(db,key,now);
          db.prepare("UPDATE automation_runs SET state='cancelled',reason='paused',completed_at=? WHERE rule_id=? AND state='queued'")
            .run(now,key);
          db.prepare('UPDATE automation_targets SET approved=? WHERE rule_id=? AND approved=? AND revoked IS NULL')
            .run(rule.version+1,key,rule.version);
          advanceStepGrants(db,key,rule.version,rule.version+1);
          advanceAgentGrant(db,key,rule.version,rule.version+1);
          audit(db,key,rule.version+1,'owner','pause','ok');
        }
      }
    }else throw new ScheduleError(400,'INVALID_OPERATION');
    const result=name==='delete'?{id:key,deleted:true}:run?{run}:findRule(db,key);
    db.prepare('INSERT INTO automation_replays VALUES(?,?,?,?,?,?)').run(op,digest,key,name,now,JSON.stringify(result));
    if(mayDispatch&&!available())throw new ScheduleError(409,'MAINTENANCE');
    invalidate(db);
    return result;
  });
}
