import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {ClockError,nextOccurrences,previewCalendar} from './calendar.js';
import {armRule} from './control.js';
import {ScheduleError} from './errors.js';
import {coordinating} from './wake.js';
import {advanceAgentGrant,audit,contentEpoch,hasSafetyHold,revokeAgentGrant,setContentEpoch,type AgentPermission} from './grants.js';
import {approveTarget,grantFor,setTarget} from './private.js';
import {scheduleInputSchema} from './schema.js';
import {findRule,installScheduler,invalidate,transaction,type Rule} from './store.js';

export type AgentBinding={
  actor:string;connection?:string;generation?:number;taskId?:string;avatarTaskId?:string;
  receiver?:{task?:string;chat?:unknown};
};

const hasTable=(db:DatabaseSync,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);

function verifyIdentity(db:DatabaseSync,binding:AgentBinding,roomId?:string){
  if(!binding||typeof binding.actor!=='string'||!binding.actor||typeof binding.connection!=='string'||!binding.connection||
    typeof binding.generation!=='number'||!Number.isInteger(binding.generation)||binding.taskId||binding.avatarTaskId||binding.receiver?.chat||binding.receiver?.task)
    throw new ScheduleError(403,'NOT_ALLOWED');
  if(!hasTable(db,'work_connections')||!hasTable(db,'work_identity'))throw new ScheduleError(403,'NOT_ALLOWED');
  if(hasTable(db,'task_children')&&hasTable(db,'tasks')&&db.prepare(`SELECT 1 FROM task_children c JOIN tasks t ON t.id=c.child
    WHERE t.agent_id=? AND t.status IN ('queued','running','waiting')`).get(binding.actor))
    throw new ScheduleError(403,'NOT_ALLOWED');
  const silentCheck=hasTable(db,'work_silent')?"AND NOT EXISTS(SELECT 1 FROM work_silent WHERE actor=c.actor AND room='')":'';
  const live=db.prepare(`SELECT c.id connection,i.generation FROM work_connections c
    JOIN work_identity i USING(id) JOIN agents a ON a.id=c.actor
    WHERE c.actor=? AND c.id=? AND i.generation=?
      AND c.paired_at IS NOT NULL AND c.proof IS NOT NULL AND a.secret IS NOT NULL
      AND NOT a.archived AND a.scope IS NULL AND a.id NOT IN ('user','codex')
      AND NOT EXISTS(SELECT 1 FROM work_claims WHERE id=c.id) ${silentCheck}`)
    .get(binding.actor,binding.connection,binding.generation);
  if(!live)throw new ScheduleError(403,'NOT_ALLOWED');
  if(roomId!==undefined){
    const roomMute=hasTable(db,'work_silent')?"AND NOT EXISTS(SELECT 1 FROM work_silent s WHERE s.actor=? AND s.room IN ('',r.id))":'';
    const args:Array<string|number>=[roomId,[binding.actor,'user'].sort().join(':'),binding.actor];
    if(roomMute)args.push(binding.actor);
    const dm=db.prepare(`SELECT r.id FROM rooms r
      WHERE r.id=? AND NOT r.archived AND r.kind='dm' AND r.dm=?
        AND (SELECT count(*) FROM members WHERE room=r.id)=2
        AND (SELECT count(*) FROM members WHERE room=r.id AND actor IN ('user',?))=2 ${roomMute}`).get(...args);
    if(!dm)throw new ScheduleError(403,'INVALID_ROOM');
  }
  return {actor:binding.actor,connection:binding.connection,generation:binding.generation};
}

type GrantRow={rule_id:string;actor:string;room:string;connection:string;generation:number;version:number;permissions:string;created_by:string;approved_at:number|null;revoked:number|null};

