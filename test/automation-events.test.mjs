import './enable-work.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture,params} from './work-webhook-fixture.mjs';
import {installScheduler,changeRule,findRule} from '../dist/scheduler/store.js';
import {updateControl} from '../dist/scheduler/control.js';
import {head,tick} from '../dist/scheduler/runner.js';
import {isSourceEnabled,linkTaskLineage,setSourceEnabled} from '../dist/scheduler/events.js';

process.env.UNION_MCP_WAKE_COORDINATION='enforce';

async function lab(t){
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  const {db,actor,other,room,user,store,fake}=f;
  installScheduler(db);
  const {room_id:group}=await user('room',{name:'Eng',members:[actor,other]});
  const createEventRule=(opts={})=>{
    const trigger={type:'event',source:'work.task_completed',...opts.trigger};
    const body={operation_id:randomUUID(),title:opts.title??'On task done',trigger,
      ...(opts.target?{target:opts.target,limit:opts.limit??10,expires:opts.expires??fake.now+86400000}:{limit:opts.limit,expires:opts.expires})};
    const draft=changeRule(db,undefined,'create',body,true);
    return changeRule(db,draft.id,'action',{action:'enable',expected_version:draft.version,operation_id:randomUUID()},true,()=>true,true);
  };
  return {...f,group,createEventRule};
}

test('UX60 event deadline ends an idle rule without creating a delivery',async t=>{
  const {db,createEventRule,fake}=await lab(t), deadline=fake.now+60000;
  const r=createEventRule({expires:deadline});
  assert.equal(head(db,true,fake.now),deadline);
  assert.equal(tick(db,'tester',deadline-1),0);
  tick(db,'tester',deadline);
  assert.equal(findRule(db,r.id).state,'ended');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM automation_runs WHERE rule_id=?').get(r.id).n,0);
});

test('task completion event fires strictly once, ignores chat text and non-completed states, and never fires retroactively',async t=>{
  const {db,store,user,actor,other,group,fake,createEventRule}=await lab(t);
  // Pre-existing completed task before rule creation must not trigger retroactively
  const {task_id:oldTask}=await user('task',{room_id:group,agent_id:actor,title:'Old work'});
  await store.call(actor,{action:'report',task_id:oldTask,status:'completed',text:'Done early',operation_id:randomUUID()});

  const rule=createEventRule({trigger:{room_id:group,agent_id:actor}});
  assert.equal(rule.state,'active');
  assert.equal(rule.next_at,null);
  assert.equal(head(db),undefined);
  assert.equal(tick(db,'owner',fake.now),0);

  // Ordinary chat text containing "完成" / "completed" and failed/stopped tasks never trigger
  await user('send',{room_id:group,text:'這個任務已經完成 completed'});
  const {task_id:failedTask}=await user('task',{room_id:group,agent_id:actor,title:'Fail work'});
  await store.call(actor,{action:'report',task_id:failedTask,status:'failed',text:'Boom',operation_id:randomUUID()});
  const {task_id:otherAgentTask}=await user('task',{room_id:group,agent_id:other,title:'Other agent'});
  await store.call(other,{action:'report',task_id:otherAgentTask,status:'completed',text:'Other done',operation_id:randomUUID()});
  tick(db,'owner',fake.now+100);
  assert.equal(findRule(db,rule.id).used,0);
  assert.equal(db.prepare('SELECT count(*) n FROM automation_runs WHERE rule_id=?').get(rule.id).n,0);

  // Genuine committed transition to completed triggers strictly once
  const {task_id:goodTask}=await user('task',{room_id:group,agent_id:actor,title:'Real work'});
  await store.call(actor,{action:'report',task_id:goodTask,status:'running',text:'Working',operation_id:randomUUID()});
  assert.equal(tick(db,'owner',fake.now+200),0);
  await store.call(actor,{action:'report',task_id:goodTask,status:'completed',text:'Finished',operation_id:randomUUID()});
  assert.equal(head(db),0);
  assert.equal(tick(db,'owner',fake.now+300),1);
  assert.equal(findRule(db,rule.id).used,1);
  // Repeated ticks and duplicate event insert never fire a second time
  assert.equal(head(db),undefined);
  assert.equal(tick(db,'owner',fake.now+400),0);
  assert.equal(db.prepare('SELECT count(*) n FROM automation_runs WHERE rule_id=?').get(rule.id).n,1);
});

