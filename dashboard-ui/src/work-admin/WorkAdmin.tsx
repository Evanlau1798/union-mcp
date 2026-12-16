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
import { EventSubscriptions } from './EventSubscriptions';
import './admin.css';

type Props = { inline: true; onChange?: never; pair?: never } | { inline?: false; onChange: () => void; pair?: boolean };
type Receipt = { pending?: boolean; agent_id?: string; token?: string; instruction?: string };
type Operation = Parameters<Change>[0] & { operation_id: string };

function Output({ result, done }: { result: Receipt; done: () => void }) {
  const [message, setMessage] = useState('');
  const value = result.token || result.instruction!;
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setMessage(w('已複製'));
    } catch {
      setMessage(t('無法存取剪貼簿，請手動選取複製'));
    }
  }
  return (
    <section className="grid gap-3 wrap-anywhere" data-glass-skip="">
      <p role="status">{result.token ? w('配對權杖僅顯示這一次，請妥善保存。') : w('將指令貼到此 Bot 的對話中，再確認平台回報。')}</p>
      {result.agent_id && <code className="muted text-xs">{result.agent_id}</code>}
      <code className="select-all rounded-2xl bg-(--wash) p-3 text-sm whitespace-pre-wrap">{value}</code>
      {message && <p role="status">{message}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <GlassButton {...chip} autoFocus onClick={copy}>{t('複製')}</GlassButton>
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
  result?:Receipt; show:(receipt?:Receipt)=>void;
}) {
  const [tab, setTab] = useState(pair ? 'pair' : 'agents');
  const [data, setData] = useState<Snapshot>();
  const [editing, edit] = useState<string>();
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
      if (receipt.pending || receipt.token || receipt.instruction) show(receipt);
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
  const output = result?.token || result?.instruction ? result : undefined;
  const agent = data?.agents.find(a => a.id === editing);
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
        <div hidden={!!output && !agent}>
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
            {tab === 'agents' && <Agents data={data} edit={edit} />}
            {tab === 'pair' && <Pair data={data} change={change} />}
            {tab === 'events' && <EventSubscriptions agents={data.agents} revision={revision} setBusy={setBusy} onChange={onChange} />}
            {tab === 'approvals' && <Approvals data={data} change={change} />}
            {!inline && <GlassButton {...chip} className="chip justify-self-start" onClick={refresh}>{w('重新整理')}</GlassButton>}
          </fieldset>}
        </div>
      </div>
      {data && agent && <GlassDialog open onOpenChange={next => {
        if (!next && !busy && !output) edit(undefined);
      }}>
        <GlassDialogContent tint={0.94} className="w-[min(32rem,calc(100%-2rem))]!">
          <div className="flex items-center justify-between gap-2">
            <GlassDialogTitle className="line-clamp-2 min-w-0 wrap-anywhere">{agent.name}</GlassDialogTitle>
            <GlassDialogClose disabled={busy || !!output} className="h-9! shrink-0 px-4! text-sm!">{t('關閉')}</GlassDialogClose>
          </div>
          <div className="work-admin min-h-0 overflow-y-auto overscroll-contain p-1 text-sm">
            {feedback}
            <fieldset hidden={!!output} disabled={locked} aria-busy={busy || syncing}
              className="grid min-w-0 grid-cols-1 gap-3">
              <AgentEditor key={agent.id} agent={agent} agents={data.agents} change={change} />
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
