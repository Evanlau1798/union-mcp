import {installDecisions} from './scheduler/wake.js';
import type { DatabaseSync } from 'node:sqlite';

import {initConnections} from './work-inbox-schema.js';
import {installRecovery,deliveryStatus,enabled} from './work-recovery.js';

export const descriptions = {
  'work.mentioned': 'A group message or mention arrived for this agent. Check delivery.addressed before replying.',
  'work.direct_message': 'The paired Work agent received a direct message.',
  'work.task_assigned': 'A task was assigned to the paired Work agent.',
  'work.steer': 'New guidance arrived for a Work task.',
  'work.message_created': 'A new message arrived in a Work room.',
  'work.task_completed': 'A task in a Work room was completed.',
};
export const names = Object.keys(descriptions);
const installed = new WeakSet<DatabaseSync>();
export const activeAgent = "a.archived=0 AND a.secret IS NOT NULL AND a.scope IS NULL AND a.id NOT IN ('user','codex')";
// A stored label, an unused claim or a rotated token cannot authorize a callback.
export const eventAgent = `${activeAgent} AND EXISTS (
  SELECT 1 FROM work_connections c WHERE c.actor=a.id AND c.paired_at IS NOT NULL AND c.proof IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM work_claims k WHERE k.id=c.id))`;
export const allowsTicket = 'NOT EXISTS (SELECT 1 FROM work_channel_only ch WHERE ch.actor=a.id)';
export const authorizedEvent = `${eventAgent} AND (s.ticket LIKE 'auto:%' OR ${allowsTicket})`;
export const membership = (room = '?') => `SELECT 1 FROM members m JOIN rooms r ON r.id=m.room
  WHERE m.actor=a.id AND m.room=${room} AND NOT r.archived`;
export const selected = `SELECT value FROM json_each(CASE WHEN p.actor IS NULL THEN '${JSON.stringify(names.slice(0, 4))}'
  WHEN json_valid(p.events) THEN CASE WHEN json_type(p.events)='array' THEN p.events END END)`;

