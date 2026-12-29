import type {DatabaseSync} from 'node:sqlite';
import {currentTurn,enabled,handling,handlingJoins,markReminder,reminderDue} from './work-handling.js';
import {hasWakeTests,withoutWakeTest} from './work-wake-test.js';
export {enabled};

type Row=Record<string,unknown>;

export function installRecovery(db:DatabaseSync){
  db.exec(`
    CREATE TABLE IF NOT EXISTS work_silent(actor TEXT,room TEXT,PRIMARY KEY(actor,room));
    CREATE TABLE IF NOT EXISTS work_watch(ticket TEXT PRIMARY KEY,actor TEXT,kind TEXT,room TEXT,owner TEXT);
    CREATE INDEX IF NOT EXISTS work_watch_actor ON work_watch(actor,kind);
    CREATE TABLE IF NOT EXISTS work_recovery(
      actor TEXT,msg INTEGER REFERENCES messages(id) ON DELETE CASCADE,room TEXT,kind TEXT,created INTEGER,
      source INTEGER,owner TEXT,due INTEGER,notified INTEGER DEFAULT 0,reminders INTEGER DEFAULT 0,
      manual INTEGER DEFAULT 0,read_reminded INTEGER DEFAULT 0,PRIMARY KEY(actor,msg));
    CREATE INDEX IF NOT EXISTS work_recovery_due ON work_recovery(actor,kind,due);
    CREATE TRIGGER IF NOT EXISTS recovery_manual AFTER INSERT ON work_notifications BEGIN
      INSERT OR IGNORE INTO work_recovery(actor,msg,room,kind,created,source,owner)
        SELECT new.actor,new.msg,new.room,new.kind,new.created,new.id,s.id FROM work_event_links s
        WHERE s.actor=new.actor AND s.kind=new.kind AND (s.room IS NULL OR s.room=new.room)
          AND s.id IS NOT NULL AND s.ticket NOT LIKE 'auto:%' AND s.expires>new.created LIMIT 1;
    END;
    CREATE TRIGGER IF NOT EXISTS reminder_dispatch BEFORE UPDATE OF sent_at ON work_event_logs
      WHEN new.sent_at IS NOT NULL AND EXISTS(SELECT 1 FROM work_event_links s
        WHERE s.id=new.subscription AND s.pending=-new.msg AND s.actor=new.actor)
        AND EXISTS(SELECT 1 FROM work_reads WHERE msg=new.msg AND actor=new.actor) BEGIN
      INSERT INTO work_handling(msg,actor,reminded_at)
        SELECT d.msg,d.actor,new.sent_at FROM delivery d JOIN messages m ON m.id=d.msg JOIN rooms r ON r.id=m.room_id
        JOIN members b ON b.room=r.id AND b.actor=d.actor ${handlingJoins}
        WHERE d.actor=new.actor AND d.msg=new.msg AND ${reminderDue('new.sent_at')}
        ON CONFLICT(msg,actor) DO UPDATE SET reminded_at=excluded.reminded_at;
      SELECT CASE WHEN changes()=0 THEN RAISE(ABORT,'Reminder no longer due') END;
    END;
    CREATE TRIGGER IF NOT EXISTS recovery_watch AFTER UPDATE OF verified ON work_event_links
      WHEN new.ticket LIKE 'auto:%' AND new.id IS NOT NULL BEGIN
      INSERT OR REPLACE INTO work_watch VALUES(new.ticket,new.actor,new.kind,new.room,new.owner);
    END;
    INSERT OR IGNORE INTO work_watch SELECT ticket,actor,kind,room,owner FROM work_event_links
      WHERE ticket LIKE 'auto:%' AND id IS NOT NULL;
    CREATE TRIGGER IF NOT EXISTS recovery_skip_silent BEFORE INSERT ON work_notifications
      WHEN NOT (${enabled('new.actor','new.room')}) BEGIN
      SELECT RAISE(IGNORE);
    END;
    CREATE TRIGGER IF NOT EXISTS recovery_capture AFTER INSERT ON work_notifications
      WHEN new.kind IN ('work.direct_message','work.mentioned') AND ${enabled('new.actor','new.room')} BEGIN
      INSERT OR IGNORE INTO work_recovery(actor,msg,room,kind,created,source,owner,due)
        SELECT new.actor,new.msg,new.room,new.kind,new.created,new.id,w.owner,new.created
        FROM work_watch w WHERE w.actor=new.actor AND w.kind=new.kind AND (w.room IS NULL OR w.room=new.room) LIMIT 1;
    END;
    CREATE TRIGGER IF NOT EXISTS recovery_assignment AFTER INSERT ON work_notifications
      WHEN new.kind IN ('work.task_assigned','work.steer','work.message_created') BEGIN
      INSERT OR IGNORE INTO work_recovery(actor,msg,room,kind,created,source,owner,due)
        SELECT new.actor,new.msg,new.room,new.kind,new.created,new.id,w.owner,new.created
        FROM work_watch w WHERE w.actor=new.actor AND w.kind=new.kind AND (w.room IS NULL OR w.room=new.room) LIMIT 1;
    END;
    CREATE TRIGGER IF NOT EXISTS recovery_cancel AFTER UPDATE OF secret,archived ON agents
      WHEN new.archived OR new.secret IS NOT old.secret BEGIN
      DELETE FROM work_watch WHERE actor=old.id;
      DELETE FROM work_recovery WHERE actor=old.id;
    END;
    CREATE TRIGGER IF NOT EXISTS recovery_epoch AFTER DELETE ON work_event_epochs BEGIN
      DELETE FROM work_watch WHERE actor=old.actor;
      DELETE FROM work_recovery WHERE actor=old.actor;
    END;
    CREATE TRIGGER IF NOT EXISTS recovery_leave AFTER DELETE ON members BEGIN
      DELETE FROM work_watch WHERE actor=old.actor AND room=old.room;
      DELETE FROM work_recovery WHERE actor=old.actor AND room=old.room;
      DELETE FROM work_silent WHERE actor=old.actor AND room=old.room;
    END;
    CREATE TRIGGER IF NOT EXISTS recovery_archive AFTER UPDATE OF archived ON rooms WHEN new.archived BEGIN
      DELETE FROM work_watch WHERE room=old.id;
      DELETE FROM work_recovery WHERE room=old.id;
    END;
    CREATE TRIGGER IF NOT EXISTS recovery_opt AFTER INSERT ON work_event_preferences BEGIN
      DELETE FROM work_watch WHERE actor=new.actor AND kind NOT IN (SELECT value FROM json_each(new.events));
      DELETE FROM work_recovery WHERE actor=new.actor AND kind NOT IN (SELECT value FROM json_each(new.events));
    END;
    CREATE TRIGGER IF NOT EXISTS recovery_ack AFTER UPDATE OF state ON delivery WHEN new.state!='stored' BEGIN
      UPDATE work_recovery SET due=NULL WHERE actor=new.actor AND msg=new.msg;
    END;
  `);
}

