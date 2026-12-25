import './enable-work.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Readable} from 'node:stream';
import {fixture,params} from './work-webhook-fixture.mjs';
import {installScheduler,changeRule,findRule,listRules} from '../dist/scheduler/store.js';
import {controlState} from '../dist/scheduler/control.js';
import {head,tick} from '../dist/scheduler/runner.js';
import {listRunSteps,sanitizeHandoffSummary} from '../dist/scheduler/steps.js';
import {take} from '../dist/work-handling.js';
import {serveWork} from '../dist/dashboard-work.js';
import {changeProject,activeRoot,projects} from '../dist/work-projects.js';
import {projectTool} from '../dist/work-project-tools.js';

process.env.UNION_MCP_WAKE_COORDINATION='enforce';

async function setupLab(t){
  const f=await fixture(t);
  process.env.UNION_MCP_WORK_EVENT_TTL_SECONDS='7200';
  await f.run('events/subscribe',params(),f.actor);
  await f.run('events/subscribe',params(),f.other);
  const {room_id:roomB}=await f.user('room',{peer_id:f.other});
  const {room_id:group}=await f.user('room',{name:'Dev Group',members:[f.actor,f.other]});
  installScheduler(f.db);
  const replyAs=async(bot,roomId,msgId,text)=>{
    const pair=f.db.prepare('SELECT c.id connection,i.generation FROM work_connections c JOIN work_identity i USING(id) WHERE c.actor=?').get(bot);
    const owner='ctx-'+bot;
    const view=f.store.deliveryView(bot,{message_id:msgId},true,{owner,catchUp:true,connection:pair.connection,generation:pair.generation});
    if(view.messages.length)take(f.db,bot,owner,view.messages.map(m=>Number(m.id)));
    return f.store.call(bot,{action:'send',room_id:roomId,reply_to:msgId,text,ack_reply:true,operation_id:randomUUID()},undefined,false,undefined,owner);
  };
  return {...f,roomA:f.room,roomB,group,replyAs};
}

function futureExpires(now,days=7){return now+days*86400000}

test('chain validation rejects self-trigger, cycles, >8 steps, group ask/handoff, missing budget, isolated preview and LAN access',async t=>{
  const {db,store,actor,other,roomA,roomB,group,fake}=await setupLab(t);
  const exp=futureExpires(fake.now);
  const baseTrigger={type:'interval',start:fake.now,minutes:30};

  // Self-trigger (step depends on itself)
  assert.throws(()=>changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Self loop',
    trigger:baseTrigger,limit:5,expires:exp,
    steps:[{step_key:'a',depends_on:'a',purpose:'ask',actor,room:roomA,text:'Summarize'}]},true),{code:'STEP_CYCLE'});

  // 2-node and 3-node cycles
  assert.throws(()=>changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Cycle 2',
    trigger:baseTrigger,limit:5,expires:exp,
    steps:[
      {step_key:'a',depends_on:'b',purpose:'ask',actor,room:roomA,text:'A'},
      {step_key:'b',depends_on:'a',purpose:'handoff',actor:other,room:roomB,text:'B'},
    ]},true),{code:'STEP_CYCLE'});
  assert.throws(()=>changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Cycle 3',
    trigger:baseTrigger,limit:5,expires:exp,
    steps:[
      {step_key:'a',depends_on:'c',purpose:'ask',actor,room:roomA,text:'A'},
      {step_key:'b',depends_on:'a',purpose:'handoff',actor:other,room:roomB,text:'B'},
      {step_key:'c',depends_on:'b',purpose:'handoff',actor,room:roomA,text:'C'},
    ]},true),{code:'STEP_CYCLE'});

  // >8 steps rejected
  const nine=Array.from({length:9},(_,i)=>({
    step_key:`s${i}`,...(i>0&&{depends_on:`s${i-1}`}),purpose:i===0?'ask':'handoff',actor,room:roomA,text:`Step ${i}`,
  }));
  assert.throws(()=>changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Too many',
    trigger:baseTrigger,limit:5,expires:exp,steps:nine},true));

  // Pending ask/handoff input is forbidden in a group room (must be approved DM only)
  assert.throws(()=>changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Group ask',
    trigger:baseTrigger,limit:5,expires:exp,
    steps:[{step_key:'a',purpose:'ask',actor,room:group,text:'Do not put in group'}]},true),{code:'INACTIVE_TARGET'});

  // Missing budget (limit/expires) rejected
  assert.throws(()=>changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'No budget',
    trigger:baseTrigger,
    steps:[{step_key:'a',purpose:'ask',actor,room:roomA,text:'Summarize'}]},true),{code:'MISSING_BUDGET'});

  // LAN create rejected; isolated preview HTTP rejected; LAN GET redacts steps & title
  const validBody={operation_id:randomUUID(),title:'Private chain title',trigger:baseTrigger,limit:5,expires:exp,
    steps:[
      {step_key:'collect',purpose:'ask',actor,room:roomA,text:'Collect status'},
      {step_key:'classify',depends_on:'collect',purpose:'handoff',actor:other,room:roomB,text:'Classify summary'},
      {step_key:'publish',depends_on:'classify',purpose:'summary',room:group,text:'Dev summary'},
    ]};
  assert.throws(()=>changeRule(db,undefined,'create',validBody,false),{code:'LOCAL_ONLY'});

  const httpReq=async(path,body,local=true,external=true)=>{
    const req=Object.assign(Readable.from(body?[JSON.stringify(body)]:[]),{method:body?'POST':'GET'});
    let status,out;
    await serveWork(store,new URL('http://localhost/api/work/automations'+path),req,
      {writeHead(s){status=s},end(s){out=JSON.parse(s)}},local,()=>true,()=>true,external);
    return {status,out};
  };
  assert.equal((await httpReq('',validBody,true,false)).status,403);
  const created=changeRule(db,undefined,'create',validBody,true);
  const lanView=await httpReq('/'+created.id,null,false,true);
  assert.equal(lanView.status,200);
  assert.equal(lanView.out.private_target,true);
  assert.equal(lanView.out.title,'');
  assert.equal('steps' in lanView.out,false);
});

