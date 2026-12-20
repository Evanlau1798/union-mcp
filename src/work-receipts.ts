import {attachTurnOrder} from './work-discussion.js';
import type { DatabaseSync } from 'node:sqlite';
import {deliveryStatus,enabled} from './work-recovery.js';
import type { Row } from './work-data.js';
import {handling,installHandling} from './work-handling.js';

// Retrieval is distinct from acknowledgement. A crashed client can still recover pending mail.
export function installReceipts(db: DatabaseSync) {
  installHandling(db);
  const upgrade = !db.prepare("SELECT 1 FROM sqlite_master WHERE name='work_reads'").get();
  db.exec(`
    CREATE TABLE IF NOT EXISTS work_reads(
      msg INTEGER, actor TEXT, read_at INTEGER NOT NULL, replying_until INTEGER, replied_at INTEGER,
      PRIMARY KEY(msg,actor), FOREIGN KEY(msg,actor) REFERENCES delivery(msg,actor) ON DELETE CASCADE);
    CREATE TRIGGER IF NOT EXISTS work_read_ack AFTER UPDATE OF state ON delivery
      WHEN new.state IN ('read','adopted') AND new.actor NOT IN ('user','codex') BEGIN
      INSERT OR IGNORE INTO work_reads(msg,actor,read_at) VALUES(new.msg,new.actor,CAST(unixepoch('subsec')*1000 AS INTEGER));
    END;
    CREATE TRIGGER IF NOT EXISTS work_read_reply AFTER INSERT ON messages
      WHEN new.reply_to IS NOT NULL AND new.kind='message' AND new.sender_id NOT IN ('user','codex') BEGIN
      INSERT INTO work_reads(msg,actor,read_at,replied_at)
        SELECT d.msg,d.actor,new.created_at,new.created_at FROM delivery d JOIN messages m ON d.msg=m.id
        WHERE d.msg=new.reply_to AND d.actor=new.sender_id AND m.room_id=new.room_id AND d.state!='cancelled'
        ON CONFLICT(msg,actor) DO UPDATE SET replying_until=NULL,replied_at=coalesce(replied_at,new.created_at);
    END;
    CREATE TRIGGER IF NOT EXISTS work_read_revision AFTER INSERT ON work_reads BEGIN
      UPDATE config SET rev=rev+1;
    END;
    CREATE TRIGGER IF NOT EXISTS work_typing_reset AFTER UPDATE OF secret,archived ON agents
      WHEN new.archived OR new.secret IS NOT old.secret BEGIN
      UPDATE work_reads SET replying_until=NULL WHERE actor=new.id AND replying_until IS NOT NULL;
    END;
  `);
  if (upgrade) db.exec(`INSERT OR IGNORE INTO work_reads(msg,actor,read_at,replied_at)
    SELECT d.msg,d.actor,min(r.created_at),min(r.created_at) FROM messages r
    JOIN delivery d ON d.msg=r.reply_to AND d.actor=r.sender_id JOIN messages m ON m.id=d.msg
    WHERE r.kind='message' AND r.room_id=m.room_id AND m.kind='message'
      AND d.actor NOT IN ('user','codex') AND d.state!='cancelled' AND r.state!='cancelled'
    GROUP BY d.msg,d.actor`);
}

export function recordRetrieval(db: DatabaseSync, actor: string, ids: number[]) {
  if (!ids.length) return;
  db.prepare(`INSERT OR IGNORE INTO work_reads(msg,actor,read_at)
    SELECT d.msg,d.actor,? FROM delivery d JOIN messages m ON d.msg=m.id
    JOIN members a ON a.actor=d.actor AND a.room=m.room_id
    WHERE d.actor=? AND d.msg IN (SELECT value FROM json_each(?))
      AND d.state!='cancelled' AND m.state!='cancelled' AND m.kind IN ('message','plan','steer','stop')`)
    .run(Date.now(),actor,JSON.stringify(ids));
}

export function attachReceipts(db: DatabaseSync, messages: Row[]) {
  const chat = new Map(messages.filter(m => m.kind==='message' && m.state!=='cancelled')
    .map(m => [m.id,m]));
  if (!chat.size) return;
  attachTurnOrder(db,chat);
  const history=new Map<string,Row>();
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='work_recovery'").get()){
    const rows=db.prepare(`SELECT l.msg,l.actor,l.created created_at,l.sent_at,l.error,l.retry_at,
      NOT (${enabled('l.actor','l.room')}) blocked,coalesce(q.reminders,max(0,l.attempts-1)) reminders
      FROM work_event_logs l LEFT JOIN work_recovery q ON q.actor=l.actor AND q.msg=l.msg
      WHERE l.msg IN (SELECT value FROM json_each(?)) ORDER BY l.rowid`).all(JSON.stringify([...chat.keys()]));
    for(const row of rows)history.set(row.msg+':'+row.actor,row);
  }
  const rows = db.prepare(`SELECT d.msg,d.actor,d.state,r.read_at,r.replying_until,r.replied_at
    FROM delivery d LEFT JOIN work_reads r USING(msg,actor)
    WHERE d.msg IN (SELECT value FROM json_each(?)) AND d.state!='cancelled' AND d.actor NOT IN ('user','codex')
    ORDER BY d.msg,d.actor`).all(JSON.stringify([...chat.keys()]));
  const now=Date.now();
  for (const {msg,actor,state,read_at,replying_until,replied_at} of rows) {
    const list=(chat.get(msg)!.receipts ??= []) as Row[];
    const log=history.get(msg+':'+actor);
    const extra=log?{status:deliveryStatus({...log,state,read_at,replying_until,replied_at},now),reminders:log.reminders}:{};
    const info=read_at!=null?handling(db,String(actor),Number(msg),now):undefined;
    list.push({actor,...extra,...(info?.progress_at&&{progress_at:info.progress_at}),...(info?.resumed_at&&{resumed_at:info.resumed_at}),
      ...(info?.reminded_at&&{reminded_at:info.reminded_at}),
      ...(info?.working&&{working:true,status:'processing'}),...(info?.attention&&{attention:true,status:'failed'}),
      ...(read_at!=null ? {read_at} : (state==='read'||state==='adopted') && {read:true}),...(replied_at!=null && {replied_at}),
      ...(Number(replying_until)>now && replied_at==null && {replying_until})});
  }
  const incoming=[...chat.values()].filter(m=>m.sender_id!=='user'&&m.sender_id!=='codex').map(m=>m.id);
  if(!incoming.length)return;
  const seen=db.prepare(`SELECT m.id,a.seen,min(r.created_at) replied FROM messages m
    JOIN members a ON a.room=m.room_id AND a.actor='user'
    JOIN rooms g ON g.id=m.room_id AND (g.kind='group' OR (g.kind='dm' AND instr(':'||g.dm||':',':user:')>0))
    LEFT JOIN messages r ON r.reply_to=m.id AND r.room_id=m.room_id AND r.sender_id='user' AND r.state!='cancelled'
    WHERE m.id IN (SELECT value FROM json_each(?)) GROUP BY m.id`).all(JSON.stringify(incoming));
  for(const r of seen){
    const list=(chat.get(r.id)!.receipts??=[]) as Row[];
    list.push({actor:'user',...(Number(r.seen)>=Number(r.id)&&{read:true}),...(r.replied!=null&&{replied_at:r.replied})});
  }
}
