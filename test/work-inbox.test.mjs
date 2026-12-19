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
import { issueEventTicket } from '../dist/work-events.js';
import { botRequest, changeConnection, connections } from '../dist/work-connections.js';
test('a dashboard discussion routes exactly six alternating, acknowledged group replies', async t => {
  const { send, agent_id, peer, room_id, store, db, open } = await fixture(t);
  const bots = [agent_id, peer.agent_id];
  db.exec('UPDATE work_preferences SET max_chain=5');
  const root = await send({ discussion:true, mentions:bots, text:'Compare the designs' });
  let id = root.message_id;
  for(let turn=1;turn<=6;turn++){
    const actor=bots[(turn-1)%2];
    const rows=db.prepare('SELECT actor FROM delivery WHERE msg=?').all(id);
    assert.deepEqual(rows.map(d=>d.actor),[actor]);
    const {work}=await open({inbox_message_id:id,...(turn%2?{}:{work_token:peer.token})});
    assert.deepEqual(work.delivery.discussion,{turn,total:6,topic:'Compare the designs',root_id:root.message_id});
    assert.equal(work.delivery.reply_allowed,true);
    const input={action:'send',room_id,text:'point '+turn,reply_to:id,ack_reply:true,operation_id:randomUUID()};
    const sent=await store.call(actor,input);
    assert.deepEqual(await store.call(actor,input),sent);
    await assert.rejects(store.call(actor,{...input,operation_id:randomUUID()}));
    id=sent.message_id;
  }
  assert.equal(db.prepare('SELECT count(*) n FROM delivery WHERE msg=?').get(id).n,0);
  assert.equal(db.prepare("SELECT count(*) n FROM work_notifications WHERE kind='work.mentioned'").get().n,6);
  assert.equal(store.hint(agent_id)+store.hint(peer.agent_id),0);
  db.exec('UPDATE work_preferences SET max_chain=10');
  const quote=await store.call(agent_id,{action:'send',room_id,reply_to:id,text:'ordinary quote',operation_id:randomUUID()});
  assert.equal(db.prepare('SELECT count(*) n FROM delivery WHERE msg=?').get(quote.message_id).n,1);
});
test('group changes and archiving revoke a pending turn and deletion removes discussion state',async t=>{
  const {send,user,agent_id,peer,room_id,store,db}=await fixture(t);
  const members=[agent_id,peer.agent_id];
  const observer=await user('pair',{name:'observer'});
  for(const patch of [{members:[...members,observer.agent_id]},{members:[agent_id]},{archived:true}]){
    const {message_id}=await send({discussion:true,mentions:members});
    await user('edit_room',{room_id,...patch});
    await assert.rejects(store.call(agent_id,{action:'send',room_id,text:'late',reply_to:message_id,ack_reply:true,operation_id:randomUUID()}));
    await user('edit_room',{room_id,members,archived:false});
    await assert.rejects(store.call(agent_id,{action:'send',room_id,text:'late',reply_to:message_id,ack_reply:true,operation_id:randomUUID()}));
  }
  await user('delete_chat',{session_id:room_id});
  assert.equal(db.prepare('SELECT count(*) n FROM work_discussion').get().n,0);
});
test('discussion consent cannot be forged, extended, redirected or reused after interruption',async t=>{
  const { send, user, agent_id, peer, room_id, store, db, open }=await fixture(t);
  const start={discussion:true,mentions:[agent_id,peer.agent_id]};
  const bot=input=>store.call(agent_id,{action:'send',room_id,text:'answer',operation_id:randomUUID(),...input});
  await assert.rejects(bot(start));
  await assert.rejects(send({...start,mentions:[agent_id]}));
  await assert.rejects(send({...start,text:'union://session/'+randomUUID()}));
  const dm=await user('room',{peer_id:agent_id});
  await assert.rejects(send({...start,...dm}));
  db.exec('UPDATE work_preferences SET max_chain=4');
  await assert.rejects(send(start));
  db.exec('UPDATE work_preferences SET max_chain=10');
  const {message_id}=await send(start);
  const reply={reply_to:message_id,ack_reply:true};
  await assert.rejects(bot({...reply,mentions:[peer.agent_id]}));
  await assert.rejects(bot({...reply,ack_reply:false}));
  await send({text:'stop',mentions:[]});
  const delivery=(await open({inbox_message_id:message_id})).work.delivery;
  assert.equal(delivery?.discussion,undefined);
  assert.notEqual(delivery?.reply_allowed,true);
  await assert.rejects(bot(reply));
  const next=await send(start);
  const later=Date.now()+16*60000;
  t.mock.method(Date,'now',()=>later);
  await assert.rejects(bot({reply_to:next.message_id,ack_reply:true}));
  const followup=await bot({reply_to:next.message_id});
  assert.equal(db.prepare('SELECT count(*) n FROM delivery WHERE msg=?').get(followup.message_id).n,1);
});
test('opening and refreshing the unfiltered Work snapshot record only the receiving Bot’s deliveries', async t => {
  const { open, host, user, agent_id, peer, send } = await fixture(t);
  await send({ mentions: [peer.agent_id] });
  const first = await send();
  const { context_id, work } = await open();
  assert.equal(work.messages.length, 2);
  const receipts = async () => (await user('snapshot')).messages.map(m => m.receipts.find(r=>r.actor===agent_id));
  const [other, initial] = await receipts();
  assert.ok(other.read_at);
  assert.ok(initial.read_at);
  await host.call('inbox', { context_id, action:'typing', active:true, message_id:first.message_id, operation_id:randomUUID() });
  await send();
  await host.call('work', { context_id, action:'snapshot' });
  const [, original, latest] = await receipts();
  assert.equal(original.read_at, initial.read_at);
  assert.equal(latest.actor, agent_id);
  assert.ok(latest.read_at);
});
test('a Bot mention exposes read status to its owner, never to the other Bot', async t=>{
  const {open,agent_id,peer,store,room_id,user,host}=await fixture(t);
  const {message_id}=await store.call(peer.agent_id,{action:'send',text:'relay',room_id,mentions:[agent_id],operation_id:randomUUID()});
  const {context_id}=await open({inbox_message_id:message_id});
  const status=async()=> (await user('snapshot')).messages[0].receipts;
  assert.ok((await status())?.[0]?.read_at);
  await host.call('inbox',{context_id,action:'typing',active:true,message_id,operation_id:randomUUID()});
  assert.ok((await status())[0].replying_until);
  assert.equal((await store.call(peer.agent_id,{action:'snapshot'})).messages[0].receipts,undefined);
  await user('edit_room',{room_id,members:[peer.agent_id]});
  assert.deepEqual(await status(),[{actor:'user'}]);
});
test('legacy read deliveries and replies retain their individual status after an upgrade', async t => {
  const {db,room_id,send,peer,agent_id,store,user}=await fixture(t);
  const {message_id}=await send({mentions:[agent_id,peer.agent_id]});
  await store.call(agent_id,{action:'send',room_id,reply_to:message_id,text:'done',operation_id:randomUUID()});
  await store.call(peer.agent_id,{action:'ack',message_id,state:'read',operation_id:randomUUID()});
  // Recreate a database that has delivery state and messages but no receipt history.
  db.exec('DROP TABLE work_reads');
  const upgraded=new WorkStore(process.env.UNION_MCP_WORK_DB);
  upgraded.close();
  const {messages}=await user('snapshot');
  assert.equal(messages[0].receipts.find(r=>r.actor===agent_id).replied_at,messages[1].created_at);
  const other=messages[0].receipts.find(r=>r.actor===peer.agent_id);
  assert.equal(other.read,true);
  assert.equal(other.read_at,undefined);
});
test('a room read via read_chat only records returned user messages, without exposing receipts',async t=>{
  const {open,send,room_id,host,user,agent_id}=await fixture(t);
  await send();
  await send();
  const {context_id}=await open({inbox_after:999999});
  const result=await host.call('read_chat',{action:'read_chat',context_id,session_id:room_id,turn_limit:1});
  assert.equal(result.messages.length,1);
  assert(!('receipts' in result.messages[0]));
  const {messages}=await user('snapshot');
  assert.equal(messages[0].receipts.find(r=>r.actor===agent_id).read_at,undefined);
  assert.ok(messages[1].receipts.find(r=>r.actor===agent_id).read_at);
});
test('retrieval and typing belong to the recipient and do not consume a pending message', async t => {
  const { host, agent_id, peer, send, open, user, get, room_id, store } = await fixture(t);
  const { message_id } = await send({ mentions: [agent_id, peer.agent_id] });
  const snapshot = async () => (await user('snapshot')).messages.find(m => m.id === message_id).receipts;
  const receipt = async id => (await snapshot()).find(r => r.actor === id);
  assert.equal((await snapshot()).length, 2);
  const before = store.revision();
  const { context_id, work } = await open({ inbox_message_id: message_id });
  assert(!('receipts' in work.messages[0]));
  const first = await receipt(agent_id);
  assert.ok(first.read_at);
  assert.equal(first.replying_until, undefined);
  assert.deepEqual(await receipt(peer.agent_id), {actor: peer.agent_id});
  assert.ok(store.revision() > before);
  const after = store.revision();
  assert.equal((await get(context_id, message_id)).length, 1);
  assert.equal(store.revision(), after);
  const typing = { context_id, message_id, operation_id: randomUUID(), action:'typing', active:true };
  await host.call('inbox', typing);
  const started = await receipt(agent_id);
  assert.ok(started.replying_until > Date.now());
  assert.equal(started.read_at, first.read_at);
  await host.call('inbox', { ...typing, active:false, operation_id:randomUUID() });
  assert.equal((await receipt(agent_id)).replying_until, undefined);
  await host.call('inbox', { ...typing, operation_id:randomUUID() });
  await host.call('message', { context_id, action:'send', room_id, reply_to:message_id, text:'answer', ack_reply:true, operation_id:randomUUID() });
  const done = await receipt(agent_id);
  assert.ok(done.replied_at);
  assert.equal(done.replying_until, undefined);
  await assert.rejects(host.call('inbox', { ...typing, operation_id:randomUUID() }));
  assert.deepEqual(await receipt(peer.agent_id), {actor: peer.agent_id});
});
test('only explicit recipients can start typing and the lease expires without consuming mail', async t => {
  const { host, open, send, peer, user, get, agent_id } = await fixture(t);
  const {context_id}=await open({});
  const other=await open({work_token:peer.token});
  const {message_id}=await send();
  const state=async()=> (await user('snapshot')).messages[0].receipts.find(r=>r.actor===agent_id);
  const typing={context_id,action:'typing',message_id,operation_id:randomUUID(),active:true};
  await assert.rejects(host.call('inbox',{...typing,context_id:other.context_id}));
  await assert.rejects(host.call('inbox',typing));
  assert.equal((await state()).read_at,undefined);
  await get(context_id,message_id);
  await host.call('inbox',typing);
  const until=(await state()).replying_until;
  assert.ok(until > Date.now() && until <= Date.now()+120000);
  t.mock.method(Date,'now',()=>until+1);
  assert.equal((await state()).replying_until,undefined);
  assert.equal((await get(context_id,message_id)).length,1);
});
test('open can wait for a delivery without a second lookup and closes on abort or revocation', async t => {
  const env=await fixture(t);
  const {open,send,host,cwd}=env;
  await assert.rejects(open({inbox_wait_ms:50}), {code:'INVALID_ARGUMENT'});
  await assert.rejects(open({inbox_message_id:1,inbox_after:0,inbox_wait_ms:50}),{code:'INVALID_ARGUMENT'});
  const wait=open({inbox_after:0,inbox_wait_ms:2500});
  await new Promise(r=>setTimeout(r,25));
  const {message_id}=await send();
  const {work}=await wait;
  assert.deepEqual(work.messages.map(m=>m.id),[message_id]);
  assert.equal(work.delivery?.reply_allowed,true);
  assert.equal(work.delivery.message_id,message_id);
  assert.equal(work.delivery.addressed,true);
  const {bot,confirm,revoke}=connection(env);
  assert(confirm());
  const request={action:'open',mode:'work',cwd,task:'hold',inbox_after:message_id,inbox_wait_ms:2500};
  const controller=new AbortController();
  const cancelled=host.work.open(request,controller.signal,bot);
  controller.abort();
  await assert.rejects(cancelled);
  const revoked=host.work.open(request,undefined,bot);
  await new Promise(r=>setTimeout(r,25));
  assert(revoke());
  await assert.rejects(revoked,{code:'WORK_AUTH'});
});

