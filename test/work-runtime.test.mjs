import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import * as runtime from '../dist/work-codex.js';
import { openCodex } from '../dist/work-codex-rpc.js';
import { serveWork } from '../dist/dashboard-work.js';
import { WorkDispatch } from '../dist/work-dispatch.js';
import { WorkStore } from '../dist/work-store.js';
import { changeProject } from '../dist/work-projects.js';
function fixture(t, {account, cold=false, empty=false, cwd=realpathSync('.')}={}) {
  const task = { id:'task', title:'inspect', cwd, thread_id:null, stream:true };
  const thread = { id:randomUUID(), cwd, status:{type:'idle'} };
  const turn = { id:randomUUID(), status:'inProgress' };
  const env = process.env;
  process.env = { ...env, CODEX_HOME:cwd, UNION_CODEX_DAEMON_EXECUTABLE:process.execPath };
  delete process.env.UNION_MCP_WORK_ROOT;
  const client = new runtime.WorkCodex();
  const calls = [], events = [];
  const overrides = {};
  const model = {model:'example',isDefault:true,hidden:false,defaultReasoningEffort:'high',
    supportedReasoningEfforts:[{reasoningEffort:'high'}]};
  let child;
  const send = frame => child.stdout.write(JSON.stringify(frame)+'\n');
  const emit = (method, params, id) => send({ id,method,params:{threadId:thread.id,turnId:turn.id,...params} });
  const mock = t.mock.method(childProcess,'spawn',(_,args)=>{
    child = Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),exitCode:null,signalCode:null});
    const current = child;
    current.stdin.once('end',()=>current.emit('close',0));
    createInterface({input:current.stdin}).on('line',line=>{
      const call=JSON.parse(line);
      calls.push(call);
      const {id,method,params}=call;
      if (id===undefined || !method) return;
      const session = {thread,cwd,model:model.model,approvalPolicy:params.approvalPolicy,approvalsReviewer:params.approvalsReviewer,
        sandbox:{type:'readOnly',networkAccess:false},...overrides};
      const preload=cold&&(!args.includes('features.plugins=false')||!args.includes('features.apps=false'));
      const result = {
        initialize:{userAgent:'codex',codexHome:cwd}, 'config/read':{config:{}},'mcpServerStatus/list':{data:preload?[{runtimeStatus:'connected'}]:overrides.servers??[{runtimeStatus:'ready'}],nextCursor:null},
        'thread/start':session, 'thread/resume':session, 'thread/read':{thread:session.thread},
        'thread/settings/update':{}, 'turn/start':{turn}, 'turn/interrupt':{},
        'account/read':account,
        'model/list':params.cursor ? {data:empty?[]:[model],nextCursor:null} : {data:[{...model,hidden:true}],nextCursor:'next'}
      }[method];
      send({id,result});
    });
    return current;
  });
  syncBuiltinESMExports();
  t.after(async()=>{
    await client.close();
    process.env=env;
    mock.mock.restore();
    syncBuiltinESMExports();
  });
  const ask = (n,params={})=>emit('item/commandExecution/requestApproval',{itemId:'item'+n,command:'pwd',cwd,...params},n);
  const response = id=>calls.find(c=>c.id===id && !c.method)?.result.decision;
  return {client,task,thread,turn,events,calls,overrides,emit,ask,response,start:()=>client.start(task,e=>events.push(e))};
}