test('end-to-end 3-step chain (isolated test doubles: Bot A summarize -> Bot B classify -> approved group summary) with summary-only sanitization and duplicate reply guard',async t=>{
  const {db,store,user,actor,other,roomA,roomB,group,fake,replyAs}=await setupLab(t);
  // Seed unrelated private DM A chat history that MUST NOT leak to Bot B or Group
  await user('send',{room_id:roomA,text:'PRIVATE_PRIOR_DM_SECRET_XYZ'});

  const exp=futureExpires(fake.now);
  const draft=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Daily status chain',
    trigger:{type:'interval',start:fake.now,minutes:60},limit:1,expires:exp,
    steps:[
      {step_key:'collect',purpose:'ask',actor,room:roomA,text:'Summarize project status',max_summary_chars:400},
      {step_key:'classify',depends_on:'collect',purpose:'handoff',actor:other,room:roomB,text:'Classify blockers vs done',max_summary_chars:300},
      {step_key:'publish',depends_on:'classify',purpose:'summary',room:group,text:'Morning dev summary',max_summary_chars:300},
    ]},true);
  // Requires explicit owner confirmation on enable
  assert.throws(()=>changeRule(db,draft.id,'action',{action:'enable',expected_version:draft.version,operation_id:randomUUID()},true,()=>true,false),{code:'CONFIRM_TARGET'});
  const rule=changeRule(db,draft.id,'action',{action:'enable',expected_version:draft.version,operation_id:randomUUID()},true,()=>true,true);

  // Step 1 dispatches ONLY to DM A; DM B and Group remain untouched
  fake.now=rule.next_at;
  tick(db,'owner',fake.now);
  const run=db.prepare('SELECT * FROM automation_runs WHERE rule_id=?').get(rule.id);
  assert.equal(run.state,'dispatched');
  assert.equal(findRule(db,rule.id).used,1);
  assert.equal(db.prepare('SELECT count(*) n FROM messages WHERE room_id=?').get(roomB).n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM messages WHERE room_id=?').get(group).n,0);

  const step1Orig=db.prepare("SELECT msg FROM automation_step_origins WHERE run_id=? AND step_key='collect'").get(run.id);
  assert.ok(step1Orig);
  // Bot A picks up via verified inbox & replies with sensitive session link + image attachment + summary text
  await replyAs(actor,roomA,step1Orig.msg,'Build green; 1 blocker on parser. See union://session/private-999 and ![dump](data:image/png;base64,SECRET)');
  // Second duplicate reply from Bot A is rejected by delivery guard AND even a direct second reply message is ignored by step trigger
  await assert.rejects(()=>replyAs(actor,roomA,step1Orig.msg,'Duplicate second reply should be rejected'));
  db.prepare(`INSERT INTO messages(room_id,sender_id,text,kind,reply_to,mentions,created_at,state,depth)
    VALUES(?,?,?,'message',?,'[]',?,'stored',1)`).run(roomA,actor,'Duplicate second reply should be ignored',step1Orig.msg,fake.now+500);

  // Tick advances Step 1 -> Step 2 (handoff to Bot B with sanitized summary ONLY)
  assert.equal(head(db,true,fake.now+1000),0);
  tick(db,'owner',fake.now+1000);
  const stepsAfter1=listRunSteps(db,run.id);
  assert.equal(stepsAfter1.find(s=>s.step_key==='collect')?.state,'succeeded');
  assert.equal(stepsAfter1.find(s=>s.step_key==='classify')?.state,'dispatched');
  assert.equal(stepsAfter1.find(s=>s.step_key==='publish')?.state,'pending');

  const step2Msgs=db.prepare("SELECT id,text FROM messages WHERE room_id=? AND sender_id='automation'").all(roomB);
  assert.equal(step2Msgs.length,1);
  assert.ok(step2Msgs[0].text.includes('Build green; 1 blocker on parser.'));
  assert.ok(!step2Msgs[0].text.includes('union://'));
  assert.ok(!step2Msgs[0].text.includes('data:image'));
  assert.ok(!step2Msgs[0].text.includes('PRIVATE_PRIOR_DM_SECRET_XYZ'));
  assert.ok(!step2Msgs[0].text.includes('Duplicate second reply'));
  assert.equal(db.prepare('SELECT count(*) n FROM messages WHERE room_id=?').get(group).n,0);

  // Bot B picks up via verified inbox, classifies and replies in DM B
  await replyAs(other,roomB,step2Msgs[0].id,'Priority P1: Parser blocker; Done: Build green. ref union://session/hidden-2');

  // Tick advances Step 2 -> Step 3 (approved group summary) and completes the run; quota (limit=1) ends rule
  tick(db,'owner',fake.now+2000);
  const stepsFinal=listRunSteps(db,run.id);
  assert.deepEqual(stepsFinal.map(s=>s.state),['succeeded','succeeded','succeeded']);
  assert.equal(db.prepare('SELECT state FROM automation_runs WHERE id=?').get(run.id).state,'completed');
  assert.equal(findRule(db,rule.id).state,'ended');

  const groupMsgs=db.prepare("SELECT text,sender_id FROM messages WHERE room_id=?").all(group);
  assert.equal(groupMsgs.length,1);
  assert.equal(groupMsgs[0].sender_id,'automation');
  assert.ok(groupMsgs[0].text.includes('Priority P1: Parser blocker'));
  assert.ok(!groupMsgs[0].text.includes('union://'));
  assert.ok(!groupMsgs[0].text.includes('PRIVATE_PRIOR_DM_SECRET_XYZ'));
  assert.ok(!sanitizeHandoffSummary('hello union://session/abc world',50).includes('union://'));
});

