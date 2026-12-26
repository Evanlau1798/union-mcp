import './enable-work.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Readable} from 'node:stream';
import {WorkStore} from '../dist/work-store.js';
import {serveWork} from '../dist/dashboard-work.js';
import {head,tick} from '../dist/scheduler/runner.js';
import {previewAllows} from '../dist/dashboard-preview.js';

const base='/api/work/automations';
const first=Date.parse('2027-01-04T01:00:00Z');
const interval={type:'interval',start:first,minutes:5};

async function lab(t,trigger=interval){
  const store=new WorkStore(':memory:');
  t.after(()=>store.close());
  let now=first-1000;
  t.mock.method(Date,'now',()=>now);
  const request=async(path,data,expected=200,local=true)=>{
    const req=Object.assign(Readable.from(data?[JSON.stringify(data)]:[]),{method:data?'POST':'GET'});
    let status,out;
    const handled=await serveWork(store,new URL('http://localhost'+base+path),req,
      {writeHead(n){status=n},end(s){out=JSON.parse(s)}},local,()=>false);
    assert.ok(handled,path);
    assert.equal(status,expected,path);
    return out;
  };
  const post=(path,body)=>request(path,{operation_id:randomUUID(),...body});
  const draft=await post('',{title:'Wake up',trigger});
  const rule=await post('/'+draft.id+'/actions',{action:'enable',expected_version:draft.version});
  const state=()=>request('/control');
  const change=async action=>post('/control',{action,expected_version:(await state()).version});
  return {db:store.db,state,change,request,rule,go:n=>tick(store.db,'test',now=n),at:n=>now=n,
    refresh:()=>request('/'+rule.id),runs:async()=>(await request('/'+rule.id+'/runs')).runs};
}

test('global pause parks future timers, never catches up paused slots, and permits no replay across clients',async t=>{
  const {db,state,request,rule,change,at,refresh,runs,go}=await lab(t);
  const initial=await state();
  assert.equal(initial.paused,false);
  const command={action:'pause',operation_id:randomUUID(),expected_version:initial.version};
  await request('/control',command,403,false);
  const receipt=await request('/control',command);
  assert.equal(receipt.paused,true);
  assert.deepEqual(await request('/control',command),receipt);
  await request('/control',{...command,operation_id:randomUUID()},409);
  assert.equal(head(db),undefined);
  assert.equal(go(first),0);
  await request('/'+rule.id+'/actions',{action:'run',operation_id:randomUUID(),expected_version:rule.version},409);
  at(first+300001);
  await change('resume');
  go(first+300002);
  assert.equal((await refresh()).next_at,first+600000);
  assert.equal((await runs()).length,0);
  go(first+600000);
  assert.equal((await runs()).length,1);
  assert.equal((await refresh()).used,1);
});

test('run summaries belong to the original reminder, are private to this host, and expire with the rule',async t=>{
 const {request,rule,db,runs,go}=await lab(t);
 go(first);
 const [original]=await runs();
 assert.equal(original.run_title,'Wake up');
 assert.equal(original.run_destination,'local');
 const edit=await request('/'+rule.id,{operation_id:randomUUID(),expected_version:rule.version,title:'New topic',trigger:interval});
 const item=(await request('')).rules[0];
 assert.equal(item.last.run_title,'Wake up');assert.equal(item.unseen,1);
 assert.equal(item.title,'New topic');
 assert.equal((await request('/'+rule.id+'/runs',undefined,200,false)).runs[0].run_title,undefined);
 await request('/'+rule.id+'/actions',{action:'ack',expected_version:edit.version,run_id:original.id,operation_id:randomUUID()});
 assert.equal((await runs())[0].run_title,'Wake up');
 assert.equal((await request('')).rules[0].unseen,0);
 await request('/'+rule.id+'/actions',{action:'delete',expected_version:edit.version,operation_id:randomUUID()});
 assert.equal(db.prepare('SELECT count(*) n FROM automation_run_labels').get().n,0);
});

