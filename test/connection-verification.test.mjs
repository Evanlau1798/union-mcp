import test from 'node:test';
import { createServer as listen } from 'node:net';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { writeAuthFile } from '../dist/dashboard-auth.js';
import { serveDashboard } from '../dist/dashboard-server.js';
import { HostObserver } from '../dist/host-observer.js';
import { createHost, createServer } from '../dist/server-runtime.js';

const verify = (code) => ({ action:'verify', code });
async function fixture(t) {
  let clock=Date.now();
  const now=()=>clock;
  const root=await mkdtemp(path.join(tmpdir(),'Union verify '));
  const dbPath=path.join(root,'telemetry.sqlite'), authPath=path.join(root,'auth.json');
  const creds={username:'tester',password:'Only-a-fixture-2026!'};
  writeAuthFile(authPath,creds.username,creds.password);
  const dash=await serveDashboard({port:0,repoRoot:root,artifactsRoot:root,authPath,dbPath,now,
    autostartPath:path.join(root,'startup.json'),managedServicesPath:path.join(root,'managed.json'),
    staticDir:root,services:{async listStatuses(){return [];}}});
  const hosts=[],finalizers=[];
  t.after(async()=>{
    for(const host of hosts)await host.shutdown();
    for(const close of finalizers)close();
    await dash.close();
    await rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:100});
  });
  const create=(channelId,bot)=>{
    const host=createHost({stateDirectory:path.join(root,crypto.randomUUID())},bot);
    const observer=new HostObserver(host,{dbPath,transport:'stdio',channelId,now,pollIntervalMs:0});
    host.setObserver(observer);
    observer.start();
    hosts.push(host);
    return host;
  };
  const login=async()=>{
    const headers={'content-type':'application/json',origin:dash.url};
    const res=await fetch(dash.url+'/api/auth/login',{headers,method:'POST',body:JSON.stringify(creds)});
    assert.equal(res.status,200);
    const cookie=res.headers.get('set-cookie').split(';')[0], csrf=(await res.json()).csrf_token;
    return async(body,{status=200,token=csrf,path='/api/connection-check',session=cookie}={})=>{
      const response=await fetch(dash.url+path,{method:body===undefined?'GET':'POST',body:JSON.stringify(body),
        headers:{...headers,cookie:session,'x-union-csrf':token}});
      const data=await response.json();
      assert.equal(response.status,status,JSON.stringify(data));
      return data;
    };
  };
  const post=await login();
  const start=(platform='chatgpt')=>post({action:'start',channel_id:'alpha',platform});
  const status=({id})=>post({action:'status',id});
  return {root,finalizers,create,post,start,status,login,store:dash.store,advance:(ms)=>{clock+=ms;}};
}

test('a fresh challenge needs a real context verification from the correct service, not any session or preview',async t=>{
  const {create,post,start,status,login,store}=await fixture(t);
  const host=create('alpha'),wrong=create('other');
  const setup={action:'start',platform:'chatgpt',channel_id:'alpha'};
  await post(setup,{session:'',status:401});
  await post(setup,{token:'x',status:403});
  const attempt=await start();
  assert.match(attempt.code,/^[A-Z2-9]{3}-[A-Z2-9]{2}$/);
  assert.equal((await status(attempt)).state,'pending');
  const other=await login();
  await other({action:'status',id:attempt.id},{status:404});
  await assert.rejects(wrong.call('context',verify(attempt.code)));
  await assert.rejects(host.call('context',verify(attempt.code==='AAA-AA'?'BBB-BB':'AAA-AA')));
  await assert.rejects(host.call('context',{...verify(attempt.code),cwd:process.cwd()}));
  assert.equal((await status(attempt)).state,'pending');

  const [left,right]=InMemoryTransport.createLinkedPair();
  const server=createServer(host), client=new Client({name:'setup-test',version:'1'});
  try {
    await server.connect(right);
    await client.connect(left);
    const res=await client.callTool({name:'context',arguments:verify(attempt.code)});
    assert.deepEqual(res.structuredContent,{verified:true,code:attempt.code});
    const receipt=await status(attempt);
    assert.equal(receipt.state,'verified');
    assert.ok(receipt.verified_at>=attempt.expires_at-300000);
    assert.equal(receipt.channel_id,'alpha');
    const row=store.getRequest(receipt.request_id);
    assert.equal(row.status,'completed');
    assert.equal(row.action,'verify');
    assert.equal(host.inspectRuntimeSnapshot().contexts.length,0);
    await assert.rejects(host.call('context',verify(attempt.code)));
    assert.equal((await status(attempt)).request_id,receipt.request_id);
    assert.ok(!JSON.stringify(store.listRequests()).includes(attempt.code));
  } finally {await client.close();await server.close();}
});

