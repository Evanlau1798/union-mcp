import './enable-work.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {WorkStore} from '../dist/work-store.js';
import {fixture} from './work-handling-fixture.mjs';
import {setReplyWaiting,changeConnection} from '../dist/work-connections.js';
import {install as installEvents} from '../dist/work-events-monitor.js';
import {botContextSchema} from '../dist/contracts.js';

const denied=error=>['WORK_DENIED','WORK_AUTH','INVALID_ARGUMENT'].includes(error.code);
const chat=id=>({inbox_message_id:id,chat_only:true});

const direct={chat_only:true,inbox_wait_ms:2500};
async function awaiting(db,actor){
  for(let i=0;i<100;i++){
    if(db.prepare('SELECT 1 FROM work_waiting WHERE actor=?').get(actor))return;
    await delay(10);
  }
  assert.fail('no live wait');
}

test('direct standby claims only the next user text in this paired DM and closes after one reply',async t=>{
  const {open,send,reply,db,actor,host,room_id,group,url}=await fixture(t);
  assert(setReplyWaiting(db,actor,url,true));
  const old=await send();
  const next=open(direct);
  await awaiting(db,actor);
  const elsewhere=await send({room_id:group.room_id});
  const first=await send(),second=await send();
  const {context_id,work,chat_only}=await next;
  assert.equal(chat_only,true);
  assert.deepEqual(work.messages.map(m=>m.id),[first]);
  assert.equal(work.delivery.room_id,room_id);
  assert.equal(work.reply_wait_ms,undefined);
  await assert.rejects(host.call('read',{context_id,source:{kind:'file',path:'package.json'}}),denied);
  await assert.rejects(reply(context_id,old),denied);
  await assert.rejects(reply(context_id,first,{reply_wait_ms:20}),denied);
  assert.ok((await reply(context_id,first)).message_id);
  await assert.rejects(reply(context_id,second),denied);
  for(const id of [old,elsewhere,second])assert.equal((await open(chat(id))).work.messages[0].id,id);
});

test('direct standby cannot reuse a cursor, leak a hint on conflict or continue after timeout',async t=>{
  const {open,send,db,actor,reply,host}=await fixture(t);
  const old=await send();
  await assert.rejects(open({...direct,inbox_after:0}),denied);
  const next=open({...direct,inbox_wait_ms:400});
  await awaiting(db,actor);
  const conflict=await open(direct);
  assert.equal(conflict.work.already_waiting,true);
  assert.equal(conflict.work_hint,undefined);
  const empty=await next;
  assert.deepEqual(empty.work.messages,[]);
  const id=await send();
  for(const {context_id} of [empty,conflict]){
    await assert.rejects(reply(context_id,id),denied);
    await assert.rejects(host.work.call({context_id,action:'ack',state:'read',message_id:old,operation_id:randomUUID()}),denied);
  }
  assert.equal((await open(chat(old))).work.messages[0].id,old);
});

test('direct standby releases the lease when the paired identity is revoked',async t=>{
  const {open,db,actor,url}=await fixture(t);
  const next=open(direct);
  await awaiting(db,actor);
  assert(changeConnection(db,'https://union.example.invalid',{agent_id:actor,action:'revoke',url},true));
  await assert.rejects(next,denied);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM work_waiting WHERE actor=?').get(actor).n,0);
});

