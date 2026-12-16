import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createServer as httpServer } from 'node:http';
import { Readable } from 'node:stream';
import WebSocket from 'ws';
import { WorkStore } from '../dist/work-store.js';
import { changeConnection, connections, botRequest } from '../dist/work-connections.js';
import { serveWork } from '../dist/dashboard-work.js';
import { pruneNotifications } from '../dist/work-events.js';

async function fixture(t) {
  const store=new WorkStore(':memory:');
  const db=store.db;
  const origin='https://mcp.example.invalid';
  const server=createServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=server.address().port;
  server.close();
  await once(server,'close');
  const vars={UNION_MCP_WORK_WAKE_ORIGIN:'wss://wake.example.invalid',UNION_MCP_WORK_WAKE_PORT:String(port),UNION_MCP_WORK_ORIGIN:origin};
  for(const [k,v] of Object.entries(vars)){
    const before=process.env[k];process.env[k]=v;
    t.after(()=>{if(before===undefined)delete process.env[k];else process.env[k]=before});
  }
  const call=(actor,action,data={})=>store.call(actor,{operation_id:crypto.randomUUID(),action,...data});
  const user=(action,data)=>call('user',action,data);
  const {agent_id}=await user('pair',{name:'Muse',platform:'Muse'});
  const {room_id}=await user('room',{peer_id:agent_id});
  const send=(room=room_id,mentions)=>user('send',{room_id:room,text:'private message',mentions});
  const settings=async (action,local=true,body={})=>{
    let status,result;
    const req=Object.assign(Readable.from(action?[JSON.stringify({agent_id,action,...body})]:[]),{method:action?'POST':'GET'});
    await serveWork(store,new URL(origin+'/api/work/events'),req,{
      writeHead(s){status=s},end(s){result=JSON.parse(s)}
    },local,()=>true);
    return {status,...result};
  };
  assert(changeConnection(db,origin,{agent_id,action:'create'}));
  const [{url}]=connections(db);
  botRequest(db,new URL(url).pathname.split('/')[2],origin,'subject');
  assert(changeConnection(db,origin,{agent_id,url,action:'confirm'}));
  const arm=async()=>{
    const result=await settings('arm');
    assert.equal(result.wake_url,'wss://wake.example.invalid/event');
    const key=result.wake_instruction.match(/uwake_[0-9a-f]{64}/)?.[0];
    assert.ok(key);
    return key;
  };
  const dial=(key,options={})=>new WebSocket('ws://127.0.0.1:'+port+'/event',['union-wake',key],
    {headers:{Host:'wake.example.invalid'},handshakeTimeout:2000,...options});
  let stop;
  const start=async()=>{stop=await (await import('../dist/work-wake.js')).startWake(db)};
  t.after(async()=>{await stop?.();store.close()});
  return {agent_id,arm,settings,start,stop:async()=>{await stop();stop=undefined},dial,send,db,user,call,room_id,url,origin};
}

test('WebSocket wake is local opt-in, single-recipient, durable through a gap, and ID-only',{timeout:10000},async t=>{
  const {settings,arm,start,dial,user,send,db,agent_id,call,room_id}=await fixture(t);
  assert.equal((await settings('arm',false)).status,403);
  await send();
  await start();
  const key=await arm();
  assert.ok(!JSON.stringify(await settings()).includes(key));
  const {room_id:other}=await user('room',{name:'Other',members:[agent_id]});
  await send(other,[]);
  const {message_id}=await send();
  pruneNotifications(db);
  const ws=dial(key);
  const [bytes]=await once(ws,'message');
  assert.deepEqual(JSON.parse(bytes),{message_id});
  assert.equal(db.prepare('SELECT state FROM delivery WHERE msg=? AND actor=?').get(message_id,agent_id).state,'stored');
  assert.equal(db.prepare('SELECT read_at FROM work_reads WHERE msg=? AND actor=?').get(message_id,agent_id),undefined);
  await call(agent_id,'send',{room_id,text:'received',reply_to:message_id,ack_reply:true});
  const {message_id:next}=await send(other,[agent_id]);
  const [retry]=await once(dial(key),'message');
  assert.deepEqual(JSON.parse(retry),{message_id:next});
});