test('pause and global pause skip intervening task completions without retroactive replay',async t=>{
  const {db,store,user,actor,group,fake,createEventRule}=await lab(t);
  const rule=createEventRule({trigger:{room_id:group}});
  const paused=changeRule(db,rule.id,'action',{action:'pause',expected_version:rule.version,operation_id:randomUUID()},true);
  const {task_id:duringPause}=await user('task',{room_id:group,agent_id:actor,title:'While paused'});
  await store.call(actor,{action:'report',task_id:duringPause,status:'completed',text:'Done',operation_id:randomUUID()});
  const resumed=changeRule(db,paused.id,'action',{action:'enable',expected_version:paused.version,operation_id:randomUUID()},true);
  assert.equal(tick(db,'owner',fake.now+100),0);
  assert.equal(findRule(db,resumed.id).used,0);

  // Global pause also suppresses completions while paused and does not replay after global resume
  const ctrlP=updateControl(db,{action:'pause',expected_version:1,operation_id:randomUUID()},true);
  const {task_id:duringGlobal}=await user('task',{room_id:group,agent_id:actor,title:'While global paused'});
  await store.call(actor,{action:'report',task_id:duringGlobal,status:'completed',text:'Done',operation_id:randomUUID()});
  assert.equal(head(db),undefined);
  updateControl(db,{action:'resume',expected_version:ctrlP.version,operation_id:randomUUID()},true);
  assert.equal(tick(db,'owner',fake.now+200),0);
  assert.equal(findRule(db,resumed.id).used,0);
});

test('automation-origin tasks are excluded by default, cycles and depth limits are blocked, and source switch is local-only',async t=>{
  const {db,store,user,actor,room,group,fake,createEventRule}=await lab(t);
  const defaultRule=createEventRule({title:'Default excludes auto',trigger:{room_id:group}});
  const chainRule=createEventRule({title:'Chain allows depth 2',trigger:{room_id:group,allow_automation:true,max_depth:2}});

  // Task linked to an automation run is skipped by defaultRule, accepted by chainRule at depth 1
  const {task_id:t1}=await user('task',{room_id:group,agent_id:actor,title:'Auto child 1'});
  linkTaskLineage(db,t1,{rootRun:randomUUID(),lineage:[randomUUID()],depth:1});
  await store.call(actor,{action:'report',task_id:t1,status:'completed',text:'Done 1',operation_id:randomUUID()});
  tick(db,'owner',fake.now+100);
  assert.equal(findRule(db,defaultRule.id).used,0);
  assert.equal(findRule(db,chainRule.id).used,1);

  // Self-trigger / cycle (chainRule already in lineage) is blocked and audited
  const {task_id:tCycle}=await user('task',{room_id:group,agent_id:actor,title:'Cycle task'});
  linkTaskLineage(db,tCycle,{rootRun:randomUUID(),lineage:[chainRule.id],depth:1});
  await store.call(actor,{action:'report',task_id:tCycle,status:'completed',text:'Done cycle',operation_id:randomUUID()});
  tick(db,'owner',fake.now+200);
  assert.equal(findRule(db,chainRule.id).used,1);
  assert.ok(db.prepare("SELECT 1 FROM automation_audit WHERE rule_id=? AND action='event_skip' AND reason='cycle'").get(chainRule.id));

  // Depth >= max_depth is blocked and audited
  const {task_id:tDeep}=await user('task',{room_id:group,agent_id:actor,title:'Deep task'});
  linkTaskLineage(db,tDeep,{rootRun:randomUUID(),lineage:[randomUUID(),randomUUID()],depth:2});
  await store.call(actor,{action:'report',task_id:tDeep,status:'completed',text:'Done deep',operation_id:randomUUID()});
  tick(db,'owner',fake.now+300);
  assert.equal(findRule(db,chainRule.id).used,1);
  assert.ok(db.prepare("SELECT 1 FROM automation_audit WHERE rule_id=? AND action='event_skip' AND reason='depth'").get(chainRule.id));

  // Per-source switch: LAN rejected, local disables event firing and blocks new enables
  assert.equal(isSourceEnabled(db,'work.task_completed'),true);
  assert.throws(()=>setSourceEnabled(db,'work.task_completed',false,false),{code:'LOCAL_ONLY'});
  setSourceEnabled(db,'work.task_completed',false,true);
  assert.equal(isSourceEnabled(db,'work.task_completed'),false);
  const {task_id:tOff}=await user('task',{room_id:group,agent_id:actor,title:'While off'});
  await store.call(actor,{action:'report',task_id:tOff,status:'completed',text:'Done off',operation_id:randomUUID()});
  assert.equal(tick(db,'owner',fake.now+400),0);
  assert.equal(findRule(db,defaultRule.id).used,0);
  const blockedDraft=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Disabled src',
    trigger:{type:'event',source:'work.task_completed'},target:{actor,room,text:'hi'},limit:2,expires:fake.now+86400000},true);
  assert.throws(()=>changeRule(db,blockedDraft.id,'action',{action:'enable',expected_version:blockedDraft.version,operation_id:randomUUID()},true,()=>true,true),{code:'SOURCE_DISABLED'});
  // Re-enabling the source does NOT retroactively fire events from the disabled window
  setSourceEnabled(db,'work.task_completed',true,true);
  assert.equal(tick(db,'owner',fake.now+500),0);
  assert.equal(findRule(db,defaultRule.id).used,0);
});

