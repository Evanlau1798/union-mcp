import './enable-work.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { UnionHost } from '../dist/host.js';
import { WorkStore } from '../dist/work-store.js';
import { botRequest, changeConnection, connections } from '../dist/work-connections.js';
import { mute, wakeAllowed } from '../dist/work-recovery.js';
async function fixture(t) {
  const cwd=mkdtempSync(join(tmpdir(),'work-handling-'));
  const previous=process.env.UNION_MCP_WORK_DB;
  const store=new WorkStore(process.env.UNION_MCP_WORK_DB=join(cwd,'store.sqlite')),db=store.db;
  const hosts=[],create=()=>{
    const host=new UnionHost({stateDirectory:join(cwd,'state'+hosts.length),harnessDirectory:fileURLToPath(new URL('../harness/',import.meta.url))});
    hosts.push(host);
    return host;
  };
  t.after(async()=>{
    for(const host of hosts)await host.shutdown();
    store.close();
    if(previous===undefined)delete process.env.UNION_MCP_WORK_DB;
    else process.env.UNION_MCP_WORK_DB=previous;
    rmSync(cwd,{recursive:true,force:true,maxRetries:5});
  });
  const host=create(),user=(action,fields)=>store.call('user',{action,operation_id:randomUUID(),...fields});
  const {agent_id:actor}=await user('pair',{name:'bot'});
  const other=await user('pair',{name:'other'});
  const {room_id}=await user('room',{peer_id:actor});
  const group=await user('room',{name:'shared',members:[actor,other.agent_id]});
  const origin='https://union.example.invalid';
  assert(changeConnection(db,origin,{action:'create',agent_id:actor}));
  const [{url}]=connections(db);
  const bot=botRequest(db,new URL(url).pathname.split('/')[2],origin,'proof');
  assert(changeConnection(db,origin,{action:'confirm',agent_id:actor,url}));
  const open=(input={},server=host,identity=bot)=>server.work.open({action:'open',mode:'work',task:'inbox',cwd,...input},undefined,identity);
  const send=(fields={})=>user('send',{room_id,text:'hello',...fields}).then(x=>x.message_id);
  const reply=(context_id,reply_to,fields={},server=host)=>server.work.call({context_id,action:'send',room_id,
    text:'answer',operation_id:randomUUID(),reply_to,ack_reply:true,...fields});
  let time=Date.now();
  const advance=ms=>time+=ms;
  t.mock.method(Date,'now',()=>time);
  return {db,host,actor,room_id,group,other,bot,user,send,open,reply,create,advance};
}

test('four simultaneous wake paths share one owner per recipient, including plain replies',async t=>{
  const {send,open,reply,db,create,host,other,group,actor}=await fixture(t);
  const id=await send({...group,mentions:[actor,other.agent_id]});
  const hosts=[host,create(),create(),create()];
  const results=await Promise.all(hosts.map((server,i)=>open(i%2?{inbox_after:0}:{inbox_message_id:id},server)));
  const winner=results.findIndex(x=>x.work.messages.length);
  assert.equal(results.filter(x=>x.work.messages.length).length,1);
  const j=(winner+1)%4;
  await assert.rejects(reply(results[j].context_id,id,{...group,ack_reply:false},hosts[j]));
  const op={...group,operation_id:randomUUID()};
  const sent=await reply(results[winner].context_id,id,op,hosts[winner]);
  assert.deepEqual(sent.standby,{action:'wait',after:0,wait_ms:20000,active_until:Date.now()+600000});
  assert.deepEqual(await reply(results[winner].context_id,id,op,hosts[winner]),sent);
  await assert.rejects(reply(results[winner].context_id,id,{...group,ack_reply:false},hosts[winner]));
  const peer=await open({work_token:other.token,inbox_message_id:id},host,null);
  assert.equal((await reply(peer.context_id,id,group)).standby,undefined);
  assert.equal(db.prepare('SELECT count(*) n FROM messages WHERE reply_to=?').get(id).n,2);
});

