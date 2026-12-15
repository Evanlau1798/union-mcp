import { useState } from 'react';
import { GlassButton, GlassInput, GlassSelect, GlassTabs, Switch } from '@/components/liquid-glass';
import { languageState, t } from '@/i18n';
import { w } from './labels';

type Agent = {
  id: string; name: string; platform: string; parent_id: string | null;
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
const option = (a: Agent) => ({
  value: a.id, label: [a.name, a.platform, a.id.slice(0, 8), a.archived && w('已封存')].filter(Boolean).join(' · '),
});

export function Pair({ data, change }: { data: Snapshot; change: Change }) {
  const [name, setName] = useState('');
  const [platform, setPlatform] = useState('Dots');
  const [parent, setParent] = useState('-');
  const [task, setTask] = useState('-');
  const agents = data.agents.filter(a => !a.archived);
  const groups = new Set(data.rooms.filter(r => r.kind === 'group' && !r.archived).map(r => r.id));
  const tasks = data.tasks.filter(item => !item.native && ['queued', 'running', 'waiting'].includes(item.status)
    && groups.has(item.room_id) && (parent === '-' || item.agent_id === parent));
  const valid = name.trim() && platform.trim() && (parent === '-' || agents.some(a => a.id === parent))
    && (task === '-' || tasks.some(item => item.id === task));

  return (
    <form className="grid gap-3" onSubmit={e => {
      e.preventDefault();
      if (valid) change({ action: 'pair', name: name.trim(), platform: platform.trim(),
        parent_id: parent === '-' ? undefined : parent, task_id: task === '-' ? undefined : task });
    }}>
      <label className="grid gap-2">{w('代理名稱')}
        <GlassInput {...input} required maxLength={80} value={name} onValueChange={setName} />
      </label>
      <label className="grid gap-2">{w('平台')}
        <GlassInput {...input} required maxLength={64} value={platform} onValueChange={setPlatform} />
      </label>
      <GlassSelect tempo="quick" label={w('上層代理')} options={[none(), ...agents.map(option)]}
        value={parent} onValueChange={v => { setParent(v ?? '-'); setTask('-'); }} />
      <GlassSelect tempo="quick" label={w('任務')} value={task} onValueChange={v => setTask(v ?? '-')}
        options={[none(), ...tasks.map(item => ({ value: item.id, label: item.title + ' · ' + item.id.slice(0, 8) }))]} />
      {task !== '-' && <p className="muted text-xs">{w('新代理將接手此任務並加入對話。')}</p>}
      <p className="muted text-xs">{w('配對後請私下複製權杖，勿貼到對話中。')}</p>
      <GlassButton {...chip} className="chip primary justify-self-end" type="submit" disabled={!valid}>{w('配對代理')}</GlassButton>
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

function Wake({ agent, change }: { agent: Agent; change: Change }) {
  const [mode, setMode] = useState('standby');
  const [wait, setWait] = useState('15');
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
    <details className="rounded-2xl bg-(--wash) px-3 py-1">
      <summary className="font-medium">{w('喚醒設定')}</summary>
      <form className="grid gap-3 py-2" onSubmit={e => {
        e.preventDefault();
        const now = Date.now();
        const later = now + delay * 60000;
        if (valid(later)) change({ ...params, wake_at: standby ? now : later,
          interval_min: recurring ? Number(repeat) : 0, until: standby ? later : recurring ? deadline : null });
      }}>
        <div aria-live="polite" className="text-xs wrap-anywhere">
          {w('平台回報')} · {report(agent.wake_status)}
          {agent.wake_at !== null && <p className="muted mt-1">
            {agent.until && !agent.interval_min ? w('限時待命') + ' · ' : null}{localTime(agent.wake_at)}
            {agent.interval_min > 0 && ' · ' + minutes(agent.interval_min)}
            {agent.until && ' → ' + localTime(agent.until)}
          </p>}
        </div>
        <GlassTabs size="sm" aria-label={w('喚醒設定')} className="w-full [&_[role=radio]]:flex-1"
          value={mode} onValueChange={v => { setMode(v); setConfirmed(false); }}
          options={[{ value: 'standby', label: w('限時待命') }, { value: 'wake', label: w('單次／週期喚醒') }]} />
        <div className={standby ? 'grid' : 'grid gap-3 sm:grid-cols-2'}>
          <GlassSelect label={standby ? w('待命時間') : w('延遲喚醒')} tempo="quick" value={wait} onValueChange={v => v && setWait(v)}
            options={[...[5, 15, 30, 60].map(duration), { value: 'custom', label: w('自訂') }]} />
          {!standby && <GlassSelect label={w('重複')} tempo="quick" value={repeat} onValueChange={v => {
            if (v) setRepeat(v);
            setConfirmed(false);
          }} options={[{ value: '0', label: w('單次') }, ...[1, 5, 15, 30, 60].map(duration)]} />}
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
        <p className="muted text-xs">{standby ? w('期限從取得指令時起算。請立即複製到 Dots 執行，持續輪詢至期限結束。') : w('取得指令後，複製到 Dots 執行。')}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <GlassButton {...chip} onClick={() => change({ ...params, wake_at: null, interval_min: 0, until: null })}>{w('關閉喚醒')}</GlassButton>
          <GlassButton {...chip} className="chip primary" type="submit" disabled={!valid(afterDelay)}>{w('取得指令')}</GlassButton>
        </div>
      </form>
    </details>
  );
}

function AgentEditor({ agent, agents, change }: { agent: Agent; agents: Agent[]; change: Change }) {
  const [name, setName] = useState(agent.name);
  const [rotate, setRotate] = useState(false);
  const parent = agents.find(a => a.id === agent.parent_id);
  const children = agents.filter(a => a.parent_id === agent.id);
  const archive = { action: 'archive_agent', agent_id: agent.id };
  const valid = name.trim() && name.trim() !== agent.name;
  return (
    <>
      <div className="muted space-y-1 text-xs wrap-anywhere">
        <code>{agent.id}</code>
        {agent.parent_id && <p>{w('上層代理')} · {parent ? option(parent).label : agent.parent_id}</p>}
        {!!children.length && <p>{w('下層代理')} · {children.map(a => option(a).label).join(' / ')}</p>}
      </div>
      <form className="flex flex-wrap items-end gap-2" onSubmit={e => {
        e.preventDefault();
        if (valid) change({ action: 'rename', agent_id: agent.id, name: name.trim() });
      }}>
        <label className="grid min-w-0 flex-1 grid-cols-1 gap-1">{w('代理名稱')}
          <GlassInput {...input} required value={name} maxLength={80} onValueChange={setName} />
        </label>
        <GlassButton {...chip} type="submit" disabled={!valid}>{w('重新命名')}</GlassButton>
      </form>
      <div className="settings-group">
        <Switch size="sm" labelSide="left" controlled label={w('任務結束後保留')} checked={agent.keep}
          onChange={keep => change({ ...archive, keep })} />
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        {!agent.archived && !rotate && <GlassButton {...chip} onClick={() => setRotate(true)}>{w('重發權杖')}</GlassButton>}
        <GlassButton {...chip} className={agent.archived ? 'chip link' : 'chip danger'}
          onClick={() => change({ ...archive, archived: !agent.archived })}>{agent.archived ? w('還原') : w('封存')}</GlassButton>
      </div>
      {rotate && !agent.archived && <div className="space-y-2">
        <p role="alert">{w('重發後，原權杖立即失效。')}</p>
        <div className="flex justify-end gap-2">
          <GlassButton {...chip} onClick={() => setRotate(false)}>{t('取消')}</GlassButton>
          <GlassButton {...chip} className="chip danger" onClick={() => {
            setRotate(false);
            change({ action: 'rotate', agent_id: agent.id });
          }}>{t('確認')}</GlassButton>
        </div>
      </div>}
      {!agent.archived && <Wake agent={agent} change={change} />}
    </>
  );
}

export function Agents({ data, change }: { data: Snapshot; change: Change }) {
  const [id, setId] = useState<string | null>(null);
  const agent = data.agents.find(a => a.id === id) ?? data.agents[0];
  if (!agent) return <p className="muted">{w('尚未配對代理')}</p>;
  return <>
    <GlassSelect label={w('選擇代理')} tempo="quick" value={agent.id} options={data.agents.map(option)} onValueChange={setId} />
    <AgentEditor key={agent.id + agent.name} agent={agent} agents={data.agents} change={change} />
  </>;
}
