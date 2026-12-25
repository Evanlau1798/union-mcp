import type {DatabaseSync} from 'node:sqlite';
import * as z from 'zod/v4';
import {advanceAgentGrant,attentionCount,audit,revokeAgentGrant} from './grants.js';
import {resetActiveConditionWindows} from './conditions.js';
import {advanceAllEventCursors} from './events.js';
import {advanceStepGrants,ensureStepCancelTrigger} from './steps.js';
import {ClockError,nextOccurrences} from './calendar.js';
import {ScheduleError} from './errors.js';
import {advance,findRule,invalidate,transaction,type Rule} from './store.js';

const action=z.strictObject({action:z.enum(['pause','resume','drain']),expected_version:z.int().positive(),operation_id:z.uuid()});

export function installControl(db:DatabaseSync){
  db.exec(`CREATE TABLE IF NOT EXISTS automation_switch(
    id INTEGER PRIMARY KEY,version INTEGER NOT NULL,resumed INTEGER NOT NULL);
    INSERT OR IGNORE INTO automation_switch VALUES(1,1,-1);
    CREATE TABLE IF NOT EXISTS automation_control_log(
      op TEXT PRIMARY KEY,digest TEXT NOT NULL,created INTEGER NOT NULL,result TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS automation_adjustments(
      seq INTEGER PRIMARY KEY,rule TEXT,reason TEXT NOT NULL,created INTEGER NOT NULL,prior INTEGER,upcoming INTEGER);
    CREATE TABLE IF NOT EXISTS automation_notices(
      run_id TEXT PRIMARY KEY REFERENCES automation_runs(id) ON DELETE CASCADE,rule_id TEXT NOT NULL REFERENCES automation_rules);
    CREATE INDEX IF NOT EXISTS automation_notices_rule ON automation_notices(rule_id);
    CREATE TRIGGER IF NOT EXISTS automation_new_notice AFTER INSERT ON automation_runs
      WHEN new.state IN ('completed','missed','held','failed','unknown') BEGIN
      INSERT INTO automation_notices VALUES(new.id,new.rule_id);
    END;
    CREATE TRIGGER IF NOT EXISTS automation_change_notice AFTER UPDATE OF state ON automation_runs
      WHEN new.state!=old.state BEGIN
      DELETE FROM automation_notices WHERE run_id=new.id;
      INSERT INTO automation_notices SELECT new.id,new.rule_id
        WHERE new.state IN ('completed','missed','held','timed_out','failed','unknown');
    END;
    CREATE TRIGGER IF NOT EXISTS automation_remove_notices AFTER UPDATE OF state ON automation_rules
      WHEN new.state='deleted' BEGIN DELETE FROM automation_notices WHERE rule_id=new.id; END;
    CREATE TABLE IF NOT EXISTS automation_armed(
      rule_id TEXT PRIMARY KEY REFERENCES automation_rules,switch_version INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS automation_zones ON automation_rules(tz,id) WHERE state='active';
    CREATE INDEX IF NOT EXISTS automation_active_runs ON automation_runs(state,id) WHERE state='dispatched';`);
}

export function armRule(db:DatabaseSync,id:string){
  db.prepare('INSERT OR REPLACE INTO automation_armed(rule_id,switch_version) SELECT ?,version FROM automation_switch WHERE id=1').run(id);
}
export function armedVersion(db:DatabaseSync,id:string){
  return Number(db.prepare('SELECT switch_version FROM automation_armed WHERE rule_id=?').get(id)?.switch_version??0);
}

export function controlState(db:DatabaseSync){
  const hasSteps=!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='automation_steps'").get();
  const stepOut=hasSteps?"+(SELECT count(*) FROM automation_runs r WHERE r.state='dispatched' AND EXISTS(SELECT 1 FROM automation_steps st WHERE st.run_id=r.id))":'';
  const row=db.prepare(`SELECT c.paused,s.version,
    (SELECT count(*) FROM automation_pending)+(SELECT count(*) FROM automation_runs WHERE state='queued')${stepOut} outstanding
    FROM automation_control c JOIN automation_switch s USING(id) WHERE c.id=1`).get()!;
  return {attention:attentionCount(db),version:Number(row.version),paused:!!row.paused,drained:row.paused===2,outstanding:Number(row.outstanding)};
}