test('global pause preserves pending deadlines and an expired one-off remains a manual choice',async t=>{
  const {db,change,rule,go,refresh,runs,request}=await lab(t,{type:'once',time:'09:00',date:'2027-01-04',zone:'Asia/Taipei'});
  await change('pause');
  go(first+1);
  await change('resume');
  go(first+2);
  assert.equal(head(db),undefined);
  assert.equal((await runs()).length,0);
  const paused=await refresh();
  assert.equal(paused.state,'paused');
  await request('/'+rule.id+'/actions',{action:'run',operation_id:randomUUID(),expected_version:paused.version});
  assert.equal((await runs()).length,1);
});

test('a newer timezone database recalculates future dates once without revising previous runs',async t=>{
  const {db,rule,go,refresh,runs}=await lab(t,{type:'daily',time:'09:00',zone:'Asia/Taipei'});
  go(first);
  const [before]=await runs();
  const tomorrow=first+86400000;
  db.prepare("UPDATE automation_rules SET next_at=?,tz='test-old' WHERE id=?").run(tomorrow+3600000,rule.id);
  go(first+10);
  const updated=await refresh();
  assert.equal(updated.next_at,tomorrow);
  assert.equal(updated.tz,process.versions.tz);
  assert.deepEqual((await runs())[0],before);
  const change=db.prepare('SELECT revision FROM automation_control').get();
  go(first+20);
  assert.deepEqual(db.prepare('SELECT revision FROM automation_control').get(),change);
});

test('only work preview accepts the local pause command',()=>{
  assert.ok(previewAllows('work',base+'/control','POST'));
  assert.ok(!previewAllows('onboarding',base+'/control','POST'));
});

async function external(t){
  const {fixture,params}=await import('./work-webhook-fixture.mjs');
  const {changeRule,installScheduler}=await import('../dist/scheduler/store.js');
  const {updateControl}=await import('../dist/scheduler/control.js');
  const prior=process.env.UNION_MCP_WAKE_COORDINATION;
  process.env.UNION_MCP_WAKE_COORDINATION='enforce';
  t.after(()=>{if(prior===undefined)delete process.env.UNION_MCP_WAKE_COORDINATION;else process.env.UNION_MCP_WAKE_COORDINATION=prior});
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  installScheduler(f.db);
  const draft=changeRule(f.db,undefined,'create',{title:'own',trigger:{...interval,start:f.fake.now+1000},limit:3,
    expires:f.fake.now+1800000,target:{actor:f.actor,room:f.room,text:'scheduled'},operation_id:randomUUID()},true);
  changeRule(f.db,draft.id,'action',{action:'enable',expected_version:1,operation_id:randomUUID()},true,()=>true,true);
  f.fake.now+=1000;
  tick(f.db,'controller');
  const {msg}=f.db.prepare('SELECT msg FROM automation_origins').get();
  const change=action=>updateControl(f.db,{action,expected_version:1,operation_id:randomUUID()},true);
  return {...f,msg,change};
}

test('global pause still allows a dispatched run to reach its deadline',async t=>{
  const f=await external(t);
  const {listRules}=await import('../dist/scheduler/store.js');
  const list=()=>listRules(f.db,new URLSearchParams()).rules[0];
  const pending=list();
  assert.equal(pending.last.message_id,f.msg);
  assert.equal(pending.unseen,0);
  const receipt=f.change('pause');
  assert.equal(receipt.outstanding,1);
  assert.equal(head(f.db),f.fake.now+900000);
  f.fake.now+=900000;
  tick(f.db,'controller');
  assert.equal(f.db.prepare('SELECT state FROM automation_runs').get().state,'timed_out');
  assert.equal(head(f.db),undefined);
  assert.equal(list().unseen,1);
});

test('drain removes only scheduled work, leaving the human inbox and its recovery intact',async t=>{
  const f=await external(t);
  const m=await f.user('send',{room_id:f.room,text:'still here'});
  const receipt=f.change('drain');
  assert.equal(receipt.outstanding,0);
  for(const table of ['work_notifications','work_recovery']){
    assert.deepEqual(f.db.prepare('SELECT msg FROM '+table).all().map(r=>r.msg),[m.message_id],table);
  }
  assert.equal(f.db.prepare("SELECT state FROM delivery WHERE msg=?").get(m.message_id).state,'stored');
  await f.service.deliver();
  assert.equal(f.fake.calls.length,1);
});