test('event trigger respects maintenance lock, preview isolation, safety hold and quota exhaustion',async t=>{
  const {db,store,user,actor,room,group,fake,createEventRule}=await lab(t);
  const privRule=createEventRule({title:'Private on done',trigger:{room_id:group},target:{actor,room,text:'Task finished'},limit:1});
  const {task_id:t1}=await user('task',{room_id:group,agent_id:actor,title:'Work 1'});
  await store.call(actor,{action:'report',task_id:t1,status:'completed',text:'Ok 1',operation_id:randomUUID()});
  // Maintenance lock defers processing without consuming the cursor
  assert.equal(tick(db,'owner',fake.now+100,()=>false),0);
  assert.equal(findRule(db,privRule.id).used,0);
  // Preview isolation (external=false) holds the private target without charging quota or sending messages
  tick(db,'owner',fake.now+200,()=>true,false);
  assert.equal(findRule(db,privRule.id).used,0);
  assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE sender_id='automation'").get().n,0);
  assert.equal(db.prepare('SELECT state,reason FROM automation_runs WHERE rule_id=?').get(privRule.id).reason,'isolated');
  // Normal external tick dispatches and exhausts limit=1 -> rule transitions to ended
  const {task_id:t2}=await user('task',{room_id:group,agent_id:actor,title:'Work 2'});
  await store.call(actor,{action:'report',task_id:t2,status:'completed',text:'Ok 2',operation_id:randomUUID()});
  tick(db,'owner',fake.now+300,()=>true,true);
  assert.equal(findRule(db,privRule.id).used,1);
  assert.equal(findRule(db,privRule.id).state,'ended');
  // Safety hold blocks event firing on an active rule without charging quota
  const localRule=createEventRule({title:'Local guarded',trigger:{room_id:group},limit:3});
  const unkId=randomUUID();
  db.prepare(`INSERT INTO automation_runs(id,rule_id,version,occurrence_key,kind,scheduled_at,queued_at,state,reason,completed_at,skipped)
    VALUES(?,?,?,'prior:unk','manual',?,?,'unknown','err',?,0)`).run(unkId,localRule.id,localRule.version,fake.now,fake.now,fake.now);
  const {task_id:t3}=await user('task',{room_id:group,agent_id:actor,title:'Work 3'});
  await store.call(actor,{action:'report',task_id:t3,status:'completed',text:'Ok 3',operation_id:randomUUID()});
  tick(db,'owner',fake.now+400);
  assert.equal(findRule(db,localRule.id).used,0);
  assert.equal(db.prepare("SELECT reason FROM automation_runs WHERE rule_id=? AND kind='event'").get(localRule.id).reason,'safety_hold');
});

