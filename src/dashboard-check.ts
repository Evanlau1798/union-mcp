import type { IncomingMessage, ServerResponse } from 'node:http';
import * as z from 'zod/v4';
import { sendJson, readJsonBody } from './dashboard-http.js';
import type { DashboardAuthManager, DashboardSession } from './dashboard-auth.js';
import type { TelemetryStore } from './telemetry-store.js';
import type { WorkStore } from './work-store.js';
import {egoIdentity} from './ego-provider.js';
import { connectorComputer, setupPort } from './connection-ports.js';
import {accessProbe} from './connection-diagnostics.js';
import type {DashboardChannelManager} from './dashboard-channels.js';
import { desktopClients, findEgo } from './dashboard-tunnels.js';
import { pairedTarget } from './work-connections.js';

const input=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('start'),channel_id:z.string().min(1).max(64),
    platform:z.enum(['chatgpt','muse','grok','gemini','other','desktop']),agent_id:z.string().min(1).max(128).optional()}),
  z.strictObject({action:z.literal('begin')}),
  z.strictObject({action:z.literal('computer')}),
  z.strictObject({action:z.literal('desktop')}),
  z.strictObject({action:z.literal('port'),mode:z.enum(['managed','external']),port:z.number().int().min(1024).max(65535).optional()}),
  z.strictObject({action:z.literal('browser'),id:z.uuid(),channel_id:z.string().min(1).max(64),expected_path:z.string().max(1024).optional()}),
  z.strictObject({action:z.literal('restart'),channel_id:z.string().min(1).max(64),created_at:z.number().int()}),
  z.strictObject({action:z.literal('diagnose'),channel_id:z.string().min(1).max(64)}),
  z.strictObject({action:z.literal('finish'),id:z.uuid()}),
  z.strictObject({action:z.literal('cancel'),id:z.uuid()}),
  z.strictObject({action:z.literal('status'),id:z.uuid()}),
]);

export async function serveConnectionCheck(req:IncomingMessage,res:ServerResponse,auth:DashboardAuthManager,
  session:DashboardSession,store:TelemetryStore,channels:DashboardChannelManager,
  change:<T>(work:()=>Promise<T>)=>Promise<T>,work?:WorkStore,local=true){
  const body=input.parse(await readJsonBody(req));
  if(!auth.isActive(session))return sendJson(res,401,{code:'UNAUTHORIZED'});
  if(body.action==='port'){
    if(!local)return sendJson(res,403,{code:'LOCAL_ONLY'});
    return sendJson(res,200,{port:await setupPort(store,body.mode==='managed',body.port)});
  }
  if(body.action==='computer')return local?sendJson(res,200,connectorComputer()):sendJson(res,403,{code:'LOCAL_ONLY'});
  if(body.action==='desktop')return local?sendJson(res,200,{apps:desktopClients()}):sendJson(res,403,{code:'LOCAL_ONLY'});
  if(body.action==='restart'){
    if(!local)return sendJson(res,403,{code:'LOCAL_ONLY'});
    const id=body.channel_id;
    const channel=store.getChannel(id);
    if(!channel?.managed||channel.paused||channel.created_at!==body.created_at||store.listActiveContexts(id).length||
       store.listActiveJobs(id).some(j=>['queued','running','unknown'].includes(j.status))||
       store.listInstances(false).some(i=>i.channel_id===id&&i.http_in_flight>0)||
       store.listRequests({channelId:id,status:'running',limit:1}).length)
      return sendJson(res,409,{code:'CHANNEL_BUSY'});
    await change(()=>channels.controlChannelServices(id,'restart'));
    return sendJson(res,200,{state:'restarted'});
  }
  if(body.action==='diagnose'){
    if(!local)return sendJson(res,403,{code:'LOCAL_ONLY'});
    const channel=store.getChannel(body.channel_id);
    if(!channel?.managed)return sendJson(res,404,{code:'CHANNEL_NOT_FOUND'});
    if(channel.kind==='stdio_openai_tunnel')return sendJson(res,200,{profile:await channels.checkProfile(channel)});
    const origin=channel.config.public_url;
    if(channel.kind!=='http_cloudflare'||typeof origin!=='string')return sendJson(res,400,{code:'INVALID_ARGUMENT'});
    const access=await accessProbe(origin);
    const current=store.getChannel(body.channel_id);
    if(!current?.managed||current.created_at!==channel.created_at||current.config.public_url!==origin)
      return sendJson(res,409,{code:'CHANNEL_CHANGED'});
    if(access==='exposed')store.setChannelPaused(channel.channel_id,true);
    return sendJson(res,200,{access});
  }
  const resolve=(actor:string,channel:string)=>{
    const record=store.getChannel(channel);
    const origin=record?.config.public_url;
    if(work&&record?.kind==='http_cloudflare'&&typeof origin==='string')return pairedTarget(work.db,actor,origin);
  };
  const owner=session.sessionId;
  if(body.action==='begin')return sendJson(res,200,{initial:store.checks.begin()});
  if(body.action==='start'){
    const target=body.agent_id?resolve(body.agent_id,body.channel_id):undefined;
    if(body.agent_id&&!target)return sendJson(res,403,{code:'WORK_AUTH'});
    return sendJson(res,200,store.checks.start(owner,body.channel_id,body.platform,target));
  }
  if(body.action==='cancel'){
    store.checks.cancel(owner,body.id);
    return sendJson(res,200,{state:'cancelled'});
  }
  const result=store.checks.status(owner,body.id,resolve);
  if(body.action==='browser'){
    const id=body.channel_id;
    if(!local||result?.state!=='verified'||result.channel_id!==id||
      !store.getChannel(id)?.managed)return sendJson(res,403,{code:'LOCAL_ONLY'});
    const config=channels.getConfiguration(id);
    const providers=config.providers as Record<string,string>|undefined;
    const {ego}=findEgo();
    if(!ego||(body.expected_path!==undefined&&body.expected_path!==ego)||config.history_choice_required||providers?.ego_browser_executable||config.requires_restart)
      return sendJson(res,409,{code:'BROWSER_NOT_READY'});
    egoIdentity({executable:ego});
    const channel=await change(async()=>{
      if(!auth.isActive(session)||!store.checks.consumeBrowser(owner,body.id,id,body.expected_path===ego))return;
      return channels.updateChannel(id,{providers:{...providers,ego_browser_executable:ego}});
    });
    if(!channel)return sendJson(res,403,{code:'BROWSER_OFFER_EXPIRED'});
    return sendJson(res,200,{state:'saved',restart:!!channel.config.requires_restart});
  }
  if(body.action==='finish'){
    const initial=result?.state==='verified'&&!!result.channel_id&&store.checks.finish(owner,body.id);
    const id=result?.state==='verified'?result.channel_id:undefined;
    const eligible=!!id&&!!store.getChannel(id)?.managed&&local&&store.checks.offerBrowser(owner,body.id,id);
    const config=eligible ? channels.getConfiguration(id!) : undefined;
    const configured=Boolean((config?.providers as Record<string,string>|undefined)?.ego_browser_executable);
    return sendJson(res,200,{initial,local,browser_eligible:eligible&&!configured,ego_configured:configured,
      ...(eligible&&{ego_status:findEgo().ego_status})});
  }
  sendJson(res,result?200:404,result??{code:'CHECK_NOT_FOUND'});
}
