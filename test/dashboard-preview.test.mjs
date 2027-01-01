import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {initialize} from '../scripts/bootstrap.mjs';
import {serveDashboard} from '../dist/dashboard-server.js';
import {writeAuthFile} from '../dist/dashboard-auth.js';
import {DashboardMail} from '../dist/dashboard-mail.js';
import {DashboardLan} from '../dist/dashboard-lan.js';

async function preview(t,allowSetup=false){
  const root=mkdtempSync(path.join(tmpdir(),'union-isolated-test-'));
  const data=path.join(root,'data'),dash=path.join(data,'dashboard');
  const env=['UNION_MCP_PREVIEW_PORT','UNION_MCP_WORK_DB','UNION_MCP_WORK_PREVIEW','UNION_MCP_ENABLE_WORK'];
  const previous=env.map(k=>process.env[k]);
  t.after(()=>{
    for(const [i,key] of env.entries()){
      if(previous[i]===undefined)delete process.env[key];else process.env[key]=previous[i];
    }
    rmSync(root,{recursive:true,force:true,maxRetries:4});
  });
  for(const key of env)delete process.env[key];
  const server=createServer();
  await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));
  const port=server.address().port;
  await new Promise(ok=>server.close(ok));
  process.env.UNION_MCP_PREVIEW_PORT=String(port);
  const repoRoot=path.join(root,'runtime');
  const info=initialize(root,repoRoot);
  delete process.env.UNION_MCP_PREVIEW_PORT;
  if(allowSetup)writeFileSync(path.join(data,'onboarding-preview'),String(port));
  const cfg=JSON.parse(readFileSync(info.config));
  assert.equal(cfg.port,port);
  const login={username:'preview',password:'test-only-'+crypto.randomUUID()};
  writeAuthFile(info.auth,login.username,login.password);
  const options={repoRoot,port,artifactsRoot:cfg.artifacts_root,
    authPath:info.auth,managedServicesPath:path.join(dash,'managed-services.json'),autostartPath:info.startup,
    dbPath:path.join(dash,'telemetry.sqlite'),staticDir:root,services:{async listStatuses(){return [];}}};
  writeFileSync(path.join(root,'index.html'),'<html lang="en"><body>App</body></html>');
  const start=async()=>{
    const app=await serveDashboard(options);
    try{
      const headers={origin:app.url,'content-type':'application/json'};
      const res=await fetch(app.url+'/api/auth/login',{method:'POST',headers,body:JSON.stringify(login)});
      assert.equal(res.status,200);
      headers.cookie=res.headers.get('set-cookie').split(';')[0];
      headers['x-union-csrf']=(await res.json()).csrf_token;
      return {app,headers,call:async (url,data)=>{
        const r=await fetch(app.url+url,{method:data?'POST':'GET',headers,body:JSON.stringify(data)});
        return {status:r.status,data:await r.json()};
      }};
    }catch(error){await app.close();throw error;}
  };
  return {options,start,dash,info,root,repoRoot};
}

test('preview port alone never enables service writes, LAN recovery or mail, even after launcher restart',async t=>{
  const {start,dash,info,root,repoRoot}=await preview(t);
  assert.equal(initialize(root,repoRoot).url,info.url);
  const mail=t.mock.method(DashboardMail.prototype,'start',()=>{});
  const lan=t.mock.method(DashboardLan.prototype,'resume',async()=>{});
  writeFileSync(path.join(dash,'lan-update.json'),'{}');
  const {call,app}=await start();
  try{
    const res=await call('/api/channels',{kind:'stdio_local',name:'Unwanted'});
    assert.deepEqual([res.status,res.data.code,mail.mock.callCount(),lan.mock.callCount()],[403,'PREVIEW_ONLY',0,0]);
    assert.match(await (await fetch(app.url+'/')).text(),/data-preview="work"/);
    assert.equal((await call('/api/control/freeze',{frozen:true})).status,403);
    assert.equal((await call('/api/work/mail',{action:'noop'})).status,403);
    assert.equal((await call('/api/cloudflare/gemini-client',{})).data.code,'PREVIEW_ONLY');
    assert.equal((await call('/api/auth/logout',{})).status,200);
  }finally{await app.close();}
});

test('Gemini onboarding requires a local session, origin and CSRF before checking the selected channel',async t=>{
  const {start}=await preview(t,true);
  const {app,headers,call}=await start();
  const url='/api/cloudflare/gemini-client';
  try{
    const send=h=>fetch(app.url+url,{method:'POST',headers:h,body:'{}'});
    assert.equal((await send({origin:app.url})).status,401);
    assert.equal((await send({...headers,'x-union-csrf':'different'})).status,403);
    assert.equal((await send({...headers,origin:'https://unrelated.example.org'})).status,403);
    const result=await call(url,{channel_id:'missing',created_at:3,hostname:'test.example.org',
      redirect_uri:'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-0123456789abcdef01234567'});
    assert.deepEqual([result.status,result.data.code],[404,'CF_NOT_FOUND']);
  }finally{await app.close();}
});