test('LAN redacts event filters and blocks event edits/source toggles; internal dev compaction tasks are ignored',async t=>{
  const {Readable}=await import('node:stream');
  const {serveWork}=await import('../dist/dashboard-work.js');
  const {db,store,user,actor,group,fake,createEventRule}=await lab(t);
  const rule=createEventRule({title:'Watch group',trigger:{room_id:group,agent_id:actor}});
  const httpReq=async(path,body,local=false)=>{
    const req=Object.assign(Readable.from(body?[JSON.stringify(body)]:[]),{method:body?'POST':'GET'});
    let status,out;
    await serveWork(store,new URL('http://localhost/api/work/automations'+path),req,
      {writeHead(s){status=s},end(s){out=JSON.parse(s)}},local,()=>true,()=>true,true);
    return {status,out};
  };
  // LAN view redacts room_id and agent_id filters and hides source list
  const lanRule=await httpReq('/'+rule.id,null,false);
  assert.equal(lanRule.status,200);
  assert.deepEqual(lanRule.out.trigger,{type:'event',source:'work.task_completed'});
  assert.equal((await httpReq('/control',null,false)).out.sources.length,0);
  assert.ok((await httpReq('/control',null,true)).out.sources.some(s=>s.source==='work.task_completed'&&s.enabled));
  // LAN cannot edit an existing event rule into a calendar rule or toggle sources
  assert.equal((await httpReq('/'+rule.id,{operation_id:randomUUID(),expected_version:rule.version,title:'Hijack',
    trigger:{type:'interval',start:fake.now+60000,minutes:30}},false)).status,403);
  assert.equal((await httpReq('/sources',{source:'work.task_completed',enabled:false,operation_id:randomUUID()},false)).status,403);
  assert.equal((await httpReq('/sources',{source:'work.task_completed',enabled:false,operation_id:randomUUID()},true)).status,200);
  assert.equal(isSourceEnabled(db,'work.task_completed'),false);
  assert.equal((await httpReq('/sources',{source:'work.task_completed',enabled:true,operation_id:randomUUID()},true)).status,200);
  // Internal /compact task (present in dev_compactions) never triggers work.task_completed rules
  const {task_id:compactTask}=await user('task',{room_id:group,agent_id:actor,title:'/compact'});
  db.prepare('INSERT INTO dev_compactions(task) VALUES(?)').run(compactTask);
  await store.call(actor,{action:'report',task_id:compactTask,status:'completed',text:'Compacted',operation_id:randomUUID()});
  tick(db,'owner',fake.now+500);
  assert.equal(findRule(db,rule.id).used,0);
});