test('the paired chat option returns the one addressed text delivery without exposing the computer',async t=>{
  const {send,open,group,room_id,host,actor,reply}=await fixture(t);
  const unrelated=await send({room_id:group.room_id,text:'not part of the DM'});
  const first=await send();
  const packet=await open(chat(first));
  assert(!('cwd' in packet) && !('inline_documents' in packet) && !('host_environment' in packet));
  assert(!('manifest' in packet) && !('work_hint' in packet));
  assert.equal(packet.chat_only,true);
  assert.equal(packet.work.me,actor);
  assert.deepEqual(packet.work.messages.map(m=>m.id),[first]);
  assert.equal(packet.work.delivery.room_id,room_id);
  assert.equal(packet.work.delivery.reply_allowed,true);
  assert.equal(packet.work.tasks,undefined);
  assert.equal(packet.work.inbox_summary,undefined);
  const context_id=packet.context_id;
  for(const [name,args] of [
    ['context',{action:'status'}],['context',{action:'refresh'}],
    ['read',{source:{kind:'file',path:'package.json'}}],
    ['work',{action:'snapshot'}],['inbox',{action:'get',after:0}],
    ['inbox',{action:'wait',after:0,wait_ms:1}],
    ['inbox',{action:'ack',state:'read',message_id:unrelated,operation_id:randomUUID()}],
    ['message',{action:'room',peer_id:actor,operation_id:randomUUID()}],
    ['read_chat',{session_id:group.room_id}]
  ])await assert.rejects(host.call(name,{context_id,...args}),e=>e.code==='WORK_DENIED',name);
  await assert.rejects(reply(context_id,unrelated,{room_id:group.room_id}),denied);
  await assert.rejects(reply(context_id,first,{ack_reply:false}),denied);
  await assert.rejects(reply(context_id,first,{mentions:[actor]}),denied);
  const msg={context_id,action:'send',reply_to:first,room_id,text:'test answer',ack_reply:true,operation_id:randomUUID()};
  const receipt=await host.call('message',msg);
  assert.ok(receipt.message_id);
  assert.equal(receipt.work_hint,undefined);
  assert.equal((await host.call('message',msg)).message_id,receipt.message_id);
  await host.call('task_close',{context_id});
  await assert.rejects(host.call('message',msg));
  assert.equal((await open({inbox_message_id:unrelated})).work.messages[0].id,unrelated);
});

test('a chat-only context only follows new text from the same room during an opted-in reply wait',async t=>{
  const {send,open,group,db,actor,url,reply}=await fixture(t);
  assert(setReplyWaiting(db,actor,url,true));
  const first=await send();
  const {context_id,work}=await open(chat(first));
  assert.equal(work.reply_wait_ms,20000);
  const other=await send({room_id:group.room_id});
  const sent={reply_wait_ms:1600,operation_id:randomUUID()};
  const answer=reply(context_id,first,sent);
  await delay(20);
  const second=await send({text:'same conversation'});
  const result=await answer;
  assert.deepEqual(result.inbox.messages.map(m=>m.id),[second]);
  assert.equal(result.inbox.delivery.message_id,second);
  assert(!result.inbox.tasks);
  const replay=await reply(context_id,first,sent);
  assert.equal(replay.message_id,result.message_id);
  assert(!replay.inbox);
  await assert.rejects(reply(context_id,first,{...sent,operation_id:randomUUID()}),denied);
  assert.ok((await reply(context_id,second)).message_id);
  assert.equal((await open(chat(other))).work.messages[0].id,other);
});

test('a chat request needs a paired connection and a single delivery, with no extra tool or task scope',async t=>{
  const {send,open,host,other}=await fixture(t);
  const id=await send();
  assert(botContextSchema.safeParse({task:'chat',action:'open',...chat(id)}).success);
  for(const extra of [{inbox_after:0},{inbox_wait_ms:50},{inbox_message_id:undefined},{targets:['.']},
    {include_guides:[]},{for_tools:['run']},{work_task_id:randomUUID()}]){
    await assert.rejects(open({...chat(id),...extra}),denied);
  }
  await assert.rejects(open({...chat(id),work_token:other.token},host,null),denied);
  const item=await open(chat(id));
  assert.equal(item.work.messages[0].id,id);
  const empty=await open(chat(id));
  assert.deepEqual(empty.work.messages,[]);
  await assert.rejects(host.work.call({action:'ack',message_id:id,context_id:empty.context_id,operation_id:randomUUID(),state:'read'}),denied);
  const ack=await host.work.call({action:'ack',message_id:id,context_id:item.context_id,operation_id:randomUUID(),state:'read'});
  assert(ack);
});

