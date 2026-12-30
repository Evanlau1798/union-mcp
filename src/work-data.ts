import {installTiming,timingEnabled,receiverTag} from './work-timing.js';
import {initConnections} from './work-inbox-schema.js';
import {installRoomAvatars,attachRoomAvatars} from './work-room-avatar.js';
import {installReceipts,attachReceipts} from './work-receipts.js';
import {discussion,installDiscussion,groupState} from './work-discussion.js';
import {ignoredReason,inboxPageMax,inboxWaitMax} from './work-mcp-contracts.js';
import {setTimeout as delay} from 'node:timers/promises';
import {allowsDepth,groupBots} from './work-sharing.js';
import {messageAttachments} from './work-attachments.js';
import {DatabaseSync, type SQLInputValue} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {UnionError} from './errors.js';
import {redactPreview} from './telemetry-redact.js';
import {available,currentTurn,standby,type Receiver} from './work-handling.js';
import {hasWakeTests,withoutWakeTest} from './work-wake-test.js';

export type Row = Record<string,unknown>;
export const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
export function check(ok:unknown, reason='Work action or target not allowed.'):asserts ok {
  if(!ok) throw new UnionError('INVALID_ARGUMENT',reason);
}
export function str(value:unknown,max=128){
  check(typeof value==='string' && value.trim() && value.length<=max && !value.includes('\0'),'Missing or invalid Work field.');
  return value.trim();
}
export function ids(value:unknown){
  check(Array.isArray(value)&&value.length<=100);
  return [...new Set(value.map(id=>str(id)))];
}
export function num(value:unknown,max=Number.MAX_SAFE_INTEGER){
  check(typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=max);
  return value;
}
export function clean(value:unknown,max=16000){
  const text=str(value,max).replace(/(?:uw|uevt|uwake|upair)_[a-f0-9]{64}/gi,'[REDACTED]');
  // Keep wake codes like 123456e12345 literal through JSON-aware redaction.
  const prose=/^[0-9a-f]{12}$/i.test(text)||/^\[(?:running|failed|declined|unconfirmed|success)\b[^\]]*\] |^\[[^\]\n]+\]\(/.test(text);
  const result=String(JSON.parse(redactPreview(prose?'Work: '+text:text,128000).preview));
  return prose?result.replace(/^Work: /,''):result;
}
export const terminal=['completed','stopped','unknown','failed'];
const pendingMail=`FROM delivery d JOIN messages m ON m.id=d.msg JOIN rooms r ON r.id=m.room_id
  JOIN members a ON a.actor=d.actor AND a.room=r.id
  WHERE d.actor=? AND m.sender_id!='automation' AND d.state='stored' AND m.state!='cancelled' AND NOT r.archived
    AND NOT EXISTS(SELECT 1 FROM work_reads rd WHERE rd.msg=d.msg AND rd.actor=d.actor AND rd.replied_at IS NOT NULL)
    AND NOT EXISTS(SELECT 1 FROM work_wake_decisions q WHERE q.msg=d.msg AND q.actor=d.actor AND q.state IN ('refused','stopped'))`;
const ordinaryMail=(db:DatabaseSync)=>pendingMail+` AND NOT EXISTS(SELECT 1 FROM work_mail_tests WHERE msg=d.msg)
  AND ${currentTurn('m','$now')} AND ${withoutWakeTest('m',hasWakeTests(db),{actor:'d.actor',clock:'$now'})}`;