async function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'work-inbox-'));
  const previous = process.env.UNION_MCP_WORK_DB;
  process.env.UNION_MCP_WORK_DB = join(cwd, 'work.sqlite');
  const store = new WorkStore(process.env.UNION_MCP_WORK_DB);
  const host = new UnionHost({ stateDirectory: join(cwd, 'state'),
    harnessDirectory: fileURLToPath(new URL('../harness/', import.meta.url)) });
  t.after(async () => {
    await host.shutdown();
    store.close();
    if (previous === undefined) delete process.env.UNION_MCP_WORK_DB;
    else process.env.UNION_MCP_WORK_DB = previous;
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5 });
  });
  const user = (action, data) => store.call('user', { action, operation_id: randomUUID(), ...data });
  const { agent_id, token } = await user('pair', { name: 'reader' });
  const peer = await user('pair', { name: 'other' });
  const { room_id } = await user('room', { name: 'group', members: [agent_id, peer.agent_id] });
  const send = (data = {}) => user('send', { room_id, text: 'test', mentions: [agent_id], ...data });
  const open = options => host.call('context', { action: 'open', cwd, mode: 'work', work_token: token, task: 'check', ...options });
  const get = async (context_id, message_id) => (await host.call('inbox', { context_id, action: 'get', message_id })).messages;
  return { cwd, host, store, db: store.db, agent_id, token, peer, room_id, user, open, send, get };
}
test('a connection cannot fall back to a pairing token when unpaired', async t => {
  const { host, cwd, token, agent_id } = await fixture(t);
  const request = { action: 'open', mode: 'work', cwd, task: 'check', work_token: token };
  await assert.rejects(host.work.open(request, undefined, { actor: agent_id, id: randomUUID() }), { code: 'WORK_AUTH' });
});
test('exact inbox metadata counts only my pending rooms and never retrieves other messages', async t => {
  const { open, send, user, room_id, agent_id, db, peer } = await fixture(t);
  const other = await send(await user('room',{peer_id:peer.agent_id}));
  const first = await send();
  const { message_id } = await send();
  const dm = await user('room', { peer_id: agent_id });
  const direct = await user('send', { ...dm, text: 'private' });
  const hidden = await user('room', { name: 'hidden', members: [agent_id] });
  await send(hidden);
  await user('edit_room', { ...hidden, archived: true });
  const now = Date.now();
  db.prepare('UPDATE messages SET created_at=? WHERE id=?').run(now-63900, first.message_id);
  t.mock.method(Date, 'now', () => now);
  const { work, work_hint } = await open({ inbox_message_id: message_id });
  assert.deepEqual(work.inbox_summary, { unread_count: 3, pending_rooms: 2, oldest_unread_seconds: 63 });
  assert.equal(work_hint, 3);
  assert.deepEqual(work.delivery.members.map(m=>m.id).sort(),[peer.agent_id,agent_id].sort());
  assert.deepEqual(work.delivery, { addressed:true,members:work.delivery.members,message_id, room_id, room_name: 'group', kind: 'group', reply_allowed: true });
  assert.deepEqual(db.prepare('SELECT msg FROM work_reads').all().map(r=>r.msg), [message_id]);
  assert(!JSON.stringify(work).includes(dm.room_id));
  const miss = (await open({ inbox_message_id: other.message_id })).work;
  assert.equal(miss.delivery, undefined);
  assert.deepEqual(miss.messages, []);
  assert.deepEqual(miss.inbox_summary, work.inbox_summary);
  assert.deepEqual((await open({ inbox_message_id: direct.message_id })).work.delivery, {
    message_id: direct.message_id, room_id: dm.room_id, room_name: 'DM', kind: 'dm', reply_allowed: true,
  });
});
test('bounded inbox get paginates only pending deliveries and records only the requested page', async t => {
  const { open, host, send, db, peer, user } = await fixture(t);
  const first = await send();
  await send(await user('room',{peer_id:peer.agent_id}));
  const second = await send();
  const { context_id } = await open({ inbox_after: second.message_id });
  const get = args => host.call('inbox', { context_id, action: 'get', ...args });
  const page = await get({ after: 0, limit: 1 });
  assert.deepEqual(page.messages.map(m=>m.id), [first.message_id]);
  assert.equal(page.cursor, first.message_id);
  assert.deepEqual(db.prepare('SELECT msg FROM work_reads').all().map(r=>r.msg), [first.message_id]);
  assert.deepEqual((await get({ after: page.cursor })).messages.map(m=>m.id), [second.message_id]);
  assert.deepEqual((await get({ after: 0 })).messages.map(m=>m.id), [first.message_id, second.message_id]);
  for(const args of [{ after: -1 }, { after: 0, limit: 41 }, { after: 0, limit: 0 },
    { after: 0, message_id: first.message_id }, { message_id: first.message_id, limit: 1 }])
    await assert.rejects(get(args), { code: 'INVALID_ARGUMENT' });
});
test('ignored acknowledgement is private, durable and terminal for only the addressed recipient', async t => {
  const { open, host, send, db, user, room_id, peer, agent_id, store } = await fixture(t);
  const { message_id } = await send({ mentions: [agent_id, peer.agent_id] });
  const { context_id } = await open({ inbox_message_id: message_id });
  const args = { context_id, message_id, action: 'ack', state: 'ignored', operation_id: randomUUID() };
  for(const invalid of [{}, { reason: 'free text' }, { reason: 'duplicate', state: 'adopted' }])
    await assert.rejects(host.call('inbox', { ...args, ...invalid }), { code: 'INVALID_ARGUMENT' });
  await host.call('inbox', { context_id, message_id, action: 'typing', active: true, operation_id: randomUUID() });
  const ignore = { ...args, reason: 'out_of_scope' };
  const result = await host.call('inbox', ignore);
  assert.deepEqual(await host.call('inbox', ignore), result);
  assert.equal(store.hint(agent_id), 0);
  assert.equal(store.hint(peer.agent_id), 1);
  const { work } = await open({ inbox_message_id: message_id });
  assert.deepEqual(work.inbox_summary, { unread_count: 0, pending_rooms: 0, oldest_unread_seconds: 0 });
  assert.equal(work.delivery, undefined);
  assert.deepEqual(work.messages, []);
  assert.deepEqual((await host.call('inbox', { context_id, action:'wait', after:0, wait_ms:0 })).messages, []);
  assert.equal(db.prepare('SELECT 1 FROM work_notifications WHERE actor=? AND msg=?').get(agent_id,message_id), undefined);
  await host.call('inbox', { context_id, action:'read', room_id, through:message_id, operation_id:randomUUID() });
  await assert.rejects(host.call('message', { context_id, action:'send', room_id, text:'late', reply_to:message_id,
    ack_reply:true, operation_id:randomUUID() }));
  assert.equal(db.prepare('SELECT state FROM delivery WHERE msg=? AND actor=?').get(message_id,agent_id).state, 'ignored');
  const receipt = (await user('snapshot')).messages[0].receipts.find(r=>r.actor===agent_id);
  assert.equal(db.prepare('SELECT reason FROM work_ignored WHERE msg=? AND actor=?').get(message_id,agent_id).reason, 'out_of_scope');
  assert.equal(receipt.replying_until, undefined);
  assert.equal((await store.call(peer.agent_id, {action:'snapshot'})).messages[0].receipts, undefined);
  await user('edit_room', { room_id, members:[peer.agent_id] });
  assert.equal((await user('snapshot')).messages[0].receipts.length, 1);
  assert.equal(db.prepare('SELECT 1 FROM work_ignored WHERE msg=?').get(message_id), undefined);
});