test('first read, real progress and just one takeover survive restart and fence late writers',async t=>{
  const {db,host,send,open,reply,create,advance,actor}=await fixture(t);
  const id=await send(),request={inbox_message_id:id};
  const first=await open(request);
  assert.equal(first.work.cursor,0,'start main standby without skipping older deliveries');
  advance(119999);
  await host.work.call({action:'typing',context_id:first.context_id,message_id:id,active:true,operation_id:randomUUID()});
  assert.deepEqual((await open(request)).work.messages,[]);
  advance(1);
  assert.equal(wakeAllowed(db,actor,id,Date.now()),true);
  const {handling,markReminder}=await import('../dist/work-handling.js');
  assert.equal(handling(db,actor,id).resume,true);
  assert.equal(markReminder(db,actor,id,Date.now()),true);
  assert.equal(markReminder(db,actor,id,Date.now()),false);
  const restarted=create();
  const second=await open(request,restarted);
  assert.equal(second.work.messages[0].id,id);
  assert.equal(handling(db,actor,id).resumed_at,Date.now());
  await assert.rejects(reply(first.context_id,id));
  advance(120001);
  assert.deepEqual((await open(request)).work.messages,[]);
  assert.equal(handling(db,actor,id).attention,true);
  await reply(second.context_id,id,{},restarted);
  assert.equal(handling(db,actor,id).attention,false);
});

test('catch up older mail in different rooms, without prolonging standby on empty checks',async t=>{
  const {host,send,open,advance,group,actor,db}=await fixture(t);
  const a=await send(),b=await send(group);
  const {context_id,work}=await open({inbox_after:b+4});
  assert.deepEqual(work.messages.map(x=>x.id),[a,b]);
  assert.deepEqual(work.deliveries.map(x=>x.message_id),[a,b]);
  assert.equal(work.active_until,Date.now()+600000);
  advance(599990);
  const wait=()=>host.work.call({context_id,action:'wait',after:b,wait_ms:0});
  assert.equal((await wait()).wait_ms,10);
  advance(10);
  assert.equal((await wait()).wait_ms,0);
  assert.equal(wakeAllowed(db,actor,b,Date.now()),false);
  mute(db,actor,group.room_id,true);
  const muted=await send({...group,mentions:[actor]});
  assert.deepEqual((await open({inbox_message_id:muted})).work.messages,[]);
});

test('a live native tool outlasts the lease, completion starts a new two-minute window',async t=>{
  const {host,send,open,advance,actor,db}=await fixture(t);
  const id=await send(),request={inbox_message_id:id};
  const {context_id}=await open(request);
  const context=host.state.getContext(context_id);
  const args={context_id,path:'example'};
  await host.work.authorize(context,'read',args);
  advance(180000);
  assert.deepEqual((await open(request)).work.messages,[]);
  const {handling}=await import('../dist/work-handling.js');
  assert.equal(handling(db,actor,id).working,true);
  await host.work.finish(context.work,'read',{},args);
  assert.equal(handling(db,actor,id).progress_at,Date.now());
  advance(119999);
  assert.deepEqual((await open(request)).work.messages,[]);
  advance(1);
  assert.equal((await open(request)).work.messages.length,1);
});

test('child task, background inbox and cancelled guidance do not cross scopes',async t=>{
  const {user,group,actor,open,send,reply,host}=await fixture(t);
  const {task_id,message_id}=await user('task',{...group,agent_id:actor,title:'task'});
  const id=await send();
  const child=await open({inbox_after:0,work_task_id:task_id});
  assert.deepEqual(child.work.messages.map(m=>m.id),[message_id]);
  const main=await open({inbox_after:0});
  assert.deepEqual(main.work.messages.map(m=>m.id),[id]);
  assert.equal(host.state.getContext(main.context_id).work.taskId,undefined);
  const guide=await user('steer',{task_id,text:'guide'});
  await host.work.call({action:'get',context_id:child.context_id,message_id:guide.message_id});
  await user('clear',{task_id,message_id:guide.message_id});
  await assert.rejects(reply(child.context_id,guide.message_id,{...group,ack_reply:false}));
});

test('public task progress moves the deadline, not a repeated check or status ping, and stop cancels recovery',async t=>{
  const {host,db,open,group,user,actor,advance}=await fixture(t);
  const {task_id,message_id}=await user('task',{...group,agent_id:actor,title:'work'});
  const {context_id}=await open({inbox_after:0,work_task_id:task_id});
  const report=kind=>host.work.call({context_id,task_id,action:'report',kind,text:'step',operation_id:randomUUID()});
  advance(60000);
  await report('commentary');
  advance(60000);
  const request={inbox_after:0,work_task_id:task_id};
  assert.deepEqual((await open(request)).work.messages,[]);
  await report('status');
  await host.work.call({context_id,action:'get',message_id});
  advance(60000);
  const {handling}=await import('../dist/work-handling.js');
  assert.equal(handling(db,actor,message_id).resume,true);
  const {message_id:stop}=await user('stop',{task_id});
  assert.equal(handling(db,actor,message_id).resume,false);
  assert.deepEqual((await open(request)).work.messages.map(m=>m.id),[stop]);
});

