import test from 'node:test';
import assert from 'node:assert/strict';
import {workEnabled} from '../dist/work-enabled.js';
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {writeAuthFile} from '../dist/dashboard-auth.js';
import {serveDashboard} from '../dist/dashboard-server.js';
import {DashboardChannelManager} from '../dist/dashboard-channels.js';
import {readHttpConfig} from '../dist/http-access.js';
import {WorkStore} from '../dist/work-store.js';
import {MailAccounts} from '../dist/mail-accounts.js';
import {recordRetrieval} from '../dist/work-receipts.js';
import {botRequest,paired} from '../dist/work-connections.js';
import {startWake} from '../dist/work-wake.js';
import {parseProfile} from '../scripts/profile.mjs';

const http={kind:'http_cloudflare',slug:'external',name:'External',port:28111,
  issuer:'https://fixture.cloudflareaccess.com',public_url:'https://mcp.example.invalid',
  audience:'fixture',allowed_email:'owner@example.test'};
const wake={wake_origin:'wss://wake.example.invalid',wake_port:28112};
const channel='/api/channels/external';
const connections='/api/work/connections';
const events='/api/work/events';

async function fixture(t,work=true){
  const dir=await mkdtemp(join(tmpdir(),"union channel's work-"));
  const previous=process.env;
  process.env={...previous};
  if(work)delete process.env.UNION_MCP_ENABLE_WORK;
  else process.env.UNION_MCP_ENABLE_WORK='0';
  delete process.env.UNION_MCP_WORK_MANAGED;
  await mkdir(join(dir,'static'));
  await writeFile(join(dir,'static','index.html'),'<!doctype html><html lang="en"><head></head><body></body></html>');
  for(const key of ['DB','ORIGIN','WAKE_ORIGIN','WAKE_PORT','PREVIEW'])delete process.env['UNION_MCP_WORK_'+key];
  const authPath=join(dir,'auth.json'),managedServicesPath=join(dir,'services.json');
  const credentials={username:'operator',password:'SyntheticPassword#2026'};
  writeAuthFile(authPath,credentials.username,credentials.password);
  const started=[];
  const open=()=>serveDashboard({port:0,repoRoot:dir,artifactsRoot:dir,dbPath:join(dir,'dashboard','telemetry.sqlite'),
    authPath,autostartPath:join(dir,'startup.json'),managedServicesPath,staticDir:join(dir,'static'),
    services:{listStatuses:async()=>[],restartService:async(_,name)=>{started.push(name);return {started:true}},startService:async(_,name)=>{started.push(name);return {started:true}}},
    updates:{read:()=>({})}});
  let dashboard=await open();
  const dbPath=join(dir,'dashboard','work.sqlite');
  let store,stop;
  t.after(async()=>{
    await stop?.();store?.close();await dashboard.close();process.env=previous;
    await rm(dir,{recursive:true,force:true,maxRetries:5});
  });
  let headers;
  async function authenticate(){
    headers={origin:dashboard.url,'content-type':'application/json'};
    const login=await fetch(dashboard.url+'/api/auth/login',{method:'POST',headers,body:JSON.stringify(credentials)});
    headers.cookie=login.headers.get('set-cookie').split(';')[0];
    headers['x-union-csrf']=(await login.json()).csrf_token;
  }
  await authenticate();
  const reopen=async()=>{await dashboard.close();dashboard=await open();await authenticate()};
  async function api(path,body,expected=200,method=body?'POST':'GET'){
    const res=await fetch(dashboard.url+path,{method,headers,body:JSON.stringify(body)});
    const data=await res.json();
    assert.equal(res.status,expected,path+' '+(data.code??''));
    return data;
  }
  const create=(extra={},status=201)=>api('/api/channels',{...http,...extra},status);
  const patch=(body,status=200)=>api(channel,body,status,'PATCH');
  const profile=async()=>parseProfile(await readFile(join(dir,'channels','external','start-http.ps1'),'utf8'));
  const launch=async()=>{
    const {env,clear}=await profile();
    const current=process.env;
    process.env={...current,...env};
    for(const key of clear)delete process.env[key];
    try{
      assert.equal(env.UNION_MCP_WORK_DB,dbPath);
      store=new WorkStore(dbPath);
      stop=await startWake(store.db);
      return store.db;
    }finally{process.env=current}
  };
  const pair=async db=>{
    const {agent_id}=await api('/api/work',{action:'pair',operation_id:crypto.randomUUID(),name:'Muse'});
    const [{url}]=(await api(connections,{action:'create',agent_id})).connections;
    const id=new URL(url).pathname.split('/')[2];
    assert.equal(new URL(url).origin,http.public_url);
    const {claim_code}=await api(connections,{action:'issue_claim',agent_id,url});
    assert.equal(botRequest(db,id,http.public_url,'verified-fixture','me',claim_code.code)?.claimed,true);
    await api(connections,{action:'confirm',agent_id,url,claim_id:claim_code.id});
    assert(paired(db,agent_id,id));
    return {agent_id,id,url};
  };
  return {reopen,api,create,patch,profile,started,dbPath,launch,pair,managedServicesPath,dashboard};
}

