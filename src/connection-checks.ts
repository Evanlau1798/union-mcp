import { createHash, randomInt, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { UnionError } from './errors.js';

const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const duration=300_000;
const installWindow=30*60_000;
function digest(text:string) {
  return createHash('sha256').update(text).digest('hex');
}
export type VerificationTarget={id:string;actor:string;generation?:number};
function scope(target?:VerificationTarget) {
  return target ? digest(JSON.stringify([target.id,target.actor,target.generation??0])) : '';
}
function generateCode(){
  const parts=Array.from({length:5},()=>alphabet[randomInt(alphabet.length)]);
  return parts.slice(0,3).join('')+'-'+parts.slice(3).join('');
}

// The dashboard and each MCP process use independent connections to the same
// installation's telemetry DB. The short code correlates a call, never grants access.
export class ConnectionChecks {
  constructor(private db:DatabaseSync,private now:()=>number){
    db.exec(`CREATE TABLE IF NOT EXISTS setup_intro (
      id INTEGER PRIMARY KEY CHECK(id=1), state TEXT NOT NULL, channel TEXT, ticket TEXT
    );
    CREATE TRIGGER IF NOT EXISTS first_setup_channel AFTER INSERT ON channels
    BEGIN UPDATE setup_intro SET channel=NEW.channel_id WHERE channel IS NULL AND state='started'; END;
    CREATE TRIGGER IF NOT EXISTS clear_intro_channel AFTER DELETE ON channels
    BEGIN UPDATE setup_intro SET channel=NULL WHERE channel=OLD.channel_id AND state='started'; END;
    CREATE TABLE IF NOT EXISTS setup_checks (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, channel TEXT NOT NULL, platform TEXT NOT NULL,
      target TEXT NOT NULL, agent TEXT, challenge TEXT NOT NULL UNIQUE,
      started INTEGER NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      request_id TEXT UNIQUE, UNIQUE(channel,target,owner)
    );
    CREATE TABLE IF NOT EXISTS setup_history (
      channel TEXT NOT NULL, platform TEXT NOT NULL, verified_at INTEGER NOT NULL,
      PRIMARY KEY(channel, platform)
    );
    CREATE TRIGGER IF NOT EXISTS remember_verified_setup AFTER UPDATE OF status ON requests
    WHEN NEW.tool='context' AND NEW.action='verify' AND NEW.status='completed'
    BEGIN
      INSERT INTO setup_history(channel,platform,verified_at)
      SELECT channel,platform,NEW.finished_at FROM setup_checks
        WHERE agent IS NULL AND request_id=NEW.request_id AND channel=NEW.channel_id
        AND NEW.finished_at < expires AND NEW.finished_at >= started
      ON CONFLICT(channel,platform) DO UPDATE SET verified_at=max(verified_at,excluded.verified_at);
    END;
    CREATE TRIGGER IF NOT EXISTS invalidate_changed_setup AFTER UPDATE ON channels
    WHEN OLD.config_json<>NEW.config_json OR OLD.paused<>NEW.paused OR OLD.kind<>NEW.kind
      OR OLD.managed<>NEW.managed OR OLD.state_directory IS NOT NEW.state_directory
    BEGIN
      DELETE FROM setup_checks WHERE channel=OLD.channel_id;
      DELETE FROM setup_history WHERE channel=OLD.channel_id;
    END;
    CREATE TRIGGER IF NOT EXISTS invalidate_deleted_setup AFTER DELETE ON channels
    BEGIN
      DELETE FROM setup_checks WHERE channel=OLD.channel_id;
      DELETE FROM setup_history WHERE channel=OLD.channel_id;
    END;
    CREATE TRIGGER IF NOT EXISTS cancel_frozen_setup AFTER UPDATE OF global_freeze ON control_state
    WHEN NEW.global_freeze=1 BEGIN DELETE FROM setup_checks; END;`);
    this.write(()=>{
      const fields=this.db.prepare('PRAGMA table_info(setup_checks)').all();
      if(!fields.some(f=>f.name==='browser_used'))this.db.exec('ALTER TABLE setup_checks ADD COLUMN browser_used INTEGER NOT NULL DEFAULT 0');
      if(!fields.some(f=>f.name==='slot'))this.db.exec(`ALTER TABLE setup_checks ADD COLUMN slot TEXT;
        ALTER TABLE setup_checks ADD COLUMN shared INTEGER NOT NULL DEFAULT 0;`);
    });
  }

  private write<T>(fn:()=>T){
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const result=fn();
      this.db.exec('COMMIT');
      return result;
    }finally{if(this.db.isTransaction)this.db.exec('ROLLBACK');}
  }

  begin(){
    return this.write(()=>{
      this.db.exec(`INSERT OR IGNORE INTO setup_intro(id,state)
        SELECT 1,'started' WHERE NOT EXISTS(SELECT 1 FROM channels) AND NOT EXISTS(SELECT 1 FROM requests)`);
      return !!this.db.prepare("SELECT 1 FROM setup_intro WHERE state='started' AND channel IS NULL").get();
    });
  }

  history() {
    const result = new Map<string,{platform:string;verified_at:number}[]>();
    for(const row of this.db.prepare('SELECT channel,platform,verified_at FROM setup_history ORDER BY verified_at DESC,platform').all()){
      const channel=String(row.channel);
      const records=result.get(channel)??[];
      records.push({platform:String(row.platform),verified_at:Number(row.verified_at)});
      result.set(channel,records);
    }
    return result;
  }

  finish(session:string,id:string) {
    return this.db.prepare(`UPDATE setup_intro SET state='completed',ticket=?
      WHERE state='started' AND EXISTS (
        SELECT 1 FROM setup_checks s JOIN requests r ON s.request_id=r.request_id
        WHERE s.id=? AND s.owner=? AND s.agent IS NULL AND s.channel=setup_intro.channel
          AND r.status='completed' AND r.finished_at<s.expires AND r.finished_at>?
      )`).run(id,id,digest(session),this.now()-installWindow).changes===1;
  }

  // Installation time starts with the successful receipt, never the issuance of the code.
  // Consume the consent only when the local user actually confirms the change.
  offerBrowser(session:string,id:string,channel:string) {
    this.db.prepare(`UPDATE setup_checks SET browser_used=1 WHERE id=? AND owner=? AND channel=? AND agent IS NULL AND browser_used=0
      AND EXISTS (SELECT 1 FROM requests r WHERE r.request_id=setup_checks.request_id AND r.channel_id=setup_checks.channel AND r.status='completed' AND r.finished_at<setup_checks.expires AND r.finished_at>?)`).run(id,digest(session),channel,this.now()-installWindow);
    return this.browserEligible(session,id,channel);
  }
  browserEligible(session:string,id:string,channel:string) {
    return !!this.db.prepare(`SELECT 1 FROM setup_checks s JOIN requests r ON s.request_id=r.request_id AND s.channel=r.channel_id
      WHERE s.id=? AND s.channel=? AND s.owner=? AND s.agent IS NULL AND s.browser_used=1 AND r.status='completed'
        AND r.finished_at<s.expires AND r.finished_at>?`).get(id,channel,digest(session),this.now()-installWindow);
  }
  consumeBrowser(session:string,id:string,channel:string,pathConfirmed:boolean) {
    return this.write(()=>(pathConfirmed || !!this.db.prepare("SELECT 1 FROM setup_intro WHERE state='completed' AND ticket=? AND channel=?").get(id,channel)) &&
      this.browserEligible(session,id,channel) && this.db.prepare('UPDATE setup_checks SET browser_used=2 WHERE id=? AND browser_used=1').run(id).changes===1);
  }

  start(session:string,channel:string,platform:string,bot?:VerificationTarget){
    return this.write(()=>{
      if(!this.db.prepare(`SELECT 1 FROM channels,control_state
        WHERE channel_id=? AND paused=0 AND global_freeze=0`).get(channel)){
        throw new UnionError('INVALID_ARGUMENT','Select an available channel.');
      }
      const now=this.now(),target=scope(bot),id=randomUUID();
      this.db.prepare(`DELETE FROM setup_checks WHERE expires<? OR (request_id IS NULL AND expires<?)
        OR (channel=? AND target=? AND owner=?)`).run(now-installWindow,now-duration,channel,target,digest(session));
      // Concurrent checks share a transport, not a failure budget. Reserve disjoint
      // prefixes and remember that overlap even if the other owner closes first.
      const slots=new Set(this.db.prepare('SELECT slot FROM setup_checks WHERE channel=? AND target=? AND expires>?')
        .all(channel,target,now).map(row=>row.slot));
      if(slots.size)this.db.prepare('UPDATE setup_checks SET shared=1 WHERE channel=? AND target=? AND expires>?')
        .run(channel,target,now);
      let code=generateCode();
      for(let i=0;slots.has(digest(code.slice(0,2)));i++){
        if(i>=32)throw new UnionError('VERIFICATION_UNAVAILABLE','Retry the check later.');
        code=generateCode();
      }
      this.db.prepare(`INSERT INTO setup_checks(id,owner,channel,platform,target,agent,challenge,started,expires,slot,shared)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id,digest(session),channel,platform,target,bot?.actor??null,
          digest(code),now,now+duration,digest(code.slice(0,2)),Number(slots.size>0));
      return {id,code,expires_at:now+duration};
    });
  }

  // Called after normal authorization and pause checks. No context, inbox,
  // file operation or external service is opened for a connection check.
  claim(channel:string,requestId:string,code:string,bot?:VerificationTarget){
    const ok=this.write(()=>{
      const target=scope(bot),now=this.now();
      const updated=this.db.prepare(`UPDATE setup_checks SET request_id=?
        WHERE channel=? AND target=? AND challenge=? AND request_id IS NULL
        AND expires>? AND attempts<8 AND EXISTS (
          SELECT 1 FROM requests WHERE request_id=? AND channel_id=? AND tool='context'
          AND action='verify' AND status='running' AND started_at>=setup_checks.started
        )`).run(requestId,channel,target,digest(code),now,requestId,channel);
      if(updated.changes)return true;
      this.db.prepare(`UPDATE setup_checks SET attempts=attempts+1 WHERE channel=? AND target=?
        AND request_id IS NULL AND expires>? AND attempts<8 AND (shared=0 OR slot=?)
        AND NOT EXISTS(SELECT 1 FROM setup_checks WHERE challenge=?)`).run(channel,target,now,digest(code.slice(0,2)),digest(code));
      return false;
    });
    if(!ok)throw new UnionError('VERIFICATION_FAILED','Check the code and channel, or request a fresh code.');
    return {verified:true,code};
  }

  recorded(requestId:string) {
    return !!this.db.prepare(`SELECT 1 FROM setup_checks s JOIN requests r ON s.request_id=r.request_id
      WHERE s.request_id=? AND r.status='completed' AND r.finished_at<s.expires`).get(requestId);
  }

  status(session:string,id:string,resolve:(agent:string,channel:string)=>VerificationTarget|undefined){
    const row=this.db.prepare(`SELECT s.*, r.status, r.finished_at, r.started_at FROM setup_checks s
      LEFT JOIN requests r ON s.request_id=r.request_id AND s.channel=r.channel_id
      WHERE s.id=? AND s.owner=?`).get(id,digest(session));
    if(!row)return;
    const channel_id=String(row.channel);
    if(row.agent && scope(resolve(String(row.agent),channel_id))!==row.target)return;
    if(row.status==='completed' && row.finished_at!=null && Number(row.finished_at)<Number(row.expires)){
      return {state:'verified',request_id:row.request_id,verified_at:row.finished_at,channel_id,platform:row.platform};
    }
    if(this.now()>=Number(row.expires))return {state:'expired'};
    if(Number(row.attempts)>=8)return {state:'locked'};
    if(row.request_id&&(row.status!=='running'||this.now()-Number(row.started_at)>=5000))return {state:'unavailable'};
    return {state:'pending'};
  }

  cancel(session:string,id?:string){
    if(id)this.db.prepare('DELETE FROM setup_checks WHERE owner=? AND id=?').run(digest(session),id);
    else this.db.prepare('DELETE FROM setup_checks WHERE owner=?').run(digest(session));
  }
}