test('other writes and native effects cannot bypass a lost claim, even after an earlier authorization',async t=>{
  const {host,send,open,advance,room_id}=await fixture(t);
  const id=await send();
  const {context_id}=await open({inbox_after:0});
  advance(120000);
  assert.equal((await open({inbox_after:0})).work.messages[0].id,id);
  await assert.rejects(host.work.call({action:'read',context_id,room_id,through:id,operation_id:randomUUID()}));
  await assert.rejects(host.work.authorize(host.state.getContext(context_id),'write',
    {context_id,operation_id:randomUUID(),path:'example',content:'x'}));
});

test('uncertain effects require review and are never executed by a second owner',async t=>{
  const {host,send,open,advance,actor,db,user}=await fixture(t);
  const id=await send(),request={inbox_message_id:id};
  const {context_id}=await open(request);
  const context=host.state.getContext(context_id);
  const args={context_id,operation_id:randomUUID(),path:'example',content:'x'};
  await host.work.authorize(context,'write',args);
  await host.work.finish(context.work,'write',{status:'unknown'},args);
  advance(120000);
  assert.deepEqual((await open(request)).work.messages,[]);
  const {handling}=await import('../dist/work-handling.js');
  assert.equal(handling(db,actor,id).attention,true);
  assert.equal((await user('snapshot')).messages[0].receipts[0].attention,true);
});

test('generation replacement blocks legacy owners, outstanding waits and new operations',async t=>{
  const {host,db,open,advance,reply,send,bot}=await fixture(t);
  const id=await send();
  const {context_id}=await open({inbox_after:0});
  const poll=host.work.call({action:'wait',context_id,after:id,wait_ms:900});
  db.prepare('UPDATE work_identity SET generation=generation+1 WHERE id=?').run(bot.id);
  await assert.rejects(poll,{code:'WORK_AUTH'});
  await assert.rejects(reply(context_id,id),{code:'WORK_AUTH'});
  advance(120000);
  const next=await open({inbox_after:0},host,{...bot,generation:1});
  assert.equal(next.work.messages[0].id,id);
  await reply(next.context_id,id);
});

test('a read reminder competes with mail before the native webhook goes on the wire',async t=>{
  const {db,actor,open,send,advance}=await fixture(t);
  const {install}=await import('../dist/work-events-monitor.js');
  const {recoveryNext}=await import('../dist/work-recovery.js');
  const {markReminder}=await import('../dist/work-handling.js');
  install(db);
  const kind='work.direct_message';
  db.prepare("INSERT INTO work_event_links(ticket,actor,expires,kind,id,owner,position) VALUES(?,?,?,?,?,?,0)")
    .run('auto:x',actor,Date.now()+900000,kind,'sub','test');
  db.exec("UPDATE work_event_links SET verified=1");
  const id=await send();
  db.exec("UPDATE work_event_links SET position=1;UPDATE work_recovery SET due=created+600000");
  await open({inbox_after:0});
  const due=()=>db.prepare('SELECT ('+recoveryNext+') msg FROM work_event_links s').get({clock:Date.now()}).msg;
  advance(119999);
  assert.equal(due(),null);
  advance(1);
  assert.equal(due(),-id);
  db.prepare('UPDATE work_event_links SET pending=?').run(-id);
  db.prepare('UPDATE work_event_logs SET sent_at=? WHERE actor=?').run(Date.now(),actor);
  assert.equal(markReminder(db,actor,id),false);
  assert.equal(due(),null);
});

