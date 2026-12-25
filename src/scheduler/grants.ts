import type {DatabaseSync} from 'node:sqlite';
import {ScheduleError} from './errors.js';
import {agentPermissionSchema,permissionsSchema,type AgentPermission} from './schema.js';
export {agentPermissionSchema,permissionsSchema,type AgentPermission};

const hasTable=(db:DatabaseSync,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);

function ensureAckTable(db:DatabaseSync){
  if(hasTable(db,'automation_acked'))return;
  const apply=()=>{
    if(hasTable(db,'automation_acked'))return;
    const migrate=hasTable(db,'automation_runs')&&hasTable(db,'automation_notices');
    db.exec(`CREATE TABLE automation_acked(
      run_id TEXT PRIMARY KEY REFERENCES automation_runs(id) ON DELETE CASCADE,acked_at INTEGER NOT NULL);`);
    if(migrate){
      db.exec(`INSERT OR IGNORE INTO automation_acked(run_id,acked_at)
        SELECT r.id,coalesce(r.completed_at,r.queued_at) FROM automation_runs r
        WHERE r.state IN ('timed_out','unknown')
          AND NOT EXISTS(SELECT 1 FROM automation_notices n WHERE n.run_id=r.id)`);
    }
  };
  if(db.isTransaction){apply();return}
  db.exec('BEGIN IMMEDIATE');
  try{apply();db.exec('COMMIT')}finally{if(db.isTransaction)db.exec('ROLLBACK')}
}

export function installAgentGrants(db:DatabaseSync){
  db.exec(`
    CREATE TABLE IF NOT EXISTS automation_agent_grants(
      rule_id TEXT PRIMARY KEY REFERENCES automation_rules,actor TEXT NOT NULL,room TEXT NOT NULL,
      connection TEXT NOT NULL,generation INTEGER NOT NULL,version INTEGER NOT NULL,
      permissions TEXT NOT NULL,created_by TEXT NOT NULL,approved_at INTEGER,revoked INTEGER);
    CREATE INDEX IF NOT EXISTS automation_agent_actor ON automation_agent_grants(actor,connection,generation);
    CREATE TABLE IF NOT EXISTS automation_rule_epochs(
      rule_id TEXT PRIMARY KEY REFERENCES automation_rules,content_version INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS automation_audit(
      seq INTEGER PRIMARY KEY AUTOINCREMENT,created INTEGER NOT NULL,rule_id TEXT,version INTEGER,
      source TEXT NOT NULL,action TEXT NOT NULL,outcome TEXT NOT NULL,reason TEXT);
    CREATE INDEX IF NOT EXISTS automation_audit_rule ON automation_audit(rule_id,seq DESC);
    CREATE INDEX IF NOT EXISTS automation_gh_rl_audit ON automation_audit(created DESC)
      WHERE action='github_ingest' AND reason='rate_limited';
    CREATE TRIGGER IF NOT EXISTS automation_agent_target_revoked AFTER UPDATE OF revoked ON automation_targets
      WHEN new.revoked=1 BEGIN
        UPDATE automation_agent_grants SET revoked=1,permissions='[]',approved_at=NULL WHERE rule_id=new.rule_id;
      END;
  `);
  ensureAckTable(db);
}

export function setContentEpoch(db:DatabaseSync,ruleId:string,version:number){
  db.prepare('INSERT OR REPLACE INTO automation_rule_epochs(rule_id,content_version) VALUES(?,?)').run(ruleId,version);
}

export function contentEpoch(db:DatabaseSync,ruleId:string){
  return Number(db.prepare('SELECT content_version FROM automation_rule_epochs WHERE rule_id=?').get(ruleId)?.content_version??1);
}

export function audit(db:DatabaseSync,ruleId:string|null,version:number|null,source:'agent'|'owner'|'system',action:string,outcome:string,reason?:string,created=Date.now()){
  db.prepare('INSERT INTO automation_audit(created,rule_id,version,source,action,outcome,reason) VALUES(?,?,?,?,?,?,?)')
    .run(created,ruleId,version,source,action,outcome,reason??null);
}

export function publicAgentGrant(db:DatabaseSync,ruleId:string,version:number){
  const row=db.prepare('SELECT version,permissions,created_by,approved_at,revoked FROM automation_agent_grants WHERE rule_id=?').get(ruleId);
  if(!row||row.revoked||Number(row.version)!==version)return {};
  return {agent_grant:{permissions:JSON.parse(String(row.permissions)) as AgentPermission[],
    proposed:row.created_by==='agent',approved:row.approved_at!=null}};
}

export function syncGrantOnEnable(db:DatabaseSync,rule:{id:string;version:number;state:string},
  t:{actor:string;room:string;connection:string;generation:number}|undefined,nextVersion:number,permissions:AgentPermission[]|undefined,now:number){
  const existing=db.prepare('SELECT * FROM automation_agent_grants WHERE rule_id=?').get(rule.id);
  if(permissions!==undefined){
    if(!t)throw new ScheduleError(400,'INVALID_RULE');
    db.prepare(`INSERT INTO automation_agent_grants(rule_id,actor,room,connection,generation,version,permissions,created_by,approved_at,revoked)
      VALUES(?,?,?,?,?,?,?,?,?,NULL)
      ON CONFLICT(rule_id) DO UPDATE SET actor=excluded.actor,room=excluded.room,connection=excluded.connection,
      generation=excluded.generation,version=excluded.version,permissions=excluded.permissions,
      approved_at=excluded.approved_at,revoked=NULL`)
      .run(rule.id,t.actor,t.room,t.connection,t.generation,nextVersion,JSON.stringify(permissions),
        existing?String(existing.created_by):'owner',now);
    audit(db,rule.id,nextVersion,'owner','grant','ok',permissions.join(',')||'read_only');
    return true;
  }
  if(existing&&!existing.revoked&&Number(existing.version)===rule.version){
    const nextPerms=rule.state==='draft'?'[]':String(existing.permissions);
    db.prepare('UPDATE automation_agent_grants SET version=?,permissions=?,approved_at=? WHERE rule_id=?')
      .run(nextVersion,nextPerms,now,rule.id);
    audit(db,rule.id,nextVersion,'owner','enable','ok');
    return true;
  }
  return false;
}