test('replacement, cancellation, expiration, logout, edits, pause and freeze invalidate outstanding codes',async t=>{
  const {create,post,start,status,advance,store}=await fixture(t);
  const host=create('alpha');
  const reject=async({code})=>assert.rejects(host.call('context',verify(code)));
  const old=await start();
  const next=await start('muse');
  await reject(old);
  assert.equal((await status(next)).state,'pending');
  await post({action:'cancel',id:next.id});
  await reject(next);
  const stale=await start();
  advance(300001);
  assert.equal((await status(stale)).state,'expired');
  await reject(stale);
  const changed=await start();
  store.upsertChannel({...store.getChannel('alpha'),config:{public_url:'https://test.example'}});
  await reject(changed);
  const paused=await start();
  store.setChannelPaused('alpha',true);
  await reject(paused);
  store.setChannelPaused('alpha',false);
  await reject(paused);
  const frozen=await start();
  store.setGlobalFreeze(true);
  store.setGlobalFreeze(false);
  await reject(frozen);
  const beforeLogout=await start();
  await post({},{path:'/api/auth/logout'});
  await reject(beforeLogout);
});

test('paired traffic never completes an ordinary challenge, even on the same backend',async t=>{
  const {create,start,status}=await fixture(t);
  const host=create('alpha');
  const paired=create('alpha',{id:'bot',actor:'muse',generation:1,guard:()=>true});
  const attempt=await start();
  await assert.rejects(paired.call('context',verify(attempt.code)));
  assert.equal((await status(attempt)).state,'pending');
  assert.equal((await host.call('context',verify(attempt.code))).verified,true);
});

test('an old tool schema can pass the exact compatibility command without starting a workspace or logging the code', async t=>{
  const {create,start,status,store}=await fixture(t);
  const host=create('alpha');
  const check=await start();
  const reply=await host.call('context',{action:'open',task:'Union MCP verify '+check.code,cwd:'.'});
  assert.deepEqual(reply,{verified:true,code:check.code});
  assert.equal((await status(check)).state,'verified');
  assert.ok(!JSON.stringify(store.listRequests()).includes(check.code));
  assert.equal(host.inspectRuntimeSnapshot().contexts.length,0);
});

test('a paired code only applies to the confirmed origin and generation, and is discarded on recovery',async t=>{
  const {root,finalizers,create,post,status,store}=await fixture(t);
  const {WorkStore}=await import('../dist/work-store.js');
  const {botRequest,changeConnection,connections}=await import('../dist/work-connections.js');
  const work=new WorkStore(path.join(root,'work.sqlite'));
  finalizers.push(()=>work.close());
  const {db}=work;
  const {agent_id}=await work.call('user',{operation_id:crypto.randomUUID(),action:'pair',name:'Tester'});
  const origin='https://app.example.org';
  const start=()=>post({action:'start',agent_id,channel_id:'alpha',platform:'muse'});
  store.upsertChannel({channel_id:'alpha',kind:'http_cloudflare',managed:true,name:'Primary',config:{public_url:origin}});
  await post({action:'start',channel_id:'alpha',agent_id,platform:'muse'},{status:403});
  const {pairInbox}=await import('./work-event-fixture.mjs');
  const {url,id}=pairInbox(db,agent_id,origin,'first','owner');
  const attempt=await start();
  const current=create('alpha',{id,actor:agent_id,generation:0,guard:()=>true});
  const other=create('alpha',{id,actor:agent_id,generation:1,guard:()=>true});
  await assert.rejects(other.call('context',verify(attempt.code)));
  await assert.rejects(create('alpha').call('context',verify(attempt.code)));
  assert.equal((await current.call('context',verify(attempt.code))).verified,true);
  assert.equal((await status(attempt)).state,'verified');
  botRequest(db,id,origin,'second','owner');
  const [{recovery}]=connections(db);
  assert.ok(changeConnection(db,origin,{action:'recover',agent_id,url,request_id:recovery.id}));
  await post({action:'status',id:attempt.id},{status:404});
});

