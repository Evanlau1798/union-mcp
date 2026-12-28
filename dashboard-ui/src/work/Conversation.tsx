import { useEffect, useState } from 'react';
import { useLanguage } from '../i18n';
import { Avatar, UserAvatar } from '../work-admin/Avatar';
import type { Agent, Msg, Room, Task } from './data';
import { receiptState, useDiscussionEnd } from './Delivery';
import { routineStatus, type HistoryRow } from './ToolStack';
import { sessionLinks } from './quote';
import { w } from './words';

export type ConversationRow = HistoryRow & {
  card?: Task; summary?: string; divider?: string; unread?: boolean; continued?: boolean;
};

// Keep the first visible task event as a stable anchor. An explicit jump targets
// the matching event instead, even when the plan is on an older page.
export function conversationRows(rows: Msg[], tasks: Task[], target: number | undefined, unread: number | undefined,
  locale: string) {
  const byId = new Map(tasks.map(t => [t.id,t]));
  const cards = new Map<string,ConversationRow>();
  const visible: ConversationRow[] = [];
  for (const m of rows) {
    const task = m.task_id && byId.get(m.task_id);
    if (!task || m.kind === 'message' || m.image_id || m.attachments?.length || sessionLinks(m.text).length ||
        (task.room_id !== m.room_id && task.public_room_id !== m.room_id)) {
      visible.push({ ...m });
      continue;
    }
    let row = cards.get(task.id);
    if (!row) {
      row = { ...m, card:task };
      cards.set(task.id,row);
      visible.push(row);
    }
    if (m.id === target) Object.assign(row,m);
    if (m.kind === 'result' || m.kind === 'commentary' || m.kind === 'status' && !routineStatus(m)) row.summary = m.text;
  }
  const date = new Intl.DateTimeFormat(locale,{dateStyle:'medium'});
  let day = '';
  let previous: ConversationRow | undefined;
  let boundary = unread;
  for (const row of visible) {
    const today = date.format(row.created_at);
    if (day !== today) row.divider = day = today;
    if (boundary && row.id >= boundary) {
      row.unread = true;
      boundary = undefined;
    }
    row.continued = !row.divider && !row.unread && !row.card && !row.reply_to && !row.automation && !previous?.automation && row.kind === 'message' &&
      previous?.kind === 'message' && previous.sender_id === row.sender_id &&
      row.created_at - previous.created_at < 300000;
    previous = row;
  }
  return visible;
}

export function Receipts({ receipts, group, names, open, discussion }: {
  open?: () => void; discussion?: Msg['discussion'];
  receipts: NonNullable<Msg['receipts']>; group: boolean; names: Map<string,string>;
}) {
  const [, refresh] = useState(0);
  const now = Date.now();
  let next = Infinity;
  let waiting = 0;
  let issues = 0;
  let delivered = 0;
  let read = 0;
  let replies = 0;
  let typing = 0;
  let working = 0;
  const recipients = discussion ? receipts.filter(r => r.actor === discussion.actor) : receipts;
  const states = recipients.map(receipt => {
    const {actor,replying_until} = receipt;
    const state = receiptState(receipt);
    // Count each recipient once, even if a read receipt predates the reply.
    if (state.replied) replies++;
    else if (state.issue) issues++;
    else if (receipt.working) working++;
    else if (replying_until != null && replying_until > now) {
      next = Math.min(next, replying_until);
      typing++;
      return { actor, label: w('撰寫中'), milestone: state.milestone };
    } else if (state.read) read++;
    else if (state.delivered) delivered++;
    else waiting++;
    return { actor, label: state.label, milestone: state.milestone };
  });
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => refresh(n => n + 1), Math.min(next - Date.now(), 2147483647));
    return () => clearTimeout(timer);
  });
  const end=useDiscussionEnd(discussion,replies>0);
  // Keep the short-screen layout intact until a pointer click opens the inspector.
  const keepTarget = (event: React.MouseEvent) => {
    if (document.activeElement?.closest('.wk .chat-box')) event.preventDefault();
  };
  const details = (content:React.ReactNode) => <button type="button" className="wk-receipts min-h-9"
    aria-haspopup="dialog" title={w('交付詳情')} onMouseDown={keepTarget} onClick={open}>
    {content} <span aria-hidden="true">›</span>
  </button>;
  if (discussion || !group && states.length === 1) {
    const actor = discussion?.actor ?? states[0].actor;
    const milestone = states[0]?.milestone;
    const summary = <span role="status">
      {discussion && <>{!end&&!replies?w('等待輪次').replace('{n}',String(discussion.turn)):w('討論輪次')+' '+discussion.turn+'/'+(discussion.total||'∞')} · {w('收件者')} </>}
      <bdi>{names.get(actor) || actor}</bdi> · {end ? (milestone ? milestone+' · ' : '')+end : states[0]?.label ?? w('無收件紀錄')}
    </span>;
    return open ? details(summary) : <span className="wk-receipts">{summary}</span>;
  }
  const totals = <span aria-live="polite">{[
      waiting && w('等待查收')+' '+waiting,
      delivered && w('已送達')+' '+delivered,
      read && w('已讀')+' '+read,
      replies && w('已回覆')+' '+replies,
      typing && w('撰寫中')+' '+typing,
      working && w('工具執行中')+' '+working,
      issues && w('待處理')+' '+issues,
    ].filter(Boolean).join(' · ')}</span>;
  if (open) return details(totals);
  return <details className="wk-receipts">
    <summary>{totals}</summary>
    <ul>{states.map(({actor,label}) => <li key={actor}>
      <bdi>{names.get(actor) || actor}</bdi><span>{label}</span>
    </li>)}</ul>
  </details>;
}

