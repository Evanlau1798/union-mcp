import {armBoost,boostId,boostKinds,isDots} from './dots-boost.js';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readJsonBody,sendJson} from './dashboard-http.js';
import {check,str,num,type Row} from './work-data.js';
import type {WorkStore} from './work-store.js';
import {preferences} from './work-sharing.js';
import {activeEvents,issueEventTicket,revokeEventTickets} from './work-events.js';
import {activeAgent,allowsTicket,eligible,eventMonitor,install,names as events} from './work-events-monitor.js';
import {mute,wakeAllowed} from './work-recovery.js';
import {remindWake,changeDevice,changeWake,readyWake,wakeState,wakeTestEnabled,workSource} from './work-wake.js';

// Chat needs only the current recipients. Never load the full delivery history,
// pairing URLs or private listener instructions just to render the chat header.
export function roomReceivers({db}:WorkStore,room:string){
  const record=db.prepare("SELECT kind FROM rooms WHERE id=? AND kind IN ('dm','group') AND NOT archived").get(room);
  if(!record)return;
  install(db);
  const now=Date.now();
  const event=record.kind==='dm'?'work.direct_message':'work.mentioned';
  const members=db.prepare(`SELECT a.id,a.last_seen,w.until,c.paired_at,
    (c.id IS NOT NULL OR NOT ${allowsTicket}) channel_bound,
    EXISTS(SELECT 1 FROM work_silent WHERE actor=a.id AND room='') paused,
    EXISTS(SELECT 1 FROM work_silent WHERE actor=a.id AND room=m.room) muted
    FROM members m JOIN agents a ON a.id=m.actor LEFT JOIN work_waiting w ON w.actor=a.id
      AND NOT EXISTS(SELECT 1 FROM work_chat_waits s WHERE s.actor=w.actor AND s.owner=w.owner AND s.room IS NOT m.room)
    LEFT JOIN work_connections c ON c.actor=a.id
    WHERE m.room=? AND ${activeAgent}`).all(room);
  return Object.fromEntries(members.map(row=>{
    const id=String(row.id);
    if(row.channel_bound&&!row.paired_at)return [id,'unpaired'];
    const {paired,wake}=wakeState(db,id);
    if(row.channel_bound&&!paired)return [id,'unavailable'];
    if(row.paused||row.muted)return [id,row.paused?'paused':'muted'];
    if(Number(row.until)>now)return [id,'waiting'];
    if(activeEvents(db,id,room).includes(event))return [id,'subscribed'];
    if(wake?.connected && wake.events.includes(event))return [id,'subscribed'];
    return [id,paired||row.last_seen?'unconfirmed':'unpaired'];
  }));
}

// The welcome screen needs one short label per Bot, even before the first DM.
// A subscription limited to another room never counts as private delivery here.
export function directReceivers({db}:WorkStore) {
  install(db);
  const now=Date.now();
  const subscriptions=new Map<string,Set<string|null>>();
  for(const row of db.prepare(`SELECT s.actor,s.room ${eligible} AND s.kind='work.direct_message'`).all(now)){
    const key=String(row.actor);
    const rooms=subscriptions.get(key)??new Set<string|null>();
    rooms.add(row.room===null?null:String(row.room));
    subscriptions.set(key,rooms);
  }
  const bots=db.prepare(`SELECT a.id,c.paired_at,r.id dm,w.until,
    EXISTS(SELECT 1 FROM work_silent z WHERE z.actor=a.id AND z.room IN ('',r.id)) paused
    FROM agents a LEFT JOIN work_connections c ON c.actor=a.id
    LEFT JOIN rooms r ON r.dm=CASE WHEN a.id<'user' THEN a.id||':user' ELSE 'user:'||a.id END
    LEFT JOIN work_waiting w ON w.actor=a.id
      AND NOT EXISTS(SELECT 1 FROM work_chat_waits s WHERE s.actor=w.actor AND s.owner=w.owner AND s.room IS NOT r.id)
    WHERE ${activeAgent} AND (a.platform<>'Work client' OR c.id IS NOT NULL
      OR EXISTS(SELECT 1 FROM work_channel_only ch WHERE ch.actor=a.id))`).all();
  return Object.fromEntries(bots.map(row=>{
    const actor=String(row.id);
    if(!row.paired_at)return [actor,'unpaired'];
    const {paired,wake,device}=wakeState(db,actor);
    if(!paired)return [actor,'unavailable'];
    if(row.paused)return [actor,'paused'];
    if(Number(row.until)>now)return [actor,'waiting'];
    const links=subscriptions.get(actor);
    if(links?.has(null)||links?.has(String(row.dm))||wake?.connected&&wake.events.includes('work.direct_message'))return [actor,'subscribed'];
    if(device&&'paired_at' in device&&!device.connected)return [actor,'offline'];
    return [actor,'inactive'];
  }));
}

