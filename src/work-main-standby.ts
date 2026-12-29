import type { DatabaseSync } from 'node:sqlite';
import type { Row } from './work-data.js';
import {discussionWaitUntil} from './work-discussion.js';
import {enabled,withoutMailTest} from './work-handling.js';
import type { WorkBinding } from './work-mcp.js';
import {hasWakeTests,withoutWakeTest} from './work-wake-test.js';

export type ReplyOffer={id:number;room:string;until:number;discussionRoot?:number};
export type MainWait={grant:string|null;reply?:ReplyOffer;resume?:ReplyOffer|null};

export function isConversationMessage(db:DatabaseSync,id:number){
  return !!db.prepare(`SELECT 1 FROM messages m WHERE m.id=? AND m.kind='message'
    AND m.task_id IS NULL AND m.sender_id!='automation'
    AND NOT EXISTS(SELECT 1 FROM messages origin WHERE origin.id=m.reply_to AND origin.sender_id='automation')
    AND ${withoutMailTest(db)}
    AND NOT EXISTS(SELECT 1 FROM work_scheduled_mail WHERE msg IN (m.id,m.reply_to))
    AND ${withoutWakeTest('m',hasWakeTests(db))}`).get(id);
}

export function mainWaitUntil(db:DatabaseSync,binding:WorkBinding,offer:ReplyOffer,grant?:string){
  if(!grant||grant!==binding.mainWait?.grant||binding.taskId||binding.receiver?.task||binding.receiver?.chat)return 0;
  const until=discussionWaitUntil(db,offer.room,offer.until,offer.discussionRoot);
  return until&&db.prepare(`SELECT 1 FROM messages m JOIN rooms r ON r.id=m.room_id
      JOIN members b ON b.room=r.id AND b.actor=? JOIN delivery d ON d.msg=m.id AND d.actor=b.actor
      WHERE m.id=? AND r.id=? AND NOT r.archived AND m.state!='cancelled' AND d.state NOT IN ('cancelled','ignored')
        AND ${enabled('d.actor','r.id')} AND NOT EXISTS(SELECT 1 FROM work_wake_decisions q
          WHERE q.actor=d.actor AND q.msg=m.id AND q.state IN ('refused','stopped','unknown','failed'))`)
      .get(binding.actor,offer.id,offer.room)?until:0;
}

export function offerMainReply(db:DatabaseSync,binding:WorkBinding,page:Row,grant:string|undefined,continuing:boolean){
  const messages=page.messages as Row[];
  const [message]=messages;
  const route=page.delivery as Row|undefined;
  if(messages.length!==1||!route?.reply_allowed||route.addressed===false||!isConversationMessage(db,Number(message.id)))return;
  const wait=binding.mainWait??={grant:grant??null};
  const offer={id:Number(message.id),room:String(message.room_id),until:Number(message.created_at)+600000,
    discussionRoot:(route.discussion as {root_id:number}|undefined)?.root_id};
  if((!continuing&&wait.resume!==undefined)||wait.reply?.id===offer.id)return;
  const active_until=mainWaitUntil(db,binding,offer,grant);
  const reply_wait_ms=Math.min(20000,active_until-Date.now());
  if(reply_wait_ms<=0)return;
  wait.reply=offer;
  Object.assign(page,{reply_wait_ms,wait_ms:reply_wait_ms,active_until});
  if(route.kind==='dm'&&message.sender_id==='user')page.reply_next={
    tool:'message',
    arguments:{action:'send',room_id:offer.room,reply_to:offer.id,ack_reply:true,reply_wait_ms},
    next_action:'Use this context, a fresh operation_id and your reply text. Read result.inbox first. If empty, follow inbox.standby while authorized. Stop on expiry, safety hold, cancellation or error.',
  };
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
    next_action:'Call inbox.wait in this context with standby.after and standby.wait_ms while authorized. Stop at active_until, on a safety hold, cancellation, error or missing offer.'};
}
