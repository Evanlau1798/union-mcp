import type {DatabaseSync} from 'node:sqlite';
import * as z from 'zod/v4';
import {clean} from '../work-data.js';
import {enqueue,allowsDepth} from '../work-sharing.js';
import {eligible,install} from '../work-events-monitor.js';
import {coordinating} from './wake.js';
import {hasSafetyHold} from './grants.js';
import type {Rule} from './store.js';
import {ScheduleError} from './errors.js';

export const destination=z.strictObject({
  actor:z.uuid(),room:z.uuid(),text:z.string().trim().min(1).max(2000)
    .refine(s=>!s.includes('\0')&&!/union:\/\//i.test(s)&&clean(s)===s),
});
type Destination=z.infer<typeof destination>;
type Grant=Destination&{connection:string;generation:number;approved:number};

const hasTable=(db:DatabaseSync,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
const cancelTrigger=`DROP TRIGGER IF EXISTS automation_cancel;
    CREATE TRIGGER automation_cancel AFTER UPDATE OF state ON automation_runs
      WHEN old.state='dispatched' AND new.state IN ('cancelled','timed_out') BEGIN
        UPDATE messages SET state='cancelled' WHERE id=(SELECT msg FROM automation_origins WHERE run_id=new.id);
        UPDATE delivery SET state='cancelled' WHERE msg=(SELECT msg FROM automation_origins WHERE run_id=new.id);
        DELETE FROM work_notifications WHERE msg=(SELECT msg FROM automation_origins WHERE run_id=new.id);
        DELETE FROM work_recovery WHERE msg=(SELECT msg FROM automation_origins WHERE run_id=new.id);
      END;`;
const needsCancelUpgrade=(db:DatabaseSync)=>{
  if(!hasTable(db,'work_recovery'))return false;
  const sql=db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='automation_cancel'").get()?.sql;
  return !sql||!String(sql).includes('work_recovery');
};
function ensureCancelTrigger(db:DatabaseSync){
  if(!needsCancelUpgrade(db))return;
  if(db.isTransaction){db.exec(cancelTrigger);return}
  db.exec('BEGIN IMMEDIATE');
  try{
    if(needsCancelUpgrade(db))db.exec(cancelTrigger);
    db.exec('COMMIT');
  }finally{if(db.isTransaction)db.exec('ROLLBACK')}
}

const revokedTrigger=`DROP TRIGGER IF EXISTS automation_revoked;
    CREATE TRIGGER automation_revoked AFTER UPDATE OF revoked ON automation_targets
      WHEN new.revoked=1 AND old.revoked IS NULL BEGIN
        UPDATE automation_rules SET state='paused',next_at=NULL,approved=0,version=version+1
          WHERE id=new.rule_id AND state!='deleted';
        UPDATE automation_runs SET state='cancelled',reason='revoked',completed_at=unixepoch()*1000
          WHERE rule_id=new.rule_id AND state IN ('queued','dispatched');
      END;`;
const needsRevokedUpgrade=(db:DatabaseSync)=>{
  const sql=db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='automation_revoked'").get()?.sql;
  return !sql||!String(sql).includes("'queued'");
};
function ensureRevokedTrigger(db:DatabaseSync){
  if(!needsRevokedUpgrade(db))return;
  if(db.isTransaction){db.exec(revokedTrigger);return}
  db.exec('BEGIN IMMEDIATE');
  try{
    if(needsRevokedUpgrade(db))db.exec(revokedTrigger);
    db.exec('COMMIT');
  }finally{if(db.isTransaction)db.exec('ROLLBACK')}
}

export function installTargets(db:DatabaseSync){
  db.exec(`CREATE TABLE IF NOT EXISTS automation_targets(
    rule_id TEXT PRIMARY KEY REFERENCES automation_rules,actor TEXT NOT NULL,room TEXT NOT NULL,
    text TEXT NOT NULL,connection TEXT NOT NULL,generation INTEGER NOT NULL,approved INTEGER,revoked INTEGER);
    CREATE TABLE IF NOT EXISTS automation_private(rule_id TEXT PRIMARY KEY REFERENCES automation_rules(id));
    CREATE INDEX IF NOT EXISTS automation_target_room ON automation_targets(room);
    CREATE TABLE IF NOT EXISTS automation_origins(
      msg INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      run_id TEXT UNIQUE NOT NULL REFERENCES automation_runs(id),actor TEXT NOT NULL,room TEXT NOT NULL,
      title TEXT NOT NULL,reply_id INTEGER REFERENCES messages(id) ON DELETE SET NULL);
    CREATE TABLE IF NOT EXISTS automation_pending(
      run_id TEXT PRIMARY KEY REFERENCES automation_runs(id),deadline INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS automation_deadline ON automation_pending(deadline);
    CREATE INDEX IF NOT EXISTS automation_destination ON automation_origins(room,actor);`);
  db.exec(`INSERT OR IGNORE INTO automation_private SELECT rule_id FROM automation_targets t
    WHERE NOT EXISTS(SELECT 1 FROM automation_private p WHERE p.rule_id=t.rule_id)`);
  ensureCancelTrigger(db);
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='automation_revoked'").get())ensureRevokedTrigger(db);
}

function installHooks(db:DatabaseSync){
  db.exec(`CREATE TRIGGER IF NOT EXISTS automation_reply AFTER INSERT ON messages
    WHEN new.kind='message' AND new.reply_to IS NOT NULL AND new.state!='cancelled' AND new.text!='' BEGIN
      UPDATE automation_origins SET reply_id=new.id WHERE msg=new.reply_to AND room=new.room_id
        AND actor=new.sender_id AND reply_id IS NULL AND EXISTS(
          SELECT 1 FROM automation_runs r JOIN automation_targets t ON t.rule_id=r.rule_id
          JOIN work_connections c ON c.actor=t.actor AND c.id=t.connection AND c.paired_at IS NOT NULL
          JOIN work_identity i ON i.id=c.id AND i.generation=t.generation
          WHERE r.id=automation_origins.run_id AND r.state='dispatched'
          AND EXISTS(SELECT 1 FROM automation_pending p WHERE p.run_id=r.id AND p.deadline>new.created_at) AND t.revoked IS NULL
          AND t.actor=new.sender_id AND t.room=new.room_id);
      UPDATE automation_runs SET state='completed',completed_at=new.created_at
        WHERE id=(SELECT run_id FROM automation_origins WHERE msg=new.reply_to AND reply_id=new.id);
    END;
    CREATE TRIGGER IF NOT EXISTS automation_forget BEFORE DELETE ON messages
      WHEN old.sender_id='automation' BEGIN
        UPDATE automation_runs SET state='cancelled',reason='cleared',completed_at=unixepoch()*1000
          WHERE state='dispatched' AND id=(SELECT run_id FROM automation_origins WHERE msg=old.id);
      END;
    CREATE TRIGGER IF NOT EXISTS automation_close_room AFTER UPDATE OF archived ON rooms WHEN new.archived BEGIN
      UPDATE automation_targets SET revoked=1 WHERE room=new.id;
    END;
    CREATE TRIGGER IF NOT EXISTS automation_member_left AFTER DELETE ON members BEGIN
      UPDATE automation_targets SET revoked=1 WHERE room=old.room;
    END;
    CREATE TRIGGER IF NOT EXISTS automation_member_changed AFTER INSERT ON members BEGIN
      UPDATE automation_targets SET revoked=1 WHERE room=new.room;
    END;
    CREATE TRIGGER IF NOT EXISTS automation_unpaired AFTER DELETE ON work_connections BEGIN
      UPDATE automation_targets SET revoked=1 WHERE connection=old.id;
    END;
    CREATE TRIGGER IF NOT EXISTS automation_replaced AFTER UPDATE OF generation ON work_identity
      WHEN old.generation!=new.generation BEGIN
      UPDATE automation_targets SET revoked=1 WHERE connection=old.id;
    END;
    CREATE TRIGGER IF NOT EXISTS automation_reset AFTER DELETE ON work_identity BEGIN
      UPDATE automation_targets SET revoked=1 WHERE connection=old.id;
    END;
    CREATE TRIGGER IF NOT EXISTS automation_finish AFTER UPDATE OF state ON automation_runs
      WHEN old.state='dispatched' AND new.state!='dispatched' BEGIN
        DELETE FROM automation_pending WHERE run_id=new.id;
      END;`);
  ensureRevokedTrigger(db);
  ensureCancelTrigger(db);
}

export function current(db:DatabaseSync,{actor,room}:Pick<Destination,'room'|'actor'>){
  if(!coordinating())return;
  return db.prepare(`SELECT c.id connection,i.generation FROM work_connections c
    JOIN work_identity i USING(id) JOIN agents a ON a.id=c.actor JOIN rooms r ON r.id=?
    WHERE c.actor=? AND c.paired_at IS NOT NULL AND c.proof IS NOT NULL AND a.secret IS NOT NULL
      AND NOT a.archived AND a.scope IS NULL AND a.id NOT IN ('user','codex')
      AND NOT EXISTS(SELECT 1 FROM work_claims WHERE id=c.id)
      AND NOT r.archived AND r.kind='dm' AND r.dm=? AND (SELECT count(*) FROM members WHERE room=r.id)=2
      AND (SELECT count(*) FROM members WHERE room=r.id AND actor IN ('user',c.actor))=2
      AND NOT EXISTS(SELECT 1 FROM work_silent s WHERE s.actor=c.actor AND s.room IN ('',r.id))`)
    .get(room,actor,[actor,'user'].sort().join(':'));
}

export function grantFor(db:DatabaseSync,id:string){
  return db.prepare('SELECT * FROM automation_targets WHERE rule_id=?').get(id) as Grant|undefined;
}
// A converted rule may still carry the private message in its title.
export function privateRule(db:DatabaseSync,id:string){
  return !!db.prepare('SELECT 1 FROM automation_private WHERE rule_id=?').get(id);
}
export function setTarget(db:DatabaseSync,id:string,target:Destination|undefined,local:boolean){
  if(!local&&(target||privateRule(db,id)||grantFor(db,id)))throw new ScheduleError(403,'LOCAL_ONLY');
  if(!target){
    db.prepare('INSERT OR IGNORE INTO automation_private SELECT rule_id FROM automation_targets WHERE rule_id=?').run(id);
    db.prepare('DELETE FROM automation_targets WHERE rule_id=?').run(id);
    return;
  }
  install(db);
  installHooks(db);
  const pair=current(db,target);
  if(!pair)throw new ScheduleError(400,'INACTIVE_TARGET');
  db.prepare('INSERT OR IGNORE INTO automation_private VALUES(?)').run(id);
  db.prepare('INSERT OR REPLACE INTO automation_targets(rule_id,actor,room,text,connection,generation) VALUES(?,?,?,?,?,?)')
    .run(id,target.actor,target.room,target.text,pair.connection,pair.generation);
}
export function publicTarget(db:DatabaseSync,id:string){
  const target=db.prepare('SELECT actor,room,text FROM automation_targets WHERE rule_id=?').get(id);
  return target?{target}:privateRule(db,id)?{private_title:true}:{};
}
function live(db:DatabaseSync,t:Grant){
  const c=current(db,t);
  return c&&c.connection===t.connection&&c.generation===t.generation&&!('revoked' in t&&t.revoked);
}
export function reachable(db:DatabaseSync,t:Omit<Grant,'text'|'approved'>,now:number){
  if(hasTable(db,'work_event_links')&&db.prepare(`SELECT 1 ${eligible} AND s.actor=? AND s.kind='work.direct_message'
    AND (s.room IS NULL OR s.room=?) AND EXISTS(SELECT 1 FROM work_scheduled_senders x
      WHERE x.actor=s.actor AND x.subscription=s.id AND x.route='webhook' AND x.epoch=s.version
        AND x.connection=? AND x.generation=?)`).get(now,t.actor,t.room,t.connection,t.generation))return true;
  return hasTable(db,'work_wake')&&
    !!db.prepare(`SELECT 1 FROM work_wake w WHERE actor=? AND expires>? AND live>?
      AND EXISTS(SELECT 1 FROM work_scheduled_senders x WHERE x.actor=w.actor AND x.subscription=w.subscription
        AND x.route='socket' AND x.connection=? AND x.generation=?)
      AND 'work.direct_message' IN (SELECT value FROM json_each(kinds))`).get(t.actor,now,now,t.connection,t.generation);
}
export function privateDestinations(db:DatabaseSync){
  if(!coordinating()||!hasTable(db,'work_connections')||!hasTable(db,'work_silent')||
    !hasTable(db,'work_scheduled_senders')||(!hasTable(db,'work_event_links')&&!hasTable(db,'work_wake')))return [];
  const now=Date.now();
  const rows=db.prepare(`SELECT c.actor,r.id room FROM work_connections c
    JOIN members m ON m.actor=c.actor JOIN rooms r ON r.id=m.room
    WHERE c.paired_at IS NOT NULL AND r.kind='dm' AND NOT r.archived`).all();
  return rows.flatMap(row=>{
    const pair={actor:String(row.actor),room:String(row.room)};
    const currentPair=current(db,pair);
    if(!currentPair)return [];
    const identity={connection:String(currentPair.connection),generation:Number(currentPair.generation)};
    return reachable(db,{...pair,...identity},now)?[pair]:[];
  });
}
export function approveTarget(db:DatabaseSync,rule:Rule,approved:boolean){
  const t=grantFor(db,rule.id);
  if(!t)return;
  if(!approved&&!t.approved)throw new ScheduleError(403,'CONFIRM_TARGET');
  if(!live(db,t)||!reachable(db,t,Date.now()))throw new ScheduleError(409,'INACTIVE_TARGET');
  db.prepare('UPDATE automation_targets SET approved=? WHERE rule_id=?').run(rule.version+1,rule.id);
}
export function hasConcurrencyConflict(db:DatabaseSync,actor:string){
  const hasStepTbl=hasTable(db,'automation_steps');
  if(db.prepare('SELECT 1 FROM automation_pending p JOIN automation_origins o USING(run_id) WHERE o.actor=?').get(actor))return true;
  if(hasStepTbl&&db.prepare("SELECT 1 FROM automation_steps WHERE state='dispatched' AND actor=?").get(actor))return true;
  const singleActive=Number(db.prepare('SELECT count(*) n FROM automation_pending').get()!.n);
  const stepActive=hasStepTbl?Number(db.prepare("SELECT count(*) n FROM automation_steps WHERE state='dispatched'").get()!.n):0;
  return singleActive+stepActive>=2;
}
export function dispatchPrivate(db:DatabaseSync,rule:Rule,run:string,t:Grant,now:number,external:boolean){
  const hold=(reason:string)=>{
    db.prepare("UPDATE automation_runs SET state='held',reason=?,completed_at=? WHERE id=?").run(reason,now,run);
    return false;
  };
  if(!external)return hold('isolated');
  if(hasSafetyHold(db,rule.id))return hold('safety_hold');
  if(t.approved!==rule.version||!live(db,t))return hold('identity');
  if(!reachable(db,t,now))return hold('receiver');
  if(db.prepare("SELECT 1 FROM automation_runs WHERE rule_id=? AND state='dispatched'").get(rule.id))return hold('overlap');
  if(hasConcurrencyConflict(db,t.actor))return hold('busy');
  const depth=Number(db.prepare("SELECT depth FROM messages WHERE room_id=? AND kind='message' ORDER BY id DESC LIMIT 1").get(t.room)?.depth??0)+1;
  if(!allowsDepth(db,depth))return hold('chain');
  db.prepare('INSERT INTO automation_pending VALUES(?,?)').run(run,Math.min(now+900000,rule.expires!));
  const id=Number(db.prepare(`INSERT INTO messages(room_id,sender_id,text,kind,mentions,created_at,state,depth)
    VALUES(?,'automation',?,'message',?,?,'stored',?)`).run(t.room,t.text,JSON.stringify([t.actor]),now,depth).lastInsertRowid);
  db.prepare('INSERT INTO automation_origins(msg,run_id,actor,room,title) VALUES(?,?,?,?,?)').run(id,run,t.actor,t.room,rule.title);
  db.prepare('INSERT INTO work_scheduled_mail VALUES(?,?,?,?,?)')
    .run(id,t.actor,t.connection,t.generation,Math.min(now+900000,rule.expires!));
  db.prepare("INSERT INTO delivery VALUES(?,?,'stored')").run(id,t.actor);
  // Never opt a scheduled message into a second channel via the legacy delivery trigger.
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='work_mail_pending'").get())
    db.prepare('DELETE FROM work_mail_pending WHERE msg=? AND actor=?').run(id,t.actor);
  enqueue(db,id,[t.actor]);
  db.prepare("UPDATE automation_runs SET state='dispatched',completed_at=NULL WHERE id=?").run(run);
  return true;
}
