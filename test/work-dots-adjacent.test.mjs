import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture, params } from './work-webhook-fixture.mjs';
import { WorkEvents, issueEventTicket, pruneNotifications } from '../dist/work-events.js';
import { WorkStore } from '../dist/work-store.js';
import { bindLegacyOwner } from '../dist/work-connections.js';
import { recordRetrieval } from '../dist/work-receipts.js';
import { webhookTimeoutMs } from '../dist/work-events-webhook.js';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import https from 'node:https';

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

function holdHTTP(t, f, first) {
  let release, notify;
  const started = new Promise(resolve => { notify = resolve; });
  t.mock.method(https, 'request', ({signal}, respond) => {
    const req = new EventEmitter();
    req.end = bytes => {
      const body = JSON.parse(bytes);
      f.fake.calls.push(body);
      const ack = (statusCode = 200) => respond(Object.assign(Readable.from([]), { statusCode }));
      if (body.data.message_id === first) {
        const abort = () => req.emit('error', signal.reason);
        signal.addEventListener('abort', abort, {once:true});
        release = status => { signal.removeEventListener('abort', abort); ack(status); };
        notify();
      } else ack();
    };
    return req;
  });
  return { started, release: status => release(status) };
}

for (const order of [[dm, mention], [mention, dm]]) {
  test(order[0] + ' first in the same sweep with two SQLite workers', async t => {
    const f = await setup(t);
    const secondWorker = f.another();
    const first = await f.send(order[0]), second = await f.send(order[1]);
    const held = holdHTTP(t, f, first);
    const inFlight = f.service.deliver();
    await held.started;
    try {
      await secondWorker.deliver();
      assert.deepEqual(f.calls(), [first]);
    } finally {
      held.release();
      await inFlight;
    }
    await secondWorker.deliver();
    await f.service.deliver();
    assert.deepEqual(f.calls(), [first, second]);
  });
}

test('pickup during the first HTTP request does not allow overlapping native HTTP sends', async t => {
  const f=await setup(t),first=await f.send(dm);
  const held=holdHTTP(t,f,first),inFlight=f.service.deliver();
  await held.started;
  recordRetrieval(f.db,f.actor,[first]);
  const second=await f.send(mention);
  try {
    await f.another().deliver();
    assert.deepEqual(f.calls(),[first]);
  } finally {
    held.release();
    await inFlight;
  }
  await f.service.deliver();
  assert.deepEqual(f.calls(),[first,second]);
});

for (const [order, gap, sent, ack] of [[[dm, mention], 3417, 1381, 1994], [[mention, dm], 3406, 386, 1481]]) {
test(order[0] + ' first, ACK without pickup releases opposite subscription at ' + gap + 'ms after reopening SQLite', async t => {
  const f = await setup(t), start = f.fake.now;
  const first = await f.send(order[0]);
  f.fake.now = start + sent;
  f.fake.latency = ack - sent;
  await f.service.deliver();
  assert.deepEqual(f.calls(), [first]);
  f.fake.now = start + gap;
  const second = await f.send(order[1]);
  f.fake.now = start + gap + 500;
  pruneNotifications(f.db);
  const restarted = f.another();
  f.fake.latency = 745;
  await restarted.deliver();
  await restarted.deliver();
  assert.deepEqual(f.calls(), [first, second]);
  assert.deepEqual(f.db.prepare('SELECT msg,sent_at,ack_at,read_at FROM work_event_logs WHERE actor=? ORDER BY msg')
    .all(f.actor).map(({read_at})=>read_at),[null,null]);
  assert.deepEqual(f.db.prepare('SELECT msg,sent_at,ack_at FROM work_event_logs WHERE actor=? ORDER BY msg')
    .all(f.actor).map(({msg,sent_at,ack_at})=>[msg,sent_at-start,ack_at-start]),
    [[first,sent,ack],[second,gap+500,gap+1245]]);
  assert.deepEqual(f.fake.calls.map(({ name, data }) => ({ name, keys: Object.keys(data).sort() })), [
    { name: order[0], keys: ['message_id', 'room_id'] }, { name: order[1], keys: ['message_id', 'room_id'] },
  ]);
});
}

