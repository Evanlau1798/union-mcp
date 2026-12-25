import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync,copyFileSync,mkdirSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {parseProfile} from '../scripts/profile.mjs';
import {rewriteTunnel} from '../scripts/portable-update.mjs';
import {extractCloudflareTunnelToken,normalizeCloudflareTunnelToken} from '../dist/tunnel-credential.js';
import {DashboardChannelManager} from '../dist/dashboard-channels.js';
import {TelemetryStore} from '../dist/telemetry-store.js';

const tunnelId='tunnel_'+'x'.repeat(32);
const secret='synthetic-secret-do-not-serialize';

async function channel(t){
  const root=mkdtempSync(path.join(tmpdir(),"union user's tunnel "));
  const app=path.join(root,'versions','a'.repeat(40),'runtime');
  mkdirSync(path.join(app,'scripts'),{recursive:true});
  mkdirSync(path.join(app,'dist'));
  const dbPath=path.join(root,'telemetry.sqlite');
  const store=new TelemetryStore({dbPath});
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:300})});
  const managedServicesPath=path.join(root,'services.json');
  const calls=[],secrets=[];
  const manager=new DashboardChannelManager({
    repoRoot:app,artifactsRoot:root,dbPath,store,managedServicesPath,
    autostartPath:path.join(root,'startup.json'),nodeExecutable:path.join(app,'node.exe'),
    secretWriter:async ({targetPath,secret})=>{secrets.push(secret);writeFileSync(targetPath,'fake encrypted data')},
    services:{startService:async()=>calls.push('start'),restartService:async()=>calls.push('restart'),stopService:async()=>calls.push('stop')}
  });
  const exe=path.join(root,'openai-tunnel-client.exe');
  writeFileSync(exe,'inert pinned file');
  const {channel:c}=await manager.createChannel({kind:'stdio_openai_tunnel',name:'OpenAI',slug:'openai',
    tunnel_id:tunnelId,openai_tunnel_executable:exe,openai_api_key:secret});
  const config=c.config.tunnel_config_path,profile=c.config.launcher_path;
  const service=JSON.parse(readFileSync(managedServicesPath,'utf8')).services[0];
  return {root,app,manager,store,config,profile,service,secrets,calls,read:()=>readFileSync(config,'utf8')};
}

test('creating or resuming a channel rejects admin keys and copied commands before storing anything',async t=>{
  const f=await channel(t);
  const create={kind:'stdio_openai_tunnel',name:'Second',slug:'second',tunnel_id:'tunnel_'+'b'.repeat(32),
    openai_tunnel_executable:path.join(f.root,'openai-tunnel-client.exe')};
  for(const key of ['sk-admin-synthetic','  SK-ADMIN-synthetic  ','$env:OPENAI_API_KEY="sk-admin-synthetic"',
    'openai-tunnel-client.exe run','"sk-admin-synthetic"','secret\nsecond','  ']){
    const rejected=e=>e.name==='ZodError'&&!e.message.includes('synthetic');
    await assert.rejects(f.manager.createChannel({...create,openai_api_key:key}),rejected);
    await assert.rejects(f.manager.updateChannel('openai',{openai_api_key:key}),rejected);
  }
  assert.equal(f.store.getChannel('second')==null,true);
  assert.deepEqual(f.secrets,[secret]);
  await f.manager.updateChannel('openai',{openai_api_key:'  sk-proj-valid\r\n'});
  assert.deepEqual(f.secrets,[secret,'sk-proj-valid']);
});

