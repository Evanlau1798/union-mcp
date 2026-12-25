import './enable-work.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {fixture,params} from './work-webhook-fixture.mjs';
import {installScheduler,changeRule,findRule} from '../dist/scheduler/store.js';
import {head,tick} from '../dist/scheduler/runner.js';
import {isSourceEnabled,setSourceEnabled} from '../dist/scheduler/events.js';
import {configureGitHubIntake,ingestGitHubWebhook,registerGitHubRepo,removeGitHubRepo} from '../dist/scheduler/github.js';

process.env.UNION_MCP_WAKE_COORDINATION='enforce';

// Deterministic reversible codec for offline tests (production defaults to Windows DPAPI).
const codec={
  protect:async(buf)=>Buffer.concat([Buffer.from('ENC:'),buf]),
  unprotect:async(buf)=>{assert.equal(buf.subarray(0,4).toString(),'ENC:');return buf.subarray(4)},
};

function sign(secret,raw){
  return 'sha256='+createHmac('sha256',secret).update(raw).digest('hex');
}

function issuePayload({repoId=424242,number=17,action='opened',state='open',updatedAt,body='untrusted secret text'}){
  return Buffer.from(JSON.stringify({
    action,
    repository:{id:repoId,full_name:'org/demo'},
    issue:{number,state,title:'Secret title',body,updated_at:updatedAt},
  }));
}

async function lab(t){
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  installScheduler(f.db);
  return f;
}

test('github.issues is disabled by default, rejects non-HTTPS/private endpoints and blocks ingestion without dedicated intake',async t=>{
  const {db,fake}=await lab(t);
  assert.equal(isSourceEnabled(db,'github.issues'),false);
  // Cannot enable github.issues before dedicated HTTPS intake & allowlisted repo are configured
  assert.throws(()=>setSourceEnabled(db,'github.issues',true,true),{code:'INTAKE_NOT_CONFIGURED'});
  // Reject non-HTTPS, localhost, private IP, and LAN caller for intake configuration
  for(const bad of ['http://hooks.example.com/gh','https://localhost/gh','https://127.0.0.1/gh','https://192.168.1.10/gh','https://user:pass@hooks.example.com/gh']){
    assert.throws(()=>configureGitHubIntake(db,{endpointUrl:bad,enabled:true},true),{code:'INVALID_ENDPOINT'});
  }
  assert.throws(()=>configureGitHubIntake(db,{endpointUrl:'https://hooks.example.com/gh',enabled:true},false),{code:'LOCAL_ONLY'});
  await assert.rejects(()=>registerGitHubRepo(db,{repoId:424242,secret:'whsec_test_secret_123456',actions:['opened']},false,codec),{code:'LOCAL_ONLY'});
  // Even after configuring endpoint + repo, ingestion fails closed when dedicatedIntake=false or external=false or source disabled
  configureGitHubIntake(db,{endpointUrl:'https://hooks.example.com/gh',enabled:true},true);
  await registerGitHubRepo(db,{repoId:424242,secret:'whsec_test_secret_123456',actions:['opened','reopened']},true,codec);
  // Stored secret is encrypted at rest (never plaintext in SQLite)
  const stored=db.prepare('SELECT secret_enc FROM automation_github_repos WHERE repo_id=?').get(424242).secret_enc;
  assert.ok(!String(stored).includes('whsec_test_secret_123456'));
  const raw=issuePayload({updatedAt:new Date(fake.now-5000).toISOString()});
  const headers={'x-github-delivery':randomUUID(),'x-github-event':'issues','x-hub-signature-256':sign('whsec_test_secret_123456',raw)};
  assert.equal((await ingestGitHubWebhook(db,{headers,rawBody:raw,now:fake.now,external:true,dedicatedIntake:true},codec)).status,403);
  setSourceEnabled(db,'github.issues',true,true);
  assert.equal((await ingestGitHubWebhook(db,{headers,rawBody:raw,now:fake.now,external:false,dedicatedIntake:true},codec)).status,403);
  assert.equal((await ingestGitHubWebhook(db,{headers,rawBody:raw,now:fake.now,external:true,dedicatedIntake:false},codec)).status,403);
});

