import { useEffect, useState } from 'react';
import { t, useLanguage } from '@/i18n';
import { GlassButton } from '@/components/liquid-glass';
import { chip } from './AgentForms';
import type { Subscription } from './EventSubscriptions';
import { pairText as say } from './pairCopy';
import { inboxLabel as text } from './inboxWords';
import { w } from './labels';
import { w as workText } from '../work/words';

const states = {
  pending: '等待投遞', notified: '已通知', retrieved: '已查收', processing: '處理中', replied: '已回覆',
  acknowledged: '已確認', ignored: '已忽略', blocked: '已阻擋', cancelled: '已取消', delayed: '已延遲', failed: '投遞失敗',
} as const;
export type Delivery = {
  can_remind: boolean;
  transport?: 'wss' | 'webhook';
  event: string; room_id: string; message_id: number; created_at: number; attempts: number; http_status: number | null;
  error: string | null; sent_at: number | null; ack_at: number | null; retry_at: number | null;
  read_at: number | null; reply_at: number | null; reminders: number; status: keyof typeof states;
};

function state(row: Delivery) {
  return Object.hasOwn(states, row.status) ? w(states[row.status]) : t('未知');
}

function Expiry({ at, ttl }: { at: number; ttl?: number }) {
  const threshold = 15 * 60000;
  // Only warn for a known long subscription or a deadline observed before the warning window.
  const [observed] = useState(() => at - Date.now());
  const left = at - Date.now();
  return left > 0 && left <= threshold && (ttl ?? observed) > threshold
    ? <strong className="text-amber-800 dark:text-amber-300">{w('訂閱將在 15 分鐘內到期，請確認平台續訂。')}</strong>
    : null;
}

export function useBefore(until?: number | null) {
  const [, refresh] = useState(0);
  useEffect(() => {
    if (!until || until <= Date.now()) return;
    const timer = setTimeout(() => refresh(n => n + 1), until - Date.now() + 1);
    return () => clearTimeout(timer);
  }, [until]);
  return until != null && until > Date.now();
}

// Delivery order may change while the failed verification is still the last evidence.
export function uncollectedTest(item:Subscription){
  const test=item.test;
  if(test?.status!=='timeout'||(item.last_retrieved_at??0)>=test.expires_at)return false;
  const rows=item.logs.filter(row=>row.message_id===test.message_id);
  const accepted=rows.some(row=>row.transport==='webhook'&&row.ack_at!=null&&
    row.http_status!=null&&row.http_status>=200&&row.http_status<300);
  return accepted&&rows.every(row=>row.read_at==null&&row.reply_at==null&&
    !['retrieved','acknowledged','processing','replied','ignored','cancelled','blocked'].includes(row.status))&&
    !item.logs.some(row=>(row.read_at??0)>=test.expires_at||(row.reply_at??0)>=test.expires_at);
}

export function DeliverySummary({ item, compact }: { item: Subscription; compact?: boolean }) {
  const { resolved } = useLanguage();
  const waiting = useBefore(item.waiting_until);
  const receiving = item.active_events.length || item.wake?.connected || item.device?.connected;
  const inactive = item.paired && !item.wake && !item.device && !receiving && !waiting;
  const last = Math.max(item.last_retrieved_at ?? 0, ...item.logs.map(l => l.read_at ?? 0));
  const latest = item.logs[0];
  const missed = uncollectedTest(item);
  const replied = Math.max(0, ...item.logs.map(l => l.reply_at ?? 0));
  return <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
    {item.paused && <strong>{w('通知已暫停')}</strong>}
    {!item.paused && <strong>{inactive ? text('off') : w(missed ? '收件尚未確認' : waiting ? '等待收件中' : receiving ? '可接收事件' : '收件尚未確認')}</strong>}
    {last > 0 && <span>{w('上次查收')} · {new Date(last).toLocaleString(resolved)}</span>}
    {replied > 0 && <span>{say('latest')} · {new Date(replied).toLocaleString(resolved)}</span>}
    {item.device && <span>{w('裝置')} · {w(item.device.connected ? '連線中' : item.device.paired_at ? '離線' : '等待配對')}</span>}
    {!item.device && item.wake && !item.wake.boost_id && <span>WSS · {w(item.wake.connected ? '連線中' : '等待 Muse 連線')}</span>}
    {!compact && !inactive && !item.device && !item.wake && !item.active_events.length && <span>{w(item.events.length ? '等待訂閱' : '未啟用')}</span>}
    {latest && <span>{w('最近投遞')} · {state(latest)}</span>}
    {!!item.delayed && <strong className="text-amber-800 dark:text-amber-300">{w('已延遲')} · {item.delayed}</strong>}
    {!!item.expires_at && <Expiry key={item.expires_at} at={item.expires_at} ttl={item.ttl_ms} />}
  </span>;
}

