import './enable-work.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {linkSync,mkdtempSync,mkdirSync,realpathSync,renameSync,rmSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Readable} from 'node:stream';
import {WorkStore} from '../dist/work-store.js';
import {changeProject,projects} from '../dist/work-projects.js';
import {installScheduler,changeRule,findRule} from '../dist/scheduler/store.js';
import {updateControl,controlState} from '../dist/scheduler/control.js';
import {head,tick} from '../dist/scheduler/runner.js';
import {isSourceEnabled,listSources,setSourceEnabled} from '../dist/scheduler/events.js';
import {commitConditionProbes,notifyFileChange,parseRelativeProjectPath,reportFileWatchLoss,sampleSystemMetric,startFileWatchers} from '../dist/scheduler/conditions.js';
import {serveWork} from '../dist/dashboard-work.js';

process.env.UNION_MCP_WAKE_COORDINATION='enforce';

function makeEnv(t){
  const dir=realpathSync.native(mkdtempSync(join(tmpdir(),'union-cond-')));
  const projDir=join(dir,'project');
  const outsideDir=join(dir,'outside');
  mkdirSync(projDir,{recursive:true});
  mkdirSync(outsideDir,{recursive:true});
  writeFileSync(join(projDir,'status.txt'),'initial-v1','utf8');
  writeFileSync(join(outsideDir,'secret.txt'),'outside-secret','utf8');
  const store=new WorkStore(join(dir,'work.sqlite'));
  installScheduler(store.db);
  assert.equal(changeProject(store.db,{action:'register',root:projDir,name:'Demo'}),true);
  const project=projects(store.db).find(p=>p.root===projDir);
  assert.ok(project);
  t.after(()=>{
    store.close();
    rmSync(dir,{recursive:true,force:true,maxRetries:5});
  });
  return {dir,projDir,outsideDir,store,db:store.db,project};
}

test('condition.file and condition.system have independent default-off switches, zero idle sampling, and LAN redaction',async t=>{
  const {db,store,project}=makeEnv(t);
  assert.equal(isSourceEnabled(db,'condition.file'),false);
  assert.equal(isSourceEnabled(db,'condition.system'),false);
  const srcs=listSources(db,true);
  assert.equal(srcs.find(s=>s.source==='condition.file')?.enabled,false);
  assert.equal(srcs.find(s=>s.source==='condition.system')?.enabled,false);

  const fDraft=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Watch status',
    trigger:{type:'condition',source:'condition.file',project_id:project.id,path:'status.txt'}},true);
  const sDraft=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'CPU high',
    trigger:{type:'condition',source:'condition.system',metric:'cpu_percent',high:85,low:70,for_ms:180000,cooldown_ms:120000}},true);

  // Both rejected while disabled; enabling one leaves the other disabled
  assert.throws(()=>changeRule(db,fDraft.id,'action',{action:'enable',expected_version:fDraft.version,operation_id:randomUUID()},true),{code:'SOURCE_DISABLED'});
  assert.throws(()=>changeRule(db,sDraft.id,'action',{action:'enable',expected_version:sDraft.version,operation_id:randomUUID()},true),{code:'SOURCE_DISABLED'});
  assert.throws(()=>setSourceEnabled(db,'condition.file',true,false),{code:'LOCAL_ONLY'});
  assert.throws(()=>setSourceEnabled(db,'condition.system',true,false),{code:'LOCAL_ONLY'});

  // Zero idle work when disabled
  assert.equal(head(db),undefined);
  assert.equal(tick(db,'owner',Date.now()),0);

  setSourceEnabled(db,'condition.file',true,true);
  assert.equal(isSourceEnabled(db,'condition.file'),true);
  assert.equal(isSourceEnabled(db,'condition.system'),false);
  assert.throws(()=>changeRule(db,sDraft.id,'action',{action:'enable',expected_version:sDraft.version,operation_id:randomUUID()},true),{code:'SOURCE_DISABLED'});
  const fRule=changeRule(db,fDraft.id,'action',{action:'enable',expected_version:fDraft.version,operation_id:randomUUID()},true);
  assert.equal(fRule.state,'active');
  assert.equal(fRule.condition_state?.status,'armed');

  // LAN redacts project_id, path, metric/thresholds and blocks edits/enable
  const httpReq=async(path,body,local=false)=>{
    const req=Object.assign(Readable.from(body?[JSON.stringify(body)]:[]),{method:body?'POST':'GET'});
    let status,out;
    await serveWork(store,new URL('http://localhost/api/work/automations'+path),req,
      {writeHead(s){status=s},end(s){out=JSON.parse(s)}},local,()=>true,()=>true,true);
    return {status,out};
  };
  const lanRule=await httpReq('/'+fRule.id,null,false);
  assert.equal(lanRule.status,200);
  assert.deepEqual(lanRule.out.trigger,{type:'condition',source:'condition.file'});
  assert.equal('project_id' in lanRule.out.trigger,false);
  assert.equal('path' in lanRule.out.trigger,false);
  const lanCreate=await httpReq('',{operation_id:randomUUID(),title:'LAN cond',
    trigger:{type:'condition',source:'condition.system',metric:'cpu_percent',high:85,low:70}},false);
  assert.equal(lanCreate.status,403);
});

