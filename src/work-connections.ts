import type { DatabaseSync } from 'node:sqlite';
import { randomBytes,randomUUID } from 'node:crypto';
import { revokeEventTickets } from './work-events.js';

const installed=new WeakSet<DatabaseSync>();
function init(db:DatabaseSync) {
  if(installed.has(db))return;
  db.exec(`CREATE TABLE IF NOT EXISTS work_connections(
    actor TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
    id TEXT UNIQUE NOT NULL,origin TEXT NOT NULL,proof TEXT UNIQUE,
    requested_at INTEGER,paired_at INTEGER,last_seen INTEGER);
    CREATE TABLE IF NOT EXISTS work_identity(
      id TEXT PRIMARY KEY REFERENCES work_connections(id) ON DELETE CASCADE,
      account TEXT, generation INTEGER NOT NULL DEFAULT 0, issue TEXT, issue_at INTEGER,
      candidate TEXT, request_id TEXT, requested INTEGER);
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

export function workOrigin(){
  const value=process.env.UNION_MCP_WORK_ORIGIN;
  if(value)try {
    const url=new URL(value);
    if(url.protocol==='https:'&&value===url.origin)return value;
  } catch {}
}

export function connections(db:DatabaseSync) {
  init(db);
  return db.prepare(`SELECT actor AS agent_id,id,origin,requested_at,paired_at,last_seen,
    issue,issue_at,request_id,requested,opened_at FROM work_connections LEFT JOIN work_identity USING(id)
    LEFT JOIN work_first_open USING(id,generation)`)
    .all().map(({agent_id,id,origin,requested_at,paired_at,last_seen,issue,issue_at,request_id,requested,opened_at})=>({
      agent_id,url:String(origin)+'/bots/'+id+'/mcp',status:paired_at?'paired':requested_at?'requested':'pending',
      issue:issue?{code:issue,at:issue_at}:undefined,
      recovery:request_id&&Number(requested)+300000>Date.now()
        ?{id:request_id,requested_at:requested,expires_at:Number(requested)+300000}:undefined,
      opened_at:opened_at??undefined,requested_at:requested_at??undefined,paired_at:paired_at??undefined,last_seen:last_seen??undefined,
    }));
}

export function changeConnection(db:DatabaseSync,origin:string,input:Record<string,unknown>) {
  init(db);
  const {agent_id:actor,action,url}=input;
  if(typeof actor!=='string'||typeof action!=='string'||!['create','confirm','rotate','revoke','recover','reject'].includes(action))return false;
  db.exec('BEGIN IMMEDIATE');
  try {
    const valid=db.prepare(`SELECT 1 FROM agents WHERE id=? AND id NOT IN ('codex','user')
      AND NOT archived AND scope IS NULL AND secret IS NOT NULL`).get(actor);
    const row=db.prepare('SELECT * FROM work_connections WHERE actor=?').get(actor);
    if(!valid || (action==='create'?!!row:!row||url!==row.origin+'/bots/'+row.id+'/mcp'))return false;
    if(action==='recover'||action==='reject'){
      if(row?.origin!==origin||!row.paired_at||typeof input.request_id!=='string')return false;
      const pending=db.prepare('SELECT candidate FROM work_identity WHERE id=? AND request_id=? AND requested>?')
        .get(row.id,input.request_id,Date.now()-300000);
      if(!pending?.candidate)return false;
      if(action==='recover'){
        if(db.prepare('SELECT 1 FROM work_connections WHERE proof=?').get(pending.candidate))return false;
        db.prepare('INSERT INTO work_replaced VALUES(?,?)').run(row.id,row.proof);
        db.prepare('UPDATE work_connections SET proof=?,last_seen=NULL WHERE id=?').run(pending.candidate,row.id);
      }
      db.prepare(`UPDATE work_identity SET candidate=NULL,request_id=NULL,requested=NULL,
        issue=NULL,issue_at=NULL,generation=generation+? WHERE id=?`).run(Number(action==='recover'),row.id);
    }else if(action==='confirm'){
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

export function paired(db:DatabaseSync,actor:string,id:string,generation=0) {
  init(db);
  return !!db.prepare(`SELECT 1 FROM work_connections LEFT JOIN work_identity USING(id)
    WHERE actor=? AND id=? AND paired_at IS NOT NULL AND coalesce(generation,0)=?`).get(actor,id,generation);
}

// OAuth, tool discovery and rejected calls never establish that a Bot can use Work.
export function recordFirstOpen(db:DatabaseSync,id:string,generation=0) {
  try {
    db.prepare(`INSERT OR IGNORE INTO work_first_open(id,generation,opened_at)
      SELECT id,generation,? FROM work_identity JOIN work_connections USING(id)
      WHERE id=? AND generation=? AND paired_at IS NOT NULL`).run(Date.now(),id,generation);
  } catch {
    // A busy status store must not turn an already-open context into a failed call.
    console.warn('union-mcp: unable to record the first Work connection.');
  }
}

export function connectionIssue(db:DatabaseSync,id:string,code:string) {
  init(db);
  db.prepare(`INSERT INTO work_identity(id,issue,issue_at)
    SELECT id,?,? FROM work_connections WHERE id=?
    ON CONFLICT(id) DO UPDATE SET issue=excluded.issue,issue_at=excluded.issue_at
    WHERE excluded.issue NOT IN ('ACCESS_REJECTED','ORIGIN_REJECTED','HOST_REJECTED')
      OR request_id IS NULL OR requested<=excluded.issue_at-300000`).run(code,Date.now(),id);
}

// Before this migration, only the verified channel owner was kept in the Bot's private operation log.
export function bindLegacyOwner(db:DatabaseSync,id:string,account:string) {
  init(db);
  db.prepare(`INSERT INTO work_identity(id,account)
    SELECT id,? FROM work_connections WHERE id=? AND paired_at IS NOT NULL
    ON CONFLICT(id) DO UPDATE SET account=coalesce(account,excluded.account)`).run(account,id);
}

// Only a verified Access principal may enter this transaction. A changed proof never grants access.
export function botRequest(db:DatabaseSync,id:string,origin:string,proof:string,account?:string) {
  init(db);
  const now=Date.now();
  db.exec('BEGIN IMMEDIATE');
  try{
    const row=db.prepare('SELECT * FROM work_connections LEFT JOIN work_identity USING(id) WHERE id=? AND origin=?').get(id,origin);
    if(!row)return;
    const reject=(code:string)=>{connectionIssue(db,id,code);db.exec('COMMIT');return undefined};
    if(row.account&&row.account!==account)return reject('ACCOUNT_MISMATCH');
    if(db.prepare('SELECT 1 FROM work_replaced WHERE id=? AND proof=?').get(id,proof))return reject('REVOKED_CONNECTOR');
    if(db.prepare('SELECT 1 FROM work_connections WHERE id<>? AND proof=?').get(id,proof))return reject('RECOVERY_CONFLICT');
    if(row.proof&&row.proof!==proof){
      if(!row.paired_at||!row.account)return reject('PAIRING_REQUIRED');
      if(row.request_id&&Number(row.requested)>now-300000){
        if(row.candidate!==proof)return reject('RECOVERY_CONFLICT');
      }else{
        db.prepare('UPDATE work_identity SET candidate=?,request_id=?,requested=? WHERE id=?').run(proof,randomUUID(),now,id);
      }
      return reject('CONNECTOR_CHANGED');
    }
    if(!row.paired_at&&row.requested_at&&Number(row.requested_at)<=now-300000)return reject('PAIRING_REQUIRED');
    db.prepare(`INSERT INTO work_identity(id,account) VALUES(?,?)
      ON CONFLICT(id) DO UPDATE SET account=coalesce(account,excluded.account),issue=NULL,issue_at=NULL`).run(id,account??null);
    db.prepare('UPDATE work_connections SET proof=?,requested_at=coalesce(requested_at,?),last_seen=? WHERE id=?').run(proof,now,now,id);
    const actor=String(row.actor);
    if(row.paired_at)db.prepare('UPDATE agents SET last_seen=? WHERE id=? AND last_seen<?').run(now,actor,now-10000);
    db.exec('COMMIT');
    return {id,actor,confirmed:!!row.paired_at,generation:Number(row.generation??0)};
  }finally{if(db.isTransaction)db.exec('ROLLBACK')}
}
