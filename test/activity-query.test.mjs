import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {TelemetryStore} from '../dist/telemetry-store.js';
import {DatabaseSync} from 'node:sqlite';

function fixture(t){
  const root=mkdtempSync(path.join(tmpdir(),'union-activity-'));
  const dbPath=path.join(root,'events.sqlite');
  const store=new TelemetryStore({dbPath,maxRequests:200000});
  const db=new DatabaseSync(dbPath);
  t.after(()=>{db.close();store.close();rmSync(root,{recursive:true,force:true,maxRetries:4})});
  function add(request_id,start,end,extra={}){
    store.recordRequestStart({request_id,started_at:start,channel_id:'home',channel_name:'Home',transport:'http',backend_instance:'preview',
      tool:'read',action:null,context_id:'ctx-preview',operation_id:'op-'+request_id,target_summary:'status',args_preview:'{}',...extra});
    if(end!==null)store.recordRequestFinish({request_id,status:'completed',error_code:null,finished_at:end,duration_ms:end-start,
      result_preview:'{"token":"secret-value"}',response_bytes:17,has_images:false,...extra});
  }
  return {dbPath,add,db,store};
}
const run=async(f,input)=> (await import('../dist/activity-query.js')).queryActivity(f.dbPath,input,2000);

test('pan, live tick and double-width prefetch use the same clock-aligned activity buckets',async t=>{
  const f=fixture(t),hour=3600000,start=Date.UTC(2024,2,5),from=start+173221;
  f.add('across',start+50,start+3*hour);
  f.add('first',from,from+100);
  f.add('boundary',start+3*hour,start+3*hour);
  f.add('last',from+24*hour,from+24*hour+100);
  const page=async(offset,parts=60,hours=24)=>run(f,{from:from+offset,to:from+offset+hour*hours+1,parts});
  const a=await page(0),tick=await page(2510),pan=await page(hour/3),buffer=await page(-12*hour,120,48);
  assert.equal(a.bins[0].from,from);
  assert.equal(a.bins.at(-1).to,from+24*hour+1);
  assert.equal(a.bins[0].to,start+hour/2);
  for(const col of a.bins.slice(1,-1)){
    for(const peer of [tick,pan,buffer])assert.deepEqual(peer.bins.find(b=>b.from===col.from),col);
  }
  for(const b of a.bins){
    const drill=await run(f,{from:b.from,to:b.to});
    assert.equal(b.starts+b.carry,drill.total);
  }
  assert.equal(a.total,4);
  assert.equal(a.bins.find(b=>b.from===start+3*hour).carry,0);
  assert.equal((await page(0,24)).bins[0].to,start+hour);
});

