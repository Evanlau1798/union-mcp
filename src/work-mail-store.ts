import type {DatabaseSync} from 'node:sqlite';
import {connections} from './work-connections.js';
import {install,activeAgent} from './work-events-monitor.js';
import {currentTurn,enabled,handlingJoins} from './work-handling.js';
import {withoutWakeTest} from './work-wake-test.js';

export const day=86400000;
const installed=new WeakSet<DatabaseSync>();
export function initMail(db:DatabaseSync){
  if(installed.has(db))return;
  install(db);
  connections(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS work_mail_routes(
      actor TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE, account_id TEXT NOT NULL,sender_key TEXT NOT NULL,
      recipient BLOB NOT NULL, masked TEXT NOT NULL, delay_seconds INTEGER NOT NULL, enabled INTEGER DEFAULT 0,
      test_msg INTEGER, proof TEXT, expires_at INTEGER, retrieved_at INTEGER, verified_at INTEGER);
    CREATE TABLE IF NOT EXISTS work_mail_attempts(
      id INTEGER PRIMARY KEY AUTOINCREMENT,actor TEXT NOT NULL, sender_key TEXT NOT NULL,
      msg INTEGER, kind TEXT, created INTEGER NOT NULL, result TEXT NOT NULL, level INTEGER, next_at INTEGER);
    CREATE INDEX IF NOT EXISTS work_mail_actor ON work_mail_attempts(actor,created);
    CREATE INDEX IF NOT EXISTS work_mail_account ON work_mail_attempts(sender_key,created);
    INSERT OR IGNORE INTO work_mail_tests SELECT msg FROM work_mail_attempts JOIN messages ON messages.id=msg WHERE work_mail_attempts.kind='test';
    CREATE TRIGGER IF NOT EXISTS mail_test_marker AFTER INSERT ON work_mail_routes BEGIN
      INSERT OR IGNORE INTO work_mail_tests VALUES(new.test_msg);
    END;
    CREATE TABLE IF NOT EXISTS work_mail_versions(
      actor TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,version INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS mail_new_version AFTER INSERT ON work_mail_routes BEGIN
      INSERT INTO work_mail_versions VALUES(new.actor,1) ON CONFLICT(actor) DO UPDATE SET version=version+1;
    END;
    CREATE TRIGGER IF NOT EXISTS mail_activation_version AFTER UPDATE OF enabled ON work_mail_routes BEGIN
      INSERT INTO work_mail_versions VALUES(new.actor,1) ON CONFLICT(actor) DO UPDATE SET version=version+1;
    END;
    CREATE TABLE IF NOT EXISTS work_mail_consent(
      actor TEXT PRIMARY KEY REFERENCES work_mail_routes(actor) ON DELETE CASCADE, test_msg INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS mail_end_consent AFTER UPDATE OF proof ON work_mail_routes
      WHEN new.proof IS NULL BEGIN
      DELETE FROM work_mail_consent WHERE actor=new.actor;
    END;
    CREATE TRIGGER IF NOT EXISTS mail_identity_changed AFTER UPDATE OF generation ON work_identity
      WHEN new.generation!=old.generation BEGIN
      UPDATE work_mail_routes SET proof=NULL,expires_at=NULL
        WHERE actor=(SELECT actor FROM work_connections WHERE id=new.id) AND proof IS NOT NULL;
    END;
    CREATE TABLE IF NOT EXISTS work_mail_pending(
      actor TEXT REFERENCES work_mail_routes(actor) ON DELETE CASCADE,
      msg INTEGER REFERENCES messages(id) ON DELETE CASCADE,room TEXT,created INTEGER,
      kind TEXT NOT NULL,batch INTEGER,PRIMARY KEY(actor,msg));
    CREATE INDEX IF NOT EXISTS work_mail_age ON work_mail_pending(created);
    -- One-shot sockets close after dispatch. Keep that fact until the mail item itself is gone.
    CREATE TABLE IF NOT EXISTS work_mail_notified(
      actor TEXT, msg INTEGER, PRIMARY KEY(actor,msg),
      FOREIGN KEY(actor,msg) REFERENCES work_mail_pending(actor,msg) ON DELETE CASCADE);
    CREATE TRIGGER IF NOT EXISTS mail_wake BEFORE INSERT ON work_event_logs WHEN new.sent_at IS NOT NULL BEGIN
      INSERT OR IGNORE INTO work_mail_notified SELECT actor,msg FROM work_mail_pending
        WHERE actor=new.actor AND msg=new.msg;
    END;
    CREATE TRIGGER IF NOT EXISTS mail_capture AFTER INSERT ON delivery WHEN new.state='stored' BEGIN
      INSERT OR IGNORE INTO work_mail_pending(actor,msg,room,created,kind)
        SELECT new.actor,new.msg,m.room_id,m.created_at,'unread' FROM work_mail_routes s
        JOIN messages m ON m.id=new.msg JOIN rooms r ON r.id=m.room_id
        JOIN members b ON b.actor=new.actor AND b.room=r.id
        WHERE s.actor=new.actor AND s.enabled=1 AND s.verified_at IS NOT NULL AND NOT r.archived
        AND m.kind IN ('message','plan','steer') AND m.sender_id!=new.actor AND m.state!='cancelled'
        AND ${enabled('new.actor','m.room_id')};
    END;
    CREATE TRIGGER IF NOT EXISTS mail_read AFTER INSERT ON work_reads BEGIN
      UPDATE work_mail_pending SET kind='read',batch=NULL WHERE actor=new.actor AND msg=new.msg;
      UPDATE work_mail_routes SET retrieved_at=new.read_at WHERE actor=new.actor AND test_msg=new.msg
        AND proof IS NOT NULL AND new.replied_at IS NULL
        AND EXISTS (SELECT 1 FROM delivery WHERE actor=new.actor AND msg=new.msg AND state='stored');
    END;
    CREATE TRIGGER IF NOT EXISTS mail_drop AFTER DELETE ON delivery BEGIN
      DELETE FROM work_mail_pending WHERE msg=old.msg AND actor=old.actor;
    END;
    CREATE TRIGGER IF NOT EXISTS mail_state AFTER UPDATE OF actor,state ON delivery
      WHEN old.actor!=new.actor OR new.state IN ('ignored','cancelled') BEGIN
      DELETE FROM work_mail_pending WHERE msg=old.msg AND actor=old.actor;
    END;
    CREATE TRIGGER IF NOT EXISTS mail_silence AFTER INSERT ON work_silent BEGIN
      DELETE FROM work_mail_pending WHERE actor=new.actor AND (new.room='' OR room=new.room);
      UPDATE work_mail_routes SET proof=NULL WHERE actor=new.actor
        AND (new.room='' OR test_msg IN (SELECT id FROM messages WHERE room_id=new.room));
    END;
    CREATE TRIGGER IF NOT EXISTS mail_archive AFTER UPDATE OF archived ON rooms WHEN new.archived BEGIN
      DELETE FROM work_mail_pending WHERE room=new.id;
      UPDATE work_mail_routes SET proof=NULL WHERE test_msg IN (SELECT id FROM messages WHERE room_id=new.id);
    END;
    CREATE TRIGGER IF NOT EXISTS mail_leave AFTER DELETE ON members BEGIN
      DELETE FROM work_mail_pending WHERE room=old.room AND actor=old.actor;
    END;
    CREATE TRIGGER IF NOT EXISTS mail_disable AFTER UPDATE OF enabled ON work_mail_routes WHEN NOT new.enabled BEGIN
      DELETE FROM work_mail_pending WHERE actor=new.actor;
    END;
    CREATE TRIGGER IF NOT EXISTS mail_revoke AFTER UPDATE OF archived,secret ON agents
      WHEN new.archived OR new.secret IS NOT old.secret BEGIN
      DELETE FROM work_mail_routes WHERE actor=new.id;
    END;
    CREATE TRIGGER IF NOT EXISTS mail_disconnect AFTER DELETE ON work_connections BEGIN
      DELETE FROM work_mail_routes WHERE actor=old.actor;
    END;
  `);
  if(!db.isTransaction)installed.add(db);
}

export function transaction<T>(db:DatabaseSync,fn:()=>T){
  db.exec('BEGIN IMMEDIATE');
  try{
    const result=fn();
    db.exec('COMMIT');
    return result;
  }finally{if(db.isTransaction)db.exec('ROLLBACK')}
}

export const eligible=`FROM work_mail_pending q
  JOIN work_mail_routes s ON s.actor=q.actor AND s.enabled AND s.verified_at IS NOT NULL
  JOIN agents a ON a.id=q.actor AND ${activeAgent}
  JOIN delivery d ON d.msg=q.msg AND d.actor=q.actor AND d.state NOT IN ('cancelled','ignored')
  JOIN messages m ON m.id=q.msg AND m.state!='cancelled' AND m.room_id=q.room
  JOIN rooms r ON r.id=q.room AND NOT r.archived
  JOIN members b ON b.room=r.id AND b.actor=q.actor
  ${handlingJoins}
  LEFT JOIN work_mail_attempts last ON last.id=q.batch
  WHERE q.actor=$actor AND q.created>$now-86400000 AND ${enabled('q.actor','q.room')}
  AND rd.replied_at IS NULL
  AND ${currentTurn('m','$now')}
  AND ${withoutWakeTest('m',true)}
  AND (m.kind='message' OR (ht.agent_id=q.actor AND ht.status IN ('queued','running','waiting')
    AND NOT EXISTS(SELECT 1 FROM messages stop WHERE stop.task_id=ht.id AND stop.kind='stop' AND stop.state!='cancelled')))
  AND ((q.kind='unread' AND rd.read_at IS NULL AND d.state='stored')
    OR (q.kind='read' AND rd.read_at IS NOT NULL AND h.resumed_at IS NULL
      AND coalesce(h.tools,0)=0 AND coalesce(h.uncertain,0)=0 AND max(rd.read_at,coalesce(h.progress_at,0))+120000<=$now))`;

export function removeMailAccount(db:DatabaseSync,accountId:string){
  initMail(db);
  db.prepare('DELETE FROM work_mail_routes WHERE account_id=?').run(accountId);
}
