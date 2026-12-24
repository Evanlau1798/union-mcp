import './enable-work.mjs';
import {randomUUID} from 'node:crypto';
import {Readable} from 'node:stream';
import assert from 'node:assert/strict';
import test from 'node:test';
import {WorkStore} from '../dist/work-store.js';
import {serveWork} from '../dist/dashboard-work.js';

const anchor=Date.parse('2027-01-01T00:00Z');
const trigger={type:'interval',start:anchor,minutes:5};
function lab(t){
  const store=new WorkStore(':memory:');
  t.after(()=>store.close());
  let time=anchor-1;
  t.mock.method(Date,'now',()=>time);
  const api=async(path='',data,status=200,local=true)=>{
    let response;
    const req=Object.assign(Readable.from(data?[JSON.stringify(data)]:[]),{method:data?'POST':'GET'});
    const handled=await serveWork(store,new URL('http://localhost/api/work/automations'+path),req,{
      writeHead(code){assert.equal(code,status)},end(body){response=JSON.parse(body)}
    },local,()=>false);
    assert.ok(handled,'missing automation API');
    return response;
  };
  const create=(attrs={},status,local)=>api('',{operation_id:randomUUID(),title:'Reminder',trigger,...attrs},status,local);
  const act=(rule,action,attrs={},status,local)=>api('/'+rule.id+'/actions',
    {operation_id:randomUUID(),expected_version:rule.version,action,...attrs},status,local);
  return {store,api,create,act,at:now=>time=now};
}

test('local rules require explicit activation, stable operations and current versions',async t=>{
  const {api,create,act}=lab(t);
  const operation_id=randomUUID();
  const first=await create({operation_id});
  assert.equal(first.state,'draft');
  assert.deepEqual(await create({operation_id}),first);
  await create({operation_id,title:'other'},409);
  assert.equal((await api()).rules.length,1);
  await act(first,'enable',{},403,false);
  const active=await act(first,'enable');
  assert.equal(active.next_at,anchor);
  await act(first,'pause',{},409);
  const paused=await act(active,'pause',{},200,false);
  assert.equal(paused.next_at,null);
  const rule=await act(paused,'enable',{},200,false);
  assert.equal(rule.state,'active');
  const change={trigger:{...trigger,minutes:15},title:'changed',operation_id:randomUUID(),expected_version:rule.version};
  const revised=await api('/'+rule.id,change);
  assert.equal(revised.state,'draft');
  await act(revised,'enable',{},403,false);
  await act(revised,'delete');
  await api('/'+rule.id,undefined,404);
  assert.equal((await api()).rules.length,0);
});
test('manual runs are idempotent, respect quota and leave a future occurrence intact',async t=>{
  const {api,create,act}=lab(t);
  const a=await act(await create({limit:2}),'enable');
  const operation_id=randomUUID();
  const run=await act(a,'run',{operation_id});
  assert.equal(run.run.state,'completed');
  assert.deepEqual(await act(a,'run',{operation_id}),run);
  const view=await api('/'+a.id);
  assert.equal(view.next_at,anchor);
  assert.equal(view.used,1);
  await act(a,'run');
  await act(a,'run',{},429);
  const history=await api('/'+a.id+'/runs');
  assert.equal(history.runs.length,2);
  assert.ok(history.runs.every(r=>r.kind==='manual'));
});
test('clock jumps collapse missed intervals and pause does not accrue work',async t=>{
  const {api,create,act,at,store}=lab(t);
  const a=await act(await create(),'enable');
  const {tick}=await import('../dist/scheduler/runner.js');
  const run=()=>tick(store.db,'holder',Date.now());
  const changes=()=>store.db.prepare('SELECT total_changes() n').get().n;
  const before=changes();
  run();
  assert.equal(changes(),before);
  at(anchor+1200000);
  run();run();
  const list=async()=> (await api('/'+a.id+'/runs')).runs;
  const runs=await list();
  assert.equal(runs.length,1);
  assert.equal(runs[0].skipped,4);
  assert.equal(runs[0].scheduled_at,Date.now());
  assert.equal(runs[0].state,'completed');
  at(anchor);
  run();
  assert.equal((await list()).length,1);
  const paused=await act(a,'pause');
  at(anchor+86400000*3);
  run();
  const active=await act(paused,'enable');
  assert.equal(active.next_at,Date.now()+300000);
  run();
  assert.equal((await list()).length,1);
  assert.equal(store.db.prepare('SELECT count(*) n FROM messages').get().n,0);
});

