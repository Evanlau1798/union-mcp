import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {spawnSync} from 'node:child_process';
import {TelemetryStore} from '../dist/telemetry-store.js';
import {serveDashboard} from '../dist/dashboard-server.js';
import {writeAuthFile} from '../dist/dashboard-auth.js';

async function fixture(t, seed) {
  const root=await mkdtemp(path.join(tmpdir(),'union-dashboard-instances-'));
  const config=path.join(root,'services.json'), dbPath=path.join(root,'telemetry.sqlite'), authPath=path.join(root,'auth.json');
  let clock=Date.now();
  const now=()=>clock;
  const worker=spawnSync(process.execPath,['-e','process.exit(0)']);
  assert.equal(worker.status,0);
  const dead=worker.pid;
  assert.throws(()=>process.kill(dead,0),{code:'ESRCH'});
  const instance=(name,pid,build)=>({
    backend_instance:name,channel_id:'chatgpt',channel_name:'ChatGPT',transport:'stdio',owner_hash:'fixture',
    pid,started_at:clock-20000,last_heartbeat_at:clock-8000,status:'online',http_in_flight:0,
    http_auth_failures:0,providers:{},update_status:{installed_commit:build},metrics:{in_flight_tools:0}
  });
  const previous=new TelemetryStore({dbPath,now});
  try {
    previous.upsertChannel({channel_id:'chatgpt',name:'ChatGPT',kind:'stdio_openai_tunnel',managed:true,
      autostart:false,paused:false,config:{},service_name:null,state_directory:null});
    if(seed)previous.upsertInstance(instance('former',dead,'previous'));
    previous.upsertInstance(instance('current',process.pid,'current'));
  } finally {previous.close();}
  await writeFile(config,'{"services":[]}');
  writeAuthFile(authPath,'tester','Fixture-Only-2026');
  const server=await serveDashboard({port:0,repoRoot:root,artifactsRoot:root,dbPath,authPath,managedServicesPath:config,
    autostartPath:config,staticDir:root,streamIntervalMs:20,now});
  t.after(async()=>{await server.close();await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:50});});
  const login=await fetch(server.url+'/api/auth/login',{method:'POST',headers:{origin:server.url,'content-type':'application/json'},
    body:JSON.stringify({username:'tester',password:'Fixture-Only-2026'})});
  const headers={cookie:login.headers.get('set-cookie').split(';')[0]};
  const overview=async()=> (await fetch(server.url+'/api/overview',{headers})).json();
  return {store:server.store,overview,dead,instance,advance:ms=>{clock+=ms;}};
}

test('first overview after an upgrade excludes a recently stopped worker without dropping its channel or history',async t=>{
  const {overview}=await fixture(t,true);
  const data=await overview();
  assert.equal(data.channels.length,1);
  assert.equal(data.summary.online_instances,1);
  assert.equal(data.instances.find(i=>i.backend_instance==='former').status,'offline');
  assert.deepEqual(data.instances.filter(i=>i.status!=='offline').map(i=>i.update_status.installed_commit),['current']);
});

test('a replacement heartbeat between observing a dead PID and taking the write lock wins',async t=>{
  const {store,instance,dead,advance}=await fixture(t,false);
  const writer=new TelemetryStore({dbPath:store.dbPath});
  store.upsertInstance(instance('replaced',dead,'previous'));
  advance(10000);
  const list=store.listInstances.bind(store);
  const observer=t.mock.method(store,'listInstances',includeOffline=>{
    const observed=list(includeOffline);
    writer.upsertInstance(instance('replaced',process.pid,'current'));
    return observed;
  },{times:1});
  try {
    const rows=store.refreshLiveInstances();
    assert.equal(rows.find(row=>row.backend_instance==='replaced')?.pid,process.pid);
  } finally {observer.mock.restore();writer.close();}
});

test('an inconclusive process check never retires an active worker',async t=>{
  const {store}=await fixture(t,false);
  const probe=t.mock.method(process,'kill',(pid,signal)=>{
    assert.equal(pid,process.pid);
    assert.equal(signal,0);
    throw Object.assign(new Error('unavailable'),{code:'EACCES'});
  });
  try {
    assert.equal(store.refreshLiveInstances(true).length,1);
    assert.equal(probe.mock.callCount(),1);
  } finally {probe.mock.restore();}
});

test('lost workers expire between retention sweeps while live workers of another build remain visible',async t=>{
  const {store,overview,instance,dead,advance}=await fixture(t,false);
  store.upsertInstance(instance('lost',dead,'previous'));
  store.upsertInstance({...instance('draining',process.pid,'previous'),status:'draining'});
  advance(6000);
  await delay(90);
  assert.equal(store.listInstances(false).length,3,'preserve the normal heartbeat grace period');
  advance(6000);
  for(let i=0;i<60&&store.listInstances(false).length===3;i++)await delay(25);
  const data=await overview();
  assert.equal(data.summary.online_instances,2);
  assert.equal(data.instances.find(i=>i.backend_instance==='lost').status,'offline');
  assert.equal(data.instances.find(i=>i.backend_instance==='draining').status,'draining');
  store.upsertInstance(instance('lost',process.pid,'current'));
  assert.equal(store.listInstances(false).length,3);
});
