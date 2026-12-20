import './enable-work.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkStore } from '../dist/work-store.js';
import { changeConnection, botRequest, connections, paired } from '../dist/work-connections.js';

const origin='https://union.example.invalid';
const urlId=url=>new URL(url).pathname.split('/')[2];

test('Bot pairing requires a local decision, pins the approved principal, invalidates stale URLs and sessions',async t=>{
  const store=new WorkStore(':memory:');
  t.after(()=>store.close());
  const {db}=store;
  const {agent_id}=await store.call('user',{operation_id:crypto.randomUUID(),action:'pair',name:'Dots'});
  const other=await store.call('user',{operation_id:crypto.randomUUID(),action:'pair',name:'Muse'});
  const act=(action,url,id=agent_id)=>changeConnection(db,origin,{action,agent_id:id,url});
  assert.equal(act('create'),true);
  assert.equal(act('create'),false);
  const [{url,status}]=connections(db);
  const id=urlId(url);
  assert.equal(status,'pending');
  assert.equal(act(['confirm'],url),false);
  assert.equal(act('confirm',url),false);
  assert.equal(botRequest(db,id,origin,'one')?.confirmed,false);
  assert.equal(botRequest(db,id,origin,'two'),undefined);
  assert.equal(paired(db,agent_id,id),false);
  assert.equal(act('confirm',url),true);
  assert.equal(botRequest(db,id,origin,'two'),undefined);
  assert.equal(botRequest(db,id,origin,'one').confirmed,true);
  assert.equal(paired(db,other.agent_id,id),false);
  assert.equal(paired(db,agent_id,id),true);
  assert.ok(db.prepare('select last_seen from agents where id=?').get(agent_id).last_seen>0);
  assert.equal(act('create',undefined,other.agent_id),true);
  const second=urlId(connections(db).find(c=>c.agent_id===other.agent_id).url);
  assert.equal(botRequest(db,second,origin,'one'),undefined);
  assert.equal(act('rotate',url),true);
  assert.equal(act('revoke',url),false);
  assert.equal(paired(db,agent_id,id),false);
  assert.equal(botRequest(db,id,origin,'one'),undefined);
  await store.call('user',{operation_id:crypto.randomUUID(),action:'rotate',agent_id});
  assert.deepEqual(connections(db).map(c=>c.agent_id),[other.agent_id]);
  await store.call('user',{operation_id:crypto.randomUUID(),action:'archive_agent',agent_id:other.agent_id,archived:true});
  assert.deepEqual(connections(db),[]);
});

import { generateKeyPairSync,sign } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdirSync,mkdtempSync,rmSync,writeFileSync } from 'node:fs';
import { accessOwner } from '../dist/http-access.js';
import { sha256 } from '../dist/documents.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serveHttp } from '../dist/http-server.js';
import { createHost } from '../dist/server-runtime.js';