test('failure, timeout, unknown safety hold, late result, cancel, and group membership change block downstream steps',async t=>{
  const {db,store,user,actor,other,roomA,roomB,group,fake,replyAs}=await setupLab(t);
  const exp=futureExpires(fake.now);
  const makeChain=(title)=>changeRule(db,undefined,'create',{operation_id:randomUUID(),title,
    trigger:{type:'interval',start:fake.now,minutes:60},limit:5,expires:exp,
    steps:[
      {step_key:'s1',purpose:'ask',actor,room:roomA,text:'Step 1'},
      {step_key:'s2',depends_on:'s1',purpose:'handoff',actor:other,room:roomB,text:'Step 2'},
      {step_key:'s3',depends_on:'s2',purpose:'summary',room:group,text:'Step 3'},
    ]},true);
  const enable=(r)=>changeRule(db,r.id,'action',{action:'enable',expected_version:r.version,operation_id:randomUUID()},true,()=>true,true);

  // 1. Timeout on Step 1 cancels Step 2 & Step 3; late reply after timeout is ignored
  const rTimeout=enable(makeChain('Timeout chain'));
  fake.now=rTimeout.next_at;
  tick(db,'owner',fake.now);
  const runT=db.prepare('SELECT * FROM automation_runs WHERE rule_id=?').get(rTimeout.id);
  const s1MsgT=db.prepare("SELECT msg FROM automation_step_origins WHERE run_id=? AND step_key='s1'").get(runT.id).msg;
  tick(db,'owner',fake.now+900_001);
  assert.equal(db.prepare('SELECT state FROM automation_runs WHERE id=?').get(runT.id).state,'timed_out');
  assert.deepEqual(listRunSteps(db,runT.id).map(s=>s.state),['timed_out','cancelled','cancelled']);
  // Late reply after timeout is rejected by delivery guard AND even direct late message is ignored by step trigger
  fake.now+=901_000;
  await assert.rejects(()=>replyAs(actor,roomA,s1MsgT,'Too late reply'));
  db.prepare(`INSERT INTO messages(room_id,sender_id,text,kind,reply_to,mentions,created_at,state,depth)
    VALUES(?,?,?,'message',?,'[]',?,'stored',1)`).run(roomA,actor,'Late bypassed reply',s1MsgT,fake.now);
  tick(db,'owner',fake.now+1000);
  assert.equal(listRunSteps(db,runT.id).find(s=>s.step_key==='s1')?.state,'timed_out');
  assert.equal(listRunSteps(db,runT.id).find(s=>s.step_key==='s2')?.state,'cancelled');
  assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE room_id=? AND sender_id='automation'").get(roomB).n,0);
  changeRule(db,rTimeout.id,'action',{action:'pause',expected_version:findRule(db,rTimeout.id).version,operation_id:randomUUID()},true);

  // 2. Transport unknown on Step 1 marks step & run unknown, cancels downstream, and imposes SAFETY_HOLD (no auto-retry)
  const rUnk=enable(makeChain('Unknown chain'));
  const manualU=changeRule(db,rUnk.id,'action',{action:'run',expected_version:rUnk.version,operation_id:randomUUID()},true);
  const s1MsgU=db.prepare("SELECT msg FROM automation_step_origins WHERE run_id=? AND step_key='s1'").get(manualU.run.id).msg;
  db.prepare("UPDATE work_wake_decisions SET state='unknown' WHERE msg=? AND actor=?").run(s1MsgU,actor);
  tick(db,'owner',fake.now+2000);
  assert.equal(db.prepare('SELECT state FROM automation_runs WHERE id=?').get(manualU.run.id).state,'unknown');
  assert.deepEqual(listRunSteps(db,manualU.run.id).map(s=>s.state),['unknown','cancelled','cancelled']);
  assert.throws(()=>changeRule(db,rUnk.id,'action',{action:'run',expected_version:findRule(db,rUnk.id).version,operation_id:randomUUID()},true),{code:'SAFETY_HOLD'});
  changeRule(db,rUnk.id,'action',{action:'pause',expected_version:findRule(db,rUnk.id).version,operation_id:randomUUID()},true);

  // 3. Explicit cancel propagates to all pending steps
  const rCan=enable(makeChain('Cancel chain'));
  const manualC=changeRule(db,rCan.id,'action',{action:'run',expected_version:rCan.version,operation_id:randomUUID()},true);
  changeRule(db,rCan.id,'action',{action:'cancel',run_id:manualC.run.id,expected_version:rCan.version,operation_id:randomUUID()},true);
  assert.deepEqual(listRunSteps(db,manualC.run.id).map(s=>s.state),['cancelled','cancelled','cancelled']);
  changeRule(db,rCan.id,'action',{action:'pause',expected_version:findRule(db,rCan.id).version,operation_id:randomUUID()},true);

  // 4. Group membership change mid-chain revokes grant, blocks Step 3 summary, and requires owner re-approval
  const rMem=enable(makeChain('Member change chain'));
  const manualM=changeRule(db,rMem.id,'action',{action:'run',expected_version:rMem.version,operation_id:randomUUID()},true);
  const s1MsgM=db.prepare("SELECT msg FROM automation_step_origins WHERE run_id=? AND step_key='s1'").get(manualM.run.id).msg;
  await replyAs(actor,roomA,s1MsgM,'Step 1 ok');
  tick(db,'owner',fake.now+3000);
  const s2MsgM=db.prepare("SELECT msg FROM automation_step_origins WHERE run_id=? AND step_key='s2'").get(manualM.run.id).msg;
  await replyAs(other,roomB,s2MsgM,'Step 2 ok');
  // Add a third member to Dev Group BEFORE Step 3 posts summary!
  const {agent_id:third}=await user('pair',{name:'Newcomer'});
  await user('edit_room',{room_id:group,members:[actor,other,third]});
  tick(db,'owner',fake.now+4000);
  // Summary MUST NOT be posted to group; rule is paused & unapproved requiring owner re-approval
  assert.equal(db.prepare('SELECT count(*) n FROM messages WHERE room_id=?').get(group).n,0);
  assert.equal(findRule(db,rMem.id).state,'paused');
  assert.equal(findRule(db,rMem.id).approved,0);
  assert.equal(listRunSteps(db,manualM.run.id).find(s=>s.step_key==='s3')?.state,'cancelled');
  // 5. Refused transport on Step 1 fails Step 1 and cancels Step 2 & Step 3 (Step 2 never starts)
  const rRef=enable(makeChain('Refused chain'));
  const manualRef=changeRule(db,rRef.id,'action',{action:'run',expected_version:rRef.version,operation_id:randomUUID()},true);
  const s1MsgRef=db.prepare("SELECT msg FROM automation_step_origins WHERE run_id=? AND step_key='s1'").get(manualRef.run.id).msg;
  db.prepare("UPDATE work_wake_decisions SET state='refused' WHERE msg=? AND actor=?").run(s1MsgRef,actor);
  tick(db,'owner',fake.now+5000);
  assert.equal(db.prepare('SELECT state FROM automation_runs WHERE id=?').get(manualRef.run.id).state,'failed');
  assert.deepEqual(listRunSteps(db,manualRef.run.id).map(s=>s.state),['failed','cancelled','cancelled']);
  changeRule(db,rRef.id,'action',{action:'pause',expected_version:findRule(db,rRef.id).version,operation_id:randomUUID()},true);

  // 6. Event-triggered chain (work.task_completed) fires strictly once on task completion
  const dEv=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'On task complete chain',
    trigger:{type:'event',source:'work.task_completed',room_id:group},limit:3,expires:futureExpires(fake.now),
    steps:[{step_key:'ask1',purpose:'ask',actor,room:roomA,text:'Follow up completed task'}]},true);
  const rEv=enable(dEv);
  const {task_id:tId}=await user('task',{room_id:group,agent_id:actor,title:'Work item'});
  await store.call(actor,{action:'report',task_id:tId,status:'completed',text:'Finished',operation_id:randomUUID()});
  tick(db,'owner',fake.now+6000);
  assert.equal(findRule(db,rEv.id).used,1);
  // Second report / duplicate completion does not create a second run
  tick(db,'owner',fake.now+7000);
  assert.equal(findRule(db,rEv.id).used,1);
});

