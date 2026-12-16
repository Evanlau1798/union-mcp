import {changeProject} from '../dist/work-projects.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {WorkStore} from '../dist/work-store.js';

function setup(t){
  const store=new WorkStore(':memory:');
  t.after(()=>store.close());
  assert.ok(changeProject(store.db,{action:'register',root:process.cwd(),password:''}));
  const call=(action,data={},actor='user')=>store.call(actor,{action,operation_id:crypto.randomUUID(),...data});
  return {store,call};
}
test('development sessions keep prompts and streaming items private, publish only intentional summaries',async t=>{
  const {store,call}=setup(t);
  const {agent_id}=await call('pair',{name:'Test'});
  const {room_id}=await call('room',{name:'Group',members:[agent_id]});
  const {task_id}=await call('develop',{room_id,cwd:process.cwd(),title:'private prompt',public_title:'Review'});
  const cmd=store.claim();
  store.finish(cmd,true);
  for(const phase of ['delta','completed'])store.event(task_id,{phase,item_id:'a',kind:'commentary',text:'private '+phase});
  const own=await call('snapshot');
  assert.equal(own.sessions.length,1);
  assert.equal(own.messages.filter(m=>m.kind==='commentary').length,1);
  assert.equal(own.messages.at(-1).text,'private completed');
  await call('publish',{task_id,text:'public summary'});
  const theirs=await call('snapshot',{},agent_id);
  assert.deepEqual(theirs.messages.map(m=>m.text),['Review','public summary']);
  assert.ok(!JSON.stringify(theirs).includes('private'));
  await assert.rejects(call('enqueue',{session_id:own.sessions[0].id,text:'bad'},agent_id));
});
test('queue orders turns, resumes once and pauses after failure',async t=>{
  const {store,call}=setup(t);
  const {task_id}=await call('develop',{cwd:process.cwd(),title:'first'});
  const session_id=(await call('snapshot')).sessions[0].id;
  const first=store.claim(); store.finish(first,true);
  for(const text of ['second','third'])await call('enqueue',{session_id,text});
  const id=(await call('snapshot')).queue[1].id;
  await call('queue_edit',{id,text:'next'});
  await call('queue_move',{id,position:0});
  assert.equal(store.claim(),undefined);
  const thread_id=crypto.randomUUID();
  store.event(task_id,{status:'completed',text:'done',thread_id});
  store.advance();
  store.advance();
  const next=store.claim();
  assert.equal(next.thread_id,thread_id);
  assert.equal(next.title,'next');
  store.finish(next,true);
  store.event(next.task,{text:'failure',status:'failed'});
  store.advance();
  assert.equal(store.claim(),undefined);
  assert.equal((await call('snapshot')).queue[0].text,'second');
});
test('native approval is task bound, single use and expires on recovery',async t=>{
  const {store,call}=setup(t);
  const {task_id}=await call('develop',{cwd:process.cwd(),title:'hello'});
  const id=crypto.randomUUID();
  store.askRuntime(task_id,id,'command',Date.now()+10000);
  await call('native_approve',{id,allow:true});
  await assert.rejects(call('native_approve',{id,allow:true}));
  store.recoverRuntime();
  assert.equal(store.runtimeDecision(id),false);
});
test('project grants are checked before a development turn and writers serialize',async t=>{
  const {store,call}=setup(t);
  await assert.rejects(call('develop',{cwd:'unregistered',title:'test'}));
  const {task_id}=await call('develop',{cwd:process.cwd(),title:'one'});
  await call('develop',{cwd:process.cwd(),title:'two'});
  store.finish(store.claim(),true);
  assert.equal(store.claim(),undefined);
  store.event(task_id,{text:'done',status:'completed'});
  assert.equal(store.claim().title,'two');
});
test('partial tool labels remain readable and hidden approvals fail closed',async t=>{
  const {store,call}=setup(t);
  const {task_id}=await call('develop',{cwd:process.cwd(),title:'review'});
  store.event(task_id,{text:'[running] inspect',kind:'tool',item_id:'1',phase:'started'});
  assert.equal((await call('snapshot')).messages.at(-1).text,'[running] inspect');
  assert.throws(()=>store.askRuntime(task_id,'opaque','uw_'+'a'.repeat(64),Date.now()+5000));
});
test('tool durations and protected detail attach to the same message',async t=>{
  const {store,call}=setup(t);
  const {task_id}=await call('develop',{cwd:process.cwd(),title:'test'});
  store.event(task_id,{text:'[running] inspect',kind:'tool',item_id:'1',phase:'started'});
  store.event(task_id,{text:'[success] inspect',kind:'tool',item_id:'1',phase:'completed',detail:'Duration 9ms'});
  const tools=(await call('snapshot')).messages.filter(m=>m.kind==='tool');
  assert.equal(tools.length,1);
  assert.equal(tools[0].detail,'Duration 9ms');
  assert.equal(tools[0].phase,'completed');
});
test('archiving a project rejects direct and promoted steers and cancels already queued steers, preserving stop',async t=>{
  const {store,call}=setup(t);
  const {session_id,task_id}=await call('develop',{cwd:process.cwd(),title:'first'});
  store.finish(store.claim(),true);
  const {id}=await call('enqueue',{session_id,text:'held'});
  const {message_id}=await call('steer',{task_id,text:'before revoke'});
  const grant=store.db.prepare('SELECT id FROM work_projects').get();
  assert.ok(changeProject(store.db,{action:'archive',id:grant.id,archived:true,password:''}));
  await assert.rejects(call('steer',{task_id,text:'after revoke'}));
  await assert.rejects(call('queue_steer',{id}));
  await assert.rejects(call('enqueue',{session_id,text:'after revoke'}));
  assert.equal(store.claim(),undefined);
  const snap=await call('snapshot');
  assert.equal(snap.queue.length,1);
  assert.equal(snap.messages.find(m=>m.id===message_id).state,'cancelled');
  await call('stop',{task_id});
  assert.equal(store.claim().action,'stop');
});
