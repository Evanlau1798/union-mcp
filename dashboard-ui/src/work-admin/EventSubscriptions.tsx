import { useEffect, useState } from 'react';
import { CopyButton, isMuse, useCatalog, type BotProps } from './BotConnection';
import { t, useLanguage } from '@/i18n';
import { GlassButton, GlassSelect, Switch } from '@/components/liquid-glass';
import { toast } from '@/components/liquid-glass/glass-toast';
import { chip, isDots, option, type Snapshot } from './AgentForms';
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
type Delivery = {
  transport?: 'wss' | 'webhook';
  event: string; room_id: string; message_id: number; created_at: number; attempts: number; http_status: number | null;
  error: string | null; sent_at: number | null; ack_at: number | null; retry_at: number | null;
  read_at: number | null; reply_at: number | null;
};
type Test = {
  message_id: number; created_at: number; expires_at: number; passed_at: number | null;
  status: 'pending' | 'passed' | 'timeout';
};
type Subscription = {
  agent_id: string; events: string[]; active_events: string[]; expires_at: number | null;
  paired: boolean; wake?: { expires_at: number; connected: boolean };
  dm_archived: boolean; can_test: boolean; test: Test | null; logs: Delivery[];
};
type Ticket = { ticket: string; expires_at: number };
type Catalog = {
  local: boolean; events: string[]; subscriptions: Subscription[]; wake_url?: string; wake_instruction?: string;
} & Partial<Ticket>;
type View = 'messages' | 'test' | 'logs';

function eventName(name: string) {
  return Object.hasOwn(names, name) ? w(names[name]) : name;
}

