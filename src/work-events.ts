import { ProtocolError, type McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import type { DatabaseSync } from 'node:sqlite';
import { WorkStore } from './work-store.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { check, hash } from './work-data.js';
import { dpapi } from './dashboard-media.js';
import { post, verifyCallback, type Target } from './work-events-webhook.js';

const descriptions = {
  'work.mentioned': 'Someone mentioned the paired Work agent.',
  'work.direct_message': 'The paired Work agent received a direct message.',
  'work.task_assigned': 'A task was assigned to the paired Work agent.',
  'work.steer': 'New guidance arrived for a Work task.',
  'work.message_created': 'A new message arrived in a Work room.',
  'work.task_completed': 'A task in a Work room was completed.',
};
const names = Object.keys(descriptions);
const events = Object.entries(descriptions).map(([name, description]) => ({
  name, description, delivery: ['webhook'],
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['ticket'],
    properties: {
      ticket: { type: 'string', description: 'Short-lived subscription ticket from the Work dashboard. Never use an agent token.' },
      room_id: { type: 'string', description: 'Optional Work room ID to monitor.' },
    },
  },
  payloadSchema: {
    type: 'object', additionalProperties: false, required: ['room_id', 'message_id'],
    properties: { room_id: { type: 'string' }, message_id: { type: 'integer' } },
  },
}));

const installed = new WeakSet<DatabaseSync>();
const activeAgent = "a.archived=0 AND a.secret IS NOT NULL AND a.scope IS NULL AND a.id NOT IN ('user','codex')";
const membership = (room = '?') => `SELECT 1 FROM members m JOIN rooms r ON r.id=m.room
  WHERE m.actor=a.id AND m.room=${room} AND NOT r.archived`;
const selected = `SELECT value FROM json_each(CASE WHEN p.actor IS NULL THEN '${JSON.stringify(names.slice(0, 3))}'
  WHEN json_valid(p.events) THEN CASE WHEN json_type(p.events)='array' THEN p.events END END)`;

