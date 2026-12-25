import type {DatabaseSync} from 'node:sqlite';
import * as z from 'zod/v4';
import {ScheduleError} from './errors.js';
import {installConditions,resetActiveConditionWindows,type ConditionTrigger} from './conditions.js';
import {githubEventTriggerSchema,hasVerifiedGitHubIntake,installGitHub} from './github.js';
import {audit} from './grants.js';

export const EVENT_SOURCES=['work.task_completed','github.issues','condition.file','condition.system'] as const;
export type EventSource=(typeof EVENT_SOURCES)[number];
const sourceSet=new Set<string>(EVENT_SOURCES);

const taskEventTriggerSchema=z.strictObject({
  type:z.literal('event'),
  source:z.literal('work.task_completed'),
  room_id:z.uuid().optional(),
  agent_id:z.union([z.uuid(),z.literal('codex')]).optional(),
  allow_automation:z.boolean().default(false),
  max_depth:z.int().min(1).max(4).default(2),
});
export const eventTriggerSchema=z.discriminatedUnion('source',[taskEventTriggerSchema,githubEventTriggerSchema]);
export type EventTrigger=z.infer<typeof eventTriggerSchema>;

export type EventRow={
  seq:number;source_id:string;event_key:string;entity_id:string;action:string;
  room_id:string|null;actor_id:string|null;source_time:number;received_at:number;
  payload:string;expires_at:number|null;root_run:string|null;lineage:string;
  depth:number;automation_origin:number;
};

const hasTable=(db:DatabaseSync,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);

function buildTaskTrigger(hasCompactions:boolean,hasChildren:boolean){
  const parentRoot=hasChildren
    ?",(SELECT l.root_run FROM automation_task_lineage l JOIN task_children c ON c.parent=l.task_id WHERE c.child=new.id)":'';
  const parentLineage=hasChildren
    ?",(SELECT l.lineage FROM automation_task_lineage l JOIN task_children c ON c.parent=l.task_id WHERE c.child=new.id)":'';
  const parentDepth=hasChildren
    ?",(SELECT l.depth FROM automation_task_lineage l JOIN task_children c ON c.parent=l.task_id WHERE c.child=new.id)":'';
  const parentAuto=hasChildren
    ?" OR EXISTS(SELECT 1 FROM task_children c LEFT JOIN automation_task_lineage pl ON pl.task_id=c.parent LEFT JOIN tasks pt ON pt.id=c.parent WHERE c.child=new.id AND (pl.task_id IS NOT NULL OR pt.creator_id='automation'))":'';
  const compactFilter=hasCompactions?" WHERE NOT EXISTS(SELECT 1 FROM dev_compactions WHERE task=new.id)":'';
  return `DROP TRIGGER IF EXISTS automation_task_completed;
    CREATE TRIGGER automation_task_completed AFTER UPDATE OF status ON tasks
      WHEN old.status!='completed' AND new.status='completed' BEGIN
        INSERT OR IGNORE INTO automation_events(
          source_id,event_key,entity_id,action,room_id,actor_id,source_time,received_at,payload,
          root_run,lineage,depth,automation_origin
        ) SELECT
          'work.task_completed',
          'task:'||new.id||':completed',
          new.id,
          'completed',
          new.room_id,
          new.agent_id,
          CAST(unixepoch('subsec')*1000 AS INTEGER),
          CAST(unixepoch('subsec')*1000 AS INTEGER),
          json_object('task_id',new.id,'room_id',new.room_id,'agent_id',new.agent_id,'native',new.native),
          coalesce((SELECT l.root_run FROM automation_task_lineage l WHERE l.task_id=new.id)${parentRoot},NULL),
          coalesce((SELECT l.lineage FROM automation_task_lineage l WHERE l.task_id=new.id)${parentLineage},'[]'),
          coalesce((SELECT l.depth FROM automation_task_lineage l WHERE l.task_id=new.id)${parentDepth},
            CASE WHEN new.creator_id='automation'${parentAuto} THEN 1 ELSE 0 END),
          CASE WHEN new.creator_id='automation' OR EXISTS(SELECT 1 FROM automation_task_lineage l WHERE l.task_id=new.id)${parentAuto} THEN 1 ELSE 0 END${compactFilter};
      END;`;
}