test('a chat-only reply still requires a current pairing',async t=>{
  const {db,send,actor,url,open,reply}=await fixture(t);
  const id=await send();
  const {context_id}=await open(chat(id));
  assert(changeConnection(db,'https://union.example.invalid',{agent_id:actor,action:'revoke',url},true));
  await assert.rejects(reply(context_id,id),e=>e.code==='WORK_AUTH');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messages WHERE reply_to=?').get(id).n,0);
});

test('chat open and close never request a computer update notice',async t=>{
  const {host,bot,send}=await fixture(t);
  t.mock.method(host,'checkForUpdates',async()=>({status:'available',reminder:'host-private'}));
  const inbox_message_id=await send();
  const cwd=process.cwd();
  const args={mode:'work',work_token:'paired',action:'open',task:'text',cwd,...chat(inbox_message_id)};
  host.bot=bot;
  const packet=await host.call('context',args);
  const closed=await host.call('task_close',{context_id:packet.context_id});
  assert.equal(host.checkForUpdates.mock.callCount(),0);
  assert(!JSON.stringify([packet,closed]).includes('host-private'));
  await host.call('context',{action:'open',mode:'work',work_token:'paired',cwd,task:'normal'});
  assert.equal(host.checkForUpdates.mock.callCount(),1);
});

test('an unaddressed group reader can acknowledge only the delivered message and sees a consistent rule',async t=>{
  const {send,open,group,other,reply,host,user,actor,advance}=await fixture(t);
  const m=await send({room_id:group.room_id,mentions:[other.agent_id]});
  const receipts=async()=> (await user('snapshot',{room_id:group.room_id})).messages.find(x=>x.id===m).receipts;
  const receipt=async()=> (await receipts()).find(r=>r.actor===actor);
  const {work,context_id}=await open(chat(m));
  assert.equal(work.delivery.addressed,false);
  assert.equal(work.delivery.reply_allowed,false);
  const retrieved=await receipt();
  assert.ok(retrieved.read_at);
  assert.equal(retrieved.acknowledged_at,undefined);
  assert.equal(retrieved.read,undefined,'retrieval alone cannot imply an acknowledgement');
  advance(2000);
  await assert.rejects(reply(context_id,m,{room_id:group.room_id}),denied);
  await host.call('inbox',{action:'ack',state:'read',context_id,message_id:m,operation_id:randomUUID()});
  const acknowledged=await receipt();
  assert.equal(acknowledged.read,true,'explicit read confirmation must survive alongside the retrieval time');
  assert.equal(acknowledged.read_at,retrieved.read_at);
  assert.ok(acknowledged.acknowledged_at>=retrieved.read_at,'store the first explicit confirmation separately');
  assert.equal((await receipts()).find(r=>r.actor===other.agent_id).read,undefined);
  await host.call('task_close',{context_id});
  assert.deepEqual((await open(chat(m))).work.messages,[]);
});

test('only an actual inbox retrieval provides a delivery timestamp',async t=>{
  const {send,actor,user,room_id,open,advance}=await fixture(t);
  const store=new WorkStore(process.env.UNION_MCP_WORK_DB);
  try{
    const get=async msg=>(await user('snapshot',{room_id})).messages.find(m=>m.id===msg).receipts.find(r=>r.actor===actor);
    const direct=await send(),ack=await send(),ignored=await send(),received=await send();
    await store.call(actor,{action:'ack',message_id:ignored,state:'ignored',reason:'out_of_scope',operation_id:randomUUID()});
    const skipped=await get(ignored);
    assert.equal(skipped.retrieved_at,undefined);
    assert.equal(skipped.status,'ignored','ignoring without a prior retrieval must not appear as a delivery');
    await store.call(actor,{action:'send',room_id,reply_to:direct,text:'direct reply',operation_id:randomUUID()});
    await store.call(actor,{action:'ack',message_id:ack,state:'read',operation_id:randomUUID()});
    const response=await get(direct),seen=await get(ack);
    assert.ok(response.replied_at);
    assert.equal(response.retrieved_at,undefined,'a reply is not a retrieval event');
    assert.ok(seen.acknowledged_at);
    assert.equal(seen.retrieved_at,undefined,'acknowledgement cannot supply the pickup clock');
    const now=advance(1000);
    await open(chat(received));
    assert.equal((await get(received)).retrieved_at,now,'an inbox pickup records its own time');
    advance(1000);
    await store.call(actor,{action:'ack',message_id:received,state:'adopted',operation_id:randomUUID()});
    assert.equal((await get(received)).retrieved_at,now);
  }finally{store.close()}
});

