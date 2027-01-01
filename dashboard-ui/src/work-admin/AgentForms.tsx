import { botNames } from '@/work/data';
import { useEffect, useRef, useState } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import { ArrowRight01Icon } from '@hugeicons/core-free-icons';
import { GlassButton, GlassInput, GlassSelect, GlassTabs, Switch } from '@/components/liquid-glass';
import { languageState, t } from '@/i18n';
import { Avatar, makeAvatar } from './Avatar';
import type { Subscription } from './EventSubscriptions';
import { DeliverySummary } from './Delivery';
import { w } from './labels';
import { inboxLabel as text } from './inboxWords';

type Agent = {
  id: string; name: string; platform: string; parent_id: string | null;
  bio?: string | null; avatar?: string | null; scope?: string | null;
  channel_only?: number;
  has_connection?: number;
  archived: boolean; keep: boolean; last_seen: number;
  wake_at: number | null; interval_min: number; until: number | null; wake_status: string;
};
export type Snapshot = {
  ask: boolean;
  agents: Agent[];
  rooms: { id: string; kind: 'dm' | 'group'; archived: boolean }[];
  tasks: { id: string; room_id: string; title: string; agent_id: string; status: string; native?: number }[];
  approvals: { id: string; actor: string; action: string; summary: string; created_at: number }[];
};
export type Change = (input: { action: string; [field: string]: unknown }) => void;

export const chip = { material: 'tinted', size: 'sm', pull: false, className: 'chip link' } as const;
const input = { clearable: false, material: 'tinted', className: 'min-w-0 w-full', autoComplete: 'off' } as const;
const none = () => ({ value: '-', label: w('無') });
export const platforms = ['ChatGPT Dots', 'Muse', 'Grok Bot', 'Claude Duet'];
export function isDots(value: string) {
  return /^(chatgpt[ _-]*)?dots$/i.test(value?.trim());
}
export function platformLabel(value: string) {
  if (value === 'Work client') return text('client');
  if (!/^(grok[ _-]*bot|claude[ _-]*duet)$/i.test(value?.trim())) return value;
  return languageState().resolved === 'en' ? value + ' (' + w('實驗性') + ')' : value + '（' + w('實驗性') + '）';
}

const option = (a: Agent, name = a.name) => ({
  value: a.id, label: [name, a.name !== a.platform && platformLabel(a.platform), a.archived && w('已封存')].filter(Boolean).join(' · '),
});

