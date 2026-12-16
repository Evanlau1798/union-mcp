import type { IncomingMessage, ServerResponse } from 'node:http';
import * as z from 'zod/v4';
import { sendJson, readJsonBody, baseSecurityHeaders } from './dashboard-http.js';
import type { WorkStore } from './work-store.js';
import {directories} from './work-directories.js';
import { activeRoot, changeProject, homeDirectory,identify,projectCatalog,projectRoot } from './work-projects.js';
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
  async function browse(path:unknown){
    const data=await directories(path);
    sendJson(res,data?200:400,data??{code:'INVALID_PROJECT'});
    return true;
  }
  if(pathname==='/api/work/directories' && method==='GET'){
    if(!local){sendJson(res,403,{code:'LOCAL_ONLY'});return true}
    return browse(url.searchParams.get('path'));
  }
  if(pathname==='/api/work/projects' && (method==='GET'||method==='POST')){
    let root:string|undefined;
    if(method==='POST'){
      const body=z.record(z.string(),z.unknown()).parse(await readJsonBody(req));
      if(!confirmPassword(body))return true;
      if(body.action==='browse')return browse(body.path);
      if(!changeProject(work.db,body)){sendJson(res,400,{code:'INVALID_PROJECT'});return true}
      if(body.action==='register')root=identify(String(body.root).trim())?.root;
    }
    const catalog=projectCatalog(work.db,local);
    sendJson(res,200,{...catalog,project:catalog.projects.find(p=>p.root===root)});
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
    const home=input.action==='develop'&&!input.session_id&&typeof input.cwd==='string'&&input.cwd===homeDirectory()&&!projectRoot(work.db,input.cwd);
    if(home||input.access==='full'){
      if(input.access==='full'&&!local){sendJson(res,403,{code:'LOCAL_ONLY'});return true}
      if(!confirmPassword(input))return true;
    }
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