for(const manual of [false,true])test('private first-turn session title, manual rename: '+manual,async t=>{
  const cwd=realpathSync('test');
  const {calls,thread,turn,overrides,emit}=fixture(t,{cwd,cold:true});
  Object.assign(overrides,{servers:[],thread:{...thread,environments:[]}});
  const store=new WorkStore(':memory:');
  const dispatch=new WorkDispatch(store);
  t.after(async()=>{await dispatch.close();store.close()});
  assert.ok(changeProject(store.db,{action:'register',root:cwd,password:''}));
  const call=(action,data={},actor='user')=>store.call(actor,{action,operation_id:randomUUID(),...data});
  const {agent_id}=await call('pair',{name:'Reviewer'});
  const {room_id}=await call('room',{name:'Group',members:[agent_id]});
  const title='private request';
  const {session_id}=await call('develop',{room_id,cwd,title,public_title:'Review'});
  dispatch.poll();
  await tick();
  const turns=calls.filter(c=>c.method==='turn/start');
  assert.equal(turns.length,1);
  assert.equal(turns[0].params.input[0].text,title);
  if(manual){
    await call('session_edit',{session_id,name:'Custom'});
    await call('session_edit',{session_id,name:title});
  }else await call('session_edit',{session_id,pinned:true});
  const item={id:'a',type:'agentMessage',phase:'commentary'};
  const line='[session-title] 修復登入錯誤';
  emit('item/started',{item});
  for(const delta of ['[session-', 'title] 修復登入錯誤'])emit('item/agentMessage/delta',{itemId:item.id,delta});
  const pending=await call('snapshot');
  assert.equal(pending.sessions[0].name,title);
  assert.ok(!pending.messages.some(m=>m.kind==='commentary'));
  emit('item/completed',{item:{...item,text:line+'\nChecking files.'}});
  emit('item/completed',{item:{...item,id:'b',text:'[session-title] late'}});
  emit('turn/completed',{turn:{...turn,status:'completed'}});
  const snap=await call('snapshot');
  assert.equal(snap.sessions[0].name,manual?title:'修復登入錯誤');
  assert.deepEqual(snap.messages.filter(m=>m.kind==='commentary').map(m=>m.text),['Checking files.']);
  assert.equal(snap.tasks[0].title,title);
  assert.doesNotMatch(JSON.stringify(snap),/session-title/);
  const group=await call('snapshot',{},agent_id);
  assert.deepEqual(group.messages.map(m=>m.text),['Review']);
  assert.doesNotMatch(JSON.stringify(group),/private|修復|session-title/);
  assert.match(JSON.stringify(turns[0].params.input),/session-title/);
});

test('session metadata cannot bypass redaction or break ordinary replies on a failed rename',async t=>{
  const {task,start,emit,events,turn}=fixture(t);
  const names=[];
  task.onTitle=name=>{names.push(name);throw Error('write failed')};
  await start();
  const reply=(text,phase='commentary')=>emit('item/completed',{item:{type:'agentMessage',phase,text:'[session-title] '+text}});
  reply('hidden','analysis');
  reply('password="secret\nprivate suffix"');
  assert.doesNotMatch(JSON.stringify(events),/private suffix|secret|hidden/);
  reply('Short name\nVisible progress');
  emit('turn/completed',{turn:{...turn,status:'completed'}});
  assert.deepEqual(names,['Short name']);
  assert.equal(events.at(-2).text,'Visible progress');
  assert.equal(events.at(-1).status,'completed');
});

test('only known public items stream, with stable snapshots and no split tokens or raw tool output',async t=>{
  const {start,events,emit}=fixture(t);
  await start();
  const begin=(id,phase)=>emit('item/started',{item:{type:'agentMessage',id,phase,text:''}});
  const delta=(itemId,delta)=>emit('item/agentMessage/delta',{itemId,delta});
  begin('hidden','analysis');
  begin('partial','commentary');
  delta('partial','Checking settings: password="hidden private phrase ');
  delta('hidden','private data ');
  delta('unbound','private data ');
  begin('shown','commentary');
  emit('item/agentMessage/delta',{turnId:'stale',itemId:'shown',delta:'private data '});
  delta('shown','Checking the build. uwake_'+'e'.repeat(24)+' uevt_'+'b'.repeat(24)+' uw_'+'a'.repeat(24));
  assert.equal(events.at(-1).phase,'delta');
  assert.match(events.at(-1).text,/Checking the build\. \[REDACTED\] \[REDACTED\]/);
  delta('shown','a'.repeat(40)+' now ');
  emit('item/completed',{item:{type:'agentMessage',phase:'commentary',id:'shown',text:'Checked'}});
  delta('shown','private late ');
  const command = {id:'cmd',type:'commandExecution',command:'pwd',aggregatedOutput:'private data'};
  emit('item/started',{item:command});
  emit('item/completed',{item:{...command,status:'completed'}});
  assert.deepEqual(events.slice(-3).map(e=>[e.kind,e.item_id,e.phase]),
    [['commentary','shown','completed'],['tool','cmd','started'],['tool','cmd','completed']]);
  assert.doesNotMatch(JSON.stringify(events),/uw_|uevt_|uwake_|aaaa|bbbb|eeeeeeee|private/);
});