test('scheduled chain approval never grants local project read/write, command, or full-access consent; synthetic project requires separate explicit grant',async t=>{
  const {db,actor,roomA,fake}=await setupLab(t);
  const dir=realpathSync.native(mkdtempSync(join(tmpdir(),'union-p6-proj-')));
  const projDir=join(dir,'repo');
  mkdirSync(projDir,{recursive:true});
  writeFileSync(join(projDir,'README.md'),'v1','utf8');
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5}));

  // Approve & enable an automation chain for Bot A
  const draft=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Chain without dev consent',
    trigger:{type:'interval',start:fake.now,minutes:60},limit:3,expires:futureExpires(fake.now),
    steps:[{step_key:'ask1',purpose:'ask',actor,room:roomA,text:'Check repo'}]},true);
  changeRule(db,draft.id,'action',{action:'enable',expected_version:draft.version,operation_id:randomUUID()},true,()=>true,true);

  // Schedule approval grants ZERO project registration, command, runtime approval, or full access
  assert.equal(projects(db).length,0);
  assert.equal(db.prepare('SELECT count(*) n FROM runtime_approvals').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM approvals').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM commands').get().n,0);

  // Only AFTER explicit owner project grant can synthetic project files be read/written via projectTool
  assert.equal(changeProject(db,{action:'register',root:projDir,name:'Synth'}),true);
  const proj=projects(db).find(p=>p.root===projDir);
  const root=activeRoot(db,proj.id);
  assert.equal(root,projDir);
  const rd=projectTool(root,{tool:'project_read',arguments:{path:'README.md'}});
  assert.equal(rd.text,'v1');
  projectTool(root,{tool:'project_write',arguments:{path:'README.md',text:'v2',revision:rd.revision}});
  assert.equal(readFileSync(join(projDir,'README.md'),'utf8'),'v2');
  assert.throws(()=>projectTool(root,{tool:'project_read',arguments:{path:'../escape.txt'}}));
});

