import type {IncomingMessage,ServerResponse} from 'node:http';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readdirSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import * as z from 'zod/v4';
import {readJsonBody,sendJson} from './dashboard-http.js';
import {dpapi} from './dashboard-media.js';
import {letter,smtp,smtpSchema,type MailNotice} from './mail-transport.js';
import {clientConfig,gmail,googleSchema,GoogleLogin,revoke} from './mail-google.js';

export type MailResult='sent'|'failed'|'unknown'|'cancelled';
export type MailAccount={id:string,kind:'gmail'|'smtp',email:string};
export type MailState={local:boolean,accounts:MailAccount[],google_client?:'bundled'|'saved',login?:GoogleLogin['status'],url?:string,revoked?:boolean};
export type MailAction={password:string}&(
  {action:'gmail',client_json?:string}|
  {action:'smtp',host:string,port:465|587,email:string,username:string,smtp_password:string}|
  {action:'remove',id:string}|{action:'cancel'}
);
type Secret=({kind:'smtp'}&z.infer<typeof smtpSchema>)|({kind:'gmail'}&z.infer<typeof googleSchema>);
const validId=(id:string)=>z.uuidv4().safeParse(id).success;

export class MailAccounts{
  private readonly directory:string;
  private readonly metadata=new Map<string,MailAccount>();
  private login?:GoogleLogin;
  private closed=false;

  private readonly bundled?:ReturnType<typeof clientConfig>;
  private readonly clients=new Map<string,string>();
  constructor(directory:string,appPath=fileURLToPath(new URL('../google-desktop.json',import.meta.url))){
    this.directory=directory;
    if(existsSync(appPath)){
      try{this.bundled=clientConfig(readFileSync(appPath,'utf8'))}catch{/* Custom OAuth and SMTP remain available. */}
    }
  }
  private file(id:string){return join(this.directory,id+'.mail')}
  has(id:string){return !this.closed&&validId(id)&&existsSync(this.file(id))}
  async sender(id:string){return (await this.read(id)).email}
  close(){this.closed=true;this.login?.cancel()}

  private async save(secret:Secret,allowed:()=>boolean){
    const id=randomUUID(),bytes=Buffer.from(JSON.stringify({id,...secret}));
    try{
      const sealed=await dpapi(bytes,'Protect');
      if(this.closed||!allowed())throw Error('Cancelled');
      mkdirSync(this.directory,{recursive:true,mode:0o700});
      const file=this.file(id),temp=file+'.tmp';
      try{
        writeFileSync(temp,sealed,{flag:'wx',mode:0o600,flush:true});
        renameSync(temp,file);
      }catch(error){
        if((error as NodeJS.ErrnoException).code!=='EEXIST'&&existsSync(temp))unlinkSync(temp);
        throw error;
      }
      this.metadata.set(id,{id,kind:secret.kind,email:secret.email});
      if(secret.kind==='gmail')this.clients.set(id,secret.client_id);
    }finally{bytes.fill(0)}
  }
  private async read(id:string):Promise<Secret>{
    if(!this.has(id))throw Error('Missing account');
    const bytes=await dpapi(readFileSync(this.file(id)),'Unprotect');
    try{
      const record=JSON.parse(bytes.toString());
      if(record.id!==id)throw Error('Invalid account');
      if(record.kind==='gmail')return {kind:'gmail',...googleSchema.parse(record)};
      if(record.kind!=='smtp')throw Error('Invalid account');
      return {kind:'smtp',...smtpSchema.parse(record)};
    }finally{bytes.fill(0)}
  }
  private async list(){
    const accounts:MailAccount[]=[];
    if(!existsSync(this.directory))return accounts;
    for(const name of readdirSync(this.directory)){
      const id=name.slice(0,-5);
      if(!name.endsWith('.mail')||!validId(id))continue;
      if(!this.metadata.has(id)){
        const account=await this.read(id);
        if(!this.has(id))continue;
        this.metadata.set(id,{id,kind:account.kind,email:account.email});
        if(account.kind==='gmail')this.clients.set(id,account.client_id);
      }
      accounts.push(this.metadata.get(id)!);
    }
    return accounts;
  }
  private savedClient(accounts:MailAccount[]){
    const ids=accounts.filter(a=>a.kind==='gmail').map(a=>a.id);
    return new Set(ids.map(id=>this.clients.get(id))).size===1?ids[0]:undefined;
  }
  private async googleClient(json:unknown){
    if(json!==undefined)return clientConfig(json);
    if(this.bundled)return this.bundled;
    const id=this.savedClient(await this.list());
    if(!id)throw Error('No default client');
    const account=await this.read(id);
    if(account.kind!=='gmail'||!this.has(id))throw Error('Missing client');
    return {client_id:account.client_id,client_secret:account.client_secret};
  }
  readonly send=async(id:string,to:string,guard:()=>boolean,notice:MailNotice):Promise<MailResult>=>{
    const allowed=()=>{
      try{return this.has(id)&&guard()===true}catch{return false}
    };
    if(!allowed())return 'cancelled';
    try{
      const account=await this.read(id);
      const message=letter(account.email,to,notice);
      if(!message)return 'failed';
      if(!allowed())return 'cancelled';
      return account.kind==='smtp'?await smtp(account,allowed,message):await gmail(account,message.raw,allowed);
    }catch{return this.has(id)?'failed':'cancelled'}
  };