test('a reconnected receiver skips acknowledged mail and identifies socket deliveries in the dashboard', {timeout:10000},async t=>{
  const {arm,start,stop,dial,settings,send,user,call,room_id,agent_id,db}=await fixture(t);
  await start();
  const key=await arm();
  const client=dial(key);
  await once(client,'open');
  assert.equal((await settings()).subscriptions.find(r=>r.agent_id===agent_id).can_test,true);
  const didReceive=once(client,'message');
  const {message_id}=await send();
  assert.equal(JSON.parse((await didReceive)[0]).message_id,message_id);
  await stop();
  const {message_id:second}=await send();
  const {message_id:third}=await send();
  await call(agent_id,'send',{room_id,reply_to:second,ack_reply:true,text:'done'});
  await start();
  assert.equal(JSON.parse((await once(dial(key),'message'))[0]).message_id,third);
  const view=(await settings()).subscriptions.find(r=>r.agent_id===agent_id);
  assert.equal(view.logs[0].transport,'wss');
  assert.equal(view.logs[0].http_status,null);
  db.prepare('UPDATE work_wake_pending SET due=0 WHERE msg=?').run(message_id);
  assert.equal(JSON.parse((await once(dial(key),'message'))[0]).message_id,message_id);
  await user('rotate',{agent_id});
  await assert.rejects(once(dial(key),'open'));
  assert.equal(db.prepare('select count(*) n from work_wake_pending').get().n,0);
});

test('no stale wake access after revocation, renewal or preference changes',{timeout:10000},async t=>{
  const {arm,start,dial,settings,db,agent_id,origin,url,send}=await fixture(t);
  await start();
  const denied=async ws=>assert.rejects(once(ws,'open'));
  const first=await arm();
  await denied(dial(first,{origin:'https://untrusted.example'}));
  await denied(dial(first,{headers:{Host:'other.example.invalid'}}));
  const second=await arm();
  await denied(dial(first));
  const client=dial(second);
  await once(client,'open');
  await denied(dial(second));
  assert.equal((await settings()).subscriptions.find(r=>r.agent_id===agent_id).wake.connected,true);
  const closed=once(client,'close');
  await settings('disarm');
  await send();
  await closed;
  await denied(dial(second));
  const third=await arm();
  await settings('subscribe',true,{events:[],manual:false});
  await denied(dial(third));
  await assert.rejects(arm());
  await settings('subscribe',true,{events:['work.direct_message'],manual:false});
  const fourth=await arm();
  assert(changeConnection(db,origin,{action:'rotate',agent_id,url}));
  await denied(dial(fourth));
  await assert.rejects(arm());
});

test('no callback to an expired listener, even across restart, and no disclosure in history',{timeout:10000},async t=>{
  const {arm,start,stop,dial,db,user,room_id}=await fixture(t);
  await start();
  const key=await arm();
  await stop();
  await start();
  db.prepare('UPDATE work_wake SET expires=?').run(Date.now()-1);
  await assert.rejects(once(dial(key),'open'));
  const {message_id}=await user('send',{room_id,text:'paste '+key});
  assert(!db.prepare('select text from messages where id=?').get(message_id).text.includes(key));
});

test('dashboard only advertises and issues grants for a live listener sharing its Work database',async t=>{
  const {settings,start,stop,db,arm}=await fixture(t);
  assert.equal((await settings()).wake_url,undefined);
  await assert.rejects(settings('arm'));
  await start();
  await arm();
  const {workSettings}=await import('../dist/dashboard-work-settings.js');
  const other=new WorkStore(':memory:');
  try{
    await workSettings(other,'/api/work/events',{method:'GET'},{
      writeHead(){},end(s){assert.equal(JSON.parse(s).wake_url,undefined)}
    },true,()=>true);
  }finally{other.close()}
  await stop();
  const occupied=httpServer((_,res)=>res.writeHead(204,{'x-work-listener':'other'}).end());
  occupied.listen(Number(process.env.UNION_MCP_WORK_WAKE_PORT),'127.0.0.1');
  await once(occupied,'listening');
  t.after(()=>occupied.close());
  await assert.rejects(start(),{code:'EADDRINUSE'});
  assert.equal((await settings()).wake_url,undefined);
  await assert.rejects(settings('arm'));
  assert.equal(db.prepare('select count(*) n from work_wake').get().n,1);
  assert.equal((await settings('disarm')).status,200);
  assert.equal(db.prepare('select count(*) n from work_wake').get().n,0);
});
