import type { DatabaseSync } from 'node:sqlite';
import type { ChatScope } from './work-chat-scope.js';
import type { Row } from './work-data.js';
import { UnionError } from './errors.js';
import {hasWakeTests,withoutWakeTest} from './work-wake-test.js';

export type Receiver={
  owner:string;chat?:ChatScope;task?:string;catchUp:boolean;exact?:boolean;jobs?:Set<string>;
  connection?:string;generation?:number;
  continuation?:boolean;
};

export const coordinating=()=>process.env.UNION_MCP_WAKE_COORDINATION==='enforce';

export function installHandling(db:DatabaseSync){
  db.exec(`
    CREATE TABLE IF NOT EXISTS work_silent(actor TEXT,room TEXT,PRIMARY KEY(actor,room));
    CREATE TABLE IF NOT EXISTS work_mail_tests(msg INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS work_wake_decisions(
    msg INTEGER REFERENCES messages(id) ON DELETE CASCADE, actor TEXT REFERENCES agents(id) ON DELETE CASCADE,
    route TEXT NOT NULL, subscription TEXT, connection TEXT, generation INTEGER,
    state TEXT NOT NULL, decided INTEGER NOT NULL, lease TEXT, PRIMARY KEY(actor,msg));
    CREATE INDEX IF NOT EXISTS wake_decision_lease ON work_wake_decisions(lease) WHERE lease IS NOT NULL;
    CREATE INDEX IF NOT EXISTS wake_decision_message ON work_wake_decisions(msg);
    CREATE TABLE IF NOT EXISTS work_scheduled_senders(
      actor TEXT NOT NULL,route TEXT NOT NULL,subscription TEXT NOT NULL,epoch INTEGER NOT NULL,
      connection TEXT NOT NULL REFERENCES work_identity(id) ON DELETE CASCADE,generation INTEGER NOT NULL,PRIMARY KEY(actor,route,subscription));
    CREATE TABLE IF NOT EXISTS work_scheduled_mail(
      msg INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE, actor TEXT NOT NULL,
      connection TEXT NOT NULL,generation INTEGER NOT NULL,deadline INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS work_waiting(actor TEXT PRIMARY KEY,owner TEXT NOT NULL,until INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS work_wait_bounds(
      actor TEXT PRIMARY KEY REFERENCES work_waiting(actor) ON DELETE CASCADE,
      owner TEXT NOT NULL,connection TEXT,generation INTEGER,cursor INTEGER NOT NULL,catch_up INTEGER NOT NULL,room TEXT);
    CREATE TABLE IF NOT EXISTS work_chat_waits(
      actor TEXT PRIMARY KEY REFERENCES work_waiting(actor) ON DELETE CASCADE,
      owner TEXT NOT NULL,room TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS work_wait_segments(
      seq INTEGER PRIMARY KEY,actor TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      started INTEGER NOT NULL,finished INTEGER NOT NULL,source TEXT NOT NULL,
      outcome TEXT NOT NULL,reply_id INTEGER REFERENCES messages(id) ON DELETE SET NULL);
    CREATE INDEX IF NOT EXISTS work_wait_history ON work_wait_segments(actor,seq);
    CREATE TABLE IF NOT EXISTS work_handling(
      msg INTEGER,actor TEXT,owner TEXT,previous_owner TEXT,progress_at INTEGER,resumed_at INTEGER,reminded_at INTEGER,
      tools INTEGER NOT NULL DEFAULT 0,uncertain INTEGER NOT NULL DEFAULT 0,worker_pid INTEGER,
      PRIMARY KEY(msg,actor),FOREIGN KEY(msg,actor) REFERENCES delivery(msg,actor) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS work_returned_claims(
      msg INTEGER,actor TEXT,owner TEXT NOT NULL,connection TEXT NOT NULL,generation INTEGER NOT NULL,PRIMARY KEY(msg,actor),
      FOREIGN KEY(msg,actor) REFERENCES work_handling(msg,actor) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS work_inbox_exits(
      msg INTEGER,actor TEXT,owner TEXT NOT NULL,closed INTEGER NOT NULL,PRIMARY KEY(msg,actor),
      FOREIGN KEY(msg,actor) REFERENCES work_handling(msg,actor) ON DELETE CASCADE);
    CREATE TRIGGER IF NOT EXISTS work_inbox_exit_revision AFTER INSERT ON work_inbox_exits BEGIN
      UPDATE work_reads SET replying_until=NULL WHERE actor=new.actor AND msg=new.msg;
      UPDATE config SET rev=rev+1;
    END;
    CREATE INDEX IF NOT EXISTS work_handler ON work_handling(owner);
    CREATE INDEX IF NOT EXISTS work_replaced_handler ON work_handling(previous_owner) WHERE previous_owner IS NOT NULL;
    CREATE TRIGGER IF NOT EXISTS handling_revision AFTER UPDATE ON work_handling BEGIN
      UPDATE config SET rev=rev+1;
    END;
    CREATE TRIGGER IF NOT EXISTS handling_progress AFTER INSERT ON messages
      WHEN new.task_id IS NOT NULL AND new.kind IN ('commentary','result','file','image','plan')
        AND new.sender_id NOT IN ('user','codex') BEGIN
      UPDATE work_handling SET progress_at=new.created_at WHERE actor=new.sender_id
        AND msg IN (SELECT id FROM messages WHERE task_id=new.task_id AND kind IN ('plan','steer'));
    END;
    CREATE TRIGGER IF NOT EXISTS transfer_handling BEFORE UPDATE OF actor ON delivery
      WHEN new.actor!=old.actor BEGIN
      DELETE FROM work_handling WHERE actor=old.actor AND msg=old.msg;
      DELETE FROM work_reads WHERE actor=old.actor AND msg=old.msg;
    END;
  `);
}