function connection({ db, agent_id }) {
  const origin = 'https://union.example.invalid';
  const change = (action, url) => changeConnection(db, origin, { action, agent_id, url });
  assert(change('create'));
  const [{ url }] = connections(db);
  const id = new URL(url).pathname.split('/')[2];
  const bot = botRequest(db, id, origin, 'local-fixture');
  return { bot, id, confirm: () => change('confirm', url), revoke: () => change('revoke', url) };
}
test('Bot binding has no token, checks the paired actor and stops an outstanding wait on revocation', async t => {
  const env = await fixture(t);
  const { host, cwd, agent_id, peer, send } = env;
  const { bot, id, confirm, revoke } = connection(env);
  const request = { action: 'open', mode: 'work', cwd, task: 'check', inbox_after: 0 };
  const open = binding => host.work.open(request, undefined, binding);
  const denied = { code: 'WORK_AUTH' };
  await assert.rejects(open(bot), denied);
  assert(confirm());
  await assert.rejects(open({ id, actor: peer.agent_id }), denied);
  const { context_id, work } = await open({ id, actor: agent_id });
  assert.equal(work.me, agent_id);
  const context = host.state.getContext(context_id);
  assert.equal(context.work.token, '');
  assert.equal(context.work.connection, id);
  assert.equal((await host.work.finish(context.work, undefined, {})).work_hint, 0);
  const wait = host.work.call({ context_id, action: 'wait', after: 0, wait_ms: 1500 });
  assert(revoke());
  const { message_id } = await send();
  await assert.rejects(wait, denied);
  await assert.rejects(host.work.call({ context_id, action: 'get', message_id }), denied);
  await assert.rejects(host.work.authorize(context, 'discover', {}), denied);
});
test('an intervening revocation at the write lock prevents a Bot send', async t => {
  const env = await fixture(t);
  const { host, cwd, room_id, user } = env;
  const { bot, confirm, revoke } = connection(env);
  assert(confirm());
  const { context_id } = await host.work.open({ action: 'open', mode: 'work', cwd, task: 'check' }, undefined, bot);
  const store = host.work.store, tx = store.tx;
  t.mock.method(store, 'tx', function (fn) {
    assert(revoke());
    return tx.call(this, fn);
  }, { times: 1 });
  await assert.rejects(host.work.call({ action: 'send', room_id, context_id, operation_id: randomUUID(), text: 'late' }),
    { code: 'WORK_AUTH' });
  assert.deepEqual((await user('snapshot')).messages, []);
});
test('an exact lookup cannot expose private deliveries or cancelled guidance', async t => {
  const { store, user, send, agent_id, room_id } = await fixture(t);
  const lookup = async inbox_message_id => (await store.call(agent_id, { action: 'snapshot', inbox_message_id })).messages;
  const { message_id } = await user('send',{...await user('room',{name:'private'}),text:'private'});
  await send();
  assert.deepEqual(await lookup(message_id), []);
  const { task_id } = await user('task', { room_id, agent_id, title: 'assignment' });
  const guide = await user('steer', { task_id, text: 'new guidance' });
  assert.deepEqual((await lookup(guide.message_id)).map(m => m.id), [guide.message_id]);
  await user('clear', { task_id, message_id: guide.message_id });
  assert.deepEqual(await lookup(guide.message_id), []);
});
test('open selects one stored delivery beyond the first page and never falls back to history', async t => {
  const { open, send, peer, user, agent_id } = await fixture(t);
  for (let i = 0; i < 41; i++) await send();
  const { message_id } = await send({ text: 'exact' });
  await send({ text: 'later' });
  const request = { inbox_message_id: message_id };
  const { work, work_hint } = await open(request);
  assert.equal(work_hint, 43);
  assert.deepEqual(work.messages.map(m => [m.id, m.text]), [[message_id, 'exact']]);
  assert.equal(work.rooms, undefined);
  await user('edit_room',{room_id:work.delivery.room_id,members:[agent_id]});
  assert.deepEqual((await open({ ...request, work_token: peer.token })).work.messages, []);
  await assert.rejects(open({ ...request, inbox_after: 0 }), { code: 'INVALID_ARGUMENT' });
  await user('rotate', { agent_id });
  await assert.rejects(open(request), { code: 'WORK_AUTH' });
});
test('get respects per-recipient state, acknowledgement rollback and identical reply retries', async t => {
  const { host, agent_id, peer, open, send, room_id, get, user } = await fixture(t);
  const { message_id } = await send({ mentions: [agent_id, peer.agent_id] });
  const { context_id } = await open({ inbox_after: 0 });
  const other = (await open({ work_token: peer.token })).context_id;
  const reply = { action: 'send', context_id, operation_id: randomUUID(), room_id, reply_to: message_id,
    ack_reply: true, text: 'received' };
  await assert.rejects(host.call('message', { ...reply, mentions: ['missing'] }));
  assert.deepEqual((await get(context_id, message_id)).map(m => m.id), [message_id]);
  const sent = await host.call('message', reply);
  assert.equal((await host.call('message', reply)).message_id, sent.message_id);
  assert.deepEqual(await get(context_id, message_id), []);
  assert.deepEqual((await open({ inbox_message_id: message_id })).work.messages, []);
  assert.deepEqual((await get(other, message_id)).map(m => m.id), [message_id]);
  await user('edit_room', { room_id, archived: true });
  assert.deepEqual(await get(other, message_id), []);
  await user('edit_room', { room_id, archived: false, members: [agent_id] });
  assert.deepEqual(await get(other, message_id), []);
  await assert.rejects(get(context_id, 0), { code: 'INVALID_ARGUMENT' });
});
test('only successful inbox results record retrieval, independently of read state and replies', async t => {
  const { db, agent_id, host, open, get, send, room_id } = await fixture(t);
  issueEventTicket(db, agent_id);
  db.prepare("UPDATE work_event_links SET id=?,position=0 WHERE actor=? AND kind='work.mentioned'").run(randomUUID(), agent_id);
  const log = id => db.prepare('SELECT read_at,reply_at FROM work_event_logs WHERE actor=? AND msg=?').get(agent_id, id);
  const { context_id } = await open();
  const first = (await send()).message_id;
  const second = (await send()).message_id;
  await assert.rejects(open({ inbox_after: 0, work_task_id: 'unassigned' }));
  assert.equal(log(first).read_at, null);
  assert.equal(log(second).read_at, null);
  await get(context_id, first);
  const read = log(first).read_at;
  assert.ok(read);
  assert.equal(log(second).read_at, null);
  const wait = await host.call('inbox', { action: 'wait', context_id, after: first, wait_ms: 0 });
  assert.equal(wait.work_hint, 2);
  assert.ok(log(second).read_at);
  assert.equal(log(second).reply_at, null);
  await host.call('message', { context_id, action: 'send', operation_id: randomUUID(), room_id,
    reply_to: first, ack_reply: true, text: 'confirmed' });
  assert.equal(log(first).read_at, read);
  assert.ok(log(first).reply_at);
  const third = (await send()).message_id;
  await open({ inbox_after: second });
  assert.ok(log(third).read_at);
  const fourth = (await send()).message_id;
  await open({ inbox_message_id: fourth });
  assert.ok(log(fourth).read_at);
});
test('a fresh operation cannot double-confirm, but ordinary replies and other recipients remain independent', async t => {
  const { host, user, open, send, agent_id, peer, room_id } = await fixture(t);
  const { message_id } = await send({ mentions: [agent_id, peer.agent_id] });
  const { context_id } = await open();
  const other = (await open({ work_token: peer.token })).context_id;
  const reply = (overrides = {}) => host.call('message', { action: 'send', context_id, room_id,
    text: 'confirmed', reply_to: message_id, operation_id: randomUUID(), ack_reply: true, ...overrides });
  await reply({ ack_reply: false });
  await host.call('inbox', { action: 'ack', context_id, operation_id: randomUUID(), message_id, state: 'adopted' });
  const results = await Promise.allSettled([reply(), reply()]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  await assert.rejects(reply({ text: 'duplicate' }), { code: 'INVALID_ARGUMENT' });
  await reply({ context_id: other });
  await reply({ ack_reply: undefined, text: 'follow up' });
  const replies = (await user('snapshot')).messages.filter(m => m.reply_to === message_id);
  assert.equal(replies.length, 4);
});
test('an exact wake code that resembles a JSON exponent survives an acknowledged reply', async t => {
  const { user, open, host, agent_id } = await fixture(t);
  const { room_id } = await user('room', { peer_id: agent_id });
  const text = '123456e12345';
  const { message_id } = await user('send', { room_id, text: 'Wake test ' + text });
  const { context_id } = await open({ inbox_message_id: message_id });
  await host.call('message', { context_id, action: 'send', room_id, reply_to: message_id,
    text, ack_reply: true, operation_id: randomUUID() });
  assert.equal((await user('snapshot', { room_id })).messages.at(-1).text, text);
});
test('a mentioned recipient gets one matching notification per room and message', async t => {
  const { db, user, send, agent_id, peer, room_id } = await fixture(t);
  const { room_id: second } = await user('room', { name: 'second', members: [agent_id] });
  const mentioned = 'work.mentioned', created = 'work.message_created';
  db.prepare('INSERT OR REPLACE INTO work_event_preferences VALUES(?,?)').run(agent_id, JSON.stringify([mentioned, created]));
  issueEventTicket(db, agent_id);
  const activate = db.prepare('UPDATE work_event_links SET id=?,room=?,position=0 WHERE actor=? AND kind=?');
  activate.run(randomUUID(), room_id, agent_id, mentioned);
  activate.run(randomUUID(), null, agent_id, created);
  const kinds = (id, actor = agent_id) => db.prepare('SELECT kind FROM work_notifications WHERE actor=? AND msg=?')
    .all(actor, id).map(row => row.kind);
  const first = await send();
  assert.deepEqual(kinds(first.message_id), [mentioned]);
  assert.deepEqual(kinds(first.message_id, peer.agent_id), [mentioned]);
  assert.deepEqual(kinds((await send({ room_id: second })).message_id), [created]);
  db.prepare('UPDATE work_event_links SET expires=0 WHERE kind=?').run(mentioned);
  assert.deepEqual(kinds((await send()).message_id), [created]);
  assert.deepEqual(kinds((await send({ mentions: [] })).message_id), [created]);
});
