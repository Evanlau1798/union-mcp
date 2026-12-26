import {timingReport} from './work-timing.js';
import {changeConnection,connections,issueClaim} from './work-connections.js';
import {workSource} from './work-wake.js';
import {serveAttachments} from './work-attachments.js';
import {preferences} from './work-sharing.js';
import {directReceivers,roomReceivers,workSettings} from './dashboard-work-settings.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import * as z from 'zod/v4';
import { sendJson, readJsonBody, baseSecurityHeaders } from './dashboard-http.js';
import type { WorkStore } from './work-store.js';
import {directories} from './work-directories.js';
import { activeRoot, changeProject, homeDirectory,identify,projectCatalog,projectRoot } from './work-projects.js';
import { projectDiff, projectFiles } from './work-projects-diff.js';
import { workModelAvailability } from './work-runtime.js';

export async function serveWork(work:WorkStore, url:URL, req:IncomingMessage, res:ServerResponse,
  local:boolean, confirmPassword:(body:unknown)=>boolean,available?:()=>boolean,external=true) {
  const {pathname}=url;
  const method=req.method;
  if(!local&&method!=='GET'&&['preferences','events','attachment-policy','connections'].some(k=>pathname==='/api/work/'+k)){
    sendJson(res,403,{code:'LOCAL_ONLY'});return true;
  }
  if(pathname.startsWith('/api/work/automations')){
    const {serveAutomations}=await import('./scheduler/http.js');
    return serveAutomations(work.db,url,req,res,local,available,confirmPassword,external);
  }
  if(pathname==='/api/work/connections'&&(method==='GET'||method==='POST')){
    const input=method==='POST'?z.record(z.string(),z.unknown()).parse(await readJsonBody(req)):undefined;
    for (const field of ['agent_id','origin']) {
      const values=url.searchParams.getAll(field);
      if(values.length>1 || values.length && input?.[field]!==undefined && input[field]!==values[0]){
        sendJson(res,400,{code:'WORK_INVALID'});return true;
      }
    }
    const agent=input?.agent_id??url.searchParams.get('agent_id');
    const selected=input?.origin??url.searchParams.get('origin');
    const source=local?workSource(work.db,typeof agent==='string'?agent:undefined,
      selected===null?undefined:typeof selected==='string'?selected:''):undefined;
    const origin=source?.origin;
    const issuing=input?.action==='issue_claim';
    const claim_code=issuing&&origin&&typeof agent==='string'&&typeof input?.url==='string'?
      issueClaim(work.db,origin,agent,input.url):undefined;
    if(input&&(!origin||selected!==null&&selected!==origin||!(issuing?claim_code:changeConnection(work.db,origin,input)))){
      sendJson(res,400,{code:'WORK_INVALID'});return true;
    }
    sendJson(res,200,{local,origin,claim_code,restart_required:source?.restart_required,connections:origin?connections(work.db):[]});
    return true;
  }
  if(pathname==='/api/work/models' && method==='GET'){
    sendJson(res,200,await workModelAvailability());
    return true;
  }
  if(pathname==='/api/work/events'&&method==='GET'&&url.searchParams.getAll('summary').includes('timing')){
    const ids=url.searchParams.getAll('agent_id');
    if(!local)sendJson(res,403,{code:'LOCAL_ONLY'});
    else if(ids.length!==1||!ids[0]||url.searchParams.size!==2)sendJson(res,400,{code:'WORK_INVALID'});
    else{
      const result=timingReport(work.db,ids[0]);
      if(result)sendJson(res,200,result);
      else sendJson(res,404,{code:'NOT_FOUND'});
    }
    return true;
  }
  if(await serveAttachments(work.db,url,req,res,confirmPassword,local))return true;
  if(pathname==='/api/work/events' && method==='GET' && url.searchParams.has('room_id')){
    const room_id=url.searchParams.get('room_id')!;
    const receivers=roomReceivers(work,room_id);
    if(receivers)sendJson(res,200,{room_id,receivers});
    else sendJson(res,404,{code:'NOT_FOUND'});
    return true;
  }
  if(pathname==='/api/work/events' && method==='GET' && url.searchParams.get('summary')==='attention'){
    const receivers=directReceivers(work);
    const issues=work.db.prepare('SELECT id,name FROM agents ORDER BY name,id').all().flatMap(({id,name})=>{
      const state=receivers[String(id)];
      return ['unpaired','unavailable','offline','inactive'].includes(state)?[{id,name,state}]:[];
    });
    const approvals=Number(work.db.prepare('SELECT count(*) AS n FROM approvals').get()?.n);
    sendJson(res,200,{approvals,issues});
    return true;
  }
  if(pathname==='/api/work/events' && method==='GET' && url.searchParams.get('summary')==='dm'){
    sendJson(res,200,{receivers:directReceivers(work)});
    return true;
  }
  if(await workSettings(work,pathname,req,res,local,confirmPassword,url.searchParams.get("agent_id")??undefined))return true;
  async function browse(path:unknown){
    const data=await directories(path);
    sendJson(res,data?200:400,data??{code:'INVALID_PROJECT'});
    return true;
  }
  if(pathname==='/api/work/directories' && method==='GET'){
    return browse(url.searchParams.get('path'));
  }
  if(pathname==='/api/work/projects' && (method==='GET'||method==='POST')){
    let root:string|undefined;
    if(method==='POST'){
      const body=z.record(z.string(),z.unknown()).parse(await readJsonBody(req));
      if(body.action==='browse')return browse(body.path);
      if(!changeProject(work.db,body)){sendJson(res,400,{code:'INVALID_PROJECT'});return true}
      if(body.action==='register')root=identify(String(body.root).trim())?.root;
    }
    const catalog=projectCatalog(work.db,local);
    sendJson(res,200,{...catalog,default_access:local?preferences(work.db).default_access:'project',project:catalog.projects.find(p=>p.root===root)});
    return true;
  }
  const diff=/^\/api\/work\/projects\/([\da-f-]{36})\/(diff|files)$/.exec(pathname);
  if(diff && method==='GET'){
    const lookup=()=>activeRoot(work.db,diff[1]);
    const root=lookup();
    const result=root && (diff[2]==='files'?await projectFiles(root,url.searchParams.get('q')??''):await projectDiff(work.db,root,url.searchParams.get('path'),url.searchParams.get('task')));
    if(!result||lookup()!==root)sendJson(res,404,{code:'DIFF_UNAVAILABLE'});
    else sendJson(res,200,result);
    return true;
  }
  if (pathname === '/api/work' && (method==='GET'||method==='POST')){
    const input:Record<string,unknown>=method==='GET'?{action:'snapshot'}:z.record(z.string(),z.unknown()).parse(await readJsonBody(req,3*1024*1024));
    if(typeof input.action==='string')input.action=input.action.trim();
    // Recheck after reading the body. Maintenance may have started during upload.
    if(!['snapshot','get','wait','image','read_chat','read_attachment','list_shares','stop'].includes(String(input.action))&&available?.()===false){
      sendJson(res,409,{code:'UPDATE_BUSY'});return true;
    }
    if(input.action==='pair'){
      const origin=input.origin;
      if(origin!==undefined){
        if(!local){sendJson(res,403,{code:'LOCAL_ONLY'});return true}
        if(input.task_id!==undefined||typeof origin!=='string'||workSource(work.db,undefined,origin).origin!==origin){
          sendJson(res,400,{code:'WORK_INVALID'});return true;
        }
      }else if(input.platform!==undefined&&input.platform!=='Work client'){
        sendJson(res,400,{code:'WORK_INVALID'});return true;
      }
    }
    if(input.access!==undefined && (input.action!=='develop'||(input.access!=='project'&&input.access!=='full'))){
      sendJson(res,400,{code:'INVALID_ACCESS'});return true;
    }
    const home=input.action==='develop'&&!input.session_id&&typeof input.cwd==='string'&&input.cwd===homeDirectory()&&!projectRoot(work.db,input.cwd);
    if(input.action==='develop' && input.access===undefined){
      const session=input.session_id?work.db.prepare('SELECT coalesce(p.access,a.access) access FROM dev_sessions s LEFT JOIN dev_selected_access p ON p.session=s.id JOIN dev_access a ON a.task=s.task_id WHERE s.id=?').get(String(input.session_id)):undefined;
      input.access=local?(session?session.access:preferences(work.db).default_access):'project';
    }
    if(input.access==='full'&&!local){sendJson(res,403,{code:'LOCAL_ONLY'});return true}
    delete input.password;
    if(!local && (input.action==='steer'||input.action==='queue_steer') && work.steersFull(input)){
      sendJson(res,403,{code:'LOCAL_ONLY'});return true;
    }
    const controller=new AbortController();
    res.once('close',()=>controller.abort());
    const result=await work.call('user',input,controller.signal,home);
    sendJson(res,200,result);
    return true;
  }
  const workImage=/^\/api\/work\/images\/([\da-f-]{36})$/.exec(pathname);
  if(workImage && method==='GET'){
    const image=await work.image('user',workImage[1]);
    if(!image){sendJson(res,404,{code:'IMAGE_UNAVAILABLE'});return true}
    res.writeHead(200,{...baseSecurityHeaders(),'Content-Type':image.mime,'Cache-Control':'no-store'});
    res.end(image.data);return true;
  }
  return false;
}