export const enabled = (actor:string,room:string)=>`NOT EXISTS (SELECT 1 FROM work_silent z
  WHERE z.actor=${actor} AND z.room IN ('',${room}))`;

// d, m, r are the authorized delivery, message and room. All transports use the same deadline.
// A later group message ends a discussion turn. Keep its history readable without waking a bot for it.
export function currentTurn(message:'m'|'msg',clock:'?'|'$clock'|'$now'){
  return `NOT EXISTS(SELECT 1 FROM work_discussion t WHERE t.msg=${message}.id AND
    (t.expires<=${clock} OR EXISTS(SELECT 1 FROM messages n WHERE n.room_id=${message}.room_id
      AND n.kind='message' AND n.id>${message}.id)))`;
}

export const handlingJoins=`LEFT JOIN work_reads rd ON rd.actor=d.actor AND rd.msg=d.msg
  LEFT JOIN work_handling h ON h.actor=d.actor AND h.msg=d.msg
  LEFT JOIN tasks ht ON ht.id=m.task_id`;
const activeTask=`ht.agent_id=d.actor AND ht.status IN ('queued','running','waiting')
  AND NOT EXISTS(SELECT 1 FROM messages stop WHERE stop.task_id=ht.id AND stop.kind='stop' AND stop.state!='cancelled')`;
const assigned=`m.kind IN ('plan','steer') AND ${activeTask}`;
const directed=`((m.kind='message' AND (r.kind='dm' OR EXISTS(
  SELECT 1 FROM json_each(m.mentions) WHERE value=d.actor))) OR (${assigned}))`;
const idle=`coalesce(h.tools,0)=0 AND coalesce(h.uncertain,0)=0`;
const eligible=`NOT EXISTS (SELECT 1 FROM work_wake_decisions q WHERE q.actor=d.actor AND q.msg=d.msg
    AND q.state IN ('refused','stopped')) AND (d.state='stored' OR (d.state IN ('read','adopted') AND h.owner IS NOT NULL AND ${directed}))
  AND m.state!='cancelled' AND rd.replied_at IS NULL AND NOT r.archived
  AND (m.kind NOT IN ('plan','steer') OR (${activeTask}))
  AND ${enabled('d.actor','m.room_id')}`;
const activity='max(rd.read_at,coalesce(h.progress_at,0),coalesce(h.resumed_at,0))';
const due=(clock:string)=>`${directed} AND ${activity}+120000<=${clock}`;
export const reminderDue=(clock:string)=>`${eligible} AND ${idle} AND h.resumed_at IS NULL
  AND h.reminded_at IS NULL AND ${due(clock)}`;

function workerAlive(pid:number){
  if(!Number.isSafeInteger(pid)||pid<=0)return false;
  try{process.kill(pid,0);return true}catch{return false}
}