test('GitHub offline vectors: valid HMAC, tampered body, same-ID replay, same-body new-ID hold, wrong repo, unknown event/action, stale time, oversize and flood',async t=>{
  const {db,fake}=await lab(t);
  const secret='whsec_offline_vector_key_999';
  configureGitHubIntake(db,{endpointUrl:'https://hooks.example.com/github',enabled:true},true);
  await registerGitHubRepo(db,{repoId:424242,secret,actions:['opened','reopened']},true,codec);
  setSourceEnabled(db,'github.issues',true,true);

  const draft=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'On GH issue',
    trigger:{type:'event',source:'github.issues',repo_id:424242,actions:['opened']}},true);
  const rule=changeRule(db,draft.id,'action',{action:'enable',expected_version:draft.version,operation_id:randomUUID()},true);

  const send=async(raw,overrideHeaders={},now=fake.now)=>{
    const headers={'x-github-delivery':randomUUID(),'x-github-event':'issues','x-hub-signature-256':sign(secret,raw),...overrideHeaders};
    return ingestGitHubWebhook(db,{headers,rawBody:raw,now,external:true,dedicatedIntake:true},codec);
  };

  // 1. Valid fresh vector -> 202 accepted, durable automation_events without raw issue body/title, triggers rule strictly once
  const id1=randomUUID();
  const raw1=issuePayload({repoId:424242,number:101,action:'opened',updatedAt:new Date(fake.now-10000).toISOString(),body:'DO NOT STORE THIS'});
  const ok1=await send(raw1,{'x-github-delivery':id1});
  assert.equal(ok1.status,202);
  assert.equal(ok1.code,'ACCEPTED');
  const evRow=db.prepare('SELECT payload FROM automation_events WHERE event_key=?').get('gh:424242:'+id1);
  assert.ok(evRow);
  assert.ok(!String(evRow.payload).includes('DO NOT STORE THIS'));
  assert.ok(!String(evRow.payload).includes('Secret title'));
  assert.equal(head(db),0);
  tick(db,'owner',fake.now);
  assert.equal(findRule(db,rule.id).used,1);

  // 2. Tampered body (even reusing valid delivery ID) -> 401 INVALID_SIGNATURE (delivery ID never replaces signature)
  const tampered=Buffer.from(raw1.toString().replace('101','102'));
  const badSig=await send(tampered,{'x-github-delivery':id1,'x-hub-signature-256':sign(secret,raw1)});
  assert.equal(badSig.status,401);
  assert.equal(badSig.code,'INVALID_SIGNATURE');

  // 3. Exact replay with same delivery ID and valid signature -> 200 DUPLICATE_DELIVERY, no second event/run
  const dupId=await send(raw1,{'x-github-delivery':id1});
  assert.equal(dupId.status,200);
  assert.equal(dupId.code,'DUPLICATE_DELIVERY');
  assert.equal(tick(db,'owner',fake.now+100),0);
  assert.equal(findRule(db,rule.id).used,1);

  // 4. Same signed body with a NEW delivery ID -> 202 HELD_FOR_REVIEW (duplicate_body), never drives automation_events
  const dupBody=await send(raw1,{'x-github-delivery':randomUUID()});
  assert.equal(dupBody.status,202);
  assert.equal(dupBody.code,'HELD_FOR_REVIEW');
  assert.equal(dupBody.reason,'duplicate_body');
  assert.equal(tick(db,'owner',fake.now+200),0);
  assert.equal(findRule(db,rule.id).used,1);
  assert.equal(db.prepare("SELECT count(*) n FROM automation_github_review WHERE reason='duplicate_body'").get().n,1);

  // 5. Wrong repository ID -> 403 REPO_NOT_ALLOWED
  const wrongRepo=await send(issuePayload({repoId:999999,updatedAt:new Date(fake.now-5000).toISOString()}));
  assert.equal(wrongRepo.status,403);
  assert.equal(wrongRepo.code,'REPO_NOT_ALLOWED');

  // 6. Unknown GitHub event -> 400 UNSUPPORTED_EVENT; disallowed action -> 400 ACTION_NOT_ALLOWED
  const badEv=await send(raw1,{'x-github-event':'push'});
  assert.equal(badEv.status,400);
  assert.equal(badEv.code,'UNSUPPORTED_EVENT');
  const badAct=await send(issuePayload({repoId:424242,action:'deleted',updatedAt:new Date(fake.now-5000).toISOString()}));
  assert.equal(badAct.status,400);
  assert.equal(badAct.code,'ACTION_NOT_ALLOWED');

  // 7. Stale signed timestamp (> 15 min old, ignoring untrusted Date header) -> 202 HELD_FOR_REVIEW, never fires rule
  const staleRaw=issuePayload({repoId:424242,number:105,action:'opened',updatedAt:new Date(fake.now-3600_000).toISOString()});
  const stale=await send(staleRaw,{'date':new Date(fake.now).toUTCString()});
  assert.equal(stale.status,202);
  assert.equal(stale.code,'HELD_FOR_REVIEW');
  assert.equal(stale.reason,'stale_or_untrusted_time');
  assert.equal(tick(db,'owner',fake.now+300),0);
  assert.equal(findRule(db,rule.id).used,1);

  // 8. Oversized payload (> 256 KiB) -> 413 PAYLOAD_TOO_LARGE
  const huge=Buffer.alloc(262145,0x61);
  const big=await send(huge);
  assert.equal(big.status,413);
  assert.equal(big.code,'PAYLOAD_TOO_LARGE');

  // 9. Flood / rate limit -> 429 RATE_LIMITED once per-repo burst cap (30/min) is hit
  let limited=false;
  for(let i=0;i<35;i++){
    const b=issuePayload({repoId:424242,number:200+i,action:'reopened',updatedAt:new Date(fake.now-1000).toISOString()});
    const res=await send(b,{},fake.now+500);
    if(res.status===429&&res.code==='RATE_LIMITED'){limited=true;break}
  }
  assert.equal(limited,true);
});

