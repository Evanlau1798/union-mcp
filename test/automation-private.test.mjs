import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Readable} from 'node:stream';
import {fixture,params} from './work-webhook-fixture.mjs';
import {serveWork} from '../dist/dashboard-work.js';
import {tick} from '../dist/scheduler/runner.js';
import {standby,take} from '../dist/work-handling.js';

process.env.UNION_MCP_WAKE_COORDINATION='enforce';
async function lab(t){
  const f=await fixture(t);
  await f.run('events/subscribe',params());
  const {store,db,actor,room,fake}=f;
  const initial={title:'Private reminder',trigger:{type:'interval',minutes:5,start:fake.now+1000},
    limit:3,expires:fake.now+3600000,target:{actor,room,text:'Please confirm receipt.'}};
  const call=async(path,body,status=200,local=true,confirm=false)=>{
    const req=Object.assign(Readable.from(body?[JSON.stringify({operation_id:randomUUID(),...body})]:[]),{method:body?'POST':'GET'});
    let result,code;
    const ok=await serveWork(store,new URL('http://localhost/api/work/automations'+path),req,
      {writeHead(s){code=s},end(body){result=JSON.parse(body)}},local,()=>confirm,()=>true);
    assert.ok(ok);
    assert.equal(code,status,JSON.stringify(result));
    return result;
  };
  const act=(r,action,fields={},status=200,local=true,confirm=false)=>call('/'+r.id+'/actions',
    {action,expected_version:r.version,...fields},status,local,confirm);
  const enable=async()=>act(await call('',initial),'enable',{},200,true,true);
  const due=()=>{fake.now+=1000;return tick(db,'controller')};
  const history=async r=>(await call('/'+r.id+'/runs')).runs;
  return {...f,initial,call,act,enable,due,history};
}

test('a private prompt requires a bounded, explicitly approved direct destination',async t=>{
  const {call,initial,user,actor,other,act,db}=await lab(t);
  const group=(await user('room',{name:'Group',members:[actor,other]})).room_id;
  for(const override of [{limit:undefined},{expires:undefined},{target:{...initial.target,room:group}},
    {target:{...initial.target,actor:other}},{target:{...initial.target,text:'union://session/'+randomUUID()}}])
    await call('',{...initial,...override},400);
  await call('',initial,403,false);
  const draft=await call('',initial);
  await act(draft,'enable',{},403,false,true);
  await act(draft,'enable',{},403,true,false);
  const enabled=await act(draft,'enable',{},200,true,true);
  assert.equal(enabled.state,'active');
  assert.equal(enabled.target.actor,actor);
  assert.ok(!JSON.stringify(enabled).includes(db.prepare('SELECT id FROM work_connections WHERE actor=?').get(actor).id));
  const changed=await call('/'+enabled.id,{...initial,expected_version:enabled.version,title:'Other purpose'});
  await act(changed,'enable',{},403,true,false);
});

test('origin, run and notification commit together, only a bound reply completes a private reminder',async t=>{
  const {enable,due,db,actor,room,history,service,fake,user,reply,store}=await lab(t);
  const rule=await enable();
  db.exec("CREATE TRIGGER fail_enqueue BEFORE INSERT ON work_notifications BEGIN SELECT RAISE(ABORT,'fault');END");
  assert.throws(due,/fault/);
  assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE sender_id='automation'").get().n,0);
  assert.equal((await history(rule)).length,0);
  db.exec('DROP TRIGGER fail_enqueue');
  assert.equal(due(),1);
  assert.equal(due(),0);
  const [run]=await history(rule);
  assert.equal(run.state,'dispatched');
  const msg=db.prepare('SELECT * FROM messages WHERE id=?').get(run.message_id);
  assert.equal(msg.room_id,room);
  assert.equal(msg.sender_id,'automation');
  assert.ok(msg.depth>0);
  assert.equal(standby(db,actor).active_until,null);
  await service.deliver();
  assert.equal(fake.calls.length,1);
  assert.equal((await history(rule))[0].state,'dispatched');
  await user('send',{room_id:room,text:'not the answer',reply_to:msg.id});
  assert.equal((await history(rule))[0].state,'dispatched');
  await assert.rejects(reply(msg.id,'not claimed'));
  assert.equal((await history(rule))[0].state,'dispatched');
  const connection=db.prepare('SELECT id FROM work_connections WHERE actor=?').get(actor).id;
  store.deliveryView(actor,{message_id:msg.id},true,{owner:'reader',connection,generation:0,catchUp:true});
  take(db,actor,'reader',[msg.id]);
  const response=await store.call(actor,{action:'send',reply_to:msg.id,text:'done',room_id:room,operation_id:randomUUID(),ack_reply:true},
    undefined,false,undefined,'reader');
  const [done]=await history(rule);
  assert.equal(done.state,'completed');
  assert.equal(done.reply_id,response.message_id);
});