export function handling(db:DatabaseSync,actor:string,msg:number,now=Date.now()){
  const row=db.prepare(`SELECT h.progress_at,h.resumed_at,h.reminded_at,h.tools,h.uncertain,h.worker_pid,
    (${eligible}) active,(${due('?')}) overdue FROM delivery d JOIN messages m ON m.id=d.msg JOIN rooms r ON r.id=m.room_id
    JOIN members b ON b.room=r.id AND b.actor=d.actor JOIN agents a ON a.id=d.actor AND NOT a.archived
    ${handlingJoins} WHERE d.actor=? AND d.msg=?`).get(now,actor,msg);
  const working=!!row?.active&&!!row.tools&&workerAlive(Number(row.worker_pid));
  const attention=!!row?.active&&(!!row.uncertain||!!row.tools&&!working||!!row.overdue&&!working&&
    (row.resumed_at!=null||row.reminded_at!=null&&Number(row.reminded_at)+120000<=now));
  return {
    resume:!!row?.active&&!!row.overdue&&!working&&!attention&&row.reminded_at==null,
    progress_at:row?.progress_at==null?null:Number(row.progress_at),
    reminded_at:row?.reminded_at==null?null:Number(row.reminded_at),
    resumed_at:row?.resumed_at==null?null:Number(row.resumed_at),
    working,attention,
  };
}

// A reminder is not a takeover. The receiver still has to retrieve and claim the delivery.
export function markReminder(db:DatabaseSync,actor:string,msg:number,now=Date.now()){
  return !!db.prepare(`INSERT INTO work_handling(msg,actor,reminded_at)
    SELECT d.msg,d.actor,? FROM delivery d JOIN messages m ON m.id=d.msg JOIN rooms r ON r.id=m.room_id
    JOIN members b ON b.room=r.id AND b.actor=d.actor JOIN agents a ON a.id=d.actor AND NOT a.archived
    ${handlingJoins} WHERE d.actor=? AND d.msg=? AND ${reminderDue('?')}
    ON CONFLICT(msg,actor) DO UPDATE SET reminded_at=excluded.reminded_at`).run(now,actor,msg,now).changes;
}

// Record only an observed close, never infer that a platform refused the message.
// A later claim changes owner and supersedes the old observation.
export function recordInboxExit(db:DatabaseSync,actor:string,owner:string){
  db.prepare(`INSERT OR REPLACE INTO work_inbox_exits(msg,actor,owner,closed)
    SELECT h.msg,h.actor,h.owner,? FROM work_handling h JOIN delivery d USING(msg,actor)
    JOIN messages m ON m.id=h.msg JOIN work_reads rd USING(msg,actor)
    WHERE h.actor=? AND h.owner=? AND (d.state='stored' OR rd.replying_until IS NOT NULL)
      AND m.kind='message' AND m.state!='cancelled'
      AND rd.retrieved_at IS NOT NULL AND rd.replied_at IS NULL AND h.tools=0 AND h.uncertain=0`)
    .run(Date.now(),actor,owner);
}

// A clean close permits one explicit inbox.get. The original two-minute recovery
// deadline still allows a directed wake, never a general poll or a new pairing.
export function returnUnused(db:DatabaseSync,actor:string,owner:string,connection:string,generation=0){
  db.prepare(`INSERT OR IGNORE INTO work_returned_claims(msg,actor,owner,connection,generation)
    SELECT h.msg,h.actor,h.owner,?,? FROM work_handling h JOIN delivery d USING(msg,actor)
      JOIN messages m ON m.id=h.msg JOIN work_reads rd USING(msg,actor)
    WHERE h.actor=? AND h.owner=? AND h.previous_owner IS NULL AND h.resumed_at IS NULL
      AND h.tools=0 AND h.uncertain=0 AND h.worker_pid IS NULL AND h.progress_at IS NULL
      AND m.kind='message' AND m.task_id IS NULL AND m.state!='cancelled' AND d.state='stored'
      AND rd.replied_at IS NULL AND NOT EXISTS(SELECT 1 FROM work_mail_tests WHERE msg=h.msg)
      AND NOT EXISTS(SELECT 1 FROM work_discussion WHERE msg=h.msg)`).run(connection,generation,actor,owner);
}