test('disabling intake, removing last repo, and isolated preview fail closed for github.issues',async t=>{
  const {Readable}=await import('node:stream');
  const {serveWork}=await import('../dist/dashboard-work.js');
  const {db,store,fake}=await lab(t);
  const httpReq=async(path,body,local=true,external=true)=>{
    const req=Object.assign(Readable.from(body?[JSON.stringify(body)]:[]),{method:body?'POST':'GET'});
    let status,out;
    await serveWork(store,new URL('http://localhost/api/work/automations'+path),req,
      {writeHead(s){status=s},end(s){out=JSON.parse(s)}},local,()=>true,()=>true,external);
    return {status,out};
  };
  // Reject dashboard /api/ and /mcp paths as GitHub intake endpoints
  assert.throws(()=>configureGitHubIntake(db,{endpointUrl:'https://hooks.example.com/api/work',enabled:true},true),{code:'INVALID_ENDPOINT'});
  assert.throws(()=>configureGitHubIntake(db,{endpointUrl:'https://hooks.example.com/mcp/events',enabled:true},true),{code:'INVALID_ENDPOINT'});
  configureGitHubIntake(db,{endpointUrl:'https://hooks.example.com/gh-dedicated',enabled:true},true);
  await registerGitHubRepo(db,{repoId:777,secret:'whsec_iso_secret_1234567',actions:['opened']},true,codec);
  setSourceEnabled(db,'github.issues',true,true);
  // Isolated preview hides github.issues from control.sources and blocks enabling or creating github.issues rules
  assert.equal((await httpReq('/control',null,true,false)).out.sources.some(s=>s.source==='github.issues'),false);
  assert.equal((await httpReq('/control',null,true,true)).out.sources.some(s=>s.source==='github.issues'),true);
  assert.equal((await httpReq('/sources',{source:'github.issues',enabled:true,operation_id:randomUUID()},true,false)).status,403);
  assert.equal((await httpReq('',{operation_id:randomUUID(),title:'Iso GH',
    trigger:{type:'event',source:'github.issues',repo_id:777}},true,false)).status,403);
  // Active github.issues rule does not fire when runner ticks with external=false
  const draft=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'GH iso tick',
    trigger:{type:'event',source:'github.issues',repo_id:777}},true);
  const rule=changeRule(db,draft.id,'action',{action:'enable',expected_version:draft.version,operation_id:randomUUID()},true);
  const raw=issuePayload({repoId:777,number:1,action:'opened',updatedAt:new Date(fake.now-1000).toISOString()});
  const ok=await ingestGitHubWebhook(db,{headers:{'x-github-delivery':randomUUID(),'x-github-event':'issues','x-hub-signature-256':sign('whsec_iso_secret_1234567',raw)},rawBody:raw,now:fake.now,external:true,dedicatedIntake:true},codec);
  assert.equal(ok.status,202);
  assert.equal(head(db,false),undefined);
  assert.equal(tick(db,'owner',fake.now,()=>true,false),0);
  assert.equal(findRule(db,rule.id).used,0);
  // Removing last repo auto-disables github.issues; disabling intake auto-disables github.issues
  removeGitHubRepo(db,777,true);
  assert.equal(isSourceEnabled(db,'github.issues'),false);
  await registerGitHubRepo(db,{repoId:777,secret:'whsec_iso_secret_1234567',actions:['opened']},true,codec);
  setSourceEnabled(db,'github.issues',true,true);
  configureGitHubIntake(db,{endpointUrl:'https://hooks.example.com/gh-dedicated',enabled:false},true);
  assert.equal(isSourceEnabled(db,'github.issues'),false);
});

