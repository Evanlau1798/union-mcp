import type {IncomingMessage,ServerResponse} from 'node:http';
import {randomUUID} from 'node:crypto';
import {readJsonBody,sendJson} from './dashboard-http.js';
import {check,str,num,type Row} from './work-data.js';
import type {WorkStore} from './work-store.js';
import {preferences} from './work-sharing.js';
import {activeEvents,issueEventTicket,revokeEventTickets} from './work-events.js';

const events=['work.mentioned','work.direct_message','work.task_assigned','work.steer','work.message_created','work.task_completed'];

export async function workSettings(store:WorkStore,path:string,req:IncomingMessage,res:ServerResponse,local:boolean,confirm:(b:unknown)=>boolean){
  const db=store.db;
  if(path==='/api/work/preferences'&&['GET','PUT'].includes(req.method!)){
    if(req.method==='PUT'){
      const input=await readJsonBody(req) as Row;
      if(!confirm(input))return true;
      const mode=input.default_access,n=num(input.max_chain,100);
      check((mode==='project'||mode==='full')&&n>0);
      db.prepare('UPDATE work_preferences SET default_access=?,max_chain=? WHERE id=1').run(mode,n);
      db.exec('UPDATE config SET rev=rev+1');
    }
    sendJson(res,200,{...preferences(db),local});
    return true;
  }
  if(path!=='/api/work/events')return false;
  const archived=db.prepare('SELECT archived FROM rooms WHERE dm=?');
  const dmArchived=(actor:string)=>!!archived.get(['user',actor].sort().join(':'))?.archived;
  let ticket={};
  if(req.method==='POST'){
    const i=await readJsonBody(req) as Row;
    const actor=str(i.agent_id);
    check(db.prepare("SELECT 1 FROM agents WHERE id=? AND id!='codex' AND NOT archived AND scope IS NULL").get(actor));
    if(i.action==='test'){
      const user=(action:string,p:Row)=>store.call('user',{action,operation_id:randomUUID(),...p});
      if(dmArchived(actor)){sendJson(res,400,{code:'DM_ARCHIVED'});return true}
      check(activeEvents(db,actor).includes(events[1]),'No active direct message subscription.');
      const {room_id}=await user('room',{peer_id:actor});
      check(activeEvents(db,actor,String(room_id)).includes(events[1]));
      await user('send',{room_id,text:'Union MCP · Wake test'});
    }else{
      check(i.action==='subscribe'&&Array.isArray(i.events)&&i.events.every(e=>events.includes(e)));
      if(!i.events.length)revokeEventTickets(db,actor);
      else ticket=issueEventTicket(db,actor);
      db.prepare('INSERT OR REPLACE INTO work_event_preferences(actor,events) VALUES(?,?)').run(actor,JSON.stringify(i.events));
    }
  }else if(req.method!=='GET')return false;
  const subscriptions=db.prepare('SELECT actor,events FROM work_event_preferences').all().map(r=>{
    const agent_id=String(r.actor),active_events=activeEvents(db,agent_id);
    return {agent_id,dm_archived:dmArchived(agent_id),events:JSON.parse(String(r.events)),active:!!active_events.length,active_events};
  });
  sendJson(res,200,{events,subscriptions,local,...ticket});
  return true;
}