test('preview states the next three times and counts a full day without returning 288 rows',async t=>{
  const {request}=await lab(t);
  const result=await request('/preview',{trigger:interval,count:3});
  assert.equal(result.next_day,288);
  assert.equal(result.occurrences.length,3);
});

test('control offers a real local-only capability and list summaries track unseen reminders separately',async t=>{
  const {request,rule,runs,go}=await lab(t);
  const meta=await request('/control');
  assert.equal(meta.local,true);
  assert.equal(meta.isolated,false);
  assert.equal((await request('/control',undefined,200,false)).external,false);
  assert.equal(meta.attention,0);
  go(first);
  const [one]=await runs();
  go(first+300000);
  const [two]=await runs();
  const page=await request('');
  assert.equal(page.rules[0].last.id,two.id);
  assert.equal(page.rules[0].unseen,2);
  assert.equal((await request('/control')).attention,2);
  const mark=async run=>request('/'+rule.id+'/actions',{
    action:'ack',expected_version:rule.version,run_id:run.id,operation_id:randomUUID()});
  await mark(one);
  await mark(one);
  assert.equal((await request('/control')).attention,1);
  await mark(two);
  assert.equal((await request('/control')).attention,0);
  assert.equal((await runs()).length,2);
  assert.equal(one.unseen,1);
  assert.equal((await runs())[0].unseen,0);
});

test('global and rule operations share a replay boundary in either direction',async t=>{
  const {request,rule}=await lab(t);
  const control={action:'pause',operation_id:randomUUID(),expected_version:1};
  const individual={...control,expected_version:rule.version};
  await request('/control',control);
  const path='/'+rule.id+'/actions';
  assert.equal((await request(path,individual,409)).code,'OPERATION_CONFLICT');
  const next=randomUUID();
  await request(path,{...individual,operation_id:next});
  assert.equal((await request('/control',{action:'resume',expected_version:2,operation_id:next},409)).code,'OPERATION_CONFLICT');
});

test('only paired and live private destinations are selectable, with no connection details',async t=>{
  const f=await external(t);
  const {privateDestinations}=await import('../dist/scheduler/private.js');
  assert.deepEqual(privateDestinations(f.db),[{actor:f.actor,room:f.room}]);
  f.db.prepare('UPDATE work_connections SET proof=NULL WHERE actor=?').run(f.actor);
  assert.deepEqual(privateDestinations(f.db),[]);
});

test('a changed zone requiring a choice invalidates the existing bot grant and any stale editor',async t=>{
  const f=await external(t);
  const trigger={type:'once',zone:'America/New_York',time:'01:30',date:'2027-11-07'};
  f.db.prepare("UPDATE automation_rules SET trigger=?,tz='prior',next_at=?").run(JSON.stringify(trigger),f.fake.now+1000);
  const version=f.db.prepare('SELECT version FROM automation_rules').get().version;
  tick(f.db,'controller');
  const row=f.db.prepare('SELECT a.state,a.approved,a.version,t.approved grant_version FROM automation_rules a JOIN automation_targets t ON a.id=t.rule_id').get();
  assert.equal(row.state,'paused');
  assert.equal(row.approved,0);
  assert.equal(row.grant_version,null);
  assert.ok(row.version>version);
});

test('preview respects remaining quota and the exclusive end date',async t=>{
  const {request}=await lab(t);
  for(const budget of [{remaining:2},{expires:first+600000}]){
    const result=await request('/preview',{trigger:interval,count:3,...budget});
    assert.equal(result.next_day,2);
    assert.equal(result.occurrences.length,2);
  }
});