test('P6 round 1 regressions: terminal ask/handoff completes, 16k/data-url/thinking sanitize, fresh-DB work_recovery cancel, no branching, shared concurrency cap, snapshot/runs evidence, outstanding gap and audit',async t=>{
  const {WorkStore}=await import('../dist/work-store.js');
  const {WorkEvents}=await import('../dist/work-events.js');
  const {confirmEventClient}=await import('./work-event-fixture.mjs');
  const {db,store,user,actor,other,roomA,roomB,group,fake,replyAs}=await setupLab(t);
  const exp=futureExpires(fake.now);
  const trig={type:'interval',start:fake.now,minutes:30};

  // I1: branching (out-degree > 1) rejected
  assert.throws(()=>changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Branch',trigger:trig,limit:5,expires:exp,
    steps:[
      {step_key:'s1',purpose:'ask',actor,room:roomA,text:'Root'},
      {step_key:'s2',depends_on:'s1',purpose:'handoff',actor:other,room:roomB,text:'Branch 1'},
      {step_key:'s3',depends_on:'s1',purpose:'summary',room:group,text:'Branch 2'},
    ]},true),{code:'INVALID_RULE'});

  // B1 & M1 & I3: 2-step [ask -> handoff] (no summary) completes cleanly; outstanding stays 1 in transition gap; snapshot & listRules carry attribution/steps
  const d2=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Two step ask-handoff',trigger:trig,limit:5,expires:exp,
    steps:[
      {step_key:'a1',purpose:'ask',actor,room:roomA,text:'Ask 1',max_summary_chars:200},
      {step_key:'h2',depends_on:'a1',purpose:'handoff',actor:other,room:roomB,text:'Handoff 2',max_summary_chars:200},
    ]},true);
  const r2=changeRule(db,d2.id,'action',{action:'enable',expected_version:d2.version,operation_id:randomUUID()},true,()=>true,true);
  const m2=changeRule(db,r2.id,'action',{action:'run',expected_version:r2.version,operation_id:randomUUID()},true);
  const s1Msg=db.prepare("SELECT msg FROM automation_step_origins WHERE run_id=? AND step_key='a1'").get(m2.run.id).msg;

  // I2: single-step private target for same actor is held 'busy' while chain step is dispatched
  const dSingle=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Same bot single',trigger:trig,limit:3,expires:exp,
    target:{actor,room:roomA,text:'Overlap single'}},true);
  const rSingle=changeRule(db,dSingle.id,'action',{action:'enable',expected_version:dSingle.version,operation_id:randomUUID()},true,()=>true,true);
  const singleRun=changeRule(db,rSingle.id,'action',{action:'run',expected_version:rSingle.version,operation_id:randomUUID()},true);
  assert.equal(singleRun.run.state,'held');
  assert.equal(singleRun.run.reason,'busy');

  // B2: 16,000-char reply + parameterized data URL + attributed & unclosed thinking/reasoning tags never crashes tick() and strips all leaks
  const longText='SafeCore '+
    '<thinking type="hidden">TOP_SECRET_1</thinking> '+
    'data:text/plain;charset=utf-8;base64,U0VDUkVU '+
    'x'.repeat(15865)+' <reasoning>UNCLOSED_SECRET_2';
  assert.ok(longText.length>15991&&longText.length<=16000);
  await replyAs(actor,roomA,s1Msg,longText);
  // M1: during transition gap (a1 succeeded, h2 pending), outstanding MUST remain >= 1
  assert.ok(controlState(db).outstanding>=1);
  tick(db,'owner',fake.now+1000);
  const s2Msg=db.prepare("SELECT msg FROM automation_step_origins WHERE run_id=? AND step_key='h2'").get(m2.run.id).msg;
  const s2Text=db.prepare('SELECT text FROM messages WHERE id=?').get(s2Msg).text;
  assert.ok(s2Text.includes('SafeCore'));
  assert.ok(!s2Text.includes('TOP_SECRET_1')&&!s2Text.includes('UNCLOSED_SECRET_2')&&!s2Text.includes('U0VDUkVU'));
  // Bot B finishes terminal handoff step -> run immediately transitions to completed (no longer stuck dispatched!)
  await replyAs(other,roomB,s2Msg,'Final handoff answer');
  assert.equal(db.prepare('SELECT state FROM automation_runs WHERE id=?').get(m2.run.id).state,'completed');
  // Next run succeeds (no overlap!) and snapshot + listRules expose attribution & steps
  const snap=await store.call('user',{action:'snapshot'});
  const autoMsg=snap.messages.find(m=>m.id===s2Msg);
  assert.equal(autoMsg?.automation?.rule_id,r2.id);
  const localRuns=listRules(db,new URLSearchParams(),r2.id).runs;
  assert.ok(Array.isArray(localRuns[0].steps)&&localRuns[0].steps.length===2);
  assert.equal(localRuns[0].message_id,s2Msg);
  // Pause & edit succeeds (not permanently stuck IN_PROGRESS)
  const p2=changeRule(db,r2.id,'action',{action:'pause',expected_version:r2.version,operation_id:randomUUID()},true);
  const e2=changeRule(db,p2.id,'edit',{operation_id:randomUUID(),expected_version:p2.version,title:'Edited after complete',trigger:trig,limit:5,expires:exp,
    steps:[{step_key:'a1',purpose:'ask',actor,room:roomA,text:'Ask again'}]},true);
  assert.equal(e2.state,'draft');

  // M2: wake failure audit records rule_id & version
  const dAud=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Audit chain',trigger:trig,limit:3,expires:exp,
    steps:[{step_key:'a1',purpose:'ask',actor,room:roomA,text:'Audit step'}]},true);
  const rAud=changeRule(db,dAud.id,'action',{action:'enable',expected_version:dAud.version,operation_id:randomUUID()},true,()=>true,true);
  const mAud=changeRule(db,rAud.id,'action',{action:'run',expected_version:rAud.version,operation_id:randomUUID()},true);
  const audMsg=db.prepare("SELECT msg FROM automation_step_origins WHERE run_id=? AND step_key='a1'").get(mAud.run.id).msg;
  db.prepare("UPDATE work_wake_decisions SET state='refused' WHERE msg=? AND actor=?").run(audMsg,actor);
  tick(db,'owner',fake.now+2000);
  const audRow=db.prepare("SELECT rule_id,version FROM automation_audit WHERE action='step_failed' ORDER BY seq DESC LIMIT 1").get();
  assert.equal(audRow?.rule_id,rAud.id);
  assert.equal(audRow?.version,rAud.version);

  // B3: fresh DB where installScheduler runs BEFORE work_recovery exists still upgrades cancel trigger to delete work_recovery
  const freshDir=mkdtempSync(join(tmpdir(),'union-p6-fresh-'));
  const freshStore=new WorkStore(join(freshDir,'work.sqlite'));
  t.after(()=>{freshStore.close();rmSync(freshDir,{recursive:true,force:true,maxRetries:5})});
  installScheduler(freshStore.db); // BEFORE work_recovery table exists!
  const beforeTrig=String(freshStore.db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='automation_step_run_cancel'").get()?.sql??'');
  assert.ok(!beforeTrig.includes('work_recovery'));
  const {agent_id:fBot}=await freshStore.call('user',{action:'pair',name:'FreshBot',operation_id:randomUUID()});
  confirmEventClient(freshStore.db,fBot);
  const {room_id:fRoom}=await freshStore.call('user',{action:'room',peer_id:fBot,operation_id:randomUUID()});
  const fEvents=new WorkEvents(freshStore.db,'access');
  await fEvents.request('events/subscribe',params(),undefined,fBot);
  const fd=changeRule(freshStore.db,undefined,'create',{operation_id:randomUUID(),title:'Fresh cancel',
    trigger:{type:'interval',start:fake.now,minutes:30},limit:3,expires:exp,
    steps:[{step_key:'s1',purpose:'ask',actor:fBot,room:fRoom,text:'Ping'}]},true);
  const fr=changeRule(freshStore.db,fd.id,'action',{action:'enable',expected_version:fd.version,operation_id:randomUUID()},true,()=>true,true);
  const fm=changeRule(freshStore.db,fr.id,'action',{action:'run',expected_version:fr.version,operation_id:randomUUID()},true);
  const fMsg=freshStore.db.prepare("SELECT msg FROM automation_step_origins WHERE run_id=? AND step_key='s1'").get(fm.run.id).msg;
  freshStore.db.prepare("INSERT OR IGNORE INTO work_recovery(actor,msg,room,kind,created,due,reminders,notified,read_reminded) VALUES(?,?,?,'work.direct_message',?,?,0,0,0)")
    .run(fBot,fMsg,fRoom,fake.now,fake.now+60000);
  assert.equal(freshStore.db.prepare('SELECT count(*) n FROM work_recovery WHERE msg=?').get(fMsg).n,1);
  changeRule(freshStore.db,fr.id,'action',{action:'cancel',run_id:fm.run.id,expected_version:fr.version,operation_id:randomUUID()},true);
  assert.equal(freshStore.db.prepare('SELECT count(*) n FROM work_recovery WHERE msg=?').get(fMsg).n,0);
});

