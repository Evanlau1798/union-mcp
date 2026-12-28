import {boostId,boostSupported} from './dots-boost.js';
import {attestSender,decide,checkOutbox} from './scheduler/wake.js';
import {beginAttempt} from './work-timing.js';
import { randomBytes,randomUUID } from 'node:crypto';
import { createServer, request } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { WebSocketServer, type WebSocket } from 'ws';
import { check,hash } from './work-data.js';
import { connections,linkedOrigin,workOrigin } from './work-connections.js';
import { revokeEventTickets } from './work-events.js';
import { install, membership, selected } from './work-events-monitor.js';
import { enabled, wakeAllowed } from './work-recovery.js';
import {markReminder} from './work-handling.js';
import { deviceSocket } from './work-wake-device.js';
import { deliveryInstruction, deviceInstruction } from './work-wake-instruction.js';
import {mail} from './work-sharing.js';

const installed=new WeakSet<DatabaseSync>();
const direct='work.direct_message';
const mention='work.mentioned';

function setup(db:DatabaseSync) {
  if(installed.has(db))return;
  connections(db);
  install(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS work_wake_listener(
      port INTEGER PRIMARY KEY, origin TEXT NOT NULL, instance TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS work_wake(
      actor TEXT PRIMARY KEY REFERENCES work_connections(actor) ON DELETE CASCADE,
      digest TEXT UNIQUE, origin TEXT, subscription TEXT, expires INTEGER, live INTEGER DEFAULT 0, kinds TEXT);
    CREATE TABLE IF NOT EXISTS work_wake_devices(
      actor TEXT PRIMARY KEY REFERENCES work_wake(actor) ON DELETE CASCADE,
      id TEXT UNIQUE NOT NULL, code TEXT, deadline INTEGER, public_key TEXT UNIQUE, paired_at INTEGER);
    CREATE TABLE IF NOT EXISTS work_wake_pending(
      actor TEXT REFERENCES work_wake(actor) ON DELETE CASCADE,
      msg INTEGER REFERENCES messages(id) ON DELETE CASCADE, kind TEXT, room TEXT, created INTEGER,
      attempts INTEGER DEFAULT 0, due INTEGER DEFAULT 0, reminder INTEGER DEFAULT 0, PRIMARY KEY(actor,msg));
    CREATE TRIGGER IF NOT EXISTS work_boost_replaced AFTER UPDATE OF generation ON work_identity
      WHEN new.generation IS NOT old.generation BEGIN
      DELETE FROM work_wake WHERE actor=(SELECT actor FROM work_connections WHERE id=old.id)
        AND subscription LIKE 'wss:dots:%';
    END;
    CREATE TRIGGER IF NOT EXISTS work_wake_queue AFTER INSERT ON work_notifications
      WHEN new.kind IN ('work.direct_message','work.mentioned') BEGIN
      INSERT OR IGNORE INTO work_wake_pending(actor,msg,kind,room,created)
        SELECT new.actor,new.msg,new.kind,new.room,new.created FROM work_wake w
        WHERE w.actor=new.actor AND w.expires>new.created AND new.kind IN (SELECT value FROM json_each(w.kinds));
    END;
    CREATE TRIGGER IF NOT EXISTS work_wake_gap AFTER INSERT ON work_notifications
      WHEN new.kind IN ('work.direct_message','work.mentioned') BEGIN
      INSERT OR IGNORE INTO work_wake_pending(actor,msg,kind,room,created)
        SELECT new.actor,new.msg,new.kind,new.room,new.created FROM work_wake w
        JOIN work_wake_devices d ON d.actor=w.actor AND d.paired_at IS NOT NULL
        WHERE w.actor=new.actor AND w.expires<=new.created AND new.kind IN (SELECT value FROM json_each(w.kinds));
    END;
    CREATE TRIGGER IF NOT EXISTS work_wake_terminal AFTER UPDATE OF state ON delivery
      WHEN new.state!='stored' AND (new.state NOT IN ('read','adopted')
        OR NOT EXISTS(SELECT 1 FROM work_handling h WHERE h.msg=new.msg AND h.actor=new.actor AND h.owner IS NOT NULL)
        OR EXISTS(SELECT 1 FROM work_reads rd WHERE rd.msg=new.msg AND rd.actor=new.actor AND rd.replied_at IS NOT NULL)) BEGIN
      DELETE FROM work_wake_pending WHERE msg=new.msg AND actor=new.actor;
    END;
    DROP TRIGGER IF EXISTS work_wake_ack;
    CREATE TRIGGER IF NOT EXISTS work_wake_reply AFTER UPDATE OF replied_at ON work_reads
      WHEN new.replied_at IS NOT NULL BEGIN
      DELETE FROM work_wake_pending WHERE msg=new.msg AND actor=new.actor;
    END;
    CREATE TRIGGER IF NOT EXISTS work_wake_muted AFTER INSERT ON work_wake_pending
      WHEN NOT (${enabled('new.actor','new.room')}) BEGIN
      DELETE FROM work_wake_pending WHERE msg=new.msg AND actor=new.actor;
    END;
    CREATE TRIGGER IF NOT EXISTS work_wake_leave AFTER DELETE ON members BEGIN
      DELETE FROM work_wake_pending WHERE actor=old.actor AND room=old.room;
    END;
    CREATE TRIGGER IF NOT EXISTS work_wake_archive AFTER UPDATE OF archived ON rooms WHEN new.archived BEGIN
      DELETE FROM work_wake_pending WHERE room=old.id;
    END;
    CREATE TRIGGER IF NOT EXISTS work_wake_preferences AFTER INSERT ON work_event_preferences BEGIN
      DELETE FROM work_wake WHERE actor=new.actor AND EXISTS
        (SELECT value FROM json_each(kinds) EXCEPT SELECT value FROM json_each(new.events));
    END;
    CREATE TRIGGER IF NOT EXISTS work_wake_update AFTER UPDATE OF events ON work_event_preferences BEGIN
      DELETE FROM work_wake WHERE actor=new.actor AND EXISTS
        (SELECT value FROM json_each(kinds) EXCEPT SELECT value FROM json_each(new.events));
    END;
  `);
  const migrated=db.prepare("SELECT 1 FROM pragma_table_info('work_wake_pending') WHERE name='reminder'");
  if(!migrated.get()){
    try{db.exec('ALTER TABLE work_wake_pending ADD COLUMN reminder INTEGER DEFAULT 0')}
    catch(error){if(!migrated.get())throw error} // The dashboard and HTTP service may upgrade together.
  }
  if(!db.isTransaction)installed.add(db);
}

type Source={public_url:string;wake_origin?:unknown;wake_port?:unknown;restart_required?:boolean};
export const managedWorkSource=new WeakMap<DatabaseSync,(origin?:string)=>Source|undefined>();

export function invalidateWorkSource(db:DatabaseSync,origin:string,wakeOnly:boolean){
  setup(db);
  db.exec('BEGIN IMMEDIATE');
  try{
    if(wakeOnly){
      db.prepare('DELETE FROM work_wake WHERE actor IN (SELECT actor FROM work_connections WHERE origin=?)').run(origin);
    }else{
      for(const {actor} of db.prepare('DELETE FROM work_connections WHERE origin=? RETURNING actor').all(origin))
        revokeEventTickets(db,String(actor));
    }
    db.exec('UPDATE config SET rev=rev+1; COMMIT');
  }finally{if(db.isTransaction)db.exec('ROLLBACK')}
}

export function workSource(db:DatabaseSync,actor?:string,selected?:string){
  const env=process.env;
  const override=workOrigin();
  const lookup=managedWorkSource.get(db);
  const locked=env.UNION_MCP_WORK_ORIGIN!==undefined;
  const preferred=locked?override:selected??linkedOrigin(db,actor);
  const channel=lookup?.(preferred);
  if(selected!==undefined&&selected!==(locked?override:channel?.public_url))return {origin:undefined,wake:undefined};
  if(channel?.restart_required)return {origin:undefined,wake:undefined,restart_required:true};
  const origin=env.UNION_MCP_WORK_ORIGIN!==undefined?override:channel?.public_url;
  const explicit=env.UNION_MCP_WORK_WAKE_ORIGIN!==undefined||env.UNION_MCP_WORK_WAKE_PORT!==undefined;
  const wake=!origin?undefined:explicit?wakeEndpoint(env.UNION_MCP_WORK_WAKE_ORIGIN,Number(env.UNION_MCP_WORK_WAKE_PORT),origin)
    :channel&&channel.public_url===origin?wakeEndpoint(channel.wake_origin,channel.wake_port,origin):undefined;
  return {origin,wake};
}

export function wakeEndpoint(origin:unknown,port:unknown,publicUrl:string) {
  if(typeof origin!=='string'||typeof port!=='number'||!Number.isInteger(port)||port<1024||port>65535)return;
  try {
    const u=new URL(origin);
    if(u.protocol==='wss:'&&u.origin===origin&&!u.port&&u.hostname.length<=253&&
      /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(u.hostname)&&
      new URL(publicUrl).hostname.replace(/\.$/,'')!==u.hostname)
      return {origin,port,url:origin+'/event',host:u.host,publicUrl};
  }catch{}
}

// Match the bound process against this Work database, even after a crash or port reuse.
export async function readyWake(db:DatabaseSync,actor?:string) {
  const config=workSource(db,actor).wake;
  if(!config)return;
  setup(db);
  const row=db.prepare('SELECT instance FROM work_wake_listener WHERE port=? AND origin=?')
    .get(config.port,config.origin);
  if(!row||!String(row.instance).startsWith(hash(config.publicUrl)+'.'))return;
  const ok=await new Promise<boolean>(resolve=>{
    const probe=request({hostname:'127.0.0.1',port:config.port,path:'/ready',method:'HEAD',
      agent:false,signal:AbortSignal.timeout(1000)},res=>{
      res.resume();
      resolve(res.statusCode===204&&res.headers['x-work-listener']===row.instance);
    });
    probe.on('error',()=>resolve(false)).end();
  });
  const current=workSource(db,actor).wake;
  return ok&&current?.origin===config.origin&&current.port===config.port&&current.publicUrl===config.publicUrl
    ?{...config,boost:String(row.instance).endsWith('.boost1')}:undefined;
}

export function wakeState(db:DatabaseSync,actor:string,source=workSource(db,actor)) {
  setup(db);
  const now=Date.now();
  const {origin,wake}=source;
  const row=db.prepare(`SELECT c.paired_at,w.expires,w.live,w.kinds,w.subscription FROM work_connections c
    LEFT JOIN work_wake w ON w.actor=c.actor AND w.origin=? AND w.expires>? WHERE c.actor=? AND c.origin=?`)
    .get(wake?.origin??'',now,actor,origin??'');
  const device=db.prepare(`SELECT d.paired_at,d.deadline FROM work_wake_devices d
    JOIN work_wake w ON w.actor=d.actor WHERE d.actor=? AND w.origin=? AND (d.paired_at IS NOT NULL OR d.deadline>?)`)
    .get(actor,wake?.origin??'',now);
  return {paired:!!row?.paired_at,...(row?.paired_at&&device?{device:{
    ...(device.paired_at?{paired_at:Number(device.paired_at)}:{expires_at:Number(device.deadline)}),
    connected:Number(row?.live)>now
  }}:{}),...(row?.expires&&row.paired_at?{wake:{
    ...(boostId(row.subscription)?{boost:true,boost_id:String(row.subscription)}:{}),expires_at:Number(row.expires),connected:Number(row.live)>now,events:JSON.parse(String(row.kinds)) as string[]
  }}:{})};
}

export function wakeTestEnabled(db:DatabaseSync,actor:string) {
  const {wake}=wakeState(db,actor);
  return wake?.connected&&wake.events.includes(direct);
}

type Listener=Awaited<ReturnType<typeof readyWake>>;
export function changeWake(db:DatabaseSync,actor:string,arm:boolean,config:Listener) {
  setup(db);
  if(!arm){
    db.prepare('DELETE FROM work_wake WHERE actor=? AND actor NOT IN (SELECT actor FROM work_wake_devices)').run(actor);
    return {};
  }
  check(config);
  db.exec('BEGIN IMMEDIATE');
  try{
    check(!boostActive(db,actor));
    const key='uwake_'+randomBytes(32).toString('hex'),expires=Date.now()+3600000;
    // Renew an active temporary grant in place so ON DELETE CASCADE cannot discard its leases.
    const renewed=db.prepare(`UPDATE work_wake SET digest=?,expires=?,live=0,
      kinds=(SELECT json_group_array(value) FROM (${selected}) WHERE value IN (?,?))
      FROM work_connections c LEFT JOIN work_event_preferences p ON p.actor=c.actor
      WHERE work_wake.actor=c.actor AND c.actor=? AND c.paired_at IS NOT NULL AND c.origin=?
      AND work_wake.origin=? AND work_wake.expires>? AND c.actor NOT IN (SELECT actor FROM work_wake_devices)`)
      .run(hash(key),expires,direct,mention,actor,config.publicUrl,config.origin,Date.now());
    if(!renewed.changes)grant(db,actor,config,hash(key),expires);
    db.exec('COMMIT');
    return {wake_instruction:instruction(config.url,key,expires)};
  }finally{if(db.isTransaction)db.exec('ROLLBACK')}
}

function grant(db:DatabaseSync,actor:string,config:NonNullable<Listener>,digest:string|null,expires:number){
  const saved=db.prepare(`INSERT OR REPLACE INTO work_wake(actor,digest,origin,subscription,expires,kinds)
    SELECT c.actor,?,?,?,?, (SELECT json_group_array(value) FROM (${selected}) WHERE value IN (?,?))
    FROM work_connections c LEFT JOIN work_event_preferences p ON p.actor=c.actor
    WHERE c.actor=? AND c.paired_at IS NOT NULL AND c.origin=? AND EXISTS (
      SELECT 1 FROM (${selected}) WHERE value IN (?,?))`)
    .run(digest,config.origin,'wss:'+randomUUID(),expires,direct,mention,actor,config.publicUrl,direct,mention);
  check(saved.changes===1);
}

function boostActive(db:DatabaseSync,actor:string){
  return !!db.prepare("SELECT 1 FROM work_wake WHERE actor=? AND subscription LIKE 'wss:dots:%' AND expires>?").get(actor,Date.now());
}

export function changeDevice(db:DatabaseSync,actor:string,arm:boolean,config:Listener):{wake_instruction?:string}{
  setup(db);
  if(!arm){
    db.prepare('DELETE FROM work_wake WHERE actor=? AND actor IN (SELECT actor FROM work_wake_devices)').run(actor);
    return {};
  }
  check(config);
  const code='upair_'+randomBytes(32).toString('hex'),id='ud_'+randomBytes(16).toString('hex');
  const deadline=Date.now()+300000;
  db.exec('BEGIN IMMEDIATE');
  try{
    check(!boostActive(db,actor));
    grant(db,actor,config,null,0);
    db.prepare('INSERT INTO work_wake_devices(actor,id,code,deadline) VALUES(?,?,?,?)')
      .run(actor,id,hash(code),deadline);
    db.exec('COMMIT');
  }finally{if(db.isTransaction)db.exec('ROLLBACK')}
  return {wake_instruction:deviceInstruction(config.url,id,code,deadline)};
}

function instruction(url:string,key:string,expires:number) {
  return `Union MCP Work · Muse Web. Use only my paired Work connector. Until ${new Date(expires).toISOString()} or my stop, start ONE completion-notifying background job in your cloud computer using the following Node code. Keep the private notification key out of replies and files. Return immediately after arming and end your turn. Do not schedule or poll from the device script. Leave the separate inbox schedule unchanged.
const until=${expires};let attempts=0;
function arm(){
 if(Date.now()>=until)process.exit(2);
 const ws=new WebSocket('${url}',['union-wake','${key}']);
 ws.onmessage=e=>{const id=JSON.parse(e.data).message_id;if(Number.isSafeInteger(id)&&id>0){console.log('DELIVER',id);process.exit(0)}};
 ws.onclose=e=>{if(e.code!==1006||++attempts>3)process.exit(2);setTimeout(arm,3000*attempts)};
}
setTimeout(()=>process.exit(2),Math.max(0,until-Date.now()));arm();
${deliveryInstruction}
Until the deadline, re-arm once in the same way after task_close with no pending messages, then end the turn. Stop on expiry, revocation, failure or user request.`;
}

const pending=`FROM work_wake_pending q JOIN work_wake w ON w.actor=q.actor JOIN agents a ON a.id=q.actor
    JOIN messages m ON m.id=q.msg AND m.room_id=q.room AND m.kind='message'
    LEFT JOIN work_reads rd ON rd.actor=q.actor AND rd.msg=q.msg
    LEFT JOIN work_event_preferences p ON p.actor=q.actor
    WHERE w.expires>$now AND (q.due<=$now OR rd.read_at IS NOT NULL) AND q.kind IN (${selected})
    AND q.created>$now-86400000 AND rd.replied_at IS NULL
    AND EXISTS (${membership('q.room')})`;

export function remindWake(db:DatabaseSync,actor:string,msg:number,checkOnly=false):boolean{
  setup(db);
  const origin=workSource(db,actor).wake?.origin;
  if(!origin)return false;
  const now=Date.now();
  if(!wakeAllowed(db,actor,msg,now))return false;
  const match=`WHERE actor=$actor AND msg=$msg
    AND reminder!=1 AND EXISTS(SELECT 1 ${pending} AND w.origin=$origin AND w.digest IS NOT NULL
      AND q.actor=$actor AND q.msg=$msg AND q.attempts>0)`;
  const args={actor,msg,origin,now};
  if(checkOnly)return !!db.prepare('SELECT 1 FROM work_wake_pending '+match).get(args);
  return !!db.prepare('UPDATE work_wake_pending SET reminder=1 '+match).run(args).changes;
}

export async function startWake(db:DatabaseSync) {
  const config=workSource(db).wake;
  if(!config)return;
  setup(db);
  checkOutbox(db);
  const instance=hash(config.publicUrl)+'.'+randomUUID()+(boostSupported()?'.boost1':'');
  const server=createServer({headersTimeout:8000,requestTimeout:10000,maxHeaderSize:8192},(req,res)=>{
    if(req.method==='HEAD'&&req.url==='/ready'&&req.headers.host==='127.0.0.1:'+config.port)
      res.writeHead(204,{'x-work-listener':instance}).end();
    else res.writeHead(404).end();
  });
  const hub=new WebSocketServer({noServer:true,maxPayload:512,perMessageDeflate:false});
  const clients=new Map<string,{ws:WebSocket;until:number;ping:number;pong:number;renew?:()=>boolean}>();
  const valid=db.prepare(`SELECT w.actor,w.subscription FROM work_wake w JOIN work_connections c ON c.actor=w.actor
    WHERE w.digest=? AND w.origin=? AND w.expires>? AND c.paired_at IS NOT NULL AND c.origin=?`);
  const presence=db.prepare('UPDATE work_wake SET live=? WHERE digest=?');
  const candidates=db.prepare(`SELECT q.msg,q.room,q.kind,q.created,q.attempts,w.subscription,rd.read_at ${pending}
    AND w.digest=$digest AND (q.reminder=1
      OR (rd.read_at IS NULL AND q.attempts<3 AND (q.attempts=0 OR q.created>$now-1800000))
      OR (rd.read_at+120000<=$now AND q.reminder=0))
    ORDER BY q.due,q.msg`);
  function next(actor:string,digest:string,now:number,token=randomUUID(),only?:number,reserve?:(undo:()=>void)=>void){
    for(const row of candidates.iterate({digest,now}))
      if((only===undefined||row.msg===only)&&wakeAllowed(db,actor,Number(row.msg),now)&&(!db.isTransaction||decide(db,{
        actor,msg:Number(row.msg),room:String(row.room),created:Number(row.created),
        route:'socket',subscription:String(row.subscription),recovery:!!row.attempts||row.read_at!=null,
      },token,true,reserve)==='send'))return row;
  }
  const sent=db.prepare(`INSERT INTO work_event_logs(actor,msg,room,kind,subscription,created,sent_at,attempts)
    VALUES(?,?,?,?,?,?,?,1) ON CONFLICT(actor,msg,subscription)
    DO UPDATE SET attempts=attempts+1,sent_at=excluded.sent_at`);
  // reminder: 1 = explicit request, -1 = already reminded after retrieval.
  const lease=db.prepare(`UPDATE work_wake_pending SET attempts=attempts+1,reminder=?,
    due=CASE WHEN attempts=1 THEN max(created+600000,?+180000) ELSE ?+180000 END
    WHERE actor=? AND msg=?`);
  let closing=false;
  function drain(){
    const now=Date.now();
    for(const [digest,c] of clients){
      const {ws}=c;
      if(ws.readyState!==ws.OPEN)continue;
      try{
        const device=valid.get(digest,config!.origin,now,config!.publicUrl);
        const actor=device?.actor;
        if(typeof actor!=='string'){ws.close(1008);continue}
        if(performance.now()-c.pong>45000){ws.terminate();continue}
        if(c.ping<=now){ws.ping();c.ping=now+15000}
        if(c.until<=now){
          presence.run(now+10000,digest);
          attestSender(db,actor,'socket',String(device!.subscription),0);
          c.until=now+5000;
        }
        if(c.renew?.()||!next(actor,digest,now))continue;
        // Persist ownership before any external write. If the final commit fails,
        // other senders can only observe an uncertain attempt.
        const token=randomUUID();
        db.exec('BEGIN IMMEDIATE');
        try {
          let release:(()=>void)|undefined;
          const candidate=next(actor,digest,Date.now(),token,undefined,undo=>release=undo);
          db.exec('COMMIT');
          if(!candidate)continue;
          db.exec('BEGIN IMMEDIATE');
          const time=Date.now(),row=next(actor,digest,time,token,Number(candidate.msg));
          if(row&&(row.read_at==null||markReminder(db,actor,Number(row.msg),time))&&
            lease.run(row.read_at==null?0:-1,time,time,actor,row.msg).changes){
            sent.run(actor,row.msg,row.room,row.kind,row.subscription,row.created,time);
            ws.send(JSON.stringify({message_id:row.msg}));
            db.prepare("UPDATE work_wake_decisions SET state='sent',decided=? WHERE lease=? AND state='sending'").run(time,token);
            beginAttempt(db,String(actor),Number(row.msg),'socket',time);
            if(boostId(row.subscription))db.prepare('DELETE FROM work_wake WHERE actor=? AND subscription=?').run(actor,row.subscription);
            ws.close(1000);
          }else release?.();
          db.exec('COMMIT');
        }finally{if(db.isTransaction)db.exec('ROLLBACK')}
      }catch{ws.terminate()}
    }
  }
  server.on('upgrade',(req,socket,head)=>{
    const protocols=req.headers['sec-websocket-protocol']??'';
    const token=/^union-wake, *(uwake_[a-f0-9]{64})$/.exec(protocols)?.[1];
    const device=/^union-device, *(ud_[a-f0-9]{32})$/.exec(protocols)?.[1];
    if(closing||req.method!=='GET'||req.url!=='/event'||req.headers.host!==config.host||
      req.headers.origin!==undefined||(!token&&!device)){socket.destroy();return}
    const legacy=token&&hash(token);
    try {
      if(legacy&&(!valid.get(legacy,config.origin,Date.now(),config.publicUrl)||clients.has(legacy))){socket.destroy();return}
      hub.handleUpgrade(req,socket,head,ws=>{
        ws.on('error',()=>ws.terminate());
        function attach(digest:string,renew?:()=>boolean){
          const c={ws,until:0,pong:performance.now(),ping:Date.now()+15000,renew};
          clients.set(digest,c);
          ws.on('pong',()=>{c.pong=performance.now()});
          ws.once('close',()=>{
            clients.delete(digest);
            if(!closing)try{presence.run(0,digest)}catch{ /* Presence expires on its own. */ }
          });
          drain();
        }
        if(device)deviceSocket(db,ws,device,config.url,attach);
        else{
          ws.on('message',()=>ws.terminate());
          attach(legacy!);
        }
      });
    }catch{socket.destroy()}
  });
  await new Promise<void>((ok,fail)=>server.once('error',fail).listen(config.port,'127.0.0.1',ok));
  try {
    db.prepare('INSERT OR REPLACE INTO work_wake_listener(port,origin,instance) VALUES(?,?,?)')
      .run(config.port,config.origin,instance);
  }catch(error){server.close();hub.close();throw error}
  const timer=setInterval(drain,500).unref();
  const key=db.location?.()??'';
  // Let pending socket closes run before leasing a message to a disconnected receiver.
  let flush:NodeJS.Timeout|undefined;
  function wake(){
    if(!flush)flush=setTimeout(()=>{flush=undefined;drain()},25).unref();
  }
  mail.on(key,wake);
  return async()=>{
    mail.off(key,wake);
    clearTimeout(flush);
    closing=true;
    clearInterval(timer);
    const done=new Promise<void>(ok=>server.close(()=>ok()));
    for(const ws of hub.clients)ws.terminate();
    for(const digest of clients.keys()){
      try{presence.run(0,digest)}catch{ /* Presence expires on its own. */ }
    }
    server.closeAllConnections();
    hub.close();
    await done;
  };
}
