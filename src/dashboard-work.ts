import type { IncomingMessage, ServerResponse } from 'node:http';
import * as z from 'zod/v4';
import { sendJson, readJsonBody, baseSecurityHeaders } from './dashboard-http.js';
import type { WorkStore } from './work-store.js';
import { activeRoot, changeProject, projects } from './work-projects.js';
import { projectDiff, projectFiles } from './work-projects-diff.js';
import { workModelAvailability } from './work-runtime.js';

export async function serveWork(work:WorkStore, url:URL, req:IncomingMessage, res:ServerResponse,
  local:boolean, confirmPassword:(body:unknown)=>boolean) {
  const {pathname}=url;
  const method=req.method;
  if(pathname==='/api/work/models' && method==='GET'){
    sendJson(res,200,await workModelAvailability());
    return true;
  }
  if(pathname==='/api/work/projects' && (method==='GET'||method==='POST')){
    if(method==='POST'){
      if(!local){sendJson(res,403,{code:'LOCAL_ONLY'});return true}
      const body=await readJsonBody(req);
      if(!confirmPassword(body))return true;
      if(!changeProject(work.db,body)){sendJson(res,400,{code:'INVALID_PROJECT'});return true}
    }
    sendJson(res,200,{projects:projects(work.db),local});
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
    if(input.access!==undefined && (input.action!=='develop'||(input.access!=='project'&&input.access!=='full'))){
      sendJson(res,400,{code:'INVALID_ACCESS'});return true;
    }
    if(input.access==='full'){
      if(!local){sendJson(res,403,{code:'LOCAL_ONLY'});return true}
      if(!confirmPassword(input))return true;
    }
    delete input.password;
    if(!local && (input.action==='steer'||input.action==='queue_steer') && work.steersFull(input)){
      sendJson(res,403,{code:'LOCAL_ONLY'});return true;
    }
    const controller=new AbortController();
    res.once('close',()=>controller.abort());
    const result=await work.call('user',input,controller.signal);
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
