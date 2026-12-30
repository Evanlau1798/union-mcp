import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture, params } from './work-webhook-fixture.mjs';
import { WorkEvents, issueEventTicket, pruneNotifications } from '../dist/work-events.js';
import { WorkStore } from '../dist/work-store.js';
import { recordRetrieval } from '../dist/work-receipts.js';
import { bindLegacyOwner } from '../dist/work-connections.js';

const dm = 'work.direct_message', mention = 'work.mentioned';

async function setup(t, { platform = 'ChatGPT Dots', host = 'fixture.invalid', owner = 'access', legacy = false } = {}) {
  const workers = [];
  t.after(() => workers.forEach(store => store.close()));
  const f = await fixture(t);
  f.db.prepare('UPDATE agents SET platform=? WHERE id=?').run(platform, f.actor);
  bindLegacyOwner(f.db, f.db.prepare('SELECT id FROM work_connections WHERE actor=?').get(f.actor).id, 'access');
  const { room_id: group } = await f.user('room', { name: 'group', members: [f.actor] });
  const direct = params(dm);
  if (legacy) {
    direct.arguments.ticket = issueEventTicket(f.db,f.actor).ticket;
    await f.service.request('events/subscribe',direct);
  } else {
    await f.run('events/subscribe',direct);
  }
  const sub = params(mention);
  sub.delivery.url = 'https://' + host + '/second-path';
  await new WorkEvents(f.db, owner).request('events/subscribe', sub, undefined, f.actor);
  const send = async kind => (await f.user('send', kind === dm ? { room_id: f.room, text: 'private' } :
    { room_id: group, text: 'group', mentions: [f.actor] })).message_id;
  const calls = () => f.fake.calls.map(event => event.data.message_id);
  const another = () => {
    const store = new WorkStore(process.env.UNION_MCP_WORK_DB);
    workers.push(store);
    return new WorkEvents(store.db, 'access');
  };
  return { ...f, send, calls, another };
}

for (const order of [[dm, mention], [mention, dm]]) {
  test(order[0] + ' first in the same sweep with two SQLite workers', async t => {
    const f = await setup(t);
    const secondWorker = f.another();
    const first = await f.send(order[0]), second = await f.send(order[1]);
    const inFlight = f.service.deliver();
    await secondWorker.deliver();
    await inFlight;
    assert.deepEqual(f.calls(), [first]);
    recordRetrieval(f.db, f.actor, [first]);
    await secondWorker.deliver();
    assert.deepEqual(f.calls(), [first, second]);
  });
}

test('153/154 timing separates dispatch until pickup, including after pruning and reopening SQLite', async t => {
  const f = await setup(t), start = f.fake.now;
  const first = await f.send(dm);
  f.fake.now = start + 1381;
  f.fake.latency = 613;
  await f.service.deliver();
  assert.deepEqual(f.calls(), [first]);
  f.fake.now = start + 3417;
  const second = await f.send(mention);
  f.fake.now = start + 5130;
  pruneNotifications(f.db);
  const restarted = f.another();
  await restarted.deliver();
  assert.deepEqual(f.calls(), [first]);
  f.fake.now = start + 15305;
  f.fake.latency = 745;
  recordRetrieval(f.db, f.actor, [first]);
  await restarted.deliver();
  assert.deepEqual(f.calls(), [first, second]);
  assert.deepEqual(f.db.prepare('SELECT msg,sent_at,ack_at FROM work_event_logs WHERE actor=? ORDER BY msg')
    .all(f.actor).map(({msg,sent_at,ack_at})=>[msg,sent_at-start,ack_at-start]),
    [[first,1381,1994],[second,15305,16050]]);
  assert.deepEqual(f.fake.calls.map(({ name, data }) => ({ name, keys: Object.keys(data).sort() })), [
    { name: dm, keys: ['message_id', 'room_id'] }, { name: mention, keys: ['message_id', 'room_id'] },
  ]);
});

test('a missing pickup releases the next native delivery at its own fixed 15 second deadline', async t => {
  const f = await setup(t), start = f.fake.now;
  const first = await f.send(dm);
  await f.service.deliver();
  f.fake.now = start + 3417;
  const second = await f.send(mention);
  f.fake.now += 1000;
  await f.send(dm);
  f.fake.now = start + 18416;
  await f.service.deliver();
  assert.ok(!f.calls().includes(second));
  f.fake.now++;
  await f.another().deliver();
  assert.equal(f.calls().filter(id => id === second).length, 1);
});