export function Pair({ data, change, selectCreated, linked, resume, initialPlatform }: {
  data: Snapshot; change: Change; selectCreated?: boolean; linked:boolean; initialPlatform?:string; resume:(id:string)=>void;
}) {
  const [choice, select] = useState(initialPlatform ?? platforms[0]);
  const [custom, setCustom] = useState('');
  const [editedName, setName] = useState<string>();
  const platform = !linked ? 'Work client' : choice === 'custom' ? custom : choice;
  const name = editedName ?? (linked ? platform : '');
  const [parent, setParent] = useState('-');
  const [task, setTask] = useState('-');
  const names = botNames(data.agents);
  const agents = data.agents.filter(a => !a.archived && a.id !== 'codex');
  const groups = new Set(data.rooms.filter(r => r.kind === 'group' && !r.archived).map(r => r.id));
  const tasks = data.tasks.filter(item => !item.native && ['queued', 'running', 'waiting'].includes(item.status)
    && groups.has(item.room_id) && (parent === '-' || item.agent_id === parent));
  const prior = linked && task === '-' && agents.find(a => !a.scope && a.name.trim().toLowerCase() === name.trim().toLowerCase()
    && (a.platform.toLowerCase() === platform.trim().toLowerCase() || isDots(a.platform) && isDots(platform)));
  const valid = !prior && name.trim() && platform.trim() && !(linked && platform.trim() === 'Work client') && (parent === '-' || agents.some(a => a.id === parent))
    && (task === '-' || tasks.some(item => item.id === task));

  return (
    <form className="grid gap-3" onSubmit={e => {
      e.preventDefault();
      if (valid) change({ action: 'pair', name: name.trim(), platform: platform.trim(),
        parent_id: parent === '-' ? undefined : parent, task_id: task === '-' ? undefined : task });
    }}>
      {linked && <GlassSelect tempo="quick" label={w('平台')} value={choice}
        options={[...platforms.map(value => ({ value, label: platformLabel(value) })), { value: 'custom', label: w('自訂') }]}
        onValueChange={value => {
          if (!value) return;
          if (!editedName?.trim()) setName(undefined);
          select(value);
        }} />}
      {linked && task === '-' && <p className="muted text-sm leading-relaxed">{text('private')}</p>}
      {linked && choice === 'custom' && <label className="grid gap-2">{w('自訂平台')}
        <GlassInput {...input} required maxLength={64} value={custom} onValueChange={setCustom} />
      </label>}
      <label className="grid gap-2">{linked ? w('Bot 名稱') : text('clientName')}
        <GlassInput {...input} required maxLength={80} value={name} onValueChange={setName} />
      </label>
      {prior && <div className="grid justify-items-start gap-2 rounded-2xl bg-(--wash) p-3" role="status">
        <p>{text('existing')}</p>
        <GlassButton {...chip} type="button" onClick={() => resume(prior.id)}>{text('resume',prior.name)}</GlassButton>
      </div>}
      {!linked && !!(agents.length || tasks.length || parent !== '-' || task !== '-') && <details>
        <summary>{w('進階選項')}</summary>
        <div className="mt-2 grid min-w-0 grid-cols-1 gap-3">
          {!!(agents.length || parent !== '-') && <GlassSelect tempo="quick" label={w('上層 Bot')} options={[none(), ...agents.map(a => option(a,names.get(a.id)))]}
            value={parent} onValueChange={v => { setParent(v ?? '-'); setTask('-'); }} />}
          {!!(tasks.length || task !== '-') && <GlassSelect tempo="quick" label={w('任務')} value={task} onValueChange={v => setTask(v ?? '-')}
            options={[none(), ...tasks.map(item => ({ value: item.id, label: item.title + ' · ' + item.id.slice(0, 8) }))]} />}
        </div>
      </details>}
      {task !== '-' && <p className="muted text-xs">{w('新 Bot 將接手此任務並加入對話。')} {w('配對後請私下複製權杖，勿貼到對話中。')}</p>}
      <GlassButton {...chip} className="chip primary justify-self-end" type="submit" disabled={!valid}>{!linked ? text('createToken') : selectCreated ? w('新增並勾選') : text('issue')}</GlassButton>
    </form>
  );
}

function report(status: string) {
  switch (status) {
    case 'off': return w('未啟用');
    case 'pending': return w('尚待回報');
    case 'scheduled': return w('已排程');
    case 'unsupported': return w('不支援');
    case 'cancelled': case 'canceled': return t('已取消');
    case 'expired': return w('已到期');
    case 'failed': return t('失敗');
    case 'woke': return w('已喚醒');
    default: return status || t('未知');
  }
}

const minutes = (n: number) => n + t(' 分鐘');
const duration = (n: number) => ({ value: String(n), label: minutes(n) });
const localTime = (ms: number) => new Date(ms).toLocaleString(languageState().resolved);