export function unwatch(db:DatabaseSync,ticket:string){
  db.prepare(`DELETE FROM work_recovery AS q WHERE EXISTS (SELECT 1 FROM work_watch w WHERE w.ticket=?
    AND w.actor=q.actor AND w.kind=q.kind AND (w.room IS NULL OR w.room=q.room))`).run(ticket);
  db.prepare('DELETE FROM work_watch WHERE ticket=?').run(ticket);
}

export function mute(db:DatabaseSync,actor:string,room:string,silent:boolean){
  if(!silent){db.prepare('DELETE FROM work_silent WHERE actor=? AND room=?').run(actor,room);return}
  db.exec('BEGIN IMMEDIATE');
  try{
    db.prepare('INSERT OR IGNORE INTO work_silent VALUES(?,?)').run(actor,room);
    if(!room&&db.prepare("SELECT 1 FROM sqlite_master WHERE name='work_wake'").get())
      db.prepare("DELETE FROM work_wake WHERE actor=? AND subscription LIKE 'wss:dots:%'").run(actor);
    for(const table of ['work_notifications','work_recovery','work_wake_pending']){
      if(db.prepare('SELECT 1 FROM sqlite_master WHERE type=\'table\' AND name=?').get(table))
        db.prepare(`DELETE FROM ${table} WHERE actor=? AND (?='' OR room=?)`).run(actor,room,room);
    }
    db.exec('COMMIT');
  }finally{if(db.isTransaction)db.exec('ROLLBACK')}
}