test('root, model, effort and user context flow into the correct sandbox and turn',async t=>{
  const {task,start,calls}=fixture(t);
  const image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  Object.assign(task,{root:task.cwd,model:'example',effort:'high',context:'reference',images:[image]});
  await start();
  const session=calls.find(c=>c.method==='thread/start').params;
  const turn=calls.find(c=>c.method==='turn/start').params;
  assert.equal(session.sandbox,'workspace-write');
  assert.equal(session.model,'example');
  assert.equal(turn.model,'example');
  assert.equal(turn.effort,'high');
  assert.equal(turn.input[0].text,task.title);
  assert.match(turn.input[1].text,/reference/);
  assert.deepEqual(turn.input[2],{type:'image',url:image});
});

test('explicit root overrides environment and blocks escapes, remote images and unsupported effort',async t=>{
  const {task,start,calls}=fixture(t);
  process.env.UNION_MCP_WORK_ROOT=task.cwd;
  task.root=path.join(task.cwd,'test');
  await assert.rejects(start());
  task.root=task.cwd;
  task.images=['https://example.invalid/image.png'];
  await assert.rejects(start());
  task.images=[];
  Object.assign(task,{model:'example',effort:'wrong'});
  await assert.rejects(start());
  assert.ok(!calls.some(c=>c.method==='turn/start'));
});

test('model discovery follows pagination and excludes hidden entries',async t=>{
  fixture(t);
  assert.equal(typeof runtime.listWorkModels,'function');
  assert.deepEqual(await runtime.listWorkModels(),[{model:'example',efforts:['high'],defaultEffort:'high',isDefault:true}]);
});

async function dashboardModels() {
  let body;
  const response={writeHead(status){assert.equal(status,200)},end(json){body=JSON.parse(json)}};
  await serveWork(null,new URL('http://localhost/api/work/models'),{method:'GET'},response,true);
  return body;
}

const signedIn={account:{type:'chatgpt',email:'private@example.invalid'},requiresOpenaiAuth:true};
for(const [name,account,status,empty] of [
  ['authenticated',signedIn,'ready'],
  ['custom provider',{account:null,requiresOpenaiAuth:false},'ready'],
  ['login required',{account:null,requiresOpenaiAuth:true},'signed_out'],
  ['missing provider flag',{account:null},'unavailable'],
  ['no visible models',signedIn,'unavailable',true],
]) {
  test('dashboard model availability: '+name,async t=>{
    const {calls}=fixture(t,{account,empty});
    const models=status==='ready'?[{model:'example',efforts:['high'],defaultEffort:'high',isDefault:true}]:[];
    assert.deepEqual(await dashboardModels(),{models,status});
    const catalog=status==='ready'||empty?['model/list','model/list']:[];
    assert.deepEqual(calls.map(c=>c.method),['initialize','initialized','account/read',...catalog]);
    assert.deepEqual(calls[2].params,{refreshToken:false});
  });
}

test('dashboard model availability: missing CLI returns no local details',async t=>{
  fixture(t);
  process.env.UNION_CODEX_DAEMON_EXECUTABLE=path.resolve(randomUUID());
  assert.deepEqual(await dashboardModels(),{status:'unavailable',models:[]});
});

test('explicit user reviewer permits one matching command, rejects opaque, remote and foreign requests',async t=>{
  const {task,start,calls,ask,response,emit}=fixture(t);
  const seen=[];
  task.approve=async request=>{seen.push(request);return true};
  await start();
  for(const c of calls.filter(c=>['thread/start','turn/start'].includes(c.method))){
    assert.equal(c.params.approvalPolicy,'on-request');
    assert.equal(c.params.approvalsReviewer,'user');
  }
  ask(101,{environmentId:'local',availableDecisions:['accept','cancel']});
  ask(102,{turnId:'other'});
  ask(103,{command:'run --token hidden'});
  ask(104,{cwd:path.dirname(task.cwd)});
  ask(105,{kind:'writeStdin'});
  ask(106,{networkApprovalContext:{host:'example.invalid'}});
  emit('item/fileChange/requestApproval',{itemId:'file'},107);
  ask(108,{environmentId:'remote'});
  ask(109,{availableDecisions:['cancel']});
  await tick();
  assert.equal(seen.length,1);
  assert.equal(seen[0].text,'pwd');
  assert.equal(response(101),'accept');
  for(let n=102;n<=109;n++)assert.equal(response(n),'decline');
});