export class WorkData {
  readonly db:DatabaseSync;
  private readonly waitOwners=new Set<string>();
  constructor(file:string){
    mkdirSync(dirname(file),{recursive:true});
    this.db=new DatabaseSync(file);
    this.db.exec(`PRAGMA busy_timeout=3500; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS config(id INTEGER PRIMARY KEY,rev INTEGER,ask INTEGER);
      INSERT OR IGNORE INTO config VALUES(1,0,0);
      CREATE TABLE IF NOT EXISTS agents(id TEXT PRIMARY KEY,name TEXT,platform TEXT,parent_id TEXT,secret TEXT UNIQUE,
        archived INTEGER DEFAULT 0,keep INTEGER DEFAULT 0,last_seen INTEGER DEFAULT 0,wake_at INTEGER,
        interval_min INTEGER DEFAULT 0,until INTEGER,wake_status TEXT DEFAULT 'off',scope TEXT);
      CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY,name TEXT,kind TEXT,archived INTEGER DEFAULT 0,dm TEXT UNIQUE);
      CREATE TABLE IF NOT EXISTS members(room TEXT,actor TEXT,seen INTEGER DEFAULT 0,PRIMARY KEY(room,actor));
      CREATE INDEX IF NOT EXISTS actor_rooms ON members(actor,room);
      CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,room_id TEXT,title TEXT,agent_id TEXT,creator_id TEXT,
        cwd TEXT,status TEXT,thread_id TEXT,created_at INTEGER,native INTEGER);
      CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT,room_id TEXT,sender_id TEXT,text TEXT,kind TEXT,
        task_id TEXT,reply_to INTEGER,mentions TEXT,created_at INTEGER,state TEXT,image_id TEXT UNIQUE,depth INTEGER);
      CREATE INDEX IF NOT EXISTS chat ON messages(room_id,id);
      CREATE INDEX IF NOT EXISTS chat_replies ON messages(reply_to,sender_id) WHERE reply_to IS NOT NULL;
      CREATE TABLE IF NOT EXISTS delivery(msg INTEGER,actor TEXT,state TEXT,PRIMARY KEY(msg,actor));
      CREATE INDEX IF NOT EXISTS unread ON delivery(actor,state,msg);
      CREATE TABLE IF NOT EXISTS work_reply_acks(msg INTEGER,actor TEXT,PRIMARY KEY(msg,actor),
        FOREIGN KEY(msg,actor) REFERENCES delivery(msg,actor) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS work_ignored(msg INTEGER,actor TEXT,reason TEXT NOT NULL,PRIMARY KEY(msg,actor),
        FOREIGN KEY(msg,actor) REFERENCES delivery(msg,actor) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS receipts(actor TEXT,op TEXT,digest TEXT,result TEXT,PRIMARY KEY(actor,op));
      CREATE TABLE IF NOT EXISTS approvals(id TEXT PRIMARY KEY,actor TEXT,action TEXT,summary TEXT,created_at INTEGER,input TEXT);
      CREATE TABLE IF NOT EXISTS commands(id INTEGER PRIMARY KEY AUTOINCREMENT,task TEXT,action TEXT,msg INTEGER,state TEXT DEFAULT 'queued');
      CREATE TABLE IF NOT EXISTS profiles(id TEXT PRIMARY KEY REFERENCES agents(id),bio TEXT NOT NULL,avatar TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tool_details(msg INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,detail TEXT NOT NULL);
    `);
    initConnections(this.db);
    installReceipts(this.db);
    installDiscussion(this.db);
    installRoomAvatars(this.db);
    installTiming(this.db);
  }
  close(){
    try{
      for(const owner of this.waitOwners)this.run('DELETE FROM work_waiting WHERE owner=?',owner);
    }finally{this.db.close()}
  }
  protected run(sql:string,...p:SQLInputValue[]){return this.db.prepare(sql).run(...p)}
  protected get(sql:string,...p:SQLInputValue[]):Row|undefined{return this.db.prepare(sql).get(...p)}
  protected all(sql:string,...p:SQLInputValue[]):Row[]{return this.db.prepare(sql).all(...p)}
  protected tx<T>(fn:()=>T){
    this.db.exec('BEGIN IMMEDIATE');
    try{const result=fn();this.run('UPDATE config SET rev=rev+1');this.db.exec('COMMIT');return result}
    catch(e){this.db.exec('ROLLBACK');throw e}
  }
  revision(){return Number(this.get('SELECT rev FROM config')!.rev)}
  protected ask(){return !!this.get('SELECT ask FROM config')!.ask}
  protected active(actor:string){
    if(actor==='user')return;
    check(this.get('SELECT id FROM agents WHERE id=? AND NOT archived',actor),'Agent unavailable.');
  }
  authenticate(token:string){
    const a=this.get(`SELECT id,last_seen FROM agents WHERE secret=? AND NOT archived
      AND NOT EXISTS (SELECT 1 FROM work_channel_only WHERE actor=agents.id)`,hash(str(token)));
    check(a,'Agent pairing required.');
    if(!this.db.isTransaction&&Date.now()-Number(a.last_seen)>10000)this.tx(()=>this.run('UPDATE agents SET last_seen=? WHERE id=?',Date.now(),String(a.id)));
    return String(a.id);
  }
  protected orphanedDM(room:Row,members?:unknown[]){
    if(room.kind!=='dm')return false;
    const ids=String(room.dm??'').split(':');
    const present=members??this.all('SELECT actor FROM members WHERE room=?',String(room.id)).map(m=>m.actor);
    return ids.length!==2||ids.some(id=>!present.includes(id));
  }
  protected room(actor:string,id:string,write=true){
    const r=this.get('SELECT * FROM rooms WHERE id=?',id);
    check(r&&(!write||(!r.archived&&!this.orphanedDM(r))));
    check(actor==='user'||this.get('SELECT 1 FROM members WHERE room=? AND actor=?',id,actor));
    return r;
  }
  protected task(actor:string,id:string){
    const t=this.get('SELECT * FROM tasks WHERE id=?',id);
    check(t);
    this.room(actor,String(t.room_id));
    return t;
  }
  protected visible(actor:string){
    return actor==='user'?'1':'room_id IN (SELECT room FROM members WHERE actor=?)';
  }
  // Event webhooks can be unavailable even though a bot has a message to pick up.
  hasPendingMessage(actor:string){
    return !!this.db.prepare(`SELECT 1 ${ordinaryMail(this.db)} AND m.kind='message'
      AND NOT EXISTS (SELECT 1 FROM work_reads WHERE actor=d.actor AND msg=d.msg)
      LIMIT 1`).get({now:Date.now()},actor);
  }
  hint(actor:string,task?:string){
    this.active(actor);
    const scope=this.taskScope(actor)??task;
    return Number(this.db.prepare('SELECT count(*) n '+ordinaryMail(this.db)+' AND (? IS NULL OR m.task_id=?)')
      .get({now:Date.now()},actor,scope??null,scope??null)!.n);
  }
  taskScope(actor:string){return this.get('SELECT scope FROM agents WHERE id=?',actor)?.scope as string|null|undefined}
  protected rows(rows:Row[]):Row[]{
    return rows.map(m=>({...m,attachments:messageAttachments(this.db,Number(m.id)),mentions:JSON.parse(String(m.mentions))}));
  }
  protected typing(actor:string,id:number,active:unknown){
    check(actor!=='user'&&typeof active==='boolean');
    const until=active?Date.now()+60000:null;
    check(this.run(`UPDATE work_reads SET replying_until=? WHERE msg=? AND actor=? AND replied_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM work_ignored i WHERE i.msg=work_reads.msg AND i.actor=work_reads.actor)
      AND EXISTS(SELECT 1 FROM messages m JOIN rooms r ON r.id=m.room_id JOIN members a ON a.room=r.id
        WHERE m.id=work_reads.msg AND a.actor=work_reads.actor AND NOT r.archived
          AND m.kind='message' AND m.state!='cancelled')`,until,id,actor).changes);
    return {message_id:id,replying_until:until};
  }
  protected acknowledge(actor:string,id:number,state:string,reply=false,reason?:unknown){
    const m=this.get('SELECT room_id,state FROM messages WHERE id=?',id);
    check(m&&m.state!=='cancelled');
    this.room(actor,String(m.room_id));
    if(state==='ignored'){
      const code=ignoredReason.safeParse(reason);
      check(code.success&&actor!=='user');
      check(this.run("UPDATE delivery SET state='ignored' WHERE msg=? AND actor=? AND state='stored'",id,actor).changes);
      this.run('INSERT INTO work_ignored VALUES(?,?,?)',id,actor,code.data);
      this.run(`INSERT INTO work_reads(msg,actor,read_at) VALUES(?,?,?)
        ON CONFLICT(msg,actor) DO UPDATE SET replying_until=NULL`,id,actor,Date.now());
      this.run('DELETE FROM work_notifications WHERE actor=? AND msg=?',actor,id);
      return {message_id:id,state,reason:code.data};
    }
    check(reason===undefined&&['read','adopted'].includes(state));
    check(this.run(`UPDATE delivery SET state=CASE WHEN state='adopted' THEN state ELSE ? END
      WHERE actor=? AND msg=? AND state NOT IN ('cancelled','ignored')`,state,actor,id).changes);
    if(reply)check(this.run('INSERT OR IGNORE INTO work_reply_acks VALUES(?,?)',id,actor).changes,
      'This delivery already has an acknowledged reply.');
    this.run("UPDATE messages SET state=? WHERE id=? AND state!='adopted'",state,id);
    return {message_id:id};
  }
  async wait(actor:string,input:Row,signal?:AbortSignal,guard?:()=>void,receiver?:Receiver,
    trace:{source:'wait'|'open'|'reply';replyId?:number;permitted?:()=>boolean;yieldIfIdle?:(atDeadline:boolean)=>boolean}={source:'wait'}):Promise<Row>{
    const duration=num(input.wait_ms??0,actor==='user'?30000:inboxWaitMax);
    const deadline=performance.now()+duration;
    const until=input.standby_until===undefined?undefined:num(input.standby_until,8640000000000000);
    const after=num(input.after??0);
    const key=this.get('SELECT secret FROM agents WHERE id=?',actor)?.secret;
    let rev=-1;
    const now=Date.now(),end=Math.min(now+duration,until??Infinity);
    const owner=receiver&&!receiver.task&&end>now?receiver.owner:undefined;
    if(owner){
      signal?.throwIfAborted();
      guard?.();
      const room=receiver?.chat?.room;
      // Preserve the legacy three-column lease. Publish the room limit atomically with it.
      this.db.exec('BEGIN IMMEDIATE');
      try{
        if(!this.run(`INSERT INTO work_waiting VALUES(?,?,?) ON CONFLICT(actor) DO UPDATE
          SET owner=excluded.owner,until=excluded.until WHERE work_waiting.until<=?`,actor,owner,end,now).changes)
          return {messages:[],cursor:after,already_waiting:true};
        if(room){
          this.run('INSERT OR REPLACE INTO work_chat_waits(actor,owner,room) VALUES(?,?,?)',actor,owner,room);
        }
        this.run('INSERT OR REPLACE INTO work_wait_bounds VALUES(?,?,?,?,?,?,?)',actor,owner,
          receiver?.connection??null,receiver?.generation??null,Math.max(after,receiver?.chat?.after??0),
          Number(!!receiver?.catchUp),room??null);
        this.db.exec('COMMIT');
      }finally{if(this.db.isTransaction)this.db.exec('ROLLBACK')}
      this.waitOwners.add(owner);
    }
    let outcome='interrupted';
    try{
      for(;;){
        signal?.throwIfAborted();
        guard?.();
        if(trace.permitted&&!trace.permitted()){
          outcome='stopped';
          return {messages:[],cursor:after,standby_ended:true};
        }
        const remaining=Math.min(deadline-performance.now(),until===undefined?Infinity:until-Date.now());
        const current=this.revision();
        if(receiver||rev!==current||remaining<=0){
          this.db.exec('BEGIN');
          try{
            const agent=this.get('SELECT secret,wake_at,until,interval_min FROM agents WHERE id=? AND NOT archived',actor);
            check((actor==='user'||agent)&&agent?.secret===key);
            if(until!==undefined&&(agent?.until!==until||agent.interval_min||!agent.wake_at||Number(agent.wake_at)>Date.now()||Date.now()>=until))
              return {messages:[],cursor:after,standby_ended:true};
            const out=this.pending(actor,after,false,undefined,receiver);
            if(!out.messages.length&&trace.yieldIfIdle?.(remaining<=0)){
              outcome='idle';
              return {messages:[],standby_ended:true};
            }
            if(out.messages.length||remaining<=0){
              outcome=out.messages.length?'available':'idle';
              return out;
            }
            rev=current;
          }finally{this.db.exec('COMMIT')}
        }
        await delay(Math.min(300,remaining),undefined,{signal});
      }
    }finally{
      if(owner&&this.db.isOpen){
        this.run('DELETE FROM work_waiting WHERE actor=? AND owner=? AND until=?',actor,owner,end);
        this.waitOwners.delete(owner);
        // Keep only bounded timing evidence, never message text, tokens or URLs.
        try {
          const segment=this.run(`INSERT INTO work_wait_segments(actor,started,finished,source,outcome,reply_id)
            VALUES(?,?,?,?,?,?)`,actor,now,Date.now(),trace.source,outcome,trace.replyId??null);
          this.run(`DELETE FROM work_wait_segments WHERE actor=? AND seq<=(
            SELECT seq FROM work_wait_segments WHERE actor=? ORDER BY seq DESC LIMIT 1 OFFSET 1024)`,actor,actor);
          if(timingEnabled())this.run('INSERT INTO work_wait_scopes VALUES(?,?,?,?,?)',
            segment.lastInsertRowid,receiver?.chat?.room??null,Math.max(after,receiver?.chat?.after??0),receiver?.generation??null,receiverTag(receiver?.connection));
        } catch { /* Metrics must not affect an already committed reply. */ }
      }
    }
  }
  protected pending(actor:string,bound:number,exact=false,limit=inboxPageMax,receiver?:Receiver,requested=false){
    const rows=receiver?available(this.db,actor,receiver,bound,exact,limit,requested):
      exact?this.all(`SELECT m.* ${pendingMail} AND d.msg=?`,actor,bound):
        this.db.prepare(`SELECT m.* ${ordinaryMail(this.db)} AND d.msg>? ORDER BY d.msg LIMIT ?`)
          .all({now:Date.now()},actor,bound,limit);
    const messages=this.rows(rows);
    return {messages,cursor:Math.max(bound,Number(rows.at(-1)?.id??0)),
      ...(receiver&&messages.length>1?{deliveries:messages.map(m=>this.routing(actor,m))}:{}),
      ...(actor!=='user'&&messages.length===1?{delivery:this.routing(actor,messages[0]!)}:{})};
  }
  protected nextDepth(room:string,parent?:Row|null){
    const prev=this.get("SELECT depth FROM messages WHERE room_id=? AND kind='message' ORDER BY id DESC LIMIT 1",room);
    return Math.max(Number(prev?.depth??0),Number(parent?.depth??0))+1;
  }
  private canReply(actor:string,room:Row,message:Row){
    if(message.kind!=='message')return false;
    if(room.kind==='dm'&&String(room.dm).split(':').includes('user'))return true;
    const id=String(room.id);
    return !!this.get(`SELECT 1 FROM members m LEFT JOIN agents a ON a.id=m.actor
      WHERE m.room=? AND m.actor!=? AND (NOT a.archived OR (m.actor='user' AND ?='group'))`,id,actor,String(room.kind))
      &&allowsDepth(this.db,this.nextDepth(id,message),id);
  }
  deliveryView(actor:string,input:Row,get:boolean,receiver?:Receiver){
    const id=get?input.message_id:input.inbox_message_id,after=get?input.after:input.inbox_after;
    if(!get&&id===undefined&&after===undefined)return this.snapshot(actor,input);
    const exact=id!==undefined,bound=num(exact?id:after);
    const limit=get&&input.limit!==undefined?num(input.limit,inboxPageMax):inboxPageMax;
    check(actor!=='user'&&limit>0&&(!exact||bound>0&&after===undefined&&input.limit===undefined));
    const {cursor,...page}=this.pending(actor,bound,exact,limit,receiver,get);
    if(receiver?.chat){
      // An exact reply gets its deadline from the claimed message, not room activity.
      const room=receiver.chat.room??page.messages[0]?.room_id;
      return {me:actor,tasks:[],...page,...(receiver.chat.direct&&typeof room==='string'?standby(this.db,actor,room):{active_until:null})};
    }
    const linked=!get&&exact&&receiver?.exact&&receiver.catchUp?page.messages[0]?.task_id:null;
    const task=receiver?.task??(typeof linked==='string'?linked:null);
    const tasks=this.all(`SELECT id,agent_id,status FROM tasks WHERE agent_id=? AND status IN ('queued','running','waiting')
      AND ${this.visible(actor)} AND (? IS NULL OR id=?) ORDER BY created_at DESC`,actor,actor,task,task);
    const active=receiver&&!task?standby(this.db,actor):{};
    if(!exact)return {me:actor,tasks,...page,cursor,...active};
    const {unread_count,pending_rooms,oldest}=this.db.prepare(`SELECT count(*) unread_count,
      count(DISTINCT r.id) pending_rooms,min(m.created_at) oldest ${ordinaryMail(this.db)}
      AND (? IS NULL OR m.task_id=?)`).get({now:Date.now()},actor,task,task)!;
    const inbox_summary={unread_count,pending_rooms,oldest_unread_seconds:oldest==null?0:Math.max(0,Math.floor((Date.now()-Number(oldest))/1000))};
    // An exact delivery says nothing about older unread messages. Start catch-up at zero.
    const start=receiver?.catchUp&&!task&&page.messages.length?{cursor:0}:{};
    return {me:actor,tasks,...page,inbox_summary,...active,...start};
  }
  private routing(actor:string,message:Row){
    const room=this.room(actor,String(message.room_id));
    const turn=discussion(this.db,String(room.id),Number(message.id),actor);
    const mentions=message.mentions as string[];
    const quoted=message.reply_to?this.get('SELECT sender_id FROM messages WHERE id=? AND room_id=?',Number(message.reply_to),String(room.id))?.sender_id:null;
    const group=room.kind==='group'&&!turn?{
      members:groupBots(this.db,String(room.id)),
      addressed:mentions.length?mentions.includes(actor):quoted===actor||(!quoted&&message.sender_id==='user')
    }:{};
    return {...group,message_id:message.id,room_id:room.id,room_name:room.name,kind:room.kind,
      reply_allowed:turn!==null&&(!!turn||this.canReply(actor,room,message)),...(turn?{discussion:turn.view}:{})};
  }
  protected snapshot(actor:string,input:Row){
    const params:SQLInputValue[]=actor==='user'?[]:[actor];
    const rooms=this.all(`SELECT r.*,EXISTS(SELECT 1 FROM work_pins WHERE room=r.id) pinned,(SELECT count(*) FROM messages m WHERE m.room_id=r.id AND m.sender_id<>a.actor AND m.id>a.seen) unread
      FROM rooms r JOIN members a ON r.id=a.room WHERE a.actor=? ORDER BY r.rowid DESC`,actor)
      .map(r=>{
        const members=this.all('SELECT actor FROM members WHERE room=?',String(r.id)).map(a=>a.actor);
        const orphaned=this.orphanedDM(r,members);
        return {...r,...(actor==='user'&&r.kind==='group'?groupState(this.db,String(r.id)):{}),pinned:!!r.pinned,archived:!!r.archived||orphaned,members,...(orphaned?{orphaned:true}:{})};
      });
    if(actor==='user')attachRoomAvatars(this.db,rooms);
    const tasks=this.all('SELECT * FROM tasks WHERE '+this.visible(actor)+' ORDER BY created_at DESC',...params);
    const details=actor==='user'?',(SELECT detail FROM tool_details WHERE msg=messages.id) AS detail,(SELECT phase FROM runtime_items WHERE msg=messages.id) AS phase':'';
    let sql='SELECT *'+details+' FROM messages WHERE '+this.visible(actor);
    if(actor!=='user')sql+=" AND sender_id!='automation'";
    if(input.room_id){sql+=' AND room_id=?';params.push(str(input.room_id))}
    if(input.task_id){sql+=' AND task_id=?';params.push(str(input.task_id))}
    if(input.before){sql+=' AND id<?';params.push(num(input.before))}
    if(input.search){sql+=' AND instr(lower(text),lower(?))';params.push(str(input.search,256))}
    const messages=this.rows(this.all(sql+' ORDER BY id DESC LIMIT 120',...params).reverse());
    if(actor==='user'){
      attachReceipts(this.db,messages);
      const hasStepOrig=!!this.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='automation_step_origins'");
      for(const m of messages)if(m.sender_id==='automation')m.automation=this.get(
        'SELECT r.rule_id,o.run_id,o.title FROM automation_origins o JOIN automation_runs r ON r.id=o.run_id WHERE o.msg=?',Number(m.id))
        ??(hasStepOrig?this.get(
          "SELECT r.rule_id,o.run_id,rl.title FROM automation_step_origins o JOIN automation_runs r ON r.id=o.run_id JOIN automation_rules rl ON rl.id=r.rule_id WHERE o.msg=? AND rl.state!='deleted' AND rl.title!=''",Number(m.id)):undefined);
    }
    const peers=new Set(rooms.flatMap(r=>r.members));
    const agents=this.all(`SELECT id,name,CASE WHEN scope IS NULL THEN platform ELSE 'Work client' END AS platform,
      parent_id,archived,keep,last_seen,wake_at,interval_min,until,wake_status,
      coalesce(bio,'') bio ${actor==='user'?`,scope,coalesce(avatar,'') avatar,
      EXISTS(SELECT 1 FROM work_channel_only WHERE actor=agents.id) channel_only,
      EXISTS(SELECT 1 FROM work_connections WHERE actor=agents.id) has_connection`:''}
      FROM agents LEFT JOIN profiles USING(id)`)
      .filter(a=>actor==='user'||a.id===actor||peers.has(a.id))
      .map(a=>actor==='user'||a.id===actor ? {...a,keep:!!a.keep,archived:!!a.archived}
        : {id:a.id,name:a.name,platform:a.platform,bio:a.bio,archived:!!a.archived});
    const approvals=actor==='user'?this.all('SELECT id,actor,action,summary,created_at FROM approvals'):[];
    return {me:actor,rooms,agents,messages,tasks,approvals,ask:this.ask(),revision:this.revision(),cursor:messages.at(-1)?.id??0};
  }
}
