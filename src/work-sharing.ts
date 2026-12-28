import {messageAttachments} from './work-attachments.js';
import {EventEmitter} from 'node:events';
import {activeEvents} from './work-events-monitor.js';
import type {DatabaseSync} from 'node:sqlite';
import {check,num,str,type Row} from './work-data.js';

// Same-process sends can dispatch immediately. Other processes still see durable mail on the next poll.
export const mail = new EventEmitter();
export function initSharing(db:DatabaseSync){
  db.exec(`
    CREATE TABLE IF NOT EXISTS work_shares(source TEXT,target TEXT,PRIMARY KEY(source,target));
    CREATE TABLE IF NOT EXISTS work_pins(room TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS group_limits(room TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE, value INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS work_preferences(id INTEGER PRIMARY KEY,default_access TEXT,max_chain INTEGER);
    INSERT OR IGNORE INTO work_preferences VALUES(1,'project',10);
    CREATE TABLE IF NOT EXISTS work_event_preferences(actor TEXT PRIMARY KEY,events TEXT);
    CREATE TABLE IF NOT EXISTS work_notifications(id INTEGER PRIMARY KEY AUTOINCREMENT,actor TEXT,msg INTEGER,kind TEXT,room TEXT,created INTEGER,UNIQUE(actor,msg,kind));
    CREATE TABLE IF NOT EXISTS work_versions(msg INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,rev INTEGER);
    CREATE INDEX IF NOT EXISTS by_version ON work_versions(rev);
    CREATE TRIGGER IF NOT EXISTS work_revision AFTER INSERT ON messages BEGIN
      INSERT INTO work_versions SELECT new.id,rev+1 FROM config;
    END;
    CREATE TRIGGER IF NOT EXISTS work_change AFTER UPDATE OF text,state ON messages BEGIN
      INSERT OR REPLACE INTO work_versions SELECT new.id,rev+1 FROM config;
    END;
    CREATE TRIGGER IF NOT EXISTS work_forget AFTER DELETE ON messages BEGIN
      DELETE FROM work_notifications WHERE msg=old.id;
    END;
  `);
}

export function preferences(db:DatabaseSync){
  return db.prepare('SELECT default_access,max_chain FROM work_preferences WHERE id=1').get()!;
}

export function roomLimit(db:DatabaseSync,room:string){
  return Number(db.prepare('SELECT value FROM group_limits WHERE room=?').get(room)?.value??preferences(db).max_chain);
}
export function allowsDepth(db:DatabaseSync,depth:number,room?:string){
  const limit=room?roomLimit(db,room):Number(preferences(db).max_chain);
  return limit===0||depth<=limit;
}

export function groupBots(db:DatabaseSync,room:string){
  return db.prepare(`SELECT a.id,a.name,a.platform FROM members m JOIN agents a ON a.id=m.actor
    WHERE m.room=? AND a.id NOT IN ('user','codex') AND NOT a.archived AND a.scope IS NULL`).all(room);
}

export function findRoom(db:DatabaseSync,key:string){
  const room=db.prepare(`SELECT r.id,coalesce(s.name,r.name) name,coalesce(s.id,r.id) key,r.archived
    FROM rooms r LEFT JOIN dev_sessions s ON s.room_id=r.id WHERE r.id=? OR s.id=?`).get(key,key);
  check(room);
  return String(room.id);
}

export function share(db:DatabaseSync,source:string,target:string){
  check(source!==target);
  check(db.prepare("SELECT 1 FROM members WHERE room=? AND actor='user'").get(source));
  check(db.prepare("SELECT 1 FROM members WHERE room=? AND actor='user'").get(target));
  db.prepare('INSERT OR IGNORE INTO work_shares VALUES(?,?)').run(source,target);
}

export function linkMessage(db:DatabaseSync,id:number){
  const m=db.prepare("SELECT text,room_id FROM messages WHERE id=? AND sender_id='user'").get(id);
  if(!m)return;
  for(const [,key] of String(m.text).matchAll(/union:\/\/session\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})(?![\w/-])/gi)){
    const source=db.prepare('SELECT id FROM rooms WHERE id=? UNION SELECT room_id FROM dev_sessions WHERE id=?').get(key.toLowerCase(),key.toLowerCase());
    if(source&&source.id!==m.room_id)share(db,String(source.id),String(m.room_id));
  }
}

export function listShares(db:DatabaseSync,source:string){
  return db.prepare(`SELECT coalesce(d.id,r.id) target_id,coalesce(d.name,r.name) name FROM work_shares w
    JOIN rooms r ON r.id=w.target LEFT JOIN dev_sessions d ON d.room_id=r.id WHERE w.source=?`).all(source);
}