function loadGrant(db:DatabaseSync,id:{actor:string;connection:string;generation:number},ruleId:string,roomId?:string){
  const rule=findRule(db,ruleId);
  const g=db.prepare('SELECT * FROM automation_agent_grants WHERE rule_id=?').get(ruleId) as GrantRow|undefined;
  if(!g||g.revoked||g.actor!==id.actor||g.connection!==id.connection||g.generation!==id.generation||
    g.version!==rule.version||rule.trigger.type==='event'||rule.trigger.type==='condition'||(roomId!==undefined&&g.room!==roomId))
    throw new ScheduleError(404,'NOT_FOUND');
  return {rule,grant:g,permissions:JSON.parse(g.permissions) as AgentPermission[]};
}

function projectRule(rule:Rule&{target?:{text:string;room:string}},permissions:AgentPermission[],approved:boolean){
  return {
    id:rule.id,version:rule.version,state:rule.state,title:rule.title,
    text:rule.target?.text,trigger:rule.trigger,next_at:rule.next_at,
    used:rule.used,quota:rule.quota,expires:rule.expires,misfire:rule.misfire,
    permissions,approval_required:!approved||rule.state==='draft',
  };
}

function projectRun(row:Record<string,unknown>){
  return {
    id:row.id,version:row.version,kind:row.kind,scheduled_at:row.scheduled_at,queued_at:row.queued_at,
    state:row.state,reason:row.reason,completed_at:row.completed_at,skipped:row.skipped,
    transport:row.transport??null,retrieved_at:row.retrieved_at??null,acknowledged_at:row.acknowledged_at??null,
  };
}