function diagnostic(row: Delivery, paused: boolean, muted?: boolean) {
  if (row.status === 'blocked') return w(paused ? '通知已暫停' : muted ? '已靜音' : '請重新整理並確認目前的連線。');
  switch (row.error) {
    case 'dns_failed': return w('DNS 解析失敗');
    case 'timeout': return w('接收端回應逾時');
    case 'invalid_url': return w('接收網址無效');
    case 'transport':
    case 'connection_failed': return w('無法連上接收端');
    case 'decrypt': return w('無法解密訂閱，請重新訂閱。');
    case 'http': return 'HTTP ' + row.http_status;
    case 'out_of_scope': return w('超出授權範圍');
  }
  if (row.error) return row.error;
  if (!paused && !muted && !row.read_at && row.sent_at != null && (row.transport === 'wss' || row.ack_at != null) &&
      (row.status === 'delayed' || row.status === 'failed')) return workText('未取件說明');
  if (row.status === 'delayed' || row.status === 'failed') return w(row.read_at ? '已查收，尚未確認或回覆。' : '尚未查收，請檢查接收端。');
}

export function DeliveryLogs({ item, eventName, remind }: {
  item?: Subscription; eventName: (name: string) => string; remind?: (id: number) => void;
}) {
  const { resolved } = useLanguage();
  const date = (ms: number | null) => ms == null ? '—' : new Date(ms).toLocaleString(resolved);
  if (!item?.logs.length) return <p className="muted">{w('尚無投遞紀錄')}</p>;
  const rooms = new Map(item.rooms?.map(r => [r.id, r]));
  const copies = new Map<string, number>();
  return <>
    {item.logs.some(row => row.transport !== 'wss') &&
      <p className="muted text-xs">{w('HTTP 回應僅表示接收端的回應。請另核對查收和回覆時間。')}</p>}
    {item.logs.map(row => {
      const room = rooms.get(row.room_id);
      const key = [row.message_id, row.transport, row.event, row.created_at].join('/');
      const n = copies.get(key) ?? 0;
      copies.set(key, n + 1);
      const reason = diagnostic(row, item.paused, room?.muted);
      const canRemind = row.can_remind && remind && !item.paused && !room?.muted && row.created_at > Date.now() - 86400000
        && ['work.direct_message', 'work.mentioned'].includes(row.event)
        && ['delayed', 'failed', 'retrieved', 'notified'].includes(row.status);
      return <details key={key + '/' + n} className="min-w-0 rounded-2xl bg-(--wash) p-3 text-xs wrap-anywhere">
        <summary>
          <strong className="text-sm">{state(row)} · {eventName(row.event)} · #{row.message_id}</strong>
          <span className="muted mt-1 block">{room?.name ?? row.room_id} · {date(row.created_at)}</span>
          {reason && <span className="mt-1 block text-amber-800 dark:text-amber-300">{reason}</span>}
        </summary>
        <div className="mt-2 grid gap-2">
          {room && <code className="muted">{row.room_id}</code>}
          <p>{w('投遞次數')} · {row.attempts}　{row.transport === 'wss' ? 'WSS' : 'HTTP ' + (row.http_status ?? '—')}</p>
          {row.error && <p>{row.retry_at ? w('下次重試') + ' ' + date(row.retry_at) : w('已停止重試')}</p>}
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 tabular-nums [&_dd]:text-right">
            <dt>{workText('最近通知時間')}</dt><dd>{date(row.sent_at)}</dd>
            {row.transport !== 'wss' && <><dt>{w('HTTP 確認')}</dt><dd>{date(row.ack_at)}</dd></>}
            <dt>{w('查收')}</dt><dd>{date(row.read_at)}</dd>
            <dt>{w('回覆')}</dt><dd>{date(row.reply_at)}</dd>
            <dt>{w('提醒次數')}</dt><dd>{row.reminders ?? 0}</dd>
          </dl>
          {canRemind &&
            <GlassButton {...chip} className="chip link justify-self-end" onClick={() => remind(row.message_id)}>
              {w('手動提醒')}
            </GlassButton>}
        </div>
      </details>;
    })}
  </>;
}
