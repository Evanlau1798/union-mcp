import type {IncomingMessage,ServerResponse} from 'node:http';
import type {DatabaseSync} from 'node:sqlite';
import {ZodError} from 'zod/v4';
import {readJsonBody,sendJson} from '../dashboard-http.js';
import {ClockError,previewCalendar} from './calendar.js';
import {changeRule,findRule,installScheduler,listRules,ScheduleError} from './store.js';

export async function serveAutomations(db:DatabaseSync,url:URL,req:IncomingMessage,res:ServerResponse,local:boolean,available?:()=>boolean){
  const match=/^\/api\/work\/automations(?:\/(preview|[0-9a-f-]{36})(?:\/(runs|actions))?)?$/.exec(url.pathname);
  if(!match)return false;
  const [,id,sub]=match;
  try{
    if(id==='preview'){
      if(req.method!=='POST'||sub)return false;
      const result=previewCalendar(await readJsonBody(req));
      sendJson(res,'code' in result?400:200,result);
      return true;
    }
    installScheduler(db);
    if(req.method==='GET'&&sub!=='actions'){
      sendJson(res,200,id&&!sub?findRule(db,id):listRules(db,url.searchParams,id));
    }else if(req.method==='POST'&&sub!=='runs'){
      const result=changeRule(db,id,!id?'create':sub?'action':'edit',await readJsonBody(req),local,available);
      sendJson(res,200,result);
    }else return false;
  }catch(e){
    if(e instanceof ScheduleError)sendJson(res,e.status,{code:e.code});
    else if(e instanceof ClockError)sendJson(res,400,{code:e.code,offsets:e.offsets});
    else if(e instanceof ZodError)sendJson(res,400,{code:'INVALID_RULE'});
    else throw e;
  }
  return true;
}
