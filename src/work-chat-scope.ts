import { UnionError } from './errors.js';
import type { DatabaseSync } from 'node:sqlite';

type Row = Record<string, unknown>;

// This is a capability of one context, never a change to the paired account.
export type ChatScope = {
  direct?:boolean;
  automated?:boolean;room?: string; after: number; canReply: boolean;
  lastReply?: {id:number; op:string};
  resumeUntil?: number;
  grant?: string;
};

// No caller-supplied room or cursor. Old deliveries remain available to their normal readers.
export function directStandby(db:DatabaseSync,actor:string) {
  const row=db.prepare(`SELECT id,(SELECT coalesce(max(id),0) FROM messages) AS boundary
    FROM rooms r WHERE dm=? AND kind='dm' AND NOT archived
      AND (SELECT count(*) FROM members WHERE room=r.id)=2
      AND EXISTS (SELECT 1 FROM members WHERE room=r.id AND actor='user')
      AND EXISTS (SELECT 1 FROM members WHERE room=r.id AND actor=?)`).get([actor,'user'].sort().join(':'),actor);
  if(!row) chatDenied();
  const chat:ChatScope={direct:true,room:String(row.id),after:0,canReply:false};
  return {chat,boundary:Number(row.boundary)};
}

export function chatDenied(): never {
  throw new UnionError('WORK_DENIED', 'Only acknowledge or reply to the current text, or use an offered same-room wait.');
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
  chat.canReply=route.reply_allowed===true && route.addressed!==false;
  route.reply_allowed=chat.canReply;
}

export function checkChat(chat:ChatScope, input:Row) {
  if((chat.automated||chat.direct)&&(input.action==='wait'||input.reply_wait_ms!==undefined))chatDenied();
  if (!chat.room || !chat.after) chatDenied();
  if (input.action==='wait' && chat.resumeUntil!==undefined && input.after===chat.after &&
      input.standby_until===undefined && Number(input.wait_ms)>0 && Number(input.wait_ms)<=20000) return;
  if (input.action==='ack' && input.state==='read' && input.message_id===chat.after) return;
  // A reply may return the next delivery. The store still checks the digest of the
  // original operation before replaying that one receipt.
  const replay=chat.lastReply && input.reply_to===chat.lastReply.id && input.operation_id===chat.lastReply.op;
  if (input.action!=='send' || input.room_id!==chat.room ||
      (!replay && (!chat.canReply || input.reply_to!==chat.after)) || input.ack_reply!==true ||
      Object.keys(input).some(k=>!['action','operation_id','room_id','text','reply_to','ack_reply','reply_wait_ms'].includes(k)))
    chatDenied();
}

export function chatPage(page:Row,opening:boolean):Row {
  const {messages,delivery,reply_wait_ms,active_until}=page;
  return {
    ...(opening?{me:page.me}:{}),messages,
    ...(delivery?{delivery,reply_wait_ms,active_until}:{}),
  };
}