test('P5b review regressions: endpoint/callback isolation, TOCTOU rotation/action, repo removal before tick, per-repo delivery PK, rate audit cap, preview source redaction, codec errors and RFC3339',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {Readable}=await import('node:stream');
  const {serveWork}=await import('../dist/dashboard-work.js');
  const {db,store,fake}=await lab(t);
  // Blocker 1: reject platform callback URL, obfuscated reserved paths, and work_connections origin
  assert.throws(()=>configureGitHubIntake(db,{endpointUrl:'https://fixture.invalid/private-path',enabled:true},true),{code:'INVALID_ENDPOINT'});
  for(const bad of ['https://hooks.example.com//api/work','https://hooks.example.com/API/work','https://hooks.example.com/api',
    'https://hooks.example.com/MCP','https://hooks.example.com/bots/123/mcp','https://hooks.example.com/event']){
    assert.throws(()=>configureGitHubIntake(db,{endpointUrl:bad,enabled:true},true),{code:'INVALID_ENDPOINT'});
  }
  const connOrigin=db.prepare('SELECT origin FROM work_connections LIMIT 1').get()?.origin;
  if(connOrigin)assert.throws(()=>configureGitHubIntake(db,{endpointUrl:connOrigin+'/gh-hook',enabled:true},true),{code:'INVALID_ENDPOINT'});

  configureGitHubIntake(db,{endpointUrl:'https://hooks.example.com/dedicated-gh',enabled:true},true);
  await registerGitHubRepo(db,{repoId:100,secret:'whsec_repo100_secret_key_1',actions:['opened','labeled']},true,codec);
  await registerGitHubRepo(db,{repoId:200,secret:'whsec_repo200_secret_key_2',actions:['opened']},true,codec);
  setSourceEnabled(db,'github.issues',true,true);

  // Blocker 2: secret rotation and action narrowing during async unprotect TOCTOU window
  const rawRot=issuePayload({repoId:100,number:1,action:'opened',updatedAt:new Date(fake.now-1000).toISOString()});
  const toctouSecretCodec={
    protect:codec.protect,
    unprotect:async(buf)=>{
      const out=await codec.unprotect(buf);
      await registerGitHubRepo(db,{repoId:100,secret:'whsec_repo100_rotated_new',actions:['opened','labeled']},true,codec);
      return out;
    },
  };
  const rotRes=await ingestGitHubWebhook(db,{
    headers:{'x-github-delivery':randomUUID(),'x-github-event':'issues','x-hub-signature-256':sign('whsec_repo100_secret_key_1',rawRot)},
    rawBody:rawRot,now:fake.now,external:true,dedicatedIntake:true,
  },toctouSecretCodec);
  assert.equal(rotRes.status,401);
  const rawAct=issuePayload({repoId:100,number:2,action:'labeled',updatedAt:new Date(fake.now-1000).toISOString()});
  const toctouActCodec={
    protect:codec.protect,
    unprotect:async(buf)=>{
      const out=await codec.unprotect(buf);
      await registerGitHubRepo(db,{repoId:100,secret:'whsec_repo100_rotated_new',actions:['opened']},true,codec);
      return out;
    },
  };
  const actRes=await ingestGitHubWebhook(db,{
    headers:{'x-github-delivery':randomUUID(),'x-github-event':'issues','x-hub-signature-256':sign('whsec_repo100_rotated_new',rawAct)},
    rawBody:rawAct,now:fake.now,external:true,dedicatedIntake:true,
  },toctouActCodec);
  assert.equal(actRes.status,400);

  // Blocker 3: removing repo 100 (while repo 200 stays active) blocks pending repo 100 event from firing on tick
  const d100=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Watch 100',
    trigger:{type:'event',source:'github.issues',repo_id:100}},true);
  const r100=changeRule(db,d100.id,'action',{action:'enable',expected_version:d100.version,operation_id:randomUUID()},true);
  const rawPend=issuePayload({repoId:100,number:3,action:'opened',updatedAt:new Date(fake.now-1000).toISOString()});
  assert.equal((await ingestGitHubWebhook(db,{
    headers:{'x-github-delivery':randomUUID(),'x-github-event':'issues','x-hub-signature-256':sign('whsec_repo100_rotated_new',rawPend)},
    rawBody:rawPend,now:fake.now,external:true,dedicatedIntake:true,
  },codec)).status,202);
  removeGitHubRepo(db,100,true);
  tick(db,'owner',fake.now+100);
  assert.equal(findRule(db,r100.id).used,0);

  // Important 4: cross-repo same delivery_id does not collide; same-repo same delivery_id with different body is held
  await registerGitHubRepo(db,{repoId:100,secret:'whsec_repo100_rotated_new',actions:['opened']},true,codec);
  const sharedId='shared-deliv-1';
  const rawA=issuePayload({repoId:100,number:10,action:'opened',updatedAt:new Date(fake.now-2000).toISOString()});
  const rawB=issuePayload({repoId:200,number:10,action:'opened',updatedAt:new Date(fake.now-2000).toISOString()});
  const rawA2=issuePayload({repoId:100,number:11,action:'opened',updatedAt:new Date(fake.now-2000).toISOString()});
  assert.equal((await ingestGitHubWebhook(db,{headers:{'x-github-delivery':sharedId,'x-github-event':'issues','x-hub-signature-256':sign('whsec_repo100_rotated_new',rawA)},rawBody:rawA,now:fake.now,external:true,dedicatedIntake:true},codec)).status,202);
  assert.equal((await ingestGitHubWebhook(db,{headers:{'x-github-delivery':sharedId,'x-github-event':'issues','x-hub-signature-256':sign('whsec_repo200_secret_key_2',rawB)},rawBody:rawB,now:fake.now,external:true,dedicatedIntake:true},codec)).status,202);
  const conflict=await ingestGitHubWebhook(db,{headers:{'x-github-delivery':sharedId,'x-github-event':'issues','x-hub-signature-256':sign('whsec_repo100_rotated_new',rawA2)},rawBody:rawA2,now:fake.now,external:true,dedicatedIntake:true},codec);
  assert.equal(conflict.code,'HELD_FOR_REVIEW');
  assert.equal(conflict.reason,'delivery_id_conflict');

  // Important 6: POST /sources with external=false never leaks github.issues in response or replay
  const httpReq=async(path,body,external=false)=>{
    const req=Object.assign(Readable.from([JSON.stringify(body)]),{method:'POST'});
    let status,out;
    await serveWork(store,new URL('http://localhost/api/work/automations'+path),req,
      {writeHead(s){status=s},end(s){out=JSON.parse(s)}},true,()=>true,()=>true,external);
    return {status,out};
  };
  const srcOp=randomUUID();
  const s1=await httpReq('/sources',{source:'work.task_completed',enabled:false,operation_id:srcOp},false);
  assert.equal(s1.status,200);
  assert.equal(s1.out.sources.some(s=>s.source==='github.issues'),false);
  assert.equal((await httpReq('/sources',{source:'work.task_completed',enabled:false,operation_id:srcOp},false)).out.sources.some(s=>s.source==='github.issues'),false);

  // Important 7 & Minor 8: empty body -> 400; codec failure/short secret -> 503; non-RFC3339 held; expires_at anchored to sourceTime; minimal DB works
  const emptyRes=await ingestGitHubWebhook(db,{headers:{'x-github-delivery':randomUUID(),'x-github-event':'issues','x-hub-signature-256':sign('whsec_repo200_secret_key_2',Buffer.alloc(0))},rawBody:Buffer.alloc(0),now:fake.now,external:true,dedicatedIntake:true},codec);
  assert.equal(emptyRes.status,400);
  const failCodec={protect:codec.protect,unprotect:async()=>{throw Error('DPAPI down')}};
  assert.equal((await ingestGitHubWebhook(db,{headers:{'x-github-delivery':randomUUID(),'x-github-event':'issues','x-hub-signature-256':sign('whsec_repo200_secret_key_2',rawB)},rawBody:rawB,now:fake.now,external:true,dedicatedIntake:true},failCodec)).status,503);
  const badDateRaw=issuePayload({repoId:200,number:22,action:'opened',updatedAt:'2026/12/24'});
  assert.equal((await ingestGitHubWebhook(db,{headers:{'x-github-delivery':randomUUID(),'x-github-event':'issues','x-hub-signature-256':sign('whsec_repo200_secret_key_2',badDateRaw)},rawBody:badDateRaw,now:fake.now,external:true,dedicatedIntake:true},codec)).code,'HELD_FOR_REVIEW');
  const nearStaleId=randomUUID(),nearTime=fake.now-800_000;
  const nearRaw=issuePayload({repoId:200,number:23,action:'opened',updatedAt:new Date(nearTime).toISOString()});
  assert.equal((await ingestGitHubWebhook(db,{headers:{'x-github-delivery':nearStaleId,'x-github-event':'issues','x-hub-signature-256':sign('whsec_repo200_secret_key_2',nearRaw)},rawBody:nearRaw,now:fake.now,external:true,dedicatedIntake:true},codec)).status,202);
  const evExp=db.prepare('SELECT expires_at FROM automation_events WHERE event_key=?').get('gh:200:'+nearStaleId).expires_at;
  assert.equal(evExp,nearTime+900_000);

  // Important 5: rate limit flood audits at most once per window
  const auditBefore=db.prepare("SELECT count(*) n FROM automation_audit WHERE reason='rate_limited'").get().n;
  for(let i=0;i<70;i++){
    const b=issuePayload({repoId:200,number:500+i,action:'opened',updatedAt:new Date(fake.now-1000).toISOString()});
    await ingestGitHubWebhook(db,{headers:{'x-github-delivery':randomUUID(),'x-github-event':'issues','x-hub-signature-256':sign('whsec_repo200_secret_key_2',b)},rawBody:b,now:fake.now+200,external:true,dedicatedIntake:true},codec);
  }
  const auditAfter=db.prepare("SELECT count(*) n FROM automation_audit WHERE reason='rate_limited'").get().n;
  assert.ok(auditAfter-auditBefore<=2);

  // Bare DB without config/automation_audit never throws during intake configuration
  const bare=new DatabaseSync(':memory:');
  try{
    configureGitHubIntake(bare,{endpointUrl:'https://hooks.example.com/bare',enabled:true},true);
    await registerGitHubRepo(bare,{repoId:9,secret:'whsec_bare_secret_123456',actions:['opened']},true,codec);
  }finally{bare.close()}
});