test('one real main wait per Bot is visible across SQLite connections and always cleaned up',async t=>{
  const {host,actor,db,open,send}=await fixture(t);
  const first=await open({inbox_after:0});
  const second=await open({inbox_after:0});
  const wait=(context_id,wait_ms,signal)=>host.work.call({action:'wait',context_id,after:0,wait_ms},signal);
  const rows=()=>db.prepare("SELECT 1 FROM sqlite_master WHERE name='work_waiting'").get()?
    db.prepare('SELECT * FROM work_waiting WHERE actor=?').all(actor):[];
  await wait(first.context_id,0);
  assert.equal(rows().length,0);
  const controller=new AbortController();
  const active=wait(first.context_id,2000,controller.signal);
  try{
    assert.equal(rows().length,1);
    assert.equal(rows()[0].until,Date.now()+2000);
    const other=await wait(second.context_id,1200);
    assert.equal(other.already_waiting,true);
    assert.equal(rows().length,1);
  }finally{
    controller.abort();
    await assert.rejects(active);
  }
  assert.equal(rows().length,0);
  await wait(first.context_id,20);
  assert.equal(rows().length,0);
  db.prepare("INSERT INTO work_waiting VALUES(?,'crashed',?)").run(actor,Date.now()-1);
  const next=wait(second.context_id,2000);
  const id=await send();
  assert.equal((await next).messages[0].id,id);
  assert.equal(rows().length,0);
});

test('scheduled wake instructions distinguish one main receiver, child tasks and bounded standby',async t=>{
  const {user,actor}=await fixture(t);
  const {instruction}=await user('wake',{agent_id:actor,wake_at:Date.now(),interval_min:15,until:Date.now()+3600000});
  assert.match(instruction,/active_until/);
  assert.match(instruction,/work_task_id/);
  assert.match(instruction,/already_waiting/);
});

test('the platform catch-up schedule accepts twenty minutes',async t=>{
  const {user,actor}=await fixture(t);
  const {instruction}=await user('wake',{agent_id:actor,wake_at:Date.now(),interval_min:20,until:Date.now()+3600000});
  assert.match(instruction,/every 20 min/);
});

test('a running job keeps its claim across status checks until actual completion',async t=>{
  const {host,db,actor,open,send,advance}=await fixture(t);
  const id=await send();
  const {context_id}=await open({inbox_after:0});
  const context=host.state.getContext(context_id);
  const args={context_id,operation_id:randomUUID()};
  await host.work.authorize(context,'run',args);
  const job_id=randomUUID();
  await host.work.finish(context.work,'run',{status:'running',job_id},args);
  const {handling}=await import('../dist/work-handling.js');
  const status=state=>host.work.finish(context.work,'job',{job_id,status:state},{action:'status',job_id});
  advance(60000);
  await status('running');
  assert.equal(handling(db,actor,id).working,true);
  advance(130000);
  assert.deepEqual((await open({inbox_after:0})).work.messages,[]);
  await status('completed');
  assert.equal(handling(db,actor,id).working,false);
  const done=Date.now();
  advance(1000);
  await status('completed');
  assert.equal(handling(db,actor,id).progress_at,done);
  advance(119000);
  assert.equal((await open({inbox_after:0})).work.messages.length,1);
});

test('only returned deliveries authorize automatic work, not a losing wake or a muted session',async t=>{
  const {host,db,actor,open,send,room_id}=await fixture(t);
  const id=await send();
  const first=await open({inbox_message_id:id});
  const second=await open({inbox_message_id:id});
  const effect=context_id=>host.work.authorize(host.state.getContext(context_id),'write',{context_id,operation_id:randomUUID()});
  await assert.rejects(effect(second.context_id));
  mute(db,actor,room_id,true);
  await assert.rejects(effect(first.context_id));
});

test('ordinary replies end automatic work, clear hints and keep takeover evidence',async t=>{
  const {user,open,send,reply,advance}=await fixture(t);
  const id=await send();
  await open({inbox_message_id:id});
  advance(120000);
  const current=await open({inbox_message_id:id});
  const time=Date.now();
  await reply(current.context_id,id,{ack_reply:false});
  const check=await open({inbox_message_id:id});
  assert.equal(check.work_hint,0);
  assert.equal(check.work.inbox_summary.unread_count,0);
  const [receipt]=(await user('snapshot')).messages[0].receipts;
  assert.equal(receipt.resumed_at,time);
  assert.equal(receipt.replied_at,time);
});

