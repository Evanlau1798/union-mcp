import type { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { revokeEventTickets } from './work-events.js';

const installed=new WeakSet<DatabaseSync>();
function init(db:DatabaseSync) {
  if(installed.has(db))return;
  db.exec(`CREATE TABLE IF NOT EXISTS work_connections(
    actor TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
    id TEXT UNIQUE NOT NULL,origin TEXT NOT NULL,proof TEXT UNIQUE,
    requested_at INTEGER,paired_at INTEGER,last_seen INTEGER);
    CREATE TRIGGER IF NOT EXISTS invalidate_work_connection AFTER UPDATE OF secret,archived ON agents
    WHEN OLD.secret IS NOT NEW.secret OR NEW.archived=1 BEGIN
      DELETE FROM work_connections WHERE actor=NEW.id;
    END;`);
  if(!db.isTransaction)installed.add(db);
}

export function workOrigin(){
  const value=process.env.UNION_MCP_WORK_ORIGIN;
  if(value)try {
    const url=new URL(value);
    if(url.protocol==='https:'&&value===url.origin)return value;
  } catch {}
}

export function connections(db:DatabaseSync) {
  init(db);
  return db.prepare(`SELECT actor AS agent_id,id,origin,requested_at,paired_at,last_seen FROM work_connections`)
    .all().map(({agent_id,id,origin,requested_at,paired_at,last_seen})=>({
      agent_id,url:String(origin)+'/bots/'+id+'/mcp',status:paired_at?'paired':requested_at?'requested':'pending',
      requested_at:requested_at??undefined,paired_at:paired_at??undefined,last_seen:last_seen??undefined,
    }));
}

export function changeConnection(db:DatabaseSync,origin:string,input:Record<string,unknown>) {
  init(db);
  const {agent_id:actor,action,url}=input;
  if(typeof actor!=='string'||typeof action!=='string'||!['create','confirm','rotate','revoke'].includes(action))return false;
  db.exec('BEGIN IMMEDIATE');
  try {
    const valid=db.prepare(`SELECT 1 FROM agents WHERE id=? AND id NOT IN ('codex','user')
      AND NOT archived AND scope IS NULL AND secret IS NOT NULL`).get(actor);
    const row=db.prepare('SELECT * FROM work_connections WHERE actor=?').get(actor);
    if(!valid || (action==='create'?!!row:!row||url!==row.origin+'/bots/'+row.id+'/mcp'))return false;
    if(action==='confirm'){
      if(row?.origin!==origin||!row.requested_at||row.paired_at||Date.now()-Number(row.requested_at)>300000)return false;
      db.prepare('UPDATE work_connections SET paired_at=? WHERE actor=?').run(Date.now(),actor);
    } else {
      if(row){
        db.prepare('DELETE FROM work_connections WHERE actor=?').run(actor);
        revokeEventTickets(db,actor);
      }
      if(action!=='revoke')db.prepare('INSERT INTO work_connections(actor,id,origin) VALUES(?,?,?)')
        .run(actor,randomBytes(24).toString('hex'),origin);
    }
    db.exec('UPDATE config SET rev=rev+1; COMMIT');
    return true;
  } finally { if(db.isTransaction)db.exec('ROLLBACK'); }
}

export function paired(db:DatabaseSync,actor:string,id:string) {
  init(db);
  return !!db.prepare('SELECT 1 FROM work_connections WHERE actor=? AND id=? AND paired_at IS NOT NULL').get(actor,id);
}

// proof is a digest of the authenticated Access client, never a user-supplied Bot name.
export function botRequest(db:DatabaseSync,id:string,origin:string,proof:string) {
  init(db);
  const now=Date.now();
  const row=db.prepare(`UPDATE OR IGNORE work_connections SET proof=?,requested_at=coalesce(requested_at,?),
    last_seen=? WHERE id=? AND origin=? AND (proof IS NULL OR proof=?)
    AND (paired_at IS NOT NULL OR requested_at IS NULL OR requested_at>=?)
    RETURNING actor,paired_at`).get(proof,now,now,id,origin,proof,now-300000);
  if(!row)return;
  const actor=String(row.actor);
  if(row.paired_at)db.prepare('UPDATE agents SET last_seen=? WHERE id=? AND last_seen<?').run(now,actor,now-10000);
  return {id,actor,confirmed:!!row.paired_at};
}