test('default dashboard opens Work and binds only a managed HTTP launcher to its store',async t=>{
  const f=await fixture(t);
  assert.equal(workEnabled(),false);
  await f.api('/api/work');
  await f.create();
  const {env}=await f.profile();
  assert.equal(env.UNION_MCP_WORK_DB,f.dbPath);
  Object.assign(process.env,env);
  assert.equal(workEnabled(),true);
  process.env.UNION_MCP_ENABLE_WORK='0';
  assert.equal(workEnabled(),false);
  const html=await (await fetch(f.dashboard.url)).text();
  assert.doesNotMatch(html,/data-work="off"/);
});

test('disabled dashboard does not open Work data, expose APIs or configure bot launchers',async t=>{
  const f=await fixture(t,false);
  const html=await (await fetch(f.dashboard.url)).text();
  assert.match(html,/data-work="off"/);
  for(const path of ['/api/work','/api/work/mail','/api/work/connections'])await f.api(path,undefined,404);
  await f.api('/api/work',{action:'pair',name:'Bot',operation_id:crypto.randomUUID()},404);
  await f.create();
  assert.equal((await f.profile()).env.UNION_MCP_WORK_DB,undefined);
  await assert.rejects(readFile(f.dbPath),{code:'ENOENT'});
});

async function freePort(){
  const socket=createServer().listen(0,'127.0.0.1');
  await once(socket,'listening');
  const port=socket.address().port;
  socket.close();await once(socket,'close');
  return port;
}

test('the dashboard keeps mail settings local, password protected and off in preview',async t=>{
  const {api}=await fixture(t);
  for(const [key,collection] of [['mail','routes'],['mail-accounts','accounts']]){
    const path='/api/work/'+key;
    assert.deepEqual((await api(path))[collection],[]);
    assert.equal((await api(path,{action:'remove'},403)).code,'PASSWORD_REQUIRED');
    process.env.UNION_MCP_WORK_PREVIEW='1';
    assert.equal((await api(path,{action:'remove'},403)).code,'PREVIEW_ONLY');
    delete process.env.UNION_MCP_WORK_PREVIEW;
  }
});

test('recent local login covers setup only and expires independently of dashboard activity',async t=>{
  const f=await fixture(t);
  const path='/api/work/mail';
  const view=await f.api(path);
  assert.ok(view.recent_until>Date.now());
  const input={action:'setup',items:[]};
  assert.equal((await f.api(path,input,400)).code,'MAIL_INVALID');
  assert.equal((await f.api(path+'-accounts',{action:'gmail',client_json:'{}'},403)).code,'PASSWORD_REQUIRED');
  t.mock.method(Date,'now',()=>view.recent_until+1);
  assert.equal((await f.api(path,input,403)).code,'PASSWORD_REQUIRED');
  assert.equal((await f.api(path,{...input,password:'SyntheticPassword#2026'},400)).code,'MAIL_INVALID');
  assert.equal((await f.api(path,input,403)).code,'PASSWORD_REQUIRED');
});