test('Cloudflare tunnel token extraction accepts official install commands and rejects malformed input',async t=>{
  const tok='eyJhIjoiMTIzNDU2Nzg5MCIsInQiOiJhYmNkZWYiLCJzIjoic3ludGhldGljIn0=';
  for(const cmd of [
    `cloudflared.exe service install ${tok}`,
    `  .\\cloudflared.exe   service install ${tok}  `,
    `sudo cloudflared service install "${tok}"`,
    `cloudflared tunnel run --token ${tok}`,
    `cloudflared.exe tunnel --no-autoupdate run --token=${tok}`,
  ]){
    assert.equal(extractCloudflareTunnelToken(cmd),tok);
    assert.equal(normalizeCloudflareTunnelToken(cmd),tok);
  }
  assert.equal(extractCloudflareTunnelToken(tok),null);
  assert.equal(normalizeCloudflareTunnelToken(`  ${tok}  `),tok);
  for(const bad of [
    `cloudflared.exe service install ${tok} && whoami`,
    `cloudflared.exe service install ${tok}\nsecond`,
    'cloudflared.exe service install --help',
    'cloudflared.exe service install sk-admin-synthetic',
    `other.exe service install ${tok}`,
  ]){
    assert.equal(extractCloudflareTunnelToken(bad),null);
  }
  const f=await channel(t);
  const cfExe=path.join(f.root,'cloudflared.exe');
  writeFileSync(cfExe,'fake-cloudflared');
  const base={kind:'http_cloudflare',name:'CF',slug:'cf-cmd',autostart:false,start_immediately:false,
    port:28555,public_url:'https://cf.example.com',issuer:'https://team.cloudflareaccess.com',
    audience:'aud-synthetic',allowed_email:'owner@example.com',cloudflared_executable:cfExe};
  await f.manager.createChannel({...base,cloudflare_tunnel_token:`cloudflared.exe service install ${tok}`});
  assert.equal(f.secrets.at(-1),tok);
  await assert.rejects(
    f.manager.updateChannel('cf-cmd',{cloudflare_tunnel_token:`cloudflared.exe service install ${tok} && echo hi`}),
    e=>e.name==='ZodError',
  );
});

test('another managed channel cannot accidentally take the same main binding',async t=>{
  const f=await channel(t);
  const specification={kind:'stdio_openai_tunnel',slug:'other',name:'Other',
    openai_tunnel_executable:path.join(f.root,'openai-tunnel-client.exe')};
  const duplicate={code:'TUNNEL_IN_USE'};
  await assert.rejects(f.manager.createChannel({...specification,tunnel_id:tunnelId,
    openai_api_key:'must-not-replace-the-key',start_immediately:true}),duplicate);
  assert.equal(f.secrets.length,1);
  assert.equal(f.store.getChannel('other')==null,true);
  const second='tunnel_'+'b'.repeat(32);
  const {channel:other}=await f.manager.createChannel({...specification,tunnel_id:second});
  const before=readFileSync(other.config.tunnel_config_path,'utf8');
  await assert.rejects(f.manager.updateChannel('other',{tunnel_id:tunnelId}),duplicate);
  assert.equal(readFileSync(other.config.tunnel_config_path,'utf8'),before);
  assert.equal(f.store.getChannel('other').config.tunnel_id,second);
  await f.manager.updateChannel('other',{tunnel_id:second});
});

test('new OpenAI profiles default to no history even when the caller omits providers', async t=>{
  const f=await channel(t);
  const enabled=file=>parseProfile(readFileSync(file,'utf8')).env.UNION_ANTIGRAVITY_ENABLED;
  assert.equal(enabled(f.profile),'0');
  assert.equal(f.store.getChannel('openai').config.providers.antigravity_enabled,'0');
  const {channel:other}=await f.manager.createChannel({kind:'stdio_openai_tunnel',slug:'other',name:'Other',
    openai_tunnel_executable:path.join(f.root,'openai-tunnel-client.exe'),tunnel_id:'other-id',
    providers:{antigravity_root:f.root}});
  assert.equal(enabled(other.config.launcher_path),'0');
  assert.equal(f.manager.getConfiguration('other').providers.antigravity_root,f.root);
});

test('editing other providers preserves an explicit history choice and legacy launcher defaults',async t=>{
  const f=await channel(t);
  const read=()=>parseProfile(readFileSync(f.profile,'utf8')).env.UNION_ANTIGRAVITY_ENABLED;
  for (const value of ['0','1']){
    await f.manager.updateChannel('openai',{providers:{antigravity_enabled:value}});
    await f.manager.updateChannel('openai',{providers:{ego_browser_executable:process.execPath}});
    assert.equal(read(),value);
    assert.equal(f.store.getChannel('openai').config.providers.antigravity_enabled,value);
  }
  const prior=f.store.getChannel('openai');
  writeFileSync(f.profile,readFileSync(f.profile,'utf8').replace(/^\$env:UNION_ANTIGRAVITY_ENABLED.*\r?\n/m,''));
  f.store.upsertChannel({...prior,config:{...prior.config,providers:{}}});
  await f.manager.updateChannel('openai',{providers:{ego_browser_executable:process.execPath}});
  assert.equal(read(),undefined);
  const bad=readFileSync(f.profile,'utf8').replace(/^& /m,"$env:UNION_ANTIGRAVITY_ENABLED = 'false'\r\n& ");
  writeFileSync(f.profile,bad);
  await assert.rejects(f.manager.updateChannel('openai',{providers:{}}),{code:'INVALID_CONFIG'});
  assert.equal(readFileSync(f.profile,'utf8'),bad);
});