test('upgrading delivery history never invents a read time or replaces the first acknowledgement',async t=>{
  const {db,send,user,actor,room_id}=await fixture(t);
  const old=await send(),pending=await send();
  db.prepare("UPDATE delivery SET state='read' WHERE actor=? AND msg=?").run(actor,old);
  db.exec(`DROP TABLE work_reads;
    CREATE TABLE work_reads(msg INTEGER,actor TEXT,read_at INTEGER NOT NULL,replying_until INTEGER,replied_at INTEGER,
      PRIMARY KEY(msg,actor),FOREIGN KEY(msg,actor) REFERENCES delivery(msg,actor) ON DELETE CASCADE);
    DROP TRIGGER IF EXISTS work_read_ack;
    CREATE TRIGGER work_read_ack AFTER UPDATE OF state ON delivery WHEN new.state IN ('read','adopted') BEGIN
      INSERT OR IGNORE INTO work_reads(msg,actor,read_at) VALUES(new.msg,new.actor,1234);
    END;`);
  for(const msg of [old,pending])db.prepare('INSERT INTO work_reads(msg,actor,read_at) VALUES(?,?,?)').run(msg,actor,1234);
  const upgraded=new WorkStore(process.env.UNION_MCP_WORK_DB);
  try{
    const get=async msg=>(await user('snapshot',{room_id})).messages.find(m=>m.id===msg).receipts.find(r=>r.actor===actor);
    assert.equal((await get(old)).read,true);
    assert.equal((await get(old)).retrieved_at,undefined,'an old receipt cannot prove when it arrived');
    assert.equal((await get(old)).acknowledged_at,undefined);
    await upgraded.call(actor,{action:'read',room_id,through:pending,operation_id:randomUUID()});
    const receipt=await get(pending);
    assert.equal(receipt.read_at,1234);
    assert.equal(receipt.retrieved_at,undefined);
    assert.ok(receipt.acknowledged_at>1234,'migration must record a subsequent room acknowledgement');
    await delay(15);
    for(const msg of [old,pending])await upgraded.call(actor,{action:'ack',message_id:msg,state:'adopted',operation_id:randomUUID()});
    assert.equal((await get(pending)).acknowledged_at,receipt.acknowledged_at);
    assert.equal((await get(old)).acknowledged_at,undefined);
  }finally{upgraded.close()}
});

