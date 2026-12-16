import { botNames } from '@/work/data';
import { useState } from 'react';
import { t } from '@/i18n';
import { useCatalog } from '@/work-admin/BotConnection';
import { DeliveryLogs, DeliverySummary } from '@/work-admin/Delivery';
import { eventName, eventsUrl, type Catalog } from '@/work-admin/EventSubscriptions';
import { w } from '@/work-admin/labels';
import { toast } from './liquid-glass/glass-toast';

export function BotMessages({ frozen }: { frozen: boolean }) {
  const [busy, setBusy] = useState(false);
  const { data, feedback, post } = useCatalog<Catalog>(eventsUrl, setBusy, frozen ? 0 : 5000);
  const names = botNames(data?.subscriptions.map(item => ({id: item.agent_id, name: item.name})) ?? []);
  return (
    <section aria-label={t('Bot 訊息')} className="grid max-h-[50dvh] min-h-0 gap-3 overflow-y-auto rounded-3xl bg-(--wash) p-4 text-sm">
      {data?.subscriptions.map(item => (
        <div key={item.agent_id} className="grid min-w-0 gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <strong className="wrap-anywhere">{names.get(item.agent_id)}</strong>
            <DeliverySummary item={item} />
          </div>
          <DeliveryLogs item={item} eventName={eventName}
            remind={data.local && !frozen && !busy ? async message_id => {
              if (await post({ action: 'remind', agent_id: item.agent_id, message_id })) toast.success(w('已要求提醒'));
            } : undefined} />
        </div>
      ))}
      {data && !data.subscriptions.length && <p className="muted">{w('尚無投遞紀錄')}</p>}
      {frozen ? <p>{t('已暫停 · ')}</p> : feedback}
    </section>
  );
}
