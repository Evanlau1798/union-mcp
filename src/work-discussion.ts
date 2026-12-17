import type {DatabaseSync} from 'node:sqlite';
import {check, type Row} from './work-data.js';
import {allowsDepth} from './work-sharing.js';

const total=6;
export function installDiscussion(db:DatabaseSync){
  db.exec(`
    CREATE TABLE IF NOT EXISTS work_discussion(
      msg INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      root INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      actor TEXT NOT NULL, peer TEXT NOT NULL, turn INTEGER NOT NULL, expires INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS cancel_discussion_join AFTER INSERT ON members BEGIN
      UPDATE work_discussion SET expires=0 WHERE msg IN (SELECT id FROM messages WHERE room_id=new.room);
    END;
    CREATE TRIGGER IF NOT EXISTS cancel_discussion_members AFTER DELETE ON members BEGIN
      UPDATE work_discussion SET expires=0 WHERE msg IN (SELECT id FROM messages WHERE room_id=old.room);
    END;
    CREATE TRIGGER IF NOT EXISTS cancel_discussion_archive AFTER UPDATE OF archived ON rooms WHEN new.archived BEGIN
      UPDATE work_discussion SET expires=0 WHERE msg IN (SELECT id FROM messages WHERE room_id=new.id);
    END;
  `);
}

// Only a turn issued by the host counts. Text supplied by a sender never authorizes a handoff.
export function discussion(db:DatabaseSync,room:string,msg:number,actor:string){
  const row=db.prepare(`SELECT d.*,topic.text FROM work_discussion d
    JOIN messages topic ON topic.id=d.root WHERE d.msg=? AND topic.room_id=?`).get(msg,room);
  if(!row)return;
  const turn=Number(row.turn);
  if(turn>total||row.actor!==actor||Number(row.expires)<=Date.now()||
    !allowsDepth(db,total-1)||
    db.prepare("SELECT 1 FROM messages WHERE room_id=? AND kind='message' AND id>? LIMIT 1").get(room,msg)||
    !eligible(db,room,actor,String(row.peer)))return null;
  return {view:{root_id:row.root,turn,total,topic:row.text},peer:String(row.peer),expires:Number(row.expires)};
}

function eligible(db:DatabaseSync,room:string,a:string,b:string){
  return a!==b&&db.prepare(`SELECT count(*) n FROM members m JOIN agents a ON a.id=m.actor
    WHERE m.room=? AND m.actor IN (?,?) AND a.id NOT IN ('user','codex') AND NOT a.archived AND a.scope IS NULL`)
    .get(room,a,b)?.n===2;
}

export function routeDiscussion(db:DatabaseSync,actor:string,room:Row,input:Row,to:string[],image:string|null,
  post:(targets:string[],broadcast?:boolean)=>{message_id:number}){
  const group=String(room.id);
  const prev=input.reply_to&&actor!=='user'?discussion(db,group,Number(input.reply_to),actor):undefined;
  if(input.discussion===undefined&&(prev===undefined||(prev===null&&!input.ack_reply)))return post(to,room.kind==='group');
  check(room.kind==='group'&&!input.task_id&&!image&&(input.attachments===undefined||Array.isArray(input.attachments)&&!input.attachments.length)&&
    typeof input.text==='string'&&input.text.length<=2000&&!/union:\/\/session\//i.test(input.text));
  let next:string,peer:string,turn:number,expires:number;
  if(input.discussion!==undefined){
    check(actor==='user'&&input.discussion===true&&!input.reply_to&&to.length===2&&
      eligible(db,group,to[0]!,to[1]!)&&allowsDepth(db,total-1));
    [next,peer]=[to[0]!,to[1]!];
    turn=1;
    expires=Date.now()+15*60000;
  }else{
    check(prev&&input.ack_reply===true&&to.length===0);
    next=prev.peer;peer=actor;turn=prev.view.turn+1;expires=prev.expires;
  }
  if(turn>total)return post([]);
  const result=post([next]);
  db.prepare('INSERT INTO work_discussion(msg,root,actor,peer,turn,expires) VALUES(?,?,?,?,?,?)')
    .run(result.message_id,prev?.view.root_id??result.message_id,next,peer,turn,expires);
  return result;
}