for(const stop of ['identity','unpair','archive','mute','unsubscribe']){
  test('no dispatch after '+stop,async t=>{
    const {enable,due,db,actor,room,history}=await lab(t);
    const r=await enable();
    const statements={
      identity:'UPDATE work_identity SET generation=generation+1',
      unpair:'DELETE FROM work_connections',
      archive:'UPDATE rooms SET archived=1',
      mute:'INSERT INTO work_silent VALUES(?,?)',
      unsubscribe:'DELETE FROM work_event_links'
    };
    db.prepare(statements[stop]).run(...(stop==='mute'?[actor,room]:[]));
    due();
    assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE sender_id='automation'").get().n,0);
    const runs=await history(r);
    if(['archive','identity','unpair'].includes(stop)){
      assert.equal(runs.length,0);
      assert.equal(db.prepare('SELECT state FROM automation_rules WHERE id=?').get(r.id).state,'paused');
    }else assert.equal(runs[0].state,'held');
  });
}

test('cancellation stops the original notification without removing tomorrow’s rule',async t=>{
  const {enable,due,act,history,call,service,fake}=await lab(t);
  const rule=await enable();
  due();
  const [run]=await history(rule);
  await act(rule,'cancel',{run_id:run.id});
  await service.deliver();
  assert.equal(fake.calls.length,0);
  assert.equal((await history(rule))[0].state,'cancelled');
  assert.equal((await call('/'+rule.id)).state,'active');
});

test('changing identity after a dispatch cancels the outstanding prompt and bars later pickup',async t=>{
  const f=await lab(t);
  const r=await f.enable();
  f.due();
  const [{message_id}]=await f.history(r);
  f.db.exec('UPDATE work_identity SET generation=generation+1');
  const got=await f.store.wait(f.actor,{},undefined,undefined,{owner:'probe',catchUp:true});
  assert.equal(got.messages.length,0);
  assert.equal((await f.history(r))[0].state,'cancelled');
  assert.equal(f.db.prepare('SELECT state FROM messages WHERE id=?').get(message_id).state,'cancelled');
});

test('clearing this conversation permanently revokes future dispatch without losing other reminders',async t=>{
  const f=await lab(t);
  const r=await f.enable();
  await f.user('edit_room',{room_id:f.room,archived:true});
  await f.user('clear_history',{room_id:f.room});
  await f.user('edit_room',{room_id:f.room,archived:false});
  f.due();
  assert.equal((await f.call('/'+r.id)).state,'paused');
  assert.equal((await f.history(r)).length,0);
});

test('an ordinary delivery cannot consume a deadline while a receiver is absent',async t=>{
  const f=await lab(t);
  const r=await f.enable();
  f.due();
  f.fake.now+=3600001;
  tick(f.db,'controller');
  const run=(await f.history(r)).find(x=>x.message_id);
  assert.equal(run.state,'timed_out');
  await f.service.deliver();
  assert.equal(f.fake.calls.length,0);
});

