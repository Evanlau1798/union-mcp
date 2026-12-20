import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync,copyFileSync,mkdirSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {rewriteTunnel} from '../scripts/portable-update.mjs';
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
  await play('restart');
  assert.equal(f.read(),current);
  writeFileSync(f.config,legacy(f.profile));
  await play('restart');
  assert.equal(binding(f.read()),binding(current));
  assert.ok(f.read().includes(tunnelId));
  assert.deepEqual(f.secrets,[secret]);
  assert.deepEqual(f.calls,['stop','start','restart','restart']);
  for (const custom of [old+'# custom\n',legacy(f.profile+'.other'),old.replace(tunnelId,'another-id')]){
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