test('P6 round 2 regressions: astral 16k reply & nested thinking tags, recovered unknown step 1, pre-dispatch step 2 held, and deleted rule snapshot',async t=>{
  const {db,store,actor,other,roomA,roomB,fake,replyAs}=await setupLab(t);
  const exp=fake.now+7*86400000;
  const trig={type:'interval',start:fake.now,minutes:30};

  // B1 + M1 + I1: astral surrogate-pair 15,998-char reply + cross-nested thinking/reasoning + step 1 unknown resolved by real reply
  assert.equal(sanitizeHandoffSummary('VisibleOk <thinking>SECRET_A </reasoning> SECRET_B </thinking>',200),'VisibleOk');
  const d1=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Astral & recovered unknown',trigger:trig,limit:5,expires:exp,
    steps:[
      {step_key:'a1',purpose:'ask',actor,room:roomA,text:'Ask astral',max_summary_chars:200},
      {step_key:'h2',depends_on:'a1',purpose:'handoff',actor:other,room:roomB,text:'Handoff astral',max_summary_chars:200},
    ]},true);
  const r1=changeRule(db,d1.id,'action',{action:'enable',expected_version:d1.version,operation_id:randomUUID()},true,()=>true,true);
  const m1=changeRule(db,r1.id,'action',{action:'run',expected_version:r1.version,operation_id:randomUUID()},true);
  const s1Msg=db.prepare("SELECT msg FROM automation_step_origins WHERE run_id=? AND step_key='a1'").get(m1.run.id).msg;
  // Simulate transient unknown transport on step 1, followed by real reply before tick
  db.prepare("UPDATE work_wake_decisions SET state='unknown' WHERE msg=? AND actor=?").run(s1Msg,actor);
  const astralReply='VisibleOk '+'\u{20000}'.repeat(7994);
  assert.equal(astralReply.length,15998);
  await replyAs(actor,roomA,s1Msg,astralReply);
  tick(db,'owner',fake.now+1000);
  const s2Row=db.prepare("SELECT state,reason FROM automation_steps WHERE run_id=? AND step_key='h2'").get(m1.run.id);
  assert.equal(s2Row.state,'dispatched');
  const s2Msg=db.prepare("SELECT msg FROM automation_step_origins WHERE run_id=? AND step_key='h2'").get(m1.run.id).msg;
  const s2Text=db.prepare('SELECT text FROM messages WHERE id=?').get(s2Msg).text;
  assert.ok(s2Text.includes('VisibleOk'));
  await replyAs(other,roomB,s2Msg,'Done astral');
  assert.equal(db.prepare('SELECT state FROM automation_runs WHERE id=?').get(m1.run.id).state,'completed');

  // M3: deleting chain rule removes empty-title m.automation from snapshot
  changeRule(db,r1.id,'action',{action:'delete',expected_version:r1.version,operation_id:randomUUID()},true);
  const snapAfterDel=await store.call('user',{action:'snapshot'});
  assert.equal(snapAfterDel.messages.find(m=>m.id===s2Msg)?.automation,undefined);

  // I2: pre-dispatch block on step 2 (busy) marks run & step 2 'held', never 'failed'
  const dBusy=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Hold Bot B busy',trigger:trig,limit:5,expires:exp,
    target:{actor:other,room:roomB,text:'Occupy B'}},true);
  const rBusy=changeRule(db,dBusy.id,'action',{action:'enable',expected_version:dBusy.version,operation_id:randomUUID()},true,()=>true,true);
  const d2=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Step 2 busy check',trigger:trig,limit:5,expires:exp,
    steps:[
      {step_key:'a1',purpose:'ask',actor,room:roomA,text:'Ask A'},
      {step_key:'h2',depends_on:'a1',purpose:'handoff',actor:other,room:roomB,text:'Handoff B'},
    ]},true);
  const r2=changeRule(db,d2.id,'action',{action:'enable',expected_version:d2.version,operation_id:randomUUID()},true,()=>true,true);
  const m2=changeRule(db,r2.id,'action',{action:'run',expected_version:r2.version,operation_id:randomUUID()},true);
  const m2s1=db.prepare("SELECT msg FROM automation_step_origins WHERE run_id=? AND step_key='a1'").get(m2.run.id).msg;
  await replyAs(actor,roomA,m2s1,'Ready for B');
  changeRule(db,rBusy.id,'action',{action:'run',expected_version:rBusy.version,operation_id:randomUUID()},true);
  tick(db,'owner',fake.now+2000);
  const run2=db.prepare('SELECT state,reason FROM automation_runs WHERE id=?').get(m2.run.id);
  const step2=db.prepare("SELECT state,reason FROM automation_steps WHERE run_id=? AND step_key='h2'").get(m2.run.id);
  assert.equal(run2.state,'held');
  assert.equal(run2.reason,'busy');
  assert.equal(step2.state,'held');
  assert.equal(step2.reason,'busy');
});