export function wakeAllowed(db:DatabaseSync,actor:string,msg:number,now:number){
  const row=db.prepare(`SELECT rd.read_at,d.state FROM delivery d JOIN messages m ON m.id=d.msg
    JOIN rooms r ON r.id=m.room_id JOIN members b ON b.room=r.id AND b.actor=d.actor
    JOIN agents a ON a.id=d.actor AND NOT a.archived
    LEFT JOIN work_reads rd ON rd.actor=d.actor AND rd.msg=d.msg
    WHERE d.actor=? AND d.msg=? AND d.state IN ('stored','read','adopted') AND NOT r.archived AND m.state!='cancelled'
    AND NOT EXISTS(SELECT 1 FROM work_wake_decisions q WHERE q.actor=d.actor AND q.msg=d.msg AND q.state IN ('refused','unknown','stopped','failed'))
    AND m.created_at>? AND rd.replied_at IS NULL AND ${currentTurn('m','$now')}
    AND ${withoutWakeTest('m',hasWakeTests(db),{actor:'d.actor',clock:'$now'})}
    AND ${enabled('d.actor','m.room_id')}`).get({now},actor,msg,now-86400000);
  return !!row&&(row.read_at==null?row.state==='stored':handling(db,actor,msg,now).resume);
}

// Negative keys distinguish recoveries from the monotonically increasing notification cursor.
export const recoveryNext=`SELECT -q.msg FROM work_recovery q
  JOIN delivery d ON d.actor=q.actor AND d.msg=q.msg
  JOIN messages m ON m.id=q.msg AND m.state!='cancelled'
  JOIN rooms r ON r.id=q.room AND NOT r.archived
  JOIN members b ON b.room=q.room AND b.actor=q.actor
  ${handlingJoins}
  WHERE q.actor=s.actor AND q.kind=s.kind AND ((q.owner=s.owner AND s.ticket LIKE 'auto:%') OR q.owner=s.id)
    AND q.source<=s.position AND (s.room IS NULL OR s.room=q.room)
    AND q.created>$clock-86400000 AND ${enabled('q.actor','q.room')}
    AND rd.replied_at IS NULL AND ${currentTurn('m','$clock')}
    AND ${withoutWakeTest('m',true,{actor:'q.actor',clock:'$clock'})}
    AND ((s.ticket LIKE 'auto:%' AND d.state='stored' AND q.due<=$clock AND rd.read_at IS NULL
        AND (q.manual=1 OR q.notified=0 OR (q.reminders<2 AND q.created>$clock-1800000)))
      OR (q.read_reminded=0 AND ${reminderDue('$clock')}))
    ORDER BY q.due,q.msg LIMIT 1`;

export function advanceRecovery(db:DatabaseSync,actor:string,msg:number,now:number,ok:boolean){
  markReminder(db,actor,msg,now);
  db.prepare(`UPDATE work_recovery SET notified=1,reminders=reminders+notified,manual=0,
      read_reminded=EXISTS(SELECT 1 FROM work_handling WHERE actor=? AND msg=? AND reminded_at IS NOT NULL),
      due=CASE WHEN ?=0 THEN NULL WHEN notified=0 THEN ?+180000
        WHEN reminders=0 THEN max(created+600000,?+180000) ELSE ?+180000 END
    WHERE actor=? AND msg=?`).run(actor,msg,Number(ok),now,now,now,actor,msg);
}

export function deliveryStatus(row:Row,now:number){
  if(row.state==='cancelled')return 'cancelled';
  if(row.reply_at||row.replied_at)return 'replied';
  if(row.state==='ignored')return 'ignored';
  if(row.state==='read'||row.state==='adopted')return 'acknowledged';
  if(Number(row.replying_until)>now)return 'processing';
  if(row.blocked||row.wake_stop==='stopped')return 'blocked';
  if(row.wake_stop)return 'failed';
  if(row.error&&!row.retry_at)return 'failed';
  if(row.read_at)return 'retrieved';
  if(row.state==null)return row.sent_at?'notified':'pending';
  if(now-Number(row.created_at)>=1800000)return 'failed';
  if(now-Number(row.created_at)>=60000)return 'delayed';
  return row.sent_at?'notified':'pending';
}