test('only a verified first setup can offer browser integration, once per installation',async t=>{
  const {create,post,start,status,login}=await fixture(t);
  assert.equal((await post({action:'begin'})).initial,true);
  const host=create('alpha');
  const check=await start();
  assert.equal((await post({action:'finish',id:check.id})).initial,false);
  await host.call('context',verify(check.code));
  assert.equal((await status(check)).state,'verified');
  const finish=()=>post({action:'finish',id:check.id});
  const outcomes=await Promise.all([finish(),finish()]);
  assert.deepEqual(outcomes.map(x=>x.initial).sort(),[false,true]);
  const again=await login();
  assert.equal((await again({action:'begin'})).initial,false);
});

test('an existing installation never gets an initial setup offer and too many incorrect codes lock this challenge',async t=>{
  const {create,post,start,status,store}=await fixture(t);
  const host=create('alpha');
  store.upsertChannel({...store.getChannel('alpha'),managed:true});
  assert.equal((await post({action:'begin'})).initial,false);
  const check=await start();
  for(let i=0;i<8;i++)await assert.rejects(host.call('context',verify(check.code==='AAA-AA'?'BBB-BB':'AAA-AA')));
  await assert.rejects(host.call('context',verify(check.code)));
  assert.equal((await status(check)).state,'locked');
  const fresh=await start();
  await host.call('context',verify(fresh.code));
  const completed=await post({action:'finish',id:fresh.id});
  assert.equal(completed.initial,false);
  assert.equal(completed.browser_eligible,true);
});

test('only a deliberate desktop lookup returns supported app names, never paths or a fabricated client',async t=>{
  const {post,root}=await fixture(t);
  const before={USERPROFILE:process.env.USERPROFILE,LOCALAPPDATA:process.env.LOCALAPPDATA,
    ProgramFiles:process.env.ProgramFiles,PATH:process.env.PATH};
  t.after(()=>{for(const [k,v] of Object.entries(before)){
    if(v===undefined)delete process.env[k];else process.env[k]=v;
  }});
  Object.assign(process.env,{USERPROFILE:root,LOCALAPPDATA:root,ProgramFiles:root,PATH:''});
  const {mkdir,writeFile}=await import('node:fs/promises');
  await post({action:'desktop'},{token:'bad',status:403});
  assert.deepEqual(await post({action:'desktop'}),{apps:[]});
  const bin=path.join(root,'Programs','cursor');
  await mkdir(bin,{recursive:true});
  await writeFile(path.join(bin,'Cursor.exe'),'do not invoke');
  assert.deepEqual(await post({action:'desktop'}),{apps:['Cursor']});
});

test('simultaneous signed-in devices cannot discard each other’s connection checks',async t=>{
  const {create,login,start,status}=await fixture(t);
  const host=create('alpha');
  const one=await start();
  const other=await login();
  const two=await other({action:'start',channel_id:'alpha',platform:'grok'});
  assert.notEqual(one.id,two.id);
  await host.call('context',verify(one.code));
  assert.equal((await status(one)).state,'verified');
  assert.equal((await other({action:'status',id:two.id})).state,'pending');
  await host.call('context',verify(two.code));
  assert.equal((await other({action:'status',id:two.id})).state,'verified');
});