function Wake({ agent, change, openWake }: { agent: Agent; change: Change; openWake?: boolean }) {
  const heading = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!openWake) return;
    heading.current?.focus({preventScroll:true});
    heading.current?.scrollIntoView({block:'nearest'});
  }, [openWake]);
  const [mode, setMode] = useState('standby');
  const [wait, setWait] = useState('10');
  const [custom, setCustom] = useState('');
  const [repeat, setRepeat] = useState('0');
  const [end, setEnd] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const delay = Number(wait === 'custom' ? custom : wait);
  const standby = mode === 'standby';
  const recurring = !standby && repeat !== '0';
  const deadline = new Date(end).getTime();
  const valid = (at: number) => Number.isSafeInteger(delay) && delay > 0 && at <= 8.64e15
    && (!recurring || (confirmed && deadline > at));
  const afterDelay = Date.now() + delay * 60000;
  const params = { action: 'wake', agent_id: agent.id };

  return (
    <details open={openWake || undefined} className="rounded-2xl bg-(--wash) px-3 py-1">
      <summary ref={heading} className="font-medium">{w('喚醒設定')}</summary>
      <form className="grid gap-3 py-2" onSubmit={e => {
        e.preventDefault();
        const now = Date.now();
        const later = now + delay * 60000;
        if (valid(later)) change({ ...params, wake_at: standby ? now : later,
          interval_min: recurring ? Number(repeat) : 0, until: standby ? later : recurring ? deadline : null });
      }}>
        {openWake && <p className="muted text-xs">{w('限時待命讓此 Bot 在仍開啟的對話中於指定時間內主動收件。')}</p>}
        {agent.wake_at !== null && <p className="muted text-xs wrap-anywhere">
          {agent.until && !agent.interval_min ? w('限時待命') + ' · ' : null}{localTime(agent.wake_at)}
          {agent.interval_min > 0 && ' · ' + minutes(agent.interval_min)}
          {agent.until && ' → ' + localTime(agent.until)}
        </p>}
        <GlassTabs size="sm" aria-label={w('喚醒設定')} className="w-full [&_[role=radio]]:flex-1"
          value={mode} onValueChange={v => { setMode(v); setConfirmed(false); }}
          options={[{ value: 'standby', label: w('限時待命') }, { value: 'wake', label: w('單次／週期喚醒') }]} />
        <div className={standby ? 'grid' : 'grid gap-3 sm:grid-cols-2'}>
          <GlassSelect label={standby ? w('待命時間') : w('延遲喚醒')} tempo="quick" value={wait} onValueChange={v => v && setWait(v)}
            options={[...[5, 10, 15, 20, 30, 60].map(duration), { value: 'custom', label: w('自訂') }]} />
          {!standby && <GlassSelect label={w('重複')} tempo="quick" value={repeat} onValueChange={v => {
            if (v) setRepeat(v);
            setConfirmed(false);
          }} options={[{ value: '0', label: w('單次') }, ...[1, 5, 15, 20, 30, 60].map(duration)]} />}
        </div>
        {wait === 'custom' && <label className="grid gap-1">{w('分鐘')}
          <GlassInput {...input} required type="number" min={1} step={1} value={custom} onValueChange={setCustom} />
        </label>}
        {recurring && <>
          <strong>{w('週期喚醒（實驗功能）')}</strong>
          <label className="grid min-w-0 gap-1">{w('截止時間')}
            <GlassInput {...input} required type="datetime-local" value={end} onValueChange={setEnd} />
          </label>
          {end && !(deadline > afterDelay) && <p role="alert" className="text-sm text-red-600 dark:text-red-300">{w('截止時間須晚於首次喚醒。')}</p>}
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5 size-4 shrink-0" required checked={confirmed}
              onChange={e => setConfirmed(e.target.checked)} />
            {w('我已確認平台能在期限到達時自行停止。')}
          </label>
        </>}
        <p className="muted text-xs">{standby ? w('取得指令後即開始倒數。請貼到此 Bot 的對話中執行。待命只適用於仍在運作的工作階段。') : w('請將指令交給支援排程的 Bot 執行。')}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <GlassButton {...chip} onClick={() => change({ ...params, wake_at: null, interval_min: 0, until: null })}>{w('關閉喚醒')}</GlassButton>
          <GlassButton {...chip} className="chip primary" type="submit" disabled={!valid(afterDelay)}>{w('取得指令')}</GlassButton>
        </div>
      </form>
    </details>
  );
}

// Follow polling updates for untouched fields without replacing unsaved edits.
function useDraft(saved: string) {
  const [draft, setDraft] = useState<string>();
  useEffect(() => {
    if (draft === saved) setDraft(undefined);
  }, [draft, saved]);
  return [draft ?? saved, setDraft] as const;
}

