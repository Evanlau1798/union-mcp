import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { WorkCodex } from '../dist/work-codex.js';

const compact = 'thread/compact/start';
function fixture(t) {
  const cwd = realpathSync('.');
  const thread = { id:randomUUID(), cwd, environments:[], status:{type:'idle'} };
  const turn = { id:randomUUID(), status:'inProgress' };
  const item = { id:randomUUID(), type:'contextCompaction' };
  const task = { id:'compact', title:'/compact', context:'private', stream:true, compact:true,
    cwd, root:cwd, access:'project', thread_id:thread.id, authorized:id=>!id || id===thread.id };
  const session = { thread, cwd, approvalPolicy:'never' };
  const replies = {
    initialize:{userAgent:'codex/0.177.1',codexHome:cwd}, 'config/read':{config:{}},
    'thread/read':{thread}, 'thread/resume':session, 'thread/settings/update':{},
    'mcpServerStatus/list':{data:[],nextCursor:null}, [compact]:{},
    'thread/start':session, 'turn/start':{turn}, 'turn/interrupt':{}, 'turn/steer':{turnId:turn.id},
  };
  const env = process.env;
  process.env = {...env,CODEX_HOME:cwd,UNION_CODEX_DAEMON_EXECUTABLE:process.execPath};
  const client = new WorkCodex(), calls = [], events = [];
  let child;
  const send = frame=>child.stdout.write(JSON.stringify(frame)+'\n');
  const notify = (method,params)=>send({method,params:{threadId:thread.id,...params}});
  const spawn = t.mock.method(childProcess,'spawn',()=>{
    child = Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),exitCode:null,signalCode:null});
    child.stdin.once('end',()=>child.emit('close',0));
    createInterface({input:child.stdin}).on('line',line=>{
      const call = JSON.parse(line);
      calls.push(call);
      if (call.id===undefined || !call.method) return;
      const reply = replies[call.method];
      if (typeof reply==='function') reply(call.id);
      else send({id:call.id,result:reply});
    });
    return child;
  });
  syncBuiltinESMExports();
  t.after(async()=>{
    await client.close();
    process.env=env;
    spawn.mock.restore();
    syncBuiltinESMExports();
  });
  const begin = ()=>{
    notify('turn/started',{turn});
    notify('item/started',{turnId:turn.id,item});
  };
  const finish = (status='completed')=>notify('turn/completed',{turn:{...turn,status}});
  const complete = ()=>notify('item/completed',{turnId:turn.id,item});
  return {task,thread,turn,item,client,calls,events,replies,send,notify,begin,finish,complete,
    start:()=>client.start(task,e=>events.push(e)), statuses:()=>events.map(e=>e.status),
    disconnect:()=>{child.exitCode=1;child.emit('close',1)}};
}

test('compact resumes without prompt and waits for the matching item and final turn',async t=>{
  const {start,thread,turn,calls,events,notify,begin,finish,complete,statuses,replies,send}=fixture(t);
  replies['thread/settings/update']=id=>{begin();complete();finish();send({id,result:{}})};
  await start();
  assert.equal(calls.at(-1).method,compact);
  assert.deepEqual(calls.at(-1).params,{threadId:thread.id});
  assert.ok(calls.some(c=>c.method==='thread/resume' && c.params.threadId===thread.id));
  assert.doesNotMatch(JSON.stringify(calls),/turn\/start|thread\/start|private|"input"/);
  assert.equal(events[0].thread_id,thread.id);
  begin();
  notify('item/completed',{turnId:turn.id,item:{type:'agentMessage',text:'private'}});
  notify('turn/completed',{threadId:randomUUID(),turn:{...turn,status:'failed'}});
  notify('turn/completed',{turn:{id:'other',status:'completed'}});
  notify('error',{turnId:turn.id,willRetry:true,error:{message:'private'}});
  complete();
  assert.deepEqual(statuses(),['running']);
  finish();
  finish('failed');
  assert.deepEqual(statuses(),['running','completed']);
  assert.doesNotMatch(JSON.stringify(events),/private/);
});

test('early compact notifications are retained until the receipt arrives',async t=>{
  const {replies,send,start,begin,complete,finish,statuses}=fixture(t);
  replies[compact]=id=>{begin();complete();finish();assert.deepEqual(statuses(),[]);send({id,result:{}})};
  await start();
  assert.deepEqual(statuses(),['running','completed']);
});

