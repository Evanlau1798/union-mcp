import './enable-work.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {WorkStore} from '../dist/work-store.js';
import {serveWork} from '../dist/dashboard-work.js';
import {botRequest,connections,changeConnection,paired} from '../dist/work-connections.js';
import {WorkEvents,issueEventTicket,activeEvents} from '../dist/work-events.js';
import {claimInbox,confirmEventClient} from './work-event-fixture.mjs';
import {managedWorkSource} from '../dist/work-wake.js';

const origin='https://test-channel.invalid';
function fixture(t) {
  const store=new WorkStore(':memory:'),db=store.db;
  const old=process.env.UNION_MCP_WORK_ORIGIN;
  delete process.env.UNION_MCP_WORK_ORIGIN;
  t.after(()=>{
    if(old===undefined)delete process.env.UNION_MCP_WORK_ORIGIN;else process.env.UNION_MCP_WORK_ORIGIN=old;
    store.close();
  });
  managedWorkSource.set(db,selected=>selected===origin?{public_url:origin}:undefined);
  const user=body=>store.call('user',{operation_id:randomUUID(),...body});
  async function post(body,local=true,route='') {
    const req=Object.assign(Readable.from([JSON.stringify(body)]),{method:'POST'});
    const result={};
    const res=Object.assign(new EventEmitter(),{writeHead(status){result.status=status},end(bytes){result.body=JSON.parse(bytes)}});
    await serveWork(store,new URL(origin+'/api/work'+route),req,res,local,()=>true);
    return result;
  }
  const create=(extra={})=>({action:'pair',name:'ChatGPT Dots',platform:'ChatGPT Dots',operation_id:randomUUID(),...extra});
  return {store,db,user,post,create};
}
test('manual credentials are usable Work clients without a platform claim or an event subscription',async t=>{
  const {store,user,db}=fixture(t);
  const manual=await user({action:'pair',name:'Check',platform:'ChatGPT Dots'});
  assert.equal(store.authenticate(manual.token),manual.agent_id);
  const agent=(await user({action:'snapshot'})).agents.find(a=>a.id===manual.agent_id);
  assert.equal(agent.platform,'Work client');
  assert.throws(()=>issueEventTicket(db,manual.agent_id),{code:'INVALID_ARGUMENT'});
  assert.equal(new WorkEvents(db,'test').epoch(manual.agent_id),'');
  const rotated=await user({action:'rotate',agent_id:manual.agent_id});
  assert.equal(store.authenticate(rotated.token),manual.agent_id);
  assert.throws(()=>store.authenticate(manual.token));
});
test('the dashboard will not issue platform credentials without a usable local channel',async t=>{
  const {db,post,create}=fixture(t);
  for(const platform of ['ChatGPT Dots','Dots','CHATGPT_DOTS','Muse','custom']){
    assert.equal((await post(create({platform}))).status,400);
  }
  assert.equal((await post(create({origin}),false)).status,403);
  assert.equal((await post(create({origin:'https://another.invalid'}))).status,400);
  assert.equal((await post(create({origin,task_id:randomUUID()}))).status,400);
  assert.equal(db.prepare("SELECT count(*) n FROM agents WHERE id NOT IN ('user','codex')").get().n,0);
});
test('a platform inbox is reserved atomically without token fallback and requires local confirmation',async t=>{
  const {db,post,user,create}=fixture(t);
  const request=create({origin});
  const result=await post(request);
  assert.equal(result.status,200);
  assert.ok(result.body.agent_id);
  assert(!('token' in result.body),'a channel-only inbox cannot authenticate with a manual token');
  const {agent_id}=result.body;
  assert.deepEqual((await post(request)).body,result.body);
  const links=connections(db);
  assert.equal(links.length,1);
  const [{url,status}]=links;
  assert.equal(status,'pending');
  const id=new URL(url).pathname.split('/')[2];
  const events=new WorkEvents(db,'fixture');
  assert.equal(events.epoch(agent_id),'');
  assert.throws(()=>issueEventTicket(db,agent_id));
  const change=body=>post({agent_id,url,...body},true,'/connections');
  const {body:{claim_code}}=await change({action:'issue_claim'});
  assert.equal(botRequest(db,id,origin,'fixture','me',claim_code.code)?.claimed,true);
  assert.equal(events.epoch(agent_id),'');
  assert(!paired(db,agent_id,id));
  assert.equal((await change({action:'confirm',claim_id:claim_code.id})).status,200);
  assert(paired(db,agent_id,id));
  assert(events.epoch(agent_id));
  assert.throws(()=>issueEventTicket(db,agent_id),'protected connectors subscribe with their bound identity');
  assert.equal((await user({action:'snapshot'})).agents.find(a=>a.id===agent_id).channel_only,1);
  await assert.rejects(user({action:'rotate',agent_id}),{code:'INVALID_ARGUMENT'});
  assert.equal((await change({action:'revoke'})).status,200);
  assert.equal(events.epoch(agent_id),'');
  assert(!paired(db,agent_id,id));
  await assert.rejects(user({action:'rotate',agent_id}));
  assert.throws(()=>issueEventTicket(db,agent_id));
  assert.deepEqual((await post(request)).body,result.body);
  assert.equal(connections(db).length,0);
});
test('upgrading a manual identity cannot revive its credential or an old unclaimed event subscription',async t=>{
  const {store,db,user}=fixture(t);
  const {agent_id,token}=await user({action:'pair',name:'Existing'});
  const service=new WorkEvents(db,'fixture');
  db.prepare("INSERT INTO work_event_links(ticket,actor,expires,id,kind) VALUES('old',?,?, 's1','work.mentioned')")
    .run(agent_id,Date.now()+10000);
  assert.deepEqual(activeEvents(db,agent_id),[]);
  assert(changeConnection(db,origin,{action:'create',agent_id}));
  assert.throws(()=>store.authenticate(token));
  const [{url}]=connections(db);
  assert.equal(service.epoch(agent_id),'');
  assert(changeConnection(db,origin,{action:'revoke',agent_id,url}));
  assert.throws(()=>store.authenticate(token));
  assert.equal(db.prepare('SELECT count(*) n FROM work_event_links WHERE actor=?').get(agent_id).n,0);
});
test('replacing a legacy channel with a claim abandons manual token waits before they can retrieve messages',async t=>{
  const {db,store,user}=fixture(t);
  const {agent_id,token}=await user({action:'pair',name:'Legacy'});
  const {url,id}=confirmEventClient(db,agent_id,origin,'matched');
  assert.equal(botRequest(db,id,origin,'matched')?.confirmed,true);
  assert.ok(issueEventTicket(db,agent_id).ticket);
  const {room_id}=await user({action:'room',peer_id:agent_id});
  const pending=store.wait(store.authenticate(token),{wait_ms:1500});
  assert(changeConnection(db,origin,{action:'rotate',agent_id,url}));
  await user({action:'send',room_id,text:'After change'});
  await assert.rejects(pending,{code:'INVALID_ARGUMENT'});
  assert.throws(()=>store.authenticate(token));
  assert.equal(store.hint(agent_id),1);
});
for(const requested of [false,true]) test('an unclaimed legacy '+(requested?'request':'address')+' cannot be confirmed or receive events',async t=>{
  const {db,store,user,post}=fixture(t);
  const {agent_id,token}=await user({action:'pair',name:'Unfinished'});
  const id='a'.repeat(48),url=origin+'/bots/'+id+'/mcp';
  db.prepare('INSERT INTO work_connections(actor,id,origin,proof,requested_at) VALUES(?,?,?,?,?)')
    .run(agent_id,id,origin,requested?'scanner':null,requested?Date.now():null);
  const change=fields=>post({agent_id,url,...fields},true,'/connections');
  if(!requested){
    assert.equal(botRequest(db,id,origin,'scanner','me'),undefined);
    assert.equal(connections(db)[0].requested_at,undefined);
  }
  assert.equal((await change({action:'confirm'})).status,400);
  assert.equal((await change({action:'confirm',claim_id:randomUUID()})).status,400);
  assert.equal((await change({action:'issue_claim'})).status,400);
  assert.equal(botRequest(db,id,origin,'scanner','me'),undefined);
  assert.equal(paired(db,agent_id,id),false);
  assert.throws(()=>issueEventTicket(db,agent_id));
  assert.equal(store.authenticate(token),agent_id,'viewing or refusing an upgrade must not revoke the existing manual token');
  assert.equal((await change({action:'rotate'})).status,200);
  assert.throws(()=>store.authenticate(token));
  const next=connections(db)[0].url;
  assert.notEqual(next,url);
  assert.equal(botRequest(db,id,origin,'scanner','me'),undefined);
  const {body:{claim_code}}=await change({url:next,action:'issue_claim'});
  assert.equal(botRequest(db,new URL(next).pathname.split('/')[2],origin,'owner','me',claim_code.code)?.claimed,true);
  assert.equal((await change({action:'confirm',url:next,claim_id:claim_code.id})).status,200);
  assert.throws(()=>issueEventTicket(db,agent_id));
  assert.ok(new WorkEvents(db,'fixture').epoch(agent_id));
});
for(const byDashboard of [true,false])test('a task-scoped credential cannot acquire a platform label via '+(byDashboard?'dashboard':'store'),async t=>{
  const {user,post,create}=fixture(t);
  const {agent_id}=await user({action:'pair',name:'Parent'});
  const {room_id}=await user({action:'room',name:'Team',members:[agent_id]});
  const {task_id}=await user({action:'task',room_id,agent_id,title:'Read'});
  assert.ok(task_id);
  if(byDashboard)assert.equal((await post(create({task_id}))).status,400);
  const input=create({task_id,platform:byDashboard?'Work client':'ChatGPT Dots'});
  const child=byDashboard?(await post(input)).body:await user(input);
  assert.equal((await user({action:'snapshot'})).agents.find(a=>a.id===child.agent_id)?.platform,'Work client');
});
test('the conversation chooser gets only current private-message availability, not history or credentials',async t=>{
  const {user,store,db}=fixture(t);
  const a=await user({action:'pair',name:'Name is private',platform:'Muse',origin});
  const {agent_id:id}=a;
  const other=await user({action:'pair',name:'Manual'});
  const lookup=async()=>{
    let result;
    const res=Object.assign(new EventEmitter(),{writeHead(code){assert.equal(code,200)},end(bytes){result=JSON.parse(bytes)}});
    await serveWork(store,new URL(origin+'/api/work/events?summary=dm'),{method:'GET'},res,false,()=>true);
    assert.deepEqual(Object.keys(result),['receivers']);
    assert.equal(result.receivers[other.agent_id],undefined);
    assert.deepEqual(Object.keys(result.receivers),[id]);
    return result.receivers[id];
  };
  assert.equal(await lookup(),'unpaired');
  const [{url}]=connections(db);
  assert(claimInbox(db,id,origin,'first','me',url).confirm());
  assert.equal(await lookup(),'inactive');
  const {room_id:group}=await user({action:'room',name:'Not DM',members:[id]});
  db.prepare("INSERT INTO work_event_links(ticket,actor,expires,id,kind,room) VALUES('auto:private',?,?,'link','work.direct_message',?)")
    .run(id,Date.now()+60000,group);
  assert.equal(await lookup(),'inactive','room-bound grants never enable unrelated private messages');
  db.exec("UPDATE work_event_links SET room=NULL");
  assert.equal(await lookup(),'subscribed');
  const {room_id:dm}=await user({action:'room',peer_id:id});
  assert.equal(await lookup(),'subscribed');
  db.prepare("INSERT INTO work_waiting VALUES(?,'owner',?)").run(id,Date.now()+10000);
  assert.equal(await lookup(),'waiting');
  db.prepare("INSERT INTO work_silent(actor,room) VALUES(?,'')").run(id);
  assert.equal(await lookup(),'paused');
  const source=managedWorkSource.get(db);
  managedWorkSource.set(db,()=>undefined);
  assert.equal(await lookup(),'unavailable','a missing channel takes priority over a paused or waiting listener');
  managedWorkSource.set(db,source);
  db.exec("DELETE FROM work_silent; DELETE FROM work_waiting;");
  db.prepare('UPDATE work_event_links SET room=?').run(group);
  assert.equal(await lookup(),'inactive');
  db.prepare('UPDATE work_event_links SET room=?').run(dm);
  assert.equal(await lookup(),'subscribed');
  db.exec("UPDATE work_event_links SET expires=1");
  assert.equal(await lookup(),'inactive');
  assert(changeConnection(db,origin,{action:'revoke',agent_id:id,url}));
  assert.equal(await lookup(),'unpaired');
});
test('an old manual label with a dedicated address remains manageable by the owner only',async t=>{
  const {user,store,db}=fixture(t);
  const {agent_id:id}=await user({action:'pair',name:'Migrating'});
  const agent=async()=>(await user({action:'snapshot'})).agents.find(a=>a.id===id);
  assert.equal((await agent()).has_connection,0);
  const {url}=confirmEventClient(db,id,origin);
  assert.equal((await agent()).has_connection,1);
  assert.equal((await agent()).channel_only,0);
  assert.equal((await store.call(id,{action:'snapshot'})).agents.find(a=>a.id===id).has_connection,undefined);
  assert(changeConnection(db,origin,{agent_id:id,url,action:'revoke'}));
  assert.equal((await agent()).has_connection,0);
});
test('the Work snapshot identifies legacy task tokens as manual clients without changing the stored name or role',async t=>{
  const {user,store,db}=fixture(t);
  const {agent_id}=await user({action:'pair',name:'Owner'});
  const {room_id}=await user({action:'room',name:'Team',members:[agent_id]});
  const {task_id}=await user({action:'task',room_id,agent_id,title:'Read'});
  const {agent_id:child}=await user({action:'pair',name:'Verifier',task_id});
  db.prepare("UPDATE agents SET platform='ChatGPT Dots' WHERE id=?").run(child);
  for(const actor of ['user',child]){
    const snapshot=await store.call(actor,{action:'snapshot'});
    const agent=snapshot.agents.find(a=>a.id===child);
    assert.equal(agent.name,'Verifier');
    assert.equal(agent.platform,'Work client');
    assert.equal(agent.scope,actor==='user'?task_id:undefined);
  }
  assert.equal(db.prepare('SELECT platform FROM agents WHERE id=?').get(child).platform,'ChatGPT Dots');
});
test('revoking an inbox takes priority over muted and pending notification states',async t=>{
  const {user,db}=fixture(t);
  const {directReceivers,roomReceivers}=await import('../dist/dashboard-work-settings.js');
  const {agent_id:id}=await user({action:'pair',name:'Inbox',platform:'Muse',origin});
  const [{url}]=connections(db);
  assert(claimInbox(db,id,origin,'test','owner',url).confirm());
  const {room_id}=await user({action:'room',peer_id:id});
  const state=()=>[directReceivers({db})[id],roomReceivers({db},room_id)[id]];
  db.prepare("INSERT INTO work_silent(actor,room) VALUES(?,'')").run(id);
  db.prepare("INSERT INTO work_waiting VALUES(?,'owner',?)").run(id,Date.now()+60000);
  assert.deepEqual(state(),['paused','paused']);
  const source=managedWorkSource.get(db);
  managedWorkSource.set(db,()=>undefined);
  assert.deepEqual(state(),['unavailable','unavailable']);
  managedWorkSource.set(db,source);
  assert(changeConnection(db,origin,{action:'revoke',agent_id:id,url}));
  assert.deepEqual(state(),['unpaired','unpaired']);
  db.exec("DELETE FROM work_silent");
  assert.deepEqual(state(),['unpaired','unpaired']);
});
test('overview attention links reveal counts and receiver issues without exposing approval payloads',async t=>{
  const {user,store,db}=fixture(t);
  const {agent_id:id}=await user({action:'pair',name:'Preview',platform:'Muse',origin});
  db.prepare('INSERT INTO approvals VALUES(?,?,?,?,?,?)').run('private-id',id,'write','private request',Date.now(),'private body');
  const get=async()=>{
    let result;
    const res=Object.assign(new EventEmitter(),{writeHead(code){assert.equal(code,200)},end(bytes){result=JSON.parse(bytes)}});
    await serveWork(store,new URL(origin+'/api/work/events?summary=attention'),{method:'GET'},res,true,()=>true);
    return result;
  };
  assert.deepEqual(await get(),{approvals:1,issues:[{id,name:'Preview',state:'unpaired'}]});
  const [{url}]=connections(db);
  assert(claimInbox(db,id,origin,'one','user',url).confirm());
  db.prepare("INSERT INTO work_waiting VALUES(?,'owner',?)").run(id,Date.now()+60000);
  db.exec('DELETE FROM approvals');
  assert.deepEqual(await get(),{approvals:0,issues:[]});
});