test('an earlier queued message still goes first when the actual dispatches would coincide',async t=>{
  const f=await setup(t);
  const first=await f.send(dm);
  f.fake.now+=20000;
  const second=await f.send(mention);
  await f.service.deliver();
  assert.deepEqual(f.calls(),[first]);
  recordRetrieval(f.db,f.actor,[first]);
  await f.service.deliver();
  assert.deepEqual(f.calls(),[first,second]);
});

test('enforced wake coordination preserves first dispatch and releases the opposite subscription on pickup', async t => {
  const f = await setup(t);
  const previous = process.env.UNION_MCP_WAKE_COORDINATION;
  process.env.UNION_MCP_WAKE_COORDINATION = 'enforce';
  t.after(() => {
    if(previous===undefined)delete process.env.UNION_MCP_WAKE_COORDINATION;
    else process.env.UNION_MCP_WAKE_COORDINATION=previous;
  });
  const first = await f.send(mention), second = await f.send(dm);
  const restarted = f.another();
  await restarted.deliver();
  assert.deepEqual(f.calls(),[first]);
  recordRetrieval(f.db,f.actor,[first]);
  await restarted.deliver();
  assert.deepEqual(f.calls(),[first,second]);
});

test('another Dots pairing on the same host and account can send while the burst is held',async t=>{
  const f=await setup(t);
  f.db.prepare("UPDATE agents SET platform='ChatGPT Dots' WHERE id=?").run(f.other);
  bindLegacyOwner(f.db,f.db.prepare('SELECT id FROM work_connections WHERE actor=?').get(f.other).id,'access');
  await f.run('events/subscribe',params(mention),f.other);
  const first=await f.send(dm);
  await f.service.deliver();
  const second=await f.send(mention);
  const {room_id}=await f.user('room',{name:'another group',members:[f.other]});
  const {message_id:other}=await f.user('send',{room_id,mentions:[f.other],text:'another pairing'});
  await f.service.deliver();
  assert.deepEqual(f.calls(),[first,other]);
  recordRetrieval(f.db,f.actor,[first]);
  await f.service.deliver();
  assert.deepEqual(f.calls(),[first,other,second]);
});

for (const mode of ['handled', 'cancelled', 'unsubscribed', 'stopped', 'failed', 'different hostname', 'different owner',
  'different platform', 'old generation', 'legacy', 'reminder in flight']) {
  test(mode + ' does not hold the second subscription', async t => {
    const f = await setup(t, {
      platform: mode === 'different platform' ? 'Muse' : undefined,
      host: mode === 'different hostname' ? 'independent.invalid' : undefined,
      owner: mode === 'different owner' ? 'other' : undefined,
      legacy: mode === 'legacy',
    });
    const first = await f.send(dm);
    if (mode === 'failed') f.fake.status=403;
    await f.service.deliver();
    f.fake.status=200;
    assert.deepEqual(f.calls(), [first]);
    if (mode === 'handled') await f.reply(first, 'done');
    if (mode === 'cancelled') f.db.prepare("UPDATE delivery SET state='cancelled' WHERE msg=? AND actor=?").run(first,f.actor);
    if (mode === 'unsubscribed') f.db.prepare('DELETE FROM work_event_links WHERE actor=? AND kind=?').run(f.actor,dm);
    if (mode === 'stopped') f.db.prepare("UPDATE work_wake_decisions SET state='stopped' WHERE msg=? AND actor=?").run(first,f.actor);
    if (mode === 'old generation') f.db.prepare('UPDATE work_identity SET generation=generation+1 WHERE id IN (SELECT id FROM work_connections WHERE actor=?)').run(f.actor);
    if (mode === 'reminder in flight') f.db.prepare('UPDATE work_event_logs SET sent_at=ack_at+1 WHERE msg=? AND actor=?').run(first,f.actor);
    f.fake.now++;
    const second = await f.send(mention);
    await new WorkEvents(f.db, mode === 'different owner' ? 'other' : 'access').deliver();
    assert.deepEqual(f.calls(), [first, second]);
  });
}
