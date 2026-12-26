import {test} from 'node:test';
import assert from 'node:assert/strict';
import {WorkStore} from '../dist/work-store.js';
import {initMail,mailSettings} from '../dist/work-mail.js';

function fixture(t){
  const store=new WorkStore(':memory:');
  t.after(()=>store.close());
  const user=(action,o)=>store.call('user',{operation_id:crypto.randomUUID(),action,...o});
  return {db:store.db,user};
}
test('deleting a bot preserves only sender quota until rolling expiry',async t=>{
  const {db,user}=fixture(t);
  initMail(db);
  const {agent_id}=await user('pair',{name:'Removed',platform:'Test'});
  const other=await user('pair',{name:'Other',platform:'Test'});
  const {room_id}=await user('room',{peer_id:other.agent_id});
  const {message_id}=await user('send',{room_id,text:'qa'});
  db.prepare("INSERT INTO work_mail_routes(actor,account_id,sender_key,recipient,masked,delay_seconds,test_msg) VALUES(?,'stub','shared',x'00','masked',60,?)").run(other.agent_id,message_id);
  const add=db.prepare("INSERT INTO work_mail_attempts(actor,sender_key,created,result) VALUES(?,'shared',?,'sent')");
  const now=Date.now();
  for(let n=0;n<100;n++)add.run(n<20?agent_id:'sender-'+n,now-60000);
  const blocked=()=>mailSettings(db).routes[0].next_at>Date.now();
  assert.equal(blocked(),true);
  await user('delete_agent',{agent_id});
  assert.equal(blocked(),true);
  assert.equal(db.prepare('SELECT count(*) n FROM work_mail_attempts WHERE actor=?').get(agent_id).n,0);
  t.mock.method(Date,'now',()=>now+86400000);
  assert.equal(blocked(),false);
});
test('removed DM retains its name and history but cannot be restored or used for sending',async t=>{
  const {user,db}=fixture(t);
  const {agent_id}=await user('pair',{name:'Maple',platform:'Test'});
  const {room_id}=await user('room',{peer_id:agent_id});
  await user('send',{room_id,text:'old'});
  await user('delete_agent',{agent_id});
  const snap=await user('snapshot');
  assert.equal(snap.rooms.find(r=>r.id===room_id).name,'Maple');
  assert.ok(snap.messages.some(m=>m.room_id===room_id));
  await assert.rejects(user('edit_room',{room_id,archived:false}));
  db.prepare('UPDATE rooms SET archived=0 WHERE id=?').run(room_id);
  await assert.rejects(user('send',{room_id,text:'new'}));
  assert.equal((await user('snapshot')).rooms.find(r=>r.id===room_id).archived,true);
});
