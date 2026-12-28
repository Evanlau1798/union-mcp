import {boostId,boostReady,isDots} from '../dots-boost.js';
import type { DatabaseSync } from 'node:sqlite';
import { available,coordinating } from '../work-handling.js';

export function installDecisions(db:DatabaseSync){
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS wake_address AFTER INSERT ON work_notifications BEGIN
      INSERT OR IGNORE INTO work_wake_decisions(actor,msg,connection,generation,route,state,decided)
      SELECT new.actor,new.msg,c.id,i.generation,'pending','queued',new.created
        FROM work_connections c JOIN work_identity i USING(id)
        WHERE c.actor=new.actor AND c.paired_at IS NOT NULL;
    END;
  `);
}

// Legacy outbox rows predate the generation binding. Drain them under the existing
// policy before switching; never infer which device originally owned them.
export function checkOutbox(db:DatabaseSync){
  if(!coordinating())return;
  const unmatched=(q:string)=>`NOT EXISTS(SELECT 1 FROM work_wake_decisions d WHERE d.actor=${q}.actor AND d.msg=${q}.msg)`;
  const now=Date.now();
  if(db.prepare(`SELECT 1 FROM work_event_links s JOIN work_notifications n ON n.actor=s.actor AND n.kind=s.kind
        WHERE n.id>s.position AND s.expires>? AND (s.room IS NULL OR s.room=n.room) AND ${unmatched('n')}`).get(now)
    ||db.prepare(`SELECT 1 FROM work_recovery q JOIN delivery d USING(actor,msg)
      LEFT JOIN work_reads rd USING(actor,msg)
      WHERE (q.due IS NOT NULL OR q.read_reminded=0) AND q.created>? AND d.state IN ('stored','read','adopted')
        AND rd.replied_at IS NULL AND ${unmatched('q')}`).get(now-86400000)
    ||db.prepare("SELECT 1 FROM sqlite_master WHERE name='work_wake_pending'").get()&&
      db.prepare(`SELECT 1 FROM work_wake_pending q WHERE q.created>? AND ${unmatched('q')}`).get(now-86400000))
    throw Error('Drain the legacy outbox before enabling notification coordination');
}

function covered(db:DatabaseSync,actor:string,msg:number,room:string,now:number){
  const w=db.prepare(`SELECT b.* FROM work_waiting w JOIN work_wait_bounds b USING(actor,owner)
    JOIN work_connections c ON c.actor=w.actor AND c.id=b.connection AND c.paired_at IS NOT NULL
    JOIN work_identity i ON i.id=c.id AND i.generation=b.generation
    WHERE w.actor=? AND w.until>? AND (b.room IS NULL OR b.room=?) AND b.cursor<?`).get(actor,now,room,msg);
  if(!w)return false;
  return available(db,actor,{owner:String(w.owner),catchUp:!!w.catch_up,
    connection:String(w.connection),generation:Number(w.generation),
    ...(w.room!=null&&{chat:{room,after:Number(w.cursor),canReply:false}})},
    Number(w.cursor),false,1)[0]?.id===msg;
}

// Mixed-version installs stay in observation mode until all senders share the same contract.
export {coordinating};
export type Path='webhook'|'socket';
type Item={actor:string;msg:number;room:string;created:number;route:Path;subscription:string;recovery:boolean};

// A legacy subscription has no proof that its sender applies scheduled-mail restrictions.
export function attestSender(db:DatabaseSync,actor:string,route:Path,id:string,epoch:number){
  if(!coordinating())return;
  db.prepare(`INSERT OR REPLACE INTO work_scheduled_senders
    SELECT c.actor,?,?,?,c.id,i.generation FROM work_connections c JOIN work_identity i USING(id)
    WHERE c.actor=? AND c.paired_at IS NOT NULL`).run(route,id,epoch,actor);
}

function preferred(db:DatabaseSync,item:Item,now:number,platform:string){
  const {actor,msg,route}=item;
  // A live authorized socket is stronger evidence than a generic imported client label.
  const eventsFirst=/^(?:ChatGPT )?Dots$/i.test(platform);
  if(route==='webhook'&&!eventsFirst&&
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='work_wake_pending'").get()&&
    db.prepare(`SELECT 1 FROM work_wake_pending q JOIN work_wake w USING(actor)
      WHERE q.actor=? AND q.msg=? AND w.live>? AND w.expires>?`).get(actor,msg,now,now))return 'socket';
  if(route==='socket'&&eventsFirst&&db.prepare(`SELECT 1 FROM work_notifications n
    JOIN work_event_links s ON s.actor=n.actor AND s.kind=n.kind AND s.position<n.id
    WHERE n.actor=? AND n.msg=? AND s.id IS NOT NULL AND s.expires>? AND (s.room IS NULL OR s.room=n.room)`)
    .get(actor,msg,now))return 'webhook';
  return route;
}

export function decide(db:DatabaseSync,item:Item,lease:string,dispatch=false,reserve?:(undo:()=>void)=>void):'send'|'skip'|'wait'{
  if(!db.isTransaction)throw Error('Wake selection requires a write transaction');
  const {actor,msg,room,created,route,subscription,recovery}=item;
  const now=Date.now();
  const row=db.prepare(`SELECT q.*,a.platform,rd.retrieved_at,rd.acknowledged_at,rd.read_at,rd.replied_at,d.state AS delivery,h.uncertain,h.tools,h.progress_at,h.resumed_at,
    EXISTS(SELECT 1 FROM work_event_logs l WHERE l.actor=q.actor AND l.msg=q.msg AND l.read_at IS NOT NULL) AS picked
    FROM work_wake_decisions q JOIN work_connections c ON c.actor=q.actor AND c.id=q.connection AND c.paired_at IS NOT NULL
    JOIN work_identity i ON i.id=c.id AND i.generation=q.generation
    JOIN agents a ON a.id=q.actor AND NOT a.archived JOIN messages m ON m.id=q.msg AND m.room_id=?
    LEFT JOIN delivery d ON d.msg=q.msg AND d.actor=q.actor
    LEFT JOIN work_reads rd ON rd.actor=q.actor AND rd.msg=q.msg
    LEFT JOIN work_handling h ON h.actor=q.actor AND h.msg=q.msg
    WHERE q.actor=? AND q.msg=?`).get(room,actor,msg);
  if(!row&&route==='socket'&&boostId(subscription))return 'skip';
  if(!row)return coordinating()||db.prepare('SELECT 1 FROM work_wake_decisions WHERE actor=? AND msg=?')
    .get(actor,msg)?'wait':'send';
  if(['refused','unknown','stopped','failed'].includes(String(row.state)))return 'skip';
  const automatic=db.prepare('SELECT deadline FROM work_scheduled_mail WHERE msg=? AND actor=?').get(msg,actor);
  if(automatic&&(!coordinating()||Number(automatic.deadline)<=now||
    !db.prepare(`SELECT 1 FROM work_scheduled_senders a WHERE a.actor=? AND a.subscription=? AND a.route=?
      AND a.connection=? AND a.generation=? AND (a.route='socket' OR EXISTS(
        SELECT 1 FROM work_event_links s WHERE s.id=a.subscription AND s.version=a.epoch))`)
      .get(actor,subscription,route,row.connection,row.generation)))return 'skip';
  const dots=isDots(String(row.platform));
  const boost=route==='socket'&&boostId(subscription);
  const fallback=route==='webhook'&&boostId(row.subscription)&&row.state==='sent';
  const fresh=!automatic&&!recovery&&dots&&now<created+1500&&row.delivery==='stored'&&row.read_at==null;
  const ready=fresh&&(!row.subscription||boost)&&boostReady(db,actor,msg,now);
  if(boost&&(!ready||row.subscription&&row.subscription!==subscription))return 'skip';
  if(!row.subscription&&route==='webhook'&&ready)return 'wait';
  // Progress proves the MCP result reached a worker. Only idle recovery may
  // notify it again. Recheck even after the native route has been reserved.
  if(dots&&route==='webhook'&&!recovery&&(row.progress_at!=null||row.resumed_at!=null))return 'skip';
  // Recovery entries have already passed the separate inactivity and progress checks.
  if(fallback&&!recovery){
    if(row.acknowledged_at!=null||row.replied_at!=null||row.delivery!=='stored'||row.uncertain||row.tools)return 'skip';
    // A completed socket send is not a receipt. Keep the original native cursor
    // until confirmation, even if the listener or this process disappears.
    if(now<Number(row.decided)+20000||row.retrieved_at!=null&&
      now<Math.min(Number(row.decided)+28000,Number(row.retrieved_at)+8000))return 'wait';
  }
  // A lost MCP result may have set retrieved_at, but never acknowledged_at.
  // Preserve that distinction across the reservation and final dispatch.
  const unconfirmed=dots&&route==='webhook'&&row.delivery==='stored'&&row.acknowledged_at==null&&
    row.retrieved_at!=null&&(fallback||row.route==='webhook'&&row.subscription===subscription);
  const done=row.replied_at!=null||row.delivery==='cancelled'||row.uncertain||row.tools||
    (!recovery&&!unconfirmed&&(row.read_at!=null||row.picked||row.delivery!=null&&row.delivery!=='stored'));
  const bound=row.subscription!=null&&!fallback;
  const wait=!done&&now<created+500&&covered(db,actor,msg,room,now);
  const choice=done?'skip':wait?'wait':fallback||boost?route:bound?row.route:preferred(db,item,now,String(row.platform));
  if(!coordinating()&&!bound&&!boost&&!fallback){
    db.prepare(`UPDATE work_wake_decisions SET route=?,state='observed',decided=?
      WHERE actor=? AND msg=? AND state='queued'`).run(choice,now,actor,msg);
    // Only coalesce the default Dots webhook path. Explicit observation remains a rollback switch.
    // The MCP response may be lost after retrieval. Keep the cursor until client confirmation.
    if(!process.env.UNION_MCP_WAKE_COORDINATION&&!recovery&&route==='webhook'&&
      /^(?:ChatGPT )?Dots$/i.test(String(row.platform))&&row.delivery!=null&&
      db.prepare('SELECT 1 FROM work_event_links WHERE id=? AND actor=? AND verified>0 AND expires>?')
        .get(subscription,actor,now)){
      if(row.acknowledged_at!=null||row.replied_at!=null)return 'skip';
      if(row.retrieved_at!=null&&now<Math.min(created+8000,Number(row.retrieved_at)+8000))return 'wait';
      if(wait)return 'wait';
    }
    return 'send';
  }
  if(coordinating()&&db.prepare("SELECT 1 FROM sqlite_master WHERE name='work_mail_pending'").get()){
    const mail=db.prepare(`SELECT a.result,a.created FROM work_mail_pending p JOIN work_mail_attempts a ON a.id=p.batch
      WHERE p.actor=? AND p.msg=? AND a.result IN ('sent','unknown')`).get(actor,msg);
    // Allow a pending mail guard to cancel. An uncertain transport must never stall the next message.
    if(mail?.result==='unknown'){
      if(Number(mail.created)+45000>now)return 'wait';
      db.prepare("UPDATE work_wake_decisions SET state='unknown',decided=? WHERE actor=? AND msg=?").run(now,actor,msg);
    }
    if(mail)return 'skip';
  }
  if(row.state==='sending'){
    if(!done&&route==='socket'&&row.route===route&&row.subscription===subscription&&
      row.lease===lease&&dispatch&&Number(row.decided)+45000>now)return 'send';
    // A crashed sender might have sent the request. Do not generate a new external effect.
    if(Number(row.decided)+45000<=now)db.prepare(`UPDATE work_wake_decisions SET state='unknown'
      WHERE actor=? AND msg=? AND state='sending'`).run(actor,msg);
    return 'skip';
  }
  if(done||bound&&(row.subscription!==subscription||row.route!==route))return 'skip';
  if(wait||choice!==route)return 'wait';
  if(!recovery&&!fallback&&['accepted','sent'].includes(String(row.state)))return 'skip';
  // Only the worker holding the lease may unwind a reservation, and only
  // before a write. Restoring a retry keeps it bound to its original transport.
  reserve?.(()=>db.prepare(`UPDATE work_wake_decisions SET route=?,subscription=?,state=?,decided=?,lease=?
    WHERE actor=? AND msg=? AND lease=? AND state IN ('reserved','sending')`)
    .run(row.route,row.subscription,row.state,row.decided,row.lease,actor,msg,lease));
  const state=dispatch?'sending':'reserved';
  db.prepare(`UPDATE work_wake_decisions SET route=?,subscription=?,state=?,decided=?,lease=?
    WHERE actor=? AND msg=?`).run(route,subscription,state,now,lease,actor,msg);
  return 'send';
}

export function outcome(db:DatabaseSync,lease:string,status:number,retry:boolean,sent:boolean){
  const state=retry?'retry':sent&&!status?'unknown':status>=200&&status<300?'accepted':
    status>=300&&status<500&&status!==429&&status!==408?'refused':'failed';
  db.prepare("UPDATE work_wake_decisions SET state=?,decided=? WHERE lease=? AND state IN ('reserved','sending')").run(state,Date.now(),lease);
}

export function blocksBackup(db:DatabaseSync,actor:string,msg:number){
  return !!db.prepare(`SELECT 1 FROM work_wake_decisions q WHERE actor=? AND msg=? AND
    (state IN ('refused','unknown','stopped','sending','reserved','retry','failed') OR NOT EXISTS(SELECT 1 FROM work_connections c
      JOIN work_identity i USING(id) WHERE c.actor=q.actor AND c.id=q.connection AND i.generation=q.generation))`).get(actor,msg);
}