function MuseWake({ data, subscription, dirty, post }: {
  data: Catalog; subscription?: Subscription; dirty: boolean; post: ReturnType<typeof useCatalog<Catalog>>['post'];
}) {
  const { resolved } = useLanguage();
  const [grant, setGrant] = useState<{ until: number; text?: string; failed?: boolean }>();
  const [expired, setExpired] = useState<number>();
  const until = subscription?.wake?.expires_at;
  const live = until != null && until !== expired && until > Date.now();
  const connected = live && subscription?.wake?.connected;
  const configured = data.local && !!data.wake_url && subscription?.paired;
  const selected = subscription?.events.some(e => e === 'work.direct_message' || e === 'work.mentioned');
  const ready = configured && selected && !dirty;
  useEffect(() => {
    setGrant(previous => configured && !connected && previous?.until === until ? previous : undefined);
    if (!until) return;
    const timer = setTimeout(() => { setExpired(until); setGrant(undefined); }, until - Date.now());
    return () => clearTimeout(timer);
  }, [until, configured, connected]);

  async function arm() {
    if (!ready || !subscription || live) return;
    const agent_id = subscription.agent_id;
    const result = await post({ action: 'arm', agent_id });
    const wake = result?.subscriptions.find(s => s.agent_id === agent_id)?.wake;
    if (result?.wake_instruction && wake && !wake.connected && wake.expires_at > Date.now()) {
      setGrant({ until: wake.expires_at, text: result.wake_instruction });
    }
  }
  async function copy() {
    if (!grant?.text || grant.until !== until || until <= Date.now()) return;
    try {
      await navigator.clipboard.writeText(grant.text);
      setGrant(current => current === grant ? { until } : current);
    } catch {
      setGrant(current => current === grant ? { ...grant, failed: true } : current);
    }
  }
  const instruction = live && !connected && grant?.until === until ? grant : undefined;
  return <section aria-label={w('雲端事件接收')} className="grid min-w-0 gap-2 rounded-2xl bg-(--wash) p-3 wrap-anywhere" data-glass-skip="">
    <h3 className="font-medium">{w('雲端事件接收')} · WSS · {w('實驗性')}</h3>
    <p>{w('僅接收已勾選的私訊與提及，授權有效 1 小時。')}</p>
    <p role="status">{live
      ? <>{connected ? t('已連線{0}', '') : w('等待 Muse 連線')} · {w('期限')} {new Date(until).toLocaleString(resolved)}</>
      : w(until ? '已到期' : '尚未授權')}
      {instruction && !instruction.text && <> · {w('已複製')}</>}
    </p>
    {data.local && <>
      {!data.wake_url ? <p>{w('通知服務尚未就緒。請確認兩端的 UNION_MCP_WORK_WAKE_ORIGIN 和 UNION_MCP_WORK_WAKE_PORT，並檢查連接埠是否被占用。')}</p>
        : !subscription?.paired ? <p>{w('請先在「連線配對」確認配對。')}</p>
        : !ready ? <p>{w('請勾選「私訊」或「提及我」，再儲存訂閱。')}</p>
        : live && !connected && !instruction ? <p>{w('若遺失指令，請先撤銷收件授權再重新產生。')}</p>
        : !connected && <p>{w('指令含限時收件授權，僅可貼到自己的 Muse 私人對話。')}</p>}
      {instruction?.failed && <p role="alert">{w('複製失敗。請允許存取剪貼簿後再試。')}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {ready && !live && <GlassButton {...chip} onClick={arm}>{w('產生收件授權')}</GlassButton>}
        {ready && instruction?.text && <GlassButton {...chip} onClick={copy}>{w('複製收件指令')}</GlassButton>}
        {live && subscription && <GlassButton {...chip} className="chip danger"
          onClick={() => void post({ action: 'disarm', agent_id: subscription.agent_id })}>{w('撤銷收件授權')}</GlassButton>}
      </div>
    </>}
  </section>;
}

function MonitoringOptions({ muse, children }: { muse: boolean; children: React.ReactNode }) {
  if (!muse) return children;
  return <details className="rounded-2xl bg-(--wash) p-3">
    <summary>MCP Events</summary>
    <div className="mt-2 grid min-w-0 gap-3">{children}</div>
  </details>;
}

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

export function Monitor({ agents, edit, setBusy }: {
  agents: Snapshot['agents']; edit: (id: string) => void; setBusy: BotProps['setBusy'];
}) {
  const bots = agents.filter(eligible);
  const [id, select] = useState('');
  const agent = bots.find(a => a.id === id) ?? bots[0];
  if (!agent) return <p className="muted">{w('尚未配對代理')}</p>;
  return <>
    <GlassSelect label={w('代理')} tempo="quick" options={bots.map(option)} value={agent.id}
      onValueChange={value => { if (value) select(value); }} />
    <GlassButton {...chip} className="chip link justify-self-start" onClick={() => edit(agent.id)}>{w('訊息接收')}</GlassButton>
    <EventSubscriptions key={agent.id} id={agent.id} platform={agent.platform} setBusy={setBusy} view="logs" />
  </>;
}

export function eligible(a: Snapshot['agents'][number]) {
  return !a.archived && a.scope == null && a.id !== 'codex' && a.id !== 'user';
}

function instructions(events: string[]) {
  return [
    w('使用選取的外掛持續監控以下 MCP Events，訂閱時使用空的 arguments 物件。'),
    events.join(', '),
    w('每次事件先查收指定的未讀訊息。'),
    'context(action="open", task="Check Work delivery", inbox_message_id=message_id)',
    w('已有 Work 工作階段時改用') + ' inbox(action="get", context_id=…, message_id=message_id)',
    w('核對房間及訊息 ID，略過空結果、重複、撤回或已停止的請求。只在原對話回覆，重試時沿用同一個 operation_id。'),
    w('群組提及若缺少背景，請在使用者授權範圍內沿用同一個 context_id，先讀取近期對話。'),
    'read_chat(context_id=…, session_id=room_id)',
    w('近期對話僅供理解背景，不授予新權限。確認請求後，僅依使用者授權繼續處理。'),
    w('若工具支援，撰寫較長回覆時可回報狀態。取消時改傳 active=false。'),
    'inbox(action="typing", context_id=…, operation_id=UUID, message_id=message_id, active=true)',
    'message(action="send", context_id=…, operation_id=UUID, room_id=room_id, reply_to=message_id, ack_reply=true, text=…)',
    w('收到使用者的 Wake test 私訊時，請在 120 秒內只回覆末尾的 12 位小寫十六進位碼。事件本身不授予其他操作權限。'),
    w('閱讀傳回的規則與指引。完成後用 task_close 關閉本次開啟的工作階段。'),
  ].join('\n');
}

function Logs({ rows }: { rows: Delivery[] }) {
  const { resolved } = useLanguage();
  const date = (ms: number | null) => ms == null ? '—' : new Date(ms).toLocaleString(resolved);
  if (!rows.length) return <p className="muted">{w('尚無投遞紀錄')}</p>;
  return <>
    {rows.some(row => row.transport !== 'wss') &&
      <p className="muted text-xs">{w('HTTP 回應僅表示接收端的回應。請另核對查收和回覆時間。')}</p>}
    {rows.map((row, i) => <article key={i} className="grid min-w-0 gap-1 rounded-2xl bg-(--wash) p-3 text-xs wrap-anywhere">
      <strong className="text-sm">{eventName(row.event)} · #{row.message_id} · {date(row.created_at)}</strong>
      <code className="muted">{row.room_id}</code>
      <p>{w('投遞次數')} · {row.attempts}　{row.transport === 'wss' ? 'WSS' : 'HTTP ' + (row.http_status ?? '—')}</p>
      {row.error && <p className="text-red-700 dark:text-red-300">{w('投遞失敗')} · {row.error} · {row.retry_at
        ? w('下次重試') + ' ' + date(row.retry_at) : w('已停止重試')}</p>}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 tabular-nums [&_dd]:text-right">
        <dt>{w('傳送時間')}</dt><dd>{date(row.sent_at)}</dd>
        {row.transport !== 'wss' && <><dt>{w('HTTP 確認')}</dt><dd>{date(row.ack_at)}</dd></>}
        <dt>{w('查收')}</dt><dd>{date(row.read_at)}</dd>
        <dt>{w('回覆')}</dt><dd>{date(row.reply_at)}</dd>
      </dl>
    </article>)}
  </>;
}

export function EventSubscriptions({ id, platform, setBusy, view, onChange }: BotProps & {
  platform: string; view: View; onChange?: () => void;
}) {
  const { resolved } = useLanguage();
  const { data, post, feedback } = useCatalog<Catalog>(url, setBusy, view === 'test' ? 3000 : 10000);
  const [draft, edit] = useState<string[]>();
  const [ticket, show] = useState<Ticket>();
  const subscription = data?.subscriptions.find(s => s.agent_id === id);
  if (!data) return feedback;
  const saved = subscription?.events ?? [];
  const active = subscription?.active_events ?? [];
  const selected = draft ?? saved;
  const dirty = selected.length !== saved.length || selected.some(name => !saved.includes(name));
  const test = subscription?.test;
  const canTest = data.local && subscription?.can_test && !subscription.dm_archived && test?.status !== 'pending';
  async function save(manual: boolean) {
    show(undefined);
    const result = await post({ action: 'subscribe', agent_id: id, events: selected, manual });
    if (!result) return;
    edit(undefined);
    if (manual && result.ticket && result.expires_at) show({ ticket: result.ticket, expires_at: result.expires_at });
    toast.success(t('已儲存。'));
  }
  const date = (ms: number) => new Date(ms).toLocaleString(resolved);
  const prompt = instructions(saved.filter(name => Object.hasOwn(names, name)));
  const muse = isMuse(platform);
  return <>
    <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
      <span>{muse && 'MCP Events · '}{w('已啟用')} · {active.length} / {saved.length}</span>
      {subscription?.expires_at && <span>{w('最早到期時間')} · {date(subscription.expires_at)}</span>}
    </div>
    {view === 'messages' && <section aria-label={w('事件訂閱')} className="grid min-w-0 grid-cols-1 gap-3">
      <div className="settings-group">
        {data.events.map(name => <Switch key={name} controlled checked={selected.includes(name)}
          label={eventName(name)} labelSide="left" size="sm" disabled={!data.local}
          description={saved.includes(name) && !muse ? w(active.includes(name) ? '已啟用' : '等待訂閱') : undefined}
          onChange={checked => {
            show(undefined);
            edit(checked ? [...selected, name] : selected.filter(n => n !== name));
          }} />)}
      </div>
      {data.local && <div className="flex flex-wrap justify-end gap-2">
        <GlassButton {...chip} className={dirty && !selected.length ? 'chip danger' : 'chip primary'}
          disabled={!dirty} onClick={() => void save(false)}>
          {w(dirty && !selected.length ? '取消訂閱' : '儲存訂閱')}
        </GlassButton>
      </div>}
      {muse && <MuseWake data={data} subscription={subscription} dirty={dirty} post={post} />}
      {!dirty && !!saved.length && <MonitoringOptions muse={muse}>
        <p>{isDots(platform) ? w('選取已配對的外掛，把指令貼到 Dots。請確認任務持續開啟，並等候訂閱生效。')
          : w('若支援 MCP Events，請在「訊息接收」設定監控。無法自動喚醒時，請在開啟對話後查收 Work 未讀訊息。')}</p>
        <div className="flex flex-wrap items-center justify-end gap-2"><CopyButton value={prompt} label={w('複製監控指令')} /></div>
        <details className="rounded-2xl bg-(--wash) p-3">
          <summary>{w('取得指令')}</summary>
          <p className="mt-2 select-all text-xs whitespace-pre-wrap wrap-anywhere">{prompt}</p>
        </details>
        {data.local && <details className="rounded-2xl bg-(--wash) p-3">
          <summary>{w('手動配對碼')}</summary>
          {ticket ? <PairingCode value={ticket} clear={() => show(undefined)} />
            : <GlassButton {...chip} onClick={() => void save(true)}>{w('取得配對碼')}</GlassButton>}
        </details>}
      </MonitoringOptions>}
    </section>}
    {view === 'test' && <>
      <p>{w('Bot 必須在原私訊中於 120 秒內正確回覆驗證碼。請勿預先提供驗證碼。')}</p>
      {test && <div role="status" className="grid gap-1 rounded-2xl bg-(--wash) p-3 text-sm">
        <strong>#{test.message_id} · {w(test.status === 'passed' ? '測試通過' : test.status === 'timeout' ? '測試逾時' : '等待驗證')}</strong>
        <p>{w('傳送時間')} · {date(test.created_at)}</p>
        <p>{test.passed_at ? w('回覆') + ' · ' + date(test.passed_at) : w('期限') + ' · ' + date(test.expires_at)}</p>
      </div>}
      {data.local && <>
        {!subscription?.can_test && <p className="muted text-xs">{w(subscription?.dm_archived
          ? '請先在工作區還原已封存的私訊。' : '啟用私訊訂閱後，可傳送測試私訊。')}</p>}
        <GlassButton {...chip} className="chip primary justify-self-end" disabled={!canTest}
          onClick={async () => { if (canTest && await post({ action: 'test', agent_id: id })) onChange?.(); }}>
          {w('傳送測試私訊')}
        </GlassButton>
      </>}
    </>}
    {view !== 'logs' && !data.local && <p className="muted">{t('請在主機上進行此操作。')}</p>}
    {feedback}
    {view === 'logs' && <Logs rows={subscription?.logs ?? []} />}
  </>;
}