test('approval timeout, thrown handler and stop cannot result in late acceptance',async t=>{
  const {task,start,ask,client,response}=fixture(t);
  t.mock.timers.enable({apis:['setTimeout']});
  const held=[];
  task.approve=(request,signal)=>{
    if(request.item_id==='item103')throw Error('denied');
    return new Promise(resolve=>held.push({signal,resolve}));
  };
  await start();
  ask(101);
  await tick();
  assert.equal(held.length,1);
  t.mock.timers.tick(120001);
  await tick();
  assert.equal(held[0].signal.aborted,true);
  assert.equal(response(101),'decline');
  ask(103);
  await tick();
  assert.equal(response(103),'decline');
  ask(102);
  await tick();
  await client.stop(task.id);
  for(const h of held){assert.ok(h.signal.aborted);h.resolve(true)}
  await tick();
  assert.equal(response(102),'decline');
});

test('unexpected reviewer never gets an interactive turn',async t=>{
  const {task,start,overrides,calls}=fixture(t);
  task.approve=async()=>true;
  overrides.approvalsReviewer='auto_review';
  await assert.rejects(start());
  assert.ok(!calls.some(c=>c.method==='turn/start'));
});

test('server withdrawal cancels only its own pending approval and never sends a stale reply',async t=>{
  const {task,start,ask,emit,response}=fixture(t);
  let finish,signal;
  task.approve=(_,s)=>new Promise(resolve=>{finish=resolve;signal=s});
  await start();
  ask(201);
  await tick();
  emit('serverRequest/resolved',{requestId:201,threadId:'other'});
  assert.equal(signal.aborted,false);
  emit('serverRequest/resolved',{requestId:201});
  assert.equal(signal.aborted,true);
  finish(true);
  await tick();
  assert.equal(response(201),undefined);
});

test('completion with an open approval or incomplete command cannot claim success',async t=>{
  const {task,start,ask,emit,events,turn}=fixture(t);
  task.approve=()=>new Promise(()=>{});
  await start();
  emit('item/started',{item:{id:'c',type:'commandExecution',command:'pwd'}});
  ask(202);
  emit('turn/completed',{turn:{...turn,status:'completed'}});
  assert.equal(events.at(-1).status,'unknown');
});

test('stream details only include confirmed cwd, duration and regenerated output statistics',async t=>{
  const {task,start,emit,events}=fixture(t);
  await start();
  const cmd={type:'commandExecution',id:'cmd',status:'completed',command:'node --test',cwd:task.cwd,
    durationMs:1742,exitCode:0,aggregatedOutput:'# tests 3\n# pass 3\n# fail 0\n'};
  emit('item/started',{item:cmd});
  assert.equal(events.at(-1).detail,undefined);
  emit('item/completed',{item:cmd});
  const detail=events.at(-1).detail;
  assert.ok(detail?.includes(task.cwd));
  assert.match(detail,/1742 ms/);
  assert.match(detail,/pass 3.*fail 0/);
  assert.match(detail,/exit 0/);
  const output='secret contents 🔒\ntoken=hidden\n# tests 3\n# pass 3\n# fail 0\n';
  emit('item/completed',{item:{...cmd,id:'unknown',aggregatedOutput:output,cwd:path.join(task.cwd,'secret')}});
  assert.ok(events.at(-1).detail.includes(Buffer.byteLength(output)+' B'));
  assert.doesNotMatch(events.at(-1).detail,/secret|token|hidden|pass 3|cwd/);
  emit('item/completed',{item:{type:'mcpToolCall',id:'mcp',status:'completed',server:'local',tool:'read',
    durationMs:54,result:'private',arguments:{token:'private'}}});
  assert.equal(events.at(-1).detail,'duration: 54 ms');
  emit('item/completed',{item:{...cmd,id:'bad',durationMs:-12,aggregatedOutput:null}});
  assert.doesNotMatch(events.at(-1).detail,/duration|output/);
});

test('legacy callbacks never get tool details',async t=>{
  const {task,start,emit,events}=fixture(t);
  delete task.stream;
  await start();
  emit('item/completed',{item:{type:'commandExecution',id:'legacy',status:'completed',cwd:task.cwd,
    command:'pwd',durationMs:10,aggregatedOutput:'secret'}});
  assert.equal(events.at(-1).detail,undefined);
  assert.doesNotMatch(JSON.stringify(events),/secret/);
});