test('one local decision binds each Bot to its revision, sender, test and activation choice',async t=>{
  const f=await fixture(t);
  await f.create();
  const db=await f.launch();
  const bot=await f.pair(db);
  const path='/api/work/mail',account_id=crypto.randomUUID();
  const sent=[];
  let outcome='sent';
  t.mock.method(MailAccounts.prototype,'has',function(id){
    this.send=async(id,to,guard,notice)=>{
      assert.ok(guard());sent.push({...notice,to});return outcome;
    };
    return id===account_id;
  });
  t.mock.method(MailAccounts.prototype,'sender',async()=> 'owner@example.org');
  const other=await f.api('/api/work',{action:'pair',operation_id:crypto.randomUUID(),name:'Dots'});
  const {url}=(await f.api(connections,{action:'create',agent_id:other.agent_id})).connections.find(c=>c.agent_id===other.agent_id);
  const {claim_code}=await f.api(connections,{action:'issue_claim',agent_id:other.agent_id,url});
  botRequest(db,new URL(url).pathname.split('/')[2],http.public_url,'other','me',claim_code.code);
  await f.api(connections,{action:'confirm',agent_id:other.agent_id,url,claim_id:claim_code.id});
  const batch=async()=>{
    const {revisions}=await f.api(path);
    return {action:'setup',items:[bot,other].map(({agent_id},i)=>({
      agent_id,account_id,revision:revisions?.[agent_id],action:'test',auto_enable:!!i,to:'bot'+i+'@example.org',delay_seconds:60
    }))};
  };
  const first=await batch();
  const {routes}=await f.api(path,first);
  assert.equal(sent.length,2);
  assert.ok(routes.every(r=>!r.enabled));
  assert.equal((await f.api(path,first,409)).code,'MAIL_CHANGED');
  for(const [i,{code,message_id}] of sent.entries()){
    const {agent_id}=first.items[i];
    recordRetrieval(db,agent_id,[message_id]);
    const {text,room_id}=db.prepare('SELECT text,room_id FROM messages WHERE id=?').get(message_id);
    db.prepare("INSERT INTO messages(room_id,sender_id,text,kind,mentions,created_at,state,depth,reply_to) VALUES(?,?,?,'message','[]',?,'stored',1,?)")
      .run(room_id,agent_id,code+text.slice(-6),Date.now(),message_id);
  }
  const verified=await f.api(path);
  assert.ok(verified.routes.every(r=>r.verified_at));
  assert.deepEqual(verified.routes.filter(r=>r.enabled).map(r=>r.agent_id),[other.agent_id]);
  const enable={action:'enable',agent_id:bot.agent_id,account_id,revision:verified.revisions[bot.agent_id]};
  const setup=item=>({action:'setup',items:[item]});
  await f.api(path,setup({...enable,account_id:crypto.randomUUID()}),409);
  assert.ok((await f.api(path,setup(enable))).routes.every(r=>r.enabled));
  await f.api(path,setup(enable),409);
  assert.equal(sent.length,2);
  await f.api(path,{action:'disable',agent_id:bot.agent_id,password:'SyntheticPassword#2026'});
  await f.api(path,setup(enable),409);
  const retry=async()=>{
    const {to,...item}=(await batch()).items[0];
    return {...item,reuse_recipient:true,auto_enable:true};
  };
  const saved=await retry();
  await f.api(path,setup({...saved,to:'elsewhere@example.org'}),400);
  const pending=await f.api(path,setup(saved));
  assert.equal(sent.at(-1).to,'bot0@example.org');
  assert.ok(pending.routes.some(r=>r.auto_enable&&!r.enabled));
  const cancel={action:'cancel_activation',agent_id:bot.agent_id,revision:pending.revisions[bot.agent_id]};
  assert.ok((await f.api(path,cancel)).routes.every(r=>!r.auto_enable));
  await f.api(path,cancel,409);
  await f.api(path,{...cancel,agent_id:other.agent_id,revision:pending.revisions[other.agent_id]},409);
  assert.ok((await f.api(path)).routes.find(r=>r.agent_id===other.agent_id).enabled);
  outcome='failed';
  const failed=(await f.api(path,setup(await retry()))).routes.find(r=>r.agent_id===bot.agent_id);
  assert.equal(failed.last_result,'failed');
  assert.ok(!failed.enabled&&!failed.auto_enable);
  const stale=await retry();
  await f.reopen();
  await f.api(path,setup(stale),409);
  assert.equal(sent.length,4);
});