test('timezone migration across multiple batches cannot stall on a newly ambiguous due slot',async t=>{
  const {db,go,rule}=await lab(t);
  const trigger={type:'once',zone:'America/New_York',time:'01:30',date:'2027-11-07'};
  db.prepare("UPDATE automation_rules SET trigger=?,tz='older' WHERE id=?").run(JSON.stringify(trigger),rule.id);
  for(let i=0;i<20;i++)db.prepare(`INSERT INTO automation_rules(id,version,state,title,trigger,created,modified,misfire,tz,next_at)
    SELECT ?,1,'active',title,trigger,created,modified,misfire,tz,next_at FROM automation_rules WHERE id=?`).run(randomUUID(),rule.id);
  go(first);
  go(first+10);
  assert.equal(db.prepare("SELECT count(*) n FROM automation_rules WHERE state='paused' AND next_at IS NULL").get().n,21);
  assert.equal(db.prepare("SELECT count(*) n FROM automation_runs").get().n,0);
});

test('a due batch blocked by another SQLite transaction is retried without charging quota twice',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {mkdtempSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {installScheduler,changeRule}=await import('../dist/scheduler/store.js');
  const dir=mkdtempSync(join(tmpdir(),'union-control-busy-'));
  const path=join(dir,'work.sqlite');
  const f=new WorkStore(path);
  const db=f.db,other=new DatabaseSync(path);
  t.after(()=>{other.close();f.close();rmSync(dir,{recursive:true,force:true,maxRetries:5})});
  db.exec('PRAGMA busy_timeout=10');
  installScheduler(db);
  const due=Date.now()+60000;
  const before=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'retry',trigger:{...interval,start:due}},true);
  changeRule(db,before.id,'action',{action:'enable',operation_id:randomUUID(),expected_version:1},true);
  other.exec('BEGIN IMMEDIATE');
  assert.throws(()=>tick(db,'a',due),err=>err.errcode===5);
  other.exec('ROLLBACK');
  assert.equal(tick(db,'a',due+500),1);
  assert.equal(tick(db,'b',due+600),0);
  assert.equal(db.prepare('SELECT used FROM automation_rules').get().used,1);
});

test('upgrading a P2b database replaces automation_cancel so drain clears automation work_recovery',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {installScheduler}=await import('../dist/scheduler/store.js');
  const {installTargets}=await import('../dist/scheduler/private.js');
  const {updateControl}=await import('../dist/scheduler/control.js');
  const f=await external(t);
  const m=await f.user('send',{room_id:f.room,text:'human survives upgrade'});
  // Simulate a pre-P2c trigger definition that lacked DELETE FROM work_recovery.
  f.db.exec(`DROP TRIGGER automation_cancel;
    CREATE TRIGGER automation_cancel AFTER UPDATE OF state ON automation_runs
      WHEN old.state='dispatched' AND new.state IN ('cancelled','timed_out') BEGIN
        UPDATE messages SET state='cancelled' WHERE id=(SELECT msg FROM automation_origins WHERE run_id=new.id);
        UPDATE delivery SET state='cancelled' WHERE msg=(SELECT msg FROM automation_origins WHERE run_id=new.id);
        DELETE FROM work_notifications WHERE msg=(SELECT msg FROM automation_origins WHERE run_id=new.id);
      END;`);
  // Ensure an automation row exists in work_recovery as in an active recovery queue.
  f.db.prepare("INSERT OR IGNORE INTO work_recovery(actor,msg,room,kind,created,source,owner,due) VALUES(?,?,?,'work.direct_message',?,1,'sub',?)")
    .run(f.actor,f.msg,f.room,f.fake.now,f.fake.now);
  const upgraded=new DatabaseSync(process.env.UNION_MCP_WORK_DB);
  try{
    upgraded.exec('PRAGMA foreign_keys=ON');
    // Atomicity check: while another writer holds a write lock, upgrade must not run outside BEGIN IMMEDIATE.
    const blocker=new DatabaseSync(process.env.UNION_MCP_WORK_DB);
    try{
      upgraded.exec('PRAGMA busy_timeout=10');
      blocker.exec('BEGIN IMMEDIATE');
      assert.throws(()=>installTargets(upgraded),err=>err.errcode===5);
      // Old trigger must still exist intact (never half-dropped).
      assert.ok(blocker.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='automation_cancel'").get());
      blocker.exec('ROLLBACK');
    }finally{blocker.close()}
    upgraded.exec('PRAGMA busy_timeout=3000');
    installScheduler(upgraded);
    const schemaBefore=Number(upgraded.prepare('PRAGMA schema_version').get().schema_version);
    const second=new DatabaseSync(process.env.UNION_MCP_WORK_DB);
    try{
      installScheduler(second);
    }finally{second.close()}
    assert.equal(Number(upgraded.prepare('PRAGMA schema_version').get().schema_version),schemaBefore);
    updateControl(upgraded,{action:'drain',expected_version:1,operation_id:randomUUID()},true);
    assert.deepEqual(upgraded.prepare('SELECT msg FROM work_recovery').all().map(r=>r.msg),[m.message_id]);
  }finally{upgraded.close()}
});