export function available(db:DatabaseSync,actor:string,receiver:Receiver,bound:number,exact:boolean,limit:number,requested=false){
  const {owner,task,catchUp,chat}=receiver;
  const textOnly=chat?`AND m.kind='message' AND m.task_id IS NULL AND m.image_id IS NULL
    ${chat.direct||receiver.continuation&&chat.offer?.humanDm?"AND m.sender_id='user' AND r.kind='dm'":''}
    AND NOT EXISTS(SELECT 1 FROM work_attachments f WHERE f.msg=m.id)
    AND ($exact OR (m.room_id=$room AND m.id>$last)) AND ${currentTurn('m','$now')}` : '';
  const live=receiver.continuation||chat?.direct?undefined:{actor:'d.actor',clock:'$now'};
  const tests=withoutWakeTest('m',hasWakeTests(db),live);
  // A scheduled poll cannot verify receipt of an email. Leave the test for its exact-ID reader.
  const rows=db.prepare(`SELECT m.* FROM delivery d JOIN messages m ON m.id=d.msg JOIN rooms r ON r.id=m.room_id
    JOIN members a ON a.actor=d.actor AND a.room=r.id ${handlingJoins}
    LEFT JOIN work_returned_claims c ON c.msg=h.msg AND c.actor=h.actor AND c.owner=h.owner
    WHERE d.actor=$actor AND (m.sender_id!='automation' OR $coordinated AND EXISTS(
      SELECT 1 FROM work_scheduled_mail g JOIN work_connections c ON c.actor=g.actor AND c.id=g.connection
      JOIN work_identity i ON i.id=c.id AND i.generation=g.generation
      WHERE g.msg=d.msg AND g.actor=d.actor AND g.connection=$connection AND g.generation=$generation
        AND g.deadline>$now AND c.paired_at IS NOT NULL))
    AND ${eligible} AND ($task IS NULL OR m.task_id=$task) ${textOnly}
    AND (c.owner IS NULL OR ($exact AND c.connection=$connection AND c.generation=$generation AND $task IS NULL))
    AND (CASE WHEN $exact THEN d.msg=$bound ELSE (d.msg>$bound OR ($back AND h.owner IS NOT $owner))
      AND NOT EXISTS (SELECT 1 FROM work_mail_tests WHERE msg=d.msg) AND ${tests} AND ${currentTurn('m','$now')} END)
    AND ((d.state='stored' AND (h.owner=$owner OR (h.owner IS NULL AND ${idle})
      OR ($requested AND ${idle} AND h.progress_at IS NULL AND h.resumed_at IS NULL AND h.worker_pid IS NULL
        AND c.owner IS NOT NULL))) OR
      (h.resumed_at IS NULL AND ${idle} AND ${due('$now')}))
    ORDER BY d.msg LIMIT $limit`).all({actor,owner,task:task??null,back:Number(catchUp),bound,exact:Number(exact),
      ...(chat?{room:chat.room??null,last:chat.after}:{}),
      coordinated:Number(coordinating()),requested:Number(exact&&requested&&catchUp&&!task),connection:receiver.connection??null,
      generation:receiver.generation??0,now:Date.now(),limit:chat?1:limit});
  // A text-only job can never share a page (or a tool context) with a human request.
  const first=rows.findIndex(m=>m.sender_id==='automation');
  return first<0?rows:rows.slice(0,Math.max(1,first));
}

export function take(db:DatabaseSync,actor:string,owner:string,ids:number[]){
  const update=db.prepare(`INSERT INTO work_handling(msg,actor,owner,resumed_at)
    SELECT d.msg,d.actor,?,CASE WHEN rd.read_at IS NOT NULL AND rd.read_at+120000<=? THEN ? END
    FROM delivery d LEFT JOIN work_reads rd USING(msg,actor) WHERE d.actor=? AND d.msg=?
    ON CONFLICT(msg,actor) DO UPDATE SET previous_owner=work_handling.owner,owner=excluded.owner,
      resumed_at=CASE WHEN work_handling.owner IS NOT NULL THEN ? ELSE excluded.resumed_at END
    WHERE work_handling.owner IS NOT excluded.owner`);
  const now=Date.now();
  for(const id of ids)update.run(owner,now,now,actor,id,now);
}

export function withoutMailTest(db:DatabaseSync){
  const legacy=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='work_mail_routes'").get();
  return `NOT EXISTS(SELECT 1 FROM work_mail_tests WHERE msg IN (m.id,m.reply_to))${legacy?
    ' AND NOT EXISTS(SELECT 1 FROM work_mail_routes WHERE test_msg IN (m.id,m.reply_to))':''}`;
}

export function standby(db:DatabaseSync,actor:string,room?:string){
  const now=Date.now();
  const last=db.prepare(`SELECT max(m.created_at) last FROM messages m
    JOIN rooms r ON r.id=m.room_id AND NOT r.archived
    JOIN members a ON a.room=r.id AND a.actor=$actor
    WHERE ($room IS NULL OR r.id=$room) AND m.kind='message' AND m.state!='cancelled'
    AND m.sender_id!='automation' AND NOT EXISTS(
      SELECT 1 FROM messages original WHERE original.id=m.reply_to AND original.sender_id='automation')
    AND ${enabled('a.actor','a.room')} AND ${withoutWakeTest('m',hasWakeTests(db))}
    AND ${withoutMailTest(db)}
    AND NOT EXISTS(SELECT 1 FROM work_scheduled_mail WHERE msg IN (m.id,m.reply_to))
    AND m.created_at>$since
    AND NOT EXISTS(SELECT 1 FROM work_discussion t JOIN group_rounds g ON g.root=t.root
      WHERE t.msg IN (m.id,m.reply_to) AND NOT EXISTS(
        SELECT 1 FROM work_discussion latest WHERE latest.root=t.root AND latest.expires>$clock
        AND latest.msg=(SELECT id FROM messages WHERE room_id=m.room_id AND kind='message' ORDER BY id DESC LIMIT 1)))
    AND (m.sender_id=$actor OR EXISTS(SELECT 1 FROM delivery d WHERE d.actor=$actor AND d.msg=m.id
      AND d.state!='cancelled'))`).get({actor,room:room??null,since:now-600000,clock:now})?.last;
  const active_until=last==null?null:Number(last)+600000;
  return {active_until,wait_ms:Math.max(0,Math.min(20000,Number(active_until)-now))};
}