test('project turns require a verified empty environment and reject active MCP servers',async t=>{
  const {task,start,calls,overrides}=fixture(t);
  Object.assign(task,{root:task.cwd,access:'project',authorized:()=>true});
  await assert.rejects(start());
  assert.equal(calls.some(c=>c.method==='turn/start'),false);
  const options=calls.find(c=>c.method==='thread/start').params;
  assert.deepEqual(options.environments,[]);
  assert.ok(options.dynamicTools.some(tool=>tool.name==='project_write'));
  assert.equal(options.sandbox,undefined);
  overrides.thread={id:randomUUID(),status:{type:'idle'},cwd:task.cwd,environments:[]};
  await assert.rejects(start());
  assert.equal(calls.some(c=>c.method==='turn/start'),false);
});

test('only a confirmed fresh full turn accepts a no-sandbox response',async t=>{
  const {task,start,calls,overrides}=fixture(t);
  overrides.sandbox={type:'dangerFullAccess'};
  await assert.rejects(start());
  Object.assign(task,{root:task.cwd,access:'full',authorized:()=>false});
  await assert.rejects(start());
  task.authorized=()=>true;
  await assert.rejects(start());
  overrides.thread={id:randomUUID(),status:{type:'idle'},cwd:task.cwd,ephemeral:true};
  await start();
  assert.equal(calls.filter(c=>c.method==='turn/start').length,1);
  assert.equal(calls.find(c=>c.method==='turn/start').params.sandboxPolicy.type,'dangerFullAccess');
  assert.equal(calls.filter(c=>c.method==='thread/start').at(-1).params.ephemeral,true);
});

test('a default workspace profile cannot prevent detached project tools or enable native commands',async t=>{
  const {task,start,calls,overrides}=fixture(t);
  Object.assign(task,{root:task.cwd,access:'project',authorized:()=>true});
  Object.assign(overrides,{thread:{id:randomUUID(),status:{type:'idle'},cwd:task.cwd,environments:[]},
    servers:[],sandbox:{type:'workspaceWrite',writableRoots:[],networkAccess:false,excludeTmpdirEnvVar:false,excludeSlashTmp:false}});
  await start();
  const turn=calls.find(c=>c.method==='turn/start').params;
  assert.deepEqual(turn.environments,[]);
  assert.equal(turn.sandboxPolicy,undefined);
});

function development(t,access='project'){
  const cwd=realpathSync('test'),store=new WorkStore(':memory:'),dispatch=new WorkDispatch(store);
  const f=fixture(t,{cwd});
  Object.assign(f.overrides,{servers:[],thread:{...f.thread,environments:[],ephemeral:access==='full'}});
  if(access==='full')f.overrides.sandbox={type:'dangerFullAccess'};
  t.after(async()=>{await dispatch.close();store.close()});
  changeProject(store.db,{action:'register',root:cwd});
  const call=(action,data={})=>store.call('user',{action,operation_id:randomUUID(),...data});
  const develop=async data=>{
    const result=await call('develop',{cwd,access,title:'inspect',...data});
    dispatch.poll();
    await dispatch.pending;
    return result;
  };
  let n=700;
  const tool=async (tool,args,extra={})=>{
    const id=++n;
    f.emit('item/tool/call',{tool,arguments:args,...extra},id);
    await tick();
    return f.calls.find(c=>c.id===id)?.result;
  };
  const upload=async(name,bytes)=>{
    const req=Object.assign([Buffer.from(bytes)],{method:'POST',headers:{}});
    let file;
    await serveWork(store,new URL('http://localhost/api/work/attachments?name='+name),req,
      {writeHead(status){assert.equal(status,200)},end(value){file=JSON.parse(value)}},true);
    return file.id;
  };
  return {...f,store,call,develop,tool,upload};
}

