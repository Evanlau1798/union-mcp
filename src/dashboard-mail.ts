import type {DatabaseSync} from 'node:sqlite';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {MailAccounts} from './mail-accounts.js';
import {readJsonBody,sendJson} from './dashboard-http.js';
import {activeEvents} from './work-events-monitor.js';
import {wakeState} from './work-wake.js';
import {changeMail,initMail,mailSettings,removeMailAccount,tickMail,type MailStatus,type SendMail} from './work-mail.js';

const waiting=(db:DatabaseSync,actor:string)=>!!db.prepare(
  'SELECT 1 FROM work_waiting WHERE actor=? AND until>?').get(actor,Date.now());

export class DashboardMail{
  private readonly accounts:MailAccounts;
  private timer?:NodeJS.Timeout;
  private running?:Promise<void>;
  private closed=false;

  constructor(private readonly db:DatabaseSync,directory:string){
    this.accounts=new MailAccounts(directory);
    initMail(db);
  }

  private status:MailStatus=actor=>{
    const db=this.db;
    const identity=db.prepare(`SELECT c.paired_at,c.last_seen,i.request_id,i.requested
      FROM work_connections c LEFT JOIN work_identity i USING(id) WHERE c.actor=?`).get(actor);
    const state=wakeState(db,actor);
    const offline=!!(state.device&&'paired_at' in state.device||state.wake)&&!state.wake?.connected&&!activeEvents(db,actor).length;
    // An unauthenticated request must not be able to suspend another client's notifications.
    const auth=!identity?.paired_at||!state.paired?'invalid':
      identity.request_id&&Number(identity.requested)>Number(identity.last_seen)?'invalid':
      Number(identity.last_seen)>Date.now()-600000?'valid':'unknown';
    return {auth,offline,waiting:waiting(db,actor)};
  };

  private send:SendMail=(id,to,guard,notice)=>this.accounts.send(id,to,()=>!this.closed&&guard(),notice);

  start(){
    if(process.env.UNION_MCP_WORK_PREVIEW==='1')return;
    const check=this.db.prepare('SELECT 1 FROM work_mail_routes WHERE enabled=1 OR proof IS NOT NULL LIMIT 1');
    this.timer=setInterval(()=>{
      if(this.closed||this.running||process.env.UNION_MCP_WORK_PREVIEW==='1')return;
      try{
        if(!check.get())return;
        this.running=tickMail(this.db,this.send,this.status)
          .catch(()=>console.error('union-mcp: mail dispatch unavailable.'))
          .finally(()=>{this.running=undefined});
      }catch{ /* Retry after a concurrent writer releases its lock. */ }
    },1000).unref();
  }

  async close(){
    this.closed=true;
    clearInterval(this.timer);
    this.accounts.close();
    await this.running;
  }

  async serve(path:string,req:IncomingMessage,res:ServerResponse,local:boolean,confirm:(body:unknown)=>boolean){
    if(await this.accounts.serve(path,req,res,local,confirm,id=>removeMailAccount(this.db,id)))return true;
    if(path!=='/api/work/mail'||!['GET','POST'].includes(req.method!))return false;
    if(!local){
      if(req.method==='GET')sendJson(res,200,{local:false,routes:[]});
      else sendJson(res,403,{code:'LOCAL_ONLY'});
      return true;
    }
    if(req.method==='POST'){
      const body=await readJsonBody(req);
      if(!confirm(body))return true;
      const input=body as Record<string,unknown>;
      if(input.action==='test'&&(typeof input.account_id!=='string'||!this.accounts.has(input.account_id))){
        sendJson(res,400,{code:'MAIL_INVALID'});return true;
      }
      const sender=input.action==='test'?await this.accounts.sender(String(input.account_id)):undefined;
      const state=await changeMail(this.db,input,this.send,this.status,sender);
      sendJson(res,200,{local,...state});
    }else sendJson(res,200,{local,...mailSettings(this.db)});
    return true;
  }
}