test('automated questions bind a normal exact MCP open to text only and a single reply',async t=>{
  const f=await lab(t);
  const r=await f.enable();
  f.due();
  const [{message_id}]=await f.history(r);
  const {UnionHost}=await import('../dist/host.js');
  const {dirname,join}=await import('node:path');
  const {fileURLToPath}=await import('node:url');
  const cwd=dirname(process.env.UNION_MCP_WORK_DB);
  const host=new UnionHost({stateDirectory:join(cwd,'state'),harnessDirectory:fileURLToPath(new URL('../harness/',import.meta.url))});
  const bot={actor:f.actor,id:f.db.prepare('SELECT id FROM work_connections WHERE actor=?').get(f.actor).id};
  try{
    const {context_id,work}=await host.work.open({action:'open',task:'read',mode:'work',cwd,inbox_message_id:message_id},undefined,bot);
    assert.equal(work.messages[0].sender_id,'automation');
    assert.equal(work.delivery.scope,'reply_only');
    await assert.rejects(host.work.call({context_id,action:'snapshot'}),{code:'WORK_DENIED'});
    await host.work.call({context_id,action:'send',operation_id:randomUUID(),ack_reply:true,room_id:f.room,text:'ok',reply_to:message_id});
    assert.equal((await f.history(r))[0].state,'completed');
    assert.equal(standby(f.db,f.actor).active_until,null);
  }finally{await host.shutdown()}
});

test('a page containing both human and scheduled mail cannot merge their permissions',async t=>{
  const f=await lab(t);
  const r=await f.enable();
  const connection=f.db.prepare('SELECT id FROM work_connections WHERE actor=?').get(f.actor).id;
  const who={owner:'worker',connection,generation:0,catchUp:true};
  const one=await f.user('send',{room_id:f.room,text:'first'});
  f.due();
  const automated=(await f.history(r))[0].message_id;
  await f.user('send',{room_id:f.room,text:'third'});
  const read=after=>f.store.deliveryView(f.actor,{after},true,{...who,catchUp:false}).messages.map(m=>m.id);
  assert.deepEqual(read(0),[one.message_id]);
  assert.deepEqual(read(one.message_id),[automated]);
  const stranger=f.store.deliveryView(f.actor,{message_id:automated},true,{...who,connection:'wrong'});
  assert.equal(stranger.messages.length,0);
});

test('replaying an approval never persists the password or requires a second confirmation',async t=>{
  const {call,initial,db}=await lab(t);
  const draft=await call('',initial);
  const fields={action:'enable',expected_version:draft.version,password:randomUUID(),operation_id:randomUUID()};
  const first=await call('/'+draft.id+'/actions',fields,200,true,true);
  assert.deepEqual(await call('/'+draft.id+'/actions',fields),first);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM automation_replays').all()).includes(fields.password));
});

test('a delayed scheduler cannot leave an expired prompt open for pickup',async t=>{
  const f=await lab(t);
  const r=await f.enable();
  f.due();
  const [{message_id}]=await f.history(r);
  f.fake.now+=16*60000;
  const connection=f.db.prepare('SELECT id FROM work_connections WHERE actor=?').get(f.actor).id;
  const view=f.store.deliveryView(f.actor,{message_id},true,{owner:'reader',connection,generation:0,catchUp:true});
  assert.equal(view.messages.length,0);
});

test('unattended external sending requires an explicit paired receiver capability before approval',async t=>{
  const f=await lab(t);
  const d=await f.call('',f.initial);
  f.db.exec("DELETE FROM work_event_links");
  await f.act(d,'enable',{},409,true,true);
});

test('reachability restored after an outage never silently re-enables an expired dispatch',async t=>{
  const f=await lab(t);
  await f.enable();
  f.due();
  f.fake.now+=16*60000;
  f.db.prepare('UPDATE work_event_links SET expires=?').run(f.fake.now+5000);
  await f.service.deliver();
  assert.equal(f.fake.calls.length,0);
});

test('a scheduled text does not enqueue another route through enabled mail backup',async t=>{
  const f=await lab(t);
  const {initMail}=await import('../dist/work-mail.js');
  initMail(f.db);
  const m=await f.user('send',{room_id:f.room,text:'mail test'});
  f.db.prepare(`INSERT INTO work_mail_routes(actor,enabled,account_id,sender_key,recipient,masked,delay_seconds,verified_at,test_msg)
    VALUES(?,1,'id','key',X'01','masked',60,?,?)`).run(f.actor,f.fake.now-1,m.message_id);
  await f.enable();
  f.due();
  assert.equal(f.db.prepare('SELECT count(*) n FROM work_mail_pending').get().n,0);
});

