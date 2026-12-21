import type { DatabaseSync } from 'node:sqlite';
import { createHash,randomBytes,randomUUID } from 'node:crypto';
import { revokeEventTickets } from './work-events.js';

import { initConnections as init, reserveInbox } from './work-inbox-schema.js';

export function workOrigin(){
  const value=process.env.UNION_MCP_WORK_ORIGIN;
  if(value)try {
    const url=new URL(value);
    if(url.protocol==='https:'&&value===url.origin)return value;
  } catch {}
}

export function linkedOrigin(db:DatabaseSync,actor?:string) {
  if(!actor)return;
  init(db);
  return db.prepare("SELECT origin FROM work_connections WHERE actor=?").get(actor)?.origin as string|undefined;
}

export function connections(db:DatabaseSync) {
  init(db);
  return db.prepare(`SELECT actor AS agent_id,id,origin,generation,requested_at,paired_at,last_seen,
    issue,issue_at,request_id,requested,opened_at,claim_id,expires,attempts,discovered,
    work_claims.id IS NOT NULL needs_claim FROM work_connections LEFT JOIN work_identity USING(id)
    LEFT JOIN work_first_open USING(id,generation) LEFT JOIN work_claims USING(id)`)
    .all().map(({agent_id,id,origin,generation,requested_at,paired_at,last_seen,issue,issue_at,request_id,requested,opened_at,needs_claim,claim_id,expires,attempts,discovered})=>({
      agent_id,generation:Number(generation??0),url:String(origin)+'/bots/'+id+'/mcp',status:paired_at?'paired':requested_at?'requested':'pending',
      claim:needs_claim?{id:claim_id??undefined,expires_at:Number(attempts)>=8?0:expires??undefined,
        discovered_at:discovered??undefined}:undefined,
      issue:issue?{code:issue,at:issue_at}:undefined,
      recovery:request_id&&Number(requested)+300000>Date.now()
        ?{id:request_id,requested_at:requested,expires_at:Number(requested)+300000}:undefined,
      reply_wait:replyWaiting(db,String(agent_id)),
      opened_at:opened_at??undefined,requested_at:requested_at??undefined,paired_at:paired_at??undefined,last_seen:last_seen??undefined,
    }));
}

// The local user opts in to continued listening on one confirmed connection.
// A new link or recovery must never inherit an older connector's consent.
export function setReplyWaiting(db:DatabaseSync,actor:string,url:string,enabled:boolean,generation?:number){
  init(db);
  db.exec('BEGIN IMMEDIATE');
  try {
    const link=db.prepare(`SELECT id,generation FROM work_connections JOIN work_identity USING(id)
      WHERE actor=? AND paired_at IS NOT NULL AND origin||'/bots/'||id||'/mcp'=?`).get(actor,url);
    if(!link||generation!==undefined&&link.generation!==generation)return false;
    if(enabled)db.prepare('INSERT OR REPLACE INTO work_reply_wait VALUES(?,?)').run(link.id,link.generation);
    else db.prepare('DELETE FROM work_reply_wait WHERE id=?').run(link.id);
    db.exec('UPDATE config SET rev=rev+1; COMMIT');
    return true;
  }finally{if(db.isTransaction)db.exec('ROLLBACK')}
}

export function replyWaiting(db:DatabaseSync,actor:string) {
  return !!replyWaitGrant(db,actor);
}

// Old two-column opt-ins remain valid. Even an older dashboard renewing consent
// via INSERT OR REPLACE rotates the grant, invalidating any outstanding wait.
export function replyWaitGrant(db:DatabaseSync,actor:string) {
  init(db);
  return db.prepare(`SELECT coalesce(grant_id,'legacy') AS grant_id FROM work_reply_wait
    JOIN work_identity USING(id,generation) JOIN work_connections USING(id)
    LEFT JOIN work_wait_grants USING(id) WHERE actor=? AND paired_at IS NOT NULL`).get(actor)?.grant_id as string|undefined;
}

const fingerprint=(id:string,code:string)=>createHash('sha256').update(id+'|'+code).digest('hex');

