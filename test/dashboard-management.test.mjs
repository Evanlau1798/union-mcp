import './enable-work.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,rm,readFile,realpath,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {writeAuthFile} from '../dist/dashboard-auth.js';
import {serveDashboard} from '../dist/dashboard-server.js';
import {dashboardLanguage,supportedLanguage} from '../dist/dashboard-preferences.js';
import {DashboardChannelManager} from '../dist/dashboard-channels.js';
async function fixture(t,options={}){
 const dir=await mkdtemp(path.join(tmpdir(),'union-dash-management-'));
 const artifacts=path.join(dir,'.artifacts'),authPath=path.join(artifacts,options.authName ?? 'auth.json');
 writeAuthFile(authPath,'operator','SyntheticPassword#2026');
 const calls=[];
 let statuses=[];
 let statusGate=null;
 const updates={read:()=>({version:'0.7.0',commit:'a'.repeat(40),dirty:false,check:{status:'available',latest_commit:'b'.repeat(40)},job:null}),
  async check(){calls.push('check');return this.read();},async install(commit,requestId){calls.push([commit,requestId]);return {status:'running',id:'synthetic-update'};}};
 const handle=await serveDashboard({port:0,trayShutdownEventName:'Local\\UnionMcp.Test.'+crypto.randomUUID(),repoRoot:dir,artifactsRoot:artifacts,dbPath:path.join(artifacts,'telemetry.sqlite'),authPath,
  autostartPath:path.join(artifacts,'startup.json'),managedServicesPath:path.join(artifacts,'services.json'),staticDir:path.join(dir,'static'),updates,
  ...options,services:{async listStatuses(){if(statusGate)await statusGate;return statuses;},async startService(file,name){calls.push('start:'+name);return {started:true};},async stopService(){throw Error('No real stops');},async restartService(file,name,starting){calls.push('restart:'+name);return options.restart ? options.restart(file,name,starting) : {started:true};}}});
 t.after(async()=>{await handle.close();await rm(dir,{recursive:true,force:true,maxRetries:6,retryDelay:100});});
 const login=await fetch(handle.url+'/api/auth/login',{method:'POST',headers:{origin:handle.url,'content-type':'application/json'},body:JSON.stringify({username:'operator',password:'SyntheticPassword#2026'})});
 const headers={cookie:login.headers.get('set-cookie').split(';')[0],origin:handle.url,'content-type':'application/json','x-union-csrf':(await login.json()).csrf_token};
 const req=(url,method='GET',body)=>fetch(handle.url+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
 const created=await req('/api/channels','POST',{kind:'stdio_local',slug:'editable',name:'Before'});assert.equal(created.status,201);
 return {handle,req,calls,dir,artifacts,headers,setStatuses(next){statuses=next;},setStatusGate(value){statusGate=value;}};
}
test('UI culture resolves regional and script variants, falling back to English',()=>{
 for (const [tag,expected] of [
   ['zh-HK','zh-TW'],['zh-Hant-CN','zh-TW'],['zh-MO','zh-TW'],['zh-TW','zh-TW'],
   ['zh-CN','zh-CN'],['zh-SG','zh-CN'],['zh-Hans-TW','zh-CN'],['ja-JP','ja'],
   ['en-US','en'],['fr-FR','en'],['','en'],
 ]) assert.equal(supportedLanguage(tag),expected,tag);
});
test('only an authenticated local PUT can share the theme with official discovery',async t=>{
 const f = await fixture(t);
 const route = '/api/site-theme';
 const official = 'https://union-mcp.evanlau1798.com';
 const discover = (origin = official) => fetch(f.handle.url+'/api/discovery',{headers:{origin}});
 const product = 'union-mcp';
 assert.deepEqual(await (await discover()).json(),{product});
 const put = {method:'PUT',body:JSON.stringify({theme:'dark'})};
 assert.equal((await fetch(f.handle.url+route,put)).status,401);
 assert.equal((await fetch(f.handle.url+route,{...put,headers:{...f.headers,'x-union-csrf':''}})).status,403);
 for (const theme of ['light','dark','system']) {
   const saved = await f.req(route,'PUT',{theme});
   assert.equal(saved.status,200);
   assert.deepEqual(await saved.json(),{theme});
   assert.deepEqual(await (await discover()).json(),{product,theme});
 }
 for (const body of [{theme:'auto'}, {theme:'light',username:'hidden'}]) {
   assert.equal((await f.req(route,'PUT',body)).status,400);
 }
 assert.deepEqual(await (await discover()).json(),{product,theme:'system'});
 assert.equal((await discover(official+'.example')).status,403);
 await writeFile(path.join(f.artifacts,'site-theme.json'),'{"theme":"dark","secret":"private"}');
 assert.deepEqual(await (await discover()).json(),{product});
});
test('language preference requires login and CSRF, persists beside auth and reaches connected sessions', async t => {
 const f = await fixture(t);
 const route = '/api/language';
 const url = f.handle.url + route;
 const file = path.join(f.artifacts, 'language.json');
 for (const method of ['GET','PUT']) assert.equal((await fetch(url,{method})).status,401);
 const put = {method:'PUT', body:JSON.stringify({language:'ja'})};
 for (const [key,value] of [['x-union-csrf',''],['origin','https://example.com']]) {
   const res = await fetch(url,{...put, headers:{...f.headers,[key]:value}});
   assert.equal(res.status,403);
 }
 const initial = await f.req(route);
 assert.equal(initial.status,200);
 const system = await initial.json();
 assert.equal(system.language,'system');
 assert.ok(['en','zh-TW','zh-CN','ja'].includes(system.resolved));
 for (const body of [{language:'fr'}, {language:'ja',resolved:'en'}, {}, null]) {
   const res = await f.req(route,'PUT',body);
   assert.equal(res.status,400);
   assert.equal((await res.json()).code,'INVALID_LANGUAGE');
 }
 assert.equal(existsSync(file),false);
 const stream = await fetch(f.handle.url+'/api/stream',{headers:f.headers,signal:AbortSignal.timeout(8000)});
 const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
 try {
   for (const language of ['ja','zh-CN','zh-TW','en','system']) {
     const expected = language === 'system' ? system : {language,resolved:language};
     const saved = await f.req(route,'PUT',{language});
     assert.equal(saved.status,200);
     assert.deepEqual(await saved.json(),expected);
     assert.deepEqual(JSON.parse(await readFile(file,'utf8')),{language});
     assert.deepEqual(await (await f.req(route)).json(),expected);
     let frames = '';
     const event = /event: language\ndata: (.+)\n\n/;
     while (!event.test(frames)) {
       const chunk = await reader.read();
       assert.equal(chunk.done,false);
       frames += chunk.value;
     }
     assert.deepEqual(JSON.parse(frames.match(event)[1]),expected);
   }
 } finally { await reader.cancel(); }
});
test('a custom auth filename cannot be overwritten by a language change',async t=>{
 const f = await fixture(t,{authName:'language.json'});
 const file = path.join(f.artifacts,'language.json');
 const before = await readFile(file);
 const write = await f.req('/api/language','PUT',{language:'en'});
 assert.equal(write.status,500);
 assert.equal((await write.json()).code,'LANGUAGE_WRITE_FAILED');
 const alias = path.join(f.dir,'alias');
 await symlink(f.artifacts,alias,'junction');
 await assert.rejects(dashboardLanguage(path.join(alias,'language.json'),{language:'ja'}),{code:'LANGUAGE_WRITE_FAILED'});
 assert.deepEqual(await readFile(file),before);
});
test('invalid preference files yield safe diagnostics and allow a deliberate reset',async t=>{
 const f = await fixture(t);
 const file = path.join(f.artifacts,'language.json');
 await writeFile(file,'private invalid data');
 const read = await f.req('/api/language');
 assert.equal(read.status,500);
 assert.deepEqual(await read.json(),{code:'LANGUAGE_READ_FAILED',message:'Could not read the language preference.'});
 assert.equal((await f.req('/api/language','PUT',{language:'ja'})).status,200);
 await rm(file);
 await mkdir(file);
 const write = await f.req('/api/language','PUT',{language:'en'});
 assert.equal(write.status,500);
 assert.deepEqual(await write.json(),{code:'LANGUAGE_WRITE_FAILED',message:'Could not save the language preference.'});
});
test('channel creation validates paths without password reauthentication',async t=>{
 const f=await fixture(t);
 const input={kind:'stdio_openai_tunnel',slug:'attacker-launcher',name:'Attacker launcher',autostart:true,start_immediately:true,tunnel_id:'attacker',openai_tunnel_executable:'\\\\attacker.example\\share\\payload.exe'};
 const remote=await f.req('/api/channels','POST',input);assert.equal(remote.status,400);
 assert.equal(f.handle.store.getChannel('attacker-launcher'),undefined);assert.equal(existsSync(path.join(f.artifacts,'channels','attacker-launcher')),false);assert.deepEqual(f.calls,[]);
});
test('approved local tunnel executable is pinned before optional startup',async t=>{
 const f=await fixture(t);const executable=path.join(f.dir,'openai-tunnel-client.exe');const bytes=Buffer.from('synthetic tunnel executable');await writeFile(executable,bytes);
 const created=await f.req('/api/channels','POST',{password:'SyntheticPassword#2026',kind:'stdio_openai_tunnel',slug:'pinned-tunnel',name:'Pinned tunnel',autostart:true,start_immediately:true,tunnel_id:'approved',openai_tunnel_executable:executable});
 assert.equal(created.status,201);assert.ok(!(await created.text()).includes('SyntheticPassword'));
 const services=JSON.parse(await readFile(path.join(f.artifacts,'services.json'),'utf8')).services;
 const service=services.find(item=>item.name==='openai-tunnel-pinned-tunnel');
 assert.equal(service.executable,await realpath(executable));assert.equal(service.executable_sha256,createHash('sha256').update(bytes).digest('hex'));assert.deepEqual(f.calls,['start:openai-tunnel-pinned-tunnel']);
});
test('channel and tunnel changes use the authenticated session and CSRF without password rechecks',async t=>{
 const f=await fixture(t);
 const install=t.mock.method(DashboardChannelManager.prototype,'installTunnel',async client=>client);
 for(const [url,method,input,status] of [
  ['/api/tunnel-clients','POST',{client:'openai'},200],
  ['/api/channels','POST',{kind:'stdio_local',slug:'extra',name:'Extra'},201],
  ['/api/channels/editable','PATCH',{name:'After'},200],
 ]){
  assert.equal((await fetch(f.handle.url+url,{method})).status,401);
  assert.equal((await fetch(f.handle.url+url,{method,headers:{...f.headers,'x-union-csrf':''}})).status,403);
  assert.equal((await f.req(url,method,input)).status,status,url);
 }
 assert.equal(install.mock.callCount(),1);
 assert.equal(f.handle.store.getChannel('editable').name,'After');
});
test('configuration editor persists bounded provider fields and rejects arbitrary runtime paths or incompatible fields',async t=>{
 const f=await fixture(t);
 const password='SyntheticPassword#2026';
 const saved=await f.req('/api/channels/editable','PATCH',{password,providers:{ego_browser_executable:path.join(tmpdir(),'synthetic-ego.exe')}});
 assert.equal(saved.status,200);
 const channel=(await saved.json()).channel;assert.equal(channel.config.providers.ego_browser_executable,path.join(tmpdir(),'synthetic-ego.exe'));
 assert.ok(JSON.stringify(channel.client_snippet).includes('UNION_EGO_BROWSER_EXECUTABLE'));
 assert.equal((await f.req('/api/channels/editable','PATCH',{password,providers:{ego_browser_executable:'relative.exe'}})).status,400);
 assert.equal((await f.req('/api/channels/editable','PATCH',{password,launcher_path:'C:\\other.ps1'})).status,400);
 assert.equal((await f.req('/api/channels/editable','PATCH',{password,port:28331})).status,400);
});
test('version and update routes enforce authentication, CSRF, password and a fixed installation entry',async t=>{
 const f=await fixture(t);
 assert.equal((await fetch(f.handle.url+'/api/version')).status,401);
 const version=await f.req('/api/version');assert.equal(version.status,200);assert.equal((await version.json()).version,'0.7.0');
 assert.equal((await f.req('/api/version/check','POST',{})).status,200);
 assert.deepEqual(f.calls,['check']);
 const requestId=crypto.randomUUID();
 const target={expected_commit:'b'.repeat(40),request_id:requestId};
 const password='SyntheticPassword#2026';
 const install=body=>f.req('/api/version/install','POST',body);
 assert.equal((await install(target)).status,403);
 assert.equal((await install({...target,password,command:'arbitrary'})).status,400);
 assert.equal((await install({password,request_id:requestId})).status,400);
 assert.equal((await install({password,expected_commit:target.expected_commit})).status,400);
 assert.equal((await install({...target,password})).status,202);
 assert.deepEqual(f.calls,['check',['b'.repeat(40),requestId]]);
});
test('live channel settings save without stopping, expose a pending restart, and clear only after explicit restart',async t=>{
 const f=await fixture(t);const password='SyntheticPassword#2026';
 const created=await f.req('/api/channels','POST',{password,kind:'http_cloudflare',slug:'live-edit',name:'Live',autostart:false,port:28541,issuer:'https://synthetic.cloudflareaccess.com',public_url:'https://mcp.example.test',audience:'synthetic-audience',allowed_email:'synthetic@example.test'});
 assert.equal(created.status,201);
 f.setStatuses([{name:'union-http-live-edit',running:true,pid:123,ambiguous:false,ready_port:28541}]);
 const saved=await f.req('/api/channels/live-edit','PATCH',{password,port:28543,name:"Renamed $& 'channel'"});
 assert.equal(saved.status,200);assert.equal((await saved.json()).channel.config.requires_restart,true);assert.deepEqual(f.calls,[]);
 const cfg=await f.req('/api/channels/live-edit/configuration');assert.equal((await cfg.json()).configuration.port,28543);
 const launcher=await readFile(f.handle.store.getChannel('live-edit').config.launcher_path,'utf8');assert.ok(launcher.includes("Renamed $& ''channel''"));
 const invalid=await f.req('/api/channels/live-edit','PATCH',{password,public_url:'http://unsafe.test'});assert.equal(invalid.status,400);
 assert.equal(f.handle.store.getChannel('live-edit').config.port,28543);
 const restarted=await f.req('/api/channels/live-edit/service/restart','POST',{});assert.equal(restarted.status,200);
 assert.deepEqual(f.calls,['restart:union-http-live-edit']);assert.equal(f.handle.store.getChannel('live-edit').config.requires_restart,false);
});
test('a failed credential write rolls back the staged connection files and metadata',async t=>{
 const f=await fixture(t);
 const manager=new DashboardChannelManager({repoRoot:f.dir,artifactsRoot:f.artifacts,store:f.handle.store,dbPath:path.join(f.artifacts,'telemetry.sqlite'),autostartPath:path.join(f.artifacts,'startup.json'),managedServicesPath:path.join(f.artifacts,'services.json'),
  services:{async listStatuses(){return [];},async startService(){throw Error('Unexpected');},async stopService(){throw Error('Unexpected');},async restartService(){throw Error('Unexpected');}},secretWriter:async()=>{throw Error('Synthetic encrypted-write failure');}});
 const created=await manager.createChannel({kind:'http_cloudflare',slug:'rollback-edit',name:'Before',autostart:false,port:28551,issuer:'https://synthetic.cloudflareaccess.com',public_url:'https://mcp.example.test',audience:'audience',allowed_email:'synthetic@example.test'});
 const file=created.channel.config.http_config_path;const previous=await readFile(file,'utf8');
 await assert.rejects(manager.updateChannel('rollback-edit',{name:'Changed',port:28553,cloudflare_tunnel_token:'synthetic-not-a-token'}));
 assert.equal(await readFile(file,'utf8'),previous);assert.equal(f.handle.store.getChannel('rollback-edit').name,'Before');
});
test('channel editing rejects multiline names without saving',async t=>{
 const f=await fixture(t);const password='SyntheticPassword#2026';
 assert.equal((await f.req('/api/channels/editable','PATCH',{password,name:'First\nSecond'})).status,400);
 assert.equal(f.handle.store.getChannel('editable').name,'Before');
});
test('channel editing rejects unsupported tunnel executable changes without saving',async t=>{
 const f=await fixture(t);const password='SyntheticPassword#2026';
 const created=await f.req('/api/channels','POST',{password,kind:'http_cloudflare',slug:'external-tunnel',name:'HTTP only',autostart:false,port:28561,issuer:'https://synthetic.cloudflareaccess.com',public_url:'https://mcp.example.test',audience:'audience',allowed_email:'synthetic@example.test'});
 assert.equal(created.status,201);
 const saved=await f.req('/api/channels/external-tunnel','PATCH',{password,cloudflared_executable:path.join(tmpdir(),'cloudflared.exe')});
 assert.equal(saved.status,400);
 assert.equal(f.handle.store.getChannel('external-tunnel').config.cloudflared_executable,undefined);
});
test('configuration editing loads existing managed provider values before replacing them',async t=>{
 const f=await fixture(t);const providers={ego_browser_executable:path.join(tmpdir(),'ego.exe'),codex_daemon_home:path.join(tmpdir(),'codex-home')};
 const created=await f.req('/api/channels','POST',{password:'SyntheticPassword#2026',kind:'http_cloudflare',slug:'provider-preservation',name:'Providers',autostart:false,port:28571,issuer:'https://synthetic.cloudflareaccess.com',public_url:'https://mcp.example.test',audience:'audience',allowed_email:'synthetic@example.test',providers});
 assert.equal(created.status,201);
 // Existing launchers predate metadata for managed providers.
 const channel=f.handle.store.getChannel('provider-preservation');const config={...channel.config};delete config.providers;f.handle.store.upsertChannel({...channel,config});
 const response=await f.req('/api/channels/provider-preservation/configuration');assert.equal(response.status,200);
 assert.deepEqual((await response.json()).configuration.providers,providers);
});
for(const serviceName of ['http-imported','openai-imported','legacy-worker'])test(`imported managed ${serviceName} cannot pretend to apply provider changes without an owned launcher`,async t=>{
 const f=await fixture(t);
 const startup=path.join(f.artifacts,'startup.json');
 await writeFile(startup,JSON.stringify({services:[{name:serviceName,executable:path.join(tmpdir(),'synthetic-tunnel.exe'),arguments:[],identity_arguments:['synthetic'],working_directory:f.dir,stdout:path.join(f.dir,'out.log'),stderr:path.join(f.dir,'err.log')}]}));
 assert.equal((await f.req('/api/channels/import-autostart','POST',{})).status,200);
 const before=await readFile(startup,'utf8');
 const saved=await f.req(`/api/channels/${serviceName}`,'PATCH',{password:'SyntheticPassword#2026',providers:{ego_browser_executable:path.join(tmpdir(),'new-ego.exe')}});
 assert.equal(saved.status,400);
 assert.equal(f.handle.store.getChannel(serviceName).config.providers,undefined);
 assert.equal(await readFile(startup,'utf8'),before);
});
test('channel rename and listing return without waiting for native status inspection',async t=>{
 const f=await fixture(t);
 await f.req('/api/channels','POST',{password:'SyntheticPassword#2026',kind:'http_cloudflare',slug:'fast-edit',name:'Fast edit',autostart:false,port:28573,issuer:'https://synthetic.cloudflareaccess.com',public_url:'https://mcp.example.test',audience:'audience',allowed_email:'synthetic@example.test'});
 let release;f.setStatusGate(new Promise(resolve=>{release=resolve;}));
 const pending=f.req('/api/channels/fast-edit','PATCH',{password:'SyntheticPassword#2026',name:'Renamed immediately'});
 try{
  const response=await Promise.race([pending,new Promise(resolve=>setTimeout(()=>resolve(null),500))]);
  assert.ok(response,'writing a name must not wait for unrelated process enumeration');assert.equal(response.status,200);
  const list=await Promise.race([f.req('/api/channels'),new Promise(resolve=>setTimeout(()=>resolve(null),500))]);
  assert.ok(list,'channel metadata listing must also remain available during inspection');assert.equal(list.status,200);
 }finally{release();await pending;}
});
test('external monitoring preferences, filtered totals and timeline stay independent of launcher settings',async t=>{
 const {handle,req}=await fixture(t),store=handle.store,password='SyntheticPassword#2026';
 store.upsertChannel({channel_id:'z',name:'Z',kind:'stdio_local',managed:false,config:{}});
 const monitoring={color:'#007AFF',pinned:true,slow_ms:50,images:false};
 assert.equal((await req('/api/channels/z','PATCH',{password,monitoring})).status,200);
 assert.equal((await req('/api/overview').then(r=>r.json())).channels[0].channel_id,'z');
 assert.equal((await req('/api/channels/z','PATCH',{password,monitoring,port:28123})).ok,false);
 for(const [id,duration] of [['x',60],['y',70],['z',30]]){
 const now=Date.now();
 store.recordRequestStart({request_id:id,channel_id:'z',channel_name:'Z',backend_instance:'b',transport:'stdio',tool:'job',action:'status',started_at:now-duration,args_preview:'{}',has_images:true,context_id:null,operation_id:null,target_summary:null});
 store.recordRequestFinish({request_id:id,status:'completed',finished_at:now,duration_ms:duration,result_preview:'{"data":"needle"}',error_code:null,response_bytes:20,has_images:false});
 }
 const result=await req('/api/requests?slow=1&images=1&limit=1&search=needle').then(r=>r.json());
 assert.equal(result.total,2);assert.equal(result.requests.length,1);
 const timeline=await req('/api/requests?timeline=5&search=job.status').then(r=>r.json());
 assert.equal(timeline.requests.length,3);assert.ok(!('args_preview' in timeline.requests[0]));
});
test('image policy, authenticated retrieval, channel opt-out and explicit purge',async t=>{
 const {handle,req}=await fixture(t),store=handle.store,password='SyntheticPassword#2026';
 const url='/api/requests/photo/images';
 assert.equal((await fetch(handle.url+url+'/0')).status,401);
 const policy=await req('/api/monitoring').then(r=>r.json());
 assert.equal(policy.hours,24);assert.equal(policy.capacity_mb,512);
 const image={type:'image',mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='};
 store.recordRequestStart({request_id:'photo',channel_id:'editable',channel_name:'Before',backend_instance:'b',transport:'stdio',tool:'read',started_at:Date.now(),args_preview:'{}',action:null,context_id:null,operation_id:null,target_summary:null});
 await store.media.save('photo','input',[image,{...image,data:'bm90LWFuLWltYWdl'}]);
 await store.media.save('photo','output',[image]);
 assert.equal((await req(url).then(r=>r.json())).images.length,2);
 const res=await req(url+'/0');assert.equal(res.headers.get('cache-control'),'no-store');
 assert.deepEqual(Buffer.from(await res.arrayBuffer()),Buffer.from(image.data,'base64'));
 assert.equal((await req('/api/requests/wrong/images/0')).status,404);
 assert.equal((await req('/api/monitoring/clear','POST',{})).status,403);
 const proto=Object.getPrototypeOf(store.media),checkpoint=proto.checkpoint;
 const busy=t.mock.method(proto,'checkpoint',function(){return this===store.media && checkpoint.call(this)});
 assert.equal((await req('/api/monitoring/clear','POST',{password})).status,503);
 busy.mock.restore();
 assert.equal((await req(url+'/0')).status,404);
 assert.equal((await req('/api/monitoring/clear','POST',{password})).status,200);
 await req('/api/channels/editable','PATCH',{password,monitoring:{images:false}});
 await store.media.save('photo','output',[image]);
 assert.equal((await req(url+'/0')).status,404);
});

test('timeline returns bounded, redacted activity summaries and refreshes finished commands',async t=>{
 const {handle,req}=await fixture(t),store=handle.store,now=Date.now();
 const record={channel_id:'editable',channel_name:'Before',backend_instance:'b',transport:'stdio',tool:'run',action:null,context_id:null,operation_id:null,target_summary:null,has_images:false,
  args_preview:JSON.stringify({cwd:'work',execution:{executable:'node',args:['run.mjs','--token','private']}})};
 const finish=(id,time)=>store.recordRequestFinish({request_id:id,status:'completed',finished_at:time,duration_ms:20,result_preview:'{"resolved_cwd":"G:/work","stdout":"not in list"}',error_code:null,response_bytes:42,has_images:false});
 store.recordRequestStart({...record,request_id:'earlier',started_at:now-80020});
 finish('earlier',now-80000);
 store.recordRequestStart({...record,request_id:'new',started_at:now-20});
 const list=()=>req('/api/requests?timeline=1').then(r=>r.json());
 const start=await list();
 assert.equal(start.total,1);
 assert.equal(start.requests[0].cwd,'work');
 assert.match(start.requests[0].command_summary,/node run.mjs/);
 finish('new',now);
 const result=await list();
 assert.equal(result.requests[0].cwd,'G:/work');
 assert.doesNotMatch(JSON.stringify(result),/private|args_preview|result_preview|not in list/);
 assert.equal((await req('/api/requests?timeline=5').then(r=>r.json())).total,2);
 // Identical visible strings may be system labels or literal user commands.
 store.recordRequestStart({...record,request_id:'poll',started_at:now,tool:'job',action:'status',args_preview:'{}'});
 store.recordRequestStart({...record,request_id:'literal',started_at:now,args_preview:'{"command":"查詢背景工作"}'});
 store.recordRequestStart({...record,request_id:'mixed',started_at:now,args_preview:'{"path":"資料  訊息","訊息":"路徑","limit":2}'});
 const byId=Object.fromEntries((await list()).requests.map(r=>[r.request_id,r]));
 assert.equal(byId.poll.command_summary,byId.literal.command_summary);
 assert.deepEqual(byId.poll.command_labels,[[0,6]]);
 assert.equal(byId.literal.command_labels,undefined);
 const mixed=byId.mixed;
 assert.deepEqual(mixed.command_labels.map(([start,end])=>mixed.command_summary.slice(start,end)),['路徑','筆數']);
});

test('traffic activity filter includes dispatched jobs without changing request status or matching other backends',async t=>{
 const {handle,req}=await fixture(t),store=handle.store,now=Date.now();
 const instance={backend_instance:'b',channel_id:'editable',channel_name:'Before',transport:'stdio',owner_hash:'test',pid:process.pid,started_at:now-8000,last_heartbeat_at:now,status:'online',http_in_flight:0,http_auth_failures:0,providers:{},metrics:{}};
 const job={job_id:'job',backend_instance:'b',channel_id:'editable',context_id:'ctx',operation_id:'op',tool:'run',executable:'node',cwd:'work',lifetime:'background',status:'running',pid:1,stdout_bytes:0,stderr_bytes:0,started_at:now-6000,updated_at:now};
 store.syncInstanceSnapshot(instance,{jobs:[job],contexts:[],downstream:[]});
 for(const [id,backend,tool] of [['dispatch','b','run'],['poll','b','job'],['other','x','run']]){
   store.recordRequestStart({request_id:id,channel_id:'editable',channel_name:'Before',backend_instance:backend,transport:'stdio',tool,action:tool==='job'?'status':null,started_at:now-6000,args_preview:'{}',has_images:false,context_id:'ctx',operation_id:'op',target_summary:null});
   store.recordRequestFinish({request_id:id,status:'completed',finished_at:now-5990,duration_ms:10,result_preview:'{"status":"running"}',error_code:null,response_bytes:20,has_images:false});
 }
 const list=qs=>req('/api/requests?status=running'+qs).then(r=>r.json());
 assert.equal((await list('')).total,0);
 const live=await list('&activity=1&slow=1');
 assert.equal(live.total,1);
 assert.deepEqual(live.requests.map(r=>[r.request_id,r.status]),[['dispatch','completed']]);
 assert.equal((await list('&activity=1&before_seq=1')).requests.length,0);
 store.syncInstanceSnapshot(instance,{jobs:[],contexts:[],downstream:[]});
 assert.equal((await list('&activity=1')).total,0);
});

test('restart checks credentials, drains work and restarts only running Union targets before the dashboard',async t=>{
 const order=[];
 let release, entered;
 const gate=new Promise(resolve=>release=resolve), started=new Promise(resolve=>entered=resolve);
 const f=await fixture(t,{
  restart:async(file,name)=>{order.push(name);if(name==='http'){entered();await gate;}return {started:true};},
  onSystemRestart:async()=>{order.push('dashboard');},
 });
 const start=path.join(f.artifacts,'startup.json');
 const state=path.join(f.artifacts,'state.json');
 const services=['http','openai','cloudflare','unrelated','stopped'].map(name=>({name,identity_arguments:[name]}));
 await writeFile(start,JSON.stringify({services}));
 await writeFile(path.join(f.artifacts,'union-update.json'),JSON.stringify({
  startup_config:start,targets:['http','openai','stopped'].map(service=>({service,state_directory:f.artifacts})),
 }));
 f.setStatuses(services.map(({name})=>({name,running:name!=='stopped',ambiguous:false,pid:111})));
 const url='/api/system/restart', password='SyntheticPassword#2026', run=(body={password})=>f.req(url,'POST',body);
 assert.equal((await fetch(f.handle.url+url,{method:'POST'})).status,401);
 assert.equal((await run({password:'incorrect'})).status,403);
 assert.equal((await run({password,service:'unrelated'})).status,400);
 await writeFile(state,JSON.stringify({version:1,operations:{},jobs:{j:{status:'queued'}}}));
 assert.equal((await run()).status,409);
 await writeFile(state,JSON.stringify({version:1,operations:{},jobs:{}}));
 await writeFile(start+'.update.lock','held');
 assert.equal((await run()).status,409);
 assert.equal(await readFile(start+'.update.lock','utf8'),'held');
 await rm(start+'.update.lock');
 assert.deepEqual(order,[]);
 const requestId=crypto.randomUUID();
 const request=run({password,request_id:requestId});
 const timeout=setTimeout(release,4000);
 const accepted=await request;
 assert.equal(accepted.status,202);
 await started;
 clearTimeout(timeout);
 const progress=async()=> (await (await f.req(url)).json()).restart;
 try{
  const stop=await progress();
  assert.equal(stop.request_id,requestId);
  const boot=(await (await f.req('/api/auth/me')).json()).boot_id;
  assert.match(boot,/^[a-f0-9-]{36}$/);
  assert.equal((await (await f.req(url)).json()).boot_id,boot);
  assert.equal(stop.stage,'stop');
  assert.equal(stop.service,'http');
  assert.equal(stop.completed,1);
  assert.equal(stop.total,7);
  assert.equal((await run({password,request_id:requestId})).status,202);
  assert.equal((await run()).status,409);
  assert.equal((await f.req('/api/system/shutdown','POST',{})).status,409);
  assert.equal((await f.req('/api/version/install','POST',{password,expected_commit:'b'.repeat(40),request_id:crypto.randomUUID()})).status,409);
 }finally{release();}
 assert.equal((await progress()).stage,'reconnect');
 assert.deepEqual(order,['http','openai','dashboard']);
 assert.equal((await run()).status,409);
});

test('failure to restart a managed channel leaves the dashboard available for recovery',async t=>{
 let attempts=0;
 const f=await fixture(t,{
  restart:async()=>{attempts++;throw Error('private-path');},
  onSystemRestart:async()=>assert.fail('dashboard must remain online'),
 });
 const name='union-http-lab';
 const file=path.join(f.artifacts,'services.json');
 await writeFile(file,JSON.stringify({services:[{name,identity_arguments:[name]}]}));
 f.handle.store.upsertChannel({channel_id:'lab',name:'Lab',kind:'http_cloudflare',managed:true,
  state_directory:f.artifacts,service_name:name,config:{service_names:[name]}});
 f.setStatuses([{name,running:true,ambiguous:false,pid:123}]);
 const run=()=>f.req('/api/system/restart','POST',{password:'SyntheticPassword#2026'});
 for(let n=1;n<=2;n++){
  const result=await run();
  assert.equal(result.status,500);
  assert.ok(!(await result.text()).includes('private-path'));
  assert.equal(attempts,n);
 }
 const progress=await (await f.req('/api/system/restart')).json();
 assert.equal(progress.restart.stage,'failed');
 assert.equal(progress.restart.service,name);
 assert.ok(!JSON.stringify(progress).includes('private-path'));
 assert.equal((await f.req('/api/version')).status,200);
});

test('a dashboard shutdown that already owns the lifecycle excludes a simultaneous restart',async t=>{
 let restarted=false;
 const f=await fixture(t,{onSystemShutdown:()=>{},onSystemRestart:async()=>{restarted=true;}});
 const shutdown=await f.req('/api/system/shutdown','POST',{});
 assert.equal(shutdown.status,200);
 const restart=await f.req('/api/system/restart','POST',{password:'SyntheticPassword#2026'});
 assert.equal(restart.status,409);
 assert.equal(restarted,false);
});

test('an active update prevents shutdown before the controlled dashboard handoff',async t=>{
 let running=false;
 const updates={read:()=>({job:running ? {status:'running'} : null})};
 const f=await fixture(t,{updates,onSystemShutdown:()=>{}});
 running=true;
 assert.equal((await f.req('/api/system/shutdown','POST',{})).status,409);
});
test('Work dashboard requires session and CSRF, and shares encrypted images only in scope',async t=>{
 const {handle,headers,req}=await fixture(t);
 assert.equal((await fetch(handle.url+'/api/work')).status,401);
 assert.equal((await fetch(handle.url+'/api/work',{method:'POST',headers:{...headers,'x-union-csrf':''}})).status,403);
 const post=async body=>{
  const r=await req('/api/work','POST',{...body,operation_id:crypto.randomUUID()});
  assert.equal(r.status,200);
  return r.json();
 };
 const {room_id}=await post({action:'room',name:'Preview',members:[]});
 const {message_id}=await post({action:'send',room_id,text:'hello'});
 assert.equal((await(await req('/api/work')).json()).messages.at(-1).id,message_id);
 if(process.platform!=='win32')return;
 const image='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
 const {image_id}=await post({action:'send',room_id,text:'image',image:'data:image/png;base64,'+image});
 const url='/api/work/images/'+image_id;
 assert.equal((await fetch(handle.url+url)).status,401);
 assert.equal(Buffer.from(await(await req(url)).arrayBuffer()).toString('base64'),image);
});
test('preview keeps its account separate and refuses service changes',async t=>{
 const {handle,headers}=await fixture(t);
 const preview=process.env.UNION_MCP_WORK_PREVIEW;
 try{
  process.env.UNION_MCP_WORK_PREVIEW='1';
  const res=await fetch(handle.url+'/api/system/restart',{method:'POST',headers,body:'{}'});
  assert.equal(res.status,403);assert.equal((await res.json()).code,'PREVIEW_ONLY');
  for(const key of ['preferences','attachment-policy','events','attachments','directories']){
   const method=['preferences','attachment-policy'].includes(key)?'PUT':'POST';
   const work=await fetch(handle.url+'/api/work/'+key,{method,headers,body:'{}'});
   assert.notEqual((await work.json()).code,'PREVIEW_ONLY',key);
  }
 }finally{
  if(preview===undefined)delete process.env.UNION_MCP_WORK_PREVIEW;
  else process.env.UNION_MCP_WORK_PREVIEW=preview;
 }
});

test('channel actions reject a changed impact scope before any side effects', async t=>{
 const f=await fixture(t), url='/api/channels/editable';
 const ch=(await (await f.req('/api/overview')).json()).channels.find(c=>c.channel_id==='editable');
 const fingerprint=encodeURIComponent(JSON.stringify([ch.channel_id,ch.created_at,ch.updated_at,ch.name,ch.paused,ch.managed,ch.service_names,[]]));
 f.headers['x-union-channel-scope']=fingerprint;
 assert.equal((await f.req(url,'PATCH',{name:'Renamed'})).status,200);
 for (const [route,method,body] of [['/service/restart','POST',{}],['/pause','POST',{paused:true}],['','DELETE']]) {
   const result=await f.req(url+route,method,body);assert.equal(result.status,409,route);assert.equal((await result.json()).code,'CHANNEL_CHANGED');
 }
 assert.equal(f.handle.store.getChannel('editable').paused,false);
 assert.deepEqual(f.calls,[]);
 delete f.headers['x-union-channel-scope'];
 assert.equal((await f.req(url+'/pause','POST',{paused:true})).status,200);
});
