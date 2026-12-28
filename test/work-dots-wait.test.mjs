import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,params} from './work-webhook-fixture.mjs';
import {recordRetrieval} from '../dist/work-receipts.js';
import {WorkEvents} from '../dist/work-events.js';

async function setup(t,mode){
  const f=await fixture(t);
  const {actor,db,room,store}=f;
  const old=process.env.UNION_MCP_WAKE_COORDINATION;
  delete process.env.UNION_MCP_WAKE_COORDINATION;
  t.after(()=>{if(old!==undefined)process.env.UNION_MCP_WAKE_COORDINATION=old;else delete process.env.UNION_MCP_WAKE_COORDINATION});
  db.prepare('UPDATE agents SET platform=? WHERE id=?').run(mode==='other'?'Muse':'ChatGPT Dots',actor);
  await f.run('events/subscribe',params());
  const {id:connection,generation}=db.prepare('SELECT id,generation FROM work_connections JOIN work_identity USING(id) WHERE actor=?').get(actor);
  if(mode==='observe') process.env.UNION_MCP_WAKE_COORDINATION='observe';
  if(mode!=='none'){
    const c=new AbortController();
    const waiting=store.wait(actor,{after:0,wait_ms:5000},c.signal,undefined,
      {owner:'dots',catchUp:true,connection,generation,chat:{room:mode==='wrong'?'another':room,after:0}});
    t.after(async()=>{c.abort();await waiting.catch(e=>assert.equal(e.name,'AbortError'))});
  }
  const {message_id:id}=await f.user('send',{room_id:room,text:'test'});
  return {...f,id};
}
test('Dots default suppresses redundant webhook after matching wait takes delivery, even on restart',async t=>{
  const f=await setup(t);
  await f.service.deliver();
  assert.equal(f.fake.calls.length,0);
  f.fake.now+=200;
  recordRetrieval(f.db,f.actor,[f.id]);
  f.fake.now+=800;
  await new WorkEvents(f.db,'access').deliver();
  assert.equal(f.fake.calls.length,0);
  assert.equal(f.db.prepare('SELECT position FROM work_event_links WHERE actor=?').get(f.actor).position,0);
  await f.reply(f.id,'ok');
  await new WorkEvents(f.db,'access').deliver();
  assert.equal(f.fake.calls.length,0);
  assert.ok(f.db.prepare('SELECT position FROM work_event_links WHERE actor=?').get(f.actor).position>0);
});
test('Dots default falls back at the grace deadline when the waiting worker stalls',async t=>{
  const f=await setup(t);
  f.fake.now+=499;
  assert.equal(await f.service.deliver(),1);
  f.fake.now++;
  await f.service.deliver();
  assert.equal(f.fake.calls.length,1);
});
for(const mode of ['other','observe','wrong','none'])test('no webhook delay for '+mode,async t=>{
  const f=await setup(t,mode);
  await f.service.deliver();
  assert.equal(f.fake.calls.length,1);
});
test('a lost MCP response leaves the webhook recoverable after restart',async t=>{
  const f=await setup(t,'none');
  recordRetrieval(f.db,f.actor,[f.id]);
  await f.service.deliver();
  assert.equal(f.fake.calls.length,0);
  f.fake.now+=8000;
  await new WorkEvents(f.db,'access').deliver();
  assert.equal(f.fake.calls.length,1);
});