test('manual webhook subscriptions also have a two minute recovery path',async t=>{
  const {db,actor,open,send,advance}=await fixture(t);
  const {install}=await import('../dist/work-events-monitor.js');
  const {recoveryNext}=await import('../dist/work-recovery.js');
  install(db);
  db.prepare("INSERT INTO work_event_links(ticket,actor,expires,kind,id,owner,position,verified) VALUES(?,?,?,?,?,?,0,1)")
    .run('manual',actor,Date.now()+900000,'work.direct_message','sub','test');
  const id=await send();
  db.exec('UPDATE work_event_links SET position=1');
  await open({inbox_after:0});
  advance(120000);
  assert.equal(db.prepare('SELECT ('+recoveryNext+') msg FROM work_event_links s').get({clock:Date.now()}).msg,-id);
});

test('acknowledging receipt is not a reply and a real reply is never automatically repeated',async t=>{
  const {open,host,send,actor,advance,db,reply}=await fixture(t);
  const id=await send();
  const {context_id}=await open({inbox_after:0});
  await host.work.call({action:'ack',state:'read',context_id,message_id:id,operation_id:randomUUID()});
  advance(120000);
  assert.equal(wakeAllowed(db,actor,id,Date.now()),true);
  const second=await open({inbox_after:0});
  assert.equal(second.work.messages[0].id,id);
  await reply(second.context_id,id);
  await assert.rejects(reply(context_id,id,{ack_reply:undefined,text:'old owner'}));
  await assert.rejects(reply(second.context_id,id));
  const follow=await reply(second.context_id,id,{ack_reply:undefined,text:'additional detail'});
  assert.ok(follow.message_id);
  advance(300000);
  assert.deepEqual((await open({inbox_after:0})).work.messages,[]);
});

test('a task-scoped agent cannot drain the main inbox, even on an implicit task open',async t=>{
  const {open,host,actor,user,group,send}=await fixture(t);
  const {task_id,message_id}=await user('task',{...group,agent_id:actor,title:'task'});
  const child=await user('pair',{task_id,name:'helper'});
  const dm=await user('room',{peer_id:child.agent_id});
  await send(dm);
  const pending=await open({work_token:child.token,inbox_after:0},host,null);
  assert.deepEqual(pending.work.messages.map(m=>m.id),[message_id]);
  assert.equal(pending.work_hint,1);
});

test('a transferred plan retains no prior receipt or ownership which could block its new recipient',async t=>{
  const {open,host,actor,user,group,db}=await fixture(t);
  const {task_id,message_id}=await user('task',{...group,agent_id:actor,title:'task'});
  await open({inbox_after:0,work_task_id:task_id});
  const child=await user('pair',{task_id,name:'helper'});
  const next=await open({work_token:child.token,inbox_after:0},host,null);
  assert.equal(next.work.messages[0].id,message_id);
  assert.equal(db.prepare('SELECT actor FROM work_reads WHERE msg=?').get(message_id).actor,child.agent_id);
});

test('a stopped wait does not leave an active row after the owning store closes',async t=>{
  const {host,actor,open,db}=await fixture(t);
  const {context_id}=await open({inbox_after:0});
  const wait=host.work.call({action:'wait',context_id,after:0,wait_ms:5000});
  host.work.close();
  await assert.rejects(wait);
  assert.equal(db.prepare('SELECT count(*) n FROM work_waiting WHERE actor=?').get(actor).n,0);
});

test('paired main contexts retain standby after both empty and task-specific checks',async t=>{
  const {host,open,send,reply,group,actor,user}=await fixture(t);
  const run=async context_id=>{
    const context=host.state.getContext(context_id);
    const input={operation_id:randomUUID(),context_id,path:'example',content:'x'};
    await host.work.authorize(context,'write',input);
    await host.work.finish(context.work,'write',{},input);
  };
  const manual=await open();
  await run(manual.context_id);
  await host.work.call({context_id:manual.context_id,action:'get',after:0});
  await run(manual.context_id);
  const main=await open({inbox_after:0});
  await run(main.context_id);
  const id=await send();
  await host.work.call({context_id:main.context_id,action:'get',message_id:id});
  await reply(main.context_id,id);
  await run(main.context_id);
  const {message_id}=await user('task',{...group,agent_id:actor,title:'linked'});
  const exact=await host.work.call({context_id:main.context_id,action:'get',message_id});
  assert.deepEqual([exact.cursor,exact.wait_ms],[0,20000]);
});