test('half-open intervals include instants, not a task ending at the boundary, and retain full duration',async t=>{
  const f=fixture(t);
  f.add('ended',20,100);f.add('ongoing',40,140);f.add('instant',100,100);f.add('right',200,211);
  f.add('active',45,null);f.add('unknown',10,31,{status:'aborted'});
  const page=await run(f,{from:100,to:200,parts:2});
  assert.deepEqual(page.requests.map(r=>r.request_id),['active','instant','ongoing']);
  assert.equal(page.total,3);
  assert.equal(page.requests[2].duration_ms,100);
  assert.equal(page.events.length,3);
  assert.equal(JSON.stringify(page).includes('secret-value'),false);
  const long=await run(f,{from:100,to:7200100,parts:2});
  // Both clipped edges and the full hour in between are separate drill targets.
  assert.deepEqual(long.bins.map(b=>[b.from,b.to,b.starts,b.carry]),[
    [100,3600000,2,2],[3600000,7200000,0,1],[7200000,7200100,0,1],
  ]);
  assert.equal(long.total,4);
  assert.deepEqual((await run(f,{from:long.bins[1].from,to:long.bins[1].to})).requests.map(r=>r.request_id),['active']);
  assert.deepEqual(long.events,[]);
});
test('cursor follows start and seq, pins upper bound, and all-history omits charts',async t=>{
  const f=fixture(t);
  f.add('a',30,41);f.add('b',5,10);f.add('c',30,30);
  const page=await run(f,{limit:2});
  assert.deepEqual(page.requests.map(r=>r.request_id),['c','a']);
  assert.deepEqual([page.bins,page.events],[[],[]]);
  f.add('late',9,22);
  const more=await run(f,{limit:2,through:page.through,before:page.next});
  assert.deepEqual(more.requests.map(r=>r.request_id),['b']);
  assert.equal(more.total,3);
  assert.equal(more.next,null);
  assert.equal((await run(f,{})).total,4);
});
test('dense charts, poll hiding, cross filters and redacted search are consistent',async t=>{
  const f=fixture(t);
  f.db.exec(`WITH RECURSIVE x(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM x WHERE i<2001)
    INSERT INTO requests(request_id,backend_instance,channel_id,channel_name,transport,tool,status,started_at,finished_at,duration_ms)
    SELECT 'r'||i,'preview','home','Home','http','read','completed',i,i,0 FROM x`);
  f.add('poll',30,45,{tool:'job',action:'status'});
  f.add('failed',33,155,{tool:'job',action:'status',has_images:true,bot_id:'muse',status:'error',target_summary:'needle'});
  const page=await run(f,{from:1,to:2002,parts:40});
  assert.equal(page.total,2002);assert.equal(page.polls,1);
  assert.equal(page.events.length,0);assert.equal(page.bins.length,40);
  assert.equal(page.bins.reduce((n,b)=>n+b.starts,0),page.total);
  const query={from:1,to:2002,channelId:'home',bots:true,status:'errors',images:true,search:'needle'};
  assert.equal((await run(f,query)).events.length,1);
  assert.equal((await run(f,{...query,search:'secret-value'})).total,0);
  assert.equal((await run(f,{from:1,to:2002,showPolls:true})).total,2003);
  await assert.rejects(run(f,{from:20,to:1}));
  await assert.rejects(run(f,{search:'a'.repeat(257)}));
  await assert.rejects(run(f,{parts:121}));
});
test('activity endpoint enforces login, CSRF and bounded filters in isolated previews',async t=>{
  const {serveDashboard}=await import('../dist/dashboard-server.js');
  const {writeAuthFile}=await import('../dist/dashboard-auth.js');
  const dir=mkdtempSync(path.join(tmpdir(),'union-query-ui-'));
  const authPath=path.join(dir,'auth.json');
  writeAuthFile(authPath,'operator','Test-Activity#2026');
  const handle=await serveDashboard({port:0,repoRoot:dir,artifactsRoot:dir,dbPath:path.join(dir,'telemetry.sqlite'),authPath,
    autostartPath:path.join(dir,'startup.json'),managedServicesPath:path.join(dir,'services.json'),staticDir:dir,
    services:{async listStatuses(){return []}},updates:{read:()=>({})}});
  t.after(async()=>{await handle.close();rmSync(dir,{recursive:true,force:true,maxRetries:5})});
  const headers={origin:handle.url,'content-type':'application/json'};
  const send=(path,body)=>fetch(handle.url+path,{method:'POST',headers,body:JSON.stringify(body)});
  const query=body=>send('/api/activity/query',body);
  assert.equal((await query({})).status,401);
  const login=await send('/api/auth/login',{username:'operator',password:'Test-Activity#2026'});
  headers.cookie=login.headers.get('set-cookie').split(';')[0];
  assert.equal((await query({})).status,403);
  headers['x-union-csrf']=(await login.json()).csrf_token;
  const preview=process.env.UNION_MCP_WORK_PREVIEW;
  try{
    process.env.UNION_MCP_WORK_PREVIEW='1';
    assert.equal((await query({from:10,to:10})).status,400);
    const reply=await query({from:1,to:1000});
    assert.equal(reply.status,200);
    assert.equal((await reply.json()).total,0);
    assert.equal((await query({tool:'run',limit:5000})).status,400);
  }finally{if(preview===undefined)delete process.env.UNION_MCP_WORK_PREVIEW;else process.env.UNION_MCP_WORK_PREVIEW=preview}
});
test('finished requests changing order or expiring between pages invalidate frozen cursors',async t=>{
  const f=fixture(t);
  f.add('latest',80,82);f.add('older',65,66);f.add('running',30,null);
  const first=await run(f,{limit:1});
  const frozen={limit:1,through:first.through,asOf:first.timestamp,before:first.next,revision:first.revision};
  f.add('late',50,88);
  assert.equal((await run(f,frozen)).changed,false);
  f.db.exec("UPDATE requests SET status='completed',finished_at=94 WHERE request_id='running'");
  const changed=await run(f,frozen);
  assert.equal(changed.changed,true);
  const next=await run(f,{limit:1});
  f.db.exec("DELETE FROM requests WHERE request_id='older'");
  assert.equal((await run(f,{...frozen,revision:next.revision,through:next.through})).changed,true);
});

