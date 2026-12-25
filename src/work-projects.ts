import {homedir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {lstatSync,realpathSync} from 'node:fs';
import path from 'node:path';
import type {DatabaseSync} from 'node:sqlite';
import * as z from 'zod/v4';
import {absolutePath} from './native.js';

const change=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('register'),root:z.string().trim().min(1).max(32767),
    name:z.string().trim().min(1).max(128).optional(),password:z.string().optional()}),
  z.strictObject({action:z.literal('archive'),id:z.uuid(),archived:z.boolean(),password:z.string().optional()}),
]);

function init(db:DatabaseSync){
  db.exec('CREATE TABLE IF NOT EXISTS work_projects(id TEXT PRIMARY KEY,name TEXT NOT NULL,root TEXT UNIQUE NOT NULL,identity TEXT NOT NULL,archived INTEGER NOT NULL)');
}

// Resolve one component at a time so even a junction targeting a network share is rejected before traversal.
export function identify(value:string,allowDrive=false){
  try{
    if(!value||/^[\\/]{2}|[\x00-\x1f]|(?:^|[\\/])\.\.?(?:[\\/]|$)/.test(value))return;
    const target=path.resolve(absolutePath(value));
    let current=path.parse(target).root;
    if(!allowDrive&&target===current)return;
    for(const component of target.slice(current.length).split(path.sep)){
      current=path.join(current,component);
      if(!lstatSync(current).isDirectory())return;
    }
    const root=realpathSync.native(current);
    if(path.relative(root,current))return;
    const stat=lstatSync(root,{bigint:true});
    if(stat.isDirectory()&&stat.ino)return {root,identity:[stat.dev,stat.ino,stat.birthtimeNs].join(':')};
  }catch{ /* Missing, replaced or inaccessible directories have no grant. */ }
}

export function projectRoot(db:DatabaseSync,cwd:string):string|undefined{
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='work_projects'").get())return;
  // Only probe a directory already registered by the user.
  const grant=db.prepare('SELECT root,identity FROM work_projects WHERE root=? AND archived=0').get(cwd);
  if(!grant)return;
  const dir=identify(cwd);
  if(dir?.root===cwd&&dir.identity===grant.identity)return cwd;
}

export function projects(db:DatabaseSync){
  init(db);
  return db.prepare(`SELECT id,name,root,archived FROM work_projects p ORDER BY archived,
    (SELECT max(t.rowid) FROM tasks t JOIN dev_turns d ON d.task=t.id WHERE t.cwd=p.root) DESC,p.rowid DESC`).all()
    .map(row=>({id:String(row.id),root:String(row.root),name:String(row.name),archived:Boolean(row.archived)}));
}

export function homeDirectory(){return identify(homedir())?.root}

export function projectCatalog(db:DatabaseSync,local:boolean){
  const list=projects(db),root=homeDirectory();
  const home=root ? {id:'home',name:path.basename(root),root,archived:false,registered:!!projectRoot(db,root)} : null;
  return {projects:list,home,local};
}

function register(db:DatabaseSync,dir:{root:string;identity:string},name?:string){
  db.prepare('INSERT INTO work_projects(id,name,root,identity,archived) VALUES(?,?,?,?,0) ON CONFLICT(root) DO UPDATE SET name=excluded.name,identity=excluded.identity,archived=0')
    .run(randomUUID(),name??path.basename(dir.root),dir.root,dir.identity);
}

export function grantHome(db:DatabaseSync,cwd:unknown){
  const dir=identify(homedir());
  if(!dir||dir.root!==cwd)throw Error('Home unavailable');
  init(db);
  register(db,dir);
}

export function changeProject(db:DatabaseSync,body:unknown){
  const {data}=change.safeParse(body);
  if(!data)return false;
  init(db);
  db.exec('BEGIN IMMEDIATE');
  let committed=false;
  try{
    if(data.action==='register'){
      const dir=identify(data.root);
      if(!dir)return false;
      register(db,dir,data.name);
    }else{
      const row=db.prepare('SELECT root,identity FROM work_projects WHERE id=?').get(data.id);
      if(!row||(!data.archived&&identify(String(row.root))?.identity!==row.identity))return false;
      db.prepare('UPDATE work_projects SET archived=? WHERE id=?').run(Number(data.archived),data.id);
      if(data.archived){
        const pending=`SELECT c.msg FROM commands c JOIN dev_turns d ON d.task=c.task JOIN tasks t ON t.id=d.task
          WHERE t.cwd=? AND c.action IN ('start','steer') AND c.state IN ('queued','attaching')`;
        const root=String(row.root);
        db.prepare("UPDATE messages SET state='cancelled' WHERE id IN ("+pending+")").run(root);
        db.prepare("DELETE FROM delivery WHERE msg IN ("+pending+")").run(root);
        db.prepare(`UPDATE tasks SET status='stopped' WHERE status='queued' AND id IN
          (SELECT task FROM commands WHERE action='start' AND msg IN (${pending}))`).run(root);
        db.prepare("UPDATE commands SET state='cancelled' WHERE msg IN ("+pending+")").run(root);
        if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='automation_conditions'").get()){
          const now=Date.now();
          const affected=db.prepare(`SELECT c.rule_id,r.version FROM automation_conditions c JOIN automation_rules r ON r.id=c.rule_id
            WHERE r.state='active' AND c.kind='file' AND c.status!='unavailable' AND json_extract(r.trigger,'$.source')='condition.file'
              AND json_extract(r.trigger,'$.project_id')=?`).all(data.id) as Array<{rule_id:string;version:number}>;
          const upd=db.prepare("UPDATE automation_conditions SET status='unavailable',reason='project_revoked',pending_at=NULL,updated=? WHERE rule_id=?");
          const hasAudit=!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='automation_audit'").get();
          const log=hasAudit?db.prepare("INSERT INTO automation_audit(created,rule_id,version,source,action,outcome,reason) VALUES(?,?,?,'system','condition_unavailable','unavailable','project_revoked')"):undefined;
          for(const r of affected){upd.run(now,r.rule_id);log?.run(now,r.rule_id,r.version)}
          if(affected.length&&db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='automation_control'").get()){
            db.exec('UPDATE automation_control SET revision=revision+1 WHERE id=1');
          }
        }
      }
    }
    db.exec('UPDATE config SET rev=rev+1;COMMIT');
    committed=true;
    return true;
  }finally{
    if(!committed)db.exec('ROLLBACK');
  }
}

export function activeRoot(db:DatabaseSync,id:string){
  init(db);
  const project=db.prepare('SELECT root FROM work_projects WHERE id=? AND archived=0').get(id);
  if(project)return projectRoot(db,String(project.root));
}