function install(db: DatabaseSync) {
  if (installed.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS work_event_links(
      ticket TEXT NOT NULL, actor TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, expires INTEGER NOT NULL,
      id TEXT UNIQUE, owner TEXT, kind TEXT NOT NULL, room TEXT, sealed BLOB, verified INTEGER, target TEXT,
      version INTEGER DEFAULT 0, position INTEGER, pending INTEGER, attempts INTEGER DEFAULT 0, due INTEGER DEFAULT 0,
      lease TEXT, PRIMARY KEY(ticket,kind));
    CREATE INDEX IF NOT EXISTS work_event_actor ON work_event_links(actor);
    CREATE INDEX IF NOT EXISTS work_event_ready ON work_notifications(actor,kind,id);
    CREATE TRIGGER IF NOT EXISTS work_event_paired AFTER UPDATE OF owner ON work_event_links
      WHEN old.owner IS NULL BEGIN
      UPDATE work_event_links SET owner=new.owner WHERE ticket=new.ticket AND owner IS NULL;
    END;
    CREATE TRIGGER IF NOT EXISTS work_event_disconnect AFTER UPDATE OF secret,archived ON agents
      WHEN new.archived OR new.secret IS NOT old.secret BEGIN
      DELETE FROM work_event_links WHERE actor=old.id;
    END;
    CREATE TRIGGER IF NOT EXISTS work_event_leave AFTER DELETE ON members BEGIN
      DELETE FROM work_event_links WHERE actor=old.actor AND room=old.room;
      DELETE FROM work_notifications WHERE actor=old.actor AND room=old.room;
    END;
    CREATE TRIGGER IF NOT EXISTS work_event_archive AFTER UPDATE OF archived ON rooms WHEN new.archived BEGIN
      DELETE FROM work_event_links WHERE room=old.id;
      DELETE FROM work_notifications WHERE room=old.id;
    END;
    ${['INSERT','UPDATE'].map(action => `
      CREATE TRIGGER IF NOT EXISTS work_event_opt_${action} AFTER ${action} ON work_event_preferences BEGIN
        DELETE FROM work_event_links WHERE actor=new.actor AND NOT EXISTS (
          SELECT 1 FROM work_event_preferences p WHERE p.actor=new.actor AND kind IN (${selected}));
      END;`).join('')}
  `);
  installed.add(db);
}

// New subscriptions start at the current tail. Retain only undelivered events for live subscribers.
export function pruneNotifications(db: DatabaseSync) {
  install(db);
  db.prepare(`DELETE FROM work_notifications AS n WHERE NOT EXISTS (
    SELECT 1 FROM work_event_links s JOIN messages m ON m.id=n.msg AND m.room_id=n.room
    WHERE m.state!='cancelled' AND s.actor=n.actor AND s.kind=n.kind AND s.expires>?
    AND (s.room IS NULL OR s.room=n.room) AND s.position<n.id
  )`).run(Date.now());
}

export function issueEventTicket(db: DatabaseSync, actor: string) {
  install(db);
  const ticket = 'uevt_' + randomBytes(32).toString('hex');
  const expires_at = Date.now() + 300000;
  db.prepare('DELETE FROM work_event_links WHERE expires<=?').run(Date.now());
  check(db.prepare(`INSERT INTO work_event_links(ticket,actor,expires,kind)
    SELECT ?,a.id,?,value FROM agents a,json_each(?) WHERE a.id=? AND ${activeAgent}`)
    .run(hash(ticket), expires_at, JSON.stringify(names), actor).changes);
  return { ticket, expires_at };
}

export function revokeEventTickets(db: DatabaseSync, actor: string) {
  install(db);
  db.prepare('DELETE FROM work_event_links WHERE actor=?').run(actor);
}

const eligible = `FROM work_event_links s JOIN agents a ON a.id=s.actor
  LEFT JOIN work_event_preferences p ON p.actor=a.id
  WHERE ${activeAgent} AND s.id IS NOT NULL AND s.expires>? AND s.kind IN (${selected})
  AND (s.room IS NULL OR EXISTS (${membership('s.room')}))`;

export function activeEvents(db: DatabaseSync, actor: string, roomId?: string): string[] {
  install(db);
  return db.prepare(`SELECT DISTINCT s.kind ${eligible} AND a.id=?
    AND (? IS NULL OR ((s.room IS NULL OR s.room=?) AND EXISTS (${membership()})))`)
    .all(Date.now(), actor, roomId ?? null, roomId ?? null, roomId ?? null).map(row => String(row.kind));
}

const meta = { _meta: z.record(z.string(), z.unknown()).optional() };
const fields = {
  ...meta, name: z.enum(names),
  arguments: z.strictObject({ ticket: z.string().regex(/^uevt_[a-f0-9]{64}$/), room_id: z.string().min(1).max(128).optional() }),
};
const webhook = z.strictObject({ mode: z.literal('webhook'), url: z.string().max(2048) });
const subscribe = z.strictObject({
  ...fields, cursor: z.null().optional(), ttlMs: z.int().positive().nullish(),
  delivery: webhook.extend({ secret: z.string().max(94).regex(/^whsec_[A-Za-z0-9+/]+={0,2}$/).refine(value => {
    const key = Buffer.from(value.slice(6), 'base64');
    return key.length >= 24 && key.length <= 64 && key.toString('base64') === value.slice(6);
  }) }),
});
const unsubscribe = z.strictObject({ ...fields, delivery: webhook });
const invalid = () => new ProtocolError(-32602, 'Invalid event parameters or pairing');
const day = 86400000;

const next = `SELECT n.id FROM work_notifications n
  JOIN members m ON m.actor=n.actor AND m.room=n.room
  JOIN rooms r ON r.id=n.room AND NOT r.archived
  JOIN messages msg ON msg.id=n.msg AND msg.room_id=n.room AND msg.state!='cancelled'
  WHERE n.actor=s.actor AND n.kind=s.kind AND n.id>s.position AND (s.room IS NULL OR n.room=s.room)
  ORDER BY n.id LIMIT 1`;

export class WorkEvents {
  private binding = new Map<string, ReturnType<WorkEvents['bind']>>();
  constructor(private db: DatabaseSync, private owner: string) { install(db); }
  private async decode(id: string, sealed: Uint8Array): Promise<Target> {
    const clear = await dpapi(Buffer.from(sealed), 'Unprotect');
    try {
      const target = JSON.parse(clear.toString());
      if (target.id !== id) throw invalid();
      return target;
    } finally { clear.fill(0); }
  }

  async request(method: string, params: unknown, signal?: AbortSignal) {
    try {
      if (method === 'events/list') {
        if (!z.strictObject({ ...meta, cursor: z.null().optional() }).safeParse(params ?? {}).success) throw invalid();
        return { events };
      }
      if (method === 'events/unsubscribe') {
        const input = unsubscribe.safeParse(params);
        if (!input.success) throw invalid();
        const { name, arguments: args, delivery } = input.data;
        const ticket = hash(args.ticket);
        const row = this.db.prepare('SELECT actor FROM work_event_links WHERE ticket=?').get(ticket);
        if (row) {
          const id = this.identity(row.actor, ticket, name, args.room_id, delivery.url);
          this.db.prepare('DELETE FROM work_event_links WHERE ticket=? AND owner=? AND id=?').run(ticket, this.owner, id);
        }
        return {};
      }
      const input = subscribe.safeParse(params);
      if (method !== 'events/subscribe' || !input.success) throw invalid();
      const { _meta, ...subscription } = input.data;
      const key = hash(JSON.stringify(subscription));
      const pending = this.binding.get(key);
      if (pending) return await pending;
      const binding = this.bind(subscription, signal);
      this.binding.set(key, binding);
      try { return await binding; }
      finally { this.binding.delete(key); }
    } catch (error) {
      if (error instanceof ProtocolError) throw error;
      throw new ProtocolError(-32603, 'Event service unavailable');
    }
  }

  private identity(actor: unknown, ticket: string, name: string, room: string | undefined, url: string) {
    return 'sub_' + hash(JSON.stringify([this.owner, actor, url, name, ticket, room]));
  }

  private async bind(input: z.infer<typeof subscribe>, signal?: AbortSignal) {
    const { name, arguments: args, delivery: { url, secret } } = input;
    const ticket = hash(args.ticket), room = args.room_id ?? null;
    const read = () => this.db.prepare(`SELECT s.* FROM work_event_links s JOIN agents a ON a.id=s.actor
      LEFT JOIN work_event_preferences p ON p.actor=a.id
      WHERE s.ticket=? AND s.kind=? AND (s.owner IS NULL OR s.owner=?) AND s.expires>?
      AND ${activeAgent} AND s.kind IN (${selected})
      AND (? IS NULL OR EXISTS (${membership()}))`).get(ticket, name, this.owner, Date.now(), room, room);
    const row = read();
    if (!row) throw invalid();
    const id = this.identity(row.actor, ticket, name, args.room_id, url);
    if (row.id && row.id !== id) throw invalid();
    const allowed = () => !signal?.aborted && read()?.version === row.version;
    const prior = row.sealed ? await this.decode(id, row.sealed as Uint8Array) : undefined;
    const changed = prior?.secret !== secret;
    const target = { id, url, secret };
    const tag = hash(JSON.stringify([this.owner, row.actor, url, secret]));
    let verified = Number(this.db.prepare('SELECT max(verified) AS time FROM work_event_links WHERE actor=? AND target=?')
      .get(row.actor, tag)?.time);
    if (!verified || verified + 300000 <= Date.now()) {
      await verifyCallback(target, allowed, signal);
      verified = Date.now();
    }
    let sealed = row.sealed;
    if (changed) {
      const rotation = prior ? { previous: prior.secret, until: Date.now() + 300000 } : {};
      const clear = Buffer.from(JSON.stringify({ ...target, ...rotation }));
      try { sealed = await dpapi(clear, 'Protect'); } finally { clear.fill(0); }
    }
    if (!allowed()) throw invalid();
    const expires = Date.now() + Math.min(input.ttlMs ?? day, day);
    const result = this.db.prepare(`UPDATE work_event_links AS s SET
      id=?, owner=?, target=?, room=?, expires=?, verified=?, sealed=?, version=version+1,
      position=coalesce(position,(SELECT coalesce(max(id),0) FROM work_notifications))
      WHERE ticket=? AND kind=? AND (owner IS NULL OR owner=?) AND version=? AND expires>? AND EXISTS (
        SELECT 1 FROM agents a LEFT JOIN work_event_preferences p ON p.actor=a.id
        WHERE a.id=s.actor AND ${activeAgent} AND s.kind IN (${selected}) AND (? IS NULL OR EXISTS (${membership()})))`)
      .run(id, this.owner, tag, room, expires, verified, sealed, ticket, name, this.owner, row.version, Date.now(), room, room);
    if (!result.changes) throw invalid();
    return { id, refreshBefore: new Date(expires).toISOString(), cursor: null, truncated: false };
  }

  async deliver(signal?: AbortSignal) {
    if (signal?.aborted) return;
    const now = Date.now();
    this.db.prepare('DELETE FROM work_event_links WHERE expires<=?').run(now);
    const rows = this.db.prepare(`SELECT s.*, (${next}) AS notification ${eligible}
      AND s.owner=? AND s.due<=? AND notification IS NOT NULL ORDER BY s.due,notification LIMIT 4`)
      .all(now, this.owner, now);
    await Promise.all(rows.map(async row => {
      const lease = randomUUID(), id = String(row.id), notification = Number(row.notification);
      const attempts = row.pending === notification ? Number(row.attempts) : 0;
      // Another HTTP worker may have advanced or refreshed the subscription since selection.
      if (!this.db.prepare(`UPDATE work_event_links SET lease=?,due=?,pending=?,attempts=?
        WHERE id=? AND version=? AND position=? AND due<=?`)
        .run(lease, now + 45000, notification, attempts, id, row.version, row.position, now).changes) return;
      const allowed = () => !signal?.aborted && !!this.db.prepare(`SELECT 1 ${eligible}
        AND s.lease=? AND s.version=? AND s.owner=? AND (${next})=?`)
        .get(Date.now(), lease, row.version, this.owner, notification);
      let status = 0;
      try {
        const target = await this.decode(id, row.sealed as Uint8Array);
        if (allowed()) {
          const item = this.db.prepare('SELECT * FROM work_notifications WHERE id=?').get(notification)!;
          const eventId = 'evt_' + hash(id + ':' + notification);
          const event = { eventId, name: row.kind, timestamp: new Date(Number(item.created)).toISOString(),
            data: { room_id: item.room, message_id: item.msg }, cursor: null };
          status = (await post(target, event, eventId, false, allowed, signal)).status;
        }
      } catch { /* Transient transport and DPAPI failures use the same bounded backoff. */ }
      if (signal?.aborted) return;
      if (status === 410) {
        this.db.prepare('DELETE FROM work_event_links WHERE lease=? AND version=?').run(lease, row.version);
      } else if (attempts < 5 && (!status || status === 408 || status === 429 || status >= 500)) {
        this.db.prepare('UPDATE work_event_links SET due=?, attempts=?, lease=NULL WHERE lease=?')
          .run(Date.now() + 2000 * 2 ** attempts, attempts + 1, lease);
      } else {
        this.db.prepare('UPDATE work_event_links SET position=?,pending=NULL,attempts=0,due=0,lease=NULL WHERE lease=?')
          .run(notification, lease);
      }
    }));
  }
}

export function openWorkEvents(owner: string) {
  const path = process.env.UNION_MCP_WORK_DB;
  if (!path?.trim()) return;
  const store = new WorkStore(path);
  const service = new WorkEvents(store.db, owner);
  const stop = new AbortController();
  const poll = async () => {
    if (path !== process.env.UNION_MCP_WORK_DB) { stop.abort(); return; }
    try { await service.deliver(stop.signal); }
    catch { if (!stop.signal.aborted) console.error('union-mcp: Work event dispatch unavailable.'); }
    if (!stop.signal.aborted) timer = setTimeout(poll, 1000).unref();
  };
  let timer = setTimeout(poll, 1000).unref();
  return {
    register(mcp: McpServer, signal: AbortSignal) {
      if (path !== process.env.UNION_MCP_WORK_DB) return;
      mcp.server.registerCapabilities({ events: {} } as Parameters<typeof mcp.server.registerCapabilities>[0]);
      for (const name of ['events/list', 'events/subscribe', 'events/unsubscribe']) {
        mcp.server.setRequestHandler(name, { params: z.unknown() }, params => service.request(name, params, signal));
      }
    },
    close() { clearTimeout(timer); stop.abort(); store.close(); },
  };
}