test('long calendar outages preserve every skipped slot including multi-batch gaps',async t=>{
  const {api,create,act,at,store}=lab(t);
  const {tick}=await import('../dist/scheduler/runner.js');
  const a=await act(await create({trigger:{type:'daily',time:'08:00',zone:'Asia/Taipei'}}),'enable');
  at(anchor+90*86400000);
  for(let i=0;i<4;i++)tick(store.db,'one');
  const {runs}=await api('/'+a.id+'/runs');
  assert.equal(runs.length,1);
  assert.equal(runs[0].skipped,90);
  assert.equal(runs[0].scheduled_at,Date.now());
});

test('two processes race 100 occurrences without duplicate or missing deliveries', {timeout:30000}, async t=>{
  const {mkdtempSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {fork}=await import('node:child_process');
  const {once}=await import('node:events');
  const folder=mkdtempSync(join(tmpdir(),'union-clock-')),path=join(folder,'work.sqlite');
  const store=new WorkStore(path),db=store.db;
  const workers=[];
  t.after(async()=>{
    for(const p of workers)if(p.exitCode===null&&p.signalCode===null){
      const end=once(p,'exit');p.kill();await end;
    }
    store.close();rmSync(folder,{force:true,recursive:true,maxRetries:5});
  });
  const {installScheduler,changeRule}=await import('../dist/scheduler/store.js');
  installScheduler(db);
  const first=Date.now()+10000;
  const a=changeRule(db,undefined,'create',{operation_id:randomUUID(),title:'concurrent',trigger:{...trigger,start:first}},true);
  changeRule(db,a.id,'action',{operation_id:randomUUID(),action:'enable',expected_version:a.version},true);
  for(let i=0;i<2;i++){
    const worker=fork(new URL('./automation-worker.mjs',import.meta.url),[path]);
    workers.push(worker);
    assert.equal((await once(worker,'message'))[0],'ready');
  }
  for(let i=0;i<100;i++){
    const attempts=await Promise.all(workers.map(async w=>{
      const res=once(w,'message');w.send(first+i*300000);return (await res)[0];
    }));
    assert.deepEqual(attempts.sort(),[0,1]);
  }
  assert.equal(db.prepare('SELECT count(*) n FROM automation_runs').get().n,100);
  assert.equal(db.prepare('SELECT used FROM automation_rules').get().used,100);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('no publication while maintenance is active, on rollback, or after disabling',async t=>{
  const {api,create,act,at,store}=lab(t);
  const a=await act(await create(),'enable');
  const {tick}=await import('../dist/scheduler/runner.js');
  const db=store.db;
  at(anchor);
  assert.equal(tick(db,'one',Date.now(),()=>false),0);
  let checks=0;
  assert.throws(()=>tick(db,'one',Date.now(),()=>++checks===1));
  assert.equal((await api('/'+a.id+'/runs')).runs.length,0);
  db.exec("CREATE TRIGGER simulate_full AFTER INSERT ON automation_runs BEGIN SELECT RAISE(ABORT,'disk full'); END");
  assert.throws(()=>tick(db,'one'),/disk full/);
  assert.equal((await api('/'+a.id)).used,0);
  db.exec('DROP TRIGGER simulate_full');
  assert.equal(tick(db,'one'),1);
  assert.equal(tick(db,'two'),0);
  await act(a,'pause');
  at(anchor+300000);
  assert.equal(tick(db,'two'),0);
  assert.equal((await api('/'+a.id+'/runs')).runs.length,1);
});

test('a past one-off produces a missed receipt and permits only explicit recovery',async t=>{
  const {api,create,act,at,store}=lab(t);
  const {tick}=await import('../dist/scheduler/runner.js');
  const a=await act(await create({trigger:{type:'once',zone:'UTC',time:'00:00',date:'2027-01-01'}}),'enable');
  at(anchor+16*60000);
  tick(store.db,'one');
  const view=await api('/'+a.id);
  assert.equal(view.state,'ended');
  assert.equal(view.used,0);
  const op={operation_id:randomUUID()};
  const retried=await act(a,'run',op);
  assert.equal(retried.run.state,'completed');
  assert.deepEqual(await act(a,'run',op),retried);
  await act(a,'run',{},409);
  const {runs}=await api('/'+a.id+'/runs');
  assert.deepEqual(runs.map(r=>r.state),['completed','missed']);
});

test('a clock rollback and pause cannot revive already consumed slots',async t=>{
  const {api,create,act,at,store}=lab(t);
  const {tick}=await import('../dist/scheduler/runner.js');
  const a=await act(await create(),'enable');
  at(anchor+10*60000);
  tick(store.db,'one');
  at(anchor-1000);
  const b=await act(await act(a,'pause'),'enable');
  assert.equal(b.next_at,anchor+15*60000);
  at(anchor+15*60000);
  tick(store.db,'one');
  assert.equal((await api('/'+a.id)).used,2);
});

test('old snapshots do not resurrect a deleted reminder through a replay or an invalid route',async t=>{
  const {api,create,act}=lab(t);
  const operation_id=randomUUID();
  const rule=await create({operation_id});
  const remove={operation_id:randomUUID()};
  await act(rule,'delete',remove);
  assert.deepEqual(await act(rule,'delete',remove),{id:rule.id,deleted:true});
  await create({operation_id},409);
  await api('/'+rule.id+'/runs',undefined,404);
});

test('editing an interval cannot silently drop a future occurrence at a reused ordinal',async t=>{
  const {api,create,act,at,store}=lab(t);
  const {tick}=await import('../dist/scheduler/runner.js');
  const a=await act(await create(),'enable');
  at(anchor+300000);
  tick(store.db,'one');
  const b=await act(await api('/'+a.id,{operation_id:randomUUID(),title:'updated',expected_version:a.version,
    trigger:{...trigger,minutes:10}}),'enable');
  at(anchor+600000);
  tick(store.db,'one');
  assert.equal((await api('/'+b.id)).used,2);
});

test('paused rule cannot run and an expired grant cannot be reactivated over LAN',async t=>{
  const {act,create,at}=lab(t);
  const a=await act(await create({expires:anchor+600000}),'enable');
  const paused=await act(a,'pause');
  await act(paused,'run',{},409);
  at(anchor+610000);
  await act(paused,'enable',{},409,false);
});

test('a skipped late reminder does not consume quota before the next valid tick',async t=>{
  const {api,create,act,at,store}=lab(t);
  const {tick}=await import('../dist/scheduler/runner.js');
  const a=await act(await create({misfire:'skip',limit:1}),'enable');
  at(anchor+15000);
  tick(store.db,'one');
  assert.equal((await api('/'+a.id)).used,0);
  at(anchor+300000);
  tick(store.db,'one');
  const view=await api('/'+a.id);
  assert.equal(view.used,1);
  assert.equal(view.next_at,null);
  assert.equal(view.state,'ended');
});

test('a stale clock sample cannot claim an unexpired lease between due batches',async t=>{
  const {store,create,act}=lab(t);
  const {tick}=await import('../dist/scheduler/runner.js');
  for(let i=0;i<17;i++)await act(await create(),'enable');
  assert.equal(tick(store.db,'first',anchor+1),16);
  assert.equal(tick(store.db,'other',anchor),0);
  assert.equal(tick(store.db,'other',anchor+10000),0);
  assert.equal(tick(store.db,'other',anchor+10001),1);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM automation_runs').get().n,17);
});

test('a paused one-time reminder can be recovered locally once only after its scheduled time',async t=>{
  const {api,create,act,at}=lab(t);
  const active=await act(await create({trigger:{type:'once',zone:'UTC',time:'00:00',date:'2027-01-01'}}),'enable');
  const paused=await act(active,'pause');
  await act(paused,'run',{},409);
  at(anchor+1);
  await act(paused,'run',{},403,false);
  assert.equal((await act(paused,'run')).run.state,'completed');
  await act(paused,'run',{},409);
  const view=await api('/'+paused.id);
  assert.equal(view.state,'ended');
  assert.equal(view.used,1);
  assert.equal((await api('/'+paused.id+'/runs')).runs.length,1);
});