// Only the authenticated local dashboard receives the unredacted code, once.
// Discovery and a public address alone cannot reserve a new inbox.
export function issueClaim(db:DatabaseSync,origin:string,actor:string,url:string) {
  init(db);
  db.exec('BEGIN IMMEDIATE');
  try {
    const row=db.prepare(`SELECT id FROM work_connections JOIN work_claims USING(id)
      WHERE actor=? AND origin=? AND paired_at IS NULL AND origin||'/bots/'||id||'/mcp'=?`).get(actor,origin,url);
    if(!row)return;
    const value=randomBytes(6).toString('hex').toUpperCase();
    const code='UBOT-'+value.slice(0,4)+'-'+value.slice(4,8)+'-'+value.slice(8);
    const id=randomUUID(),expires_at=Date.now()+300000;
    db.prepare('UPDATE work_claims SET claim_id=?,digest=?,expires=?,attempts=0 WHERE id=?')
      .run(id,fingerprint(id,code),expires_at,row.id);
    db.prepare('UPDATE work_connections SET proof=NULL,requested_at=NULL,last_seen=NULL WHERE id=?').run(row.id);
    db.prepare('DELETE FROM work_identity WHERE id=?').run(row.id);
    db.exec('UPDATE config SET rev=rev+1; COMMIT');
    return {id,code,expires_at};
  }finally{if(db.isTransaction)db.exec('ROLLBACK')}
}

export function changeConnection(db:DatabaseSync,origin:string,input:Record<string,unknown>) {
  init(db);
  const {agent_id:actor,action,url}=input;
  if(action==='reply_wait'){
    return typeof actor==='string'&&typeof url==='string'&&url.startsWith(origin+'/bots/')&&
      typeof input.enabled==='boolean'&&typeof input.generation==='number'&&
      setReplyWaiting(db,actor,url,input.enabled,input.generation);
  }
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
      if(row?.origin!==origin||!row.proof||!row.requested_at||row.paired_at||Number(row.requested_at)<=Date.now()-300000)return false;
      const claim=db.prepare('SELECT claim_id,digest FROM work_claims WHERE id=?').get(row.id);
      if(!claim?.claim_id||claim.digest!==null||claim.claim_id!==input.claim_id)return false;
      db.prepare('DELETE FROM work_claims WHERE id=?').run(row.id);
      db.prepare('UPDATE work_connections SET paired_at=? WHERE actor=?').run(Date.now(),actor);
    } else {
      if(row){
        db.prepare('DELETE FROM work_connections WHERE actor=?').run(actor);
        revokeEventTickets(db,actor);
      }
      if(action!=='revoke'){
        if(!db.prepare('SELECT 1 FROM work_channel_only WHERE actor=?').get(actor)){
          // Converting a previous manual client also invalidates an in-flight token wait.
          db.prepare('UPDATE agents SET secret=? WHERE id=?').run(randomBytes(32).toString('hex'),actor);
        }
        reserveInbox(db,actor,origin);
      }
    }
    db.exec('UPDATE config SET rev=rev+1; COMMIT');
    return true;
  } finally { if(db.isTransaction)db.exec('ROLLBACK'); }
}

export function pairedTarget(db:DatabaseSync,actor:string,origin:string) {
  init(db);
  const row=db.prepare(`SELECT id,coalesce(generation,0) generation FROM work_connections LEFT JOIN work_identity USING(id)
    WHERE actor=? AND origin=? AND paired_at IS NOT NULL`).get(actor,origin);
  if(row)return {actor,id:String(row.id),generation:Number(row.generation)};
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
export function botRequest(db:DatabaseSync,id:string,origin:string,proof:string,account?:string,code?:string) {
  init(db);
  const now=Date.now();
  db.exec('BEGIN IMMEDIATE');
  try{
    const row=db.prepare('SELECT * FROM work_connections LEFT JOIN work_identity USING(id) WHERE id=? AND origin=?').get(id,origin);
    if(!row)return;
    const claim=db.prepare('SELECT * FROM work_claims WHERE id=?').get(id);
    // An unfinished pre-claim address requires an explicit replacement on the PC.
    if(!row.paired_at&&!claim)return;
    if(code!==undefined){
      if(!claim?.digest||!account||Number(claim.expires)<=now||Number(claim.attempts)>=8||row.paired_at)return;
      if(claim.digest!==fingerprint(String(claim.claim_id),code)){
        db.prepare('UPDATE work_claims SET attempts=attempts+1 WHERE id=?').run(id);
        db.exec('COMMIT');
        return;
      }
    }else if(claim&&!row.requested_at){
      if(!claim.discovered)db.prepare('UPDATE work_claims SET discovered=? WHERE id=?').run(now,id);
      db.exec('COMMIT');
      return {id,actor:String(row.actor),generation:0,confirmed:false,claimable:true,claimed:false};
    }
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
    if(code!==undefined)db.prepare('UPDATE work_claims SET digest=NULL WHERE id=?').run(id);
    const actor=String(row.actor);
    if(row.paired_at)db.prepare('UPDATE agents SET last_seen=? WHERE id=? AND last_seen<?').run(now,actor,now-10000);
    db.exec('COMMIT');
    return {id,actor,confirmed:!!row.paired_at,generation:Number(row.generation??0),
      ...(code!==undefined?{claimed:true}:{})};
  }finally{if(db.isTransaction)db.exec('ROLLBACK')}
}