test('an explicit onboarding preview can manage its own test channels without mail, LAN, updater or startup imports',async t=>{
  const {start,options}=await preview(t,true);
  const mail=t.mock.method(DashboardMail.prototype,'start',()=>{});
  const {app,call}=await start();
  try{
    assert.match(await (await fetch(app.url+'/')).text(),/data-preview="onboarding"/);
    const create=await call('/api/channels',{kind:'stdio_local',name:'Local'});
    assert.equal(create.status,201);
    assert.equal(create.data.channel.state_directory,path.join(options.artifactsRoot,'channels','local','state'));
    const check=await call('/api/connection-check',{action:'start',platform:'desktop',channel_id:'local'});
    assert.equal(check.status,200);
    assert.equal(mail.mock.callCount(),0);
    assert.equal((await call('/api/channels/local/pause',{paused:true})).status,200);
    assert.equal((await call('/api/control/freeze',{frozen:true})).data.control_state.global_freeze,true);

    for(const p of ['work/mail','work/mail-accounts','lan','version/install','channels/import-autostart','system/restart']){
      const result=await call('/api/'+p,{});
      assert.deepEqual([result.status,result.data.code],[403,'PREVIEW_ONLY'],p);
    }
    assert.equal((await call('/api/work/mail')).data.local,false);
    process.env.UNION_MCP_WORK_PREVIEW='1';
    assert.equal((await call('/api/channels',{kind:'stdio_local',name:'Other'})).status,403);
  }finally{await app.close();}
});

test('invalid preview markers and out-of-tree inherited paths cannot target another installation',async t=>{
  const {options,root}=await preview(t,true);
  const attempt=async opts=>{
    const app=await serveDashboard(opts);
    await app.close();
  };
  for(const key of ['authPath','dbPath','managedServicesPath','autostartPath']){
    await assert.rejects(attempt({...options,[key]:path.join(root,'other')}),/preview/i);
  }
  process.env.UNION_MCP_WORK_DB=path.join(root,'other-work.sqlite');
  await assert.rejects(attempt(options),/preview/i);
  delete process.env.UNION_MCP_WORK_DB;
  writeFileSync(path.join(options.artifactsRoot,'onboarding-preview'),'28330');
  await assert.rejects(attempt(options),/preview/i);
  writeFileSync(path.join(options.artifactsRoot,'isolated-preview'),'28330');
  await assert.rejects(attempt(options),/preview/i);
});

test('a malformed package never writes the default port, resumes another profile or runs with half a marker',async t=>{
  const {options,root,repoRoot,info}=await preview(t,true);
  const existing=path.join(options.artifactsRoot,'isolated-preview');
  writeFileSync(existing,'28330');
  assert.throws(()=>initialize(root,repoRoot),/preview/i);
  const {mkdirSync,existsSync}=await import('node:fs');
  const fresh=path.join(root,'new'),data=path.join(fresh,'data');
  mkdirSync(data,{recursive:true});
  const mark=path.join(data,'isolated-preview');
  const ready=path.join(data,'onboarding-preview');
  writeFileSync(ready,'55879');
  assert.throws(()=>initialize(fresh,repoRoot),/preview/i);
  writeFileSync(mark,'28330');
  assert.throws(()=>initialize(fresh,repoRoot),/preview/i);
  writeFileSync(mark,'55878');
  assert.throws(()=>initialize(fresh,repoRoot),/preview/i);
  assert.equal(existsSync(path.join(data,'dashboard','config.json')),false);
  writeFileSync(mark,'55879');
  assert.equal(initialize(fresh,repoRoot).url,'http://127.0.0.1:55879');
  writeFileSync(existing,String(options.port));
  writeFileSync(info.config,JSON.stringify({port:options.port,artifacts_root:data}));
  assert.throws(()=>initialize(root,repoRoot),/preview/i);
});

test('automation marker must match an isolated port and cannot authorize creating MCP channels',async t=>{
  const {options,root,repoRoot,start}=await preview(t);
  const marker=path.join(options.artifactsRoot,'automation-preview');
  writeFileSync(marker,'28330');
  assert.throws(()=>initialize(root,repoRoot),/preview/i);
  const {previewMode}=await import('../dist/dashboard-preview.js');
  assert.throws(()=>previewMode(options),/preview/i);
  writeFileSync(marker,String(options.port));
  const {call,app}=await start();
  try{
    assert.equal((await call('/api/channels',{kind:'stdio_local',name:'forbidden'})).status,403);
    const {data}=await call('/api/work/automations/control');
    assert.equal(data.isolated,true);
    assert.equal(data.external,false);
    const req={title:'local',operation_id:crypto.randomUUID(),trigger:{type:'interval',minutes:5,start:Date.now()+10000}};
    assert.equal((await call('/api/work/automations',req)).status,200);
    assert.equal((await call('/api/work/automations',{...req,target:{}})).status,403);
  }finally{await app.close()}
  writeFileSync(path.join(options.artifactsRoot,'onboarding-preview'),String(options.port));
  assert.throws(()=>initialize(root,repoRoot),/preview/i);
  assert.throws(()=>previewMode(options),/preview/i);
});
