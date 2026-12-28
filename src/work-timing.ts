import {createHash} from 'node:crypto';
import type {DatabaseSync,SQLOutputValue} from 'node:sqlite';

export const timingEnabled=()=>process.env.UNION_MCP_WORK_TIMING==='1';
export function receiverTag(connection?:string){
  return connection?createHash('sha256').update(connection).digest('hex'):null;
}
const tag=(s:string)=>createHash('sha256').update(s).digest('hex').slice(0,12);

export function installTiming(db:DatabaseSync){
  if(!timingEnabled())return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS work_handshakes(
      seq INTEGER PRIMARY KEY,actor TEXT REFERENCES agents(id) ON DELETE CASCADE,
      receiver TEXT,generation INTEGER,confirmed INTEGER,method TEXT,started INTEGER,finished INTEGER,status INTEGER);
    CREATE INDEX IF NOT EXISTS work_handshake_actor ON work_handshakes(actor,seq);
    CREATE TABLE IF NOT EXISTS work_pickups(
      actor TEXT,msg INTEGER,started INTEGER,retrieved INTEGER,path TEXT,generation INTEGER,receiver TEXT,calls INTEGER,
      PRIMARY KEY(actor,msg),FOREIGN KEY(msg,actor) REFERENCES delivery ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS work_wait_scopes(
      seq INTEGER PRIMARY KEY REFERENCES work_wait_segments ON DELETE CASCADE,
      room TEXT,after_id INTEGER,generation INTEGER,receiver TEXT);
    CREATE TABLE IF NOT EXISTS work_transmissions(
      attempt INTEGER PRIMARY KEY AUTOINCREMENT,actor TEXT,msg INTEGER,transport TEXT,sent INTEGER,
      finished INTEGER,http_status INTEGER,error TEXT,
      FOREIGN KEY(msg,actor) REFERENCES delivery ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS timing_by_bot ON work_transmissions(actor,attempt);
    CREATE INDEX IF NOT EXISTS timing_recent ON delivery(actor,msg DESC);
  `);
}

// Keep the request timeline, not an inferred session pair. A connector may initialize concurrently.
export function recordHandshake(db:DatabaseSync,actor:string,id:string,generation:number,confirmed:boolean,method:string,started:number,status:number){
  if(!timingEnabled()||!db.isOpen||!['server/discover','initialize'].includes(method))return;
  try{
    db.prepare('INSERT INTO work_handshakes(actor,receiver,generation,confirmed,method,started,finished,status) VALUES(?,?,?,?,?,?,?,?)')
      .run(actor,tag(id),generation,Number(confirmed),method,started,Date.now(),status);
    db.prepare(`DELETE FROM work_handshakes WHERE actor=? AND seq<=(
      SELECT seq FROM work_handshakes WHERE actor=? ORDER BY seq DESC LIMIT 1 OFFSET 64)`).run(actor,actor);
  }catch{/* Diagnostics must not affect MCP requests. */}
}

export type Pickup={path:'open'|'open_wait'|'wait'|'reply_wait'|'get',started:number};
export function recordPickup(db:DatabaseSync,actor:string,ids:number[],pickup:Pickup,generation?:number,connection?:string){
  if(!timingEnabled()||!ids.length)return;
  try{
    db.prepare(`INSERT INTO work_pickups(actor,msg,started,retrieved,path,generation,receiver,calls)
      SELECT actor,msg,?,?,?,?,?,1 FROM delivery WHERE actor=?
      AND msg IN (SELECT value FROM json_each(?))
      ON CONFLICT(actor,msg) DO UPDATE SET calls=calls+1`)
      .run(pickup.started,Date.now(),pickup.path,generation??null,receiverTag(connection),actor,JSON.stringify(ids));
    db.prepare(`DELETE FROM work_pickups WHERE actor=? AND msg<=(
      SELECT msg FROM work_pickups WHERE actor=? ORDER BY msg DESC LIMIT 1 OFFSET 1024)`).run(actor,actor);
  }catch{/* Never fail an inbox transaction for telemetry. */}
}

// The outbound HTTP callback can fail before any request is written (e.g. DNS).
// A websocket write has no corresponding platform acknowledgement.
export function beginAttempt(db:DatabaseSync,actor:string,msg:number,transport:'webhook'|'socket',sent:number|null){
  if(!timingEnabled())return;
  try{
    const attempt=db.prepare('INSERT INTO work_transmissions(actor,msg,transport,sent) VALUES(?,?,?,?)')
      .run(actor,msg,transport,sent).lastInsertRowid;
    db.prepare(`DELETE FROM work_transmissions WHERE actor=? AND attempt<=(
      SELECT attempt FROM work_transmissions WHERE actor=? ORDER BY attempt DESC LIMIT 1 OFFSET 1024)`).run(actor,actor);
    return attempt;
  }catch{return}
}

export function finishAttempt(db:DatabaseSync,attempt:number|bigint|undefined,finished:number,status:number,error:string){
  if(!timingEnabled()||attempt===undefined)return;
  try{
    db.prepare('UPDATE work_transmissions SET finished=?,http_status=?,error=? WHERE attempt=?')
      .run(finished,status||null,status?null:error,attempt);
  }catch{/* Optional telemetry. */}
}

// Window is first observed start to last observed finish, not uptime. An
// overlapping wait only describes a time interval, never authorization to claim.
function coverage(rows:Record<string,SQLOutputValue>[]){
  const groups=new Map<string,{room:string|null,connection:string|null,generation:number|null,from:number,to:number,covered_ms:number,longest_gap_ms:number}>();
  for(const w of [...rows].sort((a,b)=>Number(a.started)-Number(b.started))){
    const room=w.room===null?null:tag(String(w.room));
    const generation=w.generation===null?null:Number(w.generation);
    const connection=w.receiver?String(w.receiver).slice(0,12):null;
    const key=room+':'+generation+':'+w.receiver, from=Number(w.started), to=Number(w.finished);
    if(to<=from)continue;
    const slot=groups.get(key)??{room,connection,generation,from,to:from,covered_ms:0,longest_gap_ms:0};
    slot.longest_gap_ms=Math.max(slot.longest_gap_ms,from-slot.to);
    slot.covered_ms+=Math.max(0,to-Math.max(slot.to,from));
    slot.to=Math.max(to,slot.to);
    groups.set(key,slot);
  }
  return [...groups.values()].map(g=>({...g,observed_ms:g.to-g.from}));
}

export function timingReport(db:DatabaseSync,actor:string){
  if(!timingEnabled())return;
  const snapshot=!db.isTransaction;
  if(snapshot)db.exec('BEGIN');
  try{return readTiming(db,actor)}
  finally{if(snapshot)db.exec('ROLLBACK')}
}

function readTiming(db:DatabaseSync,actor:string){
  if(!db.prepare("SELECT 1 FROM agents WHERE id=? AND archived=0 AND secret IS NOT NULL AND scope IS NULL AND id NOT IN ('user','codex')").get(actor))return;
  const attempts=db.prepare(`SELECT msg,attempt,transport,sent,finished,http_status,error
    FROM work_transmissions WHERE actor=? ORDER BY attempt LIMIT 1024`).all(actor);
  const waits=db.prepare(`SELECT started,finished,source,outcome,room,after_id,generation,receiver
    FROM work_wait_segments JOIN work_wait_scopes USING(seq)
    WHERE actor=? ORDER BY seq DESC LIMIT 1024`).all(actor);
  const scheduled=db.prepare("SELECT 1 FROM sqlite_master WHERE name='automation_origins'").get();
  const rows=db.prepare(`SELECT d.msg,m.room_id,m.created_at published,p.retrieved,
    r.acknowledged_at acknowledged,r.replied_at replied,h.progress_at progress,h.uncertain,
    p.started first_mcp,p.path,p.generation,p.receiver,p.calls retrieval_calls,d.state,q.route notification_route,q.state decision,q.decided decision_at
    FROM delivery d JOIN messages m ON m.id=d.msg LEFT JOIN work_reads r USING(msg,actor)
    LEFT JOIN work_handling h USING(msg,actor) LEFT JOIN work_pickups p USING(msg,actor)
    LEFT JOIN work_wake_decisions q USING(msg,actor)
    WHERE d.actor=? AND ((d.state!='cancelled' AND m.state!='cancelled') OR m.sender_id='automation') ORDER BY d.msg DESC LIMIT 50`).all(actor);
  const handshakes=db.prepare(`SELECT receiver,generation,confirmed,method,started,finished,status
    FROM work_handshakes WHERE actor=? ORDER BY seq`).all(actor);
  return {actor:tag(actor),handshakes,coverage:coverage(waits),waits:waits.map(({room,receiver,...wait})=>({...wait,connection:receiver?String(receiver).slice(0,12):null,room:room===null?null:tag(String(room))})),
    deliveries:rows.map(({room_id,uncertain,receiver,...row})=>{
    const run=scheduled?db.prepare(`SELECT r.id,r.rule_id,r.scheduled_at,r.queued_at,r.completed_at,r.reason,r.state
      FROM automation_origins o JOIN automation_runs r ON o.run_id=r.id WHERE o.msg=? AND o.actor=?`).get(row.msg,actor):null;
    const automation=run?{rule:tag(String(run.rule_id)),run:tag(String(run.id)),step:1,planned:run.scheduled_at,
      queued:run.queued_at,completed:run.completed_at,state:run.state,stop:run.reason}:undefined;
    const history=attempts.filter(a=>a.msg===row.msg);
    const hit=waits.find(w=>Number(w.started)<=Number(row.published)&&Number(w.finished)>=Number(row.published)
      && w.generation===row.generation&&w.receiver===receiver
      && (w.room===null||w.room===room_id)&&Number(w.after_id)<Number(row.msg));
    return {...row,automation,connection:receiver?String(receiver).slice(0,12):null,room:tag(String(room_id)),wait_start:hit?.started??null,wait_end:hit?.finished??null,
      stop:uncertain?'outcome_unknown':row.state==='ignored'?'ignored':
        ['refused','unknown','stopped','failed'].includes(String(row.decision))?row.decision:null,
      attempts:history,notify_sent:history.find(a=>a.sent!==null)?.sent??null,
      notify_accepted:history.find(a=>Number(a.http_status)>=200&&Number(a.http_status)<300)?.finished??null,
      reply_after_pickup_ms:row.retrieved!=null&&row.replied!=null&&row.replied>=row.retrieved?
        Number(row.replied)-Number(row.retrieved):null};
  })};
}