test('Access verifies the connector before discovery, isolates contexts, and checks revocation on each call',async t=>{
  const root=mkdtempSync(join(tmpdir(),'bot-test-'));
  const file=join(root,'work.sqlite');

  const prior=process.env;
  process.env={...prior,UNION_MCP_WORK_DB:file,UNION_MCP_WORK_ROOT:root};

  const store=new WorkStore(file);
  const socket=createServer().listen(0,'127.0.0.1');
  await once(socket,'listening');
  const port=socket.address().port;
  await new Promise(r=>socket.close(r));
  const config={port,issuer:'https://test.cloudflareaccess.com',allowed_email:'test@example.org',
    public_url:origin,audience:'test',state_directory:join(root,'state')};
  const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const send=fetch;
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url,config.issuer+'/cdn-cgi/access/certs');
    return Response.json({keys:[{...publicKey.export({format:'jwk'}),kid:'test'}]});
  });
  const jwt=client=>{
    const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
    const body=enc({alg:'RS256',kid:'test'})+'.'+enc({iss:config.issuer,email:config.allowed_email,
      aud:'test',exp:Date.now()/1000+600,oauth:{client_id:client,client_redirect_uri:"https://callback.example.org"},identity_nonce:crypto.randomUUID()});
    return body+'.'+sign('RSA-SHA256',Buffer.from(body),privateKey).toString('base64url');
  };
  const host=createHost({stateDirectory:config.state_directory});
  const legacy=[];
  for(const label of ['verified','changed','missing','malformed','empty']){
    const {agent_id}=await store.call('user',{action:'pair',name:label,operation_id:crypto.randomUUID()});
    const id=sha256(label).slice(0,48),key=sha256(id);
    legacy.push({label,id,agent_id});
    if(label==='missing')continue;
    const dir=join(config.state_directory,'bots',key);
    mkdirSync(dir,{recursive:true});
    const owner=(label==='changed'?'somebody':accessOwner(config))+':'+key;
    writeFileSync(join(dir,'state.json'),label==='malformed'?'{':JSON.stringify({
      version:1,jobs:{},operations:label==='empty'?{}:{one:{owner}}}));
  }
  connections(store.db);
  for(const {label,id,agent_id} of legacy)
    store.db.prepare('INSERT INTO work_connections(actor,id,origin,proof,paired_at) VALUES(?,?,?,?,1)')
      .run(agent_id,id,origin,label);
  const service=await serveHttp(host,config);
  t.after(async()=>{await service.close();await host.shutdown();store.close();process.env=prior;rmSync(root,{force:true,recursive:true,maxRetries:3})});
  const rpc=async(url,client,method,params={})=>{
    const res=await send(url.replace(origin,'http://127.0.0.1:'+port),{
      method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream',
        'cf-access-jwt-assertion':client?jwt(client):'bad'},
      body:JSON.stringify({jsonrpc:'2.0',method,id:1,params})});
    return res.ok?(await res.json()).result:res.status;
  };
  const open={name:'context',arguments:{action:'open',task:'inbox',inbox_after:0}};
  for(const {label,id,agent_id} of legacy){
    const url=origin+'/bots/'+id+'/mcp';
    assert.equal(await rpc(url,'new-'+label,'tools/call',open),403);
    const row=()=>connections(store.db).find(c=>c.agent_id===agent_id);
    assert.equal(!!row().recovery,label==='verified',label);
    if(label==='verified'){
      assert.equal(await rpc(url,null,'tools/list'),403);
      assert.equal(row().issue.code,'CONNECTOR_CHANGED');
      assert.ok(changeConnection(store.db,origin,{agent_id,action:'recover',url,request_id:row().recovery.id}));
      assert.ok((await rpc(url,'new-'+label,'tools/call',open)).structuredContent.context_id);
    }
  }
  let context_id;
  for(const name of ['Grok Bot','Claude Duet']){
    const {agent_id}=await store.call('user',{action:'pair',name,operation_id:crypto.randomUUID()});
    const act=(action,url)=>changeConnection(store.db,origin,{agent_id,action,url});
    assert.ok(act('create'));
    const row=()=>connections(store.db).find(x=>x.agent_id===agent_id);
    const {url}=row();
    assert.equal(await rpc(url,null,'tools/list'),403);
    const list=await rpc(url,name,'tools/list');
    assert.ok(list.tools.some(x=>x.name==='inbox'));
    assert.ok(!JSON.stringify(list.tools.find(x=>x.name==='context')).includes('work_token'));
    assert.equal(await rpc(url,name,'tools/call',open),403);
    assert.equal(await rpc(url,name,'events/subscribe'),403);
    assert.ok(act('confirm',url));
    assert.equal(await rpc(url,'wrong','tools/call',open),403);
    await rpc(url,name,'tools/list');
    assert.equal(row().opened_at,undefined,'discovery alone is not a successful Work open');
    const result=await rpc(url,name,'tools/call',open);
    assert.ok(result.structuredContent?.context_id,JSON.stringify(result.structuredContent?.code));
    const first=row().opened_at;
    assert.ok(first>=row().paired_at,'record the first successful Work context for this pairing');
    if(name==='Grok Bot'){
      assert.equal(await rpc(url,'wrong','tools/call',open),403);
      assert.equal(row().issue?.code,'CONNECTOR_CHANGED');
      const candidate=row().recovery;
      assert.ok(candidate?.id);
      assert.equal(await rpc(url,'conflict','tools/call',open),403);
      assert.equal(row().recovery.id,candidate.id);
      const decide=(action,request_id)=>changeConnection(store.db,origin,{agent_id,action,url,request_id});
      assert.equal(decide('recover','wrong'),false);
      assert.equal(decide('reject',candidate.id),true);
      assert.equal(decide('recover',candidate.id),false);
      assert.equal(await rpc(url,'renewed','tools/call',open),403);
      assert.ok(decide('recover',row().recovery.id));
      assert.equal(paired(store.db,agent_id,urlId(url),0),false);
      assert.equal(paired(store.db,agent_id,urlId(url),1),true);
      assert.ok(!row().recovery&&!row().issue);
      assert.equal(await rpc(url,name,'tools/call',open),403);
      assert.equal(row().recovery,undefined);
      const closeOld={name:'task_close',arguments:{context_id:result.structuredContent.context_id}};
      assert.equal((await rpc(url,'renewed','tools/call',closeOld)).isError,true);
      assert.equal(row().opened_at,undefined,'the old connector and a failed call must not verify a new connector');
      const {room_id}=await store.call('user',{action:'room',peer_id:agent_id,operation_id:crypto.randomUUID()});
      const {message_id}=await store.call('user',{action:'send',room_id,text:'private pending message',operation_id:crypto.randomUUID()});
      const resumed=await rpc(url,'renewed','tools/call',{name:'context',arguments:{action:'open',task:'verify'}});
      assert.equal(resumed.structuredContent?.work_hint,1,'a connection check can report the pending count');
      assert.ok(!JSON.stringify(resumed).includes('private pending message'),'checking the connection must not disclose inbox contents');
      assert.equal(store.db.prepare('SELECT 1 FROM work_reads WHERE actor=? AND msg=?').get(agent_id,message_id),undefined);
      assert.equal(store.db.prepare('SELECT 1 FROM work_handling WHERE actor=? AND msg=?').get(agent_id,message_id),undefined);
      assert.ok(row().opened_at>first,'a normal open without inbox polling also verifies the connection');
      assert.ok(resumed.structuredContent?.context_id);
      result.structuredContent.context_id=resumed.structuredContent.context_id;
    }
    assert.ok(host.inspectRuntimeSnapshot().contexts.some(c=>c.context_id===result.structuredContent.context_id&&c.task==='[Work]'));
    if(context_id){
      const close={name:'task_close',arguments:{context_id}};
      assert.equal((await rpc(url,name,'tools/call',close)).isError,true);
      assert.equal((await rpc(origin+'/mcp',name,'tools/call',close)).isError,true);
      await host.adminCloseContext(context_id);
      assert.equal(host.inspectRuntimeSnapshot().contexts.find(c=>c.context_id===context_id).state,'closed');
      await host.emergencyFreeze();
      assert.ok(!host.inspectRuntimeSnapshot().contexts.some(c=>c.state==='active'));
      assert.ok(act('revoke',url));
      assert.equal(await rpc(url,name,'tools/call',open),403);
    }
    context_id=result.structuredContent.context_id;
  }
});