test('a scheduled prompt is not returned by ordinary snapshot, historical links or the legacy inbox',async t=>{
  const f=await lab(t);
  const r=await f.enable();
  f.due();
  const [{message_id}]=await f.history(r);
  const query=input=>f.store.call(f.actor,input);
  const visible=await f.store.call('user',{action:'snapshot',room_id:f.room});
  assert.ok(visible.messages.some(m=>m.id===message_id));
  for(const input of [{action:'snapshot',room_id:f.room},{action:'read_chat',session_id:f.room},
    {action:'snapshot',inbox_message_id:message_id}]){
    const result=await query(input);
    assert.equal(JSON.stringify(result).includes(f.initial.target.text),false,input.action);
  }
});

test('a private turn exceeding the configured bot chain is held without creating a delivery',async t=>{
  const f=await lab(t);
  const r=await f.enable();
  const m=await f.user('send',{room_id:f.room,text:'prior'});
  f.db.exec('UPDATE work_preferences SET max_chain=1');
  f.db.prepare('UPDATE messages SET depth=1 WHERE id=?').run(m.message_id);
  f.due();
  const [run]=await f.history(r);
  assert.equal(run.reason,'chain');
  assert.equal(run.message_id,null);
});

test('the isolated dashboard cannot stage or enable external messages even with explicit consent',async t=>{
  const f=await lab(t);
  const r=await f.call('',f.initial);
  const req=Object.assign(Readable.from([JSON.stringify({action:'enable',expected_version:r.version,operation_id:randomUUID()})]),{method:'POST'});
  let status;
  await serveWork(f.store,new URL('http://localhost/api/work/automations/'+r.id+'/actions'),req,
    {writeHead(s){status=s},end(){}},true,()=>true,()=>true,false);
  assert.equal(status,403);
});

test('a legacy subscriber is not evidence of a compatible sender',async t=>{
  const f=await fixture(t);
  process.env.UNION_MCP_WAKE_COORDINATION='observe';
  try{await f.run('events/subscribe',params())}
  finally{process.env.UNION_MCP_WAKE_COORDINATION='enforce'}
  const {changeRule,installScheduler}=await import('../dist/scheduler/store.js');
  installScheduler(f.db);
  const draft=changeRule(f.db,undefined,'create',{title:'demo',trigger:{type:'interval',minutes:10,start:f.fake.now+5000},
    operation_id:randomUUID(),limit:3,expires:f.fake.now+60000,target:{actor:f.actor,room:f.room,text:'ping'}},true);
  assert.throws(()=>changeRule(f.db,draft.id,'action',{action:'enable',expected_version:1,operation_id:randomUUID()},true,()=>true,true),{code:'INACTIVE_TARGET'});
});

test('a copied database in a preview cannot dispatch an already approved private message',async t=>{
  const f=await lab(t);
  const rule=await f.enable();
  f.fake.now+=1000;
  tick(f.db,'isolated',f.fake.now,()=>true,false);
  assert.equal((await f.history(rule))[0].reason,'isolated');
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM messages WHERE sender_id='automation'").get().n,0);
});

test('a late answer cannot complete a delivery whose deadline elapsed before the scheduler woke',async t=>{
  const f=await lab(t);
  const rule=await f.enable();
  f.due();
  const [{message_id}]=await f.history(rule);
  take(f.db,f.actor,'reader',[message_id]);
  f.fake.now+=16*60000;
  await assert.rejects(f.store.call(f.actor,{action:'send',reply_to:message_id,room_id:f.room,text:'late',ack_reply:true,
    operation_id:randomUUID()},undefined,false,undefined,'reader'),{code:'INVALID_ARGUMENT'});
  tick(f.db,'controller');
  assert.equal((await f.history(rule)).at(-1).state,'timed_out');
});