test('chat readiness is room-scoped and reflects pauses, pairing and actual waits without exposing connection data',async t=>{
  const f=await fixture(t);
  await f.create();
  const db=await f.launch();
  const call=body=>f.api('/api/work',{operation_id:crypto.randomUUID(),...body});
  const {agent_id:a}=await f.pair(db);
  const {agent_id:b}=await call({action:'pair',name:'Another'});
  const {room_id:dm}=await call({action:'room',peer_id:a});
  const {room_id:group}=await call({action:'room',name:'Group',members:[a,b]});
  const state=id=>f.api(events+'?room_id='+id);
  assert.deepEqual(await state(dm),{room_id:dm,receivers:{[a]:'unconfirmed'}});
  assert.deepEqual((await state(group)).receivers,{[a]:'unconfirmed',[b]:'unpaired'});
  db.prepare('INSERT INTO work_waiting(actor,owner,until) VALUES(?,?,?)').run(a,'fixture',Date.now()+30000);
  assert.equal((await state(dm)).receivers[a],'waiting');
  await f.api(events,{agent_id:a,action:'mute_room',room_id:group,muted:true});
  assert.equal((await state(group)).receivers[a],'muted');
  assert.equal((await state(dm)).receivers[a],'waiting');
  await f.api(events,{agent_id:a,action:'pause',paused:true});
  assert.equal((await state(dm)).receivers[a],'paused');
  await f.api(events+'?room_id='+crypto.randomUUID(),undefined,404);
});

test('Bot status reports actual waiting and retrieval even without an event notification',async t=>{
  const f=await fixture(t);
  await f.create();
  const db=await f.launch(),{agent_id}=await f.pair(db);
  const until=Date.now()+30000;
  db.prepare('INSERT INTO work_waiting(actor,owner,until) VALUES(?,?,?)').run(agent_id,'fixture',until);
  const status=async()=>(await f.api(events)).subscriptions.find(x=>x.agent_id===agent_id);
  assert.equal((await status()).waiting_until,until);
  db.prepare('UPDATE work_waiting SET until=0 WHERE actor=?').run(agent_id);
  const call=payload=>f.api('/api/work',{operation_id:crypto.randomUUID(),...payload});
  const {room_id}=await call({action:'room',peer_id:agent_id});
  const {message_id}=await call({action:'send',room_id,text:'read test'});
  const stored=await status();
  assert.deepEqual([stored.pending_inbox,stored.logs.length],[true,0]);
  assert.equal(JSON.stringify(stored).includes('read test'),false);
  db.prepare('INSERT INTO work_reads(msg,actor,read_at) VALUES(?,?,?)').run(message_id,agent_id,1234);
  const actual=await status();
  assert.equal(actual.waiting_until,null);
  assert.equal(actual.last_read_at,1234);
  assert.equal(actual.last_retrieved_at,null,'ambiguous legacy times cannot be shown as pickups');
  assert.equal(actual.pending_inbox,false);
  const second=await call({action:'send',room_id,text:'second'});
  assert.equal((await status()).pending_inbox,true);
  recordRetrieval(db,agent_id,[second.message_id]);
  assert.ok((await status()).last_retrieved_at>1234);
  await call({action:'send',room_id,text:'unread'});
  await call({action:'edit_room',room_id,archived:true});
  assert.equal((await status()).pending_inbox,false);
});