import { serveWork } from '../dist/dashboard-work.js';

test('recovery binds account, connection and expiry and never recycles an old proof',async t=>{
  const store=new WorkStore(':memory:');
  t.after(()=>store.close());
  const {db}=store;
  const {agent_id}=await store.call('user',{operation_id:crypto.randomUUID(),action:'pair',name:'Monitor'});
  const act=(action,url,request_id)=>changeConnection(db,origin,{action,agent_id,url,request_id});
  assert.ok(act('create'));
  const row=()=>connections(db)[0];
  const {url}=row(),id=urlId(url);
  const request=(proof,account='user')=>botRequest(db,id,origin,proof,account);
  request('first');
  assert.ok(act('confirm',url));
  assert.equal(request('second','other'),undefined);
  assert.equal(row().recovery,undefined);
  assert.equal(row().issue?.code,'ACCOUNT_MISMATCH');
  request('second');
  const {id:pending,expires_at}=row().recovery;
  t.mock.method(Date,'now',()=>expires_at);
  assert.equal(act('recover',url,pending),false);
  assert.ok(request('first').confirmed);
  request('second');
  const replacement=row().recovery.id;
  assert.notEqual(replacement,pending);
  assert.ok(act('recover',url,replacement));
  assert.equal(act('recover',url,replacement),false);
  assert.equal(request('first'),undefined);
  assert.equal(row().recovery,undefined);
  assert.equal(request('second').generation,1);
  assert.equal(row().url,url);
});
import { Readable } from 'node:stream';

test('the dashboard limits pairing to the local host and can retire a connection after the origin changes',async t=>{
  const store=new WorkStore(':memory:');
  const previous=process.env.UNION_MCP_WORK_ORIGIN;
  t.after(()=>{store.close();if(previous===undefined)delete process.env.UNION_MCP_WORK_ORIGIN;else process.env.UNION_MCP_WORK_ORIGIN=previous});
  const {agent_id}=await store.call('user',{operation_id:crypto.randomUUID(),action:'pair',name:'Test'});
  const call=async(local,action,url)=>{
    const req=Readable.from([JSON.stringify({action,agent_id,url})]);req.method=action?'POST':'GET';
    const result={};
    const res={writeHead(status){result.status=status},setHeader(){},end(body){result.body=JSON.parse(body)}};
    assert.ok(await serveWork(store,new URL('http://localhost/api/work/connections'),req,res,local,()=>false));
    return result;
  };
  process.env.UNION_MCP_WORK_ORIGIN='http://bad.example';
  assert.equal((await call(true,'create')).status,400);
  process.env.UNION_MCP_WORK_ORIGIN=origin;
  const [{url}]=(await call(true,'create')).body.connections;
  assert.equal((await call(false,'revoke',url)).status,403);
  assert.deepEqual((await call(false)).body,{local:false,connections:[]});
  process.env.UNION_MCP_WORK_ORIGIN='https://replacement.example';
  assert.equal((await call(true)).body.connections[0].url,url);
  assert.equal((await call(true,'confirm',url)).status,400);
  const [next]=(await call(true,'rotate',url)).body.connections;
  assert.equal(new URL(next.url).origin,process.env.UNION_MCP_WORK_ORIGIN);
  assert.notEqual(urlId(url),urlId(next.url));
});
