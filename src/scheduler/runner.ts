import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {advance,findRule,installScheduler,invalidate,recordRun,transaction,type Rule} from './store.js';
import {intervalKey,nextOccurrences} from './calendar.js';

const due="state='active' AND next_at IS NOT NULL";
export function head(db:DatabaseSync){
  return db.prepare(`SELECT next_at FROM automation_rules WHERE ${due} ORDER BY next_at,id LIMIT 1`).get()?.next_at;
}

function occurrence(rule:Rule,now:number){
  const trigger=rule.trigger,from=rule.next_at!;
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

export function tick(db:DatabaseSync,owner:string,now=Date.now(),available=()=>true){
  installScheduler(db);
  const first=head(db);
  if(first==null||Number(first)>now||!available())return 0;
  return transaction(db,()=>{
    const acquired=db.prepare(`UPDATE automation_control SET owner=?,until=?,
      epoch=epoch+CASE WHEN owner IS ? AND until>? THEN 0 ELSE 1 END
      WHERE id=1 AND paused=0 AND (owner IS ? OR owner IS NULL OR until<=?)
      RETURNING epoch`).get(owner,now+10000,owner,now,owner,now);
    if(!acquired)return 0;
    const rows=db.prepare(`SELECT id FROM automation_rules WHERE ${due} AND next_at<=? ORDER BY next_at,id LIMIT 16`).all(now);
    for(const {id} of rows){
      const rule=findRule(db,String(id));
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
      recordRun(db,rule,slot.key,slot.at,now,slot.skipped+rule.deferred,'scheduled',reason);
      rule.watermark=slot.at;
      advance(db,rule,slot.next);
    }
    if(!available())throw new Error('Scheduler maintenance');
    if(rows.length)invalidate(db);
    return rows.length;
  });
}

// Use the dashboard's existing revision check for cross-process edits. A
// dormant scheduler owns no timers or lease and never updates the stream.
export function startScheduler(path:string,available:()=>boolean){
  const db=new DatabaseSync(path),owner=randomUUID();
  let timer:NodeJS.Timeout|undefined,closed=false;
  try{
    db.exec('PRAGMA busy_timeout=40; PRAGMA foreign_keys=ON');
    installScheduler(db);
  }catch(error){db.close();throw error}
  function schedule(ms:number){
    timer=setTimeout(poll,Math.max(1,Math.min(ms,30000)));
    timer.unref();
  }
  function poll(){
    if(closed)return;
    clearTimeout(timer);
    timer=undefined;
    try{
      const first=head(db);
      if(first==null)return;
      const now=Date.now();
      if(Number(first)>now)return schedule(Number(first)-now);
      if(!available())return schedule(1000);
      const count=tick(db,owner,now,available);
      const next=head(db);
      if(next!=null)schedule(Math.max(count?5:500,Number(next)-Date.now()));
    }catch{
      // A failed transaction never takes ownership of the occurrence.
      schedule(1000);
    }
  }
  return {poll,close(){
    closed=true;
    clearTimeout(timer);
    try{
      if(db.prepare('SELECT 1 FROM automation_control WHERE owner=?').get(owner))
        db.prepare('UPDATE automation_control SET owner=NULL,until=NULL WHERE owner=?').run(owner);
    }catch{/* Lease expires on its own. */}
    finally{db.close()}
  }};
}
