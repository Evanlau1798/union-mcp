import type { DatabaseSync } from 'node:sqlite';
import { isDots } from './dots-boost.js';
import { eligible, selected } from './work-events-monitor.js';
import { currentTurn, enabled, type Receiver } from './work-handling.js';
import { withoutWakeTest } from './work-wake-test.js';

const dm = 'work.direct_message', mention = 'work.mentioned';
export const adjacentWakeMs = 15000;
const nativeKinds = "('work.direct_message','work.mentioned')";
const native = (sub: string) => `${sub}.kind IN ${nativeKinds} AND ${sub}.ticket LIKE 'auto:%'
  AND ${sub}.verified>0 AND ${sub}.sealed IS NOT NULL AND ${sub}.position IS NOT NULL`;
const addressed = (msg: 'm' | 'incoming', room: string, kind: string, actor: string) => `
  ${msg}.sender_id='user' AND ${msg}.kind='message' AND ${msg}.task_id IS NULL AND ${msg}.state!='cancelled'
  AND ((${kind}='${dm}' AND ${room}.kind='dm')
    OR (${kind}='${mention}' AND ${room}.kind='group' AND EXISTS(
      SELECT 1 FROM json_each(${msg}.mentions) WHERE value=${actor})))
  AND NOT EXISTS(SELECT 1 FROM work_scheduled_mail sm WHERE sm.msg IN (${msg}.id,${msg}.reply_to))
  AND NOT EXISTS(SELECT 1 FROM work_mail_tests mt WHERE mt.msg=${msg}.id)
  AND ${withoutWakeTest(msg,true)}`;

const pickup = (actor: string, msg: string) => `NOT EXISTS(SELECT 1 FROM work_reads rd WHERE rd.actor=${actor} AND rd.msg=${msg})
  AND NOT EXISTS(SELECT 1 FROM work_handling h WHERE h.actor=${actor} AND h.msg=${msg})`;
const pending = `JOIN delivery d ON d.actor=l.actor AND d.msg=l.msg AND d.state='stored'
  JOIN messages m ON m.id=l.msg AND m.room_id=l.room
  JOIN rooms r ON r.id=l.room AND NOT r.archived
  JOIN members b ON b.actor=l.actor AND b.room=r.id`;
const unclaimed = `${addressed('m','r','l.kind','l.actor')} AND ${enabled('l.actor','l.room')}
  AND ${pickup('l.actor','l.msg')} AND l.read_at IS NULL AND l.reply_at IS NULL`;
const accepted = (log: string) => `${log}.ack_at>=${log}.sent_at
  AND ${log}.http_status BETWEEN 200 AND 299 AND ${log}.error IS NULL AND ${log}.retry_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM work_recovery rr WHERE rr.actor=${log}.actor AND rr.msg=${log}.msg AND rr.reminders>0)`;
const belongs = (decision: string, sub: string) => `${decision}.route='webhook'
  AND ${decision}.state IN ('observed','accepted') AND (${decision}.subscription IS NULL OR ${decision}.subscription=${sub}.id)`;

export function installNativeWakeCheck(db: DatabaseSync) {
  db.function('work_is_dots', { deterministic: true }, value => Number(isDots(String(value))));
}

