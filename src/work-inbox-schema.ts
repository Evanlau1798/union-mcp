import type { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';

const installed=new WeakSet<DatabaseSync>();
export function initConnections(db:DatabaseSync) {
  if(installed.has(db))return;
  db.exec(`CREATE TABLE IF NOT EXISTS work_connections(
    actor TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
    id TEXT UNIQUE NOT NULL,origin TEXT NOT NULL,proof TEXT UNIQUE,
    requested_at INTEGER,paired_at INTEGER,last_seen INTEGER);
    CREATE TABLE IF NOT EXISTS work_away_choice(
      actor TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
      selected INTEGER NOT NULL,revision INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS work_channel_only(
      actor TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS work_claims(
      id TEXT PRIMARY KEY REFERENCES work_connections(id) ON DELETE CASCADE,
      claim_id TEXT, digest TEXT, expires INTEGER, attempts INTEGER NOT NULL DEFAULT 0, discovered INTEGER);
    CREATE TABLE IF NOT EXISTS work_identity(
      id TEXT PRIMARY KEY REFERENCES work_connections(id) ON DELETE CASCADE,
      account TEXT, generation INTEGER NOT NULL DEFAULT 0, issue TEXT, issue_at INTEGER,
      candidate TEXT, request_id TEXT, requested INTEGER);
    CREATE TABLE IF NOT EXISTS work_reply_wait(
      id TEXT PRIMARY KEY REFERENCES work_connections(id) ON DELETE CASCADE, generation INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS work_wait_grants(
      id TEXT PRIMARY KEY REFERENCES work_reply_wait(id) ON DELETE CASCADE, grant_id TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS rotate_wait_grant AFTER INSERT ON work_reply_wait BEGIN
      INSERT OR REPLACE INTO work_wait_grants VALUES(NEW.id,hex(randomblob(16)));
    END;
    CREATE TABLE IF NOT EXISTS work_first_open(
      id TEXT REFERENCES work_connections(id) ON DELETE CASCADE,
      generation INTEGER NOT NULL, opened_at INTEGER NOT NULL, PRIMARY KEY(id,generation));
    CREATE TABLE IF NOT EXISTS work_replaced(
      id TEXT REFERENCES work_connections(id) ON DELETE CASCADE, proof TEXT, PRIMARY KEY(id,proof));
    CREATE TRIGGER IF NOT EXISTS invalidate_work_connection AFTER UPDATE OF secret,archived ON agents
    WHEN OLD.secret IS NOT NEW.secret OR NEW.archived=1 BEGIN
      DELETE FROM work_connections WHERE actor=NEW.id;
    END;`);
  if(!db.isTransaction)installed.add(db);
}

// Called in the same transaction as the agent creation or explicit connector change.
// Remember channel-only access even if a link is later revoked or archived.
export function reserveInbox(db: DatabaseSync, actor: string, origin: string) {
  const id=randomBytes(24).toString('hex');
  db.prepare('INSERT INTO work_connections(actor,id,origin) VALUES(?,?,?)').run(actor,id,origin);
  db.prepare('INSERT OR IGNORE INTO work_channel_only(actor) VALUES(?)').run(actor);
  db.prepare('INSERT INTO work_claims(id) VALUES(?)').run(id);
}
