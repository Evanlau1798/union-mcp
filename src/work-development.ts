import { projectRoot } from './work-projects.js';
import { randomUUID } from 'node:crypto';
import { WorkData, check, clean, num, str, terminal, type Row } from './work-data.js';

type Change = (input: Row) => Row;
const actions = new Set(['develop','compact','publish','session_edit','enqueue','queue_edit','queue_cancel','queue_move','queue_steer','native_approve']);

const graphemes=new Intl.Segmenter();
function openingName(text:string){
  const line=text.replace(/\s+/g,' ').trim();
  const chars=Array.from(graphemes.segment(line),part=>part.segment);
  return chars.length>60?chars.slice(0,59).join('').trimEnd()+'…':line;
}

export class WorkDevelopment extends WorkData {
  constructor(file:string) {
    super(file);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS dev_sessions(
        id TEXT PRIMARY KEY,room_id TEXT UNIQUE,public_room_id TEXT,name TEXT,cwd TEXT,model TEXT,effort TEXT,
        pinned INTEGER DEFAULT 0,archived INTEGER DEFAULT 0,task_id TEXT);
      CREATE TABLE IF NOT EXISTS dev_queue(id INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,text TEXT,pos INTEGER);
      CREATE TABLE IF NOT EXISTS dev_chat_threads(session TEXT PRIMARY KEY,thread TEXT UNIQUE);
      CREATE TABLE IF NOT EXISTS dev_compactions(task TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS dev_queue_efforts(id INTEGER PRIMARY KEY REFERENCES dev_queue(id) ON DELETE CASCADE,effort TEXT);
      CREATE INDEX IF NOT EXISTS dev_pending ON dev_queue(session_id,pos);
      CREATE TABLE IF NOT EXISTS runtime_approvals(id TEXT PRIMARY KEY,task_id TEXT,summary TEXT,expires INTEGER,decision INTEGER);
      CREATE TABLE IF NOT EXISTS runtime_items(task TEXT,item TEXT,msg INTEGER UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
        phase TEXT,PRIMARY KEY(task,item));
      CREATE TABLE IF NOT EXISTS dev_selected_access(session TEXT PRIMARY KEY,access TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS dev_access(task TEXT PRIMARY KEY,access TEXT NOT NULL CHECK(access IN ('project','full')));
      CREATE TABLE IF NOT EXISTS dev_turns(task TEXT PRIMARY KEY,model TEXT,effort TEXT,started INTEGER,ended INTEGER);
      CREATE TABLE IF NOT EXISTS dev_pending_titles(task TEXT PRIMARY KEY);
      CREATE TRIGGER IF NOT EXISTS dev_named AFTER UPDATE OF name ON dev_sessions BEGIN
        DELETE FROM dev_pending_titles WHERE task=new.task_id;
        UPDATE rooms SET name=new.name WHERE id=new.room_id AND kind='development';
      END;
      CREATE TRIGGER IF NOT EXISTS dev_title_end AFTER UPDATE OF status ON tasks
      WHEN new.native AND new.status IN ('failed','stopped','unknown','completed') BEGIN
        DELETE FROM dev_pending_titles WHERE task=new.id;
      END;
      CREATE TRIGGER IF NOT EXISTS dev_end AFTER UPDATE OF status ON tasks
      WHEN new.native AND new.status IN ('failed','stopped','unknown','completed') BEGIN
        UPDATE dev_turns SET ended=coalesce(ended,CAST(unixepoch('subsec')*1000 AS INTEGER)) WHERE task=new.id;
        DELETE FROM runtime_approvals WHERE task_id=new.id;
      END;
    `);
  }

  protected override snapshot(actor:string,input:Row) {
    const state=super.snapshot(actor,input);
    if(actor!=='user')return state;
    const sessions=this.all(`SELECT s.*,coalesce(p.access,a.access) access,
      EXISTS(SELECT 1 FROM dev_chat_threads c JOIN tasks t ON t.thread_id=c.thread
        WHERE c.session=s.id AND t.id=s.task_id AND a.access='project' AND t.status IN ('completed','stopped','failed')) compactable
      FROM dev_sessions s LEFT JOIN dev_selected_access p ON p.session=s.id LEFT JOIN dev_access a ON s.task_id=a.task ORDER BY pinned DESC,s.rowid DESC`);
    const byRoom=new Map(sessions.map(s=>[s.room_id,s]));
    const turns=new Map(this.all('SELECT *,EXISTS(SELECT 1 FROM dev_compactions c WHERE c.task=dev_turns.task) compact FROM dev_turns LEFT JOIN dev_access USING(task)').map(t=>[t.task,t]));
    for(const t of state.tasks){
      const s=byRoom.get(t.room_id);
      if(s)Object.assign(t,{session_id:s.id,public_room_id:s.public_room_id},turns.get(t.id));
    }
    return Object.assign(state,{sessions,queue:this.all('SELECT * FROM dev_queue ORDER BY pos,id'),
      nativeApprovals:this.all('SELECT id,task_id,summary FROM runtime_approvals WHERE decision IS NULL AND expires>?',Date.now())});
  }

  steersFull(i:Row){
    const task=i.action==='steer'?str(i.task_id):this.get(
      'SELECT task_id FROM dev_queue q JOIN dev_sessions s ON q.session_id=s.id WHERE q.id=?',num(i.id))?.task_id;
    return !!task && !!this.get("SELECT 1 FROM dev_access WHERE task=? AND access='full'",String(task));
  }

  protected checkSteer(task:string,input?:Row){
    check(input?.model===undefined&&!this.get('SELECT 1 FROM dev_compactions WHERE task=?',task));
    if(input?.effort!==undefined){
      check(this.run('UPDATE dev_sessions SET effort=? WHERE task_id=?',str(input.effort,32),task).changes);
    }
    const dev=this.get('SELECT cwd FROM tasks JOIN dev_turns ON tasks.id=dev_turns.task WHERE tasks.id=?',task);
    if(dev)check(projectRoot(this.db,String(dev.cwd)),'Project not available.');
  }

  protected extension(actor:string,i:Row,change:Change,image:string|null):Row|undefined {
    const action=String(i.action);
    if(!actions.has(action))return;
    check(actor==='user');
    if(action==='native_approve'){
      check(typeof i.allow==='boolean');
      check(this.run('UPDATE runtime_approvals SET decision=? WHERE id=? AND decision IS NULL AND expires>?',
        Number(i.allow),str(i.id),Date.now()).changes);
      return {};
    }
    if(action==='publish'){
      const task=str(i.task_id);
      const s=this.get('SELECT public_room_id FROM dev_sessions WHERE room_id=?',String(this.task(actor,task).room_id));
      check(s?.public_room_id);
      const room=String(s.public_room_id);
      this.room(actor,room);
      return this.publish(room,task,clean(i.text),'commentary');
    }
    if(action.startsWith('queue_')){
      const id=num(i.id);
      const row=this.get('SELECT q.*,s.task_id FROM dev_queue q JOIN dev_sessions s ON s.id=q.session_id WHERE q.id=?',id);
      check(row);
      if(action==='queue_edit')this.run('UPDATE dev_queue SET text=? WHERE id=?',clean(i.text,4096),id);
      else if(action==='queue_move'){
        const list=this.all('SELECT id FROM dev_queue WHERE session_id=? AND id<>? ORDER BY pos,id',String(row.session_id),id);
        list.splice(num(i.position,list.length),0,{id});
        list.forEach((v,j)=>this.run('UPDATE dev_queue SET pos=? WHERE id=?',j,Number(v.id)));
      }else{
        if(action==='queue_steer')change({action:'steer',task_id:row.task_id,text:row.text});
        this.run('DELETE FROM dev_queue WHERE id=?',id);
      }
      return {};
    }
    if(action==='develop'&&!i.session_id){
      const id=randomUUID(),room=randomUUID(),name=openingName(clean(i.title,4096));
      const group=i.room_id?str(i.room_id):null;
      if(group)check(this.room(actor,group).kind==='group');
      this.run("INSERT INTO rooms(id,name,kind) VALUES(?,?,'development')",room,name);
      this.run("INSERT INTO members(room,actor) VALUES(?,'user')",room);
      this.run('INSERT INTO dev_sessions(id,room_id,public_room_id,name,cwd) VALUES(?,?,?,?,?)',
        id,room,group,name,str(i.cwd,32767));
      const result=this.startTurn(id,i,change,image);
      this.run('INSERT INTO dev_pending_titles VALUES(?)',String(result.task_id));
      if(group)this.publish(group,String(result.task_id),clean(i.public_title||'Codex',100),'plan');
      return result;
    }
    const id=str(i.session_id);
    const s=this.get('SELECT * FROM dev_sessions WHERE id=?',id);
    check(s);
    const current=this.task(actor,String(s.task_id));
    if(action==='session_edit'){
      if(i.name!==undefined)this.run('UPDATE dev_sessions SET name=? WHERE id=?',clean(i.name,100),id);
      if(typeof i.pinned==='boolean')this.run('UPDATE dev_sessions SET pinned=? WHERE id=?',Number(i.pinned),id);
      if(typeof i.archived==='boolean'){
        check(!i.archived||terminal.includes(String(current.status))&&!this.get('SELECT 1 FROM dev_queue WHERE session_id=?',id));
        this.run('UPDATE dev_sessions SET archived=? WHERE id=?',Number(i.archived),id);
      }
      return {};
    }
    check(!s.archived);
    if(action==='enqueue'){
      this.checkSteer(String(current.id),i);
      check(!terminal.includes(String(current.status)));
      const list=this.get('SELECT count(*) n,max(pos) last FROM dev_queue WHERE session_id=?',id)!;
      check(Number(list.n)<100);
      const row=Number(this.run('INSERT INTO dev_queue(session_id,text,pos) VALUES(?,?,?)',
        id,clean(i.text,4096),Number(list.last??-1)+1).lastInsertRowid);
      if(i.effort!==undefined)this.run('INSERT INTO dev_queue_efforts VALUES(?,?)',row,str(i.effort,32));
      return {id:row};
    }
    check(terminal.includes(String(current.status))&&current.status!=='unknown'&&current.thread_id);
    if(action==='compact'){
      check(this.get(`SELECT 1 FROM dev_chat_threads c JOIN dev_access a ON a.task=?
        WHERE c.session=? AND c.thread=? AND a.access='project'`,String(current.id),id,String(current.thread_id)));
      check(!this.get('SELECT 1 FROM dev_queue WHERE session_id=?',id));
      const result=this.startTurn(id,{title:'/compact'},change,null);
      this.run('INSERT INTO dev_compactions VALUES(?)',String(result.task_id));
      return result;
    }
    return this.startTurn(id,i,change,image);
  }

  titleWriter(task:string){
    if(!this.get('SELECT 1 FROM dev_pending_titles WHERE task=?',task))return;
    return (name:string)=>{
      if(Array.from(graphemes.segment(name)).length>36 || clean(name,100)!==name)return;
      // Check eligibility at write time, even when a user saved the original name again.
      this.tx(()=>this.run(`UPDATE dev_sessions SET name=? WHERE task_id=?
        AND task_id IN (SELECT task FROM dev_pending_titles)`,name,task));
    };
  }

  private publish(room:string,task:string,text:string,kind:string){
    const result=this.run(`INSERT INTO messages(room_id,sender_id,text,kind,task_id,mentions,created_at,state,depth)
      VALUES(?,'user',?,?,?,'[]',?,'stored',0)`,room,text,kind,task,Date.now());
    return {message_id:Number(result.lastInsertRowid)};
  }

  private startTurn(id:string,i:Row,change:Change,image:string|null):Row{
    const s=this.get('SELECT * FROM dev_sessions WHERE id=?',id)!;
    check(projectRoot(this.db,String(s.cwd)),'Project not available.');
    const previous=s.task_id?this.task('user',String(s.task_id)):null;
    const model=i.model?str(i.model,128):s.model as string|null;
    const effort=i.effort?str(i.effort,32):s.effort as string|null;
    const access=i.access??'project';
    check(access==='project'||access==='full');
    if(i.access!==undefined||!previous)this.run('INSERT OR REPLACE INTO dev_selected_access VALUES(?,?)',id,access);
    const resume=access==='project' && previous && this.get("SELECT 1 FROM dev_access WHERE task=? AND access='project'",String(previous.id));
    const next=change({action:'codex_start',room_id:s.room_id,title:i.title,cwd:s.cwd,thread_id:resume?previous.thread_id:null});
    this.run('INSERT INTO dev_access(task,access) VALUES(?,?)',String(next.task_id),access);
    this.run('UPDATE dev_sessions SET task_id=?,model=?,effort=? WHERE id=?',String(next.task_id),model,effort,id);
    this.run('INSERT INTO dev_turns(task,model,effort,started) VALUES(?,?,?,?)',String(next.task_id),model,effort,Date.now());
    if(image)this.run('UPDATE messages SET image_id=? WHERE id=?',image,Number(next.message_id));
    return {...next,session_id:id,image_id:image};
  }

  protected nextTurn(change:Change){
    const sql=`SELECT q.*,e.effort,s.cwd FROM dev_queue q LEFT JOIN dev_queue_efforts e USING(id) JOIN dev_sessions s ON s.id=q.session_id JOIN tasks t ON s.task_id=t.id
      WHERE t.status='completed' AND EXISTS(SELECT 1 FROM work_projects WHERE root=s.cwd AND archived=0) AND t.thread_id IS NOT NULL AND NOT s.archived
      AND NOT EXISTS(SELECT 1 FROM commands WHERE task=t.id AND state IN ('dispatching','unknown','queued'))
      ORDER BY q.pos,q.id LIMIT 1`;
    if(!this.get('SELECT 1 FROM dev_queue'))return;
    const ready=this.get(sql);
    if(!ready||!projectRoot(this.db,String(ready.cwd)))return;
    this.tx(()=>{
      const row=this.get(sql);
      if(!row)return;
      this.startTurn(String(row.session_id),{title:row.text,effort:row.effort},change,null);
      this.run('DELETE FROM dev_queue WHERE id=?',Number(row.id));
    });
  }

  protected recordItem(id:string,event:{text:string;kind?:string;item_id?:string;phase?:string;detail?:string}){
    if(!event.item_id||!event.phase)return false;
    const item=str(event.item_id,512);
    const prev=this.get('SELECT * FROM runtime_items WHERE task=? AND item=?',id,item);
    if(prev?.phase==='completed')return true;
    const text=event.text.trim()?clean(event.text.slice(0,16000)):'';
    if(prev){
      if(text)this.run('UPDATE messages SET text=? WHERE id=?',text,Number(prev.msg));
      this.run('UPDATE runtime_items SET phase=? WHERE msg=?',event.phase,Number(prev.msg));
    }else if(text){
      const msg=this.run(`INSERT INTO messages(room_id,sender_id,text,kind,task_id,mentions,created_at,state,depth)
        SELECT room_id,'codex',?,?,id,'[]',?,'stored',1 FROM tasks WHERE id=?`,text,event.kind||'status',Date.now(),id);
      this.run('INSERT INTO runtime_items VALUES(?,?,?,?)',id,item,msg.lastInsertRowid,event.phase);
    }
    if(event.detail && event.phase==='completed'){
      this.run(`INSERT OR REPLACE INTO tool_details(msg,detail)
        SELECT msg,? FROM runtime_items WHERE task=? AND item=?`,clean(event.detail),id,item);
    }
    return true;
  }

  askRuntime(task:string,id:string,summary:string,expires:number){
    check(clean(summary)===summary);
    this.tx(()=>this.run('INSERT INTO runtime_approvals VALUES(?,?,?,?,NULL)',id,task,clean(summary),expires));
  }
  runtimeDecision(id:string){
    const r=this.get('SELECT decision FROM runtime_approvals WHERE id=? AND expires>?',id,Date.now());
    return r?.decision===null?undefined:r?.decision===1;
  }
  forgetRuntime(id:string){this.tx(()=>this.run('DELETE FROM runtime_approvals WHERE id=?',id))}
  recoverRuntime(){this.tx(()=>this.run('DELETE FROM runtime_approvals'))}
}