test('fresh HTTP with an existing external tunnel shares private Work storage without provisioning a tunnel or wake host',async t=>{
  const f=await fixture(t);
  assert.equal((await f.api(connections)).origin,undefined);
  const ego=join(dirname(f.managedServicesPath),'ego-browser.exe');
  await writeFile(ego,'inert fixture');
  process.env.UNION_EGO_BROWSER_EXECUTABLE=ego;
  assert.equal((await f.api('/api/tunnel-clients')).ego,process.platform==='win32'?ego:null);
  await f.create({start_immediately:true});
  assert.deepEqual(f.started,['union-http-external']);
  assert.equal(JSON.parse(await readFile(f.managedServicesPath,'utf8')).services.length,1);
  const {env}=await f.profile();
  assert.equal(env.UNION_EGO_BROWSER_EXECUTABLE,undefined);
  assert.equal(env.UNION_MCP_WORK_DB,f.dbPath);
  assert.equal(env.UNION_MCP_WORK_ORIGIN,http.public_url);
  assert.equal(env.UNION_MCP_WORK_WAKE_PORT,undefined);
  assert.equal(env.UNION_MCP_WORK_WAKE_ORIGIN,undefined);
  assert.equal((await readHttpConfig(env.UNION_MCP_HTTP_CONFIG)).audience,http.audience);
  assert.equal((await f.api(events)).wake_url,undefined);
  await f.pair(await f.launch());
});

test('dashboard resolves only one managed source, follows changes immediately and retains explicit overrides',async t=>{
  const f=await fixture(t);
  await f.create();
  const source=async()=>(await f.api(connections)).origin;
  const setup=async()=>(await f.api(events)).setup_origin;
  assert.equal(await setup(),http.public_url);
  assert.equal(await source(),http.public_url);
  assert.equal(process.env.UNION_MCP_WORK_ORIGIN,undefined);
  await f.create({slug:'second',port:28118,public_url:'https://second.example.invalid'});
  assert.equal(await source(),undefined);
  assert.equal(await setup(),undefined);
  process.env.UNION_MCP_WORK_ORIGIN=http.public_url;
  assert.equal(await setup(),http.public_url);
  process.env.UNION_MCP_WORK_WAKE_PORT='59273';
  assert.equal(await setup(),undefined);
  delete process.env.UNION_MCP_WORK_WAKE_PORT;
  assert.equal(await source(),http.public_url);
  process.env.UNION_MCP_WORK_ORIGIN='invalid';
  await f.api(channel,undefined,200,'DELETE');
  assert.equal(await source(),undefined);
  delete process.env.UNION_MCP_WORK_ORIGIN;
  assert.equal(await source(),'https://second.example.invalid');
});

test('a dedicated wake endpoint is validated, persisted, probed against the same DB, and revoked on removal',async t=>{
  const f=await fixture(t);
  const wake_port=await freePort();
  await f.create({...wake,wake_port});
  const db=await f.launch();
  const {agent_id,id}=await f.pair(db);
  const listener=wake.wake_origin+'/event';
  assert.equal((await f.api(events)).wake_url,listener);
  await f.patch({name:'Rename',providers:{},port:28119});
  const {configuration}=await f.api(channel+'/configuration');
  assert.equal(configuration.wake_origin,wake.wake_origin);
  assert.equal(configuration.wake_port,wake_port);
  const {env}=await f.profile();
  assert.equal(env.UNION_MCP_WORK_WAKE_PORT,String(wake_port));
  assert.equal(env.UNION_MCP_WORK_WAKE_ORIGIN,wake.wake_origin);
  assert.equal((await readHttpConfig(env.UNION_MCP_HTTP_CONFIG)).port,28119);
  assert((await f.api(events,{action:'pair_device',agent_id})).wake_instruction.includes(listener));
  assert(db.prepare('SELECT 1 FROM work_wake_devices WHERE actor=?').get(agent_id));
  await f.patch({wake_origin:null,wake_port:null});
  const removed=await f.profile();
  for(const key of ['UNION_MCP_WORK_WAKE_ORIGIN','UNION_MCP_WORK_WAKE_PORT']){
    assert.equal(removed.env[key],undefined);
    assert(removed.clear.includes(key));
  }
  assert.equal((await f.api(events)).wake_url,undefined);
  assert.equal(db.prepare('SELECT 1 FROM work_wake WHERE actor=?').get(agent_id),undefined);
  assert(paired(db,agent_id,id));
  await f.patch({...wake,wake_port});
  assert.equal((await f.api(events)).subscriptions[0].device,undefined);
  await f.api(events,{action:'arm',agent_id});
  const next='https://other.example.invalid';
  await f.patch({public_url:next});
  assert.equal((await f.profile()).env.UNION_MCP_WORK_ORIGIN,next);
  assert.equal(paired(db,agent_id,id),false);
  assert.equal(db.prepare('SELECT 1 FROM work_wake WHERE actor=?').get(agent_id),undefined);
  assert.equal((await f.api(connections)).origin,next);
  await f.patch({public_url:http.public_url});
  assert.equal(botRequest(db,id,http.public_url,'verified-fixture'),undefined);
});

