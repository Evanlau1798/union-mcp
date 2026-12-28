import type {DatabaseSync} from 'node:sqlite';
import {randomBytes,randomUUID} from 'node:crypto';
import {check,hash} from './work-data.js';
import {eligible} from './work-events-monitor.js';
import {deliveryInstruction} from './work-wake-instruction.js';

export const isDots=(platform:string)=>/^(?:ChatGPT[ _-]*)?Dots$/i.test(platform.trim());
export const boostId=(subscription:unknown)=>String(subscription).startsWith('wss:dots:');
export const boostSupported=()=>!process.env.UNION_MCP_WAKE_COORDINATION||process.env.UNION_MCP_WAKE_COORDINATION==='enforce';

// A boost can only accelerate an existing, verified native route. No new rooms
// or event permissions are granted. A worker can deliver exactly one ID.
export function boostKinds(db:DatabaseSync,actor:string){
  if(!boostSupported())return [];
  return db.prepare(`SELECT DISTINCT s.kind ${eligible}
    AND s.actor=? AND s.verified>0 AND s.ticket LIKE 'auto:%'
    AND s.kind IN ('work.direct_message','work.mentioned')
    AND NOT EXISTS(SELECT 1 FROM work_silent WHERE actor=s.actor AND room='')`)
    .all(Date.now()+35000,actor).map(s=>String(s.kind));
}

export function armBoost(db:DatabaseSync,actor:string,config:{url:string;origin:string;publicUrl:string}){
  db.exec('BEGIN IMMEDIATE');
  try{
    const now=Date.now(),expires=now+300000;
    // A never-completed device challenge stops being visible at its deadline.
    // Discard only that challenge, atomically with the authorized replacement.
    db.prepare(`DELETE FROM work_wake_devices WHERE actor=? AND paired_at IS NULL
      AND public_key IS NULL AND deadline<=?`).run(actor,now);
    const owner=db.prepare(`SELECT a.platform FROM agents a JOIN work_connections c ON a.id=c.actor
      WHERE c.actor=? AND c.origin=? AND c.paired_at IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM work_wake_devices WHERE actor=c.actor)
      AND NOT EXISTS(SELECT 1 FROM work_wake WHERE actor=c.actor AND expires>?)`)
      .get(actor,config.publicUrl,now);
    const kinds=boostKinds(db,actor);
    check(owner&&isDots(String(owner.platform))&&kinds.length);
    const key='uwake_'+randomBytes(32).toString('hex');
    db.prepare(`INSERT OR REPLACE INTO work_wake(actor,digest,origin,subscription,expires,kinds)
      VALUES(?,?,?,?,?,?)`).run(actor,hash(key),config.origin,'wss:dots:'+randomUUID(),expires,JSON.stringify(kinds));
    db.exec('COMMIT');
    return {wake_instruction:`Union MCP Dots · One-time acceleration. Keep native event subscriptions unchanged.
Delegate exactly ONE asynchronous subagent on your cloud computer. The subagent must only run this Node 22+ snippet once, wait for the result and return DELIVER and the integer ID, never the key. No connector calls by the subagent. Keep the private grant out of files, output and replies.
\`\`\`js
const end=${expires};
if(Date.now()>=end)process.exit(2);
const ws=new WebSocket('${config.url}',['union-wake','${key}']);
ws.onmessage=e=>{const id=JSON.parse(e.data).message_id;if(Number.isSafeInteger(id)&&id>0)console.log('DELIVER',id);process.exit(0)};
ws.onclose=ws.onerror=()=>process.exit(2);
setTimeout(()=>process.exit(2),Math.max(1,end-Date.now()));
\`\`\`
End your main turn immediately after delegating. On a successful completion notification, the main agent alone handles that ID through the paired Union MCP Dots connector. Do not use schedules, polling or any other tools. If asynchronous completion is unavailable, the job fails, or the grant expires, stop and leave native delivery alone.
${deliveryInstruction}
This grant is single-use. Never re-arm the socket, including after a hold. Keep any authorized MCP standby bounded by the connector.`};
  }finally{if(db.isTransaction)db.exec('ROLLBACK')}
}

export function boostReady(db:DatabaseSync,actor:string,msg:number,now:number){
  if(!boostSupported()||!db.prepare("SELECT 1 FROM sqlite_master WHERE name='work_wake_pending'").get())return false;
  return !!db.prepare(`SELECT 1 ${eligible}
    AND s.actor=? AND s.verified>0 AND s.ticket LIKE 'auto:%'
    AND EXISTS (SELECT 1 FROM work_wake_pending q JOIN work_wake w USING(actor)
      JOIN work_notifications n ON n.actor=q.actor AND n.msg=q.msg AND n.kind=q.kind
      WHERE q.actor=s.actor AND q.msg=? AND q.kind=s.kind AND (s.room IS NULL OR q.room=s.room)
      AND w.subscription LIKE 'wss:dots:%' AND w.live>? AND w.expires>? AND q.attempts=0
      AND n.id>s.position)
    AND NOT EXISTS(SELECT 1 FROM work_event_logs l WHERE l.actor=s.actor AND l.msg=? AND l.sent_at IS NOT NULL)`)
    .get(now+35000,actor,msg,now,now,msg);
}
