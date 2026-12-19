import './enable-work.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {PNG} from 'pngjs';
import {UnionHost} from '../dist/host.js';
import {WorkStore} from '../dist/work-store.js';

const png=width=>'data:image/png;base64,'+PNG.sync.write(new PNG({width,height:1})).toString('base64');
const avatar=png(96);
const denied={code:'INVALID_ARGUMENT'};
async function fixture(t,file=':memory:'){
  const store=new WorkStore(file);
  t.after(()=>store.close());
  const call=(actor,action,input={})=>store.call(actor,{operation_id:randomUUID(),action,...input});
  const user=(action,input)=>call('user',action,input);
  const {agent_id,token}=await user('pair',{name:'Painter'});
  const {room_id}=await user('room',{name:'Canvas',members:[agent_id],avatar});
  const room=async (actor='user')=>(await call(actor,'snapshot')).rooms.find(r=>r.id===room_id);
  return {store,call,user,agent_id,token,room_id,room};
}

test('group avatar follows edits and deletion, stays out of agent snapshots and receipts',async t=>{
  const {store,user,room,agent_id,room_id}=await fixture(t);
  assert.equal((await room()).avatar,avatar);
  assert.equal((await room(agent_id)).avatar,undefined);
  await user('edit_room',{room_id,pinned:true});
  assert.equal((await room()).avatar,avatar);
  await user('edit_room',{room_id,avatar:''});
  assert.ok(!(await room()).avatar);
  await user('edit_room',{room_id,avatar:png(1)});
  assert.equal((await room()).avatar,png(1));
  assert.ok(!JSON.stringify(store.db.prepare('SELECT * FROM receipts').all()).includes('base64'));
  await user('delete_chat',{session_id:room_id});
  assert.equal(store.db.prepare('SELECT * FROM work_room_avatars').get(),undefined);
});

test('invalid images roll back edits and group creation, including non-canonical and truncated files',async t=>{
  const {user,room_id,room}=await fixture(t);
  for(const bad of [null,1,'https://example.com/image','data:image/svg+xml;base64,YQ==',png(97),
    avatar.slice(0,-4),avatar+'AAAA',avatar.replace('png','jpeg'),'data:image/png;base64,'+'A'.repeat(32768)]){
    await assert.rejects(user('edit_room',{room_id,avatar:bad,name:'changed'}),denied);
  }
  await assert.rejects(user('room',{name:'bad',avatar:'invalid'}),denied);
  assert.equal((await user('snapshot')).rooms.length,1);
  assert.equal((await room()).name,'Canvas');
  assert.equal((await room()).avatar,avatar);
});

test('only active group members with unrestricted identities can change an avatar, even at approval time',async t=>{
  const {call,user,room_id,agent_id,room}=await fixture(t);
  const update=(id,actor=agent_id)=>call(actor,'room_avatar',{room_id:id,avatar:png(1)});
  const dm=await user('room',{peer_id:agent_id});
  await assert.rejects(update(dm.room_id),denied);
  await assert.rejects(user('edit_room',{room_id:dm.room_id,avatar}),denied);
  const other=await user('room',{name:'Elsewhere'});
  await user('share_chat',{session_id:other.room_id,target_id:room_id});
  await assert.rejects(update(other.room_id),denied);
  await user('edit_room',{room_id,archived:true});
  await assert.rejects(update(room_id),denied);
  await user('edit_room',{room_id,archived:false});
  await user('settings',{ask:true});
  await assert.rejects(update(other.room_id),denied);
  const pending=await update(room_id);
  assert.equal(pending.pending,true);
  assert.match((await user('snapshot')).approvals[0].summary,/Canvas/);
  await user('edit_room',{room_id,members:[]});
  await assert.rejects(user('approve',{id:pending.id,allow:true}),denied);
  assert.equal((await room()).avatar,avatar);
  await user('approve',{id:pending.id,allow:false});
  await user('edit_room',{room_id,members:[agent_id]});
  await user('approve',{id:(await update(room_id)).id,allow:true});
  assert.equal((await room()).avatar,png(1));
  const {task_id}=await user('task',{room_id,agent_id,title:'Test'});
  const child=await user('pair',{task_id,name:'Scoped'});
  await assert.rejects(update(room_id,child.agent_id),denied);
});

test('MCP message.room_avatar is strict, idempotent and bound to the delivery and task room',async t=>{
  const cwd=mkdtempSync(join(tmpdir(),'union-room-avatar-'));
  const file=join(cwd,'work.sqlite');
  const previous=process.env.UNION_MCP_WORK_DB;
  process.env.UNION_MCP_WORK_DB=file;
  const {user,room_id,agent_id,token,room}=await fixture(t,file);
  let host;
  t.after(async ()=>{
    await host?.shutdown();
    if(previous===undefined)delete process.env.UNION_MCP_WORK_DB;
    else process.env.UNION_MCP_WORK_DB=previous;
    rmSync(cwd,{recursive:true,force:true,maxRetries:5});
  });
  host=new UnionHost({harnessDirectory:fileURLToPath(new URL('../harness/',import.meta.url)),stateDirectory:join(cwd,'state')});
  const open=async fields=>(await host.call('context',{action:'open',task:'Draw',cwd,mode:'work',work_token:token,...fields})).context_id;
  const other=await user('room',{name:'Also mine',members:[agent_id]});
  const {message_id}=await user('send',{room_id,text:'Design',mentions:[agent_id]});
  const context_id=await open({inbox_message_id:message_id});
  const input={action:'room_avatar',context_id,operation_id:randomUUID(),room_id,avatar:png(2)};
  const change=fields=>host.call('message',{...input,...fields});
  assert.equal((await change({})).room_id,room_id);
  assert.equal((await room()).avatar,png(2));
  await user('edit_room',{room_id,avatar});
  await change({});
  assert.equal((await room()).avatar,avatar);
  await assert.rejects(change({name:'other',operation_id:randomUUID()}),denied);
  await assert.rejects(change({room_id:other.room_id,operation_id:randomUUID()}),denied);
  const {task_id}=await user('task',{room_id,agent_id,title:'Draw'});
  const bound=await open({work_task_id:task_id});
  await assert.rejects(change({context_id:bound,room_id:other.room_id,operation_id:randomUUID()}),denied);
  await change({context_id:bound,operation_id:randomUUID()});
  assert.equal((await room()).avatar,png(2));
  await host.call('work',{context_id:bound,operation_id:randomUUID(),action:'report',task_id,status:'completed',text:'Done'});
  await assert.rejects(change({context_id:bound,room_id:other.room_id,operation_id:randomUUID()}),denied);
});
