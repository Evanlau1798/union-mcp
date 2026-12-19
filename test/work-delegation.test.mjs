import './enable-work.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {WorkStore} from '../dist/work-store.js';
import {changeProject} from '../dist/work-projects.js';
import {workTools} from '../dist/work-mcp-contracts.js';
import {WorkMcp} from '../dist/work-mcp.js';

async function fixture(t){
  const db=new WorkStore(':memory:');
  t.after(()=>db.close());
  const call=(actor,action,fields={})=>db.call(actor,{action,operation_id:crypto.randomUUID(),...fields});
  const user=(action,fields)=>call('user',action,fields);
  const [a,b,c,d,e,out]=await Promise.all(['a','b','c','d','e','out'].map(async name=>(await user('pair',{name})).agent_id));
  const {room_id}=await user('room',{name:'public',members:[a,b,c,d,e]});
  const {task_id}=await user('task',{agent_id:a,room_id,title:'parent'});
  const child={task_id,agent_id:b,title:'review'};
  return {db,call,user,room_id,task_id,a,b,c,d,e,out,child};
}

test('only closed Work delegate requests are exposed over MCP',()=>{
  const i={context_id:'ctx',action:'delegate',operation_id:crypto.randomUUID(),task_id:'p',agent_id:'b',title:'review'};
  assert(workTools.work.schema.safeParse(i).success);
  for(const extra of [{cwd:'x'},{members:['b']},{action:'delegation'},{room_id:'r'},{limit:3}]){
    assert(!workTools.work.schema.safeParse({...i,...extra}).success);
  }
});

test('owner grants delegation to an assignee for existing peers only, revocation prevents new work',async t=>{
  const {user,call,room_id,task_id,a,b,c,out,child}=await fixture(t);
  await assert.rejects(call(a,'delegate',child));
  await assert.rejects(call(a,'delegation',{task_id,members:[b]}));
  for(const id of [a,'user','codex',out])await assert.rejects(user('delegation',{task_id,members:[id]}));
  await assert.rejects(user('delegate',{...child,agent_id:out}));
  await user('delegation',{task_id,members:[b,c],limit:1});
  await assert.rejects(call(c,'delegate',child));
  const request={...child,operation_id:crypto.randomUUID()};
  const assigned=await call(a,'delegate',request);
  assert.equal(assigned.room_id,room_id);
  assert.deepEqual(await call(a,'delegate',request),assigned);
  await assert.rejects(call(a,'delegate',{...child,agent_id:c}));
  const list=(await call(a,'snapshot')).tasks;
  assert.deepEqual(list.find(v=>v.id===task_id).delegation,{members:[b,c],limit:1});
  assert.equal(list.find(v=>v.id===assigned.task_id).parent_id,task_id);
  assert.equal((await call(c,'snapshot')).tasks.find(v=>v.id===task_id).delegation,undefined);
  await user('delegation',{task_id,members:[]});
  await assert.rejects(call(a,'steer',{task_id:assigned.task_id,text:'override'}));
  const report={task_id:assigned.task_id,text:'done',status:'completed',kind:'result',operation_id:crypto.randomUUID()};
  await call(b,'report',report);
  await call(b,'report',report);
  assert.equal((await call(a,'wait')).messages.filter(m=>m.text==='done').length,1);
  await assert.rejects(call(a,'delegate',{...child,agent_id:c}));
});

test('one level, three live children, cascading stops preserve unconfirmed state and never duplicate',async t=>{
  const {user,call,task_id,b,c,d,e,child}=await fixture(t);
  const children=await Promise.all([b,c,d].map(agent_id=>user('delegate',{...child,agent_id})));
  await assert.rejects(user('delegate',{...child,agent_id:e}));
  const first=children[0].task_id;
  await assert.rejects(user('delegate',{...child,task_id:first,agent_id:e}));
  await assert.rejects(call(b,'pair',{task_id:first,name:'extra'}));
  await call(b,'report',{task_id:first,text:'failed',status:'failed'});
  await user('delegate',{...child,agent_id:e});
  await user('stop',{task_id:children[1].task_id});
  await user('stop',{task_id});
  await user('stop',{task_id});
  await assert.rejects(user('delegate',child));
  const {tasks,messages}=await user('snapshot');
  assert.equal(messages.filter(v=>v.kind==='stop').length,4);
  assert.equal(tasks.filter(v=>v.stop_requested&&v.status==='queued').length,4);
  assert.equal(tasks.find(v=>v.id===first).status,'failed');
});

test('approvals recheck policy and old grants cannot survive member removal',async t=>{
  const {user,call,room_id,a,b,task_id,child}=await fixture(t);
  await user('delegation',{task_id,members:[b]});
  await user('settings',{ask:true});
  const pending=await call(a,'delegate',child);
  assert(pending.pending);
  await user('edit_room',{room_id,members:[a]});
  await user('edit_room',{room_id,members:[a,b]});
  await assert.rejects(user('approve',{id:pending.id,allow:true}));
  await user('approve',{id:pending.id,allow:false});
  assert.equal((await user('snapshot')).tasks.length,1);
});

