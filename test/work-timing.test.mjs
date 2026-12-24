import './enable-work.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './work-handling-fixture.mjs';
import {serveWork} from '../dist/dashboard-work.js';

function enabled(t){
  const key='UNION_MCP_WORK_TIMING', prior=process.env[key];
  process.env[key]='1';
  t.after(()=>{if(prior===undefined)delete process.env[key];else process.env[key]=prior});
}
async function report({store,actor},local=true,query=''){
  const url=new URL('http://localhost/api/work/events?summary=timing&agent_id='+actor+query);
  let status,value;
  const res={writeHead(code,headers){status=code;assert.equal(headers['Cache-Control'],'no-store')},end(body){value=JSON.parse(body)}};
  await serveWork(store,url,{method:'GET'},res,local,()=>false);
  return {status,value};
}

test('diagnostics are opt-in, local only and require a single explicit Bot',async t=>{
  enabled(t);
  const f=await fixture(t);
  delete process.env.UNION_MCP_WORK_TIMING;
  assert.equal((await report(f)).status,404);
  process.env.UNION_MCP_WORK_TIMING='1';
  assert.equal((await report(f,false)).status,403);
  assert.equal((await report(f,true,'&agent_id=x')).status,400);
  assert.equal((await report({...f,actor:'missing'})).status,404);
});
test('a real inbox retrieval, acknowledgement and reply are separate observations without payload or credentials',async t=>{
  enabled(t);
  const f=await fixture(t);
  const published=Date.now();
  const id=await f.send({text:'sensitive-content'});
  f.advance(210);
  const {context_id}=await f.open({inbox_message_id:id});
  const select=async()=>{
    const {status,value}=await report(f);
    assert.equal(status,200);
    assert.ok(Array.isArray(value.deliveries));
    assert.doesNotMatch(JSON.stringify(value),new RegExp(['sensitive-content',f.actor,f.room_id,context_id,'https:'].join('|')));
    assert.equal(value.deliveries.length,1);
    return value.deliveries[0];
  };
  const read=await select();
  assert.equal(read.msg,id);
  assert.equal(read.published,published);
  assert.equal(read.retrieved,published+210);
  assert.equal(read.acknowledged,null);
  assert.equal(read.replied,null);
  assert.equal(read.retrieval_calls,1);
  assert.equal(read.path,'open');
  assert.equal(read.notify_accepted,null);
  f.advance(510);
  await f.reply(context_id,id);
  const done=await select();
  // SQLite's acknowledgement trigger uses the host clock, not mocked JS time.
  assert.ok(Number.isSafeInteger(done.acknowledged));
  assert.equal(done.acknowledged,f.db.prepare('SELECT acknowledged_at FROM work_reads WHERE msg=? AND actor=?').get(id,f.actor).acknowledged_at);
  assert.equal(done.replied,published+720);
  assert.equal(done.reply_after_pickup_ms,510);
  assert.deepEqual((await report({...f,actor:f.other.agent_id})).value.deliveries,[]);
});

test('wait coverage uses room and cursor, not the presence of an online Bot',async t=>{
  enabled(t);
  const f=await fixture(t);
  const pending=f.store.wait(f.actor,{wait_ms:800,after:0},undefined,undefined,
    {owner:'one',catchUp:true,chat:{room:f.room_id,after:0}});
  f.advance(5);
  const stray=await f.send({room_id:f.group.room_id,mentions:[f.actor]});
  f.advance(5);
  const id=await f.send();
  f.advance(5);
  await pending;
  const list=(await report(f)).value.deliveries;
  assert.equal(list.find(x=>x.msg===stray).wait_start,null);
  assert.equal(list.find(x=>x.msg===id).wait_start,Date.now()-15);
  assert.equal(list.find(x=>x.msg===id).wait_end,Date.now());
  assert.equal(list.find(x=>x.msg===id).retrieved,null);
});

test('a scoped waiter cannot cover earlier messages or an expired wait',async t=>{
  enabled(t);
  const f=await fixture(t);
  const pending=f.store.wait(f.actor,{wait_ms:60,after:0},undefined,undefined,
    {owner:'one',catchUp:true,chat:{room:f.room_id,after:5}});
  f.advance(2);
  const id=await f.send();
  f.advance(5);
  await pending;
  f.advance(1);
  const next=await f.send();
  const list=(await report(f)).value.deliveries;
  assert.equal(list.find(x=>x.msg===next).wait_start,null);
  assert.equal(list.find(x=>x.msg===id).wait_start,null);
});