test('condition.file enforces path/secret/junction boundaries, 2s burst coalescing, SHA-256 dedup, atomic rename, and explicit unavailable states',async t=>{
  const {db,projDir,outsideDir,project}=makeEnv(t);
  setSourceEnabled(db,'condition.file',true,true);

  // Reject path escapes, ADS, .git, dependency dirs, secrets, and own outputs
  for(const badPath of [
    '../outside/secret.txt','sub/../../outside/secret.txt','C:\\Windows\\win.ini','/etc/passwd',
    'status.txt:ads','CON','sub/NUL.txt','.git/HEAD','sub/.git/config','node_modules/a/index.js','.env','.env.production',
    'keys/prod.key','tls/cert.pem','auth.json','work.sqlite','.artifacts/report.md',
  ]){
    assert.throws(()=>changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Bad '+badPath,
      trigger:{type:'condition',source:'condition.file',project_id:project.id,path:badPath}},true),
      {code:'INVALID_RULE'},badPath);
  }

  // Real Windows NTFS junction pointing outside the project is blocked on enable
  const juncDir=join(projDir,'linked');
  symlinkSync(outsideDir,juncDir,'junction');
  const jDraft=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Junction escape',
    trigger:{type:'condition',source:'condition.file',project_id:project.id,path:'linked/secret.txt'}},true);
  assert.throws(()=>changeRule(db,jDraft.id,'action',{action:'enable',expected_version:jDraft.version,operation_id:randomUUID()},true),
    {code:'CONDITION_UNAVAILABLE'});

  // Enable valid file rule
  const draft=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Watch status',
    trigger:{type:'condition',source:'condition.file',project_id:project.id,path:'status.txt'}},true);
  const rule=changeRule(db,draft.id,'action',{action:'enable',expected_version:draft.version,operation_id:randomUUID()},true);
  const t0=1_760_000_000_000;

  // Duplicate notifications with identical file content never trigger
  notifyFileChange(db,rule.id,t0);
  assert.equal(head(db),t0+2000);
  assert.equal(tick(db,'owner',t0+1500),0); // still in 2s coalesce window
  tick(db,'owner',t0+2000);
  assert.equal(findRule(db,rule.id).used,0);

  // Burst of rapid edits + atomic rename within 2s coalesces into strictly ONE run
  writeFileSync(join(projDir,'status.txt'),'burst-1','utf8');
  notifyFileChange(db,rule.id,t0+3000);
  writeFileSync(join(projDir,'status.tmp'),'burst-final','utf8');
  renameSync(join(projDir,'status.tmp'),join(projDir,'status.txt'));
  notifyFileChange(db,rule.id,t0+3400);
  notifyFileChange(db,rule.id,t0+3900);
  assert.equal(tick(db,'owner',t0+4999),0);
  tick(db,'owner',t0+5000);
  assert.equal(findRule(db,rule.id).used,1);
  const runs1=db.prepare('SELECT occurrence_key FROM automation_runs WHERE rule_id=?').all(rule.id);
  assert.equal(runs1.length,1);
  assert.equal(runs1[0].occurrence_key,`event:condition.file:cond:${rule.id}:1`);

  // Second duplicate notification for unchanged settled file triggers nothing
  notifyFileChange(db,rule.id,t0+6000);
  tick(db,'owner',t0+8000);
  assert.equal(findRule(db,rule.id).used,1);

  // Watch loss marks explicit unavailable state
  reportFileWatchLoss(db,rule.id,'watch_lost',t0+9000);
  assert.equal(findRule(db,rule.id).condition_state?.status,'unavailable');
  assert.equal(findRule(db,rule.id).condition_state?.reason,'watch_lost');

  // Re-arm via pause -> edit -> enable preserves durable ordinal (next crossing is :2, never collides with :1)
  const paused=changeRule(db,rule.id,'action',{action:'pause',expected_version:findRule(db,rule.id).version,operation_id:randomUUID()},true);
  const edited=changeRule(db,paused.id,'edit',{operation_id:randomUUID(),expected_version:paused.version,title:'Watch status v2',
    trigger:{type:'condition',source:'condition.file',project_id:project.id,path:'status.txt'}},true);
  const resumed=changeRule(db,edited.id,'action',{action:'enable',expected_version:edited.version,operation_id:randomUUID()},true);
  assert.equal(resumed.condition_state?.status,'armed');
  writeFileSync(join(projDir,'status.txt'),'post-edit-v2','utf8');
  notifyFileChange(db,resumed.id,t0+9500);
  tick(db,'owner',t0+11500);
  assert.equal(findRule(db,resumed.id).used,2);
  const ordKeys=db.prepare('SELECT occurrence_key FROM automation_runs WHERE rule_id=? ORDER BY seq').all(resumed.id).map(r=>r.occurrence_key);
  assert.deepEqual(ordKeys,[`event:condition.file:cond:${rule.id}:1`,`event:condition.file:cond:${rule.id}:2`]);

  // Runtime substitution of subdirectory with NTFS junction fails closed and marks symlink_blocked
  const subDir=join(projDir,'sub');
  mkdirSync(subDir);
  writeFileSync(join(subDir,'data.txt'),'v1','utf8');
  const sDraft=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Watch sub',
    trigger:{type:'condition',source:'condition.file',project_id:project.id,path:'sub/data.txt'}},true);
  const sRule=changeRule(db,sDraft.id,'action',{action:'enable',expected_version:sDraft.version,operation_id:randomUUID()},true);
  rmSync(subDir,{recursive:true,force:true});
  symlinkSync(outsideDir,subDir,'junction');
  writeFileSync(join(outsideDir,'data.txt'),'evil-v2','utf8');
  notifyFileChange(db,sRule.id,t0+10000);
  tick(db,'owner',t0+12000);
  assert.equal(findRule(db,sRule.id).used,0);
  assert.equal(findRule(db,sRule.id).condition_state?.status,'unavailable');
  assert.equal(findRule(db,sRule.id).condition_state?.reason,'symlink_blocked');

  // Rename away / delete target file marks file_missing
  unlinkSync(join(projDir,'status.txt'));
  notifyFileChange(db,resumed.id,t0+13000);
  tick(db,'owner',t0+15000);
  assert.equal(findRule(db,resumed.id).used,2);
  assert.equal(findRule(db,resumed.id).condition_state?.status,'unavailable');
  assert.equal(findRule(db,resumed.id).condition_state?.reason,'file_missing');

  // Re-create file, re-arm, then archive project -> immediately unavailable (project_revoked)
  writeFileSync(join(projDir,'status.txt'),'restored','utf8');
  const p2=changeRule(db,resumed.id,'action',{action:'pause',expected_version:findRule(db,resumed.id).version,operation_id:randomUUID()},true);
  const r2=changeRule(db,p2.id,'action',{action:'enable',expected_version:p2.version,operation_id:randomUUID()},true);
  assert.equal(r2.condition_state?.status,'armed');
  assert.equal(changeProject(db,{action:'archive',id:project.id,archived:true}),true);
  assert.equal(findRule(db,r2.id).condition_state?.status,'unavailable');
  assert.equal(findRule(db,r2.id).condition_state?.reason,'project_revoked');
});