test('a provider edit retains quoted history settings, even with indentation',async t=>{
  const f=await channel(t);
  const standard=readFileSync(f.profile,'utf8');
  for(const line of ['$env:UNION_ANTIGRAVITY_ENABLED = "0"', '  $env:UNION_ANTIGRAVITY_ENABLED = \'0\'']){
    writeFileSync(f.profile,standard.replace(/^\$env:UNION_ANTIGRAVITY_ENABLED.*$/m,()=>line));
    assert.equal(f.manager.getConfiguration('openai').providers.antigravity_enabled,'0');
    await f.manager.updateChannel('openai',{providers:{ego_browser_executable:process.execPath}});
    const text=readFileSync(f.profile,'utf8');
    assert.equal(parseProfile(text).env.UNION_ANTIGRAVITY_ENABLED,'0');
    assert.equal(text.match(/UNION_ANTIGRAVITY_ENABLED/g)?.length,1);
  }
  writeFileSync(f.profile,standard.replace(/^& /m,'   & '));
  await f.manager.updateChannel('openai',{providers:{}});
  assert.equal(parseProfile(readFileSync(f.profile,'utf8')).env.UNION_ANTIGRAVITY_ENABLED,'0');
});

test('editing history preserves the effective indented provider and unrelated launcher entries',async t=>{
  const f=await channel(t);
  const home=path.join(f.root,"Codex's home");
  const settings=[
    '  $env:UNION_CODEX_DAEMON_HOME = \''+home.replaceAll("'","''")+'\'  ',
    '\t$env:UNION_CODEX_CALLER_THREAD_ID = \'previous\'',
    '\t$env:UNION_CODEX_CALLER_THREAD_ID = \'current\'',
    '  $env:UNION_CODEX_CUSTOM = \'user value\'',
  ].join('\r\n');
  const content=readFileSync(f.profile,'utf8').replace(/^& /m,()=>settings+'\r\n& ');
  writeFileSync(f.profile,content);
  const env=parseProfile(content).env;
  const {providers}=f.manager.getConfiguration('openai');
  assert.equal(providers.codex_daemon_home,home);
  assert.equal(providers.codex_caller_thread_id,'current');
  assert.equal(providers.codex_custom,undefined);
  await f.manager.updateChannel('openai',{providers:{...providers,antigravity_enabled:'1'}});
  const saved=readFileSync(f.profile,'utf8');
  assert.deepEqual(parseProfile(saved).env,{...env,UNION_ANTIGRAVITY_ENABLED:'1'});
  assert.equal(saved.match(/UNION_CODEX_DAEMON_HOME/g)?.length,1);
  assert.equal(saved.match(/UNION_CODEX_CALLER_THREAD_ID/g)?.length,1);
  const {codex_daemon_home,...remaining}=f.manager.getConfiguration('openai').providers;
  await f.manager.updateChannel('openai',{providers:remaining});
  const final=parseProfile(readFileSync(f.profile,'utf8')).env;
  assert.equal(final.UNION_CODEX_DAEMON_HOME,undefined);
  assert.equal(final.UNION_CODEX_CUSTOM,'user value');
});

test('an unrecognized launcher cannot silently drop a history switch during provider replacement',async t=>{
  const f=await channel(t);
  const broken=readFileSync(f.profile,'utf8').replace(/^& /m,'custom ');
  writeFileSync(f.profile,broken);
  await assert.rejects(f.manager.updateChannel('openai',{providers:{}}),{code:'INVALID_CONFIG'});
  assert.equal(readFileSync(f.profile,'utf8'),broken);
});

