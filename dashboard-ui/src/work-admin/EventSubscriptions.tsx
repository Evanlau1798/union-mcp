import { useEffect, useState } from 'react';
import { ApiError, request } from '@/api';
import { t, useLanguage } from '@/i18n';
import { GlassButton, GlassSelect, Switch } from '@/components/liquid-glass';
import { toast } from '@/components/liquid-glass/glass-toast';
import { chip, option, type Snapshot } from './AgentForms';
import { w } from './labels';

const url = '/api/work/events';
const names: Record<string, Parameters<typeof w>[0]> = {
  'work.mentioned': '提及我',
  'work.direct_message': '私訊',
  'work.task_assigned': '指派任務',
  'work.steer': '追加指示',
  'work.message_created': '新訊息',
  'work.task_completed': '任務完成',
};
type Subscription = { dm_archived?:boolean; agent_id: string; events: string[]; active?: boolean; active_events?: string[] };
type Catalog = { local: boolean; events: string[]; subscriptions: Subscription[] };
type Ticket = { ticket: string; expires_at: number };
type Props = { agents: Snapshot['agents']; revision: number; setBusy: (value: boolean) => void; onChange?: () => void };

function PairingCode({ value, clear }: { value: Ticket; clear: () => void }) {
  const { resolved } = useLanguage();
  useEffect(() => {
    const timer = setTimeout(clear, value.expires_at - Date.now());
    return () => clearTimeout(timer);
  }, [value, clear]);
  async function copy() {
    if (Date.now() >= value.expires_at) return clear();
    try {
      await navigator.clipboard.writeText(value.ticket);
      toast.success(w('已複製'));
    } catch {
      toast.error(t('無法存取剪貼簿，請手動選取複製'));
    }
  }
  return <div role="status" className="grid min-w-0 gap-2 rounded-2xl bg-(--wash) p-3" data-glass-skip="">
    <p>{w('請在平台的事件訂閱設定中貼上短效配對碼，勿貼到對話中。')}</p>
    <code className="select-all wrap-anywhere">{value.ticket}</code>
    <p className="muted text-xs">{w('配對碼到期時間')} · {new Date(value.expires_at).toLocaleTimeString(resolved)}</p>
    <div className="flex flex-wrap justify-end gap-2">
      <GlassButton {...chip} onClick={copy}>{t('複製')}</GlassButton>
      <GlassButton {...chip} onClick={clear}>{t('完成')}</GlassButton>
    </div>
  </div>;
}

export function EventSubscriptions({ agents, revision, setBusy, onChange }: Props) {
  const bots = agents.filter(a => !a.archived && a.scope == null && a.id !== 'codex' && a.id !== 'user');
  const [id, select] = useState('');
  const [catalog, load] = useState<Catalog>();
  const [loaded, markLoaded] = useState<number>();
  const [failed, fail] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fail(false);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    request<Catalog>(url, { signal, cache: 'no-store' }).then(data => {
      if (!controller.signal.aborted) { load(data); markLoaded(revision); }
    }).catch(() => { if (!controller.signal.aborted) fail(true); });
    return () => controller.abort();
  }, [revision]);
  if (!bots.length) return <p className="muted">{w('尚未配對代理')}</p>;
  if (failed) return <p role="alert">{w('無法讀取 Work 資料')}</p>;
  if (!catalog) return <p role="status">{t('載入中…')}</p>;
  const agent = bots.find(a => a.id === id) ?? bots[0];
  return <fieldset className="grid min-w-0 grid-cols-1 gap-3" disabled={loaded !== revision} aria-busy={loaded !== revision}>
    <GlassSelect label={w('代理')} tempo="quick" options={bots.map(option)} value={agent.id}
      onValueChange={value => { if (value) select(value); }} />
    <Events key={agent.id} id={agent.id} catalog={catalog} load={load} setBusy={setBusy} onChange={onChange} />
  </fieldset>;
}

function Events({ id, catalog, load, setBusy, onChange }: Pick<Props, 'setBusy' | 'onChange'> & {
  id: string; catalog: Catalog; load: (data: Catalog) => void;
}) {
  const [draft, edit] = useState<string[]>();
  const [ticket, show] = useState<Ticket>();
  const [error, report] = useState('');
  const subscription = catalog.subscriptions.find(s => s.agent_id === id);
  const saved = subscription?.events ?? [];
  const active = subscription?.active_events ?? (subscription?.active ? saved : []);
  const selected = draft ?? saved;
  const dirty = selected.length !== saved.length || selected.some(name => !saved.includes(name));
  const canTest = !subscription?.dm_archived && active.includes('work.direct_message') && selected.includes('work.direct_message');
  async function post(action: 'subscribe' | 'test') {
    if (!catalog.local || (action === 'test' && !canTest)) return;
    setBusy(true);
    report('');
    try {
      const result = await request<Catalog & Partial<Ticket>>(url, {
        method: 'POST', signal: AbortSignal.timeout(15000),
        body: JSON.stringify({ action, agent_id: id, events: action === 'subscribe' ? selected : undefined }),
      });
      load({ events: result.events, subscriptions: result.subscriptions, local: result.local });
      if (action === 'subscribe') {
        edit(undefined);
        show(result.ticket && result.expires_at ? { ticket: result.ticket, expires_at: result.expires_at } : undefined);
        toast.success(t('已儲存。'));
      } else {
        toast.success(w('已傳送測試私訊。'));
        onChange?.();
      }
    } catch (err) {
      report(err instanceof ApiError && err.code === 'LOCAL_ONLY' ? t('請在主機上進行此操作。')
        : err instanceof ApiError && err.code==='DM_ARCHIVED' ? w('請先在工作區還原已封存的私訊。')
        : action === 'test' && err instanceof ApiError && err.status === 400
          ? w('未能傳送測試私訊，請重新整理並確認私訊訂閱。') : w('無法確認操作結果'));
    } finally {
      setBusy(false);
    }
  }
  return <section aria-label={w('事件訂閱')} className="grid min-w-0 grid-cols-1 gap-3">
    <div className="settings-group">
      {catalog.events.map(name => <Switch key={name} controlled checked={selected.includes(name)}
        label={Object.hasOwn(names, name) ? w(names[name]) : name} labelSide="left" size="sm" disabled={!catalog.local}
        description={saved.includes(name) ? w(active.includes(name) ? '已啟用' : '等待配對') : undefined}
        onChange={checked => {
          show(undefined);
          edit(checked ? [...selected, name] : selected.filter(n => n !== name));
        }} />)}
    </div>
    {catalog.local ? <>
      {!canTest && <p className="muted text-xs">{w(subscription?.dm_archived?'請先在工作區還原已封存的私訊。':'啟用私訊訂閱後，可傳送測試私訊。')}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <GlassButton {...chip} disabled={!canTest} onClick={() => void post('test')}>{w('測試喚醒')}</GlassButton>
        <GlassButton {...chip} className={dirty && !selected.length ? 'chip danger' : 'chip primary'}
          disabled={!dirty && !selected.length} onClick={() => void post('subscribe')}>
          {w(!dirty && selected.length ? '取得配對碼' : dirty && !selected.length ? '取消訂閱' : '儲存訂閱')}
        </GlassButton>
      </div>
      {error && <p role="alert">{error}</p>}
      {ticket && <PairingCode value={ticket} clear={() => show(undefined)} />}
    </> : <p className="muted">{t('請在主機上進行此操作。')}</p>}
  </section>;
}