test('condition.system enforces allowlist, hold duration, hysteresis cooldown, insufficient samples, and real OS sampler',async t=>{
  const {db}=makeEnv(t);
  setSourceEnabled(db,'condition.system',true,true);

  // Reject non-allowlisted metric and low >= high
  assert.throws(()=>changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Bad metric',
    trigger:{type:'condition',source:'condition.system',metric:'shell_cmd',high:85,low:70}},true));
  assert.throws(()=>changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Bad bounds',
    trigger:{type:'condition',source:'condition.system',metric:'cpu_percent',high:70,low:70}},true));

  const draft=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'CPU > 85% for 3m',
    trigger:{type:'condition',source:'condition.system',metric:'cpu_percent',high:85,low:70,for_ms:180000,cooldown_ms:120000}},true);
  const rule=changeRule(db,draft.id,'action',{action:'enable',expected_version:draft.version,operation_id:randomUUID()},true);

  let sample=50;
  const sampler=()=>sample;
  let now=1_760_100_000_000;
  const step=(val,dt=10000)=>{sample=val;now+=dt;tick(db,'owner',now,()=>true,true,sampler)};

  // Jitter: 90% for 2m (<3m) then drops to 80% -> zero triggers
  step(50,0);
  for(let i=0;i<12;i++)step(90,10000); // 110s above 85%
  assert.equal(findRule(db,rule.id).condition_state?.status,'rising');
  assert.equal(findRule(db,rule.id).used,0);
  step(80,10000);
  assert.equal(findRule(db,rule.id).condition_state?.status,'armed');
  assert.equal(findRule(db,rule.id).used,0);

  // Missing sample during rising -> explicit insufficient_samples, resets hold
  step(92,10000);
  step(92,10000);
  step(null,10000);
  assert.equal(findRule(db,rule.id).condition_state?.status,'insufficient_samples');
  assert.equal(findRule(db,rule.id).condition_state?.reason,'missing_samples');
  assert.equal(findRule(db,rule.id).used,0);

  // Stale sample gap (>35s) during rising -> explicit insufficient_samples, never fires across gap
  step(91,10000); // resumes rising at now
  step(91,190000); // 190s gap without intermediate samples!
  assert.equal(findRule(db,rule.id).condition_state?.status,'insufficient_samples');
  assert.equal(findRule(db,rule.id).condition_state?.reason,'stale_samples');
  assert.equal(findRule(db,rule.id).used,0);

  // Continuous >85% for full 180s -> fires strictly ONCE with ordinal 1
  step(90,10000); // since = now
  for(let i=1;i<=17;i++){step(90,10000);assert.equal(findRule(db,rule.id).used,0)}
  step(90,10000); // elapsed = 180s -> FIRE!
  assert.equal(findRule(db,rule.id).used,1);
  assert.equal(findRule(db,rule.id).condition_state?.status,'fired');
  assert.equal(db.prepare('SELECT occurrence_key FROM automation_runs WHERE rule_id=?').get(rule.id).occurrence_key,
    `event:condition.system:cond:${rule.id}:1`);

  // Stays high or oscillates between 70 and 95 -> zero duplicate triggers
  step(95,10000);step(75,10000);step(92,10000);
  assert.equal(findRule(db,rule.id).used,1);
  assert.equal(findRule(db,rule.id).condition_state?.status,'fired');

  // Partial cooldown (<120s) then bounce >= 70 -> does NOT re-arm
  for(let i=0;i<6;i++)step(65,10000);
  assert.equal(findRule(db,rule.id).condition_state?.status,'cooling');
  step(72,10000);
  assert.equal(findRule(db,rule.id).condition_state?.status,'fired');

  // Full cooldown (<70% for 120s) -> re-arms, then second 180s spike fires ordinal 2
  step(60,10000); // cooling since = now
  for(let i=1;i<=11;i++)step(60,10000);
  assert.equal(findRule(db,rule.id).condition_state?.status,'cooling');
  step(60,10000); // elapsed = 120s -> armed!
  assert.equal(findRule(db,rule.id).condition_state?.status,'armed');
  step(88,10000);
  for(let i=1;i<=18;i++)step(88,10000);
  assert.equal(findRule(db,rule.id).used,2);
  const keys=db.prepare('SELECT occurrence_key FROM automation_runs WHERE rule_id=? ORDER BY seq').all(rule.id).map(r=>r.occurrence_key);
  assert.deepEqual(keys,[`event:condition.system:cond:${rule.id}:1`,`event:condition.system:cond:${rule.id}:2`]);

  // Global pause resets in-flight rising window and stops sampling
  step(50,10000);
  for(let i=1;i<=12;i++)step(50,10000);
  step(91,10000);
  assert.equal(findRule(db,rule.id).condition_state?.status,'rising');
  const ctrl=controlState(db);
  updateControl(db,{action:'pause',expected_version:ctrl.version,operation_id:randomUUID()},true);
  assert.equal(head(db),undefined);
  updateControl(db,{action:'resume',expected_version:controlState(db).version,operation_id:randomUUID()},true);
  assert.equal(findRule(db,rule.id).condition_state?.status,'armed');

  // Expired condition.system rule auto-ends cleanly and stops idle sampling
  const expDraft=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Expiring CPU',
    expires:Date.now()+60000,
    trigger:{type:'condition',source:'condition.system',metric:'memory_percent',high:90,low:70,for_ms:180000,cooldown_ms:120000}},true);
  const expRule=changeRule(db,expDraft.id,'action',{action:'enable',expected_version:expDraft.version,operation_id:randomUUID()},true);
  tick(db,'owner',expRule.expires+1000,()=>true,true,()=>50);
  assert.equal(findRule(db,expRule.id).state,'ended');

  // Real default OS sampler returns valid memory_percent and 2-point cpu_percent delta
  const mem=sampleSystemMetric('memory_percent');
  assert.ok(mem!==null&&mem>=0&&mem<=100);
  assert.equal(sampleSystemMetric('cpu_percent'),null); // first snapshot establishes baseline
  const cpu=sampleSystemMetric('cpu_percent');
  assert.ok(cpu===null||(cpu>=0&&cpu<=100));
});