test('diagnostics accepts only managed channel IDs and never treats an unsigned MCP response as protected',async t=>{
  const {post,store,create}=await fixture(t);
  const dns=(await import('node:dns/promises')).default;
  const https=(await import('node:https')).default;
  const {EventEmitter}=await import('node:events');
  const {Readable}=await import('node:stream');
  const addresses=[{address:'203.0.113.5',family:4}];
  const lookup=t.mock.method(dns,'lookup',async()=>addresses);
  const diagnose={action:'diagnose',channel_id:'remote'};
  await post(diagnose,{status:404});
  await post({...diagnose,url:'https://user-input.example'},{status:400});
  create('remote');
  store.upsertChannel({...store.getChannel('remote'),kind:'stdio_local'}); // independent of the parent process channel
  await post(diagnose,{status:400}); // managed stdio has no HTTP origin
  store.upsertChannel({...store.getChannel('remote'),managed:false});
  await post(diagnose,{status:404});
  assert.equal(lookup.mock.callCount(),0);
  const {channel}=await post({kind:'http_cloudflare',slug:'secure',name:'Secure',autostart:false,
    port:49178,public_url:'https://secure.example.net',audience:'test',
    issuer:'https://test.cloudflareaccess.com',allowed_email:'test@example.net'},{path:'/api/channels',status:201});
  diagnose.channel_id=channel.channel_id;
  let status=401;
  const httpsRequest=t.mock.method(https,'request',(options,listener)=>{
    assert.equal(options.path,'/mcp');
    assert.equal(options.servername,'secure.example.net');
    assert.equal(options.hostname,'1.1.1.1');
    assert.equal(options.rejectUnauthorized,true);
    assert.ok(options.signal);
    assert.ok(!options.headers.Authorization&&!options.headers.Cookie);
    const req=new EventEmitter();
    req.end=body=>{
      const rpc=JSON.parse(body);
      assert.equal(rpc.method,'tools/list');
      const response=Readable.from([Buffer.from(JSON.stringify({jsonrpc:'2.0',id:rpc.id,result:{tools:[{name:'context'}]}}))]);
      response.headers={'content-type':'application/json',location:'https://redirect.example','www-authenticate':'Bearer resource_metadata="https://secure.example.net/.well-known/oauth-protected-resource/mcp"'};
      response.statusCode=status;
      listener(response);
    };
    return req;
  });
  assert.deepEqual(await post(diagnose),{access:'unavailable'});
  assert.equal(httpsRequest.mock.callCount(),0);
  addresses[0].address='1.1.1.1';
  assert.deepEqual(await post(diagnose),{access:'protected'});
  status=302;
  assert.deepEqual(await post(diagnose),{access:'redirect'});
  assert.equal(httpsRequest.mock.callCount(),2);
  status=200;
  assert.deepEqual(await post(diagnose),{access:'exposed'});
  assert.equal(store.getChannel('secure').paused,true);
});

test('profile check rejects changed command or unverified executables without executing them',async t=>{
  const {post,root,store}=await fixture(t);
  const {writeFile,readFile}=await import('node:fs/promises');
  const executable=path.join(root,'openai-tunnel-client.exe');
  await writeFile(executable,'not the real client');
  const {channel}=await post({kind:'stdio_openai_tunnel',name:'Local',slug:'local',autostart:false,
    tunnel_id:'tunnel_'+'x'.repeat(32),openai_tunnel_executable:executable},{path:'/api/channels',status:201});
  const file=store.getChannel(channel.channel_id).config.tunnel_config_path;
  const profile=await readFile(file,'utf8');
  const req={action:'diagnose',channel_id:channel.channel_id};
  assert.deepEqual(await post(req),{profile:'unchecked'});
  await writeFile(file,profile.replace('  commands:\r\n    - channel: main\r\n      command:', '  command:'));
  assert.deepEqual(await post(req),{profile:'legacy'});
  await writeFile(file,profile.replace('health:\r\n  listen_addr: "127.0.0.1:0"\r\n', ''));
  assert.deepEqual(await post(req),{profile:'legacy'});
  await writeFile(file,profile.replace('"127.0.0.1:0"', '"127.0.0.1:18080"'));
  assert.deepEqual(await post(req),{profile:'changed'});
  await writeFile(file,profile+'extra: unsupported\n');
  assert.deepEqual(await post(req),{profile:'changed'});
  assert.ok((await readFile(file,'utf8')).includes('unsupported'));
});

test('a compatibility test cannot smuggle an inbox read and failure to record completion never reports success',async t=>{
  const {post,create,start,advance,status}=await fixture(t);
  const host=create('alpha');
  const code=await start();
  await assert.rejects(host.call('context',{action:'open',cwd:'.',task:'Union MCP verify '+code.code,inbox_after:0}));
  assert.equal((await status(code)).state,'pending');
  t.mock.method(HostObserver.prototype,'endCall',()=>{});
  await assert.rejects(host.call('context',verify(code.code)),{code:'VERIFICATION_UNAVAILABLE'});
  advance(5100);
  assert.equal((await post({action:'status',id:code.id})).state,'unavailable');
});

