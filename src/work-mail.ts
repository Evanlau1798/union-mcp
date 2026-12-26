import {blocksBackup} from './scheduler/wake.js';
import type {DatabaseSync} from 'node:sqlite';
import {randomBytes,randomUUID} from 'node:crypto';
import {dpapi} from './dashboard-media.js';
import type {MailResult} from './mail-accounts.js';
import {address,type MailNotice} from './mail-transport.js';
import {check,hash,num,str,type Row} from './work-data.js';
import {activeAgent,activeEvents} from './work-events-monitor.js';
import {enabled,handling,markReminder,reminderDue} from './work-handling.js';
import {wakeState} from './work-wake.js';
import {initMail,transaction,eligible,day} from './work-mail-store.js';
export {initMail,removeMailAccount} from './work-mail-store.js';

export type MailStatus=(actor:string)=>{waiting:boolean,offline:boolean,auth:'valid'|'invalid'|'unknown'};
export type SendMail=(account_id:string,to:string,guard:()=>boolean,notice:MailNotice)=>Promise<MailResult>;
export type MailRoute={agent_id:string,account_id:string,to:string,delay_seconds:number,enabled:boolean,auto_enable:boolean,
  verified_at:number|null,expires_at:number|null,last_at:number|null,last_result:MailResult|null,used:number,next_at:number|null};

function usage(db:DatabaseSync,actor:string,account:string,now:number){
  const count=(column:'actor'|'sender_key',id:string)=>db.prepare(`SELECT count(*) n,min(created) oldest
    FROM work_mail_attempts WHERE ${column}=? AND created>? AND result!='cancelled'`).get(id,now-day)!;
  const bot=count('actor',actor),sender=count('sender_key',account);
  const until=Math.max(Number(bot.n)>=20?Number(bot.oldest)+day:0,Number(sender.n)>=100?Number(sender.oldest)+day:0);
  return {used:Number(bot.n),allowed:!until,until};
}

// An acknowledgement can create work_reads. Require both halves of the proof as well.
function confirmTests(db:DatabaseSync){
  const rows=db.prepare(`SELECT s.actor,s.test_msg,s.proof,p.created_at,p.text FROM work_mail_routes s
    JOIN work_mail_attempts l ON l.msg=s.test_msg AND l.actor=s.actor AND l.kind='test' AND l.result='sent'
    JOIN delivery d ON d.msg=s.test_msg AND d.actor=s.actor AND d.state NOT IN ('ignored','cancelled')
    JOIN work_reads rd ON rd.actor=d.actor AND rd.msg=d.msg
    JOIN messages m ON m.id=d.msg AND m.state!='cancelled'
    JOIN rooms r ON r.id=m.room_id AND NOT r.archived JOIN members b ON b.room=r.id AND b.actor=d.actor
    JOIN messages p ON p.reply_to=d.msg AND p.sender_id=d.actor AND p.room_id=r.id
    WHERE s.proof IS NOT NULL AND p.kind='message' AND p.state!='cancelled'
      AND s.retrieved_at=rd.read_at AND rd.read_at>=l.created AND rd.read_at<=p.created_at AND p.created_at<s.expires_at
      AND ${enabled('s.actor','r.id')} ORDER BY p.id`).all();
  for(const row of rows){
    if(hash(String(row.text))===row.proof)
      db.prepare(`UPDATE work_mail_routes SET verified_at=?,proof=NULL,expires_at=NULL,
        enabled=EXISTS(SELECT 1 FROM work_mail_consent c WHERE c.actor=work_mail_routes.actor AND c.test_msg=work_mail_routes.test_msg)
        WHERE actor=? AND test_msg=? AND proof=?`)
        .run(row.created_at,row.actor,row.test_msg,row.proof);
  }
}

