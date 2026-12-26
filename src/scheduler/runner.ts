import {adjust,armedVersion,outdated,refreshZones} from './control.js';
import {collectConditionProbes,commitConditionProbes,nextConditionDueAt,startFileWatchers,type SystemSampler} from './conditions.js';
import {advanceEventCursor,fetchEventsAfter,hasPendingEvents,matchEvent,nextPendingEventCursors,recordRunLineage} from './events.js';
import {hasSafetyHold} from './grants.js';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {dispatchPrivate,grantFor} from './private.js';
import {advanceChainSteps,nextStepDueAt} from './steps.js';
import {advance,findRule,installScheduler,invalidate,recordRun,transaction,type Rule} from './store.js';
import {intervalKey,nextOccurrences} from './calendar.js';

const due="state='active' AND next_at IS NOT NULL";
const idleExpiry="state='active' AND next_at IS NULL AND expires IS NOT NULL AND json_extract(trigger,'$.type') IN ('event','condition')";
export function head(db:DatabaseSync,external=true,now=Date.now()){
  const paused=db.prepare('SELECT paused FROM automation_control WHERE id=1').get()?.paused;
  const queued=!paused&&(db.prepare("SELECT 1 FROM automation_runs WHERE state='queued' LIMIT 1").get()||hasPendingEvents(db,external));
  const condDue=paused?undefined:nextConditionDueAt(db,now);
  const stepDue=nextStepDueAt(db,external);
  const sched=paused?undefined:queued||outdated(db).length?0:db.prepare(`SELECT next_at FROM automation_rules WHERE ${due} ORDER BY next_at,id LIMIT 1`).get()?.next_at;
  const deadline=db.prepare('SELECT deadline FROM automation_pending ORDER BY deadline LIMIT 1').get()?.deadline;
  const expiry=db.prepare(`SELECT min(expires) AS at FROM automation_rules WHERE ${idleExpiry}`).get()?.at;
  const times=[sched,condDue,stepDue,deadline,expiry].filter((v):v is number|bigint=>v!=null).map(Number);
  return times.length?Math.min(...times):undefined;
}

function occurrence(rule:Rule,now:number){
  const trigger=rule.trigger;
  if(trigger.type==='event'||trigger.type==='condition')return;
  const from=rule.next_at!;
  if(trigger.type==='interval'){
    const step=trigger.minutes*60000;
    const skipped=Math.floor((now-from)/step);
    const at=from+skipped*step;
    return {at,key:intervalKey(trigger.start,trigger.minutes,(at-trigger.start)/step),skipped,next:at+step};
  }
  let current=nextOccurrences(trigger,from-1).occurrences[0];
  if(!current||current.at!==from)return;
  let skipped=0;
  // Never turn a long outage into a burst of reminders.
  for(;skipped<32;skipped++){
    const next=nextOccurrences(trigger,current.at).occurrences[0];
    if(!next||next.at>now)return {...current,skipped,next:next?.at??null};
    current=next;
  }
  // Bound calendar work after a large system-clock change. Skip old slots
  // in chunks and leave the final coalescing decision to the following tick.
  return {defer:current.at,skipped};
}