test('a queued same-kind message keeps its 15 second throttle without holding the opposite subscription', async t => {
  const f = await setup(t), start = f.fake.now;
  const first = await f.send(dm);
  await f.service.deliver();
  f.fake.now = start + 3417;
  const sameKind=await f.send(dm);
  f.fake.now += 1000;
  const opposite = await f.send(mention);
  f.fake.now = start + 14999;
  await f.service.deliver();
  assert.deepEqual(f.calls(),[first,opposite]);
  f.fake.now++;
  await f.another().deliver();
  assert.deepEqual(f.calls(),[first,opposite,sameKind]);
});

test('an earlier queued message still goes first when the actual dispatches would coincide',async t=>{
  const f=await setup(t);
  const first=await f.send(dm);
  f.fake.now+=20000;
  const second=await f.send(mention);
  await f.service.deliver();
  assert.equal(f.calls()[0],first);
  await f.service.deliver();
  assert.deepEqual(f.calls(),[first,second]);
});

test('enforced wake coordination preserves first dispatch and releases the opposite subscription on ACK', async t => {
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
  await restarted.deliver();
  assert.deepEqual(f.calls(),[first,second]);
});

test('another Dots pairing on the same host and account can send during a native HTTP request',async t=>{
  const f=await setup(t);
  f.db.prepare("UPDATE agents SET platform='ChatGPT Dots' WHERE id=?").run(f.other);
  bindLegacyOwner(f.db,f.db.prepare('SELECT id FROM work_connections WHERE actor=?').get(f.other).id,'access');
  await f.run('events/subscribe',params(mention),f.other);
  const first=await f.send(dm);
  const held=holdHTTP(t,f,first),inFlight=f.service.deliver();
  await held.started;
  const second=await f.send(mention);
  const {room_id}=await f.user('room',{name:'another group',members:[f.other]});
  const {message_id:other}=await f.user('send',{room_id,mentions:[f.other],text:'another pairing'});
  try {
    await f.another().deliver();
    assert.deepEqual(f.calls(),[first,other]);
  } finally {
    held.release();
    await inFlight;
  }
  await f.service.deliver();
  assert.deepEqual(f.calls(),[first,other,second]);
});

for (const mode of ['abandoned preparation','abandoned HTTP','missing lease']) {
test(mode + ' cannot hold the opposite subscription indefinitely', async t => {
  const f=await setup(t),first=await f.send(dm);
  const pending=f.db.prepare('SELECT id FROM work_notifications WHERE msg=? AND actor=? AND kind=?').get(first,f.actor,dm).id;
  f.db.prepare('UPDATE work_event_links SET pending=?,lease=?,due=? WHERE actor=? AND kind=?')
    .run(pending,mode==='missing lease'?null:'abandoned',f.fake.now+45000,f.actor,dm);
  if(mode!=='abandoned preparation')f.db.prepare('UPDATE work_event_logs SET attempts=1,sent_at=? WHERE msg=? AND actor=?')
    .run(f.fake.now,first,f.actor);
  const second=await f.send(mention);
  f.fake.now+=mode==='abandoned HTTP'?10001:1001;
  await f.another().deliver();
  assert.deepEqual(f.calls(),[second]);
});
}

test('a failed first HTTP releases the other subscription, leaving existing retry behavior intact',async t=>{
  const f=await setup(t),start=f.fake.now,first=await f.send(dm);
  f.fake.status=503;
  await f.service.deliver();
  assert.deepEqual(f.calls(),[first]);
  const second=await f.send(mention);
  f.fake.status=200;
  f.fake.now=start+1000;
  await f.another().deliver();
  assert.deepEqual(f.calls(),[first,second]);
  f.fake.now=start+2000;
  await f.service.deliver();
  await f.service.deliver();
  assert.deepEqual(f.calls(),[first,second,first]);
  assert.equal(f.fake.calls[0].eventId,f.fake.calls[2].eventId,'retry preserves the existing event ID');
});