test('P5a review regressions: compact+delete race, delegated child lineage, LAN occurrence_key, source allowlist/preview/maintenance, codex filter, batch cap, upgrade and agent block',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {Readable}=await import('node:stream');
  const {serveWork}=await import('../dist/dashboard-work.js');
  const {previewAllows}=await import('../dist/dashboard-preview.js');
  const {schedule}=await import('../dist/scheduler/agent.js');
  const {db,store,user,actor,other,room,group,fake,createEventRule}=await lab(t);
  const httpReq=async(path,body,local=false,available=()=>true)=>{
    const req=Object.assign(Readable.from(body?[JSON.stringify(body)]:[]),{method:body?'POST':'GET'});
    let status,out;
    await serveWork(store,new URL('http://localhost/api/work/automations'+path),req,
      {writeHead(s){status=s},end(s){out=JSON.parse(s)}},local,()=>true,available,true);
    return {status,out};
  };
  // Blocker 1: /compact completed then chat deleted BEFORE tick() must still never trigger
  const {room_id:compactRoom}=await user('room',{name:'Compact room',members:[actor]});
  const watchCompact=createEventRule({title:'Watch compact',trigger:{room_id:compactRoom}});
  const {task_id:cTask}=await user('task',{room_id:compactRoom,agent_id:actor,title:'/compact'});
  db.prepare('INSERT INTO dev_compactions(task) VALUES(?)').run(cTask);
  await store.call(actor,{action:'report',task_id:cTask,status:'completed',text:'Compacted',operation_id:randomUUID()});
  await user('delete_chat',{session_id:compactRoom});
  assert.equal(db.prepare('SELECT count(*) n FROM automation_events WHERE entity_id=?').get(cTask).n,0);
  tick(db,'owner',fake.now+100);
  assert.equal(findRule(db,watchCompact.id).used,0);
  // Blocker 2: delegated child of an automation-lineage parent inherits automation_origin, lineage & depth
  const defRule=createEventRule({title:'No auto',trigger:{room_id:group}});
  const cycRule=createEventRule({title:'Cycle guard',trigger:{room_id:group,allow_automation:true,max_depth:2}});
  const {task_id:parentTask}=await user('task',{room_id:group,agent_id:other,title:'Auto parent'});
  linkTaskLineage(db,parentTask,{rootRun:randomUUID(),lineage:[cycRule.id],depth:1});
  await user('delegation',{task_id:parentTask,members:[actor],limit:2});
  const {task_id:childTask}=await store.call(other,{action:'delegate',task_id:parentTask,agent_id:actor,title:'Child work',operation_id:randomUUID()});
  await store.call(actor,{action:'report',task_id:childTask,status:'completed',text:'Child done',operation_id:randomUUID()});
  tick(db,'owner',fake.now+200);
  assert.equal(findRule(db,defRule.id).used,0);
  assert.equal(findRule(db,cycRule.id).used,0);
  assert.ok(db.prepare("SELECT 1 FROM automation_audit WHERE rule_id=? AND action='event_skip' AND reason='cycle'").get(cycRule.id));
  // Minor 7C: creator_id='automation' without lineage row still gets depth=1 (blocked at max_depth:1)
  const d1Rule=createEventRule({title:'Max depth 1',trigger:{room_id:group,allow_automation:true,max_depth:1}});
  const rawAutoTask=randomUUID();
  db.prepare("INSERT INTO tasks VALUES(?,?,?,?,?,'','queued',NULL,?,0)").run(rawAutoTask,group,'auto',actor,'automation',fake.now);
  db.prepare("UPDATE tasks SET status='completed' WHERE id=?").run(rawAutoTask);
  tick(db,'owner',fake.now+250);
  assert.equal(findRule(db,d1Rule.id).used,0);
  // Important 3: LAN view strips occurrence_key so internal task_id never leaks
  const {task_id:realTask}=await user('task',{room_id:group,agent_id:actor,title:'Visible task'});
  await store.call(actor,{action:'report',task_id:realTask,status:'completed',text:'Done',operation_id:randomUUID()});
  tick(db,'owner',fake.now+300);
  const lanRuns=await httpReq('/'+defRule.id+'/runs',null,false);
  assert.equal(lanRuns.status,200);
  assert.equal(lanRuns.out.runs.length,1);
  assert.equal(lanRuns.out.runs[0].occurrence_key,undefined);
  assert.ok(!JSON.stringify(lanRuns.out).includes(realTask));
  // Important 4 & 5: unimplemented/unconfigured sources not exposed; /sources obeys preview, maintenance, operation_id & rev
  assert.equal(previewAllows('work','/api/work/automations/sources','POST'),true);
  assert.equal((await httpReq('/control',null,true)).out.sources.some(s=>s.source==='github.issues'),false);
  assert.equal((await httpReq('/sources',{source:'github.issues',enabled:true,operation_id:randomUUID()},true)).status,409);
  assert.equal((await httpReq('/sources',{source:'unknown.source',enabled:true,operation_id:randomUUID()},true)).status,400);
  const opOff=randomUUID(),revBefore=db.prepare('SELECT rev FROM config WHERE id=1').get().rev;
  assert.equal((await httpReq('/sources',{source:'work.task_completed',enabled:false,operation_id:opOff},true)).status,200);
  assert.ok(db.prepare('SELECT rev FROM config WHERE id=1').get().rev>revBefore);
  assert.equal((await httpReq('/sources',{source:'work.task_completed',enabled:false,operation_id:opOff},true)).status,200);
  assert.equal((await httpReq('/sources',{source:'work.task_completed',enabled:true,operation_id:opOff},true)).status,409);
  assert.equal((await httpReq('/sources',{source:'work.task_completed',enabled:true,operation_id:randomUUID()},true,()=>false)).status,409);
  assert.equal((await httpReq('/sources',{source:'work.task_completed',enabled:true,operation_id:randomUUID()},true,()=>true)).status,200);
  // Minor 7B & 7D & 7E: codex agent filter works, >16 events respect 16/tick batch cap, tz adjust & drain keep event rule clean, agent/owner permissions rejected
  const codexRule=createEventRule({title:'Codex done',trigger:{room_id:group,agent_id:'codex'}});
  const {task_id:cxTask}=await user('codex_start',{room_id:group,cwd:'G:/synthetic',title:'Run codex'});
  store.event(cxTask,{status:'completed',text:'Codex done'});
  tick(db,'owner',fake.now+350);
  assert.equal(findRule(db,codexRule.id).used,1);
  for(let i=0;i<20;i++){
    const tid=randomUUID();
    db.prepare("INSERT INTO tasks VALUES(?,?,?,?,?,'','queued',NULL,?,0)").run(tid,group,'b'+i,actor,'user',fake.now+i);
    db.prepare("UPDATE tasks SET status='completed' WHERE id=?").run(tid);
  }
  const beforeBatch=findRule(db,defRule.id).used;
  const firstTick=tick(db,'owner',fake.now+400);
  assert.equal(firstTick,16);
  let extra=0;
  while(head(db)===0&&extra++<20)tick(db,'owner',fake.now+450+extra);
  assert.equal(findRule(db,defRule.id).used-beforeBatch,20);
  assert.equal(head(db),undefined);
  // tz adjust and drain/resume keep event rule intact without crashing
  db.prepare("UPDATE automation_rules SET tz='old-tz' WHERE id=?").run(defRule.id);
  tick(db,'owner',fake.now+500);
  assert.equal(findRule(db,defRule.id).state,'active');
  const dr=updateControl(db,{action:'drain',expected_version:1,operation_id:randomUUID()},true);
  updateControl(db,{action:'resume',expected_version:dr.version,operation_id:randomUUID()},true);
  // Owner cannot grant agent permissions on an event rule, and reopen does not bump schema_version
  const pDraft=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Priv ev',
    trigger:{type:'event',source:'work.task_completed'},target:{actor,room,text:'hi'},limit:2,expires:fake.now+86400000},true);
  assert.throws(()=>changeRule(db,pDraft.id,'action',{action:'enable',expected_version:pDraft.version,operation_id:randomUUID(),permissions:['pause']},true,()=>true,true),{code:'INVALID_RULE'});
  const pair=db.prepare('SELECT c.id connection,i.generation FROM work_connections c JOIN work_identity i USING(id) WHERE c.actor=?').get(actor);
  assert.throws(()=>schedule(db,{actor,...pair},{action:'get',rule_id:defRule.id}),{code:'NOT_FOUND'});
  const reopen=new DatabaseSync(process.env.UNION_MCP_WORK_DB);
  try{
    const sv1=reopen.prepare('PRAGMA schema_version').get().schema_version;
    installScheduler(reopen);
    assert.equal(reopen.prepare('PRAGMA schema_version').get().schema_version,sv1);
  }finally{reopen.close()}
});

