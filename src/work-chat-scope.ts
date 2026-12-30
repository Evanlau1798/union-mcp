import { UnionError } from './errors.js';
import { isDots } from './dots-boost.js';
import { eligible } from './work-events-monitor.js';
import { currentTurn, enabled } from './work-handling.js';
import { isConversationMessage, replyNext, replyNextAction, replyOffer, replySourceUntil, replyStandbyAction, type ReplyOffer } from './work-main-standby.js';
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
  offer?: ReplyOffer;
  resumeUntil?: number;
  emptyWaits?: number;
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
  if(chat.session)return roomAllowsWait(db,actor,chat.room)?until:0;
  const offer=chat.offer;
  return offer&&offer.id===chat.after&&offer.room===chat.room?Math.min(until,replySourceUntil(db,actor,offer)):0;
}

export function offerChatReply(db:DatabaseSync,actor:string,chat:ChatScope,page:Row,grant?:string){
  if(!grant||chat.grant&&chat.grant!==grant||!chat.canReply||!isConversationMessage(db,chat.after))return;
  const offer=replyOffer((page.messages as Row[])[0]!,page.delivery as Row);
  const active_until=replySourceUntil(db,actor,offer);
  const reply_wait_ms=Math.min(20000,active_until-Date.now());
  if(reply_wait_ms>0){
    chat.grant??=grant;
    chat.offer=offer;
    Object.assign(page,{active_until,reply_wait_ms});
    if(offer.humanDm)page.reply_next=replyNext(offer,reply_wait_ms);
  }
}

// A normal exact reply can only start a wait by using its one offered window.
export function takeChatReply(chat:ChatScope,input:{operation_id:string;reply_wait_ms?:number},grant?:string){
  chat.canReply=false;
  chat.lastReply={id:chat.after,op:input.operation_id};
  if(!chat.session&&(!input.reply_wait_ms||!grant||chat.grant!==grant))delete chat.offer;
  return grant&&chat.grant===grant?(chat.session?.until??chat.offer?.until):undefined;
}

// An empty wait and a published reply are the only points at which the client
// may resume. Never advance the original lower bound across a gap between calls.
export function offerStandby(chat:ChatScope,allowed:boolean,until=chat.session?.until){
  const now=Date.now();
  if(!until||!allowed||until<=now)return {standby_ended:true};
  chat.resumeUntil=until;
  return {
    standby:{action:'wait',after:chat.after,active_until:until,wait_ms:Math.min(20000,until-now)},
    next_action:chat.session?'If still authorized, resume inbox.wait in this context with standby.after and standby.wait_ms. Stop at the original deadline, on a safety hold, cancellation, error or missing offer. Never reopen or replay a reply.':replyStandbyAction(),
  };
}

