import {confirmEventClient,pairInbox} from './work-event-fixture.mjs';
import './enable-work.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mkdtempSync,rmSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {UnionHost} from '../dist/host.js';
import {changeConnection} from '../dist/work-connections.js';
import {WorkStore} from '../dist/work-store.js';
import {recordRetrieval} from '../dist/work-receipts.js';
import {initMail,changeMail,tickMail,removeMailAccount,mailSettings} from '../dist/work-mail.js';
import {handling,markReminder} from '../dist/work-handling.js';
import {mute} from '../dist/work-recovery.js';
async function setup(t,file=':memory:'){
  const store=new WorkStore(file),db=store.db;
  t.after(()=>{if(db.isOpen)store.close()});
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const advance=ms=>{now+=ms};
  const call=(actor,action,input={})=>store.call(actor,{action,operation_id:randomUUID(),...input});
  const user=(action,input)=>call('user',action,input);
  const {agent_id}=await user('pair',{name:'Bot'});
  const {room_id}=await user('room',{peer_id:agent_id});
  const post=async(room=room_id)=>(await user('send',{room_id:room,text:'private text'})).message_id;
  initMail(db);
  const state={waiting:false,offline:false,auth:'valid'};
  const sent=[];
  const send=async(id,to,guard,notice)=>{
    assert.ok(guard());
    sent.push({id,to,...notice});
    return 'sent';
  };
  const input={action:'test',agent_id,account_id:randomUUID(),to:'bot@example.com'};
  const change=(action,args={},deliver=send)=>changeMail(db,{agent_id,action,...args},deliver,()=>state,'sender@example.com');
  const route=()=>mailSettings(db).routes[0];
  const tick=(deliver=send)=>tickMail(db,deliver,()=>state);
  const verify=async(notice=sent[0])=>{
    const {message_id,code}=notice;
    const {messages}=await call(agent_id,'get',{message_id});
    const dm=messages.find(m=>m.id===message_id);
    assert.ok(dm);
    recordRetrieval(db,agent_id,[message_id]);
    assert.ok(!dm.text.includes(input.to));
    const suffix=dm.text.match(/[a-f0-9]{6}$/)[0];
    return call(agent_id,'send',{room_id,reply_to:message_id,ack_reply:true,text:code+suffix});
  };
  async function enable(){
    await change('test',input);
    assert.equal(sent.length,1);
    await verify();
    await change('enable');
    assert.equal(route().enabled,true);
    sent.length=0;
  }
  return {db,store,advance,user,call,agent_id,post,room_id,state,sent,input,change,route,tick,verify,enable};
}
test('mail receipts do not leave phantom unread alerts, even after attempt retention',async t=>{
  const {store,change,input,agent_id,call,advance,tick,post}=await setup(t);
  await change('test',input);
  assert.equal(store.hint(agent_id),0);
  advance(31*86400000);
  await tick();
  const msg=await post();
  assert.deepEqual((await call(agent_id,'wait')).messages.map(m=>m.id),[msg]);
  assert.equal(store.hint(agent_id),1);
});
test('a sent test and a real Bot inbox read are insufficient without the mail-only code',async t=>{
  const {db,change,input,sent,route,agent_id,call,verify}=await setup(t);
  await change('test',input);
  assert.equal(sent.length,1);
  assert.ok(!JSON.stringify(route()).includes(input.to));
  const notice=sent[0];
  assert.equal(notice.kind,'test');
  assert.match(notice.code,/^[0-9a-f]{6}$/);
  assert.equal(db.prepare('SELECT count(*) n FROM work_notifications').get().n,0);
  await call(agent_id,'get',{message_id:notice.message_id});
  recordRetrieval(db,agent_id,[notice.message_id]);
  assert.equal(route().verified_at,null);
  assert.equal(route().enabled,false);
  await assert.rejects(change('enable'));
  await verify();
  assert.equal(route().verified_at,Date.now());
  assert.equal(route().enabled,false);
  await change('enable');
  assert.equal(route().enabled,true);
  assert.ok(!('code' in route()));
});
test('unsubscribed Bot batches new deliveries from first arrival, skips historical and read mail',async t=>{
  const {db,user,post,enable,advance,tick,sent,route,call,agent_id}=await setup(t);
  await post();
  await enable();
  const {room_id}=await user('room',{members:[agent_id],name:'general'});
  const first=await post(room_id);
  advance(59999);
  await post(room_id);
  await tick();
  assert.equal(sent.length,0);
  advance(1);
  await Promise.all([tick(),tick()]);
  assert.equal(sent.length,1);
  assert.equal(sent[0].message_id,first);
  assert.equal(sent[0].kind,'unread');
  assert.ok(!JSON.stringify(sent).includes('private text'));
  assert.equal(route().used,2);
  const {messages}=await call(agent_id,'wait');
  recordRetrieval(db,agent_id,messages.map(m=>m.id));
  advance(300000);
  await tick();
  assert.equal(sent.length,1);
});
test('email backup skips event verification messages and still sends ordinary mail',async t=>{
  const {store,agent_id,room_id,enable,advance,post,tick,sent}=await setup(t);
  await enable();
  const text='Union MCP · Wake test. Reply to this message within 120 seconds with only this code: 012345abcdef';
  store.sendWakeTest(agent_id,room_id,text);
  advance(120000);
  const message=await post();
  advance(60000);
  await tick();
  assert.deepEqual(sent.map(n=>n.message_id),[message]);
});
test('verification rejects invalid recipients, tampering, expiry, replay and unconfirmed results',async t=>{
  const {db,input,change,sent,advance,route,verify,call,agent_id,room_id}=await setup(t);
  for(const to of ['x@example.com\r\nBcc:a@example.com','a@b.c,other@b.c','invalid'])
    await assert.rejects(change('test',{...input,to}));
  for(const delay_seconds of [0,9,3601,1.5,'60'])await assert.rejects(change('test',{...input,delay_seconds}));
  assert.equal(sent.length,0);
  await change('test',input);
  const [old]=sent;
  const oldText=(await call(agent_id,'get',{message_id:old.message_id})).messages[0].text;
  recordRetrieval(db,agent_id,[old.message_id]);
  await call(agent_id,'send',{room_id,reply_to:old.message_id,text:old.code+'xxxxxx'});
  assert.equal(route().verified_at,null);
  advance(600000);
  await assert.rejects(change('enable'));
  await change('test',{...input,to:'other@example.org'});
  await call(agent_id,'send',{room_id,reply_to:old.message_id,text:old.code+oldText.slice(-6)});
  await assert.rejects(change('enable'));
  advance(600000);
  await verify(sent[1]);
  await assert.rejects(change('enable'));
  await change('test',input,async()=>{throw Error('private provider details')});
  assert.equal(route().last_result,'unknown');
  assert.equal(JSON.stringify(route()).includes('private provider details'),false);
});
test('mute, reply, disable and account removal invalidate an already reserved dispatch',async t=>{
  const {db,agent_id,room_id,enable,post,tick,state,input,route,change}=await setup(t);
  await enable();
  state.offline=true;
  async function race(stop){
    const msg=await post();
    const checks=[];
    await tick(async(id,to,guard)=>{
      checks.push(guard());
      await stop(msg);
      checks.push(guard());
      return 'cancelled';
    });
    assert.deepEqual(checks,[true,false]);
  }
  await race(msg=>recordRetrieval(db,agent_id,[msg]));
  await race(()=>mute(db,agent_id,room_id,true));
  mute(db,agent_id,room_id,false);
  await race(()=>change('disable'));
  await change('enable');
  await race(()=>removeMailAccount(db,input.account_id));
  assert.equal(route(),undefined);
});
test('disabling the route during a read reminder returns the claim to the remaining paths',async t=>{
  const {agent_id,db,enable,post,advance,tick,change}=await setup(t);
  await enable();
  const msg=await post();
  recordRetrieval(db,agent_id,[msg]);
  advance(120000);
  await tick(async(id,to,guard)=>{
    await change('disable');
    return guard()?'sent':'cancelled';
  });
  assert.equal(markReminder(db,agent_id,msg),true);
});
test('a one-shot wake closing after dispatch still gives the bot its configured pickup window',async t=>{
  const {db,agent_id,room_id,enable,post,advance,tick,state,sent}=await setup(t);
  pairInbox(db,agent_id,'https://union.example.invalid');
  await enable();
  const {wakeState}=await import('../dist/work-wake.js');
  wakeState(db,agent_id);
  db.prepare(`INSERT INTO work_wake(actor,expires,kinds) VALUES(?,?,'["work.direct_message"]')`)
    .run(agent_id,Date.now()+600000);
  const msg=await post();
  assert.equal(db.prepare('UPDATE work_wake_pending SET attempts=1 WHERE actor=? AND msg=?').run(agent_id,msg).changes,1);
  const log=db.prepare(`INSERT INTO work_event_logs(actor,msg,kind,room,subscription,created,sent_at,attempts)
    VALUES(?,?,'work.direct_message',?,?,?,?,1)`);
  log.run(agent_id,msg,room_id,'one-shot',Date.now(),Date.now());
  for(let i=0;i<101;i++)log.run(agent_id,msg,room_id,'queued-'+i,Date.now()+1,null);
  assert.equal(db.prepare('SELECT 1 FROM work_event_logs WHERE sent_at IS NOT NULL').get(),undefined);
  db.prepare('DELETE FROM work_wake WHERE actor=?').run(agent_id);
  db.prepare(`INSERT INTO work_wake(actor,expires,kinds) VALUES(?,?,'["work.direct_message"]')`)
    .run(agent_id,Date.now()+600000);
  state.offline=true;
  advance(900);
  await tick();
  assert.equal(sent.length,0);
  advance(59100);
  await tick();
  assert.equal(sent.length,1);
  assert.equal(sent[0].message_id,msg);
});
test('a live Muse receiver blocks only read recovery and its loss allows one fallback',async t=>{
  const {db,post,agent_id,enable,advance,tick,sent}=await setup(t);
  const origin='https://union.example.invalid',receiver='wss://wake.example.invalid';
  const settings={UNION_MCP_WORK_ORIGIN:origin,UNION_MCP_WORK_WAKE_ORIGIN:receiver,UNION_MCP_WORK_WAKE_PORT:'23456'};
  for(const [name,value] of Object.entries(settings)){
    const prior=process.env[name];
    process.env[name]=value;
    t.after(()=>{if(prior===undefined)delete process.env[name];else process.env[name]=prior});
  }
  const {wakeState}=await import('../dist/work-wake.js');
  pairInbox(db,agent_id,origin,'proof');
  await enable();
  wakeState(db,agent_id);
  const now=Date.now();
  db.prepare(`INSERT INTO work_wake(actor,digest,origin,subscription,expires,live,kinds)
    VALUES(?,'sample',?,'sub',?,?,'["work.direct_message"]')`).run(agent_id,receiver,now+600000,now+200000);
  const msg=await post();
  advance(60000);
  await tick();
  assert.equal(sent[0].kind,'unread');
  recordRetrieval(db,agent_id,[msg]);
  advance(120000);
  assert.ok(wakeState(db,agent_id).wake.connected);
  await tick();
  assert.equal(sent.length,1);
  advance(20000);
  await tick();
  assert.equal(sent.length,2);
  assert.equal(sent[1].kind,'resume');
  assert.equal(handling(db,agent_id,msg).resume,false);
});
test('only a stalled addressed read without native transport gets one shared reminder',async t=>{
  const {db,post,enable,advance,tick,sent,agent_id,room_id}=await setup(t);
  confirmEventClient(db,agent_id);
  await enable();
  const msg=await post();
  recordRetrieval(db,agent_id,[msg]);
  advance(119999);
  await tick();
  assert.equal(sent.length,0);
  advance(1);
  assert.ok(handling(db,agent_id,msg).resume);
  db.prepare('UPDATE work_reads SET replying_until=? WHERE actor=? AND msg=?').run(Date.now()+60000,agent_id,msg);
  await Promise.all([tick(),tick()]);
  assert.equal(sent.length,1);
  assert.equal(sent[0].kind,'resume');
  assert.equal(markReminder(db,agent_id,msg),false);
  advance(300000);
  await tick();
  assert.equal(sent.length,1);
  db.prepare(`INSERT INTO work_event_links(ticket,actor,kind,id,room,expires) VALUES('t',?,'work.direct_message','sub',?,?)`)
    .run(agent_id,room_id,Date.now()+1200000);
  const second=await post();
  advance(60000);
  await tick();
  assert.equal(sent[1].kind,'unread');
  recordRetrieval(db,agent_id,[second]);
  advance(300000);
  await tick();
  assert.equal(sent.length,2);
  assert.equal(markReminder(db,agent_id,second),true);
});
test('shared sender quota survives duplicate credentials and removal without sharing credential IDs',async t=>{
  const {db,input}=await setup(t);
  const dispatch=async (id,from)=>changeMail(db,{...input,account_id:id},async()=>'sent',()=>({auth:'valid'}),from);
  await dispatch(input.account_id,'Sender@example.com');
  const row=db.prepare('SELECT sender_key FROM work_mail_attempts').get();
  assert.notEqual(row.sender_key,'sender@example.com');
  const add=db.prepare("INSERT INTO work_mail_attempts(actor,sender_key,created,result,kind) VALUES(?,?,?,'sent','test')");
  for(let n=0;n<99;n++)add.run('other'+n,row.sender_key,Date.now());
  await assert.rejects(dispatch(randomUUID(),'sender@example.com'),/quota/);
  removeMailAccount(db,input.account_id);
  await assert.rejects(dispatch(randomUUID(),'sender@example.com'),/quota/);
  await dispatch(randomUUID(),'independent@example.com');
});
test('adaptive delay, rolling quota and recovery after unknown send survive repeated setup',async t=>{
  const {db,post,enable,advance,tick,sent,agent_id,state,route}=await setup(t);
  await enable();
  state.waiting=true;
  state.offline=true;
  await post();
  await tick();
  assert.equal(sent.length,0);
  state.waiting=false;
  state.auth='unknown';
  await tick();
  assert.equal(sent.length,0);
  state.auth='invalid';
  advance(60000);
  await tick();
  assert.equal(sent.length,0);
  state.auth='valid';
  await tick(async()=>{throw Error('provider timed out')});
  assert.equal(route().last_result,'unknown');
  for(let i=0;i<18;i++){
    initMail(db);
    await post();
    advance(([5,15,30][i]??60)*60000-1);
    await tick();
    assert.equal(sent.length,i);
    advance(1);
    await tick();
    assert.equal(sent.length,i+1);
  }
  assert.equal(route().used,20);
  assert.equal(route().next_at,db.prepare('SELECT min(created) first FROM work_mail_attempts').get().first+86400000);
  advance(3600000);
  await tick();
  assert.equal(sent.length,18);
  assert.ok(db.prepare("SELECT 1 FROM delivery WHERE actor=? AND state='stored'").get(agent_id));
});
test('a second connection sees an unknown reservation and a restart keeps the cooldown and daily count',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'union-mail-'));
  const file=join(dir,'fixture.db');
  const {store,enable,post,advance,tick,state,input}=await setup(t,file);
  const second=new WorkStore(file);
  let reopened;
  t.after(()=>{
    if(second.db.isOpen)second.close();
    if(reopened?.db.isOpen)reopened.close();
    rmSync(dir,{recursive:true,force:true});
  });
  await enable();
  await post();
  advance(60000);
  let count=0,observed;
  const send=async(id,to,guard)=>{
    if(!guard()||id!==input.account_id||to!==input.to)return 'cancelled';
    count++;
    observed=mailSettings(second.db).routes[0].last_result;
    return 'unknown';
  };
  await Promise.all([tick(send),tickMail(second.db,send,()=>state)]);
  assert.equal(count,1);
  assert.equal(observed,'unknown');
  store.close();second.close();
  reopened=new WorkStore(file);
  advance(299999);
  await tickMail(reopened.db,send,()=>state);
  assert.equal(count,1);
  assert.equal(mailSettings(reopened.db).routes[0].used,2);
  advance(1);
  await tickMail(reopened.db,send,()=>state);
  assert.equal(count,2);
});
test('a cancelled early dispatch keeps the original deadline and a completed batch resets backoff',async t=>{
  const {db,agent_id,enable,post,advance,tick,state,sent,route}=await setup(t);
  await enable();
  const first=await post();
  state.offline=true;
  await tick(async(id,to,guard)=>{
    state.waiting=true;
    return guard()?'sent':'cancelled';
  });
  assert.equal(route().last_result,'cancelled');
  assert.equal(route().used,1);
  assert.equal(route().next_at,Date.now()+60000);
  advance(60000);
  await tick();
  assert.equal(sent.length,1);
  recordRetrieval(db,agent_id,[first]);
  await post();
  advance(60000);
  await tick();
  assert.equal(sent.length,2);
});
test('a delayed test cannot validate a removed, disabled or expired route',async t=>{
  const {change,input,route,advance,sent,verify,tick}=await setup(t);
  await change('test',input);
  await change('disable');
  assert.equal(route().expires_at,null);
  await verify();
  assert.equal(route().verified_at,null);
  await change('test',input);
  advance(600000);
  await tick();
  await assert.rejects(change('enable'));
  await change('remove');
  assert.equal(route(),undefined);
  assert.equal(sent.length,2);
});
test('mute, archive, credential rotation and 24-hour expiry cannot replay deferred mail',async t=>{
  const {db,post,agent_id,room_id,change,enable,advance,tick,state,sent,user,route}=await setup(t);
  await enable();
  state.auth='invalid';
  await post();
  mute(db,agent_id,'',true);
  await post();
  mute(db,agent_id,'',false);
  await post();
  await user('edit_room',{room_id,archived:true});
  await user('edit_room',{room_id,archived:false});
  await post();
  await change('disable');
  state.auth='valid';
  await change('enable');
  advance(60000);
  await tick();
  assert.equal(sent.length,0);
  await post();
  advance(86400000);
  await tick();
  assert.equal(sent.length,0);
  assert.equal(route().used,0);
  await post();
  await user('rotate',{agent_id});
  assert.equal(route(),undefined);
  assert.equal(db.prepare('SELECT count(*) n FROM work_mail_pending').get().n,0);
});
test('a stopped plan cannot trigger mail, even if its delivery remains stored',async t=>{
  const {user,agent_id,room_id,enable,advance,tick,sent}=await setup(t);
  await enable();
  const task=await user('task',{agent_id,room_id,title:'example'});
  await user('stop',{task_id:task.task_id});
  advance(60000);
  await tick();
  assert.equal(sent.length,0);
});
test('a synthetic reply that creates its own read receipt does not prove a prior retrieval',async t=>{
  const {db,change,input,sent,agent_id,room_id,call,route}=await setup(t);
  await change('test',input);
  const {message_id,code}=sent[0];
  const text=code+db.prepare('SELECT text FROM messages WHERE id=?').get(message_id).text.slice(-6);
  await call(agent_id,'send',{room_id,reply_to:message_id,text});
  assert.ok(db.prepare('SELECT 1 FROM work_reads WHERE msg=? AND actor=?').get(message_id,agent_id));
  assert.equal(route().verified_at,null);
});
test('a native subscription created during dispatch cancels the email resume without losing ownership',async t=>{
  const {agent_id,db,enable,post,room_id,advance,tick,route}=await setup(t);
  confirmEventClient(db,agent_id);
  await enable();
  const msg=await post();
  recordRetrieval(db,agent_id,[msg]);
  advance(120000);
  await tick(async(id,to,guard)=>{
    db.prepare(`INSERT INTO work_event_links(ticket,actor,kind,id,room,expires) VALUES('tk',?,'work.direct_message','sub',?,?)`)
      .run(agent_id,room_id,Date.now()+120000);
    return guard()?'sent':'cancelled';
  });
  assert.equal(route().last_result,'cancelled');
  assert.ok(markReminder(db,agent_id,msg));
});
test('a paired MCP host must read the real Union test and send both halves before enablement',async t=>{
  const cwd=mkdtempSync(join(tmpdir(),'union-mail-proof-'));
  const file=join(cwd,'fixture.db');
  const {db,change,input,route,sent,agent_id,room_id}=await setup(t,file);
  const previous=process.env.UNION_MCP_WORK_DB;
  process.env.UNION_MCP_WORK_DB=file;
  const host=new UnionHost({stateDirectory:join(cwd,'state'),harnessDirectory:fileURLToPath(new URL('../harness/',import.meta.url))});
  t.after(async()=>{
    await host.shutdown();
    if(previous===undefined)delete process.env.UNION_MCP_WORK_DB;
    else process.env.UNION_MCP_WORK_DB=previous;
    rmSync(cwd,{recursive:true,force:true,maxRetries:3});
  });
  const origin='https://example.invalid';
  const {url,bot}=pairInbox(db,agent_id,origin,'proof');
  await change('test',input);
  const [{message_id,code}]=sent;
  const scheduled=await host.work.open({action:'open',task:'Scheduled inbox',mode:'work',cwd,inbox_after:0},undefined,bot);
  assert.equal(scheduled.work.messages.length,0,'Scheduled inbox must leave the receipt for the matching email');
  const {letter}=await import('../dist/mail-transport.js');
  const mail=letter('from@example.org',input.to,sent[0]).raw;
  assert.ok(mail.includes('inbox_message_id='+message_id));
  assert.match(mail,/receipt/i);
  const {work,context_id}=await host.work.open({action:'open',task:'Verify mail',mode:'work',cwd,inbox_message_id:message_id},undefined,bot);
  assert.equal(work.messages.length,1);
  assert.equal(work.messages[0].id,message_id);
  assert.equal(route().verified_at,null);
  await host.work.call({context_id,action:'send',room_id,reply_to:message_id,ack_reply:true,
    text:code+work.messages[0].text.slice(-6),operation_id:randomUUID()});
  await change('enable');
  assert.ok(route().enabled);
  assert.ok(changeConnection(db,origin,{action:'revoke',agent_id,url}));
  assert.equal(route(),undefined);
});

test('a stopped or unconfirmed native wake also blocks a separately enabled mail backup',async t=>{
  const {db,agent_id,enable,post,advance,tick,sent}=await setup(t);
  confirmEventClient(db,agent_id);
  await enable();
  for(const status of ['unknown','refused','stopped','reserved','retry','failed']){
    const msg=await post();
    assert.equal(db.prepare('UPDATE work_wake_decisions SET state=? WHERE actor=? AND msg=?')
      .run(status,agent_id,msg).changes,1);
  }
  advance(120001);
  await tick();
  assert.equal(sent.length,0);
});
