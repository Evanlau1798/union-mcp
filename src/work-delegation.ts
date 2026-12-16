import type {DatabaseSync} from 'node:sqlite';
import {check, str, terminal, type Row} from './work-data.js';

type Grant={members:string[],limit:number};

export class WorkDelegation {
  constructor(private readonly db:DatabaseSync){
    db.exec(`
      CREATE TABLE IF NOT EXISTS task_children(
        parent TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        child TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE);
      CREATE INDEX IF NOT EXISTS children_by_parent ON task_children(parent);
      CREATE TABLE IF NOT EXISTS task_grants(
        task TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
        members TEXT NOT NULL,cap INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS task_stops ON messages(task_id) WHERE kind='stop';
      CREATE TRIGGER IF NOT EXISTS drop_transferred_grant AFTER UPDATE OF agent_id ON tasks
        BEGIN DELETE FROM task_grants WHERE task=new.id; END;
      CREATE TRIGGER IF NOT EXISTS remove_delegated_member AFTER DELETE ON members BEGIN
        DELETE FROM task_grants WHERE task IN (SELECT id FROM tasks WHERE room_id=old.room)
          AND EXISTS (SELECT 1 FROM json_each(members) WHERE value=old.actor);
      END;
    `);
  }
  parent(task:string){
    return this.db.prepare('SELECT parent FROM task_children WHERE child=?').get(task)?.parent;
  }
  children(task:string){
    return this.db.prepare(`SELECT t.id,t.room_id,t.agent_id FROM task_children c JOIN tasks t ON t.id=c.child
      WHERE c.parent=? AND t.status IN ('running','queued','waiting')`).all(task);
  }
  stop(task:string){
    return this.db.prepare("SELECT id FROM messages WHERE task_id=? AND kind='stop' LIMIT 1").get(task)?.id;
  }
  private grant(id:string):Grant|undefined{
    const row=this.db.prepare('SELECT members,cap FROM task_grants WHERE task=?').get(id);
    if(row)return {members:JSON.parse(String(row.members)),limit:Number(row.cap)};
  }
  private group(actor:string,parent:Row){
    const id=String(parent.id);
    check(!this.parent(id)&&!terminal.includes(String(parent.status))&&!this.stop(id));
    let room=String(parent.room_id);
    const dev=this.db.prepare('SELECT public_room_id FROM dev_sessions WHERE room_id=?').get(room);
    if(dev){
      check(actor==='user'&&parent.native&&dev.public_room_id);
      room=String(dev.public_room_id);
    }
    check(this.db.prepare("SELECT 1 FROM rooms WHERE id=? AND kind='group' AND NOT archived").get(room));
    return room;
  }
  private eligible(room:string,parent:Row,id:string){
    check(id!=='user'&&id!=='codex'&&id!==parent.agent_id);
    check(this.db.prepare(`SELECT 1 FROM members m JOIN agents a ON a.id=m.actor
      WHERE m.room=? AND a.id=? AND NOT a.archived AND a.scope IS NULL`).get(room,id));
  }
  configure(parent:Row,members:string[],limit:number){
    const room=this.group('user',parent);
    check(limit>0&&!parent.native);
    for(const id of members)this.eligible(room,parent,id);
    this.db.prepare('DELETE FROM task_grants WHERE task=?').run(String(parent.id));
    if(members.length)this.db.prepare('INSERT INTO task_grants VALUES(?,?,?)')
      .run(String(parent.id),JSON.stringify(members),limit);
    return {room_id:room};
  }
  target(actor:string,parent:Row,input:Row){
    const room=this.group(actor,parent);
    const id=str(input.agent_id);
    this.eligible(room,parent,id);
    const grant=this.grant(String(parent.id));
    check(actor==='user'||(actor===parent.agent_id&&grant?.members.includes(id)));
    const children=this.children(String(parent.id));
    check(children.length<(grant?.limit??3)&&!children.some(c=>c.agent_id===id));
    return room;
  }
  checkControl(actor:string,child:Row,action:string){
    const parent=this.parent(String(child.id));
    if(!parent)return;
    const row=this.db.prepare('SELECT * FROM tasks WHERE id=?').get(parent);
    check(row?.agent_id===actor&&this.grant(String(parent))?.members.includes(String(child.agent_id)));
    if(action==='steer')check(!terminal.includes(String(row.status))&&!this.stop(String(parent))&&!this.stop(String(child.id)));
  }
  recipient(task:string){
    const row=this.db.prepare(`SELECT a.id FROM task_children c JOIN tasks p ON p.id=c.parent
      JOIN tasks t ON t.id=c.child AND t.room_id=p.room_id
      JOIN agents a ON a.id=p.agent_id JOIN members m ON m.actor=a.id AND m.room=p.room_id
      WHERE c.child=? AND NOT p.native AND NOT a.archived`).get(task);
    return row?[String(row.id)]:[];
  }
  decorate(actor:string,tasks:Row[],messages:Row[]){
    const visible=new Map(tasks.map(t=>[t.id,t]));
    if(actor!=='user')for(const msg of messages){
      if(msg.task_id&&!visible.has(msg.task_id))msg.task_id=null;
    }
    for(const link of this.db.prepare('SELECT parent,child FROM task_children').iterate()){
      const child=visible.get(link.child);
      if(child&&visible.has(link.parent))child.parent_id=link.parent;
    }
    for(const row of this.db.prepare('SELECT task,members,cap FROM task_grants').iterate()){
      const task=visible.get(row.task);
      if(task&&(actor==='user'||actor===task.agent_id))
        task.delegation={members:JSON.parse(String(row.members)),limit:Number(row.cap)};
    }
    for(const row of this.db.prepare("SELECT task_id FROM messages WHERE kind='stop'").iterate()){
      const task=visible.get(row.task_id);
      if(task)task.stop_requested=true;
    }
  }
}
