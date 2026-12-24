import assert from 'node:assert/strict';
import { once } from 'node:events';
import * as cryptoModule from 'node:crypto';
import * as wake from '../dist/work-wake.js';
import { createServer } from 'node:net';
import { Readable } from 'node:stream';
import WebSocket from 'ws';
import { WorkStore } from '../dist/work-store.js';
import { pairInbox, confirmEventClient } from './work-event-fixture.mjs';
import { serveWork } from '../dist/dashboard-work.js';
export function checkInstructions(text){
  for(const hint of ['work.delivery.reply_allowed','inbox_message_id=id','delivery.discussion.topic','reply_wait_ms','result.inbox.messages','reminder','omit reply_wait_ms','do not retry the held message'])
    assert.ok(text.includes(hint),'Missing receiver guidance for '+hint);
  assert.match(text,/read the actual message yourself/i);
}
export async function fixture(t,{legacy=false}={}) {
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
  const {url}=(legacy?confirmEventClient:pairInbox)(db,agent_id,origin,'subject');
  const arm=async()=>{
    const result=await settings('arm');
    assert.equal(result.wake_url,'wss://wake.example.invalid/event');
    checkInstructions(result.wake_instruction);
    const key=result.wake_instruction.match(/uwake_[0-9a-f]{64}/)?.[0];
    assert.ok(key);
    return key;
  };
  const dial=(key,options={})=>new WebSocket('ws://127.0.0.1:'+port+'/event',[key.startsWith('ud_')?'union-device':'union-wake',key],
    {headers:{Host:'wake.example.invalid'},handshakeTimeout:2000,...options});
  let stop;
  const start=async()=>{stop=await (await import('../dist/work-wake.js')).startWake(db)};
  t.after(async()=>{await stop?.();store.close()});
  const device=async()=>{
    const listener=await wake.readyWake(db);
    const {wake_instruction:text}=wake.changeDevice(db,agent_id,true,listener);
    const id=text.match(/ud_[a-f0-9]{32}/)[0],code=text.match(/upair_[a-f0-9]{64}/)[0];
    const {publicKey,privateKey}=cryptoModule.generateKeyPairSync('ed25519');
    const proof=({challenge,pair})=>({
      key:publicKey.export({format:'jwk'}).x,...(pair&&{code}),
      signature:cryptoModule.sign(null,Buffer.from(['union-wake-v1',listener.url,id,challenge].join('\n')),privateKey).toString('base64url')
    });
    const open=async()=>{
      const ws=dial(id),[bytes]=await once(ws,'message');
      return {ws,proof:proof(JSON.parse(bytes))};
    };
    return {open,code,id,proof,text};
  };
  return {device,agent_id,arm,settings,start,stop:async()=>{await stop();stop=undefined},dial,send,db,user,call,room_id,url,origin};
}