// This preference cannot start a listener, grant a device or change an existing subscription.
export function awayChoice(db:WorkStore["db"],actor:string){
  const link=db.prepare(`SELECT c.id,i.generation,a.platform,x.selected,x.revision FROM work_connections c
    JOIN agents a ON a.id=c.actor LEFT JOIN work_identity i ON c.id=i.id
    LEFT JOIN work_away_choice x ON x.actor=a.id
    WHERE c.actor=? AND NOT a.archived AND c.paired_at IS NOT NULL`).get(actor);
  if(!link||!/^muse(\.ai)?$/i.test(String(link.platform).trim()))return;
  return {selected:!!link.selected,revision:createHash('sha256')
    .update(JSON.stringify([actor,link.id,link.generation,link.revision])).digest('hex')};
}

export async function workSettings(store:WorkStore,path:string,req:IncomingMessage,res:ServerResponse,local:boolean,confirm:(b:unknown)=>boolean,selected?:string){
  const db=store.db;
  if(path==='/api/work/preferences'&&['GET','PUT'].includes(req.method!)){
    if(req.method==='PUT'){
      const input=await readJsonBody(req) as Row;
      if(!confirm(input))return true;
      const mode=input.default_access,n=num(input.max_chain);
      check(mode==='project'||mode==='full');
      check(n===0 ? input.confirm_unlimited===true : [1,3,5,10,20,50].includes(n));
      db.exec('BEGIN IMMEDIATE');
      try{
        // Older groups have no explicit row. Snapshot their old default before changing it.
        db.prepare(`INSERT OR IGNORE INTO group_limits SELECT rooms.id,max_chain FROM rooms,work_preferences
          WHERE kind='group' AND work_preferences.id=1 AND max_chain<>?`).run(n);
        db.prepare('UPDATE work_preferences SET default_access=?,max_chain=? WHERE id=1').run(mode,n);
        db.exec('UPDATE config SET rev=rev+1; COMMIT');
      }catch(error){db.exec('ROLLBACK');throw error}
    }
    sendJson(res,200,{...preferences(db),local});
    return true;
  }
  if(path==='/api/work/away'&&req.method==='POST'){
    const input=await readJsonBody(req) as Row;
    check(input&&typeof input.selected==='boolean'&&Object.keys(input).length===3);
    const actor=str(input.agent_id);
    db.exec('BEGIN IMMEDIATE');
    try{
      const current=awayChoice(db,actor);
      if(!current||current.revision!==input.revision){
        sendJson(res,409,{code:'STALE_INBOX'});return true;
      }
      db.prepare(`INSERT INTO work_away_choice VALUES(?,?,1) ON CONFLICT(actor)
        DO UPDATE SET selected=excluded.selected,revision=revision+1`).run(actor,Number(input.selected));
      db.exec('UPDATE config SET rev=rev+1; COMMIT');
      sendJson(res,200,awayChoice(db,actor));return true;
    }finally{if(db.isTransaction)db.exec('ROLLBACK')}
  }
  if(path!=='/api/work/events')return false;
  install(db);
  const dm=db.prepare('SELECT id,archived FROM rooms WHERE dm=?');
  const direct=(actor:string)=>dm.get(['user',actor].sort().join(':'));
  let ticket={};
  const i=req.method==='POST'?await readJsonBody(req) as Row:undefined;
  const target=i?str(i.agent_id):selected;
  const listener=local?await readyWake(db,target):undefined;
  const remindable=`WHERE actor=? AND msg=? AND manual=0 AND notified AND EXISTS (
    SELECT 1 FROM work_event_links s WHERE s.actor=q.actor AND s.kind=q.kind AND s.expires>?
      AND s.owner=q.owner AND s.ticket LIKE 'auto:%' AND (s.room IS NULL OR s.room=q.room)
      AND s.lease IS NULL)`;
  if(i){
    const actor=str(i.agent_id);
    check(db.prepare(`SELECT 1 FROM agents a WHERE a.id=? AND ${activeAgent}`).get(actor));
    if(i.action==='pause'||i.action==='mute_room'){
      check(local);
      const room=i.action==='pause'?'':str(i.room_id);
      const silent=room?i.muted:i.paused;
      check(typeof silent==='boolean');
      if(room)check(db.prepare("SELECT 1 FROM rooms r JOIN members b ON b.room=r.id WHERE r.id=? AND r.kind='group' AND b.actor=? AND NOT r.archived").get(room,actor));
      mute(db,actor,room,silent);
    }else if(i.action==='remind'){
      const msg=num(i.message_id),now=Date.now();
      check(local&&wakeAllowed(db,actor,msg,now));
      const pushed=db.prepare(`UPDATE work_recovery AS q SET manual=1,due=? ${remindable}`).run(now,actor,msg,now);
      check(pushed.changes||(listener&&remindWake(db,actor,msg)));
    }else if(i.action==='pair_device'||i.action==='revoke_device'){
      check(local);
      ticket=changeDevice(db,actor,i.action==='pair_device',listener);
      if(i.action==='revoke_device')db.prepare('UPDATE work_away_choice SET selected=0,revision=revision+1 WHERE actor=?').run(actor);
    }else if(i.action==='stop_boost'){
      check(local&&boostId(i.boost_id)&&db.prepare('DELETE FROM work_wake WHERE actor=? AND subscription=?')
        .run(actor,str(i.boost_id)).changes===1);
    }else if(i.action==='boost'){
      check(local&&listener?.boost);
      ticket=armBoost(db,actor,listener);
    }else if(i.action==='arm'||i.action==='disarm'){
      check(local);
      ticket=changeWake(db,actor,i.action==='arm',listener);
    }else if(i.action==='test'&&i.room_id!==undefined){
      check(local);
      const room=str(i.room_id);
      check(db.prepare("SELECT 1 FROM rooms r JOIN members b ON b.room=r.id WHERE r.id=? AND r.kind='group' AND b.actor=? AND NOT r.archived").get(room,actor));
      check(!db.prepare("SELECT 1 FROM work_silent WHERE actor=? AND room IN ('',?)").get(actor,room));
      const wake=wakeState(db,actor).wake;
      check(activeEvents(db,actor,room).includes(events[0])||(listener&&wake?.connected&&wake.events.includes(events[0])));
      store.sendWakeTest(actor,room,'Union MCP · Wake test. Reply to this message within 120 seconds with only this code: '+randomBytes(6).toString('hex'));
    }else if(i.action==='test'){
      check(!db.prepare("SELECT 1 FROM work_silent WHERE actor=? AND room=''").get(actor));
      const user=(action:string,p:Row)=>store.call('user',{action,operation_id:randomUUID(),...p});
      if(direct(actor)?.archived){sendJson(res,400,{code:'DM_ARCHIVED'});return true}
      const push=listener&&wakeTestEnabled(db,actor);
      check(push||activeEvents(db,actor).includes(events[1]),'No active direct message subscription.');
      const {room_id}=await user('room',{peer_id:actor});
      check(push||activeEvents(db,actor,String(room_id)).includes(events[1]));
      const code=randomBytes(6).toString('hex');
      const text='Union MCP · Wake test. Reply to this message within 120 seconds with only this code: '+code;
      store.sendWakeTest(actor,String(room_id),text);
    }else{
      check(i.action==='subscribe'&&Array.isArray(i.events)&&i.events.length<=events.length&&i.events.every(e=>events.includes(e)));
      const selected=[...new Set(i.events)];
      db.exec('BEGIN IMMEDIATE');
      try{
        if(!selected.length)revokeEventTickets(db,actor);
        else if(i.manual!==false)ticket=issueEventTicket(db,actor,selected);
        db.prepare('INSERT OR REPLACE INTO work_event_preferences(actor,events) VALUES(?,?)').run(actor,JSON.stringify(selected));
        db.exec('COMMIT');
      }finally{if(db.isTransaction)db.exec('ROLLBACK')}
    }
  }else if(req.method!=='GET')return false;
  const source=workSource(db,target);
  const subscriptions=db.prepare(`SELECT a.id,a.name,a.platform,p.events,w.until waiting_until,
    ${allowsTicket} manual_ticket,
    rd.last_read_at,rd.last_retrieved_at
    FROM agents a LEFT JOIN work_event_preferences p ON p.actor=a.id
    LEFT JOIN (SELECT actor,max(read_at) last_read_at,max(retrieved_at) last_retrieved_at
      FROM work_reads GROUP BY actor) rd ON rd.actor=a.id
    LEFT JOIN work_waiting w ON w.actor=a.id AND w.until>?
    WHERE ${activeAgent}`).all(Date.now()).map(r=>{
    const agent_id=String(r.id),active_events=activeEvents(db,agent_id),room=direct(agent_id);
    const route=workSource(db,agent_id);
    const state=wakeState(db,agent_id,route);
    const available=listener&&route.wake?.publicUrl===listener.publicUrl;
    const can_test=!room?.archived&&active_events.includes(events[1])&&
      (room?activeEvents(db,agent_id,String(room.id)).includes(events[1]):
        !!db.prepare('SELECT 1 FROM work_event_links WHERE actor=? AND kind=? AND id IS NOT NULL AND room IS NULL AND expires>?')
          .get(agent_id,events[1],Date.now()));
    const history=eventMonitor(db,agent_id);
    const logs=history.logs.map((row:Row)=>{
      if(!local||!['notified','retrieved','delayed','failed'].includes(String(row.status)))return {...row,can_remind:false};
      const msg=Number(row.message_id),now=Date.now();
      const can_remind=wakeAllowed(db,agent_id,msg,now)&&!!(
        db.prepare('SELECT 1 FROM work_recovery AS q '+remindable).get(agent_id,msg,now)||
        (available&&remindWake(db,agent_id,msg,true)));
      return {...row,can_remind};
    });
    const boost=local&&available&&listener?.boost&&isDots(String(r.platform))
      ?boostKinds(db,agent_id):undefined;
    return {agent_id,name:r.name,boost,away:awayChoice(db,agent_id),manual_ticket:!!r.manual_ticket&&state.paired,...state,pending_inbox:store.hasPendingMessage(agent_id),
      dm_archived:!!room?.archived,can_test:can_test||!!(available&&!room?.archived&&state.wake?.connected&&state.wake.events.includes(events[1])),events:r.events==null?events.slice(0,4):JSON.parse(String(r.events)),
      waiting_until:r.waiting_until,last_read_at:r.last_read_at,last_retrieved_at:r.last_retrieved_at,
      active:!!active_events.length,active_events,...history,logs};
  });
  // Offer a shortcut only on the host and only for the origin Work actually uses.
  const setup_origin=local && !listener && process.env.UNION_MCP_WORK_WAKE_ORIGIN===undefined &&
    process.env.UNION_MCP_WORK_WAKE_PORT===undefined ? source.origin : undefined;
  sendJson(res,200,{events,subscriptions,local,setup_origin,wake_url:listener?.url,...ticket});
  return true;
}