test('closing a messaging context never grants the next context an unrelated delivery',async t=>{
  const {send,open,db,actor,host}=await fixture(t);
  const first=await send();
  const second=await send();
  const {context_id}=await open(chat(second));
  await host.call('task_close',{context_id});
  assert.equal((await open(chat(second))).work.messages.length,0);
  assert.deepEqual((await open(chat(first))).work.messages.map(m=>m.id),[first]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM work_reads WHERE actor=?').get(actor).n,2);
});

test('chat-only collection does not claim file, image or task deliveries',async t=>{
  const {send,open,db,actor}=await fixture(t);
  for (const [field,value] of [['task_id',randomUUID()],['image_id',randomUUID()],['kind','plan']]){
    const m=await send();
    db.prepare('UPDATE messages SET '+field+'=? WHERE id=?').run(value,m);
    assert.deepEqual((await open(chat(m))).work.messages,[]);
    assert(!db.prepare('SELECT 1 FROM work_reads WHERE msg=? AND actor=?').get(m,actor));
    assert(!db.prepare('SELECT 1 FROM work_handling WHERE msg=? AND actor=?').get(m,actor));
  }
});

test('chat mode conserves the current discussion turn and rejects a late turn',async t=>{
  const {advance,actor,other,group,send,open}=await fixture(t);
  const text='What should we show on this screen?';
  const room_id=group.room_id;
  const topic=()=>send({text,room_id,discussion:true,mentions:[actor,other.agent_id]});
  const first=await topic();
  const {work}=await open(chat(first));
  assert.equal(work.delivery.discussion.topic,text);
  assert.equal(work.delivery.discussion.turn,1);
  assert.equal(work.delivery.reply_allowed,true);
  advance(16*60000);
  const second=await topic();
  advance(16*60000);
  assert.deepEqual((await open(chat(second))).work.messages,[]);
});

test('the paired SDK describes chat limits and returns only the selected text and routing',async t=>{
  const {host,bot,send,room_id}=await fixture(t);
  const {Client,InMemoryTransport}=await import('@modelcontextprotocol/client');
  const {createServer}=await import('../dist/server-runtime.js');
  host.bot=bot;
  const client=new Client({name:'test-chat-reader',version:'1'});
  const server=createServer(host);
  const [a,b]=InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  t.after(async()=>{await client.close();await server.close()});
  const {tools}=await client.listTools();
  const description=tools.find(x=>x.name==='context').description;
  assert.match(description,/chat_only=true/);
  assert.match(description,/no computer tools/i);
  const first=await send();
  const result=await client.callTool({name:'context',arguments:{action:'open',task:'DM',...chat(first)}});
  assert(!result.isError);
  const body=JSON.parse(result.content[0].text);
  assert.deepEqual(body,JSON.parse(JSON.stringify(result.structuredContent)));
  assert.deepEqual(Object.keys(body).sort(),['chat_only','context_id','expires_at','work']);
  assert.equal(body.work.delivery.message_id,first);
  const response=await client.callTool({name:'message',arguments:{action:'send',context_id:body.context_id,
    room_id,reply_to:first,ack_reply:true,text:'hello',operation_id:randomUUID()}});
  assert(response.structuredContent?.message_id);
  assert(!(await client.callTool({name:'task_close',arguments:{context_id:body.context_id}})).isError);
});

test('chat-only standby ignores newer messages in another room on open and during a reply wait',async t=>{
  const {db,actor,url,send,open,group,advance,reply}=await fixture(t);
  assert(setReplyWaiting(db,actor,url,true));
  const first=await send();
  const expires=Date.now()+600000;
  advance(597500);
  await send({room_id:group.room_id});
  const {work,context_id}=await open(chat(first));
  assert.equal(work.active_until,expires);
  assert.equal(work.reply_wait_ms,2500);
  const waiting=reply(context_id,first,{reply_wait_ms:1600});
  await delay(20);
  advance(100);
  const next=await send({text:'another DM'});
  const own=Date.now();
  advance(100);
  await send({room_id:group.room_id});
  const response=await waiting;
  assert.equal(response.inbox.messages[0].id,next);
  assert.equal(response.inbox.active_until,own+600000);
});

test('another room cannot start a chat-only wait for a verification probe or its response',async t=>{
  const {db,actor,url,send,open,group,reply}=await fixture(t);
  assert(setReplyWaiting(db,actor,url,true));
  const first=await send();
  installEvents(db);
  db.prepare('INSERT INTO work_event_tests(actor,msg,created,expires) VALUES(?,?,?,?)')
    .run(actor,first,Date.now(),Date.now()+120000);
  await send({room_id:group.room_id});
  const {work,context_id}=await open(chat(first));
  const response=await reply(context_id,first,{reply_wait_ms:150});
  const waits=db.prepare("SELECT count(*) n FROM work_wait_segments WHERE actor=? AND source='reply'").get(actor);
  assert.deepEqual([work.active_until,work.reply_wait_ms,response.inbox,waits.n],[null,undefined,undefined,0]);
});