test('browser setup changes only a verified channel on explicit local consent and never drops its providers',async t=>{
  const {post,create,start,store,root,login,advance}=await fixture(t);
  await post({action:'begin'});
  const before=process.env.UNION_EGO_BROWSER_EXECUTABLE;
  t.after(()=>{
    if(before===undefined)delete process.env.UNION_EGO_BROWSER_EXECUTABLE;
    else process.env.UNION_EGO_BROWSER_EXECUTABLE=before;
  });
  const {writeFile}=await import('node:fs/promises');
  const exe=path.join(root,'ego-browser.exe');
  process.env.UNION_EGO_BROWSER_EXECUTABLE=exe;
  const local={kind:'stdio_local',name:'Alpha',providers:{antigravity_enabled:'0'}};
  await post(local,{path:'/api/channels',status:201});
  await post({...local,name:'Beta'},{path:'/api/channels',status:201});
  const host=create('alpha');
  const test=await start('desktop');
  const action={action:'browser',id:test.id,channel_id:'alpha'};
  await post(action,{status:403});
  await host.call('context',verify(test.code));
  await post({action:'finish',id:test.id});
  assert.equal(store.getChannel('alpha').config.providers.ego_browser_executable,undefined);
  await writeFile(exe,'never executed');
  await post(action,{token:'bad',status:403});
  await post({...action,channel_id:'beta'},{status:403});
  const second=await login();
  await second(action,{status:403});
  advance(12*60000);
  await second({action:'start',channel_id:'beta',platform:'desktop'});
  assert.deepEqual(await post(action),{state:'saved',restart:false});
  assert.deepEqual(store.getChannel('alpha').config.providers,{antigravity_enabled:'0',ego_browser_executable:exe});
  assert.deepEqual(store.getChannel('beta').config.providers,{antigravity_enabled:'0'});
  await post(action,{status:403});
});

test('setup restart refuses a running task and never applies to another channel',async t=>{
  const {post,create,store}=await fixture(t);
  const host=create('alpha');
  const prior=store.getChannel('alpha');
  const restart={action:'restart',channel_id:'alpha',created_at:prior.created_at};
  await post({...restart,created_at:prior.created_at-1},{status:409});
  const item=await host.call('context',{action:'open',task:'hold',cwd:process.cwd()});
  assert.ok(item.context_id);
  host.observer.syncSnapshot();
  await post(restart,{status:409});
});

test('the channel remembers only real ordinary checks across dialogs and clears proof when the route changes',async t=>{
  const {create,post,start,status,store}=await fixture(t);
  await post({kind:'http_cloudflare',name:'Alpha',port:29396,autostart:false,issuer:'https://lab.cloudflareaccess.com',
    public_url:'https://lab.example.com',audience:'test',allowed_email:'test@example.com'},{path:'/api/channels',status:201});
  const host=create('alpha');
  const test=await start('muse');
  assert.deepEqual(store.checks.history().get('alpha')??[],[]);
  await host.call('context',verify(test.code));
  const receipt=await status(test);
  await post({action:'cancel',id:test.id});
  const pending=await start('grok');
  assert.equal((await status(pending)).state,'pending');
  assert.deepEqual(store.checks.history().get('alpha')??[],[{platform:'muse',verified_at:receipt.verified_at}]);
  assert.deepEqual((await post(undefined,{path:'/api/channels'})).channels[0].setup_checks,store.checks.history().get('alpha')??[]);
  assert.deepEqual(store.checks.history().get('other')??[],[]);
  store.upsertChannel({...store.getChannel('alpha'),config:{port:42157}});
  assert.deepEqual(store.checks.history().get('alpha')??[],[]);
});

test('later tests can never re-use the first wizard’s browser opt-in',async t=>{
  const {create,start,post,root}=await fixture(t);
  await post({action:'begin'});
  await post({kind:'stdio_local',name:'Alpha',providers:{antigravity_enabled:'0'}},{path:'/api/channels',status:201});
  const host=create('alpha');
  for(const initial of [true,false]){
    const {id,code}=await start('desktop');
    await host.call('context',verify(code));
    assert.equal((await post({action:'finish',id})).initial,initial);
    if(!initial){
      const prev=process.env.UNION_EGO_BROWSER_EXECUTABLE;
      t.after(()=>{if(prev===undefined)delete process.env.UNION_EGO_BROWSER_EXECUTABLE;
        else process.env.UNION_EGO_BROWSER_EXECUTABLE=prev;});
      const exe=path.join(root,'ego-browser.exe');
      await (await import('node:fs/promises')).writeFile(exe,'identity fixture');
      process.env.UNION_EGO_BROWSER_EXECUTABLE=exe;
      await post({action:'browser',channel_id:'alpha',id},{status:403});
      await post({action:'browser',channel_id:'alpha',id,expected_path:exe+'.other'},{status:409});
      assert.equal((await post({action:'browser',channel_id:'alpha',id,expected_path:exe})).state,'saved');
      await post({action:'browser',channel_id:'alpha',id,expected_path:exe},{status:403});
    }
  }
});