export function mailSettings(db:DatabaseSync):{routes:MailRoute[]}{
  initMail(db);
  confirmTests(db);
  const now=Date.now();
  const routes=db.prepare(`SELECT s.actor agent_id,s.account_id,s.sender_key,s.masked AS "to",s.delay_seconds,s.enabled,
    s.verified_at,s.expires_at,l.created last_at,l.result last_result,
    EXISTS(SELECT 1 FROM work_mail_consent c WHERE c.actor=s.actor AND c.test_msg=s.test_msg) auto_enable,
    (SELECT max(q.created+s.delay_seconds*1000,coalesce(p.next_at,0)) FROM work_mail_pending q
      LEFT JOIN work_mail_attempts p ON p.id=q.batch WHERE q.actor=s.actor AND q.kind='unread'
      ORDER BY q.created LIMIT 1) next_at FROM work_mail_routes s
    LEFT JOIN work_mail_attempts l ON l.id=(SELECT max(id) FROM work_mail_attempts WHERE actor=s.actor)`).all();
  return {routes:routes.map(({sender_key,...row})=>{
    const {used,until}=usage(db,String(row.agent_id),String(sender_key),now);
    return {...row,enabled:!!row.enabled,auto_enable:!!row.auto_enable,used,next_at:Math.max(Number(row.next_at),until)||null} as MailRoute;
  })};
}

function reserve(db:DatabaseSync,actor:string,account:string,notice:MailNotice,now:number,level=0){
  const next=now+([5,15,30,60][level]??60)*60000;
  // Precharge before crossing the process boundary. A crash leaves an unknown result.
  return Number(db.prepare(`INSERT INTO work_mail_attempts(actor,sender_key,msg,kind,created,result,level,next_at)
    VALUES(?,?,?,?,?,'unknown',?,?)`).run(actor,account,notice.message_id,notice.kind,now,level,next).lastInsertRowid);
}

async function dispatch(db:DatabaseSync,id:number,account:string,to:string,guard:()=>boolean,notice:MailNotice,
  send:SendMail,cancel?:()=>void){
  let result:MailResult='unknown';
  try{result=guard()?await send(account,to,guard,notice):'cancelled'}catch{}
  transaction(db,()=>{
    db.prepare('UPDATE work_mail_attempts SET result=? WHERE id=?').run(result,id);
    if(result==='cancelled')cancel?.();
    if(notice.kind==='test'&&result!=='sent')
      db.prepare('UPDATE work_mail_routes SET proof=NULL,expires_at=NULL WHERE test_msg=?').run(notice.message_id);
  });
}