test('P5b round 2 regressions: host/encoding isolation, reverse-order fail-closed & disable unlock, repo epoch rotation, indexed rate audit with req.now, digest backfill, and rule allowlist check',async t=>{
  const {db,fake,user,room,service}=await lab(t);
  // Blocker 1a: URL variants on callback host (query, trailing slash, double slash, case, trailing dot, sibling path) all blocked
  for(const bad of [
    'https://fixture.invalid/private-path?a=1',
    'https://fixture.invalid/private-path/',
    'https://fixture.invalid//private-path',
    'https://fixture.invalid/PRIVATE-PATH',
    'https://fixture.invalid./private-path',
    'https://fixture.invalid/other-path',
    'https://hooks.example.com/%61pi/work',
    'https://hooks.example.com/%6dcp',
    'https://hooks.example.com/%62ots/123/mcp',
    'https://hooks.example.com/%65vent',
    'https://hooks.example.com/gh/%2e%2e/api/work',
    'https://hooks.example.com/%2561pi/work',
    'https://hooks.example.com/%ZZ/gh',
  ]){
    assert.throws(()=>configureGitHubIntake(db,{endpointUrl:bad,enabled:true},true),{code:'INVALID_ENDPOINT'},bad);
  }

  // Blocker 1b: reverse registration order fails closed at runtime AND disabling overlapping intake succeeds
  configureGitHubIntake(db,{endpointUrl:'https://shared-rev.example.com/gh',enabled:true},true);
  await registerGitHubRepo(db,{repoId:301,secret:'whsec_rev_secret_12345678',actions:['opened']},true,codec);
  setSourceEnabled(db,'github.issues',true,true);
  const subId=db.prepare('SELECT id FROM work_event_links WHERE id IS NOT NULL LIMIT 1').get().id;
  const {createHash}=await import('node:crypto');
  const revDigest=createHash('sha256').update('shared-rev.example.com').digest('hex');
  db.prepare('UPDATE work_event_callback_digests SET digest=? WHERE id=?').run(revDigest,subId);
  assert.equal(isSourceEnabled(db,'github.issues'),false);
  const rawRev=issuePayload({repoId:301,number:1,action:'opened',updatedAt:new Date(fake.now-1000).toISOString()});
  const revIngest=await ingestGitHubWebhook(db,{
    headers:{'x-github-delivery':randomUUID(),'x-github-event':'issues','x-hub-signature-256':sign('whsec_rev_secret_12345678',rawRev)},
    rawBody:rawRev,now:fake.now,external:true,dedicatedIntake:true,
  },codec);
  assert.equal(revIngest.status,403);
  assert.equal(revIngest.code,'INTAKE_DISABLED');
  // Disabling the now-overlapping endpoint must succeed and turn off github.issues
  configureGitHubIntake(db,{endpointUrl:'https://shared-rev.example.com/gh',enabled:false},true);
  assert.equal(Number(db.prepare('SELECT enabled FROM automation_github_intake WHERE id=1').get().enabled),0);
  assert.equal(Number(db.prepare("SELECT enabled FROM automation_sources WHERE source='github.issues'").get().enabled),0);

  // Minor 4: P5a->P5b digest backfill during WorkEvents.deliver
  db.prepare('DELETE FROM work_event_callback_digests').run();
  assert.equal(db.prepare('SELECT count(*) n FROM work_event_callback_digests').get().n,0);
  await user('send',{room_id:room,text:'backfill ping'});
  await service.deliver();
  assert.ok(db.prepare('SELECT count(*) n FROM work_event_callback_digests').get().n>=1);
  assert.throws(()=>configureGitHubIntake(db,{endpointUrl:'https://fixture.invalid/any',enabled:true},true),{code:'INVALID_ENDPOINT'});

  // Setup clean dedicated intake with two repos for Important 2, Important 3 & Minor 5
  configureGitHubIntake(db,{endpointUrl:'https://hooks.example.com/gh-r2',enabled:true},true);
  await registerGitHubRepo(db,{repoId:100,secret:'whsec_epoch_old_secret_11',actions:['opened']},true,codec);
  await registerGitHubRepo(db,{repoId:200,secret:'whsec_epoch_other_secret2',actions:['opened']},true,codec);
  setSourceEnabled(db,'github.issues',true,true);

  // Minor 5: enabling rule for unregistered repo or disallowed action is rejected with REPO_NOT_ALLOWED
  const badRepoRule=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Bad repo',
    trigger:{type:'event',source:'github.issues',repo_id:999}},true);
  assert.throws(()=>changeRule(db,badRepoRule.id,'action',{action:'enable',expected_version:badRepoRule.version,operation_id:randomUUID()},true),{code:'REPO_NOT_ALLOWED'});
  const badActRule=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Bad act',
    trigger:{type:'event',source:'github.issues',repo_id:200,actions:['closed']}},true);
  assert.throws(()=>changeRule(db,badActRule.id,'action',{action:'enable',expected_version:badActRule.version,operation_id:randomUUID()},true),{code:'REPO_NOT_ALLOWED'});

  // Important 2: rotating secret or remove+re-register before tick invalidates pre-rotation pending event
  const d100=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'Epoch watch 100',
    trigger:{type:'event',source:'github.issues',repo_id:100,actions:['opened']}},true);
  const r100=changeRule(db,d100.id,'action',{action:'enable',expected_version:d100.version,operation_id:randomUUID()},true);
  const preRot=issuePayload({repoId:100,number:41,action:'opened',updatedAt:new Date(fake.now-1000).toISOString()});
  assert.equal((await ingestGitHubWebhook(db,{
    headers:{'x-github-delivery':randomUUID(),'x-github-event':'issues','x-hub-signature-256':sign('whsec_epoch_old_secret_11',preRot)},
    rawBody:preRot,now:fake.now,external:true,dedicatedIntake:true,
  },codec)).status,202);
  // Rotate secret in-place before tick
  await registerGitHubRepo(db,{repoId:100,secret:'whsec_epoch_new_secret_22',actions:['opened']},true,codec);
  tick(db,'owner',fake.now+100);
  assert.equal(findRule(db,r100.id).used,0);
  // Also test remove + immediate re-register before tick
  const preRem=issuePayload({repoId:100,number:42,action:'opened',updatedAt:new Date(fake.now-1000).toISOString()});
  assert.equal((await ingestGitHubWebhook(db,{
    headers:{'x-github-delivery':randomUUID(),'x-github-event':'issues','x-hub-signature-256':sign('whsec_epoch_new_secret_22',preRem)},
    rawBody:preRem,now:fake.now+200,external:true,dedicatedIntake:true,
  },codec)).status,202);
  removeGitHubRepo(db,100,true);
  await registerGitHubRepo(db,{repoId:100,secret:'whsec_epoch_third_secret3',actions:['opened']},true,codec);
  tick(db,'owner',fake.now+300);
  assert.equal(findRule(db,r100.id).used,0);
  // Fresh event under latest epoch DOES trigger
  const postRot=issuePayload({repoId:100,number:43,action:'opened',updatedAt:new Date(fake.now-500).toISOString()});
  assert.equal((await ingestGitHubWebhook(db,{
    headers:{'x-github-delivery':randomUUID(),'x-github-event':'issues','x-hub-signature-256':sign('whsec_epoch_third_secret3',postRot)},
    rawBody:postRot,now:fake.now+400,external:true,dedicatedIntake:true,
  },codec)).status,202);
  tick(db,'owner',fake.now+500);
  assert.equal(findRule(db,r100.id).used,1);

  // Important 3: partial index used for rate_limited audit lookup, and future req.now throttles to <= 1 audit row
  const plan=db.prepare("EXPLAIN QUERY PLAN SELECT 1 FROM automation_audit WHERE action='github_ingest' AND reason='rate_limited' AND created>=? ORDER BY created DESC LIMIT 1").all(0);
  assert.ok(plan.some(r=>String(r.detail).includes('automation_gh_rl_audit')),JSON.stringify(plan));
  const futureNow=Date.now()+3_600_000;
  const beforeFut=db.prepare("SELECT count(*) n FROM automation_audit WHERE reason='rate_limited'").get().n;
  for(let i=0;i<70;i++){
    const b=issuePayload({repoId:200,number:800+i,action:'opened',updatedAt:new Date(futureNow-1000).toISOString()});
    await ingestGitHubWebhook(db,{
      headers:{'x-github-delivery':randomUUID(),'x-github-event':'issues','x-hub-signature-256':sign('whsec_epoch_other_secret2',b)},
      rawBody:b,now:futureNow,external:true,dedicatedIntake:true,
    },codec);
  }
  const afterFut=db.prepare("SELECT count(*) n FROM automation_audit WHERE reason='rate_limited'").get().n;
  assert.equal(afterFut-beforeFut,1);
});