test('origin, wake and port collisions fail before mutating the external tunnel profile',async t=>{
  const f=await fixture(t);
  for(const invalid of [{wake_port:28115},{wake_origin:wake.wake_origin},
    ...['wss://mcp.example.invalid','wss://wake.example.invalid/event','https://wake.example.invalid',
      'wss://wake.example.invalid:9443','wss://wake.example.invalid/','wss://127.0.0.1'].map(wake_origin=>({...wake,wake_origin}))]){
    await f.create(invalid,400);
  }
  await f.create({...wake,wake_port:http.port},409);
  await f.create({...wake,wake_port:f.dashboard.port},409);
  await f.create(wake);
  const before=await f.profile();
  await f.patch({port:wake.wake_port},409);
  await f.patch({wake_origin:null},400);
  await f.patch({public_url:'https://wake.example.invalid'},400);
  const other={slug:'other',port:28113,public_url:'https://other.example.invalid'};
  await f.create({...other,port:wake.wake_port},409);
  await f.create({...other,wake_origin:'wss://separate.example.invalid',wake_port:http.port},409);
  await f.create({...other,...wake,wake_port:28114},400);
  await f.create({...other,public_url:'https://wake.example.invalid'},400);
  await f.create({...other,public_url:http.public_url},400);
  assert.deepEqual(await f.profile(),before);
});

test('a live listener cannot be reused by another MCP origin, even in the same database',async t=>{
  const f=await fixture(t);
  const wake_port=await freePort();
  await f.create({...wake,wake_port});
  const db=await f.launch();
  const {agent_id}=await f.pair(db);
  await f.api(events,{agent_id,action:'arm'});
  await f.patch({public_url:'https://new.example.invalid'});
  assert.equal((await f.api(events)).wake_url,undefined);
});

test('a change to Access ownership revokes a paired Bot, but saving the same fields preserves it',async t=>{
  const f=await fixture(t);
  await f.create();
  const db=await f.launch();
  const {id,agent_id}=await f.pair(db);
  await f.patch({issuer:http.issuer,allowed_email:http.allowed_email,audience:http.audience});
  assert(paired(db,agent_id,id));
  await f.patch({audience:'different'});
  assert(!paired(db,agent_id,id));
});

test('an explicit MCP origin selects only its own wake source among managed channels',async t=>{
  const f=await fixture(t);
  await f.create({...wake,wake_port:await freePort()});
  await f.launch();
  const other='https://second.example.invalid';
  await f.create({slug:'second',port:28118,public_url:other});
  const url=async()=>(await f.api(events)).wake_url;
  assert.equal(await url(),undefined);
  process.env.UNION_MCP_WORK_ORIGIN=other;
  assert.equal(await url(),undefined);
  process.env.UNION_MCP_WORK_ORIGIN=http.public_url;
  assert.equal(await url(),wake.wake_origin+'/event');
  process.env.UNION_MCP_WORK_WAKE_ORIGIN='wss://override.example.invalid';
  assert.equal(await url(),undefined);
});

test('re-importing autostart cannot make the same managed HTTP service conflict with its own ports',async t=>{
  const f=await fixture(t);
  await f.create();
  await f.api('/api/channels/import-autostart',{});
  await f.patch(wake);
  assert.equal((await f.profile()).env.UNION_MCP_WORK_WAKE_ORIGIN,wake.wake_origin);
});