test('private one-off rule recovers after global pause or rule pause and retries after temporary hold',async t=>{
  const {fixture,params}=await import('./work-webhook-fixture.mjs');
  const {changeRule,installScheduler,findRule}=await import('../dist/scheduler/store.js');
  const {updateControl}=await import('../dist/scheduler/control.js');
  const prior=process.env.UNION_MCP_WAKE_COORDINATION;
  process.env.UNION_MCP_WAKE_COORDINATION='enforce';
  t.after(()=>{if(prior===undefined)delete process.env.UNION_MCP_WAKE_COORDINATION;else process.env.UNION_MCP_WAKE_COORDINATION=prior});
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  installScheduler(f.db);
  // Path A: global pause over one-off due slot
  const onceTrigger={type:'once',zone:'Asia/Taipei',date:'2027-01-04',time:'09:00'};
  f.fake.now=first-60000;
  f.db.prepare('UPDATE work_event_links SET expires=?').run(first+3600000);
  const d1=changeRule(f.db,undefined,'create',{title:'once-global',trigger:onceTrigger,limit:3,
    expires:first+3600000,target:{actor:f.actor,room:f.room,text:'global recover'},operation_id:randomUUID()},true);
  const a1=changeRule(f.db,d1.id,'action',{action:'enable',expected_version:1,operation_id:randomUUID()},true,()=>true,true);
  updateControl(f.db,{action:'pause',expected_version:1,operation_id:randomUUID()},true);
  f.fake.now=first+5000;
  updateControl(f.db,{action:'resume',expected_version:2,operation_id:randomUUID()},true);
  tick(f.db,'controller',f.fake.now);
  const p1=findRule(f.db,a1.id);
  assert.equal(p1.state,'paused');
  const r1=changeRule(f.db,p1.id,'action',{action:'run',expected_version:p1.version,operation_id:randomUUID()},true);
  assert.equal(r1.run.state,'dispatched');
  assert.equal(findRule(f.db,p1.id).state,'ended');
  // Cancel r1 so bot is free for Path B
  changeRule(f.db,p1.id,'action',{action:'cancel',run_id:r1.run.id,expected_version:findRule(f.db,p1.id).version,operation_id:randomUUID()},true);
  // Path B: single-rule pause over one-off due slot, first attempt held (no receiver), second succeeds
  f.fake.now=first-60000;
  const d2=changeRule(f.db,undefined,'create',{title:'once-rule',trigger:onceTrigger,limit:3,
    expires:first+3600000,target:{actor:f.actor,room:f.room,text:'single recover'},operation_id:randomUUID()},true);
  const a2=changeRule(f.db,d2.id,'action',{action:'enable',expected_version:1,operation_id:randomUUID()},true,()=>true,true);
  const p2=changeRule(f.db,a2.id,'action',{action:'pause',expected_version:a2.version,operation_id:randomUUID()},true);
  f.fake.now=first+5000;
  f.db.exec('DELETE FROM work_event_links');
  const held=changeRule(f.db,p2.id,'action',{action:'run',expected_version:p2.version,operation_id:randomUUID()},true);
  assert.equal(held.run.state,'held');
  assert.equal(findRule(f.db,p2.id).state,'paused');
  await f.run('events/subscribe',params());
  f.db.prepare('UPDATE work_event_links SET expires=?').run(first+3600000);
  const r2=changeRule(f.db,p2.id,'action',{action:'run',expected_version:p2.version,operation_id:randomUUID()},true);
  assert.equal(r2.run.state,'dispatched');
  assert.equal(findRule(f.db,p2.id).state,'ended');
  assert.throws(()=>changeRule(f.db,p2.id,'action',{action:'run',expected_version:findRule(f.db,p2.id).version,operation_id:randomUUID()},true),{code:'NOT_ACTIVE'});
});

