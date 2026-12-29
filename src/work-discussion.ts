import type {DatabaseSync} from 'node:sqlite';
import {check, type Row} from './work-data.js';
import {allowsDepth,roomLimit} from './work-sharing.js';

const legacyTotal=6;
const idle=15*60000;
const latestMessage="(SELECT id FROM messages WHERE room_id=? AND kind='message' ORDER BY id DESC LIMIT 1)";
export function installDiscussion(db:DatabaseSync){
  db.exec(`
    CREATE TABLE IF NOT EXISTS work_discussion(
      msg INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      root INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      actor TEXT NOT NULL, peer TEXT NOT NULL, turn INTEGER NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS group_rounds(
      root INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,lim INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS by_round ON work_discussion(root,turn);
    CREATE TRIGGER IF NOT EXISTS close_ignored_round AFTER UPDATE OF state ON delivery WHEN new.state='ignored' BEGIN
      UPDATE work_discussion SET expires=0 WHERE msg=new.msg AND actor=new.actor;
    END;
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

export function groupState(db:DatabaseSync,room:string){
  const max_chain=roomLimit(db,room);
  const row=db.prepare(`SELECT d.root root_id,d.turn-1 used,d.expires expires_at,coalesce(g.lim,?) total
    FROM work_discussion d LEFT JOIN group_rounds g ON g.root=d.root
    WHERE d.msg=${latestMessage} AND d.expires>?`).get(legacyTotal,room,Date.now());
  return {max_chain,...(row?{round:row}:{})};
}

export function controlGroup(db:DatabaseSync,room:Row,i:Row){
  check(room.kind==='group'&&!room.archived);
  const id=String(room.id);
  const {round,max_chain}=groupState(db,id);
  if(i.action==='stop_group'){
    check(round&&i.root_id===round.root_id);
  }else{
    const n=i.max_chain;
    check(typeof n==='number'&&(n===0?i.confirm_unlimited===true:[1,3,5,10,20,50].includes(n)));
    if(i.previous!==undefined)check(i.previous===max_chain);
    db.prepare('INSERT OR REPLACE INTO group_limits VALUES(?,?)').run(id,n);
    if(n===max_chain)return {};
  }
  if(round)db.prepare('UPDATE work_discussion SET expires=0 WHERE root=?').run(round.root_id);
  return {};
}

// Historical turn order for dashboard receipts only. It conveys no delivery authorization.
export function attachTurnOrder(db:DatabaseSync,chat:Map<unknown,Row>){
  const rows=db.prepare(`SELECT d.msg,d.actor,d.peer,d.turn,d.expires,coalesce(g.lim,6) total,r.replied_at,
      CASE WHEN r.replied_at IS NULL THEN (SELECT n.created_at FROM messages n
        WHERE n.room_id=m.room_id AND n.kind='message' AND n.id>d.msg ORDER BY n.id LIMIT 1) END AS interrupted
    FROM work_discussion d JOIN messages m ON m.id=d.msg
    LEFT JOIN group_rounds g ON g.root=d.root LEFT JOIN work_reads r ON r.msg=d.msg AND r.actor=d.actor
    WHERE d.msg IN (SELECT value FROM json_each(?))`).all(JSON.stringify([...chat.keys()]));
  const now=Date.now();
  for(const {msg,actor,peer,turn,total,expires,replied_at,interrupted} of rows){
    let closed;
    if(replied_at==null){
      if(!expires||interrupted!=null&&Number(interrupted)<Number(expires))closed='stopped';
      else if(now>=Number(expires))closed='expired';
    }
    chat.get(msg)!.discussion={actor,peer,turn,total,expires_at:expires,...(closed&&{closed})};
  }
}

// Only a turn issued by the host counts. Text supplied by a sender never authorizes a handoff.
export function discussion(db:DatabaseSync,room:string,msg:number,actor:string){
  const row=db.prepare(`SELECT d.*,topic.text,g.lim FROM work_discussion d LEFT JOIN group_rounds g ON g.root=d.root
    JOIN messages topic ON topic.id=d.root WHERE d.msg=? AND topic.room_id=?`).get(msg,room);
  if(!row)return;
  const turn=Number(row.turn),total=Number(row.lim??legacyTotal);
  if(row.actor!==actor||Number(row.expires)<=Date.now()||!turnWithinLimit(db,room,row)||
    db.prepare("SELECT 1 FROM messages WHERE room_id=? AND kind='message' AND id>? LIMIT 1").get(room,msg)||
    !eligible(db,room,actor,String(row.peer)))return null;
  return {automatic:row.lim!=null,view:{root_id:row.root,turn,total,topic:row.text},peer:String(row.peer),expires:Number(row.expires)};
}

// Waiting follows the original discussion even when its latest turn belongs to the peer.
export function discussionWaitUntil(db:DatabaseSync,room:string,until:number,root?:number){
  const now=Date.now();
  if(until<=now)return 0;
  if(root===undefined)return until;
  const turn=db.prepare(`SELECT d.turn,d.actor,d.peer,d.expires,g.lim FROM work_discussion d
    LEFT JOIN group_rounds g ON g.root=d.root WHERE d.msg=${latestMessage} AND d.root=? AND d.expires>?`).get(room,root,now);
  if(!turn||!turnWithinLimit(db,room,turn)||!eligible(db,room,String(turn.actor),String(turn.peer)))return 0;
  return Math.min(until,Number(turn.expires));
}

function turnWithinLimit(db:DatabaseSync,room:string,row:Row){
  const total=Number(row.lim??legacyTotal);
  return (total<=0||Number(row.turn)<=total)&&(row.lim==null?allowsDepth(db,total-1,room):roomLimit(db,room)===total);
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
  const auto=input.auto_turns!==undefined;
  if(actor!=='user'&&room.kind==='group'){
    check(!auto);
    if(!prev){
      // A late response must never downgrade a stopped turn into a normal broadcast.
      const last=db.prepare("SELECT id FROM messages WHERE room_id=? AND kind='message' ORDER BY id DESC LIMIT 1").get(group);
      check(!db.prepare('SELECT 1 FROM work_discussion d JOIN group_rounds g ON g.root=d.root WHERE d.msg IN (?,?)')
        .get(last?.id??null,Number(input.reply_to??0)));
      if(db.prepare("SELECT 1 FROM group_limits WHERE room=? AND value=1").get(group)){
        check(to.every(id=>id==='user')&&input.reply_to&&db.prepare("SELECT 1 FROM messages WHERE id=? AND room_id=? AND sender_id='user'").get(Number(input.reply_to),group));
        return post(to);
      }
    }
  }
  if(!auto&&input.discussion===undefined&&(prev===undefined||(prev===null&&!input.ack_reply)))return post(to,room.kind==='group');
  check(room.kind==='group'&&!input.task_id&&!image&&(input.attachments===undefined||Array.isArray(input.attachments)&&!input.attachments.length)&&
    typeof input.text==='string'&&input.text.length<=2000&&!/union:\/\/session\//i.test(input.text));
  let next:string,peer:string,turn:number,expires:number;
  let total=legacyTotal;
  if(auto||input.discussion!==undefined){
    check(actor==='user'&&!input.reply_to&&to.length===2&&eligible(db,group,to[0]!,to[1]!));
    if(auto){
      total=roomLimit(db,group);
      check(input.discussion===undefined&&input.auto_turns===total&&total!==1);
    }else check(input.discussion===true&&allowsDepth(db,total-1,group));
    [next,peer]=[to[0]!,to[1]!];
    turn=1;expires=Date.now()+idle;
  }else{
    check(prev&&input.ack_reply===true&&to.length===0);
    next=prev.peer;peer=actor;turn=prev.view.turn+1;
    total=prev.view.total;
    expires=prev.automatic?Date.now()+idle:prev.expires;
  }
  if(total&&turn>total)return post([]);
  // Stop a ping-pong loop when the same speaker repeats an identical answer three times.
  if(prev?.automatic&&turn>=6){
    const recent=db.prepare(`SELECT m.text FROM work_discussion d JOIN messages m ON m.id=d.msg
      WHERE d.root=? AND m.sender_id=? ORDER BY d.turn DESC LIMIT 2`).all(prev.view.root_id,actor);
    if(recent.length===2&&recent.every(m=>m.text===input.text))return post([]);
  }
  const result=post([next]);
  db.prepare('INSERT INTO work_discussion(msg,root,actor,peer,turn,expires) VALUES(?,?,?,?,?,?)')
    .run(result.message_id,prev?.view.root_id??result.message_id,next,peer,turn,expires);
  if(auto){
    db.prepare('INSERT INTO group_rounds VALUES(?,?)').run(result.message_id,total);
    db.prepare('INSERT OR IGNORE INTO group_limits VALUES(?,?)').run(group,total);
  }
  return result;
}