test('startFileWatchers observes real atomic rename on disk and closes cleanly',async t=>{
  const {db,projDir,project}=makeEnv(t);
  setSourceEnabled(db,'condition.file',true,true);
  const draft=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Live watch',
    trigger:{type:'condition',source:'condition.file',project_id:project.id,path:'status.txt'}},true);
  const rule=changeRule(db,draft.id,'action',{action:'enable',expected_version:draft.version,operation_id:randomUUID()},true);
  let woke=0;
  const watchers=startFileWatchers(db,()=>{woke++});
  t.after(()=>watchers.close());
  watchers.sync();
  writeFileSync(join(projDir,'status.next'),'updated-via-rename','utf8');
  renameSync(join(projDir,'status.next'),join(projDir,'status.txt'));
  const deadline=Date.now()+2000;
  while(Date.now()<deadline&&woke===0)await new Promise(r=>setTimeout(r,25));
  assert.ok(woke>=1);
  const cond=db.prepare('SELECT pending_at FROM automation_conditions WHERE rule_id=?').get(rule.id);
  assert.ok(cond&&cond.pending_at!=null);
  tick(db,'owner',Number(cond.pending_at)+2000);
  assert.equal(findRule(db,rule.id).used,1);
});

test('P5c round 1 regressions: hardlinks/privateProjectPath, watcher rebind & maintenance, clock rollback, bounds, pause re-baseline, standby skip, and expiry sync',async t=>{
  const {db,projDir,outsideDir,project}=makeEnv(t);
  setSourceEnabled(db,'condition.file',true,true);
  setSourceEnabled(db,'condition.system',true,true);

  // Blocker 3: hard links, privateProjectPath, *.db, *.sqlite3, COM0/LPT0 blocked
  for(const bad of ['AppData/local.txt','.kube/config','.docker/config.json','NTUSER.DAT','app.db','app.sqlite3','COM0','LPT0','id_dsa']){
    assert.throws(()=>changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Bad '+bad,
      trigger:{type:'condition',source:'condition.file',project_id:project.id,path:bad}},true),{code:'INVALID_RULE'},bad);
  }
  const hardTarget=join(outsideDir,'hard-outside.txt');
  const hardInProj=join(projDir,'hardlink.txt');
  writeFileSync(hardTarget,'secret-via-hardlink','utf8');
  linkSync(hardTarget,hardInProj);
  const hlDraft=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Hardlink',
    trigger:{type:'condition',source:'condition.file',project_id:project.id,path:'hardlink.txt'}},true);
  assert.throws(()=>changeRule(db,hlDraft.id,'action',{action:'enable',expected_version:hlDraft.version,operation_id:randomUUID()},true),
    {code:'CONDITION_UNAVAILABLE'});

  // Important 3: high=100 and low=0 rejected so dead rules cannot be created
  assert.throws(()=>changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'High 100',
    trigger:{type:'condition',source:'condition.system',metric:'cpu_percent',high:100,low:50}},true));
  assert.throws(()=>changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Low 0',
    trigger:{type:'condition',source:'condition.system',metric:'cpu_percent',high:80,low:0}},true));

  // Blocker 1 & 2: burst notify returns true only once per burst; watcher rebinds on edit & stops in maintenance; reportFileWatchLoss ignores paused rules
  writeFileSync(join(projDir,'file-a.txt'),'a0','utf8');
  writeFileSync(join(projDir,'file-b.txt'),'b0','utf8');
  const dA=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Rebind',
    trigger:{type:'condition',source:'condition.file',project_id:project.id,path:'file-a.txt'}},true);
  const rA=changeRule(db,dA.id,'action',{action:'enable',expected_version:dA.version,operation_id:randomUUID()},true);
  let avail=true,wakes=0;
  const watchers=startFileWatchers(db,()=>{wakes++},()=>avail);
  t.after(()=>watchers.close());
  watchers.sync();
  const pA=changeRule(db,rA.id,'action',{action:'pause',expected_version:rA.version,operation_id:randomUUID()},true);
  // Paused rule ignores late reportFileWatchLoss and syncs condition_state to paused
  reportFileWatchLoss(db,pA.id,'watch_lost');
  assert.equal(findRule(db,pA.id).condition_state?.status,'paused');
  const eB=changeRule(db,pA.id,'edit',{operation_id:randomUUID(),expected_version:pA.version,title:'Rebind B',
    trigger:{type:'condition',source:'condition.file',project_id:project.id,path:'file-b.txt'}},true);
  const rB=changeRule(db,eB.id,'action',{action:'enable',expected_version:eB.version,operation_id:randomUUID()},true);
  watchers.sync();
  // Maintenance drops watchers and refuses writes
  avail=false;watchers.sync();
  const wBefore=wakes;
  writeFileSync(join(projDir,'file-b.txt'),'b-maint','utf8');
  await new Promise(r=>setTimeout(r,100));
  assert.equal(wakes,wBefore);
  assert.equal(db.prepare('SELECT pending_at FROM automation_conditions WHERE rule_id=?').get(rB.id).pending_at,null);
  avail=true;watchers.sync();
  writeFileSync(join(projDir,'file-b.txt'),'b-after','utf8');
  const dl=Date.now()+2000;
  while(Date.now()<dl&&wakes===wBefore)await new Promise(r=>setTimeout(r,25));
  assert.ok(wakes>wBefore);

  // Important 4: global pause clears last_digest so paused-period file edit is re-baselined and NOT retroactively fired
  const t1=1_760_200_000_000;
  const dP=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Pause rebaseline',
    trigger:{type:'condition',source:'condition.file',project_id:project.id,path:'status.txt'}},true);
  const rP=changeRule(db,dP.id,'action',{action:'enable',expected_version:dP.version,operation_id:randomUUID()},true);
  updateControl(db,{action:'pause',expected_version:controlState(db).version,operation_id:randomUUID()},true);
  writeFileSync(join(projDir,'status.txt'),'edited-during-pause','utf8');
  updateControl(db,{action:'resume',expected_version:controlState(db).version,operation_id:randomUUID()},true);
  // First touch after resume re-baselines without firing; subsequent real change DOES fire
  assert.equal(notifyFileChange(db,rP.id,t1),true);
  assert.equal(notifyFileChange(db,rP.id,t1+100),false); // burst dedup
  tick(db,'owner',t1+2000);
  assert.equal(findRule(db,rP.id).used,0);
  writeFileSync(join(projDir,'status.txt'),'edited-after-resume','utf8');
  notifyFileChange(db,rP.id,t1+3000);
  tick(db,'owner',t1+5000);
  assert.equal(findRule(db,rP.id).used,1);

  // Important 1 & 5: clock rollback does not freeze condition.system; standby scheduler does not sample while lease held
  const dSys=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Rollback sys',
    trigger:{type:'condition',source:'condition.system',metric:'memory_percent',high:85,low:70,for_ms:60000,cooldown_ms:60000}},true);
  const rSys=changeRule(db,dSys.id,'action',{action:'enable',expected_version:dSys.version,operation_id:randomUUID()},true);
  tick(db,'owner',t1+10000,()=>true,true,()=>90);
  assert.equal(findRule(db,rSys.id).condition_state?.status,'rising');
  // Clock rolls back 1 hour before last_sample_at: head returns 0 so tick recovers immediately
  const rolledBack=t1-3_600_000;
  assert.equal(head(db,true,rolledBack),0);
  tick(db,'owner',rolledBack,()=>true,true,()=>90);
  assert.equal(findRule(db,rSys.id).condition_state?.status,'insufficient_samples');
  // Standby owner sees unexpired lease held by 'owner' -> zero sampler calls!
  let standbyCalls=0;
  assert.equal(tick(db,'standby',rolledBack+5000,()=>true,true,()=>{standbyCalls++;return 50}),0);
  assert.equal(standbyCalls,0);

  // Important 4: expired condition.file transitions to ended (not unavailable), and archiving project ignores paused rules
  const expAt=Date.now()+60000;
  const dExp=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Exp file',
    expires:expAt,trigger:{type:'condition',source:'condition.file',project_id:project.id,path:'file-a.txt'}},true);
  const rExp=changeRule(db,dExp.id,'action',{action:'enable',expected_version:dExp.version,operation_id:randomUUID()},true);
  notifyFileChange(db,rExp.id,expAt+1000);
  tick(db,'owner',expAt+4000);
  assert.equal(findRule(db,rExp.id).state,'ended');
  assert.equal(findRule(db,rExp.id).condition_state?.status,'paused');
  const pKeep=changeRule(db,rP.id,'action',{action:'pause',expected_version:findRule(db,rP.id).version,operation_id:randomUUID()},true);
  assert.equal(changeProject(db,{action:'archive',id:project.id,archived:true}),true);
  assert.equal(findRule(db,pKeep.id).condition_state?.status,'paused');
});