export function advanceAgentGrant(db:DatabaseSync,ruleId:string,fromVersion:number,toVersion:number){
  db.prepare('UPDATE automation_agent_grants SET version=? WHERE rule_id=? AND version=? AND revoked IS NULL')
    .run(toVersion,ruleId,fromVersion);
}

export function revokeAgentGrant(db:DatabaseSync,ruleId:string,remove=false){
  if(remove)db.prepare('DELETE FROM automation_agent_grants WHERE rule_id=?').run(ruleId);
  else db.prepare("UPDATE automation_agent_grants SET revoked=1,permissions='[]',approved_at=NULL WHERE rule_id=?").run(ruleId);
}

export function ackRun(db:DatabaseSync,runId:string,now:number){
  db.prepare('INSERT OR REPLACE INTO automation_acked(run_id,acked_at) VALUES(?,?)').run(runId,now);
}

export function unknownCond(db:DatabaseSync){
  const wake=hasTable(db,'work_wake_decisions');
  const stepWake=wake&&hasTable(db,'automation_step_origins')
    ?" OR EXISTS(SELECT 1 FROM automation_step_origins so JOIN work_wake_decisions sw ON sw.msg=so.msg AND sw.actor=so.actor WHERE so.run_id=r.id AND so.reply_id IS NULL AND sw.state='unknown' AND r.state!='completed')":'';
  const stepState=hasTable(db,'automation_steps')
    ?" OR EXISTS(SELECT 1 FROM automation_steps st WHERE st.run_id=r.id AND st.state='unknown')":'';
  const state=wake
    ?`(r.state='unknown' OR (w.state='unknown' AND r.state!='completed')${stepState}${stepWake})`
    :`(r.state='unknown'${stepState})`;
  return `(${state} AND r.version>=coalesce((SELECT content_version FROM automation_rule_epochs e WHERE e.rule_id=r.rule_id),1) AND NOT EXISTS(SELECT 1 FROM automation_acked a WHERE a.run_id=r.id))`;
}

export function attentionCount(db:DatabaseSync,ruleId?:string){
  const joins=hasTable(db,'work_wake_decisions')
    ?'LEFT JOIN automation_origins o ON o.run_id=r.id LEFT JOIN work_wake_decisions w ON w.msg=o.msg AND w.actor=o.actor'
    :'';
  const scope=ruleId!==undefined?"r.rule_id=? AND rl.state!='deleted'":"rl.state!='deleted'";
  const sql=`SELECT count(*) n FROM automation_runs r JOIN automation_rules rl ON rl.id=r.rule_id ${joins}
    WHERE ${scope} AND (EXISTS(SELECT 1 FROM automation_notices n WHERE n.run_id=r.id) OR ${unknownCond(db)})`;
  return Number((ruleId!==undefined?db.prepare(sql).get(ruleId):db.prepare(sql).get())!.n);
}

export function hasSafetyHold(db:DatabaseSync,ruleId:string){
  const epoch=contentEpoch(db,ruleId);
  const stepUnknown=hasTable(db,'automation_steps')
    ?" OR EXISTS(SELECT 1 FROM automation_steps st WHERE st.run_id=r.id AND st.state='unknown')":'';
  if(!hasTable(db,'work_wake_decisions')){
    return !!db.prepare(`SELECT 1 FROM automation_runs r
      WHERE r.rule_id=? AND r.version>=? AND (r.state='unknown'${stepUnknown})
        AND NOT EXISTS(SELECT 1 FROM automation_acked a WHERE a.run_id=r.id) LIMIT 1`).get(ruleId,epoch);
  }
  const stepWakeHold=hasTable(db,'automation_step_origins')
    ?` OR EXISTS(SELECT 1 FROM automation_step_origins so JOIN work_wake_decisions sw ON sw.msg=so.msg AND sw.actor=so.actor
        WHERE so.run_id=r.id AND (sw.state IN ('refused','stopped')
          OR (sw.state='unknown' AND so.reply_id IS NULL AND r.state!='completed' AND NOT EXISTS(SELECT 1 FROM automation_acked a WHERE a.run_id=r.id))))`:'';
  return !!db.prepare(`SELECT 1 FROM automation_runs r
    LEFT JOIN automation_origins o ON o.run_id=r.id
    LEFT JOIN work_wake_decisions w ON w.msg=o.msg AND w.actor=o.actor
    WHERE r.rule_id=? AND r.version>=? AND (
      w.state IN ('refused','stopped')${stepWakeHold}
      OR ((r.state='unknown'${stepUnknown} OR (w.state='unknown' AND r.state!='completed'))
        AND NOT EXISTS(SELECT 1 FROM automation_acked a WHERE a.run_id=r.id))
    ) LIMIT 1`).get(ruleId,epoch);
}
