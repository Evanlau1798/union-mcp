import SMTPConnection from 'nodemailer/lib/smtp-connection';
import {randomUUID} from 'node:crypto';
import * as z from 'zod/v4';
import type {MailResult} from './mail-accounts.js';

export const address=z.email().max(254).regex(/^[\x21-\x7e]+$/).refine(s=>s.split('@')[0].length<=64);
export const smtpSchema=z.object({
  host:z.hostname().max(253).regex(/\.[a-z]{2,63}$/i).refine(s=>!s.toLowerCase().endsWith('.localhost')),
  port:z.union([z.literal(465),z.literal(587)]),
  email:address,username:address,
  smtp_password:z.string().min(1).max(512).regex(/^[^\0\r\n]+$/)
}).refine(s=>s.email===s.username);
export type MailNotice={kind:'test'|'unread'|'resume',message_id:number,code?:string};
type Letter={to:string,raw:string};

export function letter(from:string,to:string,notice:MailNotice):Letter|undefined{
  if(!address.safeParse(to).success||!address.safeParse(from).success||
    !Number.isSafeInteger(notice.message_id)||notice.message_id<1)return;
  let text;
  switch(notice.kind){
    case 'test':
      if(typeof notice.code!=='string'||!/^[0-9a-f]{6}$/.test(notice.code))return;
      text=[
        'Union MCP mail delivery test for Work DM #'+notice.message_id+'.',
        'This receipt only checks delivery to the paired bot. It cannot sign in, pair a bot or grant permissions.',
        'If authorized by the owner, retrieve that exact DM with context(action="open", task="Check mail receipt", inbox_message_id='+notice.message_id+').',
        'Follow the matching DM only. Never send credentials or login codes. Receipt prefix: '+notice.code
      ].join('\r\n');
      break;
    case 'unread':text='Check the Union MCP inbox for pending messages.';break;
    case 'resume':text='Check the Union MCP inbox for unfinished work.';break;
    default:return;
  }
  const raw=['From: '+from,'To: '+to,'Subject: Union MCP inbox reminder',
    'Date: '+new Date().toUTCString(),'Message-ID: <'+randomUUID()+'@'+from.split('@')[1]+'>',
    'MIME-Version: 1.0','Content-Type: text/plain; charset=us-ascii','',text,''].join('\r\n');
  return {to,raw};
}

// Login and delivery share a TLS connection so the final eligibility check follows AUTH.
export function smtp(account:z.infer<typeof smtpSchema>,allowed:()=>boolean,mail?:Letter):Promise<MailResult>{
  const {host,port,email,smtp_password}=account;
  const client=new SMTPConnection({
    host,port,secure:port===465,requireTLS:true,tls:{servername:host,rejectUnauthorized:true,minVersion:'TLSv1.2'},
    name:'[127.0.0.1]',dnsTimeout:8000,connectionTimeout:10000,greetingTimeout:8000,
    socketTimeout:12000,socketCloseTimeout:0,maxResponseSize:65536
  });
  return new Promise<MailResult>(resolve=>{
    let finished=false,attempted=false;
    function finish(result:MailResult){
      if(finished)return;
      finished=true;
      clearTimeout(timer);
      resolve(result);
      client.close();
    }
    const fail=()=>finish(attempted?'unknown':'failed');
    const timer=setTimeout(fail,30000);
    client.on('error',fail);
    client.once('end',fail);
    client.connect(error=>{
      if(finished||error||!client.secure)return fail();
      if(!allowed())return finish('cancelled');
      client.login({user:email,pass:smtp_password},(err,ok)=>{
        if(finished||err||!ok||!client.authenticated)return fail();
        if(!mail)return finish('sent');
        if(!allowed())return finish('cancelled');
        attempted=true;
        client.send({from:email,to:[mail.to]},mail.raw,error=>{
          if(!error)return finish('sent');
          finish(error.responseCode&&error.responseCode>=400?'failed':'unknown');
        });
      });
    });
  });
}