export function schedule(db:DatabaseSync,binding:AgentBinding,raw:unknown){
  installScheduler(db);
  const input=scheduleInputSchema.parse(raw);
  const who=verifyIdentity(db,binding,input.room_id);
  if(input.action==='preview'){
    const out=previewCalendar({trigger:input.trigger,remaining:input.remaining,expires:input.expires,count:input.count});
    if('code' in out){
      if('offsets' in out&&Array.isArray(out.offsets))throw new ClockError(String(out.code),out.offsets);
      throw new ScheduleError(400,String(out.code));
    }
    return out;
  }
  if(input.action==='list'){
    const before=input.before??Number.MAX_SAFE_INTEGER;
    const rows=db.prepare(`SELECT r.rowid cursor,r.*,g.permissions,g.approved_at,t.text target_text,t.room target_room
      FROM automation_rules r JOIN automation_agent_grants g ON g.rule_id=r.id
      JOIN automation_targets t ON t.rule_id=r.id
      WHERE r.state!='deleted' AND json_extract(r.trigger,'$.type') NOT IN ('event','condition') AND g.revoked IS NULL AND g.actor=? AND g.connection=? AND g.generation=?
        AND g.version=r.version AND (? IS NULL OR g.room=?) AND r.rowid<?
      ORDER BY r.rowid DESC LIMIT ?`).all(who.actor,who.connection,who.generation,input.room_id??null,input.room_id??null,before,input.limit+1);
    return {
      rules:rows.slice(0,input.limit).map(row=>{
        const parsed={...row,trigger:JSON.parse(String(row.trigger)),target:{text:String(row.target_text),room:String(row.target_room)}} as unknown as Rule&{target:{text:string;room:string}};
        return projectRule(parsed,JSON.parse(String(row.permissions)),row.approved_at!=null);
      }),
      next:rows.length>input.limit?Number(rows[input.limit-1].cursor):null,
    };
  }
  if(input.action==='get'){
    const {rule,grant,permissions}=loadGrant(db,who,input.rule_id,input.room_id);
    return projectRule(rule as Rule&{target?:{text:string;room:string}},permissions,grant.approved_at!=null);
  }
  if(input.action==='history'){
    loadGrant(db,who,input.rule_id,input.room_id);
    const before=input.before??Number.MAX_SAFE_INTEGER;
    const epoch=contentEpoch(db,input.rule_id);
    const rows=db.prepare(`SELECT r.*,w.state transport,rd.retrieved_at,rd.acknowledged_at
      FROM automation_runs r
      LEFT JOIN automation_origins o ON o.run_id=r.id
      LEFT JOIN work_wake_decisions w ON w.msg=o.msg AND w.actor=o.actor
      LEFT JOIN work_reads rd ON rd.msg=o.msg AND rd.actor=o.actor
      WHERE r.rule_id=? AND r.seq<? AND (o.actor=? OR (o.actor IS NULL AND r.version>=?))
      ORDER BY r.seq DESC LIMIT ?`).all(input.rule_id,before,who.actor,epoch,input.limit+1);
    return {runs:rows.slice(0,input.limit).map(r=>projectRun(r as Record<string,unknown>)),
      next:rows.length>input.limit?Number(rows[input.limit-1].seq):null};
  }

  const op=input.operation_id;
  const digest=createHash('sha256').update(JSON.stringify(['agent',who.actor,who.connection,who.generation,input])).digest('hex');
  try{
  return transaction(db,()=>{
    verifyIdentity(db,binding,input.room_id);
    if(db.prepare('SELECT 1 FROM automation_control_log WHERE op=?').get(op))throw new ScheduleError(409,'OPERATION_CONFLICT');
    const replay=db.prepare('SELECT * FROM automation_replays WHERE op=?').get(op);
    if(replay){
      if(replay.digest!==digest||!replay.result)throw new ScheduleError(409,'OPERATION_CONFLICT');
      if(input.action!=='delete'){
        const ruleId=String(replay.rule_id);
        const g=db.prepare('SELECT * FROM automation_agent_grants WHERE rule_id=?').get(ruleId) as GrantRow|undefined;
        if(!g||g.revoked||g.actor!==who.actor||g.connection!==who.connection||g.generation!==who.generation)
          throw new ScheduleError(403,'NOT_ALLOWED');
        const perms=JSON.parse(g.permissions) as AgentPermission[];
        if((['pause','resume','run','cancel'].includes(input.action)||(input.action==='update'&&g.approved_at!=null))&&
          !perms.includes(input.action as AgentPermission))
          throw new ScheduleError(403,'PERMISSION_DENIED');
      }
      return JSON.parse(String(replay.result));
    }

    const now=Date.now();
    if(input.action==='create'){
      if(!coordinating())throw new ScheduleError(409,'INACTIVE_TARGET');
      const owned=Number(db.prepare(`SELECT count(*) n FROM automation_agent_grants g
        JOIN automation_rules r ON r.id=g.rule_id
        WHERE g.actor=? AND g.revoked IS NULL AND r.state!='deleted'`).get(who.actor)!.n);
      if(owned>=50)throw new ScheduleError(429,'LIMIT_REACHED');
      if(input.expires>now+30*86400000)throw new ScheduleError(400,'MISSING_BUDGET');
      const next=nextOccurrences(input.trigger,now).occurrences[0];
      if(!next||next.at>=input.expires)throw new ScheduleError(400,'NO_FUTURE_OCCURRENCE');
      const key=randomUUID();
      db.prepare(`INSERT INTO automation_rules(id,version,state,title,trigger,created,modified,quota,expires,misfire,tz)
        VALUES(?,1,'draft',?,?,?,?,?,?,?,?)`)
        .run(key,input.title,JSON.stringify(input.trigger),now,now,input.limit,input.expires,input.misfire,process.versions.tz??'');
      setContentEpoch(db,key,1);
      setTarget(db,key,{actor:who.actor,room:input.room_id,text:input.text},true);
      db.prepare(`INSERT INTO automation_agent_grants(rule_id,actor,room,connection,generation,version,permissions,created_by,approved_at,revoked)
        VALUES(?,?,?,?,?,?,?,'agent',NULL,NULL)`).run(key,who.actor,input.room_id,who.connection,who.generation,1,'[]');
      audit(db,key,1,'agent','create','ok');
      const result=projectRule(findRule(db,key) as Rule&{target?:{text:string;room:string}},[],false);
      db.prepare('INSERT INTO automation_replays VALUES(?,?,?,?,?,?)').run(op,digest,key,'agent:create',now,JSON.stringify(result));
      invalidate(db);
      return result;
    }

    const {rule,grant,permissions}=loadGrant(db,who,input.rule_id,input.room_id);
    if(rule.version!==input.expected_version)throw new ScheduleError(409,'VERSION_CONFLICT');
    if(!permissions.includes(input.action))throw new ScheduleError(403,'PERMISSION_DENIED');
    const key=rule.id;
    let result:Record<string,unknown>;

    if(input.action==='update'){
      if(!coordinating())throw new ScheduleError(409,'INACTIVE_TARGET');
      if(rule.state==='active')throw new ScheduleError(409,'MUST_PAUSE_FIRST');
      if(input.expires>now+30*86400000)throw new ScheduleError(400,'MISSING_BUDGET');
      if(db.prepare("SELECT 1 FROM automation_runs WHERE rule_id=? AND state IN ('queued','dispatched')").get(key))
        throw new ScheduleError(409,'IN_PROGRESS');
      const next=nextOccurrences(input.trigger,Math.max(now,rule.watermark??0)).occurrences[0];
      if(!next||next.at>=input.expires)throw new ScheduleError(400,'NO_FUTURE_OCCURRENCE');
      if(db.prepare("SELECT 1 FROM automation_runs WHERE rule_id=? AND occurrence_key IN ('once','recover:once')").get(key))
        throw new ScheduleError(409,'ONCE_CONSUMED');
      if(input.limit<=rule.used)throw new ScheduleError(400,'MISSING_BUDGET');
      const nextVer=rule.version+1;
      db.prepare(`UPDATE automation_rules SET version=?,state='draft',deferred=0,approved=0,title=?,trigger=?,
        next_at=NULL,modified=?,quota=?,expires=?,misfire=?,tz=? WHERE id=?`)
        .run(nextVer,input.title,JSON.stringify(input.trigger),now,input.limit,input.expires,input.misfire,process.versions.tz??'',key);
      setContentEpoch(db,key,nextVer);
      db.prepare('UPDATE automation_replays SET result=NULL WHERE rule_id=?').run(key);
      setTarget(db,key,{actor:who.actor,room:grant.room,text:input.text},true);
      db.prepare("UPDATE automation_agent_grants SET version=?,permissions='[]',created_by='agent',approved_at=NULL,revoked=NULL WHERE rule_id=?")
        .run(nextVer,key);
      audit(db,key,nextVer,'agent','update','ok');
      result=projectRule(findRule(db,key) as Rule&{target?:{text:string;room:string}},[],false);
    }else if(input.action==='pause'){
      if(rule.state!=='active')throw new ScheduleError(409,'INVALID_STATE');
      const nextVer=rule.version+1;
      db.prepare("UPDATE automation_rules SET state='paused',version=?,modified=?,next_at=NULL,deferred=0 WHERE id=?")
        .run(nextVer,now,key);
      db.prepare("UPDATE automation_runs SET state='cancelled',reason='paused',completed_at=? WHERE rule_id=? AND state='queued'")
        .run(now,key);
      db.prepare('UPDATE automation_targets SET approved=? WHERE rule_id=? AND approved=? AND revoked IS NULL')
        .run(nextVer,key,rule.version);
      advanceAgentGrant(db,key,rule.version,nextVer);
      audit(db,key,nextVer,'agent','pause','ok');
      result=projectRule(findRule(db,key) as Rule&{target?:{text:string;room:string}},permissions,true);
    }else if(input.action==='resume'){
      if(!coordinating())throw new ScheduleError(409,'INACTIVE_TARGET');
      if(rule.trigger.type==='event'||rule.trigger.type==='condition')throw new ScheduleError(403,'NOT_ALLOWED');
      if(rule.state!=='paused'||!rule.approved)throw new ScheduleError(409,'INVALID_STATE');
      if(hasSafetyHold(db,key))throw new ScheduleError(409,'SAFETY_HOLD');
      const t=grantFor(db,key);
      if(!t||t.approved!==rule.version)throw new ScheduleError(403,'NOT_APPROVED');
      approveTarget(db,rule,false);
      const next=nextOccurrences(rule.trigger,Math.max(now,rule.watermark??0)).occurrences[0]?.at??null;
      if(!next||(rule.quota!==null&&rule.used>=rule.quota)||(rule.expires!==null&&next>=rule.expires))
        throw new ScheduleError(409,'NO_FUTURE_OCCURRENCE');
      const nextVer=rule.version+1;
      db.prepare("UPDATE automation_rules SET state='active',version=?,modified=?,next_at=?,deferred=0 WHERE id=?")
        .run(nextVer,now,next,key);
      armRule(db,key);
      advanceAgentGrant(db,key,rule.version,nextVer);
      audit(db,key,nextVer,'agent','resume','ok');
      result=projectRule(findRule(db,key) as Rule&{target?:{text:string;room:string}},permissions,true);
    }else if(input.action==='run'){
      if(!coordinating())throw new ScheduleError(409,'INACTIVE_TARGET');
      verifyIdentity(db,binding,grant.room);
      if(!rule.approved||rule.state!=='active')throw new ScheduleError(409,'NOT_ACTIVE');
      if(db.prepare('SELECT paused FROM automation_control WHERE id=1').get()?.paused)throw new ScheduleError(409,'PAUSED');
      if(hasSafetyHold(db,key))throw new ScheduleError(409,'SAFETY_HOLD');
      const queuedCount=Number(db.prepare("SELECT count(*) n FROM automation_runs WHERE rule_id=? AND state='queued'").get(key)!.n);
      if((rule.quota!==null&&rule.used+queuedCount>=rule.quota)||(rule.expires!==null&&now>=rule.expires))
        throw new ScheduleError(429,'LIMIT_REACHED');
      const t=grantFor(db,key);
      if(!t||t.approved!==rule.version)throw new ScheduleError(403,'NOT_APPROVED');
      const runId=randomUUID();
      const row=db.prepare(`INSERT INTO automation_runs
        (id,rule_id,version,occurrence_key,kind,scheduled_at,queued_at,state,reason,completed_at,skipped)
        VALUES(?,?,?,?,'manual',?,?,'queued',NULL,NULL,0) RETURNING *`)
        .get(runId,key,rule.version,'agent:'+op,now,now)!;
      audit(db,key,rule.version,'agent','run','queued');
      result=projectRun(row as Record<string,unknown>);
    }else if(input.action==='cancel'){
      const row=db.prepare(`UPDATE automation_runs SET state='cancelled',reason='stopped',completed_at=?
        WHERE id=? AND rule_id=? AND state IN ('queued','dispatched') RETURNING *`).get(now,input.run_id,key);
      if(!row)throw new ScheduleError(409,'NOT_RUNNING');
      audit(db,key,rule.version,'agent','cancel','ok');
      result={run:projectRun(row as Record<string,unknown>)};
    }else{
      const nextVer=rule.version+1;
      db.prepare('UPDATE automation_targets SET revoked=1 WHERE rule_id=?').run(key);
      db.prepare('DELETE FROM automation_targets WHERE rule_id=?').run(key);
      db.prepare('DELETE FROM automation_armed WHERE rule_id=?').run(key);
      db.prepare('DELETE FROM automation_rule_epochs WHERE rule_id=?').run(key);
      revokeAgentGrant(db,key,true);
      db.prepare("UPDATE automation_rules SET version=?,state='deleted',approved=0,title='',trigger='{}',next_at=NULL WHERE id=?").run(nextVer,key);
      db.prepare('UPDATE automation_replays SET result=NULL WHERE rule_id=?').run(key);
      audit(db,key,nextVer,'agent','delete','ok');
      result={id:key,deleted:true};
    }
    db.prepare('INSERT INTO automation_replays VALUES(?,?,?,?,?,?)').run(op,digest,key,'agent:'+input.action,now,JSON.stringify(result));
    invalidate(db);
    return result;
  });
  }catch(err){
    if(err instanceof ScheduleError&&err.code==='PERMISSION_DENIED'&&'rule_id' in input){
      try{audit(db,input.rule_id,'expected_version' in input?input.expected_version:null,'agent',input.action,'denied','permission')}catch{/* best-effort */}
    }
    throw err;
  }
}
