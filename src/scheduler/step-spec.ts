import * as z from 'zod/v4';
import {clean} from '../work-data.js';
import {ScheduleError} from './errors.js';

export const stepPurposeSchema=z.enum(['ask','handoff','summary']);
export type StepPurpose=z.infer<typeof stepPurposeSchema>;

const safeText=z.string().trim().min(1).max(2000)
  .refine(s=>!s.includes('\0')&&!/union:\/\//i.test(s)&&clean(s)===s);

export const stepSpecSchema=z.strictObject({
  step_key:z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/),
  depends_on:z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/).optional(),
  purpose:stepPurposeSchema,
  actor:z.uuid().optional(),
  room:z.uuid(),
  text:safeText,
  max_summary_chars:z.int().min(40).max(1500).default(800),
});
export type StepSpec=z.infer<typeof stepSpecSchema>;
export const stepsSpecSchema=z.array(stepSpecSchema).min(1).max(8);

export function sanitizeHandoffSummary(raw:string,maxChars=800){
  const stripped=raw
    .replace(/\0|[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/g,'')
    .replace(/<(thinking|reasoning)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,' ')
    .replace(/<\/(?:thinking|reasoning)\s*>/gi,' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g,' ')
    .replace(/union:\/\/[^\s)\]>'"]+/gi,'[redacted-link]')
    .replace(/data:[^\s)\]>'"]*;base64,[a-z0-9+/=]+/gi,'[redacted-data]')
    .replace(/\s+/g,' ')
    .trim();
  if(!stripped)return '[empty summary]';
  // Pre-slice to <=4000 code points (<=8000 UTF-16 code units, <=16 KiB UTF-8) safely below clean()'s 16,000-unit ceiling.
  const head=Array.from(stripped).slice(0,4000).join('');
  const cleaned=clean('Summary: '+head,16000).replace(/^Summary:\s*/,'').trim();
  const bounded=Array.from(cleaned).slice(0,Math.max(1,Math.min(1500,maxChars))).join('').trim();
  return bounded||'[empty summary]';
}

export function validateStepGraph(steps:StepSpec[]){
  const byKey=new Map<string,StepSpec>();
  for(const s of steps){
    if(byKey.has(s.step_key))throw new ScheduleError(400,'INVALID_RULE');
    if(s.purpose==='summary'&&s.actor!==undefined)throw new ScheduleError(400,'INVALID_RULE');
    if(s.purpose!=='summary'&&!s.actor)throw new ScheduleError(400,'INVALID_RULE');
    byKey.set(s.step_key,s);
  }
  const usedParents=new Set<string>();
  for(const s of steps){
    if(s.depends_on===s.step_key)throw new ScheduleError(400,'STEP_CYCLE');
    if(s.depends_on!==undefined&&!byKey.has(s.depends_on))throw new ScheduleError(400,'INVALID_RULE');
    if(s.purpose==='handoff'&&!s.depends_on)throw new ScheduleError(400,'INVALID_RULE');
    if(s.depends_on){
      if(byKey.get(s.depends_on)?.purpose==='summary')throw new ScheduleError(400,'INVALID_RULE');
      // P6 enforces strict linear serial chains (out-degree <= 1, single explicit actor per step).
      if(usedParents.has(s.depends_on))throw new ScheduleError(400,'INVALID_RULE');
      usedParents.add(s.depends_on);
    }
  }
  const color=new Map<string,number>();
  for(const s of steps){
    let cur:StepSpec|undefined=s;
    const seen=new Set<string>();
    while(cur){
      if(seen.has(cur.step_key))throw new ScheduleError(400,'STEP_CYCLE');
      if(color.get(cur.step_key)===2)break;
      seen.add(cur.step_key);
      cur=cur.depends_on?byKey.get(cur.depends_on):undefined;
    }
    for(const k of seen)color.set(k,2);
  }
  if(steps.filter(s=>!s.depends_on).length!==1)throw new ScheduleError(400,'INVALID_RULE');
}

export function buildStepCancelTrigger(hasNotif:boolean,hasRecovery:boolean){
  const notifDel=hasNotif
    ?"DELETE FROM work_notifications WHERE msg IN (SELECT msg FROM automation_step_origins WHERE run_id=new.id AND reply_id IS NULL AND purpose!='summary');":'';
  const recDel=hasRecovery
    ?"DELETE FROM work_recovery WHERE msg IN (SELECT msg FROM automation_step_origins WHERE run_id=new.id AND reply_id IS NULL AND purpose!='summary');":'';
  return `DROP TRIGGER IF EXISTS automation_step_run_cancel;
    CREATE TRIGGER automation_step_run_cancel AFTER UPDATE OF state ON automation_runs
      WHEN old.state IN ('queued','dispatched') AND new.state IN ('cancelled','timed_out','failed','unknown','held') BEGIN
        UPDATE automation_steps SET state='cancelled',reason=coalesce(new.reason,'stopped'),
          updated=coalesce(new.completed_at,unixepoch()*1000)
          WHERE run_id=new.id AND state IN ('pending','dispatched');
        UPDATE messages SET state='cancelled'
          WHERE id IN (SELECT msg FROM automation_step_origins WHERE run_id=new.id AND reply_id IS NULL AND purpose!='summary');
        UPDATE delivery SET state='cancelled'
          WHERE msg IN (SELECT msg FROM automation_step_origins WHERE run_id=new.id AND reply_id IS NULL AND purpose!='summary');
        ${notifDel}
        ${recDel}
      END;`;
}

export const stepReplyTrigger=`DROP TRIGGER IF EXISTS automation_step_reply;
    CREATE TRIGGER automation_step_reply AFTER INSERT ON messages
      WHEN new.kind='message' AND new.reply_to IS NOT NULL AND new.state!='cancelled' AND trim(new.text)!='' BEGIN
        UPDATE automation_step_origins SET reply_id=new.id
          WHERE msg=new.reply_to AND room=new.room_id AND actor=new.sender_id AND reply_id IS NULL
            AND EXISTS(
              SELECT 1 FROM automation_steps s JOIN automation_runs r ON r.id=s.run_id
              JOIN automation_rule_steps rs ON rs.rule_id=r.rule_id AND rs.step_key=s.step_key
              JOIN work_connections c ON c.actor=rs.actor AND c.id=rs.connection AND c.paired_at IS NOT NULL
              JOIN work_identity i ON i.id=c.id AND i.generation=rs.generation
              WHERE s.run_id=automation_step_origins.run_id AND s.step_key=automation_step_origins.step_key
                AND s.state='dispatched' AND s.fence=automation_step_origins.fence
                AND s.deadline>new.created_at AND r.state='dispatched'
                AND rs.revoked IS NULL AND rs.actor=new.sender_id AND rs.room=new.room_id);
        UPDATE automation_steps SET state='succeeded',result_ref='msg:'||new.id,updated=new.created_at
          WHERE state='dispatched' AND EXISTS(
            SELECT 1 FROM automation_step_origins o
            WHERE o.run_id=automation_steps.run_id AND o.step_key=automation_steps.step_key
              AND o.msg=new.reply_to AND o.reply_id=new.id);
        UPDATE automation_runs SET state='completed',completed_at=new.created_at
          WHERE id IN (SELECT run_id FROM automation_step_origins WHERE msg=new.reply_to AND reply_id=new.id)
            AND state='dispatched'
            AND NOT EXISTS(SELECT 1 FROM automation_steps WHERE run_id=automation_runs.id AND state!='succeeded');
      END;`;

export const stepHooksSql=`
    CREATE TRIGGER IF NOT EXISTS automation_step_forget BEFORE DELETE ON messages
      WHEN old.sender_id='automation' BEGIN
        UPDATE automation_runs SET state='cancelled',reason='cleared',completed_at=unixepoch()*1000
          WHERE state='dispatched' AND id IN (SELECT run_id FROM automation_step_origins WHERE msg=old.id AND reply_id IS NULL);
      END;
    CREATE TRIGGER IF NOT EXISTS automation_rstep_close_room AFTER UPDATE OF archived ON rooms WHEN new.archived BEGIN
      UPDATE automation_rule_steps SET revoked=1 WHERE room=new.id;
    END;
    CREATE TRIGGER IF NOT EXISTS automation_rstep_member_left AFTER DELETE ON members BEGIN
      UPDATE automation_rule_steps SET revoked=1 WHERE room=old.room;
    END;
    CREATE TRIGGER IF NOT EXISTS automation_rstep_member_changed AFTER INSERT ON members BEGIN
      UPDATE automation_rule_steps SET revoked=1 WHERE room=new.room;
    END;
    CREATE TRIGGER IF NOT EXISTS automation_rstep_unpaired AFTER DELETE ON work_connections BEGIN
      UPDATE automation_rule_steps SET revoked=1 WHERE connection=old.id;
    END;
    CREATE TRIGGER IF NOT EXISTS automation_rstep_replaced AFTER UPDATE OF generation ON work_identity
      WHEN old.generation!=new.generation BEGIN
      UPDATE automation_rule_steps SET revoked=1 WHERE connection=old.id;
    END;
    CREATE TRIGGER IF NOT EXISTS automation_rstep_reset AFTER DELETE ON work_identity BEGIN
      UPDATE automation_rule_steps SET revoked=1 WHERE connection=old.id;
    END;`;

export const stepTablesSql=`
    CREATE TABLE IF NOT EXISTS automation_rule_steps(
      rule_id TEXT NOT NULL REFERENCES automation_rules(id) ON DELETE CASCADE,
      ord INTEGER NOT NULL,step_key TEXT NOT NULL,depends_on TEXT,purpose TEXT NOT NULL,
      actor TEXT,room TEXT NOT NULL,text TEXT NOT NULL,max_summary_chars INTEGER NOT NULL DEFAULT 800,
      connection TEXT,generation INTEGER,member_digest TEXT NOT NULL,approved INTEGER,revoked INTEGER,
      PRIMARY KEY(rule_id,step_key));
    CREATE INDEX IF NOT EXISTS automation_rstep_room ON automation_rule_steps(room);
    CREATE INDEX IF NOT EXISTS automation_rstep_conn ON automation_rule_steps(connection);
    CREATE TABLE IF NOT EXISTS automation_steps(
      run_id TEXT NOT NULL REFERENCES automation_runs(id) ON DELETE CASCADE,
      ord INTEGER NOT NULL,step_key TEXT NOT NULL,depends_on TEXT,purpose TEXT NOT NULL,
      actor TEXT,room TEXT NOT NULL,owner_epoch INTEGER NOT NULL DEFAULT 0,deadline INTEGER,
      result_ref TEXT,result_summary TEXT,state TEXT NOT NULL,reason TEXT,
      lease_id TEXT,fence INTEGER NOT NULL DEFAULT 0,attempt INTEGER NOT NULL DEFAULT 0,updated INTEGER NOT NULL,
      PRIMARY KEY(run_id,step_key));
    CREATE INDEX IF NOT EXISTS automation_steps_active ON automation_steps(state,deadline)
      WHERE state IN ('pending','dispatched');
    CREATE INDEX IF NOT EXISTS automation_steps_run ON automation_steps(run_id,ord);
    CREATE TABLE IF NOT EXISTS automation_step_origins(
      msg INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL REFERENCES automation_runs(id) ON DELETE CASCADE,
      step_key TEXT NOT NULL,purpose TEXT NOT NULL,actor TEXT,room TEXT NOT NULL,
      fence INTEGER NOT NULL,reply_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
      UNIQUE(run_id,step_key,purpose));
    CREATE INDEX IF NOT EXISTS automation_sorigin_run ON automation_step_origins(run_id,step_key);
    CREATE TRIGGER IF NOT EXISTS automation_steps_revoked AFTER UPDATE OF revoked ON automation_rule_steps
      WHEN new.revoked=1 AND old.revoked IS NULL BEGIN
        UPDATE automation_rule_steps SET revoked=1 WHERE rule_id=new.rule_id AND revoked IS NULL;
        UPDATE automation_rules SET state='paused',next_at=NULL,approved=0,version=version+1
          WHERE id=new.rule_id AND state!='deleted';
        UPDATE automation_runs SET state='cancelled',reason='revoked',completed_at=unixepoch()*1000
          WHERE rule_id=new.rule_id AND state IN ('queued','dispatched');
      END;`;