test('clock rollback after global resume does not skip a rule armed after that resume',async t=>{
  const {change,at,request,db}=await lab(t);
  await change('pause');
  at(first+10000);
  await change('resume');
  // NTP rolls clock backward before the prior resumed timestamp.
  at(first-5000);
  const fresh=await request('',{title:'after-rollback',operation_id:randomUUID(),trigger:{type:'interval',start:first,minutes:5}});
  await request('/'+fresh.id+'/actions',{action:'enable',expected_version:fresh.version,operation_id:randomUUID()});
  at(first);
  tick(db,'test',first);
  assert.equal((await request('/'+fresh.id+'/runs')).runs.length,1);
});

test('LAN clients cannot acknowledge notices of private rules',async t=>{
  const f=await external(t);
  const {changeRule}=await import('../dist/scheduler/store.js');
  const {controlState}=await import('../dist/scheduler/control.js');
  f.change('pause');
  f.fake.now+=900000;
  tick(f.db,'controller',f.fake.now);
  const run=f.db.prepare("SELECT id,rule_id FROM automation_runs WHERE state='timed_out'").get();
  const ver=f.db.prepare('SELECT version FROM automation_rules WHERE id=?').get(run.rule_id).version;
  assert.equal(controlState(f.db).attention,1);
  assert.throws(()=>changeRule(f.db,run.rule_id,'action',{action:'ack',run_id:run.id,expected_version:ver,operation_id:randomUUID()},false),{code:'LOCAL_ONLY'});
  assert.equal(controlState(f.db).attention,1);
  changeRule(f.db,run.rule_id,'action',{action:'ack',run_id:run.id,expected_version:ver,operation_id:randomUUID()},true);
  assert.equal(controlState(f.db).attention,0);
});

test('preview trims DST exceptions outside remaining or expires and enforces max expires',async t=>{
  const {request,at}=await lab(t);
  at(Date.parse('2027-03-13T00:00:00Z'));
  const dst={type:'daily',time:'02:30',zone:'America/New_York'};
  const byRemaining=await request('/preview',{trigger:dst,count:5,remaining:1});
  assert.equal(byRemaining.occurrences.length,1);
  assert.deepEqual(byRemaining.exceptions,[]);
  const byExpires=await request('/preview',{trigger:dst,count:5,expires:Date.parse('2027-03-13T12:00:00Z')});
  assert.equal(byExpires.occurrences.length,1);
  assert.deepEqual(byExpires.exceptions,[]);
  const beforeJump=await request('/preview',{trigger:dst,count:5,expires:Date.parse('2027-03-14T06:45:00Z')});
  assert.deepEqual(beforeJump.exceptions,[]);
  const afterJump=await request('/preview',{trigger:dst,count:5,expires:Date.parse('2027-03-14T07:05:00Z')});
  assert.deepEqual(afterJump.exceptions,[{date:'2027-03-14',reason:'nonexistent'}]);
  await request('/preview',{trigger:dst,count:3,expires:253402300800000},400);
});

test('GET control performs no SQLite writes even in enforce mode on a fresh database',async t=>{
  const {request,db}=await lab(t);
  const prior=process.env.UNION_MCP_WAKE_COORDINATION;
  process.env.UNION_MCP_WAKE_COORDINATION='enforce';
  t.after(()=>{if(prior===undefined)delete process.env.UNION_MCP_WAKE_COORDINATION;else process.env.UNION_MCP_WAKE_COORDINATION=prior});
  db.exec('PRAGMA query_only=ON');
  try{
    const meta=await request('/control');
    assert.deepEqual(meta.destinations,[]);
  }finally{db.exec('PRAGMA query_only=OFF')}
});