export function install(db: DatabaseSync) {
  if (installed.has(db)) return;
  initConnections(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS work_event_links(
      ticket TEXT NOT NULL, actor TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, expires INTEGER NOT NULL,
      id TEXT UNIQUE, owner TEXT, kind TEXT NOT NULL, room TEXT, sealed BLOB, verified INTEGER, target TEXT,
      version INTEGER DEFAULT 0, position INTEGER, pending INTEGER, attempts INTEGER DEFAULT 0, due INTEGER DEFAULT 0,
      lease TEXT, PRIMARY KEY(ticket,kind));
    CREATE INDEX IF NOT EXISTS work_event_actor ON work_event_links(actor);
    CREATE INDEX IF NOT EXISTS work_event_ready ON work_notifications(actor,kind,id);
    CREATE TABLE IF NOT EXISTS work_event_callback_digests(
      id TEXT PRIMARY KEY REFERENCES work_event_links(id) ON DELETE CASCADE,digest TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS work_event_cb_digest ON work_event_callback_digests(digest);
    CREATE TABLE IF NOT EXISTS work_event_http_flights(
      lease TEXT PRIMARY KEY, actor TEXT NOT NULL, connection TEXT NOT NULL, generation INTEGER NOT NULL,
      digest TEXT NOT NULL, kind TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS work_event_http_peer ON work_event_http_flights(actor,connection,generation,digest,kind);
    CREATE TABLE IF NOT EXISTS work_event_epochs(
      actor TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE, epoch TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS work_event_reset AFTER UPDATE OF secret,archived ON agents
      WHEN new.archived OR new.secret IS NOT old.secret BEGIN
      DELETE FROM work_event_epochs WHERE actor=old.id;
      DELETE FROM work_event_tests WHERE actor=old.id AND passed_at IS NULL;
    END;
    CREATE TABLE IF NOT EXISTS work_event_logs(
      actor TEXT NOT NULL, msg INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      kind TEXT NOT NULL, room TEXT NOT NULL, subscription TEXT NOT NULL, created INTEGER NOT NULL,
      sent_at INTEGER, ack_at INTEGER, http_status INTEGER, error TEXT, attempts INTEGER DEFAULT 0,
      retry_at INTEGER, read_at INTEGER, reply_at INTEGER, PRIMARY KEY(actor,msg,subscription));
    CREATE INDEX IF NOT EXISTS work_event_history ON work_event_logs(actor,created DESC);
    CREATE INDEX IF NOT EXISTS work_event_message ON work_event_logs(msg);
    CREATE TABLE IF NOT EXISTS work_event_tests(
      actor TEXT PRIMARY KEY, msg INTEGER UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
      created INTEGER NOT NULL, expires INTEGER NOT NULL, passed_at INTEGER);
    CREATE TRIGGER IF NOT EXISTS work_event_queued AFTER INSERT ON work_notifications BEGIN
      INSERT OR IGNORE INTO work_event_logs(actor,msg,kind,room,subscription,created)
        SELECT new.actor,new.msg,new.kind,new.room,id,new.created FROM work_event_links
        WHERE actor=new.actor AND kind=new.kind AND id IS NOT NULL AND expires>new.created
        AND (room IS NULL OR room=new.room) AND position<new.id;
    END;
    CREATE TRIGGER IF NOT EXISTS work_event_limit AFTER INSERT ON work_event_logs BEGIN
      DELETE FROM work_event_logs WHERE rowid IN (
        SELECT rowid FROM work_event_logs WHERE actor=new.actor ORDER BY created DESC,rowid DESC LIMIT -1 OFFSET 100);
    END;
    CREATE TRIGGER IF NOT EXISTS work_event_reply AFTER INSERT ON messages
      WHEN new.reply_to IS NOT NULL AND new.kind='message' BEGIN
      UPDATE work_event_logs SET reply_at=new.created_at WHERE msg=new.reply_to AND actor=new.sender_id
        AND room=new.room_id AND reply_at IS NULL;
      UPDATE work_event_tests SET passed_at=new.created_at WHERE msg=new.reply_to AND actor=new.sender_id
        AND passed_at IS NULL AND new.created_at>=created AND new.created_at<expires
        AND new.text=(SELECT substr(text,-12) FROM messages WHERE id=new.reply_to AND room_id=new.room_id AND sender_id='user');
    END;
    CREATE TRIGGER IF NOT EXISTS work_event_paired AFTER UPDATE OF owner ON work_event_links
      WHEN old.owner IS NULL BEGIN
      UPDATE work_event_links SET owner=new.owner WHERE ticket=new.ticket AND owner IS NULL;
    END;
    CREATE TRIGGER IF NOT EXISTS work_event_disconnect AFTER UPDATE OF secret,archived ON agents
      WHEN new.archived OR new.secret IS NOT old.secret BEGIN
      DELETE FROM work_event_links WHERE actor=old.id;
    END;
    CREATE TRIGGER IF NOT EXISTS work_event_leave AFTER DELETE ON members BEGIN
      DELETE FROM work_event_links WHERE actor=old.actor AND room=old.room;
      DELETE FROM work_notifications WHERE actor=old.actor AND room=old.room;
    END;
    CREATE TRIGGER IF NOT EXISTS work_event_archive AFTER UPDATE OF archived ON rooms WHEN new.archived BEGIN
      DELETE FROM work_event_links WHERE room=old.id;
      DELETE FROM work_notifications WHERE room=old.id;
    END;
    ${['INSERT','UPDATE'].map(action => `
      CREATE TRIGGER IF NOT EXISTS work_event_opt_${action} AFTER ${action} ON work_event_preferences BEGIN
        DELETE FROM work_event_links WHERE actor=new.actor AND NOT EXISTS (
          SELECT 1 FROM work_event_preferences p WHERE p.actor=new.actor AND kind IN (${selected}));
      END;`).join('')}
  `);
  installRecovery(db);
  installDecisions(db);
  if (!db.isTransaction) installed.add(db);
}

export const eligible = `FROM work_event_links s JOIN agents a ON a.id=s.actor
  LEFT JOIN work_event_preferences p ON p.actor=a.id
  WHERE ${authorizedEvent} AND s.id IS NOT NULL AND s.expires>? AND s.kind IN (${selected})
  AND (s.room IS NULL OR EXISTS (${membership('s.room')}))`;

export function activeEvents(db: DatabaseSync, actor: string, roomId?: string): string[] {
  if (!installed.has(db) && !db.prepare("SELECT 1 FROM sqlite_master WHERE name='work_event_links'").get()) return [];
  return db.prepare(`SELECT DISTINCT s.kind ${eligible} AND a.id=?
    AND (? IS NULL OR ((s.room IS NULL OR s.room=?) AND EXISTS (${membership()})))`)
    .all(Date.now(), actor, roomId ?? null, roomId ?? null, roomId ?? null).map(row => String(row.kind));
}

export function recordEventRead(db: DatabaseSync, actor: string, messageIds: readonly number[]) {
  if (!messageIds.length || (!installed.has(db) && !db.prepare("SELECT 1 FROM sqlite_master WHERE name='work_event_logs'").get())) return;
  db.prepare(`UPDATE work_event_logs SET read_at=? WHERE actor=? AND read_at IS NULL
    AND msg IN (SELECT value FROM json_each(?))`).run(Date.now(), actor, JSON.stringify(messageIds));
}

export function eventMonitor(db: DatabaseSync, actor: string) {
  const now = Date.now();
  const expires_at = db.prepare(`SELECT min(s.expires) time ${eligible} AND a.id=?`).get(now, actor)!.time;
  const logs = db.prepare(`SELECT l.kind event,l.room room_id,l.msg message_id,l.created created_at,
    CASE WHEN l.subscription LIKE 'wss:%' THEN 'wss' ELSE 'webhook' END transport,
    l.sent_at,l.ack_at,l.http_status,l.error,l.attempts,
    CASE WHEN s.expires>? THEN l.retry_at END retry_at,l.read_at,l.reply_at,rd.replying_until,d.state,
    coalesce(q.reminders,CASE WHEN l.subscription LIKE 'wss:%' THEN max(0,l.attempts-1) ELSE 0 END) reminders,
    CASE WHEN w.state IN ('stopped','unknown','refused') THEN w.state END wake_stop,
    NOT (${enabled('l.actor','l.room')}) blocked
    FROM work_event_logs l LEFT JOIN work_event_links s ON s.id=l.subscription
    LEFT JOIN work_recovery q ON q.actor=l.actor AND q.msg=l.msg
    LEFT JOIN delivery d ON d.actor=l.actor AND d.msg=l.msg
    LEFT JOIN work_reads rd ON rd.actor=l.actor AND rd.msg=l.msg
    LEFT JOIN work_wake_decisions w ON w.actor=l.actor AND w.msg=l.msg
    WHERE l.actor=? AND (w.subscription IS NULL OR w.subscription=l.subscription OR l.sent_at IS NOT NULL)
    ORDER BY l.created DESC,l.rowid DESC LIMIT 30`).all(now, actor);
  const test = db.prepare(`SELECT msg message_id,created created_at,expires expires_at,passed_at,
    CASE WHEN passed_at IS NOT NULL THEN 'passed' WHEN expires<=? THEN 'timeout' ELSE 'pending' END status
    FROM work_event_tests WHERE actor=?`).get(now, actor) ?? null;
  const history=logs.map(row=>({...row,status:deliveryStatus(row,now)}));
  const rooms=db.prepare(`SELECT r.id,r.name,EXISTS(SELECT 1 FROM work_silent z WHERE z.actor=m.actor AND z.room=r.id) muted
    FROM members m JOIN rooms r ON r.id=m.room WHERE m.actor=? AND r.kind='group' AND NOT r.archived ORDER BY r.name`)
    .all(actor).map(r=>({...r,muted:!!r.muted}));
  const paused=!!db.prepare("SELECT 1 FROM work_silent WHERE actor=? AND room=''").get(actor);
  return { expires_at, logs:history, test, rooms, paused, delayed:history.filter(r=>['delayed','failed'].includes(r.status)).length };
}
