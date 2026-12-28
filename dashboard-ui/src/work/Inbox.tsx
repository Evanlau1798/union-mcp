import {a as automationLabel} from '../automation/words';
import {AlarmClockIcon} from '@hugeicons/core-free-icons';
import {HugeiconsIcon as Alarm} from '@hugeicons/react';
import { useRef, useState, type ReactNode } from 'react';
import { d } from '../develop/labels';
import { GlassButton, GlassSelect } from '../components/liquid-glass';
import { GlassDialog, GlassDialogClose, GlassDialogContent, GlassDialogFooter, GlassDialogTitle } from '../components/liquid-glass/glass-dialog';
import type { WorkLocation } from '../navigation';
import { WorkAdmin } from '../work-admin/WorkAdmin';
import { Avatar, makeAvatar } from '../work-admin/Avatar';
import { w as avatarLabel } from '../work-admin/labels';
import { chip, primary } from './Composer';
import { botNames, roomName, type Agent, type Change, type Feed, type Room, type Session } from './data';
import { Earlier } from './Messages';
import { ChatActions } from './Navigation';
import { nav } from './navLabels';
import { w } from './words';

export type Edit = Room | 'group' | 'dm';
export function RoomEditor({ edit, agents, reload, close, change, enter }: {
  edit: Edit; agents: Agent[]; reload: () => void; close: () => void; change: Change; enter: (room: string) => void;
}) {
  const existing = typeof edit === 'string' ? null : edit;
  const [name, setName] = useState(existing?.name ?? '');
  const [avatar, setAvatar] = useState(existing?.avatar ?? '');
  const [processing, setProcessing] = useState(false);
  const [failed, setFailed] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const [members, setMembers] = useState(existing?.members.filter(id => id !== 'user') ?? []);
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const group = edit === 'group' || existing?.kind === 'group';
  const options = agents.filter(a => !a.archived || existing?.members.includes(a.id));
  const names = botNames(agents);
  async function save(input: Record<string,unknown>) {
    if (busy || processing) return;
    setBusy(true);
    const result = await change(input);
    setBusy(false);
    if (!result) return;
    close();
    if (!existing && result.room_id) enter(result.room_id);
  }
  return <GlassDialog open onOpenChange={open => { if (!open && !busy) close(); }}>
    <GlassDialogContent>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <GlassDialogTitle>{w(existing ? '編輯' : group ? '新增群組' : '新增私訊')}</GlassDialogTitle>
        {(group || edit==='dm') && !existing?.archived && <WorkAdmin pair onChange={reload}
          selectCreated={group ? id => setMembers(current => current.includes(id) ? current : [...current, id]) : undefined}/>}
      </div>
      <form className="wk-form min-h-0 min-w-0" onSubmit={e => {
        e.preventDefault();
        const changed = existing && (members.length !== existing.members.filter(id => id !== 'user').length ||
          members.some(id => !existing.members.includes(id)));
        void save({ action:existing ? 'edit_room' : 'room', room_id:existing?.id, name:name.trim(),
          ...(!existing&&group&&{use_default_limit:true}),
          ...(group && avatar !== (existing?.avatar ?? '') && { avatar }),
          members:group && (!existing || changed) ? members : undefined });
      }}>
        <div className="wk-room-fields">
        {group && !existing?.archived && <>
          <div className="flex flex-wrap items-center gap-2">
            <Avatar agent={{ name:'#', avatar }}/>
            <input hidden type="file" ref={file} accept="image/jpeg,image/png" aria-label={avatarLabel('選擇頭像')}
              disabled={busy || processing} onChange={async e => {
                const image = e.currentTarget.files?.[0];
                e.currentTarget.value = '';
                if (!image) return;
                setProcessing(true);
                setFailed(false);
                try { setAvatar(await makeAvatar(image)); }
                catch { setFailed(true); }
                finally { setProcessing(false); }
              }}/>
            <GlassButton {...chip} type="button" disabled={busy || processing}
              onClick={() => file.current?.click()}>{avatarLabel('選擇頭像')}</GlassButton>
            {avatar && <GlassButton {...chip} type="button" disabled={busy || processing}
              onClick={() => { setAvatar(''); setFailed(false); }}>{avatarLabel('清除頭像')}</GlassButton>}
          </div>
          {processing && <p role="status">{avatarLabel('正在處理頭像…')}</p>}
          {failed && <p role="alert">{avatarLabel('無法處理頭像，請選擇其他 JPEG 或 PNG 圖片。')}</p>}
        </>}
        {edit !== 'dm' && <label>{w('名稱')}
          <input required maxLength={100} value={name} onChange={e => setName(e.target.value)}/>
        </label>}
        {(group || edit === 'dm') && <fieldset>
          <legend>{w('成員')}</legend>
          {!options.length && <p>{w('新增代理提示')}</p>}
          {options.map(a => {
            const label = <><Avatar agent={a}/><span>{names.get(a.id)}
              {a.platform!==a.name && <small className="muted block">{a.platform}</small>}
              {!a.archived && !a.last_seen && a.id !== 'codex' && <small className="muted block">{w('尚無連線紀錄')}</small>}
              {a.archived && w('已封存')}</span></>;
            return group ? <label key={a.id}>
              <input type="checkbox" checked={members.includes(a.id)} onChange={e =>
                setMembers(e.target.checked ? [...members,a.id] : members.filter(id => id !== a.id))}/>
              {label}
            </label> : <button type="button" key={a.id} aria-label={names.get(a.id)} disabled={busy}
              onClick={() => void save({ action:'room', peer_id:a.id })}>{label}</button>;
          })}
        </fieldset>}
        {existing?.archived && <GlassButton {...chip} type="button" disabled={busy}
            onClick={() => confirmClear ? save({action:'clear_history', room_id:existing.id}) : setConfirmClear(true)}>
            {w(confirmClear ? '永久刪除所有訊息與工作紀錄' : '清空紀錄')}
          </GlassButton>}
        </div>
        <GlassDialogFooter className="shrink-0">
          <GlassDialogClose disabled={busy}>{w('取消')}</GlassDialogClose>
          {edit !== 'dm' && <GlassDialogClose type="submit" variant="solid" disabled={busy || processing || !name.trim()}>{w('儲存')}</GlassDialogClose>}
        </GlassDialogFooter>
      </form>
    </GlassDialogContent>
  </GlassDialog>;
}