export function tick(db:DatabaseSync,owner:string,now=Date.now(),available=()=>true,external=true,sampler?:SystemSampler){
  installScheduler(db);
  const first=head(db,external,now);
  if(first==null||Number(first)>now||!available())return 0;
  // Standby processes skip disk hashing and OS metric sampling while another process holds an unexpired lease.
  const lease=db.prepare('SELECT owner,until FROM automation_control WHERE id=1').get();
  if(lease&&lease.owner!==null&&lease.owner!==owner&&Number(lease.until)>now)return 0;
  // File hashing and OS metric sampling run strictly outside SQLite write transactions.
  const condProbes=collectConditionProbes(db,now,sampler);
  return transaction(db,()=>{
    const acquired=db.prepare(`UPDATE automation_control SET owner=?,until=?,
      epoch=epoch+CASE WHEN owner IS ? AND until>? THEN 0 ELSE 1 END
      WHERE id=1 AND (owner IS ? OR owner IS NULL OR until<=?)
      RETURNING epoch,paused`).get(owner,now+10000,owner,now,owner,now);
    if(!acquired)return 0;
    const timedOut=db.prepare(`UPDATE automation_runs SET state='timed_out',reason='deadline',completed_at=?
      WHERE state='dispatched' AND id IN (SELECT run_id FROM automation_pending WHERE deadline<=? LIMIT 16)`).run(now,now);
    const sw=db.prepare('SELECT resumed,version FROM automation_switch WHERE id=1').get()!;
    const resumed=Number(sw.resumed),switchVersion=Number(sw.version);
    const adjusted=acquired.paused?0:refreshZones(db,now,resumed,switchVersion);
    const stepChanged=advanceChainSteps(db,now,!!acquired.paused,external);
    const condChanged=acquired.paused?0:commitConditionProbes(db,condProbes,now);
    const queued=acquired.paused||adjusted===16?[]:db.prepare("SELECT id,rule_id,version FROM automation_runs WHERE state='queued' ORDER BY seq LIMIT 16").all();
    for(const item of queued){
      const runId=String(item.id),ruleId=String(item.rule_id);
      const raw=db.prepare("SELECT * FROM automation_rules WHERE id=? AND state='active'").get(ruleId);
      const holdQueued=(reason:string)=>db.prepare("UPDATE automation_runs SET state='held',reason=?,completed_at=? WHERE id=? AND state='queued'").run(reason,now,runId);
      if(!raw||Number(raw.version)!==Number(item.version)||!raw.approved){holdQueued('version');continue}
      const rule=findRule(db,ruleId);
      if(hasSafetyHold(db,ruleId)){holdQueued('safety_hold');continue}
      if((rule.quota!==null&&rule.used>=rule.quota)||(rule.expires!==null&&now>=rule.expires)){holdQueued('expired');continue}
      const target=grantFor(db,ruleId);
      if(!target){holdQueued('identity');continue}
      if(dispatchPrivate(db,rule,runId,target,now,external)){
        rule.used++;
        db.prepare('UPDATE automation_rules SET used=used+1 WHERE id=?').run(ruleId);
        if((rule.quota!==null&&rule.used>=rule.quota)||(rule.expires!==null&&now>=rule.expires))advance(db,rule,null,now);
      }
    }
    let eventHandled=0,eventChanged=0;
    if(!acquired.paused&&adjusted<16){
      const cursors=nextPendingEventCursors(db,16,external);
      for(const cursor of cursors){
        if(eventHandled>=16)break;
        const rule=findRule(db,cursor.rule_id);
        if(rule.state!=='active'||(rule.trigger.type!=='event'&&rule.trigger.type!=='condition'))continue;
        const events=fetchEventsAfter(db,cursor.source_id,cursor.last_seq,16-eventHandled);
        for(const ev of events){
          advanceEventCursor(db,rule.id,ev.seq);
          eventHandled++;
          if((rule.expires!==null&&now>=rule.expires)||(rule.quota!==null&&rule.used>=rule.quota)){
            advance(db,rule,null,now);
            eventChanged++;
            break;
          }
          const matched=matchEvent(db,rule,rule.trigger,ev,now);
          if(!matched.ok)continue;
          const occKey='event:'+ev.source_id+':'+ev.event_key;
          if(hasSafetyHold(db,rule.id)){
            db.prepare(`INSERT OR IGNORE INTO automation_runs
              (id,rule_id,version,occurrence_key,kind,scheduled_at,queued_at,state,reason,completed_at,skipped)
              VALUES(?,?,?,?,'event',?,?,'held','safety_hold',?,0)`)
              .run(randomUUID(),rule.id,rule.version,occKey,ev.source_time,now,now);
            eventChanged++;
            continue;
          }
          const run=recordRun(db,rule,occKey,ev.source_time,now,0,'event',null,external);
          if(run){
            eventChanged++;
            if(run.state!=='missed'&&run.state!=='held'){
              const runId=String(run.id);
              recordRunLineage(db,runId,matched.rootRun??runId,[...matched.lineage,rule.id],matched.depth+1);
            }
          }
          if((rule.expires!==null&&now>=rule.expires)||(rule.quota!==null&&rule.used>=rule.quota)){
            advance(db,rule,null,now);
            break;
          }
        }
      }
    }
    const rows=acquired.paused||adjusted===16?[]:db.prepare(`SELECT id FROM automation_rules WHERE ${due} AND next_at<=? ORDER BY next_at,id LIMIT 16`).all(now);
    for(const {id} of rows){
      const rule=findRule(db,String(id));
      if(rule.trigger.type==='event'||rule.trigger.type==='condition')continue;
      if(rule.next_at!<=resumed&&armedVersion(db,rule.id)<switchVersion){adjust(db,rule,now,resumed);continue}
      const slot=occurrence(rule,now);
      if(!slot){
        advance(db,rule,nextOccurrences(rule.trigger,now).occurrences[0]?.at??null);
        continue;
      }
      if(slot.defer!==undefined){
        db.prepare('UPDATE automation_rules SET next_at=?,deferred=deferred+? WHERE id=?').run(slot.defer,slot.skipped,rule.id);
        continue;
      }
      const reason=rule.expires!==null&&now>=rule.expires?'expired':
        now-slot.at>(rule.misfire==='skip'?1000:900000)?'missed':null;
      recordRun(db,rule,slot.key,slot.at,now,slot.skipped+rule.deferred,'scheduled',reason,external);
      rule.watermark=slot.at;
      advance(db,rule,slot.next);
    }
    if(!available())throw new Error('Scheduler maintenance');
    const ended=db.prepare(`UPDATE automation_rules SET state='ended' WHERE id IN (SELECT id FROM automation_rules WHERE ${idleExpiry} AND expires<=? ORDER BY expires,id LIMIT 16)`).run(now);
    if(rows.length||timedOut.changes||adjusted||queued.length||eventChanged||condChanged||stepChanged||ended.changes)invalidate(db);
    return rows.length+adjusted+queued.length+eventHandled+condChanged+stepChanged+Number(timedOut.changes)+Number(ended.changes);
  });
}

