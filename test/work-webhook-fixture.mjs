import {confirmEventClient} from './work-event-fixture.mjs';
import './enable-work.mjs';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import https from 'node:https';
import dns from 'node:dns/promises';
import { WorkStore } from '../dist/work-store.js';
import { WorkEvents } from '../dist/work-events.js';
import { workSettings } from '../dist/dashboard-work-settings.js';

export const names = ['work.mentioned', 'work.direct_message', 'work.task_assigned', 'work.steer'];
export const url = 'https://fixture.invalid/private-path';
export const params = (name = names[1], room_id) => ({
  name, arguments: room_id ? { room_id } : {},
  delivery: { mode: 'webhook', url, secret: 'whsec_' + randomBytes(32).toString('base64') },
});

export async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'work-events-bound-'));
  const file = join(dir, 'work.sqlite');
  const store = new WorkStore(file);
  const previous = { ...process.env };
  process.env.UNION_MCP_WORK_DB = file;
  process.env.UNION_MCP_WORK_EVENT_TTL_SECONDS = '240';
  t.after(() => {
    for (const key of ['UNION_MCP_WORK_DB', 'UNION_MCP_WORK_EVENT_TTL_SECONDS']) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const user = (action, data) => store.call('user', { action, ...data, operation_id: randomUUID() });
  const { agent_id: actor } = await user('pair', { name: 'Bot' });
  const { agent_id: other } = await user('pair', { name: 'Other' });
  confirmEventClient(store.db,actor);
  confirmEventClient(store.db,other);
  const { room_id: room } = await user('room', { peer_id: actor });
  const fake = { status: 200, calls: [], now: Date.now() };
  t.mock.method(Date, 'now', () => fake.now);
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  t.mock.method(https, 'request', (_, respond) => {
    const req = new EventEmitter();
    req.end = bytes => {
      const body = JSON.parse(bytes);
      const res = Readable.from([Buffer.from(JSON.stringify({ challenge: body.challenge }))]);
      if (body.eventId) {fake.calls.push(body);fake.now+=fake.latency??0;}
      res.statusCode = body.eventId ? fake.status : 200;
      respond(res);
    };
    return req;
  });
  const settings = async data => {
    let body;
    const req = Object.assign(Readable.from(data ? [JSON.stringify({ agent_id: actor, ...data })] : []),
      { method: data ? 'POST' : 'GET' });
    await workSettings(store, '/api/work/events', req, {
      writeHead: status => assert.equal(status, 200), end: json => { body = JSON.parse(json); },
    }, true, () => true);
    return body;
  };
  const view = async data => (await settings(data)).subscriptions.find(row => row.agent_id === actor);
  const { db } = store;
  const service = new WorkEvents(db, 'access');
  const run = (method, args, bot = actor) => service.request(method, args, undefined, bot);
  const reply = (reply_to, text, ack_reply = true) => store.call(actor, {
    action: 'send', reply_to, text, room_id: room, operation_id: randomUUID(), ack_reply,
  });
  return { actor, other, store, db, room, user, service, run, fake, settings, view, reply };
}