test('timing does not project later history browsing onto a previous pickup or count it as inbox calls',async t=>{
  enabled(t);
  const f=await fixture(t);
  const id=await f.send();
  const {context_id}=await f.open({inbox_message_id:id});
  await f.reply(context_id,id);
  await f.host.work.call({action:'read_chat',session_id:f.room_id,context_id});
  const [row]=(await report(f)).value.deliveries;
  assert.equal(row.retrieval_calls,1);
});

test('wait gaps use the union of observed intervals and never bridge room or identity boundaries',async t=>{
  enabled(t);
  const f=await fixture(t);
  const add=(start,end,room,generation)=>{
    const {lastInsertRowid}=f.db.prepare("INSERT INTO work_wait_segments(actor,started,finished,source,outcome) VALUES(?,?,?,'wait','idle')").run(f.actor,start,end);
    f.db.prepare('INSERT INTO work_wait_scopes VALUES(?,?,0,?,NULL)').run(lastInsertRowid,room,generation);
  };
  add(100,180,null,1);add(110,130,null,1);
  add(220,350,f.room_id,1);add(130,300,null,2);add(250,270,null,1);
  const {coverage}= (await report(f)).value;
  const main=coverage.find(c=>c.room===null&&c.generation===1);
  assert.equal(main.observed_ms,170);
  assert.equal(main.covered_ms,100);
  assert.equal(main.longest_gap_ms,70);
  assert.equal(coverage.length,3);
});

test('ordinary token snapshots never count as inbox calls or timestamp a later pickup',async t=>{
  enabled(t);
  const f=await fixture(t);
  const {agent_id:actor,token}=f.other;
  const id=await f.send({room_id:f.group.room_id,mentions:[actor]});
  const inspect=async()=> (await report({...f,actor})).value.deliveries[0];
  for(let i=0;i<2;i++){
    f.advance(1);
    await f.open({work_token:token},f.host,null);
    const row=await inspect();
    assert.equal(row.retrieval_calls,null);
    assert.equal(row.retrieved,null);
  }
  f.advance(500);
  await f.open({work_token:token,inbox_message_id:id},f.host,null);
  const row=await inspect();
  assert.equal(row.retrieval_calls,1);
  assert.equal(row.retrieved,Date.now());
});

test('an inbox without a connection generation is not correlated with a paired wait',async t=>{
  enabled(t);
  const f=await fixture(t);
  const {agent_id:actor,token}=f.other;
  const id=await f.send({room_id:f.group.room_id,mentions:[actor]});
  const {lastInsertRowid}=f.db.prepare("INSERT INTO work_wait_segments(actor,started,finished,source,outcome) VALUES(?,?,?,'wait','idle')")
    .run(actor,Date.now()-30,Date.now()+30);
  f.db.prepare('INSERT INTO work_wait_scopes VALUES(?,NULL,0,1,NULL)').run(lastInsertRowid);
  await f.open({work_token:token,inbox_message_id:id},f.host,null);
  const [row]=(await report({...f,actor})).value.deliveries;
  assert.equal(row.retrieval_calls,1);
  assert.equal(row.wait_start,null);
});

test('an old read receipt with no retrieval clock cannot hide a newly returned delivery',async t=>{
  enabled(t);
  const f=await fixture(t);
  const id=await f.send();
  f.db.prepare('INSERT INTO work_reads(msg,actor,read_at) VALUES(?,?,?)').run(id,f.actor,Date.now()-180000);
  const {work}=await f.open({inbox_message_id:id});
  assert.equal(work.messages[0].id,id);
  const [row]=(await report(f)).value.deliveries;
  assert.equal(row.retrieval_calls,1);
  assert.equal(row.retrieved,Date.now());
});

test('different paired connections with the same generation cannot share wait coverage',async t=>{
  enabled(t);
  const f=await fixture(t);
  const pending=f.store.wait(f.actor,{wait_ms:60},undefined,undefined,
    {owner:'one',catchUp:true,connection:'old-private-connection',generation:f.bot.generation});
  f.advance(2);
  const id=await f.send();
  f.advance(3);
  await pending;
  const {work}=await f.open({inbox_message_id:id});
  assert.equal(work.messages[0].id,id);
  const {value}=await report(f);
  assert.equal(value.deliveries[0].wait_start,null);
  assert.ok(!JSON.stringify(value).includes('old-private-connection'));
  assert.ok(!JSON.stringify(value).includes(f.bot.id));
});