test('P5c round 2 regressions: fast pause/resume re-baseline, maintenance auto-recovery, SQLITE_BUSY pendingNotify recovery, cross-version probe guard, and sqlite3 sidecar ignore',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {dir,db,projDir,project}=makeEnv(t);
  setSourceEnabled(db,'condition.file',true,true);
  setSourceEnabled(db,'condition.system',true,true);

  // Minor 1: sqlite3 sidecar extensions blocked
  for(const bad of ['x.sqlite3-wal','x.sqlite3-shm','x.sqlite3-journal','x.db-journal']){
    assert.equal(parseRelativeProjectPath(bad),null,bad);
  }

  // Important 2: sync() returns undefined when idle, 1000 during maintenance if active file rule exists
  let avail=false;
  const idleWatchers=startFileWatchers(db,()=>{},()=>avail);
  t.after(()=>idleWatchers.close());
  assert.equal(idleWatchers.sync(),undefined);

  const dF=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Watch R2',
    trigger:{type:'condition',source:'condition.file',project_id:project.id,path:'status.txt'}},true);
  const rF=changeRule(db,dF.id,'action',{action:'enable',expected_version:dF.version,operation_id:randomUUID()},true);
  assert.equal(idleWatchers.sync(),1000);
  avail=true;
  assert.equal(idleWatchers.sync(),undefined);

  // Important 1b: fast pause -> resume without intermediate sync() still re-baselines last_digest so first edit after resume triggers
  updateControl(db,{action:'pause',expected_version:controlState(db).version,operation_id:randomUUID()},true);
  writeFileSync(join(projDir,'status.txt'),'changed-while-paused','utf8');
  updateControl(db,{action:'resume',expected_version:controlState(db).version,operation_id:randomUUID()},true);
  assert.equal(db.prepare('SELECT last_digest FROM automation_conditions WHERE rule_id=?').get(rF.id).last_digest,null);
  idleWatchers.sync();
  assert.ok(db.prepare('SELECT last_digest FROM automation_conditions WHERE rule_id=?').get(rF.id).last_digest!==null);
  writeFileSync(join(projDir,'status.txt'),'first-edit-after-resume','utf8');
  const t0=Date.now();
  notifyFileChange(db,rF.id,t0);
  tick(db,'owner',t0+2000);
  assert.equal(findRule(db,rF.id).used,1);
  idleWatchers.close();

  // Important 1a: SQLITE_BUSY during watch callback queues pendingNotify and next sync() flushes it cleanly
  const watcherDb=new DatabaseSync(join(dir,'work.sqlite'));
  watcherDb.exec('PRAGMA busy_timeout=10; PRAGMA foreign_keys=ON');
  const busyWatchers=startFileWatchers(watcherDb,()=>{},()=>true);
  try{
    busyWatchers.sync();
    db.exec('BEGIN EXCLUSIVE');
    try{
      writeFileSync(join(projDir,'status.txt'),'written-during-sqlite-busy','utf8');
      await new Promise(r=>setTimeout(r,150));
    }finally{if(db.isTransaction)db.exec('ROLLBACK')}
    busyWatchers.sync();
  }finally{busyWatchers.close();watcherDb.close()}
  const pend=db.prepare('SELECT pending_at FROM automation_conditions WHERE rule_id=?').get(rF.id).pending_at;
  assert.ok(pend!=null,'pendingNotify should flush change lost to SQLITE_BUSY');
  tick(db,'owner',Number(pend)+2000);
  assert.equal(findRule(db,rF.id).used,2);

  // Minor 1: commitConditionProbes ignores cross-version / changed-metric probes
  const dS=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Ver guard',
    trigger:{type:'condition',source:'condition.system',metric:'cpu_percent',high:85,low:70,for_ms:60000,cooldown_ms:60000}},true);
  const rS=changeRule(db,dS.id,'action',{action:'enable',expected_version:dS.version,operation_id:randomUUID()},true);
  assert.equal(commitConditionProbes(db,{files:[],systems:[{ruleId:rS.id,version:rS.version-1,metric:'cpu_percent',value:95}]},Date.now()),0);
  assert.equal(commitConditionProbes(db,{files:[],systems:[{ruleId:rS.id,version:rS.version,metric:'memory_percent',value:95}]},Date.now()),0);
  assert.equal(findRule(db,rS.id).condition_state?.status,'armed');
});