for(const managed of [false,true])test(`HTTP slug containing cloudflare cannot receive the ${managed?'managed':'external'} tunnel executable or token binding`,async t=>{
  const f=await fixture(t);
  const root=dirname(f.managedServicesPath),autostartPath=join(root,'startup.json');
  const slug='cloudflare-tunnel-demo',replacement=join(root,'fixture.exe');
  await writeFile(replacement,'inert fixture');
  const {channel}=await f.create({slug,...(managed?{cloudflared_executable:process.execPath}:{})});
  const manager=new DashboardChannelManager({repoRoot:root,artifactsRoot:root,autostartPath,
    managedServicesPath:f.managedServicesPath,store:f.dashboard.store,dbPath:join(root,'dashboard','telemetry.sqlite')});
  // Exercise only the registration metadata. No credential or running client is needed.
  manager.attachDpapiToService(channel,join(root,'fixture.dpapi'),'TUNNEL_TOKEN');
  const registered=JSON.parse(await readFile(f.managedServicesPath,'utf8')).services;
  assert.deepEqual(registered.filter(s=>s.dpapi_env_var).map(s=>s.name),managed?['cloudflare-tunnel-'+slug]:[]);
  await f.api('/api/channels/'+slug,{cloudflared_executable:replacement},managed?200:400,'PATCH');
  for(const file of [autostartPath,f.managedServicesPath]){
    const {services}=JSON.parse(await readFile(file,'utf8'));
    const server=services.find(s=>s.name==='union-http-'+slug);
    assert.equal(server.executable,process.execPath);
    assert.equal(server.executable_sha256,undefined);
    assert.equal(server.dpapi_env_var,undefined);
    assert.equal(server.dpapi_token_file,undefined);
    if(managed){
      const tunnel=services.find(s=>s.name==='cloudflare-tunnel-'+slug);
      assert.equal(tunnel.executable,await realpath(replacement));
      assert.match(tunnel.executable_sha256,/^[a-f0-9]{64}$/);
      assert.equal(tunnel.dpapi_env_var,'TUNNEL_TOKEN');
      assert.equal(tunnel.dpapi_token_file,join(root,'fixture.dpapi'));
    }
  }
});

test('legacy HTTP launchers must reload the Work profile before bot pairing',async t=>{
  const f=await fixture(t);
  await f.create();
  const file=join(dirname(f.managedServicesPath),'channels','external','start-http.ps1');
  await writeFile(file,(await readFile(file,'utf8')).replace(/^.*UNION_MCP_WORK_.*\r?\n/gm,''));
  await f.reopen();
  const {agent_id}=await f.api('/api/work',{action:'pair',operation_id:crypto.randomUUID(),name:'Muse'});
  assert.equal((await f.api(connections)).origin,undefined);
  assert.equal((await f.api(connections)).restart_required,true);
  await f.api(connections,{action:'create',agent_id},400);
  await f.patch({name:'Renamed'});
  assert.equal((await f.api(channel+'/configuration')).configuration.requires_restart,true);
  await f.reopen();
  assert.equal((await f.api(connections)).origin,undefined);
  await f.api(channel+'/service/restart',{});
  assert.deepEqual(f.started,['union-http-external']);
  assert.equal((await f.profile()).env.UNION_MCP_WORK_DB,f.dbPath);
  assert.equal((await f.api(connections)).origin,http.public_url);
});

test('direct restart repairs a legacy Work launcher, but an unreadable launcher keeps pairing blocked',async t=>{
  const f=await fixture(t);
  await f.create();
  const file=join(dirname(f.managedServicesPath),'channels','external','start-http.ps1');
  const legacy=(await readFile(file,'utf8')).replace(/^.*UNION_MCP_WORK_.*\r?\n/gm,'');
  await writeFile(file,legacy.replace(/^& /m,'# '));
  await f.reopen();
  assert.equal((await f.api(channel+'/service/restart',{},500)).code,'INVALID_CONFIG');
  assert.equal((await f.api(connections)).restart_required,true);
  assert.equal(f.started.length,0);
  await writeFile(file,legacy);
  await f.api(channel+'/service/restart',{});
  assert.equal((await f.profile()).env.UNION_MCP_WORK_ORIGIN,http.public_url);
  assert.equal((await f.api(connections)).origin,http.public_url);
});