// Use the dashboard's existing revision check for cross-process edits. A
// dormant scheduler owns no timers or lease and never updates the stream.
export function startScheduler(path:string,available:()=>boolean,external=true){
  const db=new DatabaseSync(path),owner=randomUUID();
  let timer:NodeJS.Timeout|undefined,closed=false;
  try{
    db.exec('PRAGMA busy_timeout=40; PRAGMA foreign_keys=ON');
    installScheduler(db);
  }catch(error){db.close();throw error}
  const watchers=startFileWatchers(db,()=>{if(!closed)schedule(50)},available);
  function schedule(ms:number){
    clearTimeout(timer);
    timer=setTimeout(poll,Math.max(1,Math.min(ms,30000)));
    timer.unref();
  }
  function poll(){
    if(closed)return;
    clearTimeout(timer);
    timer=undefined;
    try{
      const syncRetry=watchers.sync();
      const now=Date.now();
      const first=head(db,external,now);
      if(first==null){if(syncRetry!=null)schedule(syncRetry);return}
      if(Number(first)>now)return schedule(syncRetry!=null?Math.min(Number(first)-now,syncRetry):Number(first)-now);
      if(!available())return schedule(1000);
      const count=tick(db,owner,now,available,external);
      const next=head(db,external);
      const nextDelay=next!=null?Math.max(count?5:500,Number(next)-Date.now()):undefined;
      const delay=nextDelay==null?syncRetry:syncRetry==null?nextDelay:Math.min(nextDelay,syncRetry);
      if(delay!=null)schedule(delay);
    }catch{
      // A failed transaction never takes ownership of the occurrence.
      schedule(1000);
    }
  }
  return {poll,close(){
    closed=true;
    clearTimeout(timer);
    watchers.close();
    try{
      if(db.prepare('SELECT 1 FROM automation_control WHERE owner=?').get(owner))
        db.prepare('UPDATE automation_control SET owner=NULL,until=NULL WHERE owner=?').run(owner);
    }catch{/* Lease expires on its own. */}
    finally{db.close()}
  }};
}