// Only a positive, ordinary notification can be held. An earlier eligible row
// holds its place while queued/leased, then its accepted log survives pruning.
// The cutoff belongs to the later notification and never slides.
export function adjacentWakeBlocked(notification: string) {
  return `work_is_dots(a.platform) AND ${native('s')} AND EXISTS (
    SELECT 1 FROM work_notifications n
    JOIN messages incoming ON incoming.id=n.msg AND incoming.room_id=n.room
    JOIN rooms inbox ON inbox.id=n.room
    JOIN delivery waiting ON waiting.msg=n.msg AND waiting.actor=n.actor AND waiting.state='stored'
    JOIN work_wake_decisions own ON own.actor=n.actor AND own.msg=n.msg
    JOIN work_connections c ON c.actor=n.actor AND c.id=own.connection AND c.paired_at IS NOT NULL
    JOIN work_identity i ON i.id=c.id AND i.generation=own.generation AND i.account=s.owner
    JOIN work_event_callback_digests target ON target.id=s.id
    JOIN work_event_callback_digests host ON host.digest=target.digest
    JOIN work_event_links peer ON peer.id=host.id AND peer.actor=n.actor AND peer.owner=s.owner AND peer.kind!=s.kind
    JOIN work_event_logs l ON l.actor=n.actor AND l.subscription=peer.id AND l.kind=peer.kind
    JOIN work_wake_decisions earlier ON earlier.actor=l.actor AND earlier.msg=l.msg
      AND earlier.connection=c.id AND earlier.generation=i.generation
    ${pending}
    WHERE n.id=${notification} AND n.created+${adjacentWakeMs}>$clock AND l.msg<n.msg
      AND own.state NOT IN ('stopped','refused','unknown','failed')
      AND ${addressed('incoming','inbox','s.kind','n.actor')} AND ${pickup('n.actor','n.msg')}
      AND ${native('peer')} AND peer.expires>$clock AND (peer.room IS NULL OR peer.room=l.room)
      AND peer.kind IN (${selected})
      AND ${unclaimed} AND ${currentTurn('m','$clock')}
      AND earlier.state NOT IN ('stopped','refused','unknown','failed')
      AND earlier.route IN ('pending','webhook')
      AND (earlier.subscription IS NULL OR earlier.subscription=peer.id)
      AND ((l.sent_at>=n.created-${adjacentWakeMs} AND coalesce(peer.pending,0)>=0
            AND ${accepted('l')} AND ${belongs('earlier','peer')})
        OR EXISTS(SELECT 1 FROM work_notifications queued
          WHERE queued.actor=l.actor AND queued.msg=l.msg AND queued.kind=l.kind AND queued.id>peer.position
          AND (peer.due<=$clock OR (peer.lease IS NOT NULL AND peer.pending=queued.id))))
    LIMIT 1)`;
}

// Only the decision to stop an optional same-room wait crosses this boundary.
// The pending delivery is never returned, claimed or modified here.
export function anotherNativeWake(db: DatabaseSync, actor: string, room: string, id: number, receiver: Receiver) {
  if (!receiver.connection || !db.prepare("SELECT 1 FROM sqlite_master WHERE name='work_event_links'").get() ||
      !isDots(String(db.prepare('SELECT platform FROM agents WHERE id=?').get(actor)?.platform))) return false;
  const now = Date.now();
  return !!db.prepare(`WITH live AS (
    SELECT s.id,s.owner,s.kind,s.room ${eligible} AND s.actor=$actor AND ${native('s')}
      AND s.attempts=0 AND s.due<=$clock
  ) SELECT 1 FROM work_connections c
    JOIN work_identity i ON i.id=c.id AND i.generation=$generation
    JOIN live source ON source.owner=i.account
    JOIN work_event_callback_digests origin ON origin.id=source.id
    JOIN work_event_logs original ON original.actor=c.actor AND original.msg=$id AND original.subscription=source.id
    JOIN work_wake_decisions own ON own.actor=original.actor AND own.msg=original.msg
      AND own.connection=c.id AND own.generation=i.generation
    JOIN messages incoming ON incoming.id=original.msg AND incoming.room_id=original.room
    JOIN rooms inbox ON inbox.id=original.room AND NOT inbox.archived
    JOIN work_event_callback_digests host ON host.digest=origin.digest
    JOIN live peer ON peer.id=host.id AND peer.owner=source.owner AND peer.kind!=source.kind
    JOIN work_event_logs l ON l.actor=c.actor AND l.subscription=peer.id AND l.kind=peer.kind
    JOIN work_wake_decisions q ON q.actor=l.actor AND q.msg=l.msg AND q.connection=c.id AND q.generation=i.generation
    ${pending}
    WHERE c.actor=$actor AND c.id=$connection AND c.paired_at IS NOT NULL AND c.proof IS NOT NULL
      AND original.kind=source.kind AND original.room=$room AND (source.room IS NULL OR source.room=$room)
      AND ${addressed('incoming','inbox','source.kind','c.actor')}
      AND ${accepted('original')} AND ${belongs('own','source')}
      AND l.room!=$room AND (peer.room IS NULL OR peer.room=l.room)
      -- After a bounded hold the newer event can be picked up first. Yield
      -- only to its nearby predecessor, never to old backlog or retries.
      AND (l.msg>$id OR (l.msg<$id AND original.attempts=1 AND l.attempts=1
        AND l.created BETWEEN original.created-${adjacentWakeMs} AND original.created
        AND original.sent_at>=original.created+${adjacentWakeMs} AND l.ack_at<=original.sent_at))
      AND ${accepted('l')} AND ${belongs('q','peer')} AND ${unclaimed} AND ${currentTurn('m','$clock')}
    LIMIT 1`).get({actor,room,id,clock:now,connection:receiver.connection,generation:receiver.generation??0},now);
}
