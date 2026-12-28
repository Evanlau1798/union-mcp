import { createHash,randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { isDeepStrictEqual as equal } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import type { DatabaseSync } from 'node:sqlite';
import * as z from 'zod/v4';
import type { DashboardChannelManager } from './dashboard-channels.js';
import { cfCall,withResolvedToken,type CloudflareTokenStore } from './dashboard-cloudflare-token.js';
import { awayChoice } from './dashboard-work-settings.js';
import { wakeEndpoint,readyWake } from './work-wake.js';
import { UnionError } from './errors.js';

const common={
  channel_id:z.string().min(1).max(128),created_at:z.number().int(),agent_id:z.string().min(1).max(128),
  origin:z.string().max(260),wake_origin:z.string().max(260),wake_port:z.number().int().min(1024).max(65535)
};
const schema=z.discriminatedUnion('action',[
  z.strictObject({...common,action:z.literal('preview')}),
  z.strictObject({...common,action:z.literal('apply'),ticket:z.string().length(48),confirm:z.literal(true)})
]);
type Input=z.infer<typeof schema>;
type Row=Record<string,unknown>;
type Snapshot={version:number;config:Row&{ingress:Row[]}};
type Host={db:DatabaseSync;ready?:typeof readyWake};
type Operation={session:object;active:()=>boolean;channels:DashboardChannelManager;port:number;host:Host;tokens:CloudflareTokenStore};
const approvals=new WeakMap<object,{ticket:string;expires:number;signature:string}>();
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function conflict():never{throw new UnionError('HOST_IN_USE','Setup changed or could not be verified. Check again.')}
function unsafe():never{throw new UnionError('HOSTNAME_IN_USE','The notification route is not isolated. Check DNS, Tunnel and Access.')}
function incomplete():never{throw new UnionError('CF_CLEANUP_INCOMPLETE','Check the notification route and DNS before retrying.')}
const hex=(id:unknown)=>typeof id==='string'&&/^[a-f0-9]{32}$/.test(id)?id:conflict();
const free=async(port:number)=>new Promise<void>((resolve,reject)=>{
  const server=createServer();
  server.once('error',()=>reject(new UnionError('PORT_CONFLICT','Notification port in use.')));
  server.listen(port,'127.0.0.1',()=>server.close(()=>resolve()));
});

async function local(input:Input,op:Operation){
  const {origin,agent_id,channel_id,wake_origin,wake_port}=input;
  const choice=awayChoice(op.host.db,agent_id);
  if(!choice?.selected||!op.host.db.prepare('SELECT 1 FROM work_connections WHERE actor=? AND origin=? AND paired_at IS NOT NULL')
      .get(agent_id,origin)||process.env.UNION_MCP_WORK_WAKE_ORIGIN!==undefined||
      process.env.UNION_MCP_WORK_WAKE_PORT!==undefined)return conflict();
  const endpoint=wakeEndpoint(wake_origin,wake_port,origin);
  if(!endpoint||!origin.startsWith('https://')||new URL(origin).origin!==origin)return conflict();
  const {channels}=await op.channels.listChannelViews();
  const channel=channels.find(c=>c.channel_id===channel_id);
  if(!channel?.managed||channel.kind!=='http_cloudflare'||channel.created_at!==input.created_at||
    channel.paused||channel.config.imported_from_autostart||channel.config.requires_restart||channel.config.work_restart_required||
    channel.service_names.length!==2||channel.service_statuses.length!==2||
    channel.service_statuses.some(s=>!s.running||s.ambiguous))return conflict();
  const cfg=op.channels.getConfiguration(channel_id);
  if(cfg.public_url!==origin||channel.config.public_url!==origin||!cfg.audience||!cfg.issuer||
    cfg.wake_origin||cfg.wake_port||!Number.isInteger(cfg.port))return conflict();
  for(const c of channels){
    const config=c.config;
    if([op.port,config.port,config.wake_port,config.cloudflared_metrics_port].includes(wake_port))
      throw new UnionError('PORT_CONFLICT','Choose a dedicated port.');
    if([config.public_url,config.wake_origin].some(url=>typeof url==='string'&&new URL(url).hostname===endpoint.host))unsafe();
  }
  await free(wake_port);
  const agents=op.host.db.prepare(`SELECT a.name FROM agents a JOIN work_connections c ON c.actor=a.id
    WHERE c.origin=? AND NOT a.archived ORDER BY a.id`).all(origin).map(r=>r.name);
  return {choice,cfg,agents,name:channel.name,endpoint};
}

async function inspect(input:Input,state:Awaited<ReturnType<typeof local>>,token:string){
  const {cfg,endpoint}=state;
  const host=new URL(input.origin).hostname;
  const suffix=host.split('.').slice(1).join('.');
  // Only automate unambiguous sibling hosts on the same managed zone.
  if(!suffix.includes('.')||endpoint.host.split('.').slice(1).join('.')!==suffix)return unsafe();
  const get=<T>(path:string)=>cfCall<T>(fetch,token,'GET',path);
  const zones=await get<(Row&{account:{id:string}})[]>('/zones?name='+encodeURIComponent(suffix));
  const zone=zones[0];
  if(zones.length!==1||zone?.name!==suffix||zone.status!=='active')return conflict();
  const account=hex(zone.account?.id),base='/accounts/'+account;
  if(cfg.cf_account_id&&cfg.cf_account_id!==account)return conflict();
  const dns='/zones/'+hex(zone.id)+'/dns_records';
  const records=(name:string)=>get<Row[]>(dns+'?name='+encodeURIComponent(name));
  const source=await records(host);
  const target=String(source[0]?.content).toLowerCase();
  const id=/^([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.cfargotunnel\.com$/.exec(target)?.[1];
  if(!id||source.length!==1||source[0]?.name!==host||source[0]?.type!=='CNAME'||source[0]?.proxied!==true)return unsafe();
  const path=base+'/cfd_tunnel/'+id;
  const tunnel=await get<Row>(path);
  if(tunnel.id!==id||tunnel.account_tag!==account||tunnel.config_src!=='cloudflare'||tunnel.deleted_at)return conflict();
  const team=await get<Row>(base+'/access/organizations');
  const apps=await get<Row[]>(base+'/access/apps?per_page=100');
  const matches=apps.filter(a=>a.domain===host);
  if(cfg.issuer!=='https://'+team.auth_domain||apps.length>=100||matches.length!==1||
      matches[0]?.aud!==cfg.audience||matches[0].type!=='self_hosted'||
      cfg.cf_access_app_id&&matches[0].id!==cfg.cf_access_app_id||
      apps.some(a=>[a.domain,...(Array.isArray(a.self_hosted_domains)?a.self_hosted_domains:[])]
        .some(h=>typeof h==='string'&&[endpoint.host,'*.'+suffix].includes(h.split('/')[0]!.toLowerCase()))))return unsafe();
  const route=path+'/configurations',read=()=>get<Snapshot>(route);
  const before=await read();
  const rules=before.config?.ingress;
  if(!Number.isSafeInteger(before.version)||!Array.isArray(rules)||!rules.length||
    !equal(rules.at(-1),{service:'http_status:404'})||
    rules.slice(0,-1).some(r=>typeof r.hostname!=='string'||r.hostname.includes('*'))||
    rules.filter(r=>r.hostname===host).length!==1||
    !rules.some(r=>r.hostname===host&&!r.path&&r.service==='http://127.0.0.1:'+cfg.port))return unsafe();
  const origin=before.config.originRequest as Row|undefined;
  if(origin?.httpHostHeader||origin?.access)return unsafe();
  // The shared Tunnel API replaces the entire configuration. There is no
  // conditional write. Verify the owner's exact route and never PUT the Tunnel.
  const found=rules.filter(r=>String(r.hostname).toLowerCase()===endpoint.host);
  const rule=found[0];
  if(found.length&&(found.length!==1||rule?.path!=='^/event$'||
    rule.service!=='http://127.0.0.1:'+endpoint.port||Object.keys(rule.originRequest??{}).length))return unsafe();
  const lookup=()=>records(endpoint.host);
  const dnsRows=await lookup();
  if(!Array.isArray(dnsRows)||dnsRows.length&&(!rule||!matchesRecord(dnsRows,endpoint.host,target)))return unsafe();
  return {read,route,before,dns,lookup,target,app:hex(matches[0].id),needsRoute:!rule,needsDNS:!dnsRows.length};
}

function matchesRecord(rows:Row[],host:string,target:string){
  return rows.length===1&&rows[0]?.name===host&&rows[0].type==='CNAME'&&
    rows[0].content===target&&rows[0].proxied===true;
}

export async function configureWake(body:unknown,op:Operation){
  const input=schema.parse(body);
  const approval=approvals.get(op.session);
  approvals.delete(op.session);
  const valid=()=>op.active()&&(input.action==='preview'||
    approval?.ticket===input.ticket&&approval.expires>Date.now());
  if(!valid())return conflict();
  const first=await local(input,op);
  const {endpoint,agents,name}=first;
  const {channel_id,agent_id}=input;
  const {db,ready=readyWake}=op.host;
  return withResolvedToken(undefined,op.tokens,async token=>{
    const remote=await inspect(input,first,token);
    const {before,route,target,dns,read,lookup,needsRoute,needsDNS}=remote;
    const signature=digest([channel_id,agent_id,input.created_at,first,route,target,dns,before,remote.app,needsDNS]);
    if(!valid())return conflict();
    if(needsRoute){
      if(input.action!=='preview')return conflict();
      return {needs_route:true,host:endpoint.host,port:endpoint.port};
    }
    if(input.action==='preview'){
      const ticket=randomBytes(24).toString('hex');
      approvals.set(op.session,{ticket,signature,expires:Date.now()+180000});
      return {ticket,agents,name,needs_dns:needsDNS,url:endpoint.url,port:endpoint.port};
    }
    if(approval?.signature!==signature||!equal(first,await local(input,op))||!valid())return conflict();
    const listener=async()=>{
      const result=await ready(db,agent_id);
      return result?.origin===endpoint.origin&&result.port===endpoint.port&&result.publicUrl===input.origin;
    };
    const guard=()=>{
      if(!valid()||!equal(awayChoice(db,agent_id),first.choice))conflict();
    };
    let saved=false,dnsAttempted=false;
    const restart=()=>op.channels.controlChannelServices(channel_id,'restart');
    try{
      await op.channels.updateChannel(channel_id,{wake_origin:endpoint.origin,wake_port:endpoint.port});
      saved=true;
      await restart();
      for(let i=0;i<8&&!await listener();i++)await sleep(250);
      if(!await listener())throw new UnionError('CF_LOCAL_SAVE_FAILED','Listener was not ready.');
      const current=await inspect(input,first,token);
      if(!equal([route,target,dns,before,remote.app,needsDNS],[current.route,current.target,current.dns,current.before,current.app,current.needsDNS]))conflict();
      if(!await listener()||!equal(await read(),before))conflict();
      guard();
      if(needsDNS){
        dnsAttempted=true;
        try{await cfCall(fetch,token,'POST',dns,{type:'CNAME',name:endpoint.host,content:target,proxied:true,ttl:1})}
        catch{/* Never repeat a write after losing its response. */}
      }
      if(!matchesRecord(await lookup(),endpoint.host,target)||!equal(await read(),before)||!await listener())conflict();
      return {configured:true};
    }catch(error){
      // If the route might still exist, leave its authenticated listener bound. Never delete
      // DNS records or overwrite edits we cannot prove belong to this request.
      try{
        if(dnsAttempted&&(await lookup()).length!==0)incomplete();
        if(saved){
          const cfg=op.channels.getConfiguration(channel_id);
          if(cfg.public_url!==input.origin||cfg.wake_origin!==endpoint.origin||cfg.wake_port!==endpoint.port)incomplete();
          await op.channels.updateChannel(channel_id,{wake_origin:null,wake_port:null});
          await restart();
        }
      }catch{incomplete()}
      if(error instanceof UnionError)throw error;
      throw new UnionError('CF_LOCAL_SAVE_FAILED','Could not prepare this channel.');
    }
  });
}
