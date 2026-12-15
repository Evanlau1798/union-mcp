import type { IncomingMessage, ServerResponse } from 'node:http';
import * as z from 'zod/v4';
import { sendJson, readJsonBody, baseSecurityHeaders } from './dashboard-http.js';
import type { WorkStore } from './work-store.js';

export async function serveWork(work:WorkStore, pathname:string, req:IncomingMessage, res:ServerResponse) {
  const method=req.method;
  if (pathname === '/api/work' && (method==='GET'||method==='POST')){
    const input=method==='GET'?{action:'snapshot'}:z.record(z.string(),z.unknown()).parse(await readJsonBody(req,3*1024*1024));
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
