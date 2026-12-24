import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,rm,writeFile,unlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {writeAuthFile} from '../dist/dashboard-auth.js';
import {serveDashboard} from '../dist/dashboard-server.js';
import {previewAllows} from '../dist/dashboard-preview.js';

const base='/api/work/automations';
test('isolated preview only permits the local automation endpoints',()=>{
  for(const path of [base,base+'/preview',base+'/'+randomUUID()+'/actions'])assert.ok(previewAllows('work',path,'POST'));
  assert.equal(previewAllows('work',base+'/external','POST'),false);
  assert.equal(previewAllows('onboarding',base+'/'+randomUUID()+'/actions','POST'),false);
  const previous=process.env;
  try{
    process.env={...previous,UNION_MCP_WORK_PREVIEW:'1'};
    for(const mode of [undefined,'work','onboarding'])assert.equal(previewAllows(mode,base,'POST'),false);
  }finally{process.env=previous}
});

test('real dashboard handles CSRF, close before due, update lock, reboot catch-up and no repeat',async t=>{
  const previous=process.env;
  process.env={...previous,UNION_MCP_ENABLE_WORK:'1'};
  for(const key of Object.keys(process.env))if(key.startsWith('UNION_MCP_WORK_'))delete process.env[key];
  const root=await mkdtemp(join(tmpdir(),'union-restart-clock-'));
  let dashboard;
  t.after(async()=>{
    await dashboard?.close();process.env=previous;
    await rm(root,{recursive:true,force:true,maxRetries:5});
  });
  const credentials={username:'operator',password:randomUUID()};
  const authPath=join(root,'auth.json'),autostartPath=join(root,'startup.json'),lock=autostartPath+'.update.lock';
  await mkdir(join(root,'public'));
  writeAuthFile(authPath,credentials.username,credentials.password);
  async function start(){
    dashboard=await serveDashboard({port:0,repoRoot:root,artifactsRoot:root,authPath,autostartPath,
      dbPath:join(root,'dashboard','telemetry.sqlite'),staticDir:join(root,'public'),
      managedServicesPath:join(root,'services.json'),services:{listStatuses:async()=>[]},updates:{read:()=>({})}});
    const origin=dashboard.url;
    const headers={origin,'content-type':'application/json'};
    assert.equal((await fetch(origin+base)).status,401);
    const login=await fetch(origin+'/api/auth/login',{method:'POST',headers,body:JSON.stringify(credentials)});
    headers.cookie=login.headers.get('set-cookie').split(';')[0];
    assert.equal((await fetch(origin+base,{method:'POST',headers,body:'{}'})).status,403);
    headers['x-union-csrf']=(await login.json()).csrf_token;
    return async(path,data,expected=200)=>{
      const result=await fetch(origin+base+path,{method:data?'POST':'GET',headers,body:JSON.stringify(data)});
      assert.equal(result.status,expected);
      return result.json();
    };
  }
  const api=await start();
  const due=Date.now()+1200;
  const {id,version}=await api('',{title:'local',operation_id:randomUUID(),trigger:{type:'interval',minutes:5,start:due}});
  await api('/'+id+'/actions',{action:'enable',operation_id:randomUUID(),expected_version:version});
  await dashboard.close();
  await delay(Math.max(0,due-Date.now()+50));
  process.env.UNION_MCP_WORK_PREVIEW='1';
  await assert.rejects(start,/invalid isolated preview/i);
  delete process.env.UNION_MCP_WORK_PREVIEW;
  await writeFile(lock,'maintenance');
  const resumed=await start();
  const runs='/'+id+'/runs';
  await delay(150);
  assert.equal((await resumed(runs)).runs.length,0);
  await resumed('/'+id+'/actions',{action:'run',expected_version:version+1,operation_id:randomUUID()},409);
  await unlink(lock);
  for(let i=0;i<45&&(await resumed(runs)).runs.length===0;i++)await delay(100);
  const results=(await resumed(runs)).runs;
  assert.equal(results.length,1);
  assert.equal(results[0].scheduled_at,due);
  assert.ok(results[0].queued_at>=due);
  await dashboard.close();
  const next=await start();
  assert.deepEqual((await next(runs)).runs,results);
});

test('scheduler setup failure does not leave a listener or open dashboard databases',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {Server}=await import('node:net');
  const root=await mkdtemp(join(tmpdir(),'union-startup-error-')),previous=process.env;
  const servers=new Set(),databases=new Set();
  t.after(async()=>{
    process.env=previous;
    for(const server of servers)if(server.listening)server.close();
    for(const db of databases)if(db.isOpen)db.close();
    await rm(root,{recursive:true,force:true,maxRetries:5});
  });
  process.env={...previous,UNION_MCP_ENABLE_WORK:'1'};
  for(const k of Object.keys(process.env))if(k.startsWith('UNION_MCP_WORK_'))delete process.env[k];
  const listen=Server.prototype.listen,exec=DatabaseSync.prototype.exec;
  t.mock.method(Server.prototype,'listen',function(...args){servers.add(this);return listen.apply(this,args)});
  t.mock.method(DatabaseSync.prototype,'exec',function(sql){
    databases.add(this);
    if(sql.includes('CREATE TABLE IF NOT EXISTS automation_rules'))throw Error('SQLITE_BUSY during initialization');
    return exec.call(this,sql);
  });
  const authPath=join(root,'auth.json');
  await mkdir(join(root,'public'));
  writeAuthFile(authPath,'operator',randomUUID());
  await assert.rejects(serveDashboard({port:0,repoRoot:root,artifactsRoot:root,authPath,
    autostartPath:join(root,'startup.json'),dbPath:join(root,'dashboard','telemetry.sqlite'),
    staticDir:join(root,'public'),managedServicesPath:join(root,'services.json'),
    services:{listStatuses:async()=>[]},updates:{read:()=>({})}}),/SQLITE_BUSY/);
  assert.ok([...servers].every(server=>!server.listening));
  assert.ok([...databases].every(db=>!db.isOpen));
});

test('a marked preview never starts native work dispatch while serving local reminders',async t=>{
  const {WorkDispatch}=await import('../dist/work-dispatch.js');
  const poll=t.mock.method(WorkDispatch.prototype,'poll',()=>{});
  const {createServer}=await import('node:net');
  const root=await mkdtemp(join(tmpdir(),'union-clock-preview-'));
  const previous=process.env;
  process.env={...previous,UNION_MCP_ENABLE_WORK:'1'};
  for(const key of Object.keys(process.env))if(key.startsWith('UNION_MCP_WORK_'))delete process.env[key];
  let dashboard;
  t.after(async()=>{
    await dashboard?.close();process.env=previous;
    await rm(root,{recursive:true,force:true,maxRetries:5});
  });
  const server=createServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const {port}=server.address();
  await new Promise(resolve=>server.close(resolve));
  const dash=join(root,'dashboard');
  await mkdir(dash);
  await writeFile(join(root,'isolated-preview'),String(port));
  const authPath=join(dash,'auth.json');
  writeAuthFile(authPath,'operator',randomUUID());
  dashboard=await serveDashboard({port,repoRoot:root,artifactsRoot:root,streamIntervalMs:5,
    authPath,autostartPath:join(root,'union-autostart.json'),dbPath:join(dash,'telemetry.sqlite'),staticDir:root,
    managedServicesPath:join(dash,'managed-services.json'),services:{listStatuses:async()=>[]},updates:{read:()=>({})}});
  await delay(100);
  assert.equal(poll.mock.callCount(),0);
});
