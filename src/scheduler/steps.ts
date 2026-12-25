import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {install} from '../work-events-monitor.js';
import {allowsDepth,enqueue} from '../work-sharing.js';
import {ScheduleError} from './errors.js';
import {audit,hasSafetyHold} from './grants.js';
import {current,hasConcurrencyConflict,reachable} from './private.js';
import {
  buildStepCancelTrigger,sanitizeHandoffSummary,stepHooksSql,stepPurposeSchema,stepReplyTrigger,
  stepSpecSchema,stepsSpecSchema,stepTablesSql,validateStepGraph,type StepPurpose,type StepSpec,
} from './step-spec.js';
import type {Rule} from './store.js';
import {coordinating} from './wake.js';

export {sanitizeHandoffSummary,stepPurposeSchema,stepSpecSchema,stepsSpecSchema,type StepPurpose,type StepSpec};

const installed=new WeakSet<DatabaseSync>();
const cancelUpgraded=new WeakSet<DatabaseSync>();
const hasTable=(db:DatabaseSync,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);

export function roomMemberDigest(db:DatabaseSync,roomId:string){
  const rows=db.prepare('SELECT actor FROM members WHERE room=? ORDER BY actor').all(roomId) as Array<{actor:string}>;
  return createHash('sha256').update(JSON.stringify(rows.map(r=>r.actor))).digest('hex');
}