test('authorization revoked at dispatch cannot reach the compact RPC',async t=>{
  const {task,start,calls}=fixture(t);
  task.onStage=stage=>{if(stage===compact)task.authorized=()=>false};
  await assert.rejects(start(),{code:'CODEX_IDENTITY_MISMATCH'});
  assert.ok(!calls.some(c=>c.method===compact));
});

for(const sent of [false,true]){
  test('stop racing '+(sent?'compact receipt':'resume')+' never starts another turn',async t=>{
    const {task,start,replies,client,send,calls,statuses}=fixture(t);
    const method=sent?compact:'thread/resume';
    const result=replies[method];
    let stopped;
    replies[method]=id=>{
      send({id,result});
      stopped=client.stop(task.id);
    };
    await assert.rejects(start());
    await stopped;
    assert.deepEqual(statuses(),[sent?'unknown':'stopped']);
    assert.equal(calls.filter(c=>c.method===compact).length,sent?1:0);
    assert.ok(!calls.some(c=>c.method?.startsWith('turn/')));
  });
}

for (const reason of ['missing','invalid','full','no authorization','wrong session','revoked','wrong resume','ephemeral']) {
  test('compact rejects '+reason,async t=>{
    const {task,calls,replies,thread,start}=fixture(t);
    if(reason==='missing')task.thread_id=null;
    if(reason==='invalid')task.thread_id='bad';
    if(reason==='full')task.access='full';
    if(reason==='no authorization'){delete task.access;delete task.authorized}
    if(reason==='wrong session')task.authorized=id=>!id;
    if(reason==='revoked')task.authorized=()=>!calls.some(c=>c.method==='thread/resume');
    if(reason==='wrong resume')replies['thread/resume'].thread={...thread,id:randomUUID()};
    if(reason==='ephemeral')replies['thread/resume'].thread={...thread,ephemeral:true};
    await assert.rejects(start(),{code:'CODEX_IDENTITY_MISMATCH'});
    assert.ok(!calls.some(c=>[compact,'turn/start','thread/start'].includes(c.method)));
    if(reason==='wrong session')assert.ok(!calls.some(c=>c.method==='thread/resume'));
  });
}

for(const reason of ['wrong item','wrong thread','wrong turn','failed','error','interrupted','disconnect','timeout','stop','shutdown']){
  test('compact terminates once without replay or forwarding controls: '+reason,async t=>{
    const {client,start,calls,task,events,notify,begin,finish,turn,item,statuses,disconnect}=fixture(t);
    if(reason==='timeout')t.mock.timers.enable({apis:['setTimeout']});
    await start();
    begin();
    await assert.rejects(client.steer(task.id,'private'),{code:'CODEX_NOT_ACTIVE'});
    if(reason==='disconnect')disconnect();
    else if(reason==='timeout')t.mock.timers.tick(300000);
    else if(reason==='stop')await client.stop(task.id);
    else if(reason==='shutdown')await client.close();
    else if(reason==='failed'||reason==='interrupted')finish(reason);
    else if(reason==='error')notify('error',{turnId:turn.id,willRetry:false,error:{message:'private'}});
    else {
      notify('item/completed',{turnId:reason==='wrong turn'?'other':turn.id,
        item:reason==='wrong item'?{...item,id:'other'}:item,...(reason==='wrong thread'?{threadId:randomUUID()}:{})});
      finish();
    }
    const status=reason==='interrupted'?'stopped':['failed','error'].includes(reason)?'failed':'unknown';
    assert.deepEqual(statuses(),['running',status]);
    assert.doesNotMatch(JSON.stringify(events),/private/);
    assert.equal(calls.filter(c=>c.method===compact).length,1);
    assert.ok(!calls.some(c=>c.method?.startsWith('turn/')));
  });
}

for(const reason of ['rejected','disconnected','bad receipt']){
  test('compact request '+reason+' before acknowledgement',async t=>{
    const {replies,send,start,disconnect,statuses,calls}=fixture(t);
    replies[compact]=id=>{
      if(reason==='disconnected')return disconnect();
      send(reason==='rejected'?{id,error:{code:-32602,message:'private'}}:{id,result:null});
    };
    await assert.rejects(start());
    assert.deepEqual(statuses(),[reason==='rejected'?'failed':'unknown']);
    assert.equal(calls.filter(c=>c.method===compact).length,1);
  });
}
