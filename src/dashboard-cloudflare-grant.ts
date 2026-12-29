import * as z from 'zod/v4';
import {createHash} from 'node:crypto';
import {UnionError} from './errors.js';
import {cfCall,sanitizeAppForPut,withResolvedToken,type CloudflareTokenStore,type FetchLike} from './dashboard-cloudflare-token.js';

export const grantDays=z.union([z.literal(1),z.literal(7),z.literal(14)]).default(14);
export const grantFor=(days:number)=>({session_duration:days*24+'h',access_token_lifetime:'15m'});
type Row=Record<string,unknown>;
type Options={
  channel:(id:string)=>{kind:string;created_at:number}|undefined|null;
  config:(id:string)=>Row;
  tokenStore:CloudflareTokenStore;
  active:()=>boolean;
  fetchImpl?:FetchLike;
};
const schema=z.strictObject({channel_id:z.string().min(1),created_at:z.int(),days:grantDays,revision:z.string().regex(/^[a-f0-9]{64}$/).optional()});
const mismatch=():never=>{throw new UnionError('CF_NOT_FOUND','Recheck the selected Access application before changing its grant.')};
const unconfirmed=():never=>{throw new UnionError('CF_UPSTREAM','Access settings were not confirmed. Check the application before retrying.')};
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value,(_,v)=>
  v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)).digest('hex');
const duration=(v:unknown)=>typeof v==='string'&&/^(?:\d+[hms]){1,3}$/.test(v)?v:null;
const seconds=(v:unknown)=>duration(v)?.match(/\d+[hms]/g)?.reduce((a,u)=>a+parseInt(u)*({h:3600,m:60,s:1}[u.slice(-1)]??0),0);
const isAccount=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{32}$/i.test(v);
const isApp=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f-]{8,64}$/i.test(v);
function policyState(app:Row){
  if(!Array.isArray(app.policies)||!app.policies.length)return mismatch();
  return app.policies.map(({id,uid,created_at,updated_at,reusable,...rest})=>reusable?{id,...rest}:rest);
}
export async function manageGrant(raw:unknown,options:Options){
  const input=schema.parse(raw);
  const binding=()=>{
    const c=options.channel(input.channel_id);
    if(!options.active()||c?.kind!=='http_cloudflare'||c.created_at!==input.created_at)return mismatch();
    const cfg=options.config(input.channel_id);
    if(!cfg.audience||!cfg.public_url||!cfg.issuer)return mismatch();
    return {domain:new URL(String(cfg.public_url)).hostname,issuer:new URL(String(cfg.issuer)).hostname,
      aud:cfg.audience,account:cfg.cf_account_id,id:cfg.cf_access_app_id};
  };
  const target=binding();
  const http=options.fetchImpl??fetch;
  return withResolvedToken(undefined,options.tokenStore,async token=>{
    const get=<T>(route:string)=>cfCall<T>(http,token,'GET',route);
    let {account,id}=target;
    if(!account&&!id){
      const zones=await get<Array<{name:string;account:{id:string}}>>('/zones?status=active&per_page=50');
      const accounts=new Set(zones.filter(z=>target.domain.endsWith('.'+z.name)||target.domain===z.name).map(z=>z.account?.id));
      if(accounts.size!==1)return mismatch();
      account=[...accounts][0];
    }
    if(!isAccount(account))return mismatch();
    const root='/accounts/'+account+'/access';
    const org=await get<Row>(root+'/organizations');
    if(org.auth_domain!==target.issuer)return mismatch();
    if(!id){
      const matches=(await get<Row[]>(root+'/apps?per_page=100')).filter(a=>a.domain===target.domain&&a.aud===target.aud);
      if(matches.length!==1)return mismatch();
      id=matches[0].id;
    }
    if(!isApp(id))return mismatch();
    const route=root+'/apps/'+id;
    const inspect=async()=>{
      const app=await get<Row>(route);
      const oauth=app.oauth_configuration as Row|undefined;
      if(app.id!==id||app.type!=='self_hosted'||app.domain!==target.domain||app.aud!==target.aud||
          !oauth||oauth.enabled!==true||(oauth.dynamic_client_registration as Row)?.enabled!==true||
          hash(binding())!==hash(target))return mismatch();
      const {grant,...rest}=oauth;
      const policies=policyState(app);
      const session=duration((grant as Row)?.session_duration);
      const access=duration((grant as Row)?.access_token_lifetime);
      const matches=seconds(session)===input.days*86400&&seconds(access)===900;
      const revision=hash([target,route,input.channel_id,input.created_at,input.days,app]);
      return {app,oauth,protected:hash([policies,rest,app.session_duration,app.destinations,app.allowed_idps]),
        result:{host:target.domain,session,access,matches,revision}};
    };
    const before=await inspect();
    if(!input.revision)return before.result;
    if(input.revision!==before.result.revision)return mismatch();
    if(before.result.matches)return before.result;
    const grant={...before.oauth.grant as Row,...grantFor(input.days)};
    const body=sanitizeAppForPut(before.app,{...before.oauth,grant});
    try{await cfCall(http,token,'PUT',route,body)}
    catch(error){
      if(!(error instanceof UnionError)||error.code!=='CF_UPSTREAM')throw error;
      // A timeout can follow a committed update. Never issue a second write.
    }
    const after=await inspect();
    if(!after.result.matches||before.protected!==after.protected)return unconfirmed();
    return after.result;
  });
}