test('P5b round 3 regressions: encoded ?/# and >4-layer % bypass rejected, legacy pre-epoch DB upgrades atomically and backfills epoch',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {db,fake}=await lab(t);
  // Finding 1: encoded query/fragment and deeply nested percent-encoding rejected
  for(const bad of [
    'https://hooks.example.com/gh%3fa=1',
    'https://hooks.example.com/%23/api',
    'https://hooks.example.com/gh%23frag',
    'https://hooks.example.com/%2525252561pi/work',
    'https://hooks.example.com/%252525252525252561pi/work',
  ]){
    assert.throws(()=>configureGitHubIntake(db,{endpointUrl:bad,enabled:true},true),{code:'INVALID_ENDPOINT'},bad);
  }
  // Finding 2: legacy DB with automation_github_repos lacking epoch column upgrades cleanly and backfills non-empty epoch
  const legacy=new DatabaseSync(':memory:');
  try{
    legacy.exec(`CREATE TABLE config(id INTEGER PRIMARY KEY CHECK(id=1),rev INTEGER NOT NULL DEFAULT 0);
      INSERT INTO config VALUES(1,0);
      CREATE TABLE automation_github_intake(id INTEGER PRIMARY KEY CHECK(id=1),endpoint_url TEXT,enabled INTEGER NOT NULL DEFAULT 0,updated INTEGER NOT NULL);
      CREATE TABLE automation_github_repos(repo_id INTEGER PRIMARY KEY,secret_enc TEXT NOT NULL,actions TEXT NOT NULL,updated INTEGER NOT NULL);`);
    const enc=(await codec.protect(Buffer.from('whsec_legacy_secret_123456','utf8'))).toString('base64');
    legacy.prepare('INSERT INTO automation_github_intake VALUES(1,?,1,?)').run('https://hooks.example.com/legacy',fake.now);
    legacy.prepare('INSERT INTO automation_github_repos VALUES(?,?,?,?)').run(555,enc,JSON.stringify(['opened']),fake.now);
    installScheduler(legacy);
    const ep=legacy.prepare('SELECT epoch FROM automation_github_repos WHERE repo_id=555').get().epoch;
    assert.ok(typeof ep==='string'&&ep.length>0);
    setSourceEnabled(legacy,'github.issues',true,true);
    const d=changeRule(legacy,undefined,'create',{operation_id:randomUUID(),title:'Legacy GH',
      trigger:{type:'event',source:'github.issues',repo_id:555,actions:['opened']}},true);
    const r=changeRule(legacy,d.id,'action',{action:'enable',expected_version:d.version,operation_id:randomUUID()},true);
    // Pre-upgrade event without repo_epoch stays fail-closed blocked
    legacy.prepare(`INSERT INTO automation_events(source_id,event_key,entity_id,action,source_time,received_at,payload,expires_at,lineage,depth,automation_origin)
      VALUES('github.issues','gh:555:old','555#1','opened',?,?,?,?, '[]',0,0)`)
      .run(fake.now-1000,fake.now,JSON.stringify({repo_id:555,issue_number:1,action:'opened',state:'open'}),fake.now+60000);
    tick(legacy,'owner',fake.now);
    assert.equal(findRule(legacy,r.id).used,0);
    // Post-upgrade webhook gets backfilled epoch and fires normally
    const raw=issuePayload({repoId:555,number:2,action:'opened',updatedAt:new Date(fake.now-500).toISOString()});
    const res=await ingestGitHubWebhook(legacy,{
      headers:{'x-github-delivery':randomUUID(),'x-github-event':'issues','x-hub-signature-256':sign('whsec_legacy_secret_123456',raw)},
      rawBody:raw,now:fake.now+100,external:true,dedicatedIntake:true,
    },codec);
    assert.equal(res.status,202);
    tick(legacy,'owner',fake.now+200);
    assert.equal(findRule(legacy,r.id).used,1);
    // Corrupt empty epoch fails closed with 503 instead of accepting and dropping
    legacy.prepare("UPDATE automation_github_repos SET epoch='' WHERE repo_id=555").run();
    const raw2=issuePayload({repoId:555,number:3,action:'opened',updatedAt:new Date(fake.now-100).toISOString()});
    const badEp=await ingestGitHubWebhook(legacy,{
      headers:{'x-github-delivery':randomUUID(),'x-github-event':'issues','x-hub-signature-256':sign('whsec_legacy_secret_123456',raw2)},
      rawBody:raw2,now:fake.now+300,external:true,dedicatedIntake:true,
    },codec);
    assert.equal(badEp.status,503);
    assert.equal(badEp.code,'SECRET_UNAVAILABLE');
  }finally{legacy.close()}
});
