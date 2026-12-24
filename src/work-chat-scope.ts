import { UnionError } from './errors.js';

type Row = Record<string, unknown>;

// This is a capability of one context, never a change to the paired account.
export type ChatScope = {
  automated?:boolean;room?: string; after: number; canReply: boolean;
  lastReply?: {id:number; op:string};
  resumeUntil?: number;
  grant?: string;
};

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
  if(chat.automated&&(input.action==='wait'||input.reply_wait_ms!==undefined))chatDenied();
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