function canRead(db:DatabaseSync,actor:string,room:string,localRoom?:string){
  if(localRoom)return room===localRoom||!!db.prepare('SELECT 1 FROM work_shares WHERE source=? AND target=?').get(room,localRoom);
  if(actor==='user')return true;
  return !!db.prepare(`SELECT 1 FROM members m JOIN agents a ON a.id=m.actor
    WHERE m.actor=? AND NOT a.archived AND (m.room=? OR EXISTS(
      SELECT 1 FROM work_shares WHERE source=? AND target=m.room))`).get(actor,room,room);
}

export function canReadFile(db:DatabaseSync,actor:string,id:number,localRoom?:string){
  const m=db.prepare("SELECT room_id FROM messages WHERE id=? AND state!='cancelled'").get(id);
  return !!m&&canRead(db,actor,String(m.room_id),localRoom);
}

export function readChat(db:DatabaseSync,actor:string,i:Row,localRoom?:string){
  db.exec('SAVEPOINT read_chat');
  try{return readPage(db,actor,i,localRoom)}
  finally{db.exec('RELEASE read_chat')}
}

function readPage(db:DatabaseSync,actor:string,i:Row,localRoom?:string){
  const room=findRoom(db,str(i.session_id).toLowerCase().replace(/^union:\/\/session\//,''));
  check(canRead(db,actor,room,localRoom));
  const n=num(i.turn_limit??10,50),max=num(i.max_output_chars_per_item??4000,16000);
  check(n>0&&max>0);
  const cursor=i.cursor==null?Number.MAX_SAFE_INTEGER:num(Number(str(i.cursor)));
  const since=i.since==null?-1:num(i.since);
  const {name,status}=db.prepare(`SELECT coalesce(d.name,r.name) name,t.status FROM rooms r
    LEFT JOIN dev_sessions d ON d.room_id=r.id LEFT JOIN tasks t ON t.id=d.task_id WHERE r.id=?`).get(room)!;
  const revision=db.prepare('SELECT rev FROM config').get()!.rev;
  const rows=db.prepare(`SELECT m.task_id,m.id,m.sender_id,m.kind,m.text,m.created_at,m.image_id,
    p.phase,t.status,detail FROM messages m LEFT JOIN work_versions v ON m.id=v.msg
    LEFT JOIN runtime_items p ON p.msg=m.id LEFT JOIN tool_details o ON o.msg=m.id LEFT JOIN tasks t ON t.id=m.task_id
    WHERE m.room_id=? AND m.id<? AND m.state!='cancelled' AND (? OR m.sender_id!='automation') AND coalesce(v.rev,0)>?
    ORDER BY m.id DESC LIMIT 51`).all(room,cursor,Number(actor==='user'&&!localRoom),since);
  // A task groups its progress and tools. Cap long turns and resume from the cursor.
  let count=0,turns=0;
  for(const row of rows){
    if(!row.task_id||row.task_id!==rows[count-1]?.task_id)turns++;
    if(turns>n||count===50)break;
    count++;
  }
  const messages=rows.slice(0,count).reverse().map(({task_id,detail,text,...m})=>{
    const tool=['tool','file','mcp','search'].includes(String(m.kind));
    const value=tool&&!i.include_outputs?String(m.kind):String(text);
    return {...m,attachments:messageAttachments(db,Number(m.id)),text:value.slice(0,max),truncated:value.length>max||!!(i.include_outputs&&String(detail??'').length>max),
      ...(i.include_outputs&&detail?{output:String(detail).slice(0,max)}:{})};
  });
  return {name,status,revision,messages,cursor:rows.length>count?String(rows[count-1].id):null};
}

export function enqueue(db:DatabaseSync,id:number,targets:string[]){
  const m=db.prepare('SELECT * FROM messages WHERE id=?').get(id)!;
  if(m.kind==='message'&&!allowsDepth(db,Number(m.depth),String(m.room_id)))return;
  const room=String(m.room_id),dm=db.prepare('SELECT kind FROM rooms WHERE id=?').get(room)?.kind==='dm';
  const send=db.prepare('INSERT OR IGNORE INTO work_notifications(actor,msg,kind,room,created) VALUES(?,?,?,?,?)');
  const insert=(actor:string,kind:string)=>send.run(actor,id,'work.'+kind,room,Date.now());
  const completed=m.task_id&&db.prepare("SELECT 1 FROM tasks WHERE id=? AND status='completed'").get(m.task_id);
  for(const {actor} of db.prepare("SELECT actor FROM members WHERE room=? AND actor NOT IN ('user','codex',?)").all(room,m.sender_id)){
    const peer=String(actor);
    const addressed=targets.includes(peer);
    if(m.kind==='message'&&!dm){
      if(!addressed)continue;
      const active=activeEvents(db,peer,room);
      const mention=active.includes('work.mentioned')||!active.includes('work.message_created');
      insert(peer,mention?'mentioned':'message_created');
    }else if(addressed)insert(peer,m.kind==='plan'?'task_assigned':m.kind==='steer'?'steer':dm?'direct_message':'mentioned');
    if(completed)insert(peer,'task_completed');
  }
}
