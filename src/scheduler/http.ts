import {coordinating} from './wake.js';
import {controlState,updateControl} from './control.js';
import {listSources,setSourceEnabled} from './events.js';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {DatabaseSync} from 'node:sqlite';
import * as z from 'zod/v4';
import {ZodError} from 'zod/v4';
import {readJsonBody,sendJson} from '../dashboard-http.js';
import {ClockError,previewCalendar} from './calendar.js';
import {changeRule,findRule,installScheduler,listRules,ScheduleError} from './store.js';

import {privateDestinations} from './private.js';

const sourceToggle=z.strictObject({source:z.string().min(1).max(64),enabled:z.boolean(),operation_id:z.uuid()});

// Trusted LAN clients can pause an existing schedule and check its progress.
// Titles may be derived from private text, even before the first delivery.
function lanView(payload:Record<string,unknown>):Record<string,unknown>{
  const {run_title,run_destination,target,steps,agent_grant,condition_state,room_id,message_id,reply_id,occurrence_key,...view}=payload;
  if(target||view.private_title||(steps&&'trigger' in view)){view.private_target=true;view.title=''}
  if(view.trigger&&typeof view.trigger==='object'){
    const t=view.trigger as {type?:string;source?:string};
    if(t.type==='event'||t.type==='condition')view.trigger={type:t.type,source:t.source};
  }
  for(const key of ['rules','runs'])if(Array.isArray(view[key]))view[key]=view[key].map(lanView);
  for(const key of ['last','run'])if(view[key])view[key]=lanView(view[key] as Record<string,unknown>);
  return view;
}

export async function serveAutomations(db:DatabaseSync,url:URL,req:IncomingMessage,res:ServerResponse,local:boolean,available?:()=>boolean,confirm?:(body:unknown)=>boolean,external=true){
  const match=/^\/api\/work\/automations(?:\/(preview|control|sources|[0-9a-f-]{36})(?:\/(runs|actions))?)?$/.exec(url.pathname);
  if(!match)return false;
  const [,id,sub]=match;
  const respond=(value:Record<string,unknown>)=>sendJson(res,200,local?value:lanView(value));
  try{
    if(id==='preview'){
      if(req.method!=='POST'||sub)return false;
      const result=previewCalendar(await readJsonBody(req));
      sendJson(res,'code' in result?400:200,result);
      return true;
    }
    installScheduler(db);
    if(id==='sources'){
      if(sub||req.method!=='POST')return false;
      if(!local)throw new ScheduleError(403,'LOCAL_ONLY');
      const input=sourceToggle.parse(await readJsonBody(req));
      sendJson(res,200,setSourceEnabled(db,input.source,input.enabled,local,available,input.operation_id,external));
      return true;
    }
    if(id==='control'){
      if(sub)return false;
      if(req.method==='GET'){
        const allowed=local&&external&&coordinating();
        sendJson(res,200,{...controlState(db),local,isolated:!external,external:allowed,
          destinations:allowed?privateDestinations(db):[],sources:local?listSources(db,external):[]});
      }
      else if(req.method==='POST')sendJson(res,200,updateControl(db,await readJsonBody(req),local,available));
      else return false;
      return true;
    }
    if(req.method==='GET'&&sub!=='actions'){
      respond(id&&!sub?findRule(db,id):listRules(db,url.searchParams,id));
    }else if(req.method==='POST'&&sub!=='runs'){
      const body=await readJsonBody(req);
      if(!external&&body&&typeof body==='object'&&('target' in body||'steps' in body||
        ('trigger' in body&&body.trigger&&typeof body.trigger==='object'&&(body.trigger as {source?:string}).source==='github.issues')||
        id&&(!('action' in body)||!['cancel','delete','pause','ack'].includes(String(body.action)))&&
        (db.prepare('SELECT 1 FROM automation_targets WHERE rule_id=?').get(id)||
          db.prepare('SELECT 1 FROM automation_rule_steps WHERE rule_id=? LIMIT 1').get(id)||
          db.prepare("SELECT 1 FROM automation_rules WHERE id=? AND json_extract(trigger,'$.source')='github.issues'").get(id))))
        throw new ScheduleError(403,'LOCAL_REMINDERS_ONLY');
      let confirmed=false;
      const opId=body&&typeof body==='object'&&'operation_id' in body&&typeof body.operation_id==='string'?body.operation_id:undefined;
      const replayed=opId&&db.prepare('SELECT 1 FROM automation_replays WHERE op=?').get(opId);
      if(local&&sub==='actions'&&id&&!replayed&&body&&typeof body==='object'&&'action' in body&&body.action==='enable'){
        const perms='permissions' in body&&Array.isArray(body.permissions)?body.permissions:undefined;
        const grants=perms!==undefined&&(perms.length>0||!db.prepare('SELECT 1 FROM automation_agent_grants WHERE rule_id=? AND revoked IS NULL').get(id));
        if(grants||db.prepare('SELECT 1 FROM automation_targets WHERE rule_id=? AND approved IS NULL').get(id)||
          db.prepare('SELECT 1 FROM automation_rule_steps WHERE rule_id=? AND (approved IS NULL OR revoked IS NOT NULL) LIMIT 1').get(id)||
          ('password' in body&&body.password!==undefined)){
          if(!confirm?.(body)){
            if(!res.headersSent)sendJson(res,403,{code:'CONFIRM_TARGET'});
            return true;
          }
          confirmed=true;
        }
      }
      if(body&&typeof body==='object'&&'password' in body)delete body.password;
      const result=changeRule(db,id,!id?'create':sub?'action':'edit',body,local,available,confirmed);
      respond(result);
    }else return false;
  }catch(e){
    if(e instanceof ScheduleError)sendJson(res,e.status,{code:e.code});
    else if(e instanceof ClockError)sendJson(res,400,{code:e.code,offsets:e.offsets});
    else if(e instanceof ZodError)sendJson(res,400,{code:'INVALID_RULE'});
    else throw e;
  }
  return true;
}