test('invalid and conflicting history switches require a deliberate replacement',async t=>{
  const f=await channel(t);
  const standard=readFileSync(f.profile,'utf8');
  for(const value of ['"false"','"0"\r\n$env:UNION_ANTIGRAVITY_ENABLED = "1"',"'1'\r\n  $env:UNION_ANTIGRAVITY_ENABLED = '0'"]){
    const bad=standard.replace(/(UNION_ANTIGRAVITY_ENABLED = )'0'/,(_,prefix)=>prefix+value);
    writeFileSync(f.profile,bad);
    const view=f.manager.getConfiguration('openai');
    assert.equal(view.history_choice_required,true);
    assert.equal(view.providers.antigravity_enabled,undefined);
    await assert.rejects(f.manager.updateChannel('openai',{providers:{ego_browser_executable:process.execPath}}),{code:'INVALID_CONFIG'});
    assert.equal(readFileSync(f.profile,'utf8'),bad);
    await f.manager.updateChannel('openai',{providers:{antigravity_enabled:'0'}});
    const actual=readFileSync(f.profile,'utf8');
    assert.equal(f.manager.getConfiguration('openai').history_choice_required,undefined);
    assert.equal(parseProfile(actual).env.UNION_ANTIGRAVITY_ENABLED,'0');
    assert.equal(actual.match(/UNION_ANTIGRAVITY_ENABLED/g)?.length,1);
  }
});

test('concurrent OpenAI changes cannot claim the same main binding before a secret write finishes',async t=>{
  const f=await channel(t);
  const create=slug=>f.manager.createChannel({kind:'stdio_openai_tunnel',name:slug,slug,
    openai_tunnel_executable:path.join(f.root,'openai-tunnel-client.exe'),tunnel_id:'next-id',openai_api_key:secret});
  const [first,second,third]=await Promise.allSettled([create('two'),create('three'),
    f.manager.updateChannel('openai',{tunnel_id:'next-id'})]);
  assert.equal(first.status,'fulfilled');
  for (const other of [second,third]) assert.equal(other.reason?.code,'TUNNEL_IN_USE');
  assert.equal(f.secrets.length,2);
  assert.equal(f.store.getChannel('three')==null,true);
  assert.equal(f.store.getChannel('openai').config.tunnel_id,tunnelId);
  const both=await Promise.allSettled(['openai','two'].map(id=>f.manager.updateChannel(id,{tunnel_id:'shared'})));
  assert.equal(both[0].status,'fulfilled');
  assert.equal(both[1].reason?.code,'TUNNEL_IN_USE');
  assert.equal(f.store.getChannel('two').config.tunnel_id,'next-id');
  assert.ok(readFileSync(first.value.channel.config.tunnel_config_path,'utf8').includes('next-id'));
});

function legacy(profile){
  return 'control_plane:\r\n  tunnel_id: "'+tunnelId+'"\r\nmcp:\r\n  command: '+
    JSON.stringify('"C:/Windows/powershell.exe" -NoProfile -File "'+profile+'"')+'\r\n';
}
function binding(text){
  const match=/^mcp:\r?\n  commands:\r?\n    - channel: main\r?\n      command: (".*")\r?$/m.exec(text);
  assert.ok(match,'Missing main stdio binding in mcp.commands');
  return JSON.parse(match[1]);
}

test('OpenAI channel registers a list of named commands and keeps credentials outside YAML',async t=>{
  const f=await channel(t);
  assert.deepEqual(f.service.arguments,['run','--config',f.config]);
  assert.equal(f.service.dpapi_env_var,'CONTROL_PLANE_API_KEY');
  assert.deepEqual(f.secrets,[secret]);
  assert.ok(!f.read().includes(secret));
  assert.match(f.read(),/^health:\r?\n  listen_addr: "127\.0\.0\.1:0"\r?$/m);
  const expected=[path.join(f.app,'node.exe'),path.join(f.app,'scripts','profile.mjs'),f.profile,path.join(f.app,'dist','server.js')];
  assert.equal(binding(f.read()),expected.map(arg=>JSON.stringify(arg.replaceAll('\\','/'))).join(' '));
  assert.equal(rewriteTunnel(f.read(),f.profile,f.app),f.read());
});