test('crashed tool owners become uncertain, never auto-resume or permanently report working',async t=>{
  const {host,db,open,actor,advance,send}=await fixture(t);
  const id=await send();
  const {context_id}=await open({inbox_after:0});
  const context=host.state.getContext(context_id);
  await host.work.authorize(context,'write',{context_id,operation_id:randomUUID()});
  const {handling}=await import('../dist/work-handling.js');
  assert.equal(handling(db,actor,id).working,true);
  host.work.close();
  advance(180000);
  assert.equal(handling(db,actor,id).working,false);
  assert.equal(handling(db,actor,id).attention,true);
  assert.deepEqual((await open({inbox_message_id:id})).work.messages,[]);
});

test('a process that exits without running cleanup leaves an uncertain tool, not a live claim',async t=>{
  const {db,actor,open,send,advance}=await fixture(t);
  const id=await send();
  await open({inbox_message_id:id});
  const {spawnSync}=await import('node:child_process');
  const result=spawnSync(process.execPath,['--input-type=module','-e',`
    import {DatabaseSync} from 'node:sqlite';
    const db=new DatabaseSync(process.argv[1]);
    db.prepare('UPDATE work_handling SET worker_pid=?, tools=1').run(process.pid);
    process.exit(0);
  `,process.env.UNION_MCP_WORK_DB],{windowsHide:true,timeout:5000});
  assert.equal(result.status,0,result.stderr?.toString());
  advance(120000);
  const {handling,markReminder}=await import('../dist/work-handling.js');
  assert.equal(handling(db,actor,id).working,false);
  assert.equal(handling(db,actor,id).attention,true);
  assert.equal(markReminder(db,actor,id),false);
  assert.deepEqual((await open({inbox_after:0})).work.messages,[]);
});

for(const exact of [true,false])test(`task receiver stays isolated (exact=${exact})`,async t=>{
  const {open,group,user,actor,host,reply}=await fixture(t);
  const first=await user('task',{...group,agent_id:actor,title:'one'});
  await user('task',{...group,agent_id:actor,title:'two'});
  const {context_id,work,work_hint}=await open(exact?{inbox_message_id:first.message_id}:{work_task_id:first.task_id,inbox_after:0});
  assert.deepEqual(work.tasks.map(t=>t.id),[first.task_id]);
  assert.equal(work_hint,1);
  if(exact)assert.equal(work.cursor,undefined);
  assert.equal((await reply(context_id,first.message_id,group)).standby,undefined);
  const next=await host.work.call({action:'wait',context_id,after:0,wait_ms:0});
  assert.deepEqual(next.messages,[]);
});

test('system wake challenges and their replies do not extend the active window',async t=>{
  const {open,send,advance,actor,room_id,db,host,reply}=await fixture(t);
  const earlier=await send(),id=await send();
  const {context_id}=await open({inbox_message_id:id});
  const {standby}=await reply(context_id,id);
  const next=await host.work.call({context_id,action:'wait',after:standby.after,wait_ms:0});
  assert.deepEqual(next.messages.map(m=>m.id),[earlier]);
  const until=Date.now()+600000;
  advance(400000);
  (await import('../dist/work-events-monitor.js')).install(db);
  host.work.store.sendWakeTest(actor,room_id,'system probe');
  const probe=Number(db.prepare('SELECT msg FROM work_event_tests').get().msg);
  const test=await open({inbox_message_id:probe});
  assert.equal(test.work.active_until,until);
  await reply(test.context_id,probe);
  assert.equal((await open({inbox_after:0})).work.active_until,until);
});

test('the dashboard learns about tool changes and takeovers without another chat message',async t=>{
  const {host,open,send,advance,user}=await fixture(t);
  const id=await send(),request={inbox_message_id:id};
  const {context_id}=await open(request);
  const first=(await user('snapshot')).revision;
  const context=host.state.getContext(context_id);
  const args={context_id,path:'example'};
  await host.work.authorize(context,'read',args);
  assert.ok((await user('snapshot')).revision>first);
  await host.work.finish(context.work,'read',{},args);
  const last=(await user('snapshot')).revision;
  advance(120000);
  await open(request);
  assert.ok((await user('snapshot')).revision>last);
});

test('a pending delivery with an unidentifiable in-flight tool cannot be silently reclaimed',async t=>{
  const {db,actor,open,send}=await fixture(t);
  const id=await send();
  db.prepare('INSERT INTO work_handling(msg,actor,tools) VALUES(?,?,1)').run(id,actor);
  assert.deepEqual((await open({inbox_after:0})).work.messages,[]);
});
