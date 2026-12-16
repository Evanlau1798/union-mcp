import { useEffect, useRef, useState } from 'react';
import { ApiError, request } from '@/api';
import { t, useLanguage } from '@/i18n';
import { GlassButton, GlassTabs, Switch } from '@/components/liquid-glass';
import { toast } from '@/components/liquid-glass/glass-toast';
import {
  GlassDialog, GlassDialogClose, GlassDialogContent, GlassDialogTitle, GlassDialogTrigger,
} from '@/components/liquid-glass/glass-dialog';
import { w } from './labels';
import { AgentEditor, Agents, Pair, chip, type Snapshot, type Change } from './AgentForms';
import { eligible, EventSubscriptions, Monitor, eventsUrl, type Catalog } from './EventSubscriptions';
import { BotConnection, useCatalog } from './BotConnection';
import './admin.css';

type Props = { inline: true; onChange?: never; pair?: never } | { inline?: false; onChange: () => void; pair?: boolean };
type Receipt = { pending?: boolean; agent_id?: string; token?: string; instruction?: string; setup?: boolean };
type Operation = Parameters<Change>[0] & { operation_id: string };

function Output({ result, done }: { result: Receipt; done: () => void }) {
  const [message, setMessage] = useState('');
  const [visible, reveal] = useState(false);
  const [copying, setCopying] = useState(false);
  const value = result.token || result.instruction!;
  if (result.setup && !visible) return <div className="grid gap-1 text-xs">
    <GlassButton {...chip} className="chip link justify-self-start" onClick={() => reveal(true)}>{w('手動權杖')}</GlassButton>
    <p className="muted">{w('僅供舊版或 stdio 使用，可複製一次。關閉視窗後無法再查看，勿貼到聊天中。')}</p>
  </div>;
  async function copy() {
    setCopying(true);
    try {
      await navigator.clipboard.writeText(value);
      if (result.setup) {
        toast.success(w('已複製'));
        done();
        return;
      }
      setMessage(w('已複製'));
    } catch {
      setMessage(t('無法存取剪貼簿，請手動選取複製'));
    } finally {
      setCopying(false);
    }
  }
  return (
    <section className="grid gap-3 wrap-anywhere" data-glass-skip="">
      <p role="status">{result.token ? w('配對權杖僅顯示這一次，請妥善保存。') + ' ' + w('配對後請私下複製權杖，勿貼到對話中。')
        : w('將指令貼到此 Bot 的對話中，再確認平台回報。')}</p>
      {result.agent_id && <code className="muted text-xs">{result.agent_id}</code>}
      <code className="select-all rounded-2xl bg-(--wash) p-3 text-sm whitespace-pre-wrap">{value}</code>
      {message && <p role="status">{message}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <GlassButton {...chip} autoFocus disabled={copying} onClick={copy}>{t('複製')}</GlassButton>
        <GlassButton {...chip} className="chip primary" onClick={done}>{t('完成')}</GlassButton>
      </div>
    </section>
  );
}

function Approvals({ data, change }: { data: Snapshot; change: Change }) {
  const { resolved } = useLanguage();
  if (!data.approvals.length) return <p className="muted">{w('尚無待確認項目')}</p>;
  return data.approvals.map(item => {
    const agent = data.agents.find(a => a.id === item.actor);
    const decide = (allow: boolean) => change({ action: 'approve', id: item.id, allow });
    return (
      <article key={item.id} className="grid gap-2 rounded-2xl bg-(--wash) p-3 wrap-anywhere">
        <h3 className="font-semibold">{agent?.name} · {item.action}</h3>
        <p className="muted text-xs">{item.actor} · {new Date(item.created_at).toLocaleString(resolved)}</p>
        <p className="whitespace-pre-wrap">{item.summary}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <GlassButton {...chip} className="chip danger" onClick={() => decide(false)}>{w('拒絕')}</GlassButton>
          <GlassButton {...chip} className="chip primary" onClick={() => decide(true)}>{w('核准')}</GlassButton>
        </div>
      </article>
    );
  });
}

function Panel({ inline, onChange, busy, setBusy, pair, result, show }: Props & {
  busy: boolean; setBusy: (v: boolean) => void;
  result?: Receipt; show: React.Dispatch<React.SetStateAction<Receipt | undefined>>;
}) {
  const [tab, setTab] = useState(pair ? 'pair' : 'agents');
  const [data, setData] = useState<Snapshot>();
  const [editing, edit] = useState<string>();
  const [view, setView] = useState<'connect' | 'messages' | 'test' | 'logs' | 'profile'>('connect');
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState<Operation>();
  const [revision, reload] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const posting = useRef(false);
  function refresh() {
    setSyncing(true);
    reload(n => n + 1);
  }

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const snapshot = await request<Snapshot>('/api/work', {
          cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
        });
        if (!signal.aborted) {
          setData(snapshot);
          setFailed(false);
        }
      } catch {
        if (!signal.aborted) setFailed(true);
      } finally {
        if (!signal.aborted) setSyncing(false);
      }
    }
    void load();
    const timer = setInterval(() => {
      if (!document.hidden && !posting.current) void load();
    }, 20000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [revision]);

  async function submit(op: Operation) {
    if (posting.current) return;
    posting.current = true;
    setBusy(true);
    setError('');
    setRetry(undefined);
    show(undefined);
    try {
      const receipt = await request<Receipt>('/api/work', {
        method: 'POST', body: JSON.stringify(op), signal: AbortSignal.timeout(15000),
      });
      if (op.action === 'pair' && !op.task_id && !receipt.pending && receipt.agent_id && receipt.token) {
        show({ ...receipt, setup: true });
        setView('connect');
        edit(receipt.agent_id);
      } else if (receipt.pending || receipt.token || receipt.instruction) show(receipt);
      else if (op.action === 'profile') toast.success(t('已儲存。'));
      else if (op.action === 'pair' || op.action === 'rotate' || (receipt.agent_id && op.action === 'approve'))
        setError(w('無法再次顯示權杖，請重發。'));
      else if (op.action === 'wake') setError(w('無法確認操作結果'));
      if (op.action === 'pair' && !receipt.pending) setTab('agents');
      refresh();
    } catch (err) {
      if (err instanceof ApiError && err.status < 500) {
        setError(err.message);
        refresh();
      } else {
        setError(w('無法確認操作結果'));
        setRetry(op);
      }
      return;
    } finally {
      posting.current = false;
      setBusy(false);
    }
    onChange?.();
  }
  const locked = busy || syncing || !!retry || failed;
  const change: Change = input => {
    if (!locked) void submit({ ...input, operation_id: crypto.randomUUID() });
  };
  const agent = data?.agents.find(a => a.id === editing);
  const events = useCatalog<Catalog>(eventsUrl, setBusy,
    tab === 'agents' && !agent && data?.agents.some(eligible) ? 10000 : 0, revision);
  const setup = result?.setup && result.agent_id === editing;
  function finishSetup() {
    show(current => current === result ? undefined : current);
    if (!agent) edit(current => current === editing ? undefined : current);
  }
  const output = !setup && (result?.token || result?.instruction) ? result : undefined;
  const section = agent && eligible(agent) ? view : 'profile';
  const feedback = output ? <Output result={output} done={() => show(undefined)} /> : <>
    {result?.pending && <p role="status" className="mb-3">{w('等待核准')}</p>}
    {error && <div role="alert" className="mb-2 flex flex-wrap items-center gap-2 wrap-anywhere">
      <span className="text-red-700 dark:text-red-300">{error}</span>
      {retry && <>
        <GlassButton {...chip} onClick={() => void submit(retry)}>{t('重試')}</GlassButton>
        <GlassButton {...chip} onClick={() => { setError(''); setRetry(undefined); refresh(); }}>{t('取消')}</GlassButton>
      </>}
    </div>}
    {failed && <p role="alert" className="mb-2">
      {w('無法讀取 Work 資料')} <GlassButton {...chip} onClick={refresh}>{t('重試')}</GlassButton>
    </p>}
  </>;
  return (
    <>
      {inline ? <div className="flex min-h-9 items-center gap-2.5 px-1">
        <h2 className="text-2xl! font-semibold tracking-tight">Bots</h2>
        {data && <span className="muted text-xs tabular-nums">{data.agents.filter(a => !a.archived).length} {t('個')}</span>}
        {!output && <GlassButton {...chip} className="chip ml-auto" disabled={busy || syncing || !!retry}
          onClick={refresh}>{w('重新整理')}</GlassButton>}
      </div> : <div className="flex flex-wrap items-center justify-between gap-2">
        <GlassDialogTitle>Union MCP Work</GlassDialogTitle>
        <GlassDialogClose disabled={busy || !!output} className="h-9! px-4! text-sm!">{t('關閉')}</GlassDialogClose>
      </div>}
      <div className={inline ? 'panel work-admin min-w-0 p-3 text-sm sm:p-4'
        : 'work-admin min-h-0 overflow-y-auto overscroll-contain p-1 text-sm'}>
        {!agent && feedback}
        {setup && !agent && (syncing ? <p role="status">{t('載入中…')}</p> : <>
          <Output result={result} done={finishSetup} />
          <GlassButton {...chip} onClick={finishSetup}>{t('取消')}</GlassButton>
        </>)}
        <div hidden={(!!output || setup) && !agent}>
          {!data && !failed && <p role="status">{t('載入中…')}</p>}
          {data && <fieldset className="grid min-w-0 grid-cols-1 gap-3" disabled={locked} aria-busy={busy || syncing}>
            <div className="settings-group">
              <Switch labelSide="left" label={w('每次詢問')} size="sm" controlled checked={data.ask}
                description={data.ask ? w('執行前需核准') : w('預設直接執行')}
                onChange={ask => change({ action: 'settings', ask })} />
            </div>
            <GlassTabs aria-label={w('代理與執行權限')} value={tab} size="sm" onValueChange={setTab}
              className="w-full [&_[role=radio]]:flex-1"
              options={[
                { value: 'agents', label: w('代理') },
                { value: 'pair', label: w('配對') },
                { value: 'events', label: w('事件') },
                { value: 'approvals', label: w('待確認') + ' ' + data.approvals.length },
              ]} />
            {tab === 'agents' && <Agents data={data} subscriptions={events.data?.subscriptions} edit={id => { setView('connect'); edit(id); }} />}
            {tab === 'pair' && <Pair data={data} change={change} />}
            {tab === 'events' && <Monitor key={revision} agents={data.agents} setBusy={setBusy}
              edit={id => { setView('messages'); edit(id); }} />}
            {tab === 'approvals' && <Approvals data={data} change={change} />}
            {!inline && <GlassButton {...chip} className="chip justify-self-start" onClick={refresh}>{w('重新整理')}</GlassButton>}
          </fieldset>}
        </div>
      </div>
      {data && agent && <GlassDialog open onOpenChange={next => {
        if (!next && !busy && !output) {
          if (setup) show(undefined);
          edit(undefined);
        }
      }}>
        <GlassDialogContent tint={0.94} className="w-[min(38rem,calc(100%-2rem))]!">
          <div className="flex items-center justify-between gap-2">
            <GlassDialogTitle className="line-clamp-2 min-w-0 wrap-anywhere">{agent.name}</GlassDialogTitle>
            <GlassDialogClose disabled={busy || !!output} className="h-9! shrink-0 px-4! text-sm!">{t('關閉')}</GlassDialogClose>
          </div>
          <div className="work-admin min-h-0 overflow-y-auto overscroll-contain p-1 text-sm">
            {feedback}
            <fieldset hidden={!!output} disabled={locked} aria-busy={busy || syncing}
              className="grid min-w-0 grid-cols-1 gap-3">
              {eligible(agent) && <GlassTabs aria-label={agent.name} value={view} size="sm"
                className="bot-tabs w-full [&_[role=radio]]:flex-1"
                onValueChange={v => { if (!locked) setView(v); }}
                options={[
                  { value: 'connect', label: w('連線配對') },
                  { value: 'messages', label: w('訊息接收') },
                  { value: 'test', label: w('測試') },
                  { value: 'logs', label: w('紀錄') },
                  { value: 'profile', label: w('資料') },
                ]} />}
              {section === 'connect' && <BotConnection key={agent.id} id={agent.id} platform={agent.platform} setBusy={setBusy}>
                {setup && <Output result={result} done={finishSetup} />}
              </BotConnection>}
              {section !== 'connect' && section !== 'profile' &&
                <EventSubscriptions key={agent.id} id={agent.id} platform={agent.platform} view={section} setBusy={setBusy} onChange={onChange} />}
              <div hidden={section !== 'profile'} className="grid min-w-0 grid-cols-1 gap-3">
                <AgentEditor key={agent.id} agent={agent} agents={data.agents} change={change} />
              </div>
            </fieldset>
          </div>
        </GlassDialogContent>
      </GlassDialog>}
    </>
  );
}

export function WorkAdmin(props: Props) {
  useLanguage();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, show] = useState<Receipt>();
  const panel = <Panel {...props} busy={busy} setBusy={setBusy} result={result} show={show} />;
  if (props.inline) return <section aria-label="Bots" className="grid min-w-0 grid-cols-1 gap-5">{panel}</section>;
  return (
    <GlassDialog open={open} onOpenChange={next => {
      if (busy || result?.token || result?.instruction) return;
      if (!next) show(undefined);
      setOpen(next);
    }}>
      <GlassDialogTrigger {...chip}>{w(props.pair?'配對代理':'管理代理')}</GlassDialogTrigger>
      <GlassDialogContent tint={0.94} className="w-[min(32rem,calc(100%-2rem))]!">
        {open && panel}
      </GlassDialogContent>
    </GlassDialog>
  );
}