for(const access of ['project','full'])test('development reads use live room grants and exact turn: '+access,async t=>{
  const {store,calls,develop,tool,call,upload,thread}=development(t,access);
  const id=await upload('shared.txt','private data');
  const {session_id:source,task_id}=await call('develop',{cwd:realpathSync('test'),title:'secret',attachments:[id]});
  store.finish(store.claim(),true);
  store.event(task_id,{status:'completed',text:'done',thread_id:randomUUID()});
  const {session_id,task_id:active}=await develop();
  const options=calls.find(c=>c.method==='thread/start').params;
  assert.deepEqual(options.dynamicTools?.map(d=>d.name).sort(),[
    ...(access==='project'?['project_list','project_read','project_write']:[]),'read_attachment','read_chat']);
  const read=(key,extra)=>tool('read_chat',{session_id:key,turn_limit:2},extra);
  const denied=async op=>assert.equal((await op)?.success,false);
  assert.equal((await read(session_id)).success,true);
  assert.equal((await tool('project_list',{path:'.'})).success,access==='project');
  await denied(read(session_id,{threadId:'foreign'}));
  await denied(read(session_id,{turnId:'foreign'}));
  await denied(tool('read_chat',{session_id,localRoom:source}));
  await denied(read(source));
  const grant={session_id:source,target_id:session_id};
  await call('share_chat',grant);
  const result=JSON.parse((await read('union://session/'+source)).contentItems[0].text);
  assert.equal(result.messages[0].attachments[0].id,id);
  const page=()=>tool('read_attachment',{id,offset:1,limit:3});
  assert.equal(JSON.parse((await page()).contentItems[0].text).text,'riv');
  const pending=page();
  await Promise.resolve(); // The key has resolved but the caller has not received plaintext yet.
  await call('revoke_share',grant);
  await denied(pending);
  await denied(page());
  await denied(read(source));
  store.db.prepare("UPDATE tasks SET status='queued',thread_id=NULL WHERE id=?").run(active);
  await denied(read(session_id));
  store.db.prepare("UPDATE tasks SET status='running',thread_id=? WHERE id=?").run(thread.id,active);
  store.db.prepare('UPDATE dev_sessions SET archived=1 WHERE id=?').run(session_id);
  await denied(read(session_id));
});

test('only current attachments reach input, with bounded image count and metadata for skipped images',async t=>{
  const {calls,upload,develop}=development(t);
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
  const attachments=[await upload('sample.txt','not automatic')];
  attachments.push(await upload('large.png',Buffer.concat([png,Buffer.alloc(5*1024*1024)])));
  for(let n=0;n<5;n++)attachments.push(await upload(n+'.png',png));
  await develop({attachments});
  const {input}=calls.find(c=>c.method==='turn/start').params;
  assert.equal(input.filter(i=>i.type==='image').length,4);
  for(const id of attachments)assert.ok(JSON.stringify(input).includes(id));
  assert.doesNotMatch(JSON.stringify(input),/not automatic/);
});

test('legacy project thread upgrades once, then resumes with detached checks and chat tools',async t=>{
  const {store,calls,call,develop,emit,turn,tool,overrides,thread}=development(t);
  const {session_id,task_id}=await call('develop',{cwd:realpathSync('test'),title:'prior plan'});
  store.finish(store.claim(),true);
  store.event(task_id,{status:'completed',text:'done',thread_id:randomUUID()});
  await develop({session_id});
  assert.ok(calls.some(c=>c.method==='thread/start'));
  assert.match(JSON.stringify(calls.find(c=>c.method==='turn/start').params.input),/prior plan/);
  emit('turn/completed',{turn:{...turn,status:'completed'}});
  await develop({session_id});
  assert.equal(calls.filter(c=>c.method==='thread/resume').length,1);
  assert.deepEqual(calls.find(c=>c.method==='thread/settings/update').params.environments,[]);
  assert.equal((await tool('read_chat',{session_id})).success,true);
  emit('turn/completed',{turn:{...turn,status:'completed'}});
  Object.assign(overrides,{thread:{...thread,ephemeral:true},sandbox:{type:'dangerFullAccess'}});
  const rejected=await develop({session_id,access:'full'});
  assert.equal(calls.filter(c=>c.method==='turn/start').length,2);
  assert.equal((await call('snapshot')).tasks.find(t=>t.id===rejected.task_id).status,'failed');
  assert.match((await call('snapshot')).messages.at(-1).text,/Codex did not start.*authorization/i);
});
test('RPC awaits tool results and suppresses withdrawn calls and private failures',async t=>{
  const {emit,calls}=fixture(t);
  const rpc=openCodex(()=>{},()=>{},undefined,async ({tool})=>{
    await tick();
    if(tool==='fail')throw Error('private error');
    return {text:tool};
  });
  t.after(()=>rpc.close());
  const reply=id=>calls.find(c=>c.id===id)?.result;
  emit('item/tool/call',{tool:'ok'},801);
  assert.equal(reply(801),undefined);
  emit('item/tool/call',{tool:'fail'},802);
  emit('item/tool/call',{tool:'cancel'},803);
  emit('serverRequest/resolved',{requestId:803});
  await tick();
  assert.equal(JSON.parse(reply(801).contentItems[0].text).text,'ok');
  assert.equal(reply(802).success,false);
  assert.doesNotMatch(JSON.stringify(reply(802)),/private/);
  assert.equal(reply(803),undefined);
});