test('queue and background jobs match channel, backend, operation, tool and bot; unknown is not live',async t=>{
  const f=fixture(t);
  f.add('dispatch',900,932,{tool:'run',bot_id:'acorn'});
  f.add('wrong-owner',910,933,{tool:'run',operation_id:'op-dispatch',bot_id:'maple'});
  f.add('unknown',950,951,{tool:'run',job_status:'unknown'});
  f.add('no-operation',960,965,{operation_id:null});
  f.db.exec(`INSERT INTO instances(backend_instance,channel_id,channel_name,transport,owner_hash,pid,started_at,last_heartbeat_at,status)
    VALUES('preview','home','Home','http','hash',2,1,1,'online');
    INSERT INTO active_jobs(job_id,backend_instance,channel_id,context_id,operation_id,tool,executable,cwd,lifetime,status,started_at,updated_at,bot_id)
    VALUES('one','preview','home','ctx','op-dispatch','run','x','X:/old','task','queued',880,950,'acorn')`);
  const page=await run(f,{from:1000,to:1500,slow:true});
  assert.deepEqual(page.requests.map(r=>r.request_id),['dispatch']);
  assert.deepEqual([page.running,page.queued,page.events[0].job_status],[0,1,'queued']);
  f.db.exec("UPDATE active_jobs SET status='running',cwd='X:/new'");
  for(const row of [page.requests[0],page.events[0]]){
    assert.deepEqual([row.job_status,row.cwd,row.job_started_at],['queued','X:/old',880]);
  }
  const live=await run(f,{status:'running'});
  assert.equal(live.requests[0].cwd,'X:/new');
  assert.deepEqual([live.total,live.running,live.queued],[1,1,0]);
  f.db.exec("UPDATE active_jobs SET channel_id='other'");
  assert.equal((await run(f,{status:'running'})).total,0);
  assert.equal((await run(f,{})).total,4);
});
test('cancellation waits for the old reader to stop, bounds the queue and rechecks auth',async t=>{
  const {Worker}=await import('node:worker_threads');
  const {serveActivity}=await import('../dist/dashboard-activity.js');
  const {EventEmitter,once}=await import('node:events');
  const {Readable}=await import('node:stream');
  const {store}=fixture(t);
  const signal=new EventEmitter();
  const launch=(active=true)=>{
    const res=Object.assign(new EventEmitter(),{writeHead(status){this.status=status},end(){}});
    return {res,done:serveActivity(Readable.from(['{}']),res,store,undefined,()=>active)};
  };
  let count=0,release;
  const start=Worker.prototype.postMessage,stop=Worker.prototype.terminate;
  const gate=new Promise(resolve=>{release=resolve});
  t.mock.method(Worker.prototype,'postMessage',function(...args){
    if(++count===1){signal.emit('started');return;}
    return start.apply(this,args);
  });
  t.mock.method(Worker.prototype,'terminate',async function(){await gate;return stop.call(this)});
  const first=launch();
  await once(signal,'started');
  first.res.emit('close');
  const rest=[launch(false),launch(),launch(),launch()];
  await new Promise(r=>setImmediate(r));
  const overlap=count;
  release();
  await Promise.all([first,...rest].map(r=>r.done));
  assert.equal(overlap,1);
  assert.deepEqual(rest.map(r=>r.res.status),[401,200,200,503]);
});