// Count only extra, empty inbox calls. The combined reply is already paid for.
// A healthy native DM route may also yield its optional continuation to a later
// acknowledged native mention, without changing the original wait deadline.
export function idleChatComplete(db:DatabaseSync,actor:string,chat:ChatScope,receiver:Receiver,extra:boolean){
  if(chat.session||!chat.offer?.humanDm)return false;
  if(extra)chat.emptyWaits=(chat.emptyWaits??0)+1;
  if(!isDots(String(db.prepare('SELECT platform FROM agents WHERE id=?').get(actor)?.platform)))return false;
  if(db.prepare("SELECT count(*) n FROM sqlite_master WHERE name IN ('work_event_links','work_event_logs')").get()?.n!==2)return false;
  // A terminal error resets the retry counter too. Ignore unsent notifications
  // (the waiting reader may have collected them before any webhook was needed).
  const now=Date.now();
  const route=db.prepare(`WITH native AS (
    SELECT s.id,s.owner,s.kind,s.room,s.expires ${eligible} AND s.actor=$actor
      AND s.kind IN ('work.direct_message','work.mentioned')
      AND s.ticket LIKE 'auto:%' AND s.verified>0 AND s.owner IS NOT NULL
      AND s.sealed IS NOT NULL AND s.position IS NOT NULL AND s.attempts=0 AND s.due<=$now
      AND COALESCE((SELECT l.ack_at IS NOT NULL FROM work_event_logs l
        WHERE l.actor=s.actor AND l.subscription=s.id AND (l.sent_at IS NOT NULL OR l.error IS NOT NULL)
        ORDER BY l.created DESC,l.rowid DESC LIMIT 1),1)
    ) SELECT 1 FROM native dm WHERE dm.kind='work.direct_message'
      AND (dm.room IS NULL OR dm.room=$room) AND dm.expires>$until
      AND ($complete OR EXISTS (
        SELECT 1 FROM work_event_logs original
        JOIN work_wake_decisions origin ON origin.actor=original.actor AND origin.msg=original.msg
        JOIN work_identity i ON i.id=origin.connection AND i.generation=origin.generation AND i.account=dm.owner
        JOIN native s ON s.kind='work.mentioned' AND s.owner=dm.owner
        JOIN work_event_logs l ON l.actor=original.actor AND l.subscription=s.id AND l.kind=s.kind
        JOIN work_wake_decisions q ON q.actor=l.actor AND q.msg=l.msg
        JOIN delivery d ON d.actor=l.actor AND d.msg=l.msg AND d.state='stored'
        JOIN messages m ON m.id=l.msg AND m.room_id=l.room
        JOIN rooms r ON r.id=m.room_id AND r.kind='group' AND NOT r.archived
        JOIN members b ON b.actor=d.actor AND b.room=r.id
        WHERE original.actor=$actor AND original.msg=$id AND original.subscription=dm.id
          AND original.kind=dm.kind AND original.room=$room AND original.sent_at IS NOT NULL
          AND original.ack_at IS NOT NULL AND original.http_status BETWEEN 200 AND 299 AND original.error IS NULL
          AND origin.connection=$connection AND origin.generation=$generation AND origin.route='webhook'
          AND origin.state IN ('observed','accepted') AND (origin.subscription IS NULL OR origin.subscription=dm.id)
          AND q.connection=origin.connection AND q.generation=origin.generation AND q.route='webhook'
          AND q.state IN ('observed','accepted') AND (q.subscription IS NULL OR q.subscription=s.id)
          AND (s.room IS NULL OR s.room=l.room) AND l.room!=$room AND l.msg>$id
          AND l.sent_at IS NOT NULL AND l.ack_at IS NOT NULL AND l.http_status BETWEEN 200 AND 299
          AND l.error IS NULL AND l.retry_at IS NULL AND l.read_at IS NULL AND l.reply_at IS NULL
          AND m.sender_id='user' AND m.kind='message' AND m.state!='cancelled'
          AND EXISTS(SELECT 1 FROM json_each(m.mentions) WHERE value=d.actor)
          AND ${enabled('d.actor','m.room_id')} AND ${currentTurn('m','$now')}
          AND NOT EXISTS(SELECT 1 FROM work_reads rd WHERE rd.actor=d.actor AND rd.msg=d.msg)
          AND NOT EXISTS(SELECT 1 FROM work_handling h WHERE h.actor=d.actor AND h.msg=d.msg)
      )) LIMIT 1`).get({actor,room:chat.offer.room,id:chat.offer.id,until:chat.offer.until,now,
        connection:receiver.connection??null,generation:receiver.generation??0,complete:Number((chat.emptyWaits??0)>=3)},now);
  return !!route;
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
  delete chat.offer;
  delete chat.emptyWaits;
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
  const {messages,delivery,reply_wait_ms,active_until,reply_next}=page;
  const remaining=chat.session?chat.session.until-Date.now():0;
  return {
    ...(opening?{me:page.me}:{}),
    ...(reply_next?{next_action:replyNextAction(opening?'work.reply_next':'reply_next'),reply_next}:{}),messages,
    ...(delivery?{delivery,reply_wait_ms,active_until:chat.direct||reply_wait_ms?active_until:null}:{}),
    ...(delivery&&chat.canReply&&remaining>0?{reply_wait_ms:Math.min(remaining,20000),active_until:chat.session?.until}:{}),
  };
}