test('private Codex session delegates only a public title into its linked room and cannot resume across rooms',async t=>{
  const {db,user,call,room_id,b,out}=await fixture(t);
  assert.ok(changeProject(db.db,{action:'register',root:process.cwd(),password:''}));
  const start={cwd:process.cwd(),title:'private input'};
  const {task_id}=await user('develop',{room_id,...start});
  const child={task_id,title:'public assignment',agent_id:b};
  await assert.rejects(user('delegate',{...child,agent_id:out}));
  const assigned=await user('delegate',child);
  const remote=await call(b,'snapshot');
  assert.equal(remote.tasks.find(x=>x.id===assigned.task_id).room_id,room_id);
  assert(!JSON.stringify(remote).includes(task_id));
  assert(!JSON.stringify(remote).includes(start.title));
  assert.equal((await user('snapshot')).tasks.find(x=>x.id===assigned.task_id).parent_id,task_id);
  const thread_id=crypto.randomUUID();
  db.event(task_id,{thread_id,status:'completed',text:'done'});
  await assert.rejects(user('codex_start',{...start,room_id,thread_id}));
  const unlinked=await user('develop',start);
  await assert.rejects(user('delegate',{...child,task_id:unlinked.task_id}));
});

test('busy native cwd skips blocked starts without changing the idle revision, other work still dispatches',async t=>{
  const {user,db,room_id}=await fixture(t);
  const start=cwd=>user('codex_start',{room_id,cwd,title:'build'});
  const first=await start('G:/Repo');
  db.finish(db.claim(),true);
  const blocked=await start('g:/repo');
  const rev=db.revision();
  assert.equal(db.claim(),undefined);
  assert.equal(db.revision(),rev);
  const other=await start('G:/Docs');
  assert.equal(db.claim().task,other.task_id);
  await user('stop',{task_id:first.task_id});
  assert.equal(db.claim().action,'stop');
  db.event(first.task_id,{text:'done',status:'stopped'});
  assert.equal(db.claim().task,blocked.task_id);
});

test('stop cancels an undispatched native turn, deferred steer never overtakes the start',async t=>{
  const {user,call,b,db,room_id}=await fixture(t);
  const start=()=>user('codex_start',{room_id,cwd:'G:/Repo',title:'queued'});
  const first=await start();
  db.finish(db.claim(),true);
  const {task_id}=await start();
  const mention=await user('send',{room_id,task_id,mentions:[b],text:'review'});
  await user('steer',{task_id,text:'follow up'});
  assert.equal(db.claim(),undefined);
  await user('stop',{task_id});
  assert.equal((await user('snapshot')).tasks.find(v=>v.id===task_id).status,'stopped');
  assert.equal((await call(b,'wait')).messages[0]?.id,mention.message_id);
  db.event(first.task_id,{status:'completed',text:'done'});
  assert.equal(db.claim(),undefined);
});

test('delegated peers cannot route around the single level via legacy task or native start',async t=>{
  const {user,call,room_id,child,b,c}=await fixture(t);
  await user('delegate',child);
  await assert.rejects(call(b,'task',{room_id,agent_id:c,title:'another'}));
  await assert.rejects(call(b,'codex_start',{room_id,cwd:'G:/Repo',title:'another'}));
});

test('delegate requires the matching parent context and replays a single approval receipt',async t=>{
  const {db,user,a,b,child,task_id}=await fixture(t);
  const {token}=await user('rotate',{agent_id:a});
  const binding={token,actor:a,taskId:'other'};
  const mcp=new WorkMcp({getContext:()=>({work:binding}),docs:{synchronize(){},assertReady(){}}});
  mcp.store=db;
  mcp.path=process.env.UNION_MCP_WORK_DB;
  await user('delegation',{task_id,members:[b]});
  await user('settings',{ask:true});
  const request={context_id:'ctx',action:'delegate',operation_id:crypto.randomUUID(),...child};
  await assert.rejects(mcp.call(request));
  binding.taskId=task_id;
  const pending=await mcp.call(request);
  assert(pending.pending);
  const result=await user('approve',{id:pending.id,allow:true});
  assert.deepEqual(await mcp.call(request),result);
  assert.equal((await user('snapshot')).tasks.length,2);
});

test('transferring a parent revokes its grant, including pending approvals from the old owner',async t=>{
  const {user,call,task_id,child,a,b}=await fixture(t);
  await user('delegation',{task_id,members:[b]});
  await user('settings',{ask:true});
  const pending=await call(a,'delegate',child);
  const {agent_id}=await user('pair',{name:'replacement',task_id});
  const assigned=(await user('snapshot')).tasks.find(v=>v.id===task_id);
  assert.equal(assigned.agent_id,agent_id);
  assert.equal(assigned.delegation,undefined);
  await assert.rejects(user('approve',{id:pending.id,allow:true}));
  await assert.rejects(call(agent_id,'delegate',child));
});

test('development commands wait for attachment storage and never start when saving fails',async t=>{
  const {db,user}=await fixture(t);
  assert.ok(changeProject(db.db,{action:'register',root:process.cwd(),password:''}));
  const saved=new Set();
  t.mock.method(db.media,'list',id=>saved.has(id)?[{}]:[]);
  let success=false;
  t.mock.method(db.media,'save',async id=>{
    assert.equal(db.claim(),undefined);
    if(success)saved.add(id);
  });
  const input={cwd:process.cwd(),title:'check image',image:'data:image/png;base64,QQ=='};
  await assert.rejects(user('develop',input),/Attachment unavailable/);
  assert.equal(db.claim(),undefined);
  success=true;
  const {task_id}=await user('develop',input);
  assert.equal(db.claim().task,task_id);
});