test('an HTTP retry holds the opposite subscription only until the retry completes', async t => {
  const f = await setup(t), first = await f.send(dm);
  f.fake.status = 503;
  await f.service.deliver();
  f.fake.now += 2000;
  const held = holdHTTP(t, f, first), retry = f.service.deliver();
  const worker = f.another();
  await held.started;
  const second = await f.send(mention);
  try {
    assert.equal(f.fake.calls[1].eventId, f.fake.calls[0].eventId);
    await worker.deliver();
    assert.deepEqual(f.calls(), [first, first]);
  } finally {
    held.release(503);
    await retry;
  }
  await worker.deliver();
  await f.service.deliver();
  assert.deepEqual(f.calls(), [first, first, second]);
});

test('unsubscribe revokes a link immediately while its active HTTP still holds the opposite subscription', async t => {
  const f = await setup(t), first = await f.send(dm);
  const direct = params(dm).delivery;
  const {id} = f.db.prepare('SELECT id FROM work_event_links WHERE actor=? AND kind=?').get(f.actor, dm);
  const held = holdHTTP(t, f, first), inFlight = f.service.deliver();
  const worker = f.another();
  await held.started;
  let second;
  try {
    await f.run('events/unsubscribe', {name:dm, delivery:{mode:direct.mode, url:direct.url}});
    assert.equal(f.db.prepare('SELECT id FROM work_event_links WHERE id=?').get(id), undefined);
    assert.equal(f.db.prepare('SELECT id FROM work_event_callback_digests WHERE id=?').get(id), undefined);
    await f.send(dm);
    second = await f.send(mention);
    await worker.deliver();
    assert.deepEqual(f.calls(), [first]);
  } finally {
    held.release();
    await inFlight;
  }
  await worker.deliver();
  await f.service.deliver();
  assert.deepEqual(f.calls(), [first, second]);
});

test('cancelling a worker releases its active HTTP when the transport settles', async t => {
  const f = await setup(t), first = await f.send(dm), stop = new AbortController();
  const held = holdHTTP(t, f, first), inFlight = f.service.deliver(stop.signal);
  const worker = f.another();
  await held.started;
  const second = await f.send(mention);
  try {
    await worker.deliver();
    assert.deepEqual(f.calls(), [first]);
  } finally {
    stop.abort();
    await inFlight;
  }
  await worker.deliver();
  assert.deepEqual(f.calls(), [first, second]);
});

test('an abandoned HTTP expires at its timeout and late completion leaves the new flight intact', async t => {
  const f = await setup(t), first = await f.send(dm);
  const held = holdHTTP(t, f, first), inFlight = f.service.deliver();
  const worker = f.another();
  const flights = () => f.db.prepare('SELECT kind FROM work_event_http_flights').all().map(row => row.kind);
  await held.started;
  let nextHeld, nextFlight;
  try {
    const second = await f.send(mention);
    f.fake.now += webhookTimeoutMs - 1;
    await worker.deliver();
    assert.deepEqual(f.calls(), [first]);
    f.fake.now++;
    nextHeld = holdHTTP(t, f, second);
    nextFlight = worker.deliver();
    await nextHeld.started;
    assert.deepEqual(f.calls(), [first, second]);
    assert.deepEqual(flights(), [mention], 'a new send prunes the expired flight');
  } finally {
    held.release();
    await inFlight;
    if (nextFlight) {
      try {
        assert.deepEqual(flights(), [mention], 'an old lease cannot clear a newer flight');
      } finally {
        nextHeld.release();
        await nextFlight;
      }
    }
  }
  assert.deepEqual(flights(), []);
});

for (const scope of ['callback hostname', 'pairing generation']) {
  test('a different ' + scope + ' is independent of a live HTTP request', async t => {
    const f = await setup(t, {host:scope === 'callback hostname' ? 'independent.invalid' : undefined});
    const first = await f.send(dm);
    const held = holdHTTP(t, f, first), inFlight = f.service.deliver();
    await held.started;
    try {
      if (scope === 'pairing generation') f.db.prepare(`UPDATE work_identity SET generation=generation+1
        WHERE id IN (SELECT id FROM work_connections WHERE actor=?)`).run(f.actor);
      const second = await f.send(mention);
      await f.another().deliver();
      assert.deepEqual(f.calls(), [first, second]);
    } finally {
      held.release();
      await inFlight;
    }
  });
}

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