test('a new tunnel never offers an occupied loopback endpoint and rechecks before saving', async t=>{
  const {post,store}=await fixture(t);
  const busy=listen(socket=>socket.destroy());
  await new Promise((resolve,reject)=>busy.once('error',reject).listen(0,'127.0.0.1',resolve));
  t.after(()=>busy.close());
  const port=busy.address().port;
  const auto={action:'port',mode:'external'};
  await post({...auto,port},{status:409});
  await post({...auto,port:1023},{status:400});
  await post(auto,{token:'none',status:403});
  const picked=(await post(auto)).port;
  assert.ok(picked>1023 && picked!==port && picked!==28330);
  assert.equal((await post({...auto,port:picked})).port,picked);
  const result=await post({kind:'http_cloudflare',name:'Busy',port,issuer:'https://test.cloudflareaccess.com',
    public_url:'https://test.example.net',audience:'local',allowed_email:'mcp@example.net'},
    {path:'/api/channels',status:409});
  assert.equal(result.code,'PORT_CONFLICT');
  assert.equal(store.listChannels().length,0);
});

test('the local tunnel cue identifies only this computer and private IPv4 interfaces on explicit request', async t=>{
  const {post}=await fixture(t);
  const body={action:'computer'};
  await post(body,{token:'wrong',status:403});
  const reply=await post(body);
  assert.deepEqual(Object.keys(reply).sort(),['addresses','name']);
  assert.equal(reply.name,(await import('node:os')).hostname());
  assert.equal(new Set(reply.addresses).size,reply.addresses.length);
  assert.ok(reply.addresses.every(ip=>/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip)));
  const {serveConnectionCheck}=await import('../dist/dashboard-check.js');
  const {Readable}=await import('node:stream');
  const req=Readable.from([Buffer.from(JSON.stringify(body))]);
  let status;
  await serveConnectionCheck(req,{writeHead:code=>{status=code},end:()=>{}},{isActive:()=>true},{},{},{},null,null,false);
  assert.equal(status,403);
});

test('repeated failures on one check never lock out another dashboard on the same channel', async t=>{
  const {create,start,status,login}=await fixture(t);
  const host=create('alpha');
  const other=await login();
  const first=await start();
  const second=await other({action:'start',channel_id:'alpha',platform:'chatgpt'});
  const typo=first.code.slice(0,-1)+(first.code.endsWith('A')?'B':'A');
  assert.notEqual(typo,second.code);
  for(let n=0;n<8;n++)await assert.rejects(host.call('context',verify(typo)));
  assert.equal((await status(first)).state,'locked');
  assert.equal((await other({action:'status',id:second.id})).state,'pending');
  for(let n=0;n<8;n++)await assert.rejects(host.call('context',verify(first.code)));
  await host.call('context',verify(second.code));
  assert.equal((await other({action:'status',id:second.id})).state,'verified');
});

test('completed checks allow time for first browser installation without prolonging code validity',async t=>{
  const {create,start,status,post,advance}=await fixture(t);
  await post({action:'begin'});
  const host=create('alpha');
  const check=await start();
  advance(299000);
  await host.call('context',verify(check.code));
  advance(2000);
  assert.equal((await status(check)).state,'verified');
  assert.equal((await post({action:'finish',id:check.id})).initial,true);
  await assert.rejects(host.call('context',verify(check.code)));
  advance(12*60000);
  create('beta');
  await post({action:'start',platform:'desktop',channel_id:'beta'});
  assert.equal((await status(check)).state,'verified');
  assert.equal((await post({action:'finish',id:check.id})).initial,false);
});

test('the optional browser setup grant expires even while its login remains active',async t=>{
  const {create,start,post,advance,root}=await fixture(t);
  await post({action:'begin'});
  await post({kind:'stdio_local',name:'Alpha'},{path:'/api/channels',status:201});
  const host=create('alpha');
  const {id,code}=await start('desktop');
  await host.call('context',verify(code));
  assert.equal((await post({action:'finish',id})).initial,true);
  const before=process.env.UNION_EGO_BROWSER_EXECUTABLE;
  t.after(()=>{
    if(before===undefined)delete process.env.UNION_EGO_BROWSER_EXECUTABLE;
    else process.env.UNION_EGO_BROWSER_EXECUTABLE=before;
  });
  const file=process.env.UNION_EGO_BROWSER_EXECUTABLE=path.join(root,'ego-browser.exe');
  await (await import('node:fs/promises')).writeFile(file,'identity fixture');
  advance(31*60000);
  await post({action:'browser',channel_id:'alpha',id},{status:403});
});
