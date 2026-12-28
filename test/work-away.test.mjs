import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {fixture} from './work-webhook-fixture.mjs';
import {claimInbox} from './work-event-fixture.mjs';
import {serveWork} from '../dist/dashboard-work.js';

async function setup(t){
  const f=await fixture(t);
  const origin='https://events.example.invalid';
  const {agent_id}=await f.user('pair',{name:'Muse',platform:'Muse',origin});
  const url=origin+'/bots/'+f.db.prepare('SELECT id FROM work_connections WHERE actor=?').get(agent_id).id+'/mcp';
  const {id,confirm}=claimInbox(f.db,agent_id,origin,undefined,undefined,url);
  assert.ok(confirm());
  const go=async(body,local=false,path=body?'away':'events')=>{
    let status,out;
    const handled=await serveWork(f.store,new URL('http://localhost/api/work/'+path),
      Object.assign(Readable.from(body?[JSON.stringify(body)]:[]),{method:body?'POST':'GET'}),
      {writeHead(n){status=n},end(data){out=JSON.parse(data)}},local,()=>false);
    assert.equal(handled,true);
    return {status,out};
  };
  const get=async(actor=agent_id,local=false)=>(await go(null,local)).out.subscriptions.find(r=>r.agent_id===actor).away;
  return {...f,agent_id,id,go,get};
}
test('new Muse inbox defaults on without granting anything; phone choice survives desktop reads',async t=>{
  const {db,get,agent_id,go,id}=await setup(t);
  const a=await get();
  assert.equal(a?.selected,true);
  assert.equal(JSON.stringify(a).includes(id),false);
  const input={agent_id,revision:a.revision,selected:false};
  assert.equal((await go(input)).status,200);
  const b=await get(agent_id,true);
  assert.equal(b.selected,false);
  assert.equal((await go({...input,selected:true})).status,409);
  assert.equal(db.prepare('SELECT count(*) n FROM work_wake').get().n,0);
  assert.equal((await go({agent_id,action:'pair_device'},false,'events')).status,403);
  assert.equal((await go({...input,revision:b.revision,selected:true})).status,200);
});
test('old inboxes default off and the intent cannot cross bots, devices or generations',async t=>{
  const {db,actor,get,agent_id,go,id}=await setup(t);
  assert.equal(await get(actor),undefined);
  db.prepare("UPDATE agents SET platform='Muse' WHERE id=?").run(actor);
  assert.equal((await get(actor))?.selected,false);
  const input={agent_id,revision:(await get()).revision,selected:false};
  assert.equal((await go({...input,agent_id:actor})).status,409);
  db.prepare('UPDATE work_identity SET generation=generation+1 WHERE id=?').run(id);
  assert.equal((await go(input)).status,409);
  db.prepare('DELETE FROM work_connections WHERE id=?').run(id);
  assert.equal(await get(),undefined);
});