function needsStepCancelUpgrade(db:DatabaseSync){
  if(!hasTable(db,'messages')||!hasTable(db,'delivery'))return false;
  const sql=String(db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='automation_step_run_cancel'").get()?.sql??'');
  if(!sql||!sql.includes("'held'"))return true;
  if(hasTable(db,'work_notifications')&&!sql.includes('work_notifications'))return true;
  if(hasTable(db,'work_recovery')&&!sql.includes('work_recovery'))return true;
  return false;
}

export function ensureStepCancelTrigger(db:DatabaseSync){
  if(cancelUpgraded.has(db))return;
  if(needsStepCancelUpgrade(db)){
    const apply=()=>{
      if(needsStepCancelUpgrade(db))
        db.exec(buildStepCancelTrigger(hasTable(db,'work_notifications'),hasTable(db,'work_recovery')));
    };
    if(db.isTransaction)apply();
    else{db.exec('BEGIN IMMEDIATE');try{apply();db.exec('COMMIT')}finally{if(db.isTransaction)db.exec('ROLLBACK')}}
  }
  if(!db.isTransaction&&hasTable(db,'work_recovery')&&hasTable(db,'work_notifications'))cancelUpgraded.add(db);
}

function needsStepReplyUpgrade(db:DatabaseSync){
  if(!hasTable(db,'messages')||!hasTable(db,'work_connections')||!hasTable(db,'work_identity'))return false;
  const sql=String(db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='automation_step_reply'").get()?.sql??'');
  return !sql||!sql.includes("SET state='completed'");
}

function installStepHooks(db:DatabaseSync){
  if(needsStepReplyUpgrade(db)){
    const apply=()=>{if(needsStepReplyUpgrade(db))db.exec(stepReplyTrigger)};
    if(db.isTransaction)apply();
    else{db.exec('BEGIN IMMEDIATE');try{apply();db.exec('COMMIT')}finally{if(db.isTransaction)db.exec('ROLLBACK')}}
  }
  ensureStepCancelTrigger(db);
  db.exec(stepHooksSql);
}

export function installSteps(db:DatabaseSync){
  if(installed.has(db)){ensureStepCancelTrigger(db);return}
  db.exec(stepTablesSql);
  if(hasTable(db,'messages')&&hasTable(db,'rooms')&&hasTable(db,'members')&&hasTable(db,'work_connections')&&hasTable(db,'work_identity')){
    installStepHooks(db);
  }
  if(!db.isTransaction)installed.add(db);
}

function validSummaryRoom(db:DatabaseSync,roomId:string){
  const room=db.prepare("SELECT id,kind FROM rooms WHERE id=? AND NOT archived AND kind IN ('group','dm')").get(roomId);
  if(!room)return false;
  return !!db.prepare("SELECT 1 FROM members WHERE room=? AND actor='user'").get(roomId);
}

export function hasSteps(db:DatabaseSync,ruleId:string){
  if(!hasTable(db,'automation_rule_steps'))return false;
  return !!db.prepare('SELECT 1 FROM automation_rule_steps WHERE rule_id=? LIMIT 1').get(ruleId);
}

export function publicSteps(db:DatabaseSync,ruleId:string){
  if(!hasTable(db,'automation_rule_steps'))return {};
  const rows=db.prepare('SELECT step_key,depends_on,purpose,actor,room,text,max_summary_chars FROM automation_rule_steps WHERE rule_id=? ORDER BY ord').all(ruleId);
  if(!rows.length)return {};
  return {steps:rows.map(r=>({
    step_key:String(r.step_key),...(r.depends_on!=null&&{depends_on:String(r.depends_on)}),
    purpose:String(r.purpose),...(r.actor!=null&&{actor:String(r.actor)}),
    room:String(r.room),text:String(r.text),max_summary_chars:Number(r.max_summary_chars),
  }))};
}

export function listRunSteps(db:DatabaseSync,runId:string){
  if(!hasTable(db,'automation_steps'))return [];
  const joins=hasTable(db,'work_wake_decisions')&&hasTable(db,'work_reads')
    ?'LEFT JOIN work_wake_decisions w ON w.msg=o.msg AND w.actor=o.actor LEFT JOIN work_reads rd ON rd.msg=o.msg AND rd.actor=o.actor'
    :'';
  const extra=joins?',w.state transport,w.route,rd.retrieved_at,rd.acknowledged_at':'';
  return db.prepare(`SELECT s.step_key,s.depends_on,s.purpose,s.actor,s.room,s.state,s.reason,
    s.deadline,s.result_ref,s.fence,s.attempt,s.updated,o.msg message_id,o.reply_id${extra}
    FROM automation_steps s LEFT JOIN automation_step_origins o ON o.run_id=s.run_id AND o.step_key=s.step_key AND o.purpose=s.purpose
    ${joins} WHERE s.run_id=? ORDER BY s.ord`).all(runId);
}

export function attachRunSteps(db:DatabaseSync,run:Record<string,unknown>|undefined){
  if(!run||!hasTable(db,'automation_steps'))return run;
  const steps=listRunSteps(db,String(run.id));
  if(!steps.length)return run;
  const latest=[...steps].reverse().find(s=>s.message_id!=null);
  return {
    ...run,
    ...(latest&&run.message_id==null&&{
      message_id:latest.message_id,room_id:latest.room,reply_id:latest.reply_id??null,
      transport:latest.transport??run.transport??null,route:latest.route??run.route??null,
      retrieved_at:latest.retrieved_at??run.retrieved_at??null,acknowledged_at:latest.acknowledged_at??run.acknowledged_at??null,
    }),
    steps,
  };
}

export function setSteps(db:DatabaseSync,ruleId:string,steps:StepSpec[]|undefined,local:boolean){
  installSteps(db);
  if(!local&&(steps||hasSteps(db,ruleId)))throw new ScheduleError(403,'LOCAL_ONLY');
  if(!steps){
    if(hasSteps(db,ruleId))db.prepare('INSERT OR IGNORE INTO automation_private VALUES(?)').run(ruleId);
    db.prepare('DELETE FROM automation_rule_steps WHERE rule_id=?').run(ruleId);
    return;
  }
  if(!coordinating())throw new ScheduleError(400,'INACTIVE_TARGET');
  validateStepGraph(steps);
  install(db);
  installStepHooks(db);
  const ordered:StepSpec[]=[];
  const done=new Set<string>();
  while(ordered.length<steps.length){
    const next=steps.filter(s=>!done.has(s.step_key)&&(!s.depends_on||done.has(s.depends_on)));
    if(!next.length)throw new ScheduleError(400,'STEP_CYCLE');
    for(const s of next){ordered.push(s);done.add(s.step_key)}
  }
  db.prepare('DELETE FROM automation_rule_steps WHERE rule_id=?').run(ruleId);
  const ins=db.prepare(`INSERT INTO automation_rule_steps
    (rule_id,ord,step_key,depends_on,purpose,actor,room,text,max_summary_chars,connection,generation,member_digest)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
  for(let i=0;i<ordered.length;i++){
    const s=ordered[i];
    if(s.purpose==='summary'){
      if(!validSummaryRoom(db,s.room))throw new ScheduleError(400,'INACTIVE_TARGET');
      ins.run(ruleId,i,s.step_key,s.depends_on??null,s.purpose,null,s.room,s.text,s.max_summary_chars,null,null,roomMemberDigest(db,s.room));
    }else{
      const pair=current(db,{actor:s.actor!,room:s.room});
      if(!pair)throw new ScheduleError(400,'INACTIVE_TARGET');
      ins.run(ruleId,i,s.step_key,s.depends_on??null,s.purpose,s.actor!,s.room,s.text,s.max_summary_chars,pair.connection,pair.generation,roomMemberDigest(db,s.room));
    }
  }
  db.prepare('INSERT OR IGNORE INTO automation_private VALUES(?)').run(ruleId);
}

type RuleStepRow={
  rule_id:string;ord:number;step_key:string;depends_on:string|null;purpose:StepPurpose;actor:string|null;
  room:string;text:string;max_summary_chars:number;connection:string|null;generation:number|null;
  member_digest:string;approved:number|null;revoked:number|null;
};

export function approveSteps(db:DatabaseSync,rule:Rule,confirmed:boolean){
  if(!hasSteps(db,rule.id))return;
  if(!coordinating())throw new ScheduleError(409,'INACTIVE_TARGET');
  const rows=db.prepare('SELECT * FROM automation_rule_steps WHERE rule_id=? ORDER BY ord').all(rule.id) as RuleStepRow[];
  const needsConfirm=rows.some(r=>r.approved==null||r.revoked!=null);
  if(needsConfirm&&!confirmed)throw new ScheduleError(403,'CONFIRM_TARGET');
  const now=Date.now();
  const upd=db.prepare('UPDATE automation_rule_steps SET connection=?,generation=?,member_digest=?,approved=?,revoked=NULL WHERE rule_id=? AND step_key=?');
  for(const r of rows){
    const digest=roomMemberDigest(db,r.room);
    if(r.purpose==='summary'){
      if(!validSummaryRoom(db,r.room))throw new ScheduleError(409,'INACTIVE_TARGET');
      if(digest!==r.member_digest&&!confirmed)throw new ScheduleError(403,'CONFIRM_TARGET');
      upd.run(null,null,digest,rule.version+1,rule.id,r.step_key);
    }else{
      const pair=current(db,{actor:r.actor!,room:r.room});
      if(!pair)throw new ScheduleError(409,'INACTIVE_TARGET');
      const idObj={actor:r.actor!,room:r.room,connection:String(pair.connection),generation:Number(pair.generation)};
      if(!reachable(db,idObj,now))throw new ScheduleError(409,'INACTIVE_TARGET');
      if((r.connection!==idObj.connection||r.generation!==idObj.generation||digest!==r.member_digest)&&!confirmed)
        throw new ScheduleError(403,'CONFIRM_TARGET');
      upd.run(idObj.connection,idObj.generation,digest,rule.version+1,rule.id,r.step_key);
    }
  }
}

export function advanceStepGrants(db:DatabaseSync,ruleId:string,fromVer:number,toVer:number){
  if(!hasTable(db,'automation_rule_steps'))return;
  db.prepare('UPDATE automation_rule_steps SET approved=? WHERE rule_id=? AND approved=? AND revoked IS NULL')
    .run(toVer,ruleId,fromVer);
}

export function deleteRuleSteps(db:DatabaseSync,ruleId:string){
  if(!hasTable(db,'automation_rule_steps'))return;
  db.prepare('UPDATE automation_rule_steps SET revoked=1 WHERE rule_id=?').run(ruleId);
  db.prepare('DELETE FROM automation_rule_steps WHERE rule_id=?').run(ruleId);
}

function stepLive(db:DatabaseSync,rs:RuleStepRow,ruleVer:number,now:number){
  if(rs.revoked!=null||rs.approved!==ruleVer)return {ok:false as const,reason:'identity'};
  if(roomMemberDigest(db,rs.room)!==rs.member_digest)return {ok:false as const,reason:'member_changed'};
  if(rs.purpose==='summary')return validSummaryRoom(db,rs.room)?{ok:true as const}:{ok:false as const,reason:'identity'};
  const pair=current(db,{actor:rs.actor!,room:rs.room});
  if(!pair||String(pair.connection)!==rs.connection||Number(pair.generation)!==rs.generation)return {ok:false as const,reason:'identity'};
  if(!reachable(db,{actor:rs.actor!,room:rs.room,connection:rs.connection!,generation:rs.generation!},now))
    return {ok:false as const,reason:'receiver'};
  return {ok:true as const};
}

function dispatchSingleStep(db:DatabaseSync,rule:Rule,runId:string,rs:RuleStepRow,handoffText:string|null,now:number,external:boolean,ownerEpoch:number){
  if(!external)return {ok:false as const,reason:'isolated'};
  if(hasSafetyHold(db,rule.id))return {ok:false as const,reason:'safety_hold'};
  if(rule.expires!==null&&now>=rule.expires)return {ok:false as const,reason:'expired'};
  const check=stepLive(db,rs,rule.version,now);
  if(!check.ok)return check;
  const depth=Number(db.prepare("SELECT depth FROM messages WHERE room_id=? AND kind='message' ORDER BY id DESC LIMIT 1").get(rs.room)?.depth??0)+1;
  if(!allowsDepth(db,depth))return {ok:false as const,reason:'chain'};
  const curStep=db.prepare('SELECT fence,attempt FROM automation_steps WHERE run_id=? AND step_key=?').get(runId,rs.step_key) as {fence:number;attempt:number};
  const nextFence=Number(curStep.fence)+1;
  const lease=randomUUID();
  const payloadText=handoffText?`${rs.text}\n\n${handoffText}`:rs.text;
  if(rs.purpose==='summary'){
    const msgId=Number(db.prepare(`INSERT INTO messages(room_id,sender_id,text,kind,mentions,created_at,state,depth)
      VALUES(?,'automation',?,'message','[]',?,'stored',?)`).run(rs.room,payloadText,now,depth).lastInsertRowid);
    db.prepare('INSERT INTO automation_step_origins(msg,run_id,step_key,purpose,actor,room,fence) VALUES(?,?,?,?,NULL,?,?)')
      .run(msgId,runId,rs.step_key,'summary',rs.room,nextFence);
    db.prepare("INSERT INTO delivery VALUES(?,?,'stored')").run(msgId,'user');
    db.prepare(`UPDATE automation_steps SET state='succeeded',owner_epoch=?,result_ref=?,result_summary=?,lease_id=?,fence=?,attempt=?,updated=?
      WHERE run_id=? AND step_key=?`)
      .run(ownerEpoch,'msg:'+msgId,handoffText??rs.text,lease,nextFence,Number(curStep.attempt)+1,now,runId,rs.step_key);
    return {ok:true as const,completed:true};
  }
  if(hasConcurrencyConflict(db,rs.actor!))return {ok:false as const,reason:'busy'};
  const deadline=Math.min(now+900000,rule.expires!);
  const msgId=Number(db.prepare(`INSERT INTO messages(room_id,sender_id,text,kind,mentions,created_at,state,depth)
    VALUES(?,'automation',?,'message',?,?,'stored',?)`).run(rs.room,payloadText,JSON.stringify([rs.actor!]),now,depth).lastInsertRowid);
  db.prepare('INSERT INTO automation_step_origins(msg,run_id,step_key,purpose,actor,room,fence) VALUES(?,?,?,?,?,?,?)')
    .run(msgId,runId,rs.step_key,rs.purpose,rs.actor!,rs.room,nextFence);
  db.prepare('INSERT INTO work_scheduled_mail VALUES(?,?,?,?,?)')
    .run(msgId,rs.actor!,rs.connection!,rs.generation!,deadline);
  db.prepare("INSERT INTO delivery VALUES(?,?,'stored')").run(msgId,rs.actor!);
  if(hasTable(db,'work_mail_pending'))db.prepare('DELETE FROM work_mail_pending WHERE msg=? AND actor=?').run(msgId,rs.actor!);
  enqueue(db,msgId,[rs.actor!]);
  db.prepare(`UPDATE automation_steps SET state='dispatched',owner_epoch=?,deadline=?,lease_id=?,fence=?,attempt=?,updated=?
    WHERE run_id=? AND step_key=?`)
    .run(ownerEpoch,deadline,lease,nextFence,Number(curStep.attempt)+1,now,runId,rs.step_key);
  return {ok:true as const,completed:false};
}

export function dispatchChainRun(db:DatabaseSync,rule:Rule,runId:string,now:number,external:boolean){
  ensureStepCancelTrigger(db);
  const hold=(reason:string)=>{
    db.prepare("UPDATE automation_runs SET state='held',reason=?,completed_at=? WHERE id=?").run(reason,now,runId);
    return false;
  };
  if(!external)return hold('isolated');
  if(!coordinating())return hold('identity');
  if(hasSafetyHold(db,rule.id))return hold('safety_hold');
  if(db.prepare("SELECT 1 FROM automation_runs WHERE rule_id=? AND state='dispatched'").get(rule.id))return hold('overlap');
  const specs=db.prepare('SELECT * FROM automation_rule_steps WHERE rule_id=? ORDER BY ord').all(rule.id) as RuleStepRow[];
  if(!specs.length)return hold('identity');
  for(const rs of specs){
    const chk=stepLive(db,rs,rule.version,now);
    if(!chk.ok)return hold(chk.reason);
  }
  const epoch=Number(db.prepare('SELECT epoch FROM automation_control WHERE id=1').get()?.epoch??0);
  const ins=db.prepare(`INSERT INTO automation_steps
    (run_id,ord,step_key,depends_on,purpose,actor,room,owner_epoch,state,fence,attempt,updated)
    VALUES(?,?,?,?,?,?,?,?,'pending',0,0,?)`);
  for(const rs of specs)ins.run(runId,rs.ord,rs.step_key,rs.depends_on,rs.purpose,rs.actor,rs.room,epoch,now);
  db.prepare("UPDATE automation_runs SET state='dispatched',completed_at=NULL WHERE id=?").run(runId);
  const first=dispatchSingleStep(db,rule,runId,specs[0],null,now,external,epoch);
  if(!first.ok){
    db.prepare("UPDATE automation_steps SET state='cancelled',reason=?,updated=? WHERE run_id=?").run(first.reason,now,runId);
    return hold(first.reason);
  }
  if(first.completed&&specs.length===1){
    db.prepare("UPDATE automation_runs SET state='completed',completed_at=? WHERE id=?").run(now,runId);
  }
  return true;
}

export function nextStepDueAt(db:DatabaseSync,external=true):number|undefined{
  if(!hasTable(db,'automation_steps'))return undefined;
  let earliest:number|undefined;
  const dl=db.prepare("SELECT min(deadline) d FROM automation_steps WHERE state='dispatched' AND deadline IS NOT NULL").get();
  if(dl?.d!=null)earliest=Number(dl.d);
  if(db.prepare(`SELECT 1 FROM automation_runs r WHERE r.state='dispatched'
    AND EXISTS(SELECT 1 FROM automation_steps s WHERE s.run_id=r.id)
    AND NOT EXISTS(SELECT 1 FROM automation_steps s WHERE s.run_id=r.id AND s.state!='succeeded') LIMIT 1`).get())return 0;
  if(hasTable(db,'work_wake_decisions')&&db.prepare(`SELECT 1 FROM automation_steps s
    JOIN automation_step_origins o ON o.run_id=s.run_id AND o.step_key=s.step_key AND o.fence=s.fence
    JOIN work_wake_decisions w ON w.msg=o.msg AND w.actor=o.actor
    WHERE s.state='dispatched' AND w.state IN ('refused','stopped','unknown') LIMIT 1`).get())return 0;
  const paused=hasTable(db,'automation_control')&&!!db.prepare('SELECT paused FROM automation_control WHERE id=1').get()?.paused;
  if(!paused&&external&&db.prepare(`SELECT 1 FROM automation_steps s JOIN automation_runs r ON r.id=s.run_id
    WHERE r.state='dispatched' AND s.state='pending'
      AND (s.depends_on IS NULL OR EXISTS(SELECT 1 FROM automation_steps p WHERE p.run_id=s.run_id AND p.step_key=s.depends_on AND p.state='succeeded'))
    LIMIT 1`).get())return 0;
  return earliest;
}

function failChainRun(db:DatabaseSync,runId:string,stepKey:string,stepState:'timed_out'|'failed'|'unknown'|'held',reason:string,now:number){
  db.prepare('UPDATE automation_steps SET state=?,reason=?,updated=? WHERE run_id=? AND step_key=?')
    .run(stepState,reason,now,runId,stepKey);
  db.prepare("UPDATE automation_steps SET state='cancelled',reason=?,updated=? WHERE run_id=? AND step_key!=? AND state IN ('pending','dispatched')")
    .run('upstream_'+stepState,now,runId,stepKey);
  db.prepare("UPDATE automation_runs SET state=?,reason=?,completed_at=? WHERE id=? AND state='dispatched'")
    .run(stepState,reason,now,runId);
}

export function advanceChainSteps(db:DatabaseSync,now:number,paused:boolean,external:boolean){
  if(!hasTable(db,'automation_steps'))return 0;
  let changed=0;
  const epoch=Number(db.prepare('SELECT epoch FROM automation_control WHERE id=1').get()?.epoch??0);

  // Defensive convergence for any chain run whose steps all succeeded.
  const doneRuns=db.prepare(`UPDATE automation_runs SET state='completed',completed_at=?
    WHERE state='dispatched' AND EXISTS(SELECT 1 FROM automation_steps s WHERE s.run_id=automation_runs.id)
      AND NOT EXISTS(SELECT 1 FROM automation_steps s WHERE s.run_id=automation_runs.id AND s.state!='succeeded')`).run(now);
  changed+=Number(doneRuns.changes);

  if(hasTable(db,'work_wake_decisions')){
    const wakeFails=db.prepare(`SELECT s.run_id,s.step_key,r.rule_id,r.version,w.state wstate FROM automation_steps s
      JOIN automation_runs r ON r.id=s.run_id
      JOIN automation_step_origins o ON o.run_id=s.run_id AND o.step_key=s.step_key AND o.fence=s.fence
      JOIN work_wake_decisions w ON w.msg=o.msg AND w.actor=o.actor
      WHERE s.state='dispatched' AND w.state IN ('refused','stopped','unknown') LIMIT 16`).all() as
      Array<{run_id:string;step_key:string;rule_id:string;version:number;wstate:string}>;
    for(const f of wakeFails){
      const nextState=f.wstate==='unknown'?'unknown':'failed';
      failChainRun(db,f.run_id,f.step_key,nextState,f.wstate,now);
      audit(db,f.rule_id,f.version,'system','step_'+nextState,nextState,f.wstate);
      changed++;
    }
  }

  const expired=db.prepare(`SELECT run_id,step_key FROM automation_steps
    WHERE state='dispatched' AND deadline IS NOT NULL AND deadline<=? LIMIT 16`).all(now) as
    Array<{run_id:string;step_key:string}>;
  for(const e of expired){
    failChainRun(db,e.run_id,e.step_key,'timed_out','deadline',now);
    changed++;
  }

  if(paused||!external)return changed;

  const ready=db.prepare(`SELECT s.run_id,s.step_key,s.depends_on,r.rule_id FROM automation_steps s
    JOIN automation_runs r ON r.id=s.run_id
    WHERE r.state='dispatched' AND s.state='pending'
      AND (s.depends_on IS NULL OR EXISTS(SELECT 1 FROM automation_steps p WHERE p.run_id=s.run_id AND p.step_key=s.depends_on AND p.state='succeeded'))
    ORDER BY r.seq,s.ord LIMIT 16`).all() as Array<{run_id:string;step_key:string;depends_on:string|null;rule_id:string}>;
  for(const item of ready){
    const rawRule=db.prepare("SELECT * FROM automation_rules WHERE id=? AND state!='deleted'").get(item.rule_id);
    const rs=db.prepare('SELECT * FROM automation_rule_steps WHERE rule_id=? AND step_key=?').get(item.rule_id,item.step_key) as RuleStepRow|undefined;
    if(!rawRule||!rawRule.approved||!rs||rs.revoked!=null){
      failChainRun(db,item.run_id,item.step_key,'held','revoked',now);
      changed++;
      continue;
    }
    const rule={...rawRule,trigger:JSON.parse(String(rawRule.trigger))} as Rule;
    let handoff:string|null=null;
    if(item.depends_on){
      const prevOrig=db.prepare('SELECT reply_id FROM automation_step_origins WHERE run_id=? AND step_key=?')
        .get(item.run_id,item.depends_on) as {reply_id:number|null}|undefined;
      const replyText=prevOrig?.reply_id
        ?db.prepare("SELECT text FROM messages WHERE id=? AND kind='message' AND state!='cancelled'").get(prevOrig.reply_id)?.text:null;
      if(typeof replyText!=='string'||!replyText.trim()){
        failChainRun(db,item.run_id,item.step_key,'failed','missing_result',now);
        changed++;
        continue;
      }
      handoff=sanitizeHandoffSummary(replyText,rs.max_summary_chars);
      db.prepare('UPDATE automation_steps SET result_summary=? WHERE run_id=? AND step_key=?').run(handoff,item.run_id,item.depends_on);
    }
    const res=dispatchSingleStep(db,rule,item.run_id,rs,handoff,now,external,epoch);
    if(!res.ok){
      if(res.reason==='member_changed'){
        db.prepare('UPDATE automation_rule_steps SET revoked=1 WHERE rule_id=? AND step_key=?').run(item.rule_id,item.step_key);
      }
      failChainRun(db,item.run_id,item.step_key,'held',res.reason,now);
      audit(db,rule.id,rule.version,'system','step_blocked','blocked',res.reason);
      changed++;
      continue;
    }
    changed++;
    if(res.completed){
      const left=db.prepare("SELECT 1 FROM automation_steps WHERE run_id=? AND state!='succeeded' LIMIT 1").get(item.run_id);
      if(!left)db.prepare("UPDATE automation_runs SET state='completed',completed_at=? WHERE id=? AND state='dispatched'").run(now,item.run_id);
    }
  }
  return changed;
}