  // GET/POST /api/work/mail-accounts after authentication and CSRF
  async serve(path:string,req:IncomingMessage,res:ServerResponse,local:boolean,confirm:(input:unknown)=>boolean,
    onRemove:(id:string)=>void):Promise<boolean>{
    if(path!=='/api/work/mail-accounts'||!['GET','POST'].includes(req.method!))return false;
    const fail=(code:string,status=400)=>{sendJson(res,status,{code});return true};
    if(!local&&req.method==='POST')return fail('LOCAL_ONLY',403);
    let error='MAIL_INVALID';
    const extra:Partial<MailState>={};
    try{
      if(req.method==='POST'){
        const input=z.record(z.string(),z.unknown()).parse(await readJsonBody(req,32768));
        if(!confirm(input))return true;
        if(this.closed)return fail('MAIL_STORAGE');
        if(input.action==='gmail'){
          const config=await this.googleClient(input.client_json);
          if(this.closed)return fail('MAIL_STORAGE');
          error='MAIL_LOGIN';
          this.login?.cancel();
          const login=this.login=new GoogleLogin();
          extra.url=await login.start(config,async account=>{
            if((await this.list()).some(a=>a.kind==='gmail'&&a.email===account.email))return 'duplicate';
            await this.save({kind:'gmail',...account},()=>login.status==='pending'&&this.login===login);
          });
        }else if(input.action==='cancel'){
          this.login?.cancel();
          this.login=undefined;
        }else if(input.action==='smtp'){
          const account=smtpSchema.parse(input);
          if(account.smtp_password===input.password)return fail('MAIL_INVALID');
          error='MAIL_SMTP';
          if(await smtp(account,()=>!this.closed)!=='sent')return fail(error);
          error='MAIL_STORAGE';
          await this.save({kind:'smtp',...account},()=>true);
        }else if(input.action==='remove'){
          const id=z.uuidv4().parse(input.id);
          if(!this.has(id))return fail('MAIL_INVALID');
          error='MAIL_STORAGE';
          const account=this.read(id).catch(()=>undefined);
          unlinkSync(this.file(id));
          this.metadata.delete(id);
          this.clients.delete(id);
          onRemove(id);
          const secret=await account;
          if(!secret)extra.revoked=false;
          else if(secret.kind==='gmail')extra.revoked=await revoke(secret.refresh_token);
        }else return fail(error);
      }
      error='MAIL_STORAGE';
      const accounts=local?await this.list():[];
      const google_client=local&&this.bundled?'bundled':this.savedClient(accounts)?'saved':undefined;
      sendJson(res,200,{local,accounts,google_client,login:local?this.login?.status:undefined,...extra});
      return true;
    }catch{return fail(error)}
  }
}