export function updateControl(db:DatabaseSync,body:unknown,local:boolean,available=()=>true){
  if(!local)throw new ScheduleError(403,'LOCAL_ONLY');
  const input=action.parse(body);
  return transaction(db,()=>{
    const {operation_id:op,action:name,expected_version}=input;
    const digest='control:'+name+':'+expected_version;
    if(db.prepare('SELECT 1 FROM automation_replays WHERE op=?').get(op))throw new ScheduleError(409,'OPERATION_CONFLICT');
    const replay=db.prepare('SELECT digest,result FROM automation_control_log WHERE op=?').get(op);
    if(replay){
      if(replay.digest!==digest)throw new ScheduleError(409,'OPERATION_CONFLICT');
      return JSON.parse(String(replay.result));
    }
    const state=controlState(db);
    if(state.version!==expected_version)throw new ScheduleError(409,'VERSION_CONFLICT');
    if(name==='resume'?!state.paused:name==='pause'?state.paused:state.drained)
      throw new ScheduleError(409,'INVALID_STATE');
    if(name==='resume'&&!available())throw new ScheduleError(409,'MAINTENANCE');
    const now=Date.now();
    db.prepare(`UPDATE automation_control SET paused=?,epoch=epoch+1,owner=NULL,until=NULL WHERE id=1`)
      .run(name==='resume'?0:name==='pause'?1:2);
    db.prepare(`UPDATE automation_switch SET version=version+1,resumed=coalesce(?,resumed) WHERE id=1`)
      .run(name==='resume'?now:null);
    if(name==='pause'){
      db.prepare("UPDATE automation_runs SET state='cancelled',reason='paused',completed_at=? WHERE state='queued'").run(now);
      resetActiveConditionWindows(db,now);
    }else if(name==='resume'){
      advanceAllEventCursors(db);
    }else if(name==='drain'){
      // Only run-owned deliveries are cancelled by automation_cancel. Preserve the receipt
      // even when the external transport cannot confirm whether the message was received.
      ensureStepCancelTrigger(db);
      db.prepare(`UPDATE automation_runs SET state='cancelled',reason='drained',completed_at=?
        WHERE state IN ('queued','dispatched')`).run(now);
      resetActiveConditionWindows(db,now);
    }
    invalidate(db);
    audit(db,null,state.version+1,'owner','control:'+name,'ok');
    const result=controlState(db);
    db.prepare("INSERT INTO automation_control_log VALUES(?,?,?,?)")
      .run(op,digest,now,JSON.stringify(result));
    return result;
  });
}

const tz=process.versions.tz??'';
// Two small index ranges keep the idle path independent of the rule count.
export function outdated(db:DatabaseSync){
  return db.prepare(`SELECT id FROM automation_rules WHERE state='active' AND tz<?
    UNION ALL SELECT id FROM automation_rules WHERE state='active' AND tz>? LIMIT 16`).all(tz,tz);
}

// Recompute only unprocessed occurrences. A local time that has become ambiguous
// needs the owner's choice before the one-off can be armed again.
export function adjust(db:DatabaseSync,rule:Rule,now:number,resumed:number){
  if(rule.trigger.type==='event'||rule.trigger.type==='condition'){
    db.prepare('UPDATE automation_rules SET tz=? WHERE id=?').run(tz,rule.id);
    armRule(db,rule.id);
    return;
  }
  const prior=rule.next_at;
  const changed=rule.tz!==tz;
  let next:number|null=null;
  let reason=changed?'timezone':'resumed';
  try{
    const after=Math.max(resumed,rule.watermark??0,changed?Math.min(now,Number(prior)-1):0);
    next=nextOccurrences(rule.trigger,after).occurrences[0]?.at??null;
  }catch(error){
    if(!(error instanceof RangeError)&&!(error instanceof ClockError))throw error;
    reason='timezone_review';
  }
  if(next===null){
    const revoke=changed;
    db.prepare(`UPDATE automation_rules SET state='paused',version=version+1,tz=?,next_at=NULL,approved=CASE WHEN ? THEN 0 ELSE approved END
      WHERE id=?`).run(tz,Number(revoke),rule.id);
    if(revoke){
      db.prepare('UPDATE automation_targets SET approved=NULL WHERE rule_id=?').run(rule.id);
      if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='automation_rule_steps'").get()){
        db.prepare('UPDATE automation_rule_steps SET approved=NULL WHERE rule_id=?').run(rule.id);
      }
      revokeAgentGrant(db,rule.id);
    }else{
      db.prepare('UPDATE automation_targets SET approved=? WHERE rule_id=? AND approved=? AND revoked IS NULL')
        .run(rule.version+1,rule.id,rule.version);
      advanceStepGrants(db,rule.id,rule.version,rule.version+1);
      advanceAgentGrant(db,rule.id,rule.version,rule.version+1);
    }
  }else{
    advance(db,rule,next);
    armRule(db,rule.id);
  }
  db.prepare('INSERT INTO automation_adjustments(rule,reason,created,prior,upcoming) VALUES(?,?,?,?,?)')
    .run(rule.id,reason,now,prior,next);
}

export function refreshZones(db:DatabaseSync,now:number,resumed:number,switchVersion:number){
  const rows=outdated(db);
  for(const {id} of rows){
    const key=String(id);
    adjust(db,findRule(db,key),now,armedVersion(db,key)<switchVersion?resumed:-1);
  }
  return rows.length;
}
