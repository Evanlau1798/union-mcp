import { CopyButton } from '@/components/CopyButton';
import { useEffect, useRef, useState } from 'react';
import { ApiError, request } from '@/api';
import { t, useLanguage } from '@/i18n';
import { GlassButton, GlassTabs, Switch } from '@/components/liquid-glass';
import { toast } from '@/components/liquid-glass/glass-toast';
import {
  GlassDialog, GlassDialogClose, GlassDialogContent, GlassDialogTitle, GlassDialogTrigger,
} from '@/components/liquid-glass/glass-dialog';
import { w } from './labels';
import { pairText as say } from './pairCopy';
import { AgentEditor, Agents, AgentStatus, Pair, chip, type Snapshot, type Change } from './AgentForms';
import { eligible, EventSubscriptions, eventsUrl, type Catalog } from './EventSubscriptions';
import { BotConnection, useCatalog, type Connections } from './BotConnection';
import './admin.css';

type Target = { id: string; section: 'connect' | 'messages'; label: string; toggle: (open: boolean) => void };
type Props = { inline: true; onChange?: never; pair?: never; startPair?: boolean; onPairShown?: () => void } | { inline?: false; onChange: () => void; pair?: boolean; target?: Target; selectCreated?: (id: string) => void };
type Receipt = { pending?: boolean; agent_id?: string; token?: string; instruction?: string; setup?: boolean };
type Operation = Parameters<Change>[0] & { operation_id: string };

function Output({ result, done }: { result: Receipt; done: () => void }) {
  const [message, setMessage] = useState('');
  const [visible, reveal] = useState(false);
  const [copying, setCopying] = useState(false);
  const value = result.token || result.instruction!;
  if (result.setup && !visible) return <details className="text-xs">
    <summary className="cursor-pointer py-3">{say('legacy')}</summary>
    <p className="muted">{w('僅供舊版或 stdio 使用，可複製一次。關閉視窗後無法再查看，勿貼到聊天中。')}</p>
    <GlassButton {...chip} className="chip link mt-2" onClick={() => reveal(true)}>{w('手動權杖')}</GlassButton>
  </details>;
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
      {result.agent_id && <details><summary>Bot ID</summary><code className="select-all">{result.agent_id}</code></details>}
      <code className="select-all rounded-2xl bg-(--wash) p-3 text-sm whitespace-pre-wrap">{value}</code>
      {message && <p role="status">{message}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <CopyButton compact autoFocus disabled={copying} onCopy={copy} label={t('複製')} />
        <GlassButton {...chip} className="chip primary" onClick={done}>{t('完成')}</GlassButton>
      </div>
    </section>
  );
}

function Approvals({ data, change }: { data: Snapshot; change: Change }) {
  const { resolved } = useLanguage();
  return data.approvals.map(item => {
    const agent = data.agents.find(a => a.id === item.actor);
    const decide = (allow: boolean) => change({ action: 'approve', id: item.id, allow });
    return (
      <article key={item.id} className="grid gap-2 rounded-2xl bg-(--wash) p-3 wrap-anywhere">
        <h3 className="font-semibold">{agent?.name} · {item.action}</h3>
        <p className="muted text-xs">{new Date(item.created_at).toLocaleString(resolved)}</p>
        <details><summary>Bot ID</summary><code className="select-all">{item.actor}</code></details>
        <p className="whitespace-pre-wrap">{item.summary}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <GlassButton {...chip} className="chip danger" onClick={() => decide(false)}>{w('拒絕')}</GlassButton>
          <GlassButton {...chip} className="chip primary" onClick={() => decide(true)}>{w('核准')}</GlassButton>
        </div>
      </article>
    );
  });
}