test('two rules for the same bot cannot start simultaneous conversations or charge twice',async t=>{
  const f=await lab(t);
  const rules=[await f.enable(),await f.enable()];
  f.due();
  const runs=await Promise.all(rules.map(r=>f.history(r)));
  assert.deepEqual(runs.map(([row])=>row.state).sort(),['dispatched','held']);
  assert.equal(runs.flat().find(row=>row.state==='held').reason,'busy');
  assert.equal(f.db.prepare('SELECT sum(used) n FROM automation_rules').get().n,1);
});

test('a private reminder exposes its source to the owner and links a redacted timeline with no speculative completion',async t=>{
  const key='UNION_MCP_WORK_TIMING',prior=process.env[key];
  process.env[key]='1';
  t.after(()=>{if(prior===undefined)delete process.env[key];else process.env[key]=prior});
  const f=await lab(t);
  const r=await f.enable();
  f.due();
  const [run]=await f.history(r);
  const {timingReport}=await import('../dist/work-timing.js');
  const report=timingReport(f.db,f.actor);
  const item=report.deliveries.find(row=>row.msg===run.message_id);
  assert.equal(item.automation.planned,run.scheduled_at);
  assert.equal(item.automation.queued,run.queued_at);
  assert.equal(item.automation.completed,null);
  assert.equal(item.automation.step,1);
  for(const id of [r.id,r.title,r.target.text,run.id,f.actor,f.room])assert.ok(!JSON.stringify(report).includes(id));
  const byUser=await f.store.call('user',{action:'snapshot',room_id:f.room});
  assert.deepEqual({...byUser.messages.find(m=>m.id===run.message_id).automation},{rule_id:r.id,run_id:run.id,title:r.title});
  await f.act(r,'cancel',{run_id:run.id});
  const stopped=timingReport(f.db,f.actor).deliveries.find(row=>row.msg===run.message_id);
  assert.equal(stopped.automation.stop,'stopped');
  assert.ok(stopped.automation.completed);
});

test('deleting the conversation forgets an automation prompt, including the replay cache',async t=>{
  const f=await lab(t);
  const r=await f.enable();
  f.due();
  await f.user('delete_chat',{session_id:f.room});
  assert.equal(f.db.prepare('SELECT count(*) n FROM automation_targets WHERE rule_id=?').get(r.id).n,0);
  assert.equal(f.db.prepare('SELECT count(*) n FROM automation_replays WHERE rule_id=? AND result IS NOT NULL').get(r.id).n,0);
  assert.equal(f.db.prepare('SELECT state FROM automation_rules WHERE id=?').get(r.id).state,'deleted');
  assert.equal((await f.call('')).rules.length,0);
});

test('stale sender capabilities are removed on unpairing',async t=>{
  const f=await lab(t);
  const count=()=>f.db.prepare('SELECT count(*) n FROM work_scheduled_senders WHERE actor=?').get(f.actor).n;
  assert.equal(count(),1);
  f.db.exec('DELETE FROM work_connections');
  assert.equal(count(),0);
});

test('an uncoordinated worker cannot read an automated prompt even through a paired identity',async t=>{
  const f=await lab(t);
  const r=await f.enable();
  f.due();
  const [{message_id}]=await f.history(r);
  const connection=f.db.prepare('SELECT id FROM work_connections WHERE actor=?').get(f.actor).id;
  process.env.UNION_MCP_WAKE_COORDINATION='observe';
  try{
    const view=f.store.deliveryView(f.actor,{message_id},true,{owner:'reader',connection,generation:0,catchUp:true});
    assert.equal(view.messages.length,0);
  }finally{process.env.UNION_MCP_WAKE_COORDINATION='enforce'}
});