const filters = ['收件匣','未讀','提及我','待處理','群組','私訊','工作階段','已封存'] as const;
export function Inbox({ attention:automationCount,feed, names, session, location, open, edit, reload, search, setSearch, develop, manage, list, dismiss }: {
  attention?:number; dismiss?:()=>void;
  manage?:()=>void;
  list:(query:string,archived:boolean)=>ReactNode;
  develop: (taskId?:string) => void;
  feed: Feed; names: Map<string,string>; session: Session; location?: WorkLocation;
  open: (location: WorkLocation) => void; edit: (edit: Edit) => void; reload: () => void;
  search: string; setSearch: (value:string) => void;
}) {
  const [filter, select] = useState<typeof filters[number]>(() => session.get('inbox-filter') as typeof filters[number] ?? '收件匣');
  const data = feed.data;
  const rooms = new Map(data?.rooms.map(r => [r.id,r]));
  const recent = new Map(data?.messages.map(m => [m.room_id,m]));
  const query = search.trim().toLowerCase();
  const results = !!query || filter === '提及我';
  const pending = data?.tasks.filter(t => ['waiting','unknown','failed'].includes(t.status)) ?? [];
  const attention = pending.length + (data?.approvals.length ?? 0);
  const visible = data?.rooms.filter(r => {
    if (query) return roomName(r,names).toLowerCase().includes(query);
    if (filter === '已封存') return r.archived;
    if (r.archived) return false;
    if (filter === '未讀') return r.unread > 0;
    if (filter === '私訊') return r.kind === 'dm';
    if (filter === '群組') return r.kind === 'group';
    return true;
  }).sort((a,b) => Number(!!b.pinned) - Number(!!a.pinned) ||
    Number(b.unread > 0) - Number(a.unread > 0) || (recent.get(b.id)?.id ?? 0) - (recent.get(a.id)?.id ?? 0));
  const sessions = filter === '工作階段';
  const matches = results ? data?.messages.filter(m => query ? m.text.toLowerCase().includes(query) :
    m.mentions.includes(data.me) && !rooms.get(m.room_id)?.archived).reverse().map(m =>
    <button className="wk-row" key={m.id} onClick={() => open({ room:m.room_id, message:m.id })}>
      <strong>{names.get(m.sender_id) ?? m.sender_id}</strong>
      <small>{roomName(rooms.get(m.room_id)!,names)} · {m.text}</small>
    </button>) : [];
  const items = !query && filter === '提及我' ? matches : !query && (sessions || filter === '待處理') ?
    (sessions ? data?.tasks.filter(t=>rooms.has(t.room_id)) : pending)?.map(t =>
    <button className="wk-row" key={t.id} aria-current={location?.task === t.id}
      onClick={() => rooms.has(t.room_id) ? open({ room:t.room_id, task:t.id }) : develop(t.id)}>
      <strong>{t.title}</strong>
      <small>{names.get(t.agent_id) ?? t.agent_id} · {w(t.status)}</small>
    </button>) : visible?.map(r => {
      const m = recent.get(r.id);
      const peer = r.kind === 'dm' && data?.agents.find(a => r.members.includes(a.id));
      const preview = m?.task_id && m.kind !== 'message' ? data?.tasks.find(t => t.id === m.task_id) : undefined;
      return <div key={r.id} className="wk-nav-row">
        <button className="wk-row" data-unread={r.unread>0 || undefined} aria-current={location?.room === r.id}
        onClick={() => open({ room:r.id })}>
        {peer ? <Avatar agent={peer}/> : r.kind === 'group' && r.avatar ? <Avatar agent={{name:'#', avatar:r.avatar}}/> :
          <span className="wk-initial" aria-hidden="true">{r.kind === 'dm' ? '@' : '#'}</span>}
        <strong>{r.pinned && <span className="wk-pin" aria-label={w('已置頂')} title={w('已置頂')}>◆ </span>}{roomName(r,names)}</strong>
        <small>{session.has('draft:' + r.id) ? w('草稿') : preview ? w(preview.status)+' · '+preview.title :
          m?.text || r.members.map(id => names.get(id)).join(', ')}</small>
        {r.unread > 0 && <span className="wk-count" aria-label={w('未讀') + ' ' + r.unread}>{r.unread}</span>}
        </button>
        <ChatActions id={r.id} name={roomName(r,names)} archived={r.archived} pinned={r.pinned} orphaned={r.orphaned}
          locked={data?.tasks.some(t=>t.room_id===r.id && ['running','waiting','queued'].includes(t.status))}/>
      </div>;
    });
  return <aside className="wk-inbox" aria-label={w('收件匣')} onKeyDown={e => {
    if (e.defaultPrevented || e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey ||
        (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || !(e.target instanceof HTMLElement) ||
        !e.target.matches('.wk-row, input[type="search"]')) return;
    const rows = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('input[type="search"], .wk-row'));
    const next = rows[rows.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1)];
    if (next) {
      e.preventDefault();
      next.focus();
    }
  }}>
    <div className="wk-header">
      {dismiss && <button type="button" className="wk-icon" aria-label={nav('關閉側欄')} onClick={dismiss}>×</button>}
      <h1>{w('工作區')}</h1>
      <button className="wk-icon wk-new" aria-label={d('新對話')} title={d('新對話')} onClick={()=>open({room:''})}>
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
          <path d="M12 4H6a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3v-6M18 3a2.1 2.1 0 0 1 3 3l-9 9-4 1 1-4z"/>
        </svg>
        <span>{d('新對話')}</span>
      </button>
      <WorkAdmin onChange={reload}/>
    </div>
    <button className="au-inbox" aria-current={location?.automation?'page':undefined} onClick={()=>open({room:'',automation:{}})}>
      <Alarm icon={AlarmClockIcon} size={18} aria-hidden/>{automationLabel('自動化')}
      {!!automationCount&&<span><span className="sr-only">{automationLabel('待處理')}</span>{automationCount}</span>}
    </button>
    <div className="wk-filters">
      <input type="search" aria-label={w('搜尋')} placeholder={w('搜尋對話與訊息')} maxLength={256}
        value={search} onChange={e => setSearch(e.target.value)}/>
      <GlassSelect label={w('收件匣')} hideLabel tempo="quick" value={filter}
        options={filters.map(value => ({ value, label:w(value)+(value === '待處理' && attention ? ' · '+attention : '') }))}
        onValueChange={value => {
          if (value) { session.set('inbox-filter',value); setSearch(''); select(value as typeof filter); }
        }}/>
    </div>
    <div className="wk-scroll">
      {!query && filter === '待處理' && !!data?.approvals.length && <div className="wk-attention">
        <strong>{w('等待核准')} · {data.approvals.length}</strong>
        <small>{w('核准提示')}</small>
      </div>}
      {items}
      {query && matches}
      {!items?.length && !matches?.length && (query || filter !== '待處理' || !attention) && <p className="wk-empty wk-no-rooms">{w(feed.failed ? '操作失敗' : !data ? '載入中'
        : !data.rooms.length ? '新對話提示' : '沒有結果')}</p>}
      {(query || sessions || filter==='收件匣' || filter==='已封存') && list(query,filter==='已封存')}
      {results && <Earlier feed={feed}/>}
      {feed.failed && <button className="wk-link" onClick={reload}>{w('重新載入')}</button>}
    </div>
    <div className="wk-tools wk-add">
      {manage && <GlassButton {...chip} onClick={manage}>{d('專案')}</GlassButton>}
      <GlassButton {...chip} onClick={() => edit('dm')}>{w('新增私訊')}</GlassButton>
      <GlassButton {...primary} onClick={() => edit('group')}>{w('新增群組')}</GlassButton>
    </div>
  </aside>;
}