function needsTaskTrigger(db:DatabaseSync){
  if(!hasTable(db,'tasks'))return false;
  const sql=String(db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='automation_task_completed'").get()?.sql??'');
  if(!sql||!sql.includes('automation_task_lineage')||!sql.includes("THEN 1 ELSE 0 END")||sql.includes('l.task_id=new.id))'))return true;
  if(hasTable(db,'dev_compactions')&&!sql.includes('dev_compactions'))return true;
  if(hasTable(db,'task_children')&&!sql.includes('task_children'))return true;
  return false;
}

function ensureTaskTrigger(db:DatabaseSync){
  if(!needsTaskTrigger(db))return;
  const apply=()=>{
    if(!needsTaskTrigger(db))return;
    db.exec(buildTaskTrigger(hasTable(db,'dev_compactions'),hasTable(db,'task_children')));
  };
  if(db.isTransaction){apply();return}
  db.exec('BEGIN IMMEDIATE');
  try{apply();db.exec('COMMIT')}
  finally{if(db.isTransaction)db.exec('ROLLBACK')}
}

export function installEvents(db:DatabaseSync){
  const now=Date.now();
  db.exec(`
    CREATE TABLE IF NOT EXISTS automation_sources(
      source TEXT PRIMARY KEY,enabled INTEGER NOT NULL,updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS automation_events(
      seq INTEGER PRIMARY KEY AUTOINCREMENT,source_id TEXT NOT NULL,event_key TEXT NOT NULL,
      entity_id TEXT NOT NULL,action TEXT NOT NULL,room_id TEXT,actor_id TEXT,
      source_time INTEGER NOT NULL,received_at INTEGER NOT NULL,payload TEXT NOT NULL,
      expires_at INTEGER,root_run TEXT,lineage TEXT NOT NULL DEFAULT '[]',
      depth INTEGER NOT NULL DEFAULT 0,automation_origin INTEGER NOT NULL DEFAULT 0,
      UNIQUE(source_id,event_key));
    CREATE INDEX IF NOT EXISTS automation_events_pending ON automation_events(source_id,seq);
    CREATE TABLE IF NOT EXISTS automation_event_cursors(
      rule_id TEXT PRIMARY KEY REFERENCES automation_rules,source_id TEXT NOT NULL,last_seq INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS automation_cursors_source ON automation_event_cursors(source_id,last_seq);
    CREATE TABLE IF NOT EXISTS automation_task_lineage(
      task_id TEXT PRIMARY KEY,root_run TEXT NOT NULL,lineage TEXT NOT NULL,depth INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS automation_run_lineage(
      run_id TEXT PRIMARY KEY REFERENCES automation_runs(id) ON DELETE CASCADE,
      root_run TEXT NOT NULL,lineage TEXT NOT NULL,depth INTEGER NOT NULL);
  `);
  const placeholders=EVENT_SOURCES.map(()=>'?').join(',');
  if(Number(db.prepare(`SELECT count(*) n FROM automation_sources WHERE source IN (${placeholders})`).get(...EVENT_SOURCES)!.n)<EVENT_SOURCES.length){
    const seed=db.prepare('INSERT OR IGNORE INTO automation_sources(source,enabled,updated) VALUES(?,?,?)');
    for(const src of EVENT_SOURCES)seed.run(src,src==='work.task_completed'?1:0,now);
  }
  installGitHub(db);
  installConditions(db);
  ensureTaskTrigger(db);
}

export function isSourceEnabled(db:DatabaseSync,source:string){
  if(!sourceSet.has(source)||!hasTable(db,'automation_sources'))return false;
  if(source==='github.issues'&&!hasVerifiedGitHubIntake(db))return false;
  return Number(db.prepare('SELECT enabled FROM automation_sources WHERE source=?').get(source)?.enabled??0)===1;
}

export function isTriggerAuthorized(db:DatabaseSync,trigger:EventTrigger){
  if(!isSourceEnabled(db,trigger.source))return false;
  if(trigger.source==='github.issues'){
    if(!hasTable(db,'automation_github_repos'))return false;
    const row=db.prepare('SELECT actions FROM automation_github_repos WHERE repo_id=?').get(trigger.repo_id) as {actions:string}|undefined;
    if(!row)return false;
    if(trigger.actions){
      const allowed=new Set<string>(JSON.parse(row.actions) as string[]);
      if(!trigger.actions.every(a=>allowed.has(a)))return false;
    }
  }
  return true;
}

export function listSources(db:DatabaseSync,external=true){
  const visible=EVENT_SOURCES.filter(s=>s!=='github.issues'||(external&&hasVerifiedGitHubIntake(db)));
  const placeholders=visible.map(()=>'?').join(',');
  const rows=db.prepare(`SELECT source,enabled,updated FROM automation_sources WHERE source IN (${placeholders}) ORDER BY source`).all(...visible);
  return rows.map(r=>({source:String(r.source),enabled:Number(r.enabled)===1,updated:Number(r.updated)}));
}

export function setSourceEnabled(db:DatabaseSync,source:string,enabled:boolean,local:boolean,available=()=>true,operationId?:string,external=true){
  if(!local)throw new ScheduleError(403,'LOCAL_ONLY');
  if(!sourceSet.has(source))throw new ScheduleError(400,'INVALID_SOURCE');
  if(!external&&source==='github.issues'&&enabled)throw new ScheduleError(403,'LOCAL_REMINDERS_ONLY');
  const apply=()=>{
    const now=Date.now();
    const digest='source:'+source+':'+Number(enabled);
    if(operationId){
      if(db.prepare('SELECT 1 FROM automation_replays WHERE op=?').get(operationId))throw new ScheduleError(409,'OPERATION_CONFLICT');
      const replay=db.prepare('SELECT digest,result FROM automation_control_log WHERE op=?').get(operationId);
      if(replay){
        if(replay.digest!==digest)throw new ScheduleError(409,'OPERATION_CONFLICT');
        const cached=JSON.parse(String(replay.result)) as {sources:ReturnType<typeof listSources>};
        return external?cached:{sources:cached.sources.filter(s=>s.source!=='github.issues')};
      }
    }
    if(source==='github.issues'&&enabled&&!hasVerifiedGitHubIntake(db))throw new ScheduleError(409,'INTAKE_NOT_CONFIGURED');
    if(enabled&&!available())throw new ScheduleError(409,'MAINTENANCE');
    const prev=Number(db.prepare('SELECT enabled FROM automation_sources WHERE source=?').get(source)?.enabled??0)===1;
    if(prev!==enabled){
      db.prepare('INSERT OR REPLACE INTO automation_sources(source,enabled,updated) VALUES(?,?,?)').run(source,Number(enabled),now);
      if(enabled){
        const tail=Number(db.prepare('SELECT coalesce(max(seq),0) m FROM automation_events WHERE source_id=?').get(source)!.m);
        db.prepare('UPDATE automation_event_cursors SET last_seq=max(last_seq,?) WHERE source_id=?').run(tail,source);
      }else if(source==='condition.file'||source==='condition.system'){
        resetActiveConditionWindows(db,now,source==='condition.file'?'file':'system');
      }
      if(enabled&&!available())throw new ScheduleError(409,'MAINTENANCE');
      audit(db,null,null,'owner','source:'+source,enabled?'enabled':'disabled');
      db.exec('UPDATE automation_control SET revision=revision+1 WHERE id=1;UPDATE config SET rev=rev+1 WHERE id=1');
    }
    const result={sources:listSources(db,external)};
    if(operationId)db.prepare('INSERT INTO automation_control_log VALUES(?,?,?,?)').run(operationId,digest,now,JSON.stringify(result));
    return result;
  };
  if(db.isTransaction)return apply();
  db.exec('BEGIN IMMEDIATE');
  try{const out=apply();db.exec('COMMIT');return out}finally{if(db.isTransaction)db.exec('ROLLBACK')}
}

export function linkTaskLineage(db:DatabaseSync,taskId:string,info:{rootRun:string;lineage:string[];depth:number}){
  db.prepare('INSERT OR REPLACE INTO automation_task_lineage(task_id,root_run,lineage,depth) VALUES(?,?,?,?)')
    .run(taskId,info.rootRun,JSON.stringify(info.lineage),info.depth);
}

export function recordRunLineage(db:DatabaseSync,runId:string,rootRun:string,lineage:string[],depth:number){
  db.prepare('INSERT OR REPLACE INTO automation_run_lineage(run_id,root_run,lineage,depth) VALUES(?,?,?,?)')
    .run(runId,rootRun,JSON.stringify(lineage),depth);
}

export function armEventRule(db:DatabaseSync,ruleId:string,source:string){
  const tail=Number(db.prepare('SELECT coalesce(max(seq),0) m FROM automation_events WHERE source_id=?').get(source)!.m);
  db.prepare('INSERT OR REPLACE INTO automation_event_cursors(rule_id,source_id,last_seq) VALUES(?,?,?)').run(ruleId,source,tail);
}

export function advanceAllEventCursors(db:DatabaseSync){
  if(!hasTable(db,'automation_event_cursors'))return;
  db.exec(`UPDATE automation_event_cursors SET last_seq=max(last_seq,coalesce(
    (SELECT max(seq) FROM automation_events e WHERE e.source_id=automation_event_cursors.source_id),0))`);
}

export function deleteEventRule(db:DatabaseSync,ruleId:string){
  if(hasTable(db,'automation_event_cursors'))db.prepare('DELETE FROM automation_event_cursors WHERE rule_id=?').run(ruleId);
}

export function hasPendingEvents(db:DatabaseSync,external=true){
  if(!hasTable(db,'automation_event_cursors'))return false;
  const allowGh=external&&hasVerifiedGitHubIntake(db);
  const ext=allowGh?'':"AND c.source_id!='github.issues'";
  return !!db.prepare(`SELECT 1 FROM automation_event_cursors c
    JOIN automation_rules r ON r.id=c.rule_id
    JOIN automation_sources s ON s.source=c.source_id
    WHERE r.state='active' AND s.enabled=1 ${ext}
      AND EXISTS(SELECT 1 FROM automation_events e WHERE e.source_id=c.source_id AND e.seq>c.last_seq)
    LIMIT 1`).get();
}

export function nextPendingEventCursors(db:DatabaseSync,limit=16,external=true){
  const allowGh=external&&hasVerifiedGitHubIntake(db);
  const ext=allowGh?'':"AND c.source_id!='github.issues'";
  return db.prepare(`SELECT c.rule_id,c.source_id,c.last_seq FROM automation_event_cursors c
    JOIN automation_rules r ON r.id=c.rule_id
    JOIN automation_sources s ON s.source=c.source_id
    WHERE r.state='active' AND s.enabled=1 ${ext}
      AND EXISTS(SELECT 1 FROM automation_events e WHERE e.source_id=c.source_id AND e.seq>c.last_seq)
    ORDER BY c.last_seq,c.rule_id LIMIT ?`).all(limit) as Array<{rule_id:string;source_id:string;last_seq:number}>;
}

export function fetchEventsAfter(db:DatabaseSync,source:string,afterSeq:number,limit:number){
  return db.prepare('SELECT * FROM automation_events WHERE source_id=? AND seq>? ORDER BY seq ASC LIMIT ?')
    .all(source,afterSeq,limit) as EventRow[];
}

export function advanceEventCursor(db:DatabaseSync,ruleId:string,seq:number){
  db.prepare('UPDATE automation_event_cursors SET last_seq=? WHERE rule_id=?').run(seq,ruleId);
}

export function matchEvent(db:DatabaseSync,rule:{id:string;version:number},trigger:EventTrigger|ConditionTrigger,ev:EventRow,now:number):
  {ok:true;lineage:string[];depth:number;rootRun:string|null}|{ok:false}{
  if(trigger.type==='condition'){
    if(ev.source_id!==trigger.source||ev.entity_id!==rule.id)return {ok:false};
    if(ev.expires_at!==null&&now>=ev.expires_at){
      audit(db,rule.id,rule.version,'system','event_skip','skipped','expired');
      return {ok:false};
    }
    return {ok:true,lineage:[],depth:0,rootRun:null};
  }
  if(trigger.source==='github.issues'){
    if(ev.source_id!=='github.issues')return {ok:false};
    let parsed:{repo_id?:unknown;repo_epoch?:unknown;action?:unknown};
    try{parsed=JSON.parse(ev.payload)}catch{return {ok:false}}
    if(parsed.repo_id!==trigger.repo_id)return {ok:false};
    if(trigger.actions&&!trigger.actions.includes(ev.action as typeof trigger.actions[number]))return {ok:false};
    if(!hasVerifiedGitHubIntake(db)){
      audit(db,rule.id,rule.version,'system','event_skip','blocked','revoked');
      return {ok:false};
    }
    const repoRow=db.prepare('SELECT actions,epoch FROM automation_github_repos WHERE repo_id=?').get(trigger.repo_id) as {actions:string;epoch:string}|undefined;
    if(!repoRow||!parsed.repo_epoch||parsed.repo_epoch!==repoRow.epoch||!(JSON.parse(repoRow.actions) as string[]).includes(ev.action)){
      audit(db,rule.id,rule.version,'system','event_skip','blocked','revoked');
      return {ok:false};
    }
    if(ev.expires_at!==null&&now>=ev.expires_at){
      audit(db,rule.id,rule.version,'system','event_skip','skipped','expired');
      return {ok:false};
    }
    return {ok:true,lineage:[],depth:0,rootRun:null};
  }
  if(ev.source_id==='work.task_completed'&&hasTable(db,'dev_compactions')&&
    db.prepare('SELECT 1 FROM dev_compactions WHERE task=?').get(ev.entity_id))return {ok:false};
  if(trigger.room_id&&ev.room_id!==trigger.room_id)return {ok:false};
  if(trigger.agent_id&&ev.actor_id!==trigger.agent_id)return {ok:false};
  if(ev.expires_at!==null&&now>=ev.expires_at){
    audit(db,rule.id,rule.version,'system','event_skip','skipped','expired');
    return {ok:false};
  }
  let lineage:string[]=[];
  try{const parsed=JSON.parse(ev.lineage);if(Array.isArray(parsed))lineage=parsed.map(String)}catch{lineage=[]}
  if(ev.automation_origin){
    if(!trigger.allow_automation)return {ok:false};
    if(lineage.includes(rule.id)){
      audit(db,rule.id,rule.version,'system','event_skip','blocked','cycle');
      return {ok:false};
    }
    if(ev.depth>=trigger.max_depth){
      audit(db,rule.id,rule.version,'system','event_skip','blocked','depth');
      return {ok:false};
    }
  }
  return {ok:true,lineage,depth:ev.depth,rootRun:ev.root_run};
}