function Duration({ start }: { start: number }) {
  const [now,tick] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()),1000);
    return () => clearInterval(timer);
  },[]);
  const seconds = Math.max(0,Math.floor((now-start)/1000));
  return <span className="tabular-nums">{Math.floor(seconds/60)}:{String(seconds%60).padStart(2,'0')}</span>;
}

export function TaskCard({ task, names, summary, develop }: {
  task: Task; names: Map<string,string>; summary?: string; develop: (id: string) => void;
}) {
  const agent = names.get(task.agent_id) ?? task.agent_id;
  return <button type="button" className="wk-card" onClick={() => develop(task.id)}
    title={w('在開發頁開啟')} aria-label={[w('在開發頁開啟'),task.title,agent,w(task.status)].join(' · ')}>
    <span><strong>{task.title}</strong><span aria-hidden="true">↗</span></span>
    <span><b>{agent}</b>{w(task.status)}
      {(task.status === 'running' || task.status === 'queued') && <Duration start={task.created_at}/>}
    </span>
    {summary && <small>{summary.slice(0,320)}</small>}
  </button>;
}

export function ConversationInfo({ room, agents, names, tasks, close, choose, develop }: {
  room: Room; agents: Agent[]; names: Map<string,string>; tasks: Task[];
  close: () => void; choose: (id:string) => void; develop: (id:string) => void;
}) {
  useLanguage();
  return <aside className="wk-task wk-room-info" aria-label={w('對話資訊')}>
    <div className="wk-header">
      <h2>{w('對話資訊')}</h2>
      <button type="button" className="wk-icon" aria-label={w('收合')} onClick={close}>×</button>
    </div>
    <div className="wk-scroll">
      <h3>{w('成員')} · {room.members.length}</h3>
      {room.members.map(id => {
        const agent = agents.find(a => a.id === id);
        const name = names.get(id) ?? id;
        return <div key={id} className="wk-member">
          {id === 'user' ? <UserAvatar/> : <Avatar agent={agent ?? {name}}/>}
          <div><strong>{name}</strong> <small>{agent?.platform} {agent?.archived && w('已封存')}</small>
            {agent?.bio && <p>{agent.bio}</p>}
          </div>
        </div>;
      })}
      <h3>{w('關聯任務')} · {tasks.length}</h3>
      {!room.archived && <button type="button" className="wk-link" onClick={() => choose('')}>＋ {w('新增工作')}</button>}
      {tasks.map(t => <TaskCard key={t.id} task={t} names={names} develop={develop}/>)}
    </div>
  </aside>;
}
