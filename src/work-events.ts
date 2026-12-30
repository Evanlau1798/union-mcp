import {attestSender,decide,outcome,coordinating,checkOutbox} from './scheduler/wake.js';
import {beginAttempt,finishAttempt} from './work-timing.js';
import { ProtocolError, type McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import {currentTurn} from './work-handling.js';
import {advanceRecovery,enabled,recoveryNext,unwatch} from './work-recovery.js';
import {mail} from './work-sharing.js';
import { WorkStore } from './work-store.js';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { check, hash } from './work-data.js';
import { dpapi } from './dashboard-media.js';
import { post, verifyCallback, type Target } from './work-events-webhook.js';
import { withoutWakeTest } from './work-wake-test.js';
import { adjacentWakeBlocked, adjacentWakeMs, eventLeaseMs, installNativeWakeCheck, startNativeWake } from './work-dots-native.js';
import { eventAgent, authorizedEvent, allowsTicket, descriptions, eligible, install, membership, names, selected } from './work-events-monitor.js';
export { activeEvents } from './work-events-monitor.js';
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
const boundEvents = events.map(e => ({ ...e, inputSchema: {
  ...e.inputSchema, required: [], properties: { room_id: e.inputSchema.properties.room_id },
} }));

// New subscriptions start at the current tail. Retain only undelivered events for live subscribers.
export function pruneNotifications(db: DatabaseSync) {
  install(db);
  db.prepare(`DELETE FROM work_notifications AS n WHERE NOT EXISTS (
    SELECT 1 FROM work_event_links s JOIN messages m ON m.id=n.msg AND m.room_id=n.room
    WHERE m.state!='cancelled' AND s.actor=n.actor AND s.kind=n.kind AND s.expires>?
    AND (s.room IS NULL OR s.room=n.room) AND s.position<n.id
  )`).run(Date.now());
}

export function issueEventTicket(db: DatabaseSync, actor: string, selection?: readonly string[]) {
  install(db);
  const ticket = 'uevt_' + randomBytes(32).toString('hex');
  const expires_at = Date.now() + 300000;
  db.prepare('DELETE FROM work_event_links WHERE expires<=?').run(Date.now());
  // Existing standalone tickets without a dashboard selection only authorize the original three events.
  const allowed = selection ?? (db.prepare('SELECT 1 FROM work_event_preferences WHERE actor=?').get(actor) ? names : names.slice(0, 3));
  check(db.prepare(`INSERT INTO work_event_links(ticket,actor,expires,kind)
    SELECT ?,a.id,?,value FROM agents a,json_each(?) WHERE a.id=? AND ${eventAgent} AND ${allowsTicket}`)
    .run(hash(ticket), expires_at, JSON.stringify(allowed), actor).changes);
  return { ticket, expires_at };
}

export function revokeEventTickets(db: DatabaseSync, actor: string) {
  install(db);
  db.exec('SAVEPOINT revoke_events');
  try {
    db.prepare('DELETE FROM work_event_epochs WHERE actor=?').run(actor);
    db.prepare('DELETE FROM work_event_links WHERE actor=?').run(actor);
    db.prepare('DELETE FROM work_event_tests WHERE actor=? AND passed_at IS NULL').run(actor);
  } catch (error) {
    db.exec('ROLLBACK TO revoke_events');
    throw error;
  } finally { db.exec('RELEASE revoke_events'); }
}

const meta = { _meta: z.record(z.string(), z.unknown()).optional() };
const fields = {
  ...meta, name: z.enum(names),
  arguments: z.strictObject({ ticket: z.string().regex(/^uevt_[a-f0-9]{64}$/).optional(),
    room_id: z.string().min(1).max(128).optional() }).default({}),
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
function maxTtl() {
  const seconds = Number(process.env.UNION_MCP_WORK_EVENT_TTL_SECONDS);
  return Number.isSafeInteger(seconds) && seconds > 0 ? Math.min(86400, Math.max(240, seconds)) * 1000 : 86400000;
}

const next = `coalesce((SELECT n.id FROM work_notifications n
  JOIN members m ON m.actor=n.actor AND m.room=n.room
  JOIN rooms r ON r.id=n.room AND NOT r.archived
  JOIN messages msg ON msg.id=n.msg AND msg.room_id=n.room AND msg.state!='cancelled'
  WHERE n.actor=s.actor AND n.kind=s.kind AND n.id>s.position AND (s.room IS NULL OR n.room=s.room)
  AND ${enabled('n.actor','n.room')} AND ${currentTurn('msg','$clock')}
  AND ${withoutWakeTest('msg',true,{actor:'n.actor',clock:'$clock'})}
  ORDER BY n.id LIMIT 1),(${recoveryNext}))`;

export class WorkEvents {
  private dueNotifications?: StatementSync;
  private binding = new Map<string, ReturnType<WorkEvents['bind']>>();
  constructor(private db: DatabaseSync, private owner: string) {
    install(db);
    checkOutbox(db);
    installNativeWakeCheck(db);
  }
  private async decode(id: string, sealed: Uint8Array): Promise<Target> {
    const clear = await dpapi(Buffer.from(sealed), 'Unprotect');
    try {
      const target = JSON.parse(clear.toString());
      if (target.id !== id) throw invalid();
      return target;
    } finally { clear.fill(0); }
  }

  epoch(actor: string) {
    const find = () => this.db.prepare(`SELECT epoch FROM work_event_epochs e JOIN agents a ON a.id=e.actor WHERE a.id=? AND ${eventAgent}`).get(actor)?.epoch;
    const epoch = find();
    if (epoch) return String(epoch);
    this.db.prepare(`INSERT OR IGNORE INTO work_event_epochs SELECT a.id,? FROM agents a WHERE a.id=? AND ${eventAgent}`)
      .run(randomUUID(), actor);
    return String(find() ?? '');
  }

  private ticket(input: z.infer<typeof unsubscribe>, actor?: string, epoch?: string) {
    const { arguments: args, name, delivery } = input;
    if (actor === undefined) {
      if (!args.ticket) throw invalid();
      return hash(args.ticket);
    }
    if (args.ticket || !epoch) throw invalid();
    return 'auto:' + hash(JSON.stringify([this.owner, actor, epoch, name, args.room_id, delivery.url]));
  }

  async request(method: string, params: unknown, signal?: AbortSignal, actor?: string, guard?: () => boolean, epoch?: string) {
    try {
      if (method === 'events/list') {
        if (!z.strictObject({ ...meta, cursor: z.null().optional() }).safeParse(params ?? {}).success) throw invalid();
        return { events: actor === undefined ? events : boundEvents };
      }
      if (actor !== undefined) epoch ??= this.epoch(actor);
      if (signal?.aborted || (guard && !guard())) throw invalid();
      if (method === 'events/unsubscribe') {
        const input = unsubscribe.safeParse(params);
        if (!input.success) throw invalid();
        const { name, arguments: args, delivery } = input.data;
        const ticket = this.ticket(input.data, actor, epoch);
        if (actor !== undefined) {
          unwatch(this.db,ticket);
          this.db.prepare('DELETE FROM work_event_links WHERE ticket=? AND actor=? AND owner=?').run(ticket, actor, this.owner);
          return {};
        }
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
      const ticket = this.ticket(subscription, actor, epoch);
      const key = hash(JSON.stringify([ticket, subscription]));
      const pending = this.binding.get(key);
      if (pending) return await pending;
      const binding = this.bind(subscription, ticket, signal, actor, epoch, guard);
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

  private async bind(input: z.infer<typeof subscribe>, ticket: string, signal?: AbortSignal, actor?: string,
    epoch?: string, guard?: () => boolean) {
    const { name, arguments: args, delivery: { url, secret } } = input;
    const room = args.room_id ?? null;
    if (actor !== undefined && epoch) {
      const now = Date.now();
      this.db.prepare('DELETE FROM work_event_links WHERE ticket=? AND expires<=?').run(ticket, now);
      // Reserve a version before any async work. Revocation or a replacement invalidates that version.
      this.db.prepare(`INSERT OR IGNORE INTO work_event_links(ticket,actor,expires,kind,owner,room,version)
        SELECT ?,a.id,?,?,?,?,? FROM agents a JOIN work_event_epochs e ON e.actor=a.id
        LEFT JOIN work_event_preferences p ON p.actor=a.id
        WHERE a.id=? AND e.epoch=? AND ${eventAgent} AND ? IN (${selected})
        AND (? IS NULL OR EXISTS (${membership()}))
        AND (SELECT count(*) FROM work_event_links WHERE actor=a.id AND expires>?)<128`)
        .run(ticket, now + 300000, name, this.owner, room, randomInt(2 ** 46), actor, epoch, name, room, room, now);
    }
    const read = () => this.db.prepare(`SELECT s.* FROM work_event_links s JOIN agents a ON a.id=s.actor
      LEFT JOIN work_event_preferences p ON p.actor=a.id
      WHERE s.ticket=? AND s.kind=? AND (s.owner IS NULL OR s.owner=?) AND s.expires>?
      AND ${authorizedEvent} AND s.kind IN (${selected})
      AND (? IS NULL OR EXISTS (${membership()}))`).get(ticket, name, this.owner, Date.now(), room, room);
    const row = read();
    if (!row) throw invalid();
    const id = this.identity(row.actor, ticket, name, args.room_id, url);
    if (row.id && row.id !== id) throw invalid();
    const allowed = () => !signal?.aborted && (!guard || guard()) && read()?.version === row.version;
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
    const expires = Date.now() + Math.min(input.ttlMs ?? Infinity, maxTtl());
    const hostDigest = hash(new URL(url).hostname.replace(/\.$/, '').toLowerCase());
    const commitBind = () => {
      const result = this.db.prepare(`UPDATE work_event_links AS s SET
        id=?, owner=?, target=?, room=?, expires=?, verified=?, sealed=?, version=version+1,
        position=coalesce(position,coalesce((SELECT seq FROM sqlite_sequence WHERE name='work_notifications'),0))
        WHERE ticket=? AND kind=? AND (owner IS NULL OR owner=?) AND version=? AND expires>? AND EXISTS (
          SELECT 1 FROM agents a LEFT JOIN work_event_preferences p ON p.actor=a.id
          WHERE a.id=s.actor AND ${authorizedEvent} AND s.kind IN (${selected}) AND (? IS NULL OR EXISTS (${membership()})))`)
        .run(id, this.owner, tag, room, expires, verified, sealed, ticket, name, this.owner, row.version, Date.now(), room, room);
      if (!result.changes) throw invalid();
      this.db.prepare('INSERT OR REPLACE INTO work_event_callback_digests(id,digest) VALUES(?,?)').run(id, hostDigest);
      if(actor&&name==='work.direct_message')attestSender(this.db,actor,'webhook',id,Number(row.version)+1);
    };
    if (this.db.isTransaction) commitBind();
    else {
      this.db.exec('BEGIN IMMEDIATE');
      try { commitBind(); this.db.exec('COMMIT'); }
      finally { if (this.db.isTransaction) this.db.exec('ROLLBACK'); }
    }
    return { id, refreshBefore: new Date(expires).toISOString(), cursor: null, truncated: false };
  }

  async deliver(signal?: AbortSignal, onWakeAcknowledged?: () => void) {
    if (signal?.aborted) return;
    const now = Date.now();
    this.db.prepare('DELETE FROM work_event_links WHERE expires<=?').run(now);
    // Preserve the same-subscription coalescing window for repeated events.
    const query = this.dueNotifications ??= this.db.prepare(`SELECT s.*, (${next}) AS notification ${eligible}
      AND s.owner=? AND s.due<=? AND notification IS NOT NULL
        AND (s.ticket NOT LIKE 'auto:%' OR NOT EXISTS(
          SELECT 1 FROM work_event_logs l JOIN delivery d ON d.actor=l.actor AND d.msg=l.msg
          JOIN messages recent ON recent.id=l.msg
          WHERE l.actor=s.actor AND l.subscription=s.id AND l.ack_at>? AND l.reply_at IS NULL AND d.state='stored'
          AND ${withoutWakeTest('recent',true,{actor:'l.actor',clock:'$clock'})}
        )) AND NOT (${adjacentWakeBlocked('notification')})
      ORDER BY s.due,notification LIMIT 4`);
    const rows = query.all({clock:now},now, this.owner, now,now-adjacentWakeMs);
    let revisit=Infinity;
    await Promise.all(rows.map(async row => {
      const lease = randomUUID(), id = String(row.id), notification = Number(row.notification);
      const attempts = row.pending === notification ? Number(row.attempts) : 0;
      // Another HTTP worker may have advanced or refreshed the subscription since selection.
      if (!this.db.prepare(`UPDATE work_event_links SET lease=?,due=?,pending=?,attempts=?
        WHERE id=? AND version=? AND position=? AND due<=?`)
        .run(lease, now + eventLeaseMs, notification, attempts, id, row.version, row.position, now).changes) return;
      const allowed = () => !signal?.aborted && !!this.db.prepare(`SELECT 1 ${eligible}
        AND s.lease=? AND s.version=? AND s.owner=? AND s.due>$clock AND (${next})=?`)
        .get({clock:Date.now()},Date.now(), lease, row.version, this.owner, notification);
      const item = notification<0 ? this.db.prepare('SELECT * FROM work_recovery WHERE actor=? AND msg=?').get(row.actor,-notification)
        : this.db.prepare('SELECT * FROM work_notifications WHERE id=?').get(notification);
      if (!item) return;
      const delivery={actor:String(row.actor),msg:Number(item.msg),room:String(item.room),created:Number(item.created),
        subscription:id,route:'webhook' as const,recovery:notification<0};
      let cancelled=false,dispatched=false,flight=false;
      let release:(()=>void)|undefined;
      const log = [row.actor, item.msg, id];
      let attempt:number|bigint|undefined;
      const select=(dispatch=false)=>{
        this.db.exec('BEGIN IMMEDIATE');
        try{
          const held=dispatch&&notification>0&&this.db.prepare(`SELECT 1 FROM work_event_links s
            JOIN agents a ON a.id=s.actor LEFT JOIN work_event_preferences p ON p.actor=s.actor
            WHERE s.lease=? AND ${adjacentWakeBlocked('$notification')}`)
            .get({clock:Date.now(),notification},lease);
          const decision=!held&&allowed()?decide(this.db,delivery,lease,dispatch,dispatch?undefined:undo=>release=undo):'wait';
          if(decision!=='send'){
            cancelled=true;
            const cutoff=delivery.created+500;
            if(decision==='wait'&&cutoff>Date.now())revisit=Math.min(revisit,cutoff,Date.now()+100);
            const advance=decision==='skip'&&notification>0;
            if(decision==='skip'&&notification<0)this.db.prepare(`DELETE FROM work_recovery WHERE actor=? AND msg=?
              AND NOT EXISTS(SELECT 1 FROM work_wake_decisions q JOIN work_event_links s ON s.id=q.subscription
                WHERE q.actor=work_recovery.actor AND q.msg=work_recovery.msg AND s.id!=? AND s.expires>?
                AND q.state NOT IN ('refused','unknown','stopped','failed'))`).run(row.actor,item.msg,id,Date.now());
            this.db.prepare(`UPDATE work_event_links SET lease=NULL,due=?,position=max(position,?),
              pending=CASE WHEN ? THEN NULL ELSE pending END WHERE lease=?`)
              .run(notification<0?Date.now()+500:0,advance?notification:0,Number(advance),lease);
          } else if(dispatch) {
            const sent=Date.now();
            flight=notification>0&&startNativeWake(this.db,lease,notification,sent);
            this.db.prepare(`UPDATE work_event_logs SET sent_at=?,attempts=?,retry_at=NULL
              WHERE actor=? AND msg=? AND subscription=?`).run(sent, attempts + 1, ...log);
            attempt=beginAttempt(this.db,String(row.actor),Number(item.msg),'webhook',sent);
          }
          this.db.exec('COMMIT');
          return !cancelled;
        }finally{if(this.db.isTransaction)this.db.exec('ROLLBACK')}
      };
      if(!select())return;
      // A notification queued before monitoring was installed has no history yet.
      this.db.prepare(`INSERT OR IGNORE INTO work_event_logs(actor,msg,subscription,kind,room,created)
        VALUES(?,?,?,?,?,?)`).run(row.actor,item.msg,id,item.kind,item.room,item.created);
      let status = 0, failure = 'decrypt';
      try {
        const target = await this.decode(id, row.sealed as Uint8Array);
        failure = 'transport';
        if (URL.canParse(target.url)) {
          try {
            const hostDigest = hash(new URL(target.url).hostname.replace(/\.$/, '').toLowerCase());
            this.db.prepare('INSERT OR IGNORE INTO work_event_callback_digests(id,digest) SELECT ?,? WHERE EXISTS(SELECT 1 FROM work_event_links WHERE id=?)')
              .run(id, hostDigest, id);
          } catch { /* Opportunistic backfill for pre-P5b subscriptions. */ }
        }
        if (allowed()) {
          const eventId = 'evt_' + hash(id + ':' + notification + (notification<0 ? ':'+item.reminders+':'+item.notified : ''));
          const event = { eventId, name: row.kind, timestamp: new Date(Number(item.created)).toISOString(),
            data: { room_id: item.room, message_id: item.msg }, cursor: null };
          status = (await post(target, event, eventId, false, () => {
            if (!select(true)) return false;
            dispatched=true;
            return true;
          }, signal)).status;
        } else return;
      } catch (error) {
        const data = error instanceof ProtocolError ? error.data : null;
        const reason = data && typeof data === 'object' && 'reason' in data ? String(data.reason) : '';
        if (['dns_failed', 'timeout', 'invalid_url', 'connection_failed'].includes(reason)) failure = reason;
      } finally {
        if (this.db.isOpen) {
          if (flight) this.db.prepare('DELETE FROM work_event_http_flights WHERE lease=?').run(lease);
          if (!dispatched && (cancelled || !allowed())) release?.();
        }
      }
      if (cancelled||signal?.aborted) return;
      const finished = Date.now(), ack = status >= 200 && status < 300;
      const retry = !(coordinating()&&dispatched&&!status) && attempts < 5 && (!status || status === 408 || status === 429 || status >= 500)
        ? finished + 2000 * 2 ** attempts : null;
      let wakeAcknowledged = false;
      this.db.exec('BEGIN IMMEDIATE');
      try {
        if (this.db.prepare('SELECT 1 FROM work_event_links WHERE lease=?').get(lease)) {
          if (onWakeAcknowledged && ack && dispatched && notification > 0 && String(row.ticket).startsWith('auto:') &&
              (row.kind === 'work.direct_message' || row.kind === 'work.mentioned')) {
            // Recheck eligibility and the original connector generation while holding the lease.
            try {
              wakeAcknowledged = allowed() && !!this.db.prepare(`SELECT 1 FROM work_wake_decisions q
                JOIN work_connections c ON c.actor=q.actor AND c.id=q.connection AND c.paired_at IS NOT NULL
                JOIN work_identity i ON i.id=c.id AND i.generation=q.generation
                JOIN delivery d USING(actor,msg)
                WHERE q.actor=? AND q.msg=? AND d.state!='cancelled'
                AND q.state NOT IN ('stopped','refused','unknown','failed')`).get(row.actor, item.msg);
            } catch { /* Optional prefetch. */ }
          }
          outcome(this.db,lease,status,retry!=null,dispatched);
          this.db.prepare(`UPDATE work_event_logs SET ack_at=?,http_status=?,error=?,attempts=?,retry_at=?
            WHERE actor=? AND msg=? AND subscription=?`)
            .run(ack ? finished : null, status || null, ack ? null : status ? 'http' : failure, attempts + 1, retry, ...log);
          attempt??=beginAttempt(this.db,String(row.actor),Number(item.msg),'webhook',null);
          finishAttempt(this.db,attempt,finished,status,failure);
          if (!retry && String(row.ticket).startsWith('auto:'))advanceRecovery(this.db,String(row.actor),Number(item.msg),finished,ack);
          if (status === 410) {
            unwatch(this.db,String(row.ticket));
            this.db.prepare('DELETE FROM work_event_links WHERE lease=? AND version=?').run(lease, row.version);
          } else if (retry) {
            this.db.prepare('UPDATE work_event_links SET due=?, attempts=?, lease=NULL WHERE lease=?')
              .run(retry, attempts + 1, lease);
          } else {
            this.db.prepare('UPDATE work_event_links SET position=max(position,?),pending=NULL,attempts=0,due=0,lease=NULL WHERE lease=?')
              .run(notification, lease);
          }
        }
        this.db.exec('COMMIT');
      } catch (error) { this.db.exec('ROLLBACK'); throw error; }
      if (wakeAcknowledged && !signal?.aborted) {
        try { onWakeAcknowledged?.(); } catch { /* The receipt is already committed. */ }
      }
    }));
    return Math.max(1,Math.min(1000,revisit-Date.now()));
  }
}

export function openWorkEvents(owner: string, onWakeAcknowledged?: () => void) {
  const path = process.env.UNION_MCP_WORK_DB;
  if (!path?.trim()) return;
  const store = new WorkStore(path);
  let service: WorkEvents;
  try { service = new WorkEvents(store.db, owner); }
  catch (error) { store.close(); throw error; }
  const stop = new AbortController();
  const key=store.db.location?.()??'';
  // Dashboard writes in another process cannot emit into this runtime. Only
  // check the tail row between full sweeps. AUTOINCREMENT survives pruning.
  const tail=key?store.db.prepare('SELECT id FROM work_notifications ORDER BY id DESC LIMIT 1'):undefined;
  let seen=0;
  function advanced(){
    try{
      const id=Number(tail?.get()?.id??0);
      if(id>seen){seen=id;return true}
    }catch{/* A periodic sweep still handles any missed advance. */}
    return false;
  }
  let running=false,queued=false;
  function wake(){
    if(running){queued=true;return}
    clearTimeout(timer);
    timer=setTimeout(poll,0).unref();
  }
  const poll = async () => {
    if (path !== process.env.UNION_MCP_WORK_DB) { stop.abort(); return; }
    running=true;
    advanced();
    let delay=1000;
    try { delay=await service.deliver(stop.signal,onWakeAcknowledged)??delay; }
    catch { if (!stop.signal.aborted) console.error('union-mcp: Work event dispatch unavailable.'); }
    running=false;
    if (!stop.signal.aborted) timer = setTimeout(poll, queued?0:delay).unref();
    queued=false;
  };
  let timer = setTimeout(poll, 1000).unref();
  const probe=tail?setInterval(()=>{if(advanced())wake()},150).unref():undefined;
  stop.signal.addEventListener('abort',()=>clearInterval(probe),{once:true});
  mail.on(key,wake);
  return {
    db: store.db,
    register(mcp: McpServer, signal: AbortSignal, actor?: string, guard?: () => boolean) {
      if (path !== process.env.UNION_MCP_WORK_DB) return;
      const epoch = actor === undefined ? undefined : service.epoch(actor);
      mcp.server.registerCapabilities({ events: {} } as Parameters<typeof mcp.server.registerCapabilities>[0]);
      for (const name of ['events/list', 'events/subscribe', 'events/unsubscribe']) {
        mcp.server.setRequestHandler(name, { params: z.unknown() }, params => service.request(name, params, signal, actor, guard, epoch));
      }
    },
    close() { mail.off(key,wake); clearTimeout(timer); stop.abort(); store.close(); },
  };
}
