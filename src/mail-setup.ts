import type {DatabaseSync} from 'node:sqlite';
import {createHmac} from 'node:crypto';
import * as z from 'zod/v4';
import {dpapi} from './dashboard-media.js';
import {address} from './mail-transport.js';
import type {MailAccounts} from './mail-accounts.js';
import {activeAgent} from './work-events-monitor.js';
import {challenge,sendTest,type SendMail,type MailStatus} from './work-mail.js';
import {transaction} from './work-mail-store.js';
import {hash} from './work-data.js';

const target={agent_id:z.uuidv4(),account_id:z.uuidv4(),revision:z.string().regex(/^[a-f0-9]{64}$/)};
const test={...target,action:z.literal('test'),delay_seconds:z.int().min(10).max(3600),auto_enable:z.boolean()};
const items=z.array(z.union([
  z.strictObject({...target,action:z.literal('enable')}),
  z.strictObject({...test,to:address}),
  z.strictObject({...test,reuse_recipient:z.literal(true)})
])).min(1).max(10).refine(list=>new Set(list.map(item=>item.agent_id)).size===list.length);

// An opaque precondition, not a bearer credential. A new login or changed route invalidates the review.
export function revisions(db:DatabaseSync,session:string){
  const rows=db.prepare(`SELECT a.id actor,a.name,c.id connection,c.paired_at,i.generation,v.version,s.test_msg,s.account_id,
      s.enabled,s.verified_at,s.expires_at,s.proof IS NOT NULL pending
    FROM agents a JOIN work_connections c ON c.actor=a.id AND c.paired_at IS NOT NULL
    LEFT JOIN work_identity i ON i.id=c.id LEFT JOIN work_mail_versions v ON v.actor=a.id
    LEFT JOIN work_mail_routes s ON s.actor=a.id WHERE ${activeAgent}`).all();
  return Object.fromEntries(rows.map(row=>[String(row.actor),
    createHmac('sha256',session).update(JSON.stringify(row)).digest('hex')]));
}

class Changed extends Error {}
export async function setupMail(db:DatabaseSync,accounts:MailAccounts,input:unknown,session:string,allowed:()=>boolean,
  send:SendMail,status:MailStatus){
  const parsed=items.safeParse(input);
  if(!parsed.success)return 'MAIL_INVALID';
  const list=parsed.data;
  const check=()=>{
    const versions=revisions(db,session);
    for(const item of list){
      if(versions[item.agent_id]!==item.revision||!accounts.has(item.account_id)||status(item.agent_id).auth==='invalid')
        throw new Changed();
    }
  };
  try{
    check();
    const prepare=async(item:typeof list[number])=>{
      if(item.action==='enable')return item;
      const sender=hash(address.parse(await accounts.sender(item.account_id)).toLowerCase());
      if('to' in item)return {...item,sender,recipient:await dpapi(Buffer.from(item.to),'Protect')};
      const prior=db.prepare('SELECT recipient FROM work_mail_routes WHERE actor=? AND account_id=? AND sender_key=?')
        .get(item.agent_id,item.account_id,sender);
      if(!prior)throw new Changed();
      const recipient=Buffer.from(prior.recipient as Uint8Array);
      const to=address.parse((await dpapi(recipient,'Unprotect')).toString());
      return {...item,sender,recipient,to};
    };
    const ready=[];
    for(const item of list)ready.push(await prepare(item));
    const selection=ready;
    // Reserve the complete selection before the first external send. Never retry a partial delivery.
    const jobs=transaction(db,()=>{
      if(!allowed())throw new Changed();
      check();
      const queue=[];
      for(const item of selection){
        const {agent_id:actor,account_id:account}=item;
        if(item.action==='enable'){
          if(!db.prepare(`UPDATE work_mail_routes SET enabled=1 WHERE actor=? AND account_id=? AND NOT enabled
              AND verified_at IS NOT NULL`).run(actor,account).changes)throw new Changed();
        }else{
          if(db.prepare(`SELECT 1 FROM work_mail_routes
            WHERE actor=? AND (enabled OR (proof IS NOT NULL AND expires_at>?))`).get(actor,Date.now()))throw new Changed();
          const reserved=challenge(db,actor,account,item.to,item.recipient,item.delay_seconds,status,item.sender);
          if(item.auto_enable)db.prepare('INSERT INTO work_mail_consent(actor,test_msg) VALUES(?,?)').run(actor,reserved.notice.message_id);
          queue.push(()=>sendTest(db,actor,account,item.to,send,status,reserved));
        }
      }
      return queue;
    });
    await Promise.all(jobs.map(job=>job()));
    return;
  }catch(error){
    return error instanceof Changed?'MAIL_CHANGED':'MAIL_INVALID';
  }
}
