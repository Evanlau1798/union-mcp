import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import * as cryptoModule from 'node:crypto';
import { runInNewContext } from 'node:vm';
import * as wake from '../dist/work-wake.js';
import { redactCliString, redactStoredPreview } from '../dist/telemetry-display-redact.js';
import { createServer } from 'node:net';
import { createServer as httpServer } from 'node:http';
import { Readable } from 'node:stream';
import WebSocket from 'ws';
import { WorkStore } from '../dist/work-store.js';
import { pairInbox, confirmEventClient } from './work-event-fixture.mjs';
import { changeConnection } from '../dist/work-connections.js';
import { serveWork } from '../dist/dashboard-work.js';
import { pruneNotifications } from '../dist/work-events.js';
function checkInstructions(text){
  for(const hint of ['work.delivery.reply_allowed','inbox_message_id=id','delivery.discussion.topic','reply_wait_ms','result.inbox.messages','reminder','omit reply_wait_ms','do not retry the held message'])
    assert.ok(text.includes(hint),'Missing receiver guidance for '+hint);
  assert.match(text,/read the actual message yourself/i);
}
async function fixture(t,{legacy=false}={}) {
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
test('WebSocket wake is local opt-in, single-recipient, durable through a gap, and ID-only',{timeout:10000},async t=>{
  const {settings,arm,start,dial,user,send,db,agent_id,call,room_id}=await fixture(t);
  assert.equal((await settings('arm',false)).status,403);
  await send();
  await start();
  const key=await arm();
  assert.ok(!JSON.stringify(await settings()).includes(key));
  const {room_id:other}=await user('room',{name:'Other',members:[]});
  await send(other,[]);
  const {message_id}=await send();
  pruneNotifications(db);
  const ws=dial(key);
  const [bytes]=await once(ws,'message');
  assert.deepEqual(JSON.parse(bytes),{message_id});
  assert.equal(db.prepare('SELECT state FROM delivery WHERE msg=? AND actor=?').get(message_id,agent_id).state,'stored');
  assert.equal(db.prepare('SELECT read_at FROM work_reads WHERE msg=? AND actor=?').get(message_id,agent_id),undefined);
  await call(agent_id,'send',{room_id,text:'received',reply_to:message_id,ack_reply:true});
  await user('edit_room',{room_id:other,members:[agent_id]});
  const {message_id:next}=await send(other,[agent_id]);
  const [retry]=await once(dial(key),'message');
  assert.deepEqual(JSON.parse(retry),{message_id:next});
});
test('a reconnected receiver skips acknowledged mail and identifies socket deliveries in the dashboard', {timeout:10000},async t=>{
  const {arm,start,stop,dial,settings,send,user,call,room_id,agent_id,db}=await fixture(t,{legacy:true});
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

test('pairing material is never shown in telemetry, command previews or Work history',async t=>{
  const {user,db,room_id}=await fixture(t);
  const key='upair_'+'ab'.repeat(32);
  const {message_id}=await user('send',{room_id,text:'pasted '+key});
  assert(!db.prepare('SELECT text FROM messages WHERE id=?').get(message_id).text.includes(key));
  for(const redact of [redactStoredPreview,redactCliString]){
    assert(!redact('some '+key).includes(key));
    assert(!redact('-----BEGIN PRIVATE KEY-----\nprivate material\n-----END PRIVATE KEY-----').includes('private material'));
  }
});

test('lease belongs to the message, skips ahead, and only reminds once after retrieval',{timeout:8000},async t=>{
  const {start,arm,dial,send,db,agent_id}=await fixture(t);
  await start();
  const key=await arm();
  const {message_id:id}=await send();
  const receive=async expected=>assert.deepEqual(JSON.parse((await once(dial(key),'message'))[0]),{message_id:expected});
  const lease=()=>db.prepare('SELECT attempts,due,created FROM work_wake_pending WHERE msg=?').get(id);
  const sent=()=>db.prepare('SELECT sent_at FROM work_event_logs WHERE msg=?').get(id).sent_at;
  await receive(id);
  assert.equal(lease().due-sent(),180000);
  const first=lease();
  await receive((await send()).message_id);
  assert.deepEqual(lease(),first);
  let now=first.due;
  t.mock.method(Date,'now',()=>now);
  await receive(id);
  assert.equal(lease().due-first.created,600000);
  db.prepare('INSERT INTO work_reads(msg,actor,read_at) VALUES(?,?,?)').run(id,agent_id,now+1000);
  db.prepare("INSERT INTO work_handling(msg,actor,owner) VALUES(?,?,'receiver')").run(id,agent_id);
  db.prepare("UPDATE delivery SET state='read' WHERE msg=? AND actor=?").run(id,agent_id);
  assert.ok(lease(),'explicit read still needs an interrupted-work reminder');
  now+=120000;
  const other=await send();
  db.prepare('UPDATE delivery SET state=? WHERE msg NOT IN (?,?)').run('read',id,other.message_id);
  await receive(other.message_id);
  now+=1000;
  await receive(id);
  now+=700000;
  db.prepare('UPDATE delivery SET state=? WHERE msg!=?').run('read',id);
  await receive((await send()).message_id);
});
test('one-time device proof, session renewal, offline backlog and revocation',{timeout:9000},async t=>{
  const {start,device,agent_id,send,db,stop,dial}=await fixture(t);
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  await start();
  const state=()=>wake.wakeState(db,agent_id);
  const {open,id,proof,text,code}=await device();
  assert.deepEqual(state().device,{expires_at:now+300000,connected:false});
  assert.equal(state().wake,undefined);
  assert.match(text,/temporary/i);
  assert(!JSON.stringify(state()).includes(code));
  await send();
  const first=await open();
  assert.equal(first.proof.code,code);
  const signed=JSON.stringify(first.proof);
  first.ws.send(signed);
  const ready=async ws=>assert.deepEqual(JSON.parse((await once(ws,'message'))[0]),{expires_at:now+3600000});
  await ready(first.ws);
  assert.deepEqual(state().device,{paired_at:now,connected:true});
  assert.equal(state().wake.expires_at,now+3600000);
  assert(!JSON.stringify(state()).includes(first.proof.key));
  assert.equal(db.prepare('SELECT count(*) n FROM work_wake_pending').get().n,0);
  now+=3000000;
  const renew=JSON.parse((await once(first.ws,'message'))[0]);
  assert.equal(renew.pair,false);
  first.ws.send(JSON.stringify(proof(renew)));
  await ready(first.ws);
  assert.equal(state().wake.expires_at,now+3600000);
  const {message_id}=await send();
  assert.deepEqual(JSON.parse((await once(first.ws,'message'))[0]),{message_id});
  await stop();
  now+=180000;
  await start();
  const retry=await open(),frames=[];
  retry.ws.on('message',b=>frames.push(JSON.parse(b)));
  retry.ws.send(JSON.stringify(retry.proof));
  await once(retry.ws,'close');
  assert.deepEqual(frames,[{expires_at:now+3600000},{message_id}]);
  assert.equal(db.prepare('SELECT attempts FROM work_wake_pending WHERE msg=?').get(message_id).attempts,2);
  await stop();
  now+=3600001;
  assert.equal(state().wake,undefined);
  assert.equal(state().device.connected,false);
  const {message_id:second}=await send();
  await start();
  for(const attempt of [()=>signed,p=>JSON.stringify({...p,code})]){
    const client=await open();
    assert(!client.proof.code);
    client.ws.send(attempt(client.proof));
    assert.equal((await once(client.ws,'close'))[0],1008);
  }
  const client=await open();
  const delivered=[];
  client.ws.on('message',b=>delivered.push(JSON.parse(b)));
  client.ws.send(JSON.stringify(client.proof));
  await once(client.ws,'close');
  assert.deepEqual(delivered,[{expires_at:now+3600000},{message_id:second}]);
  assert.equal(db.prepare('SELECT attempts FROM work_wake_pending WHERE msg=?').get(message_id).attempts,2);
  const waiting=await open();
  wake.changeDevice(db,agent_id,false,undefined);
  waiting.ws.send(JSON.stringify(waiting.proof));
  assert.equal((await once(waiting.ws,'close'))[0],1008);
  assert.equal(state().device,undefined);
  assert.equal(state().wake,undefined);
  assert.equal((await once(dial(id),'close'))[0],1008);
});

test('device expiry, exclusive pairing and immediate preference and identity invalidation',{timeout:7500},async t=>{
  const {start,device,agent_id,db,settings,user,dial}=await fixture(t,{legacy:true});
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  await start();
  const expired=await device();
  now+=300000;
  assert.equal(wake.wakeState(db,agent_id).device,undefined);
  assert.equal((await once(dial(expired.id),'close'))[0],1008);
  const old=await device(),stale=await old.open();
  const fresh=await device();
  stale.ws.send(JSON.stringify(stale.proof));
  assert.equal((await once(stale.ws,'close'))[0],1008);
  const pair=async d=>{
    const {ws,proof}=await d.open();
    ws.send(JSON.stringify(proof));
    await once(ws,'message');
    return ws;
  };
  const ws=await pair(fresh);
  await settings('subscribe',true,{events:[],manual:false});
  assert.equal(wake.wakeState(db,agent_id).device,undefined);
  assert.equal((await once(ws,'close'))[0],1008);
  await assert.rejects(device());
  await settings('subscribe',true,{events:['work.direct_message'],manual:false});
  const last=await device();
  const final=await pair(last);
  await user('rotate',{agent_id});
  assert.equal(wake.wakeState(db,agent_id).device,undefined);
  assert.equal((await once(final,'close'))[0],1008);
});
test('manual reminders require an eligible original and a free lease and grant just one send',{timeout:8000},async t=>{
  const {start,arm,dial,send,db,agent_id,settings}=await fixture(t);
  await start();
  const past=(await send()).message_id;
  const key=await arm();
  const id=(await send()).message_id;
  const remind=msg=>wake.remindWake(db,agent_id,msg);
  const receive=async msg=>assert.deepEqual(JSON.parse((await once(dial(key),'message'))[0]),{message_id:msg});
  await receive(id);
  assert.equal(remind(past),false);
  assert.equal(remind(id),false);
  db.prepare('UPDATE work_wake_pending SET due=0,attempts=3 WHERE msg=?').run(id);
  assert.equal(remind(id),true);
  assert.equal(remind(id),false);
  await receive(id);
  db.prepare('UPDATE work_wake_pending SET due=0 WHERE msg=?').run(id);
  await receive((await send()).message_id);
  await settings('disarm');
  assert.equal(remind(id),false);
});

test('generated cloud module pairs once, reconnects, re-arms without code and refuses insecure storage',{timeout:9000},async t=>{
  const {start,settings,dial,send,db,agent_id}=await fixture(t);
  await start();
  assert.equal((await settings('pair_device',false)).status,403);
  const {wake_instruction:text}=await settings('pair_device');
  checkInstructions(text);
  const module=text.split('```js\n')[1].split('```')[0];
  const code=text.match(/upair_[0-9a-f]{64}/)[0];
  assert(!module.includes(code));
  let pem,unsafe=false,socket;
  const fs={
    mkdirSync:(_,o)=>assert.equal(o.mode,0o700),
    writeFileSync:(_,data,o)=>{
      assert.equal(o.mode,0o600);
      assert.equal(o.flag,'wx');
      assert.equal(pem,undefined);
      pem=data;
    },
    readFileSync:path=>path===0?code:pem,
    lstatSync:path=>({isFile:()=>path.endsWith('.pem'),isDirectory:()=>!path.endsWith('.pem'),
      nlink:1,uid:99,mode:unsafe?0o644:0o600})
  };
  const output=[];
  function launch(pair){
    runInNewContext(module.replace(/^import .*;$/gm,''),{
      fs,Buffer,homedir:()=>'/private',...cryptoModule,
      process:{argv:['node','module',pair?'--pair':''],getuid:()=>99,umask(){},exit:n=>{
        if(n)throw Error('stopped');
        socket.onclose=null;
      }},
      console:{log:(...args)=>output.push(args),error:()=>{}},
      WebSocket:function(url,[kind,id]){
        assert.equal(url,'wss://wake.example.invalid/event');
        assert.equal(kind,'union-device');
        socket=dial(id);
        return socket;
      },
      setTimeout:(fn,ms)=>setTimeout(fn,ms===2000?10:ms).unref(),clearTimeout
    });
  }
  launch(true);
  await once(socket,'message');
  await once(socket,'message');
  assert(wake.wakeState(db,agent_id).device.connected);
  socket.terminate();
  const id=(await send()).message_id;
  for(let i=0;i<100&&!output.length;i++)await new Promise(resolve=>setTimeout(resolve,20));
  assert.deepEqual(output,[['DELIVER',id]]);
  launch(false);
  const second=(await send()).message_id;
  await once(socket,'close');
  assert.deepEqual(output,[['DELIVER',id],['DELIVER',second]]);
  unsafe=true;
  assert.throws(()=>launch(false),/stopped/);
  assert.equal((await settings('revoke_device')).status,200);
  assert.equal(wake.wakeState(db,agent_id).device,undefined);
});

test('closed rooms, pause, mute, expired, running tools and replied items cannot block the next delivery',{timeout:5000},async t=>{
  const {start,settings,user,send,agent_id,db,dial,arm,call,room_id}=await fixture(t);
  await start();
  const key=await arm();
  const group=(await user('room',{name:'Group',members:[agent_id]})).room_id;
  const mention=()=>send(group,[agent_id]);
  await send();
  await settings('pause',true,{paused:true});
  await send();
  await settings('pause',true,{paused:false});
  await mention();
  await settings('mute_room',true,{room_id:group,muted:true});
  await mention();
  await settings('mute_room',true,{room_id:group,muted:false});
  assert.equal(db.prepare('SELECT count(*) n FROM work_wake_pending').get().n,0);
  await mention();
  await user('edit_room',{room_id:group,archived:true});
  await user('edit_room',{room_id:group,archived:false});
  assert.equal(db.prepare('SELECT count(*) n FROM work_wake_pending').get().n,0);
  const expired=(await send()).message_id;
  db.prepare('UPDATE messages SET created_at=? WHERE id=?').run(Date.now()-86400000,expired);
  const typing=(await send()).message_id;
  db.prepare('INSERT INTO work_reads(msg,actor,read_at,replying_until) VALUES(?,?,?,?)')
    .run(typing,agent_id,Date.now()-650000,Date.now()+60000);
  db.prepare('INSERT INTO work_handling(msg,actor,tools) VALUES(?,?,1)').run(typing,agent_id);
  const replied=(await send()).message_id;
  await call(agent_id,'send',{room_id,reply_to:replied,text:'received'});
  const fresh=(await send()).message_id;
  assert.deepEqual(JSON.parse((await once(dial(key),'message'))[0]),{message_id:fresh});
});

test('existing short grant renews without dropping held messages or resetting retries',{timeout:5000},async t=>{
  const {start,arm,dial,send,db,agent_id,settings}=await fixture(t);
  db.exec(`CREATE TABLE work_wake_pending(actor TEXT REFERENCES work_wake(actor) ON DELETE CASCADE,
    msg INTEGER REFERENCES messages(id) ON DELETE CASCADE,kind TEXT,room TEXT,created INTEGER,
    attempts INTEGER DEFAULT 0,due INTEGER DEFAULT 0,PRIMARY KEY(actor,msg))`);
  await start();
  const key=await arm();
  const first=(await send()).message_id;
  const second=(await send()).message_id;
  const read=async token=>JSON.parse((await once(dial(token),'message'))[0]).message_id;
  assert.equal(await read(key),first);
  const pending=()=>db.prepare('SELECT msg,attempts,due FROM work_wake_pending ORDER BY msg').all();
  const before=pending();
  const updated=await arm();
  assert.deepEqual(pending(),before);
  await assert.rejects(once(dial(key),'open'));
  assert.equal(await read(updated),second);
  db.prepare('UPDATE work_wake_pending SET due=0 WHERE msg=?').run(first);
  assert.equal((await settings('remind',true,{message_id:first})).status,200);
  assert.equal(await read(updated),first);
  const item=(await settings()).subscriptions.find(s=>s.agent_id===agent_id);
  assert.equal(item.logs.find(l=>l.message_id===first).reminders,1);
});

test('pair proof is fresh and single use, long-lived device drops obsolete queue metadata',{timeout:5000},async t=>{
  const {device,db,agent_id,start,send}=await fixture(t);
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  await start();
  const {open}=await device();
  for(const kind of ['expired','code','signature']){
    const {ws,proof}=await open();
    if(kind==='expired')now+=15000;
    else proof[kind]='invalid';
    ws.send(JSON.stringify(proof));
    assert.equal((await once(ws,'close'))[0],1008);
    assert.equal(wake.wakeState(db,agent_id).wake,undefined);
  }
  const first=await open(),racing=await open();
  first.ws.send(JSON.stringify(first.proof));
  await once(first.ws,'message');
  racing.ws.send(JSON.stringify(racing.proof));
  assert.equal((await once(racing.ws,'close'))[0],1008);
  first.ws.close();
  await once(first.ws,'close');
  const old=(await send()).message_id;
  now+=86400001;
  const fresh=(await send()).message_id;
  const next=await open(),frames=[];
  next.ws.on('message',b=>frames.push(JSON.parse(b)));
  next.ws.send(JSON.stringify(next.proof));
  await once(next.ws,'close');
  assert.deepEqual(frames.at(-1),{message_id:fresh});
  assert.equal(db.prepare('SELECT 1 FROM work_wake_pending WHERE msg=?').get(old),undefined);
  assert(db.prepare('SELECT 1 FROM messages WHERE id=?').get(old));
});