test('an environment-only work preview cannot send manual messages even after its environment is restored',async t=>{
  const {createDashboardRoutes}=await import('../dist/dashboard-routes.js');
  const f=await lab(t);
  const r=await f.enable();
  const prior=process.env.UNION_MCP_WORK_PREVIEW;
  t.after(()=>{if(prior===undefined)delete process.env.UNION_MCP_WORK_PREVIEW;else process.env.UNION_MCP_WORK_PREVIEW=prior});
  process.env.UNION_MCP_WORK_PREVIEW='1';
  const route=createDashboardRoutes({work:f.store,port:()=>55896,auth:{getSession:()=>({csrfToken:'test'})}});
  async function manual(){
    const url=new URL('http://127.0.0.1:55896/api/work/automations/'+r.id+'/actions');
    const req=Object.assign(Readable.from([JSON.stringify({action:'run',operation_id:randomUUID(),expected_version:r.version})]),
      {method:'POST',socket:{remoteAddress:'127.0.0.1'},headers:{host:url.host,origin:url.origin,'x-union-csrf':'test'}});
    let status,result;
    await route(req,{writeHead(s){status=s},end(s){result=JSON.parse(s)}},url);
    assert.equal(status,403);
    return result.code;
  }
  assert.equal(await manual(),'PREVIEW_ONLY');
  delete process.env.UNION_MCP_WORK_PREVIEW;
  assert.equal(await manual(),'PREVIEW_ONLY');
  assert.equal((await f.history(r)).length,0);
});

test('LAN clients see private run status but cannot recover a private destination or prompt',async t=>{
  const f=await lab(t);
  const draft=await f.call('',{...f.initial,title:f.initial.target.text});
  const r=await f.act(draft,'enable',{},200,true,true);
  f.due();
  const listing=await f.call('',null,200,false);
  const detail=await f.call('/'+r.id,null,200,false);
  const history=await f.call('/'+r.id+'/runs',null,200,false);
  const paused=await f.act(r,'pause',{},200,false);
  for(const value of [listing,detail,history,paused]){
    for(const secret of [f.initial.target.text,f.actor,f.room])assert.ok(!JSON.stringify(value).includes(secret));
  }
  assert.equal(detail.private_target,true);
  assert.equal(history.runs[0].state,'dispatched');
  assert.equal(paused.state,'paused');
  assert.equal((await f.call('/'+r.id)).target.text,f.initial.target.text);
});

test('replacing a private target keeps the replay tombstone but forgets the old prompt',async t=>{
  const f=await lab(t);
  const body={...f.initial,operation_id:randomUUID()};
  const draft=await f.call('',body);
  await f.call('/'+draft.id,{title:'local',trigger:body.trigger,expected_version:draft.version});
  await f.user('delete_chat',{session_id:f.room});
  assert.equal((await f.call('',body,409)).code,'OPERATION_CONFLICT');
  assert.equal(f.db.prepare('SELECT result FROM automation_replays WHERE op=?').get(body.operation_id).result,null);
});

test('a paused external delivery must be resumed from the host even if its destination is unchanged',async t=>{
  const f=await lab(t);
  const rule=await f.enable();
  const paused=await f.act(rule,'pause',{},200,false);
  await f.act(paused,'enable',{},403,false);
  assert.equal((await f.call('/'+rule.id)).state,'paused');
  assert.equal((await f.act(paused,'enable')).state,'active');
});

test('a formerly private rule retains title privacy after conversion to a local reminder',async t=>{
  const f=await lab(t);
  const {trigger,target}=f.initial;
  const title=target.text;
  const rule=await f.call('',{...f.initial,title});
  // Interrupted upgrade: table creation succeeded, but no old target was backfilled.
  f.db.prepare('DELETE FROM automation_private WHERE rule_id=?').run(rule.id);
  const {installTargets}=await import('../dist/scheduler/private.js');
  installTargets(f.db);
  assert.equal(f.db.prepare('SELECT rule_id FROM automation_private WHERE rule_id=?').get(rule.id)?.rule_id,rule.id);
  const local=await f.call('/'+rule.id,{title,trigger,expected_version:rule.version});
  assert.equal(local.title,title);
  assert.equal(local.target,undefined);
  assert.equal((await f.call('/'+rule.id,null,200,false)).title,'');
  assert.ok(!JSON.stringify(await f.call('',null,200,false)).includes(title));
  await f.call('/'+rule.id,{title:'changed',trigger,expected_version:local.version},403,false);
});
