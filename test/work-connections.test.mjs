import './enable-work.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkStore } from '../dist/work-store.js';
import { pairInbox } from './work-event-fixture.mjs';
import { changeConnection, botRequest, connections, paired, issueClaim } from '../dist/work-connections.js';

const origin='https://union.example.invalid';
const urlId=url=>new URL(url).pathname.split('/')[2];

test('Bot pairing requires a local decision, pins the approved principal, invalidates stale URLs and sessions',async t=>{
  const store=new WorkStore(':memory:');
  t.after(()=>store.close());
  const {db}=store;
  const {agent_id}=await store.call('user',{operation_id:crypto.randomUUID(),action:'pair',name:'Dots'});
  const other=await store.call('user',{operation_id:crypto.randomUUID(),action:'pair',name:'Muse'});
  const act=(action,url,id=agent_id,claim_id)=>changeConnection(db,origin,{action,agent_id:id,url,claim_id});
  assert.equal(act('create'),true);
  assert.equal(act('create'),false);
  const [{url,status}]=connections(db);
  const id=urlId(url);
  assert.equal(status,'pending');
  assert.equal(act(['confirm'],url),false);
  assert.equal(act('confirm',url),false);
  const claim=issueClaim(db,origin,agent_id,url);
  assert.equal(botRequest(db,id,origin,'one','owner',claim.code)?.claimed,true);
  assert.equal(botRequest(db,id,origin,'two','owner'),undefined);
  assert.equal(paired(db,agent_id,id),false);
  assert.equal(act('confirm',url,agent_id,claim.id),true);
  assert.equal(botRequest(db,id,origin,'two','owner'),undefined);
  assert.equal(botRequest(db,id,origin,'one','owner').confirmed,true);
  assert.equal(paired(db,other.agent_id,id),false);
  assert.equal(paired(db,agent_id,id),true);
  assert.ok(db.prepare('select last_seen from agents where id=?').get(agent_id).last_seen>0);
  assert.equal(act('create',undefined,other.agent_id),true);
  const second=connections(db).find(c=>c.agent_id===other.agent_id).url;
  const reuse=issueClaim(db,origin,other.agent_id,second);
  assert.equal(botRequest(db,urlId(second),origin,'one','owner',reuse.code),undefined);
  assert.equal(act('rotate',url),true);
  assert.equal(act('revoke',url),false);
  assert.equal(paired(db,agent_id,id),false);
  assert.equal(botRequest(db,id,origin,'one'),undefined);
  await assert.rejects(store.call('user',{operation_id:crypto.randomUUID(),action:'rotate',agent_id}));
  assert(act('revoke',connections(db).find(c=>c.agent_id===agent_id).url));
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
  process.env={...prior,UNION_MCP_WORK_DB:file,UNION_MCP_WORK_ROOT:root,UNION_MCP_WORK_TIMING:'1'};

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
  const fresh=await store.call('user',{action:'pair',name:'Fresh',operation_id:crypto.randomUUID()});
  const enroll=fields=>changeConnection(store.db,origin,{agent_id:fresh.agent_id,...fields});
  assert.ok(enroll({action:'create'}));
  const address=()=>connections(store.db).find(c=>c.agent_id===fresh.agent_id);
  const endpoint=address().url;
  const initParams={protocolVersion:'2025-06-18',clientInfo:{name:'not-in-metrics',version:'1.0'},capabilities:{}};
  await rpc(endpoint,'scanner','server/discover');
  await rpc(endpoint,'scanner','initialize',initParams);
  const scan=await rpc(endpoint,'scanner','tools/list');
  assert.equal(address().status,'pending','discovery must not link the first scanner');
  assert.ok(JSON.stringify(scan.tools.find(t=>t.name==='context').inputSchema).includes('claim'));
  assert.equal(await rpc(endpoint,'scanner','tools/call',open),403);
  const {code}=issueClaim(store.db,origin,fresh.agent_id,endpoint);
  const claim={name:'context',arguments:{action:'claim',code}};
  assert.equal(await rpc(endpoint,null,'tools/call',claim),403);
  const wrong=await rpc(origin+'/mcp','normal','tools/call',claim);
  assert.ok(!wrong?.structuredContent?.claimed);
  assert.ok(!JSON.stringify(wrong).includes(code));
  const claimed=await rpc(endpoint,'verified','tools/call',claim);
  assert.equal(claimed.structuredContent?.claimed,true);
  assert.ok(!JSON.stringify(claimed).includes(code));
  assert.equal(address().status,'requested');
  assert.equal(await rpc(endpoint,'verified','tools/call',open),403);
  assert.ok(!(await rpc(endpoint,'verified','tools/call',claim))?.structuredContent?.claimed);
  assert.ok(enroll({action:'confirm',url:endpoint,claim_id:address().claim.id}));
  assert.ok((await rpc(endpoint,'verified','tools/call',open)).structuredContent.context_id);
  assert.equal(await rpc(endpoint,'scanner','tools/call',open),403);
  const {timingReport}=await import('../dist/work-timing.js');
  const getTiming=()=>timingReport(store.db,fresh.agent_id).handshakes;
  await rpc(endpoint,'verified','server/discover');
  await rpc(endpoint,'scanner','initialize');
  const initialized=await rpc(endpoint,'verified','initialize',initParams);
  assert.ok(initialized.protocolVersion);
  const log=getTiming();
  assert.deepEqual(log.map(x=>x.method),['server/discover','initialize','server/discover','initialize']);
  assert.deepEqual(log.map(x=>x.confirmed),[0,0,1,1]);
  assert.equal(log[1].status,200);
  assert.ok(log[1].finished>=log[0].started);
  const report=JSON.stringify(log);
  for(const word of ['not-in-metrics',new URL(endpoint).pathname.split('/')[2],fresh.agent_id,'verified'])
    assert.ok(!report.includes(word));
  assert.ok(enroll({action:'revoke',url:endpoint}));
  assert.equal(await rpc(endpoint,'verified','tools/call',claim),403);
  let context_id;
  for(const name of ['Grok Bot','Claude Duet']){
    const {agent_id}=await store.call('user',{action:'pair',name,operation_id:crypto.randomUUID()});
    const act=(action,url,claim_id)=>changeConnection(store.db,origin,{agent_id,action,url,claim_id});
    assert.ok(act('create'));
    const row=()=>connections(store.db).find(x=>x.agent_id===agent_id);
    const {url}=row();
    assert.equal(await rpc(url,null,'tools/list'),403);
    const list=await rpc(url,name,'tools/list');
    assert.ok(list.tools.some(x=>x.name==='inbox'));
    assert.ok(!JSON.stringify(list.tools.find(x=>x.name==='context')).includes('work_token'));
    assert.equal(await rpc(url,name,'tools/call',open),403);
    assert.equal(await rpc(url,name,'events/subscribe'),403);
    assert.equal(act('confirm',url),false);
    const proof=issueClaim(store.db,origin,agent_id,url);
    assert.equal((await rpc(url,name,'tools/call',{name:'context',arguments:{action:'claim',code:proof.code}})).structuredContent?.claimed,true);
    assert.ok(act('confirm',url,proof.id));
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
  const {url,id}=pairInbox(db,agent_id,origin,'first');
  const row=()=>connections(db)[0];
  const request=(proof,account='user')=>botRequest(db,id,origin,proof,account);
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
import {managedWorkSource,wakeState} from '../dist/work-wake.js';

async function localDashboard(t) {
  const store=new WorkStore(':memory:');
  const previous=process.env.UNION_MCP_WORK_ORIGIN;
  delete process.env.UNION_MCP_WORK_ORIGIN;
  t.after(()=>{store.close();if(previous===undefined)delete process.env.UNION_MCP_WORK_ORIGIN;else process.env.UNION_MCP_WORK_ORIGIN=previous});
  const {agent_id}=await store.call('user',{operation_id:crypto.randomUUID(),action:'pair',name:'Test'});
  const call=async(data,local=true,path='connections',query={})=>{
    const req=Readable.from(data?[JSON.stringify({agent_id,...data})]:[]);req.method=data?'POST':'GET';
    const result={};
    const res={writeHead(status){result.status=status},setHeader(){},end(body){result.body=JSON.parse(body)}};
    assert.ok(await serveWork(store,new URL('http://localhost/api/work/'+path+'?'+new URLSearchParams({agent_id,...query})),req,res,local,()=>false));
    return result;
  };
  return {db:store.db,call,agent_id};
}

test('local pairing can target one managed origin and retains it across receiver and event checks', async t=>{
  const {db,agent_id,call}=await localDashboard(t);
  const second='https://second.example.invalid';
  managedWorkSource.set(db,selected=>[origin,second].includes(selected)?{public_url:selected}:undefined);
  assert.equal((await call({action:'create'})).status,400);
  assert.equal((await call({action:'create',origin:'https://not-managed.example'})).status,400);
  assert.equal((await call({action:'create',origin:second},false)).status,403);
  const create={action:'create',origin:second};
  assert.equal((await call(create,true,'connections',{origin})).status,400);
  assert.equal((await call(create,true,'connections',{agent_id:'different'})).status,400);
  assert.equal(connections(db).length,0);
  const created=await call(create,true,'connections',{origin:second});
  assert.equal(created.status,200);
  const [{url}]=created.body.connections;
  assert.equal(new URL(url).origin,second);
  const {claim_code}= (await call({action:'issue_claim',url})).body;
  assert.ok(claim_code);
  botRequest(db,urlId(url),second,'test','me',claim_code.code);
  const claim_id=claim_code.id;
  assert.equal((await call({action:'confirm',url,origin,claim_id})).status,400);
  assert.equal((await call({action:'confirm',url,claim_id})).status,200);
  assert.equal(wakeState(db,agent_id).paired,true);
  assert.equal((await call(undefined,true,'events')).body.setup_origin,second);
  assert.equal((await call()).body.origin,second);
  assert.deepEqual((await call(undefined,false)).body,{local:false,connections:[]});
  process.env.UNION_MCP_WORK_ORIGIN=origin;
  assert.equal((await call({action:'rotate',url,origin:second})).status,400);
  assert.equal((await call()).body.origin,origin);
});

test('reply wait consent is local, explicit, pinned to one approved generation and can be withdrawn',async t=>{
  const {db,call}=await localDashboard(t);
  managedWorkSource.set(db,()=>({public_url:origin}));
  const [{url}]=(await call({action:'create'})).body.connections;
  const set=(enabled,generation=0,local=true)=>call({action:'reply_wait',url,enabled,generation},local);
  assert.equal((await set(true)).status,400);
  const {claim_code}=(await call({action:'issue_claim',url})).body;
  botRequest(db,urlId(url),origin,'test','me',claim_code.code);
  assert.equal((await call({action:'confirm',url,claim_id:claim_code.id})).status,200);
  assert.equal((await set(true,0,false)).status,403);
  assert.equal((await set("yes")).status,400);
  assert.equal((await set(true,1)).status,400);
  assert.equal((await set(true)).status,200);
  assert.equal((await call()).body.connections[0].reply_wait,true);
  assert.equal((await set(false)).body.connections[0].reply_wait,false);
  assert.equal((await set(true)).status,200);
  botRequest(db,urlId(url),origin,'next','me');
  const {recovery}=(await call()).body.connections[0];
  const recovered=await call({action:'recover',url,request_id:recovery.id});
  assert.equal(recovered.body.connections[0].reply_wait,false);
  assert.equal((await set(true)).status,400);
  assert.equal((await set(true,1)).status,200);
});
test('issuing and redeeming short codes cannot leak, transfer or replay a pairing', async t=>{
  const {db,agent_id,call}=await localDashboard(t);
  let now=Date.now();t.mock.method(Date,'now',()=>now);
  managedWorkSource.set(db,()=>({public_url:origin}));
  const [{url}]=(await call({action:'create'})).body.connections;
  const id=urlId(url);
  const issue=async()=>(await call({action:'issue_claim',url})).body.claim_code;
  const use=code=>botRequest(db,id,origin,'trusted','account',code);
  assert.ok(use()?.claimable);
  assert.equal((await call({action:'confirm',url})).status,400);
  assert.equal((await call({action:'issue_claim',url},false)).status,403);
  assert.equal((await call({action:'issue_claim',url:url+'/'})).status,400);
  const expired=await issue();
  assert.match(expired.code,/^UBOT-[A-F0-9]{4}(-[A-F0-9]{4}){2}$/);
  assert.equal(expired.expires_at,now+300000);
  assert.ok(!JSON.stringify((await call()).body).includes(expired.code));
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM work_claims').all()).includes(expired.code));
  now+=300001;
  assert.equal(use(expired.code),undefined);
  const a=await issue();
  for(let i=0;i<8;i++) assert.equal(use('UBOT-0000-00DE-AA'+(10+i)),undefined);
  assert.equal(use(a.code),undefined);
  const b=await issue(),c=await issue();
  assert.equal(use(b.code),undefined);
  assert.equal(botRequest(db,id,'https://other.example','wrong','account',c.code),undefined);
  assert.ok(use(c.code)?.claimed);
  assert.equal(use(c.code),undefined);
  assert.equal((await call({action:'confirm',url,claim_id:b.id})).status,400);
  now+=300001;
  assert.equal((await call({action:'confirm',url,claim_id:c.id})).status,400);
  const d=await issue();
  assert.ok(use(d.code)?.claimed);
  assert.equal((await call({action:'confirm',url,claim_id:d.id})).status,200);
  assert.ok(paired(db,agent_id,id));
  assert.equal((await call({action:'issue_claim',url})).status,400);
  assert.equal(use(d.code),undefined);
});
test('a pasted pairing instruction is not retained in telemetry, commands or conversations',async()=>{
  const {redactPreview}=await import('../dist/telemetry-redact.js');
  const {redactStoredPreview,redactCliString}=await import('../dist/telemetry-display-redact.js');
  const {clean}=await import('../dist/work-data.js');
  const code='UBOT-B412-E132-BDEF';
  const input='context(action="claim", code="'+code+'")';
  for(const format of [redactCliString,redactStoredPreview,clean,x=>redactPreview({value:x}).preview])
    assert.ok(!format(input).includes(code),format.name);
});