test('P5a round 2 regressions: minimal DB without task_children runs task trigger cleanly and source replay works during maintenance',async()=>{
  const {DatabaseSync}=await import('node:sqlite');
  const bare=new DatabaseSync(':memory:');
  try{
    bare.exec(`CREATE TABLE config(id INTEGER PRIMARY KEY,rev INTEGER,ask INTEGER); INSERT INTO config VALUES(1,0,0);
      CREATE TABLE tasks(id TEXT PRIMARY KEY,room_id TEXT,title TEXT,agent_id TEXT,creator_id TEXT,cwd TEXT,status TEXT,thread_id TEXT,created_at INTEGER,native INTEGER);
      CREATE TABLE messages(id INTEGER PRIMARY KEY AUTOINCREMENT,room_id TEXT,sender_id TEXT,text TEXT,kind TEXT,task_id TEXT,reply_to INTEGER,mentions TEXT,created_at INTEGER,state TEXT,image_id TEXT,depth INTEGER);`);
    installScheduler(bare);
    // Finding 1: completing a task when task_children table does not exist must not throw SQLite coalesce() error
    const tid=randomUUID(),rid=randomUUID(),aid=randomUUID();
    bare.prepare("INSERT INTO tasks VALUES(?,?,?,?,?,'','queued',NULL,?,0)").run(tid,rid,'Bare task',aid,'user',Date.now());
    bare.prepare("UPDATE tasks SET status='completed' WHERE id=?").run(tid);
    assert.equal(bare.prepare('SELECT count(*) n FROM automation_events WHERE entity_id=?').get(tid).n,1);
    // Finding 5: source toggle replay returns cached receipt even while maintenance lock is active, and changed params return OPERATION_CONFLICT
    const op=randomUUID();
    const res1=setSourceEnabled(bare,'work.task_completed',true,true,()=>true,op);
    assert.deepEqual(setSourceEnabled(bare,'work.task_completed',true,true,()=>false,op),res1);
    assert.throws(()=>setSourceEnabled(bare,'work.task_completed',false,true,()=>false,op),{code:'OPERATION_CONFLICT'});
  }finally{bare.close()}
});