function Profile({ agent, change }: { agent: Agent; change: Change }) {
  const [name, setName] = useDraft(agent.name);
  const [bio, setBio] = useDraft(agent.bio ?? '');
  const [avatar, setAvatar] = useDraft(agent.avatar ?? '');
  const file = useRef<HTMLInputElement>(null);
  const [processing, setProcessing] = useState(false);
  const [failed, setFailed] = useState(false);
  const patch = {
    ...(name.trim() !== agent.name && { name: name.trim() }),
    ...(bio.trim() !== (agent.bio ?? '') && { bio: bio.trim() }),
    ...(avatar !== (agent.avatar ?? '') && { avatar }),
  };
  const valid = !processing && name.trim() && name.length <= 80 && bio.length <= 500 && Object.keys(patch).length > 0;
  return (
    <form aria-label={option(agent).label} className="grid min-w-0 grid-cols-1 gap-3" onSubmit={e => {
      e.preventDefault();
      if (!valid) return;
      setName(name.trim());
      setBio(bio.trim());
      change({ action: 'profile', agent_id: agent.id, ...patch });
    }}>
      <div className="flex flex-wrap items-center gap-2">
        <Avatar agent={{ name, avatar, platform: agent.platform }} />
        <input hidden ref={file} type="file" accept="image/jpeg,image/png" aria-label={w('選擇頭像')}
          disabled={processing} onChange={async e => {
            const image = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (!image) return;
            setProcessing(true);
            setFailed(false);
            try {
              setAvatar(await makeAvatar(image));
            } catch {
              setFailed(true);
            } finally {
              setProcessing(false);
            }
          }} />
        <GlassButton {...chip} disabled={processing} onClick={() => file.current?.click()}>{w('選擇頭像')}</GlassButton>
        {avatar && <GlassButton {...chip} disabled={processing} onClick={() => {
          setAvatar('');
          setFailed(false);
        }}>{w('清除頭像')}</GlassButton>}
      </div>
      {processing && <p role="status">{w('正在處理頭像…')}</p>}
      {failed && <p role="alert" className="text-red-700 dark:text-red-300">{w('無法處理頭像，請選擇其他 JPEG 或 PNG 圖片。')}</p>}
      <label className="grid min-w-0 grid-cols-1 gap-1">{w('Bot 名稱')}
        <GlassInput {...input} required value={name} maxLength={80} onValueChange={setName} />
      </label>
      <label className="grid gap-1">
        <span className="flex justify-between gap-2">{w('自我介紹')}<span aria-hidden="true" className="muted text-xs tabular-nums">{bio.length} / 500</span></span>
        <textarea className="min-w-0 resize-y rounded-2xl border border-(--edge) bg-(--dashboard-control-bg) px-3 py-2 text-base focus-visible:outline-2 focus-visible:outline-blue-500 sm:text-sm"
          maxLength={500} rows={3} value={bio} onChange={e => setBio(e.currentTarget.value)} />
      </label>
      <GlassButton {...chip} className="chip primary justify-self-end" type="submit" disabled={!valid}>{t('確認儲存')}</GlassButton>
    </form>
  );
}

export function AgentEditor({ agent, agents, change, openWake }: { agent: Agent; agents: Agent[]; change: Change; openWake?: boolean }) {
  const [rotate, setRotate] = useState(false);
  const [removing, setRemoving] = useState(false);
  if (agent.id === 'codex') return <Profile agent={agent} change={change} />;
  const parent = agents.find(a => a.id === agent.parent_id);
  const children = agents.filter(a => a.parent_id === agent.id);
  const archive = { action: 'archive_agent', agent_id: agent.id };
  const wake = !agent.archived && <Wake agent={agent} change={change} openWake={openWake} />;
  return (
    <>
      {openWake && wake}
      <div className="muted space-y-1 text-xs wrap-anywhere">
        <details><summary>Bot ID</summary><code className="select-all">{agent.id}</code></details>
        {agent.parent_id && <p>{w('上層 Bot')} · {parent ? option(parent).label : agent.parent_id}</p>}
        {!!children.length && <p>{w('下層 Bot')} · {children.map(a => option(a).label).join(' / ')}</p>}
      </div>
      <Profile agent={agent} change={change} />
      <div className="settings-group">
        <Switch size="sm" labelSide="left" controlled label={w('任務結束後保留')} checked={agent.keep}
          onChange={keep => change({ ...archive, keep })} />
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        {!agent.channel_only && !agent.archived && !rotate && <GlassButton {...chip} onClick={() => { setRemoving(false); setRotate(true); }}>{w('重新配對')}</GlassButton>}
        <GlassButton {...chip} className={agent.archived ? 'chip link' : 'chip'}
          onClick={() => change({ ...archive, archived: !agent.archived })}>{agent.archived ? w('還原') : w('封存')}</GlassButton>
        {!removing && <GlassButton {...chip} className="chip danger"
          onClick={() => { setRotate(false); setRemoving(true); }}>{w('移除 Bot')}</GlassButton>}
      </div>
      {!agent.channel_only && rotate && !agent.archived && <div className="space-y-2 rounded-2xl bg-(--wash) p-3">
        <p role="alert">{w('重發後，原權杖立即失效。')} {agent.scope == null && w('原網址和事件訂閱將立即失效。')}</p>
        <div className="flex justify-end gap-2">
          <GlassButton {...chip} onClick={() => setRotate(false)}>{t('取消')}</GlassButton>
          <GlassButton {...chip} className="chip danger" onClick={() => {
            setRotate(false);
            change({ action: 'rotate', agent_id: agent.id });
          }}>{t('確認')}</GlassButton>
        </div>
      </div>}
      {removing && <div className="space-y-2 rounded-2xl bg-(--wash) p-3">
        <p role="alert">{w('移除此 Bot 會立即撤銷其連線、權杖與事件訂閱，且無法復原。歷史私訊將封存保留。')}</p>
        <div className="flex justify-end gap-2">
          <GlassButton {...chip} onClick={() => setRemoving(false)}>{t('取消')}</GlassButton>
          <GlassButton {...chip} className="chip danger" onClick={() => {
            setRemoving(false);
            change({ action: 'delete_agent', agent_id: agent.id });
          }}>{t('確認移除')}</GlassButton>
        </div>
      </div>}
      {!openWake && wake}
    </>
  );
}

