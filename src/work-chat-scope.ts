import { UnionError } from './errors.js';
import { discussionWaitUntil } from './work-discussion.js';
import type { DatabaseSync } from 'node:sqlite';
import type { Receiver } from './work-handling.js';
import type { ContextRequest } from './contracts.js';

type Row = Record<string, unknown>;

// This is a capability of one context, never a change to the paired account.
export type ChatScope = {
  direct?:boolean;
  session?:{floor:number;until:number};
  automated?:boolean;room?: string; after: number; canReply: boolean;
  lastReply?: {id:number; op:string};
  discussion?: {root:number;until:number};
  resumeUntil?: number;
  grant?: string;
};

// No caller-supplied room or cursor. Old deliveries remain available to their normal readers.
function directStandby(db:DatabaseSync,actor:string) {
  const row=db.prepare(`SELECT id,(SELECT coalesce(max(id),0) FROM messages) AS boundary
    FROM rooms r WHERE dm=? AND kind='dm' AND NOT archived
      AND (SELECT count(*) FROM members WHERE room=r.id)=2
      AND EXISTS (SELECT 1 FROM members WHERE room=r.id AND actor='user')
      AND EXISTS (SELECT 1 FROM members WHERE room=r.id AND actor=?)`).get([actor,'user'].sort().join(':'),actor);
  if(!row) chatDenied();
  const chat:ChatScope={direct:true,room:String(row.id),after:0,canReply:false};
  return {chat,boundary:Number(row.boundary)};
}

export function openChat(db:DatabaseSync,actor:string,receiver:Receiver,
  request:Extract<ContextRequest,{mode:'work'}>,started:number,grant?:string){
  const {inbox_message_id,inbox_wait_ms,inbox_standby_ms}=request;
  if (!receiver.connection || receiver.task || request.inbox_after!==undefined ||
      (inbox_message_id===undefined)===(inbox_wait_ms===undefined) ||
      request.work_task_id || request.targets || request.for_tools || request.include_guides) chatDenied();
  if(inbox_wait_ms===undefined){
    if(inbox_standby_ms!==undefined)chatDenied();
    receiver.chat={after:0,canReply:false};
    return;
  }
  const {chat,boundary}=directStandby(db,actor);
  if(inbox_standby_ms!==undefined){
    if(!grant||!roomAllowsWait(db,actor,chat.room)||!Number.isSafeInteger(inbox_standby_ms)||
        inbox_standby_ms<inbox_wait_ms||inbox_standby_ms>600000)chatDenied();
    chat.grant=grant;
    chat.session={floor:boundary,until:started+inbox_standby_ms};
  }
  receiver.chat=chat;
  receiver.catchUp=false;
  return boundary;
}

export function chatDenied(): never {
  throw new UnionError('WORK_DENIED', 'Only acknowledge or reply to the current text, or use an offered same-room wait.');
}

export function roomAllowsWait(db:DatabaseSync,actor:string,room?:string){
  return !!room && !!db.prepare(`SELECT 1 FROM members m
    JOIN rooms r ON r.id=m.room WHERE m.actor=? AND m.room=? AND NOT r.archived
      AND NOT EXISTS(SELECT 1 FROM work_silent s WHERE s.actor=m.actor AND s.room IN ('',m.room))`)
    .get(actor,room);
}

export function chatWaitUntil(db:DatabaseSync,actor:string,chat:ChatScope,until:number){
  return chat.room&&roomAllowsWait(db,actor,chat.room)?discussionWaitUntil(db,chat.room,until,chat.discussion?.root):0;
}

export function offerChatReply(db:DatabaseSync,actor:string,chat:ChatScope,page:Row,grant:string){
  const active_until=chat.discussion?chatWaitUntil(db,actor,chat,chat.discussion.until):Number(page.active_until??0);
  const reply_wait_ms=Math.min(20000,active_until-Date.now());
  if(reply_wait_ms>0){
    chat.grant=grant;
    Object.assign(page,{active_until,reply_wait_ms});
  }
}

// An empty wait and a published reply are the only points at which the client
// may resume. Never advance the original lower bound across a gap between calls.
export function offerStandby(chat:ChatScope,allowed:boolean){
  const until=chat.session?.until,now=Date.now();
  if(!until||!allowed||until<=now)return {standby_ended:true};
  chat.resumeUntil=until;
  return {
    standby:{action:'wait',after:chat.after,active_until:until,wait_ms:Math.min(20000,until-now)},
    next_action:'If still authorized, resume inbox.wait in this context with standby.after and standby.wait_ms. Stop at the original deadline, on a safety hold, cancellation, error or missing offer. Never reopen or replay a reply.',
  };
}

export function acceptChat(chat:ChatScope,page:Row) {
  const message=(page.messages as Row[])[0];
  if (!message) return;
  const route=page.delivery as Row|undefined;
  if (!route || route.message_id!==message.id || route.room_id!==message.room_id ||
      typeof message.room_id!=='string' || typeof message.id!=='number' || message.id<=chat.after ||
      (chat.room!==undefined && chat.room!==message.room_id)) chatDenied();
  chat.room=message.room_id;
  chat.after=message.id;
  const turn=route.discussion as {root_id:number}|undefined;
  chat.discussion=turn&&{root:turn.root_id,until:Number(message.created_at)+600000};
  chat.canReply=route.reply_allowed===true && route.addressed!==false;
  route.reply_allowed=chat.canReply;
}

export function checkChat(chat:ChatScope, input:Row) {
  if((chat.automated||chat.direct&&!chat.session)&&(input.reply_wait_ms!==undefined||input.action==='wait'))chatDenied();
  if (!chat.room) chatDenied();
  if (input.action==='wait' && chat.resumeUntil!==undefined && input.after===chat.after &&
      input.standby_until===undefined && Number(input.wait_ms)>0 && Number(input.wait_ms)<=20000) return;
  if (!chat.after) chatDenied();
  if (input.action==='ack' && input.state==='read' && input.message_id===chat.after) return;
  // A reply may return the next delivery. The store still checks the digest of the
  // original operation before replaying that one receipt.
  const replay=chat.lastReply && input.reply_to===chat.lastReply.id && input.operation_id===chat.lastReply.op;
  if (input.action!=='send' || input.room_id!==chat.room ||
      (!replay && (!chat.canReply || input.reply_to!==chat.after)) || input.ack_reply!==true ||
      Object.keys(input).some(k=>!['action','operation_id','room_id','text','reply_to','ack_reply','reply_wait_ms'].includes(k)))
    chatDenied();
}

export function chatPage(page:Row,opening:boolean,chat:ChatScope):Row {
  const {messages,delivery,reply_wait_ms,active_until}=page;
  const remaining=chat.session?chat.session.until-Date.now():0;
  return {
    ...(opening?{me:page.me}:{}),messages,
    ...(delivery?{delivery,reply_wait_ms,active_until}:{}),
    ...(delivery&&chat.canReply&&remaining>0?{reply_wait_ms:Math.min(remaining,20000),active_until:chat.session?.until}:{}),
  };
}
