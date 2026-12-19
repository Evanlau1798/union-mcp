import {createHash,randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import * as z from 'zod/v4';
import {baseSecurityHeaders} from './dashboard-http.js';
import {address} from './mail-transport.js';
import type {MailResult} from './mail-accounts.js';

const scope='https://www.googleapis.com/auth/gmail.send';
const token=z.string().min(1).max(2048).regex(/^[\x21-\x7e]+$/);
const desktop=z.object({
  client_id:z.string().max(256).regex(/^[\w-]+\.apps\.googleusercontent\.com$/),
  client_secret:token.max(256)
});
type Client=z.infer<typeof desktop>;
export const googleSchema=desktop.extend({email:address,refresh_token:token});
type GoogleAccount=z.infer<typeof googleSchema>;

export function clientConfig(value:unknown){
  return desktop.parse(JSON.parse(z.string().max(16384).parse(value))?.installed);
}

async function request(url:string,params:RequestInit){
  return fetch(url,{...params,redirect:'error',signal:AbortSignal.timeout(12000)});
}

async function exchange(client:Client,params:Record<string,string>){
  const body=new URLSearchParams({client_id:client.client_id,client_secret:client.client_secret,...params});
  const response=await request('https://oauth2.googleapis.com/token',{method:'POST',body});
  if(!response.ok)throw Error('Login failed');
  const data=await response.json();
  const scopes=z.string().parse(data.scope).split(' ');
  if(!scopes.includes(scope)||scopes.some(s=>![scope,'openid','email','https://www.googleapis.com/auth/userinfo.email'].includes(s)))
    throw Error('Invalid grant');
  return {access:token.parse(data.access_token),refresh:data.refresh_token};
}

export async function revoke(refresh:string){
  try{
    const body=new URLSearchParams({token:refresh});
    return (await request('https://oauth2.googleapis.com/revoke',{method:'POST',body})).ok;
  }catch{return false}
}

export async function gmail(account:GoogleAccount,raw:string,allowed:()=>boolean):Promise<MailResult>{
  const {access}=await exchange(account,{grant_type:'refresh_token',refresh_token:account.refresh_token});
  if(!allowed())return 'cancelled';
  try{
    const response=await request('https://gmail.googleapis.com/gmail/v1/users/me/messages/send',{
      method:'POST',headers:{Authorization:'Bearer '+access,'Content-Type':'application/json'},
      body:JSON.stringify({raw:Buffer.from(raw).toString('base64url')})
    });
    if(!response.ok)return response.status>=500||response.status===408?'unknown':'failed';
    return (await response.json()).id?'sent':'unknown';
  }catch{return 'unknown'}
}

export class GoogleLogin{
  status:'pending'|'failed'|'success'|'expired'|'duplicate'='pending';
  private stop?:()=>void;
  cancel(){
    if(this.status==='pending')this.status='failed';
    this.stop?.();
    this.stop=undefined;
  }
  async start(client:Client,save:(account:GoogleAccount)=>Promise<'duplicate'|void>){
    const state=randomBytes(32).toString('base64url');
    const code_verifier=randomBytes(48).toString('base64url');
    const code_challenge=createHash('sha256').update(code_verifier).digest('base64url');
    let origin='',used=false;
    const server=createServer({headersTimeout:5000,requestTimeout:10000},async(req,res)=>{
      const reply=(status:number,text:string)=>{
        res.writeHead(status,{...baseSecurityHeaders(true),'Cache-Control':'no-store',
          'Content-Type':'text/plain; charset=utf-8',Connection:'close'});
        res.end(text);
      };
      let query;
      try{query=new URL(req.url!,origin)}catch{return reply(400,'Invalid callback.')}
      const q=query.searchParams;
      if(used||this.status!=='pending'||req.method!=='GET'||'http://'+req.headers.host!==origin||
        query.origin!==origin||query.pathname!=='/'||q.getAll('state').length!==1||q.get('state')!==state)
        return reply(400,'Invalid callback.');
      used=true;
      clearTimeout(timer);
      server.close();
      try{
        if(q.has('error')||q.getAll('code').length!==1)throw Error('Denied');
        const {access,refresh}=await exchange(client,{grant_type:'authorization_code',
          code:token.parse(q.get('code')),code_verifier,redirect_uri:origin+'/'});
        const response=await request('https://openidconnect.googleapis.com/v1/userinfo',{
          headers:{Authorization:'Bearer '+access}
        });
        if(!response.ok)throw Error('Identity unavailable');
        const user=await response.json();
        if(user.email_verified!==true||this.status!=='pending')throw Error('Unverified');
        const result=await save(googleSchema.parse({...client,email:user.email,refresh_token:refresh}));
        if(result==='duplicate'){
          this.status='duplicate';
          return reply(409,'Union MCP: This Gmail account is already connected. Choose another account in the dashboard.');
        }
        this.status='success';
        reply(200,'Union MCP: Google sign-in complete. You can close this window.');
      }catch{
        this.status='failed';
        reply(400,'Union MCP: Sign-in failed. Return to your dashboard to try again.');
      }finally{clearTimeout(timer);this.stop=undefined}
    });
    const timer=setTimeout(()=>{
      this.status='expired';
      this.cancel();
    },600000).unref();
    this.stop=()=>{
      clearTimeout(timer);
      server.close();
      server.closeAllConnections();
    };
    server.listen(0,'127.0.0.1');
    try{
      await once(server,'listening');
      const addr=server.address();
      if(!addr||typeof addr==='string'||this.status!=='pending')throw Error('Closed');
      origin='http://127.0.0.1:'+addr.port;
      const params=new URLSearchParams({
        client_id:client.client_id,response_type:'code',access_type:'offline',prompt:'consent select_account',
        redirect_uri:origin+'/',scope:'openid email '+scope,state,code_challenge,code_challenge_method:'S256'
      });
      return 'https://accounts.google.com/o/oauth2/v2/auth?'+params;
    }catch{this.cancel();throw Error('Login unavailable')}
  }
}