export function manualOnly(agent:Agent) {
  return agent.platform === 'Work client' && !agent.channel_only && !agent.has_connection;
}

export function AgentStatus({ agent, item }: { agent: Agent; item?: Subscription }) {
  const status = agent.archived ? w('已封存') : agent.id === 'codex' ? w('這部電腦') : agent.scope != null ? w('限此任務')
    : manualOnly(agent) ? text('token')
    : item?.paired ? w('已配對') : item ? w('尚未配對') : t('未知');
  return <span className="flex flex-wrap gap-x-2 gap-y-1 text-xs wrap-anywhere">
    <span>{status}</span>
    {!!agent.last_seen && !agent.archived && <span>{w('上次連線')} · {localTime(agent.last_seen)}</span>}
    {!agent.archived && item && (item.paired || item.active_events.length > 0 || !!item.logs.length) && <>
      <DeliverySummary item={item} compact />
    </>}
    {!agent.archived && agent.wake_status !== 'off' && <span>{w('原生排程')} · {report(agent.wake_status)}</span>}
  </span>;
}

function AgentRow({ agent, edit, item, pending }: { item?: Subscription; agent: Agent; edit: (id: string) => void; pending: boolean }) {
  return (
    <article className="min-w-0">
      <button type="button" aria-haspopup="dialog" onClick={() => edit(agent.id)}
        className="flex w-full items-center gap-3 rounded-2xl p-2 text-left hover:bg-(--wash) focus-visible:outline-2 focus-visible:outline-blue-500">
        <Avatar agent={agent} />
        <span className="grid min-w-0 flex-1 gap-0.5 wrap-anywhere">
          <strong>{agent.name}</strong>
          {pending && <strong className="text-amber-800 dark:text-amber-300">{w('收到重新連結要求')}</strong>}
          {platformLabel(agent.platform) !== agent.name && <span className="muted text-xs">{platformLabel(agent.platform)}</span>}
          {agent.bio && <span className="line-clamp-2 whitespace-pre-wrap">{agent.bio}</span>}
          <AgentStatus agent={agent} item={item} />
        </span>
        <HugeiconsIcon icon={ArrowRight01Icon} aria-hidden="true" className="muted size-4 shrink-0" />
      </button>
    </article>
  );
}

export function Agents({ data, edit, subscriptions, recovering }: {
  subscriptions?: Subscription[]; data: Snapshot; edit: (id: string) => void; recovering: Set<string>;
}) {
  const names = botNames(data.agents);
  const archived = data.agents.filter(a => a.archived);
  const row = (agent: Agent) => <AgentRow key={agent.id} pending={recovering.has(agent.id)}
    agent={{...agent, name: names.get(agent.id) ?? agent.name}} item={subscriptions?.find(s => s.agent_id === agent.id)} edit={edit} />;
  if (!data.agents.length) return null;
  return <>
    {data.agents.filter(a => !a.archived).map(row)}
    {!!archived.length && <details>
      <summary className="muted cursor-pointer px-2 py-2 font-medium">{w('已封存')} · {archived.length}</summary>
      {archived.map(row)}
    </details>}
  </>;
}