export function challenge(db:DatabaseSync,actor:string,account:string,to:string,recipient:Buffer,delay:number,state:MailStatus,key:string){
  const now=Date.now();
  check(usage(db,actor,key,now).allowed,'Mail quota reached.');
  check(state(actor).auth!=='invalid');
  check(db.prepare(`SELECT 1 FROM agents a WHERE a.id=? AND ${activeAgent}`).get(actor));
  const dm=['user',actor].sort().join(':');
  const existing=db.prepare('SELECT id,archived FROM rooms WHERE dm=?').get(dm);
  check(!existing?.archived);
  const room=existing?String(existing.id):randomUUID();
  if(!existing){
    db.prepare("INSERT INTO rooms(id,name,kind,dm) VALUES(?,'DM','dm',?)").run(room,dm);
    db.prepare("INSERT INTO members(room,actor) VALUES(?,'user'),(?,?)").run(room,room,actor);
  }
  check(db.prepare(`SELECT 1 FROM members b WHERE room=? AND actor=? AND ${enabled('b.actor','b.room')}`).get(room,actor));
  const code=randomBytes(3).toString('hex'),suffix=randomBytes(3).toString('hex');
  const text='Union MCP mail delivery test. This receipt proves delivery only. It cannot sign in, pair a bot or grant permissions. '+
    'Only if the owner authorized this test and the matching owner email names this DM, reply once here within 10 minutes '+
    'using reply_to=this message ID and ack_reply=true. Send only the 6 hex digits of the receipt prefix followed by these 6 digits: '+suffix;
  db.prepare('DELETE FROM work_mail_routes WHERE actor=?').run(actor);
  const message_id=Number(db.prepare(`INSERT INTO messages(room_id,sender_id,text,kind,mentions,created_at,state,depth)
    VALUES(?,'user',?,'message',?,?,'stored',0)`).run(room,text,JSON.stringify([actor]),now).lastInsertRowid);
  db.prepare("INSERT INTO delivery(msg,actor,state) VALUES(?,?,'stored')").run(message_id,actor);
  db.prepare(`INSERT INTO work_mail_routes(actor,account_id,sender_key,recipient,masked,delay_seconds,test_msg,proof,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(actor,account,key,recipient,to[0]+'***@'+to.split('@')[1],delay,message_id,hash(code+suffix),now+600000);
  db.exec('UPDATE config SET rev=rev+1');
  const notice:MailNotice={kind:'test',message_id,code};
  const id=reserve(db,actor,key,notice,now);
  return {id,notice};
}

export function sendTest(db:DatabaseSync,actor:string,account:string,to:string,send:SendMail,state:MailStatus,
  {id,notice}:ReturnType<typeof challenge>){
  const guard=()=>state(actor).auth!=='invalid'&&!!db.prepare(`SELECT 1 FROM work_mail_routes s
    JOIN messages m ON m.id=s.test_msg AND m.state!='cancelled'
    JOIN delivery d ON d.msg=m.id AND d.actor=s.actor AND d.state NOT IN ('ignored','cancelled')
    JOIN members b ON b.room=m.room_id AND b.actor=s.actor
    WHERE s.actor=? AND s.test_msg=? AND s.proof IS NOT NULL AND s.expires_at>?
      AND ${enabled('s.actor','m.room_id')}`).get(actor,notice.message_id,Date.now());
  return dispatch(db,id,account,to,guard,notice,send);
}

// Legacy individual actions still require password confirmation.
export async function changeMail(db:DatabaseSync,input:Row,send:SendMail,state:MailStatus,sender?:string){
  initMail(db);
  const actor=str(input.agent_id);
  if(input.action==='test'){
    const account=str(input.account_id),delay=num(input.delay_seconds??60,3600);
    const parsed=address.safeParse(input.to);
    check(parsed.success&&delay>=10);
    const to=parsed.data;
    const prior=db.prepare('SELECT test_msg FROM work_mail_routes WHERE actor=?');
    const before=prior.get(actor)?.test_msg;
    const recipient=await dpapi(Buffer.from(to),'Protect');
    const {id,notice}=transaction(db,()=>{
      check(before===prior.get(actor)?.test_msg);
      // A credential ID changes on re-registration. The rolling quota belongs to the sender.
      return challenge(db,actor,account,to,recipient,delay,state,hash(address.parse(sender).toLowerCase()));
    });
    await sendTest(db,actor,account,to,send,state,{id,notice});
  }else transaction(db,()=>{
    if(input.action==='remove')db.prepare('DELETE FROM work_mail_routes WHERE actor=?').run(actor);
    else if(input.action==='disable'){
      check(db.prepare('UPDATE work_mail_routes SET enabled=0,proof=NULL,expires_at=NULL WHERE actor=?').run(actor).changes);
    }else{
      check(input.action==='enable'&&state(actor).auth!=='invalid');
      confirmTests(db);
      check(db.prepare('UPDATE work_mail_routes SET enabled=1 WHERE actor=? AND verified_at IS NOT NULL').run(actor).changes);
    }
  });
  return mailSettings(db);
}

function unreadDue(db:DatabaseSync,actor:string,row:Row,s:ReturnType<MailStatus>,now:number){
  if(Number(row.created)+Number(row.delay_seconds)*1000<=now)return true;
  // A one-shot receiver closes on dispatch. Its disconnect is not evidence that this wake failed.
  return s.auth==='valid'&&s.offline&&!s.waiting&&!db.prepare(
    'SELECT 1 FROM work_mail_notified WHERE actor=? AND msg=?').get(actor,Number(row.msg));
}

function nativePath(db:DatabaseSync,actor:string,row:Row){
  const event=row.kind==='plan'?'work.task_assigned':row.kind==='steer'?'work.steer':
    row.room_kind==='dm'?'work.direct_message':'work.mentioned';
  const events=activeEvents(db,actor,String(row.room));
  if(events.includes(event)||(event==='work.mentioned'&&events.includes('work.message_created')))return true;
  const {wake}=wakeState(db,actor);
  return !!wake?.connected&&wake.events.includes(event);
}

function batch(db:DatabaseSync,actor:string,state:MailStatus){
  const now=Date.now(),status=state(actor);
  if(status.auth==='invalid')return;
  const args={actor,now};
  const rows=db.prepare(`SELECT q.msg,q.batch,q.kind type,q.created,q.room,m.kind,r.kind room_kind,
    s.delay_seconds,s.account_id,s.sender_key,s.recipient,last.level,last.next_at ${eligible}
    AND (q.kind='unread' OR (${reminderDue('$now')})) ORDER BY q.created,q.msg`).all(args)
    .filter(row=>!blocksBackup(db,actor,Number(row.msg)));
  if(!rows.length)return;
  const account=String(rows[0].account_id);
  const key=String(rows[0].sender_key);
  if(!usage(db,actor,key,now).allowed)return;
  const pending=rows.filter(r=>r.type==='unread');
  const first=pending[0];
  if(first&&Number(first.next_at)>now)return;
  const resume=rows.filter(r=>r.type==='read'&&handling(db,actor,Number(r.msg),now).resume&&!nativePath(db,actor,r));
  const due=first&&unreadDue(db,actor,first,status,now);
  if(!due&&!resume.length)return;
  const notice:MailNotice={kind:resume.length?'resume':'unread',message_id:Number((resume[0]??first).msg)};
  const level=first?.level==null?0:Math.min(3,Number(first.level)+1);
  const id=reserve(db,actor,key,notice,now,level);
  const update=db.prepare('UPDATE work_mail_pending SET batch=? WHERE msg=? AND actor=?');
  for(const row of resume)check(markReminder(db,actor,Number(row.msg),now));
  for(const row of [...pending,...resume])update.run(id,row.msg,actor);
  const guard=()=>{
    const current=state(actor);
    if(current.auth==='invalid')return false;
    const time=Date.now();
    const matched=db.prepare(`SELECT q.msg,q.room,m.kind,r.kind room_kind,q.kind type,q.created,s.delay_seconds
      ${eligible} AND q.batch=$id AND s.account_id=$account
      AND (q.kind='unread' OR h.reminded_at=last.created)`).all({actor,now:time,id,account});
    return matched.some(r=>r.msg===notice.message_id&&!blocksBackup(db,actor,Number(r.msg))&&
      (r.type==='unread'?unreadDue(db,actor,r,current,time):!nativePath(db,actor,r)));
  };
  // Only a definite cancellation can return an unused reservation to another transport.
  function cancel(){
    const release=db.prepare(`UPDATE work_handling SET reminded_at=NULL WHERE actor=? AND msg=?
      AND reminded_at=? AND resumed_at IS NULL`);
    for(const row of resume)release.run(actor,row.msg,now);
    const restore=db.prepare('UPDATE work_mail_pending SET batch=? WHERE batch=? AND msg=?');
    for(const row of [...pending,...resume])restore.run(row.batch,id,row.msg);
  }
  return {id,account,notice,recipient:Buffer.from(rows[0].recipient as Uint8Array),guard,cancel};
}

export async function tickMail(db:DatabaseSync,send:SendMail,state:MailStatus){
  initMail(db);
  const now=Date.now();
  confirmTests(db);
  db.prepare('DELETE FROM work_mail_pending WHERE created<=?').run(now-day);
  db.prepare("DELETE FROM work_mail_attempts WHERE created<=? OR (actor='' AND created<=?)").run(now-30*day,now-day);
  db.prepare('UPDATE work_mail_routes SET proof=NULL WHERE proof IS NOT NULL AND expires_at<=?').run(now);
  const actors=db.prepare(`SELECT DISTINCT actor FROM work_mail_pending q WHERE kind='unread'
    OR (kind='read' AND q.batch IS NULL AND q.created<=?)`).all(now-120000);
  for(const row of actors){
    const job=transaction(db,()=>batch(db,String(row.actor),state));
    if(!job)continue;
    let to:string;
    try{to=address.parse((await dpapi(job.recipient,'Unprotect')).toString())}
    catch{
      db.prepare("UPDATE work_mail_attempts SET result='failed' WHERE id=?").run(job.id);
      continue;
    }
    await dispatch(db,job.id,job.account,to,job.guard,job.notice,send,job.cancel);
  }
}