test('existing managed channels recover on start or restart without touching secrets or custom files',async t=>{
  const f=await channel(t);
  const play=action=>f.manager.controlChannelServices('openai',action);
  const old=f.read().replace(/  commands:\r?\n    - channel: main\r?\n      command:/,'  command:');
  writeFileSync(f.config,old);
  await play('stop');
  assert.equal(f.read(),old);
  await play('start');
  const current=f.read();
  binding(current);
  assert.match(current,/^health:\r?\n  listen_addr: "127\.0\.0\.1:0"\r?$/m);
  await play('restart');
  assert.equal(f.read(),current);
  const withoutHealth=current.replace(/^health:\r?\n  listen_addr: "127\.0\.0\.1:0"\r?\n/m,'');
  assert.notEqual(withoutHealth,current);
  writeFileSync(f.config,withoutHealth);
  await play('start');
  assert.equal(f.read(),current);
  writeFileSync(f.config,legacy(f.profile));
  await play('restart');
  assert.equal(binding(f.read()),binding(current));
  assert.match(f.read(),/^health:\r?\n  listen_addr: "127\.0\.0\.1:0"\r?$/m);
  assert.ok(f.read().includes(tunnelId));
  assert.deepEqual(f.secrets,[secret]);
  assert.deepEqual(f.calls,['stop','start','restart','start','restart']);
  const customHealth=current.replace('"127.0.0.1:0"','"127.0.0.1:18080"');
  for (const custom of [old+'# custom\n',legacy(f.profile+'.other'),old.replace(tunnelId,'another-id'),customHealth]){
    writeFileSync(f.config,custom);
    await play('start');
    assert.equal(f.read(),custom);
  }
});

test('changing a managed tunnel ID repairs the legacy binding and refuses extra YAML records',async t=>{
  const f=await channel(t);
  writeFileSync(f.config,legacy(f.profile));
  const next='tunnel_'+'b'.repeat(32);
  await f.manager.updateChannel('openai',{tunnel_id:next});
  binding(f.read());
  assert.ok(f.read().includes(next));
  const before=f.read();
  await assert.rejects(f.manager.updateChannel('openai',{tunnel_id:next+'\nmcp:\n  command: unsafe'}));
  assert.equal(f.read(),before);
});

test('Tunnel Client launches the portable stdio command from a Windows directory with spaces',{skip:!process.env.UNION_TEST_TUNNEL && !(process.platform==='win32' && process.env.GITHUB_ACTIONS==='true')},async t=>{
  const {root,app,profile,config}=await channel(t);
  copyFileSync(process.execPath,path.join(app,'node.exe'));
  copyFileSync('scripts/profile.mjs',path.join(app,'scripts/profile.mjs'));
  writeFileSync(path.join(app,'dist/server.js'),"process.stdin.on('data',d=>{for(const l of d.toString().trim().split('\\n')){const q=JSON.parse(l);if(q.id!=null)console.log(JSON.stringify({jsonrpc:'2.0',id:q.id,result:q.method==='initialize'?{protocolVersion:q.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}:{tools:[]}}))}})");
  const url=path.join(root,'ready.json');
  const exe=process.env.UNION_TEST_TUNNEL??await (await import('../dist/dashboard-tunnels.js')).installTunnel(root,'openai');
  const env={...process.env,USERPROFILE:root,HOME:root};
  for(const key of ['CONTROL_PLANE_API_KEY','OPENAI_API_KEY','TUNNEL_ID','TUNNEL_TOKEN'])delete env[key];
  const options={cwd:root,windowsHide:true,env};
  for(const [name,yaml] of [['fresh',readFileSync(config,'utf8')],['updated',rewriteTunnel(legacy(profile),profile,app)]]){
    writeFileSync(config,yaml);
    const p=spawnSync(exe,['profiles','add',name,'--from-file',config,'--profile-dir',path.join(root,'profiles')],
      {...options,timeout:10000,encoding:'utf8'});
    assert.equal(p.status,0,p.stderr||p.stdout);
  }
  const child=spawn(exe,['dev','proxy','--backend','go','--url-file',url,'--readiness-timeout','6s','--profile-file',config],options);
  let log='';
  for(const pipe of [child.stdout,child.stderr])pipe.on('data',d=>log+=d);
  try{
    for(let i=0;i<100 && child.exitCode===null&&!existsSync(url);i++)await delay(100);
    assert.ok(existsSync(url),log.slice(-1300));
  }finally{
    if(child.exitCode===null){const done=once(child,'exit');child.kill();await done;}
    await delay(500);
  }
});
