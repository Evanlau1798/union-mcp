import { useState } from 'react';
import { t, useLanguage } from '@/i18n';
import { activityDuration, toolLabel } from '@/request-display';
import type { Activity } from '@/types';
import {
  GlassDialog, GlassDialogClose, GlassDialogContent, GlassDialogTitle, GlassDialogTrigger,
} from '@/components/liquid-glass/glass-dialog';
import { WorkAdmin } from './WorkAdmin';
import { w as action } from '@/work/words';
import { useCatalog } from './BotConnection';
import type { Catalog } from './EventSubscriptions';
import { DeliverySummary, type Delivery } from './Delivery';
import { mailResult, routesUrl, type Routes } from './MailSettings';
import { w } from './labels';

function Attempts({ logs }: { logs: Delivery[] }) {
  const { resolved } = useLanguage();
  const messages = new Map<number, Delivery[]>();
  for (const row of logs) {
    const rows = messages.get(row.message_id);
    if (rows) rows.push(row);
    else messages.set(row.message_id, [row]);
  }
  if (!messages.size) return <p className="muted text-xs">{w('尚無平台通知紀錄')}</p>;
  return <details>
    <summary className="cursor-pointer py-1">{w('最近通知與查收')} · {messages.size}</summary>
    {[...messages].map(([id, rows]) => {
      const start = Math.min(...rows.map(row => row.created_at));
      const paths = new Set(rows.filter(row => row.attempts > 0 || row.sent_at != null)
        .map(row => row.transport === 'wss' ? 'WSS' : 'MCP Events'));
      const duration = (field: 'read_at' | 'reply_at') => {
        const end = Math.min(...rows.map(row => row[field] ?? Infinity));
        return Number.isFinite(end) && end >= start ? activityDuration(end - start) : '—';
      };
      return <div key={id} className="grid gap-1 border-t border-(--edge) py-2 text-xs tabular-nums">
        <strong>#{id} · {new Date(start).toLocaleString(resolved)}</strong>
        <p>{w('通知嘗試')} · {[...paths].join(' + ') || '—'} · {w('觸發來源未確認')}</p>
        <p>{w('查收耗時')} · {duration('read_at')}　{w('回覆耗時')} · {duration('reply_at')}</p>
      </div>;
    })}
  </details>;
}

export function BotDiagnostics({ rows, names }: { rows: Activity[]; names: Map<string, string> }) {
  const [open, setOpen] = useState(false);
  const { resolved } = useLanguage();
  const [editing, setEditing] = useState(false);
  const [revision, refresh] = useState(0);
  const { data, feedback } = useCatalog<Catalog>('/api/work/events', () => {}, open && !editing ? 10000 : 0, revision);
  const { data: mail } = useCatalog<Routes>(routesUrl, () => {}, open && data?.local ? 10000 : 0);
  const counts = new Map<string, { foreground: number; standby: number }>();
  let foreground = 0, standby = 0;
  for (const row of rows) {
    if (!row.bot_id) continue;
    const count = counts.get(row.bot_id) ?? { foreground: 0, standby: 0 };
    if (toolLabel(row) === 'inbox.wait') { count.standby++; standby++; }
    else { count.foreground++; foreground++; }
    counts.set(row.bot_id, count);
  }
  return <GlassDialog open={open} onOpenChange={setOpen}>
    <GlassDialogTrigger size="sm" className="chip link">{w('收件診斷')}</GlassDialogTrigger>
    <GlassDialogContent>
      <div className="flex items-center justify-between gap-2">
        <GlassDialogTitle>{w('收件診斷')}</GlassDialogTitle>
        <GlassDialogClose>{t('關閉')}</GlassDialogClose>
      </div>
      <div className="grid min-w-0 gap-3 overflow-auto overscroll-contain text-sm wrap-anywhere" data-glass-skip="">
        <p>{w('前景呼叫')} {foreground} · {w('背景待命')} {standby}</p>
        <p className="muted text-xs">{w('依目前清單計數。背景待命只計可辨識的 inbox.wait。')} {w('顯示最近的投遞紀錄，耗時從建立投遞起算。')}</p>
        {data?.subscriptions.map(item => {
          const count = counts.get(item.agent_id);
          const route = data.local && mail?.local ? mail.routes.find(r => r.agent_id === item.agent_id) : undefined;
          return <section key={item.agent_id} className="grid min-w-0 gap-2 rounded-2xl bg-(--wash) p-3">
            <strong><bdi>{names.get(item.agent_id) ?? item.name}</bdi></strong>
            <p>{w('前景呼叫')} {count?.foreground ?? 0} · {w('背景待命')} {count?.standby ?? 0}</p>
            {item.pending_inbox && <p role="status">{w('工作區有訊息待查收')}</p>}
            <DeliverySummary item={item} compact />
            {route?.last_result && <p className="text-xs">{w('郵件備援')} · {mailResult(route.last_result)}
              {route.last_at && ' · ' + new Date(route.last_at).toLocaleString(resolved)}</p>}
            <Attempts logs={item.logs} />
            {data.local && <div className="justify-self-start">
              <WorkAdmin onChange={() => refresh(n => n + 1)}
                target={{ id: item.agent_id, label: action(item.paired ? '設定收件' : '設定連線'),
                  section: item.paired ? 'messages' : 'connect', toggle: setEditing }} />
            </div>}
          </section>;
        })}
        {feedback}
      </div>
    </GlassDialogContent>
  </GlassDialog>;
}
