import { createContext, useContext, useState, type ReactNode } from 'react';
import { t } from '@/i18n';
import { GlassDialog, GlassDialogClose, GlassDialogContent, GlassDialogTitle, GlassDialogTrigger } from '../components/liquid-glass/glass-dialog';
import { WorkAdmin } from '../work-admin/WorkAdmin';
import { isMuse, useCatalog } from '../work-admin/BotConnection';
import { isDots } from '../work-admin/AgentForms';
import { inboxLabel } from '../work-admin/inboxWords';
import { w } from './words';

const issues = {
  unavailable: null, unpaired: '目前尚未配對', unconfirmed: '尚未確認自動收件', paused: '暫停通知', muted: '群組已靜音',
} as const;
function issueLabel(key: keyof typeof issues) {
  return key === 'unavailable' ? inboxLabel(key) : w(issues[key]);
}
type State = keyof typeof issues | 'waiting' | 'subscribed';
type Summary = { room_id: string; receivers: Record<string, State> };

type Controls = { receivers: Summary['receivers']; reload: () => void; toggle: (open: boolean) => void; feedback?: ReactNode };
const StatusContext = createContext<Controls | undefined>(undefined);

// One live status lookup per room. The chat header and delivery details share it.
export function RoomStatus({ id, reload, children }: { id?: string; reload: () => void; children: ReactNode }) {
  const [editing, setEditing] = useState(false);
  const { data, failed, feedback } = useCatalog<Summary>(
    '/api/work/events?room_id=' + encodeURIComponent(id ?? ''), setEditing, editing || !id ? 0 : 20000);
  const value = id && (failed || data?.room_id === id) ? {
    receivers: failed ? {} : data!.receivers, reload, toggle:setEditing, feedback:failed && feedback,
  } : undefined;
  return <StatusContext.Provider value={value}>{children}</StatusContext.Provider>;
}

// Never construct a navigation URL from an agent's own profile.
export function ViewReceiver({platform}:{platform?:string}) {
  const dots = platform && isDots(platform);
  if (!dots && (!platform || !isMuse(platform))) return null;
  return <a href={dots ? 'https://chatgpt.com/dots/' : 'https://muse.ai/'} target="_blank" rel="noopener noreferrer"
    className="wk-link inline-flex min-h-10 items-center justify-self-start gap-1 text-sm">
    {w(dots ? '查看 Dots' : '查看 Muse')} <span aria-hidden>↗</span>
  </a>;
}

export function ReceiverIssue({ actor, name }: { actor: string; name?: string }) {
  const status = useContext(StatusContext);
  const reason = status?.receivers[actor];
  if (!status || !reason || !Object.hasOwn(issues, reason)) return null;
  const pair = reason === 'unpaired' || reason === 'unavailable';
  return <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
    <span className="min-w-0 wrap-anywhere">{name && <><bdi>{name}</bdi> · </>}{issueLabel(reason as keyof typeof issues)}</span>
    <WorkAdmin onChange={status.reload} target={{ id:actor, section:pair ? 'connect' : 'messages',
      label:w(pair ? '設定連線' : '設定收件'), toggle:status.toggle }}/>
  </div>;
}

export function useUnconfirmedMembers(pair: string[]) {
  const status = useContext(StatusContext);
  return pair.filter(id => {
    const state = status?.receivers[id];
    return state !== 'waiting' && state !== 'subscribed';
  });
}

export function RoomDelivery({ names }: { names: Map<string,string> }) {
  const status = useContext(StatusContext);
  if (!status) return null;
  if (status.feedback) return <div className="flex items-center justify-between gap-2 px-3 text-xs">{status.feedback}</div>;
  const items = Object.entries(status.receivers).filter((entry): entry is [string, keyof typeof issues] =>
    Object.hasOwn(issues, entry[1]) && names.has(entry[0]));
  if (!items.length) return null;
  const rows = items.map(([actor]) => <ReceiverIssue key={actor} actor={actor} name={names.get(actor)} />);
  const summary = items.every(([,status]) => status === items[0][1]) ? issueLabel(items[0][1]) : w('查看收件');
  return <div className="wk-reception">
    {items.length === 1 ? rows : <GlassDialog>
      <GlassDialogTrigger size="sm" className="chip link min-h-9!">{summary} · {items.length}</GlassDialogTrigger>
      <GlassDialogContent>
        <div className="flex shrink-0 items-center justify-between gap-2">
          <GlassDialogTitle>{summary} · {items.length}</GlassDialogTitle>
          <GlassDialogClose>{t('關閉')}</GlassDialogClose>
        </div>
        <div className="grid min-h-0 gap-3 overflow-y-auto overscroll-contain py-2 text-sm">
          {rows}<p className="text-(--muted)">{w('收件說明')}</p>
        </div>
      </GlassDialogContent>
    </GlassDialog>}
  </div>;
}
