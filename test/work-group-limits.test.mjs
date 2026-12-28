import {test} from 'node:test';
import assert from 'node:assert/strict';
import {standby} from '../dist/work-handling.js';
import {WorkStore} from '../dist/work-store.js';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

async function setup(t){
 const root=mkdtempSync(join(tmpdir(),'group-')),s=new WorkStore(join(root,'work.sqlite'));
 t.after(()=>{s.close();rmSync(root,{recursive:true,force:true})});
 const call=(actor,action,data={})=>s.call(actor,{operation_id:crypto.randomUUID(),action,...data});
 const user=(...args)=>call('user',...args);
 const bots=await Promise.all(['A','B'].map(async name=>(await user('pair',{name})).agent_id));
 const room=await user('room',{name:'A',members:bots});
 const view=async()=>(await user('snapshot')).rooms.find(x=>x.id===room.room_id);
 const set=(n,extra={})=>user('group_limit',{...room,max_chain:n,...extra});
 const start=(n,extra={})=>user('send',{...room,text:'Topic',auto_turns:n,mentions:bots,...extra});
 const reply=(n,id,extra={})=>call(bots[n%2],'send',{...room,text:'point '+n,reply_to:id,ack_reply:true,...extra});
 const stop=id=>user('stop_group',{...room,root_id:id});
 return {s,user,bots,room,call,view,set,start,reply,stop};
}
test('room limits require consent, apply to this group only and never to direct messages',async t=>{
 const {user,bots,room,view,set,call,start}=await setup(t);
 assert.equal((await view()).max_chain,10);
 const other=await user('room',{name:'B',members:bots});
 const dm=await user('room',{peer_id:bots[0]});
 for(const n of [0,2,-1,'0',100])await assert.rejects(set(n));
 await assert.rejects(call(bots[0],'group_limit',{...room,max_chain:0,confirm_unlimited:true}));
 await assert.rejects(user('group_limit',{...dm,max_chain:3}));
 await set(0,{confirm_unlimited:true});
 assert.equal((await view()).max_chain,0);
 assert.equal((await user('snapshot')).rooms.find(r=>r.id===other.room_id).max_chain,10);
 await assert.rejects(start(10));
 await set(3);
 await assert.rejects(start(0));
 await assert.rejects(start(3,{mentions:[bots[0]]}));
 await assert.rejects(start(3,{reply_to:1}));
});
test('automatic group text takes exactly the selected number of turns, no last broadcast',async t=>{
 const {s,view,set,start,reply,call,bots}=await setup(t);
 await set(3);
 const {message_id:root}=await start(3);
 let id=root;
 for(let i=0;i<3;i++){
  assert.equal((await view()).round.used,i);
  const d=(await call(bots[i%2],'get',{message_id:id})).delivery;
  assert.equal(d.discussion.total,3);
  assert.equal(d.discussion.turn,i+1);
  id=(await reply(i,id)).message_id;
 }
 assert.equal((await view()).round,undefined);
 assert.equal(s.db.prepare('SELECT count(*) n FROM delivery WHERE msg=?').get(id).n,0);
});
test('unlimited can pass ten turns and 15 minutes, manual stop is scoped and invalidates late replies',async t=>{
 const {s,set,start,reply,view,stop}=await setup(t);
 await set(0,{confirm_unlimited:true});
 const {message_id:root}=await start(0);
 let id=root;
 for(let i=0;i<12;i++){
  s.db.prepare('UPDATE work_discussion SET expires=? WHERE msg=?').run(Date.now()+10000,id);
  id=(await reply(i,id)).message_id;
  assert.ok((await view()).round.expires_at>Date.now()+800000);
 }
 assert.equal((await view()).round.used,12);
 await stop(root);
 assert.equal((await view()).round,undefined);
 await assert.rejects(reply(12,id));
 await assert.rejects(reply(12,id,{ack_reply:false}));
 const next=await start(0);
 await assert.rejects(stop(root));
 assert.equal((await view()).round.root_id,next.message_id);
 await set(5);
 assert.equal((await view()).round,undefined);
 await assert.rejects(reply(0,next.message_id));
});
test('only reply to user suppresses other bot deliveries without blocking first answer',async t=>{
 const {user,room,bots,call,reply,set,s}=await setup(t);
 await set(1);
 const {message_id}=await user('send',{...room,text:'hi',mentions:[bots[0]]});
 const answer=await reply(0,message_id);
 assert.equal(s.db.prepare('SELECT count(*) n FROM delivery WHERE msg=?').get(answer.message_id).n,0);
 await assert.rejects(call(bots[1],'send',{...room,text:'other',reply_to:answer.message_id}));
});
test('ignore ends the current round, no further empty waits after completion, stop or timeout',async t=>{
 const {s,set,start,stop,call,view,bots,room,reply}=await setup(t);
 await set(3);
 const first=await start(3);
 await call(bots[0],'ack',{message_id:first.message_id,state:'ignored',reason:'no_action'});
 assert.equal((await view()).round,undefined);
 const wait=()=>standby(s.db,bots[0],room.room_id).wait_ms;
 const second=await start(3);
 assert.ok(wait()>0);
 await stop(second.message_id);
 assert.equal(wait(),0);
 const third=await start(3);
 s.db.prepare('UPDATE work_discussion SET expires=? WHERE msg=?').run(Date.now()-1,third.message_id);
 assert.equal(wait(),0);
 await assert.rejects(reply(0,third.message_id));
 let {message_id:id}=await start(3);
 for(let i=0;i<3;i++){
   id=(await reply(i,id)).message_id;
   if(i<2)assert.ok(wait()>0);
 }
 assert.equal(wait(),0);
});
test('duplicate answer loop ends without delivering another turn',async t=>{
 const {s,start,reply,view}=await setup(t);
 let {message_id:id}=await start(10);
 for(let i=0;i<5;i++)id=(await reply(i,id,{text:'repeated '+i%2})).message_id;
 assert.equal((await view()).round,undefined);
 assert.equal(s.db.prepare('SELECT count(*) n FROM delivery WHERE msg=?').get(id).n,0);
});
test('a change to the default via settings does not raise the limit in existing rooms',async t=>{
 const {s,user,bots,view}=await setup(t);
 const {workSettings}=await import('../dist/dashboard-work-settings.js');
 const {Readable}=await import('node:stream');
 const req=Readable.from([JSON.stringify({default_access:'project',max_chain:0,confirm_unlimited:true})]);
 req.method='PUT';
 await workSettings(s,'/api/work/preferences',req,{writeHead(){},end(){}},true,()=>true);
 assert.equal((await view()).max_chain,10);
 const next=await user('room',{name:'Next',members:bots,use_default_limit:true});
 assert.equal((await user('snapshot')).rooms.find(r=>r.id===next.room_id).max_chain,0);
});
test('user-only mode allows explicit user mentions but rejects a mixed or forged audience',async t=>{
 const {user,room,bots,reply,set,s}=await setup(t);
 await set(1);
 const {message_id}=await user('send',{...room,text:'hi',mentions:[bots[0]]});
 await assert.rejects(reply(0,message_id,{mentions:['user',bots[1]]}));
 const answer=await reply(0,message_id,{mentions:['user']});
 const targets=s.db.prepare('SELECT actor FROM delivery WHERE msg=?').all(answer.message_id);
 assert.deepEqual(targets.map(r=>r.actor),['user']);
 await assert.rejects(reply(1,answer.message_id,{mentions:['user']}));
});