function denied():never{
  throw new UnionError('INVALID_ARGUMENT', 'This delivery is unavailable in this context. Use the context that claimed it. If that context closed without action, call inbox.get with the exact message_id once and reply only if returned. Never replay work.', { reason:'WORK_DELIVERY_UNAVAILABLE' });
}

export function checkOwner(db:DatabaseSync,actor:string,owner:string|undefined,i:Row){
  const id=i.action==='send'?i.reply_to:['ack','typing'].includes(String(i.action))?i.message_id:undefined;
  if(id!=null){
    const row=db.prepare(`SELECT h.owner,rd.replied_at,d.state,m.state original,m.task_id,m.room_id FROM messages m
      LEFT JOIN delivery d ON m.id=d.msg AND d.actor=? ${handlingJoins} WHERE m.id=?`).get(actor,Number(id));
    if(!row||row.original==='cancelled'||row.state==='cancelled'||row.state==='ignored')denied();
    const scheduled=db.prepare('SELECT deadline FROM work_scheduled_mail WHERE actor=? AND msg=?').get(actor,Number(id));
    if(scheduled&&(!owner||row.owner!==owner||Number(scheduled.deadline)<=Date.now()||
      (i.action==='send'&&i.ack_reply!==true)))denied();
    // The message contract reserves omission for a follow-up. An explicit flag is a delivery response.
    const followUp=i.action==='send'&&i.ack_reply===undefined;
    if(row.owner!=null&&(row.owner!==owner||row.replied_at!=null&&!followUp||
      db.prepare("SELECT 1 FROM work_silent WHERE actor=? AND room IN ('',?)").get(actor,row.room_id)))denied();
    if(row.owner===owner)return;
  }
  if(owner&&db.prepare('SELECT 1 FROM work_handling WHERE actor=? AND previous_owner=?').get(actor,owner))denied();
  if(i.action==='read'&&db.prepare(`SELECT 1 FROM work_handling h JOIN messages m ON h.msg=m.id
    JOIN delivery d USING(msg,actor) WHERE h.actor=? AND m.room_id=? AND h.msg<=? AND d.state='stored'
    AND h.owner IS NOT NULL AND h.owner IS NOT ?`).get(actor,String(i.room_id),Number(i.through),owner??null))denied();
  if(i.action==='report'&&db.prepare(`SELECT 1 FROM work_handling h JOIN messages m ON h.msg=m.id
    WHERE h.actor=? AND m.task_id=? AND m.kind='plan' AND h.owner IS NOT NULL AND h.owner IS NOT ?`)
    .get(actor,String(i.task_id),owner??null))denied();
}

export function toolStarted(db:DatabaseSync,actor:string,receiver:Receiver,guard:()=>void){
  db.exec('BEGIN IMMEDIATE');
  try{
    guard();
    const {owner}=receiver;
    checkOwner(db,actor,owner,{});
    const changed=db.prepare(`UPDATE work_handling SET tools=tools+1,worker_pid=? WHERE actor=? AND owner=?
      AND msg IN(SELECT d.msg FROM delivery d JOIN messages m ON m.id=d.msg JOIN rooms r ON r.id=m.room_id
        JOIN members a ON a.actor=d.actor AND a.room=r.id ${handlingJoins}
        WHERE h.owner=? AND h.uncertain=0 AND ${eligible})`).run(process.pid,actor,owner,owner);
    if(receiver.exact&&!changed.changes)denied();
    db.exec('COMMIT');
  }finally{if(db.isTransaction)db.exec('ROLLBACK')}
}

export function toolFinished(db:DatabaseSync,actor:string,owner:string,uncertain:boolean){
  db.prepare(`UPDATE work_handling SET tools=tools-1,progress_at=?,uncertain=max(uncertain,?)
    WHERE actor=? AND owner=? AND tools>0`).run(Date.now(),Number(uncertain),actor,owner);
}