function Panel(props: Props & {
  busy: boolean; setBusy: (v: boolean) => void;
  result?: Receipt; show: React.Dispatch<React.SetStateAction<Receipt | undefined>>;
}) {
  const [data, setData] = useState<Snapshot>();
  const { inline, onChange, busy, setBusy, pair, result, show } = props;
  const target = inline ? undefined : props.target;
  const [editing, edit] = useState<string | undefined>(target?.id ?? (pair || (inline && props.startPair) ? 'new' : undefined));
  const notifyOpen = inline && props.startPair && props.onPairShown;
  useEffect(() => { if (notifyOpen) { edit('new'); notifyOpen(); } }, [notifyOpen]);
  const [view, setView] = useState<'profile' | 'connect' | 'messages'>(target?.section ?? 'connect');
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
      if (op.action === 'pair' && !receipt.pending && receipt.agent_id) {
        if (!props.inline && !op.task_id) props.selectCreated?.(receipt.agent_id);
        setView(op.task_id ? 'profile' : 'connect');
        edit(receipt.agent_id);
        if (receipt.token) show({ ...receipt, setup: !op.task_id });
        else setError(w('無法再次顯示權杖，請重發。'));
      } else if (receipt.pending || receipt.token || receipt.instruction) show(receipt);
      else if (op.action === 'profile') toast.success(t('已儲存。'));
      else if (op.action === 'pair' || op.action === 'rotate' || (receipt.agent_id && op.action === 'approve'))
        setError(w('無法再次顯示權杖，請重發。'));
      else if (op.action === 'wake') setError(w('無法確認操作結果'));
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
    (editing ? agent && eligible(agent) && view === 'profile' : data?.agents.some(eligible)) ? 10000 : 0, revision);
  const subscription = events.data?.subscriptions.find(s => s.agent_id === editing);
  const { data: links } = useCatalog<Connections>('/api/work/connections', setBusy,
    !editing && data?.agents.some(eligible) ? 10000 : 0, revision);
  const recovering = new Set(links?.local && !links.restart_required ? links.connections.filter(c =>
    c.recovery && c.recovery.expires_at > Date.now() && c.url.startsWith(links.origin + '/')).map(c => c.agent_id) : []);
  const setup = result?.setup && result.agent_id === editing;
  function finishSetup() {
    show(current => current === result ? undefined : current);
    if (!agent) edit(current => current === editing ? (pair ? 'new' : undefined) : current);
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
  const close = <GlassDialogClose disabled={busy || !!output} className="h-9! shrink-0 px-4! text-sm!">{t('關閉')}</GlassDialogClose>;
  const loading = !failed && <p role="status">{t('載入中…')}</p>;
  const editor = <>
    <div className="flex items-center justify-between gap-2">
      <GlassDialogTitle className="line-clamp-2 min-w-0 wrap-anywhere">{agent?.name ?? (target ? 'Bot' : w('新增 Bot'))}</GlassDialogTitle>
      {close}
    </div>
    <div className="work-admin flex min-h-0 flex-col gap-3 p-1 text-sm">
      {agent && eligible(agent) && !output && <GlassTabs aria-label={agent.name} value={view} size="sm"
        className="bot-tabs w-full shrink-0 [&_[role=radio]]:flex-1"
        onValueChange={v => { if (!locked) setView(v); }}
        options={[
          { value: 'profile', label: w('資料') },
          { value: 'connect', label: w('連線配對') },
          { value: 'messages', label: w('訊息接收') },
        ]} />}
      <div className="min-h-0 overflow-y-auto overscroll-contain p-1">
        {feedback}
        {target && data && !agent && !syncing && <p role="status">{w('請重新整理並確認目前的連線。')}</p>}
        {(!data || (syncing && !agent && !output)) && loading}
        {setup && !agent && !syncing && <Output result={result} done={finishSetup} />}
        {data && <fieldset hidden={!!output} disabled={locked} aria-busy={busy || syncing}
          className="grid min-w-0 grid-cols-1 gap-3">
          {editing === 'new' && <>
            <p className="muted text-sm leading-relaxed">{say('permissions')}</p>
            <Pair data={data} change={change} selectCreated={!props.inline && !!props.selectCreated} />
          </>}
          {agent && <>
            {section === 'connect' && <BotConnection key={agent.id} id={agent.id} platform={agent.platform} setBusy={setBusy} receive={() => setView('messages')}>
              {setup && <Output result={result} done={finishSetup} />}
            </BotConnection>}
            {section === 'messages' &&
              <EventSubscriptions key={agent.id} id={agent.id} platform={agent.platform} setBusy={setBusy} onChange={onChange} />}
            <div hidden={section !== 'profile'} className="grid min-w-0 grid-cols-1 gap-3">
              <AgentStatus agent={agent} item={subscription} />
              <AgentEditor key={agent.id} agent={agent} agents={data.agents} change={change} />
            </div>
          </>}
        </fieldset>}
      </div>
    </div>
  </>;
  if (pair || target) return editor;
  const add = <GlassButton {...chip} className="chip primary" aria-haspopup="dialog" disabled={locked || !data || !!output}
    onClick={() => edit('new')}>{w('新增 Bot')}</GlassButton>;
  const refreshButton = <GlassButton {...chip} className="chip" disabled={busy || syncing || !!retry}
    onClick={refresh}>{w('重新整理')}</GlassButton>;
  return <>
    {inline ? <div className="flex min-h-9 flex-wrap items-center gap-2.5 px-1">
      <h2 className="text-2xl! font-semibold tracking-tight">Bots</h2>
      {data && <span className="muted text-xs tabular-nums">{data.agents.filter(a => !a.archived).length} {t('個')}</span>}
      {!output && <div className="ml-auto flex flex-wrap gap-2">{refreshButton}{add}</div>}
    </div> : <div className="flex items-center justify-between gap-2">
      <GlassDialogTitle>Bots</GlassDialogTitle>
      {close}
    </div>}
    <div data-glass-skip={editing ? '' : undefined} className={inline ? 'panel work-admin min-w-0 p-3 text-sm sm:p-4'
      : 'work-admin min-h-0 overflow-y-auto overscroll-contain p-1 text-sm'}>
      {!editing && feedback}
      {!data && loading}
      {data && <fieldset className="grid min-w-0 grid-cols-1 gap-3" disabled={locked} hidden={!!output && !editing} aria-busy={busy || syncing}>
        {!inline && <div className="flex flex-wrap justify-between gap-2">{refreshButton}{add}</div>}
        {!!data.approvals.length && <section className="grid gap-2">
          <h3 className="font-semibold">{w('需要核准的操作')} · {data.approvals.length}</h3>
          <Approvals data={data} change={change} />
        </section>}
        {!data.agents.length && <p className="muted text-sm leading-relaxed">{say('purpose')}</p>}
        <Agents data={data} recovering={recovering} subscriptions={events.data?.subscriptions} edit={id => {
          const item = events.data?.subscriptions.find(s => s.agent_id === id);
          const known = item?.paired || item?.active_events.length || data.agents.find(a => a.id === id)?.last_seen;
          setView(known && !recovering.has(id) ? 'profile' : 'connect');
          edit(id);
        }} />
        <div className="settings-group">
          <Switch labelSide="left" label={w('Bot 操作需核准')} size="sm" controlled checked={data.ask}
            description={data.ask ? undefined : w('預設直接執行')}
            onChange={ask => change({ action: 'settings', ask })} />
        </div>
      </fieldset>}
    </div>
    {editing && <GlassDialog open onOpenChange={next => {
      if (!next && !busy && !output) {
        if (setup) show(undefined);
        edit(undefined);
      }
    }}>
      <GlassDialogContent tint={0.94} className={editorSize}>{editor}</GlassDialogContent>
    </GlassDialog>}
  </>;
}

const editorSize = 'has-[.bot-tabs]:h-[min(42rem,calc(100dvh-2rem))]! w-[min(38rem,calc(100%-2rem))]!';

export function WorkAdmin(props: Props) {
  useLanguage();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, show] = useState<Receipt>();
  const panel = <Panel {...props} busy={busy} setBusy={setBusy} result={result} show={show} />;
  if (props.inline) return <section aria-label="Bots" className="grid min-w-0 grid-cols-1 gap-5">{panel}</section>;
  return (
    <GlassDialog open={open} onOpenChange={next => {
      if (busy || (result?.token && !result.setup) || result?.instruction) return;
      if (!next) show(undefined);
      setOpen(next);
      props.target?.toggle(next);
    }}>
      <GlassDialogTrigger {...chip}>{props.target?.label ?? (props.pair ? w('新增 Bot') : 'Bots')}</GlassDialogTrigger>
      <GlassDialogContent tint={0.94} className={props.pair || props.target ? editorSize : 'w-[min(32rem,calc(100%-2rem))]!'}>
        {open && panel}
      </GlassDialogContent>
    </GlassDialog>
  );
}
