import type { DatabaseSync } from 'node:sqlite';
import type { Row } from './work-data.js';
import {discussionWaitUntil} from './work-discussion.js';
import {enabled,withoutMailTest} from './work-handling.js';
import type { WorkBinding } from './work-mcp.js';
import {hasWakeTests,withoutWakeTest} from './work-wake-test.js';

export type ReplyOffer={id:number;room:string;until:number;discussionRoot?:number;humanDm:boolean};
export type MainWait={grant:string|null;reply?:ReplyOffer;resume?:ReplyOffer|null};

export function isConversationMessage(db:DatabaseSync,id:number){
  return !!db.prepare(`SELECT 1 FROM messages m WHERE m.id=? AND m.kind='message'
    AND m.task_id IS NULL AND m.sender_id!='automation'
    AND NOT EXISTS(SELECT 1 FROM messages origin WHERE origin.id=m.reply_to AND origin.sender_id='automation')
    AND ${withoutMailTest(db)}
    AND NOT EXISTS(SELECT 1 FROM work_scheduled_mail WHERE msg IN (m.id,m.reply_to))
    AND ${withoutWakeTest('m',hasWakeTests(db))}`).get(id);
}

export function replyOffer(message:Row,route:Row):ReplyOffer {
  return {id:Number(message.id),room:String(message.room_id),until:Number(message.created_at)+600000,
    discussionRoot:(route.discussion as {root_id:number}|undefined)?.root_id,humanDm:route.kind==='dm'&&message.sender_id==='user'};
}

export function replySourceUntil(db:DatabaseSync,actor:string,offer:ReplyOffer){
  const until=discussionWaitUntil(db,offer.room,offer.until,offer.discussionRoot);
  return until&&db.prepare(`SELECT 1 FROM messages m JOIN rooms r ON r.id=m.room_id
      JOIN members b ON b.room=r.id AND b.actor=? JOIN delivery d ON d.msg=m.id AND d.actor=b.actor
      WHERE m.id=? AND r.id=? AND NOT r.archived AND m.state!='cancelled' AND d.state NOT IN ('cancelled','ignored')
        AND ${enabled('d.actor','r.id')} AND NOT EXISTS(SELECT 1 FROM work_wake_decisions q
          WHERE q.actor=d.actor AND q.msg=m.id AND q.state IN ('refused','stopped','unknown','failed'))`)
      .get(actor,offer.id,offer.room)?until:0;
}

export function mainWaitUntil(db:DatabaseSync,binding:WorkBinding,offer:ReplyOffer,grant?:string){
  return grant&&grant===binding.mainWait?.grant&&!binding.taskId&&!binding.receiver?.task&&!binding.receiver?.chat
    ?replySourceUntil(db,binding.actor,offer):0;
}

export function replyNextAction(path='reply_next'){
  return `The user enabled continued waiting. Call message.send once with ${path}.arguments (ack_reply, reply_to, reply_wait_ms), context_id, reply text and a fresh operation_id. Process result.inbox before task_close. If empty, wait only on a fresh inbox.standby until its active_until. Shorten or omit the wait for client limits; stop on user request, safety hold, cancellation or error.`;
}

export function replyNext(offer:ReplyOffer,reply_wait_ms:number){
  return {tool:'message',arguments:{action:'send',room_id:offer.room,reply_to:offer.id,ack_reply:true,reply_wait_ms},
    next_action:replyNextAction()};
}

export function replyStandbyAction(path='standby',nextPath?:string){
  if(nextPath)return `Use inbox.wait once with ${nextPath}.arguments before ${path}.active_until. Keep ${path}.after as the receive cursor. The sent message_id is a receipt. Omit standby_until. Shorten wait_ms for timeouts (20000 or less if unsure). Require a fresh offer. Stop on cancellation, error or safety hold. Never reopen or replay.`;
  return `The user enabled continued waiting. Call inbox.wait once with this context_id, ${path}.after and at most ${path}.wait_ms before ${path}.active_until. Shorten for client, proxy or task timeouts; use 20000 ms or less if uncertain. Continue only with a fresh standby; stop on user request, safety hold, cancellation or error. Never reopen or replay.`;
}

export function replyInboxResult(result:Row,inbox:Row,exactChat:boolean):Row{
  if(inbox.standby_ended)return result;
  let next_action;
  if(Array.isArray(inbox.messages)&&inbox.messages.length){
    next_action='Read inbox.messages and matching delivery in this context before task_close. Never resend the previous reply.';
    if(exactChat&&inbox.reply_next)next_action+=' '+replyNextAction('inbox.reply_next');
  }else if(exactChat&&inbox.standby)next_action=replyStandbyAction('inbox.standby',inbox.wait_next?'inbox.wait_next':undefined);
  return {...result,...(next_action?{next_action}:{}),inbox};
}

export function offerMainReply(db:DatabaseSync,binding:WorkBinding,page:Row,grant:string|undefined,continuing:boolean){
  const messages=page.messages as Row[];
  const [message]=messages;
  const route=page.delivery as Row|undefined;
  if(messages.length!==1||!route?.reply_allowed||route.addressed===false||!isConversationMessage(db,Number(message.id)))return;
  const wait=binding.mainWait??={grant:grant??null};
  const offer=replyOffer(message,route);
  if((!continuing&&wait.resume!==undefined)||wait.reply?.id===offer.id)return;
  const active_until=mainWaitUntil(db,binding,offer,grant);
  const reply_wait_ms=Math.min(20000,active_until-Date.now());
  if(reply_wait_ms<=0)return;
  wait.reply=offer;
  Object.assign(page,{reply_wait_ms,wait_ms:reply_wait_ms,active_until});
  if(offer.humanDm)page.reply_next=replyNext(offer,reply_wait_ms);
}

export function takeMainReply(binding:WorkBinding,input:Row){
  const wait=binding.mainWait,reply=wait?.reply;
  if(!reply||reply.id!==input.reply_to||reply.room!==input.room_id)return;
  delete wait.reply;
  wait.resume=null;
  if(!input.task_id&&!input.image)return reply;
}

// Undefined leaves an independent inbox poll alone. Null keeps a consumed or
// stopped continuation from falling back to a fresh, ungated wait.
export function takeMainResume(db:DatabaseSync,binding:WorkBinding,grant?:string){
  const wait=binding.mainWait;
  if(!wait)return;
  if(wait.reply&&!mainWaitUntil(db,binding,wait.reply,grant)){
    delete wait.reply;
    wait.resume=null;
  }
  const resume=wait.resume;
  if(resume)wait.resume=null;
  return resume;
}

export function offerMainStandby(binding:WorkBinding,offer:ReplyOffer,after:number,active_until:number){
  const wait_ms=Math.min(20000,active_until-Date.now());
  if(wait_ms<=0)return {standby_ended:true};
  binding.mainWait!.resume=offer;
  return {standby:{action:'wait',after,wait_ms,active_until},
    next_action:replyStandbyAction()};
}
