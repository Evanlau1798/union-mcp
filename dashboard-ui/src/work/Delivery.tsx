import { useEffect, useState } from 'react';
import { ReceiverIssue, ViewReceiver } from './RoomDelivery';
import { request } from '../api';
import { GlassDialog, GlassDialogClose, GlassDialogContent, GlassDialogFooter, GlassDialogTitle } from '../components/liquid-glass/glass-dialog';
import { t, useLanguage } from '../i18n';
import type { Agent, DeliveryStatus, Msg, Room } from './data';
import { w } from './words';

const url = '/api/work/events';
const labels = {
  pending:'等待通知', notified:'已通知', retrieved:'已送達', processing:'處理中', replied:'已回覆',
  acknowledged:'已讀', ignored:'已忽略', blocked:'已阻擋', cancelled:'已取消', delayed:'已延遲', failed:'failed',
} as const satisfies Record<DeliveryStatus, Parameters<typeof w>[0]>;
const issues = new Set<DeliveryStatus>(['delayed','failed','blocked','ignored']);
const remindable = new Set<DeliveryStatus>(['notified','retrieved','delayed','failed']);
type Receipt = NonNullable<Msg['receipts']>[number];

export function receiptState(receipt:Receipt) {
  const {status} = receipt;
  const replied = receipt.replied_at != null || status === 'replied';
  // The connector may retrieve the payload but stop before acknowledging it.
  const read = replied || !!receipt.read || status === 'acknowledged';
  const delivered = read || receipt.retrieved_at != null || (status !== 'ignored' && receipt.read_at != null) ||
    status === 'retrieved' || status === 'processing';
  const issue = !replied && receipt.attention ? 'failed'
    : !replied && status && (issues.has(status) || status === 'cancelled') ? status : undefined;
  const milestone = read ? w('已讀') : delivered ? w('已送達') : undefined;
  const label = replied ? w('已回覆')
    : issue ? [milestone, receipt.attention ? w('待處理') : w(labels[issue])].filter(Boolean).join(' · ')
    : !read && receipt.closed_unconfirmed_at != null ? w('已送達')+' · '+w('未確認已讀')
    : receipt.working ? w('工具執行中') : status === 'processing' ? w('處理中')
    : milestone ?? w(status === 'notified' ? '已通知但未查收' : '等待查收');
  return {read,delivered,replied,milestone,label,issue};
}
type Log = {
  can_remind:boolean;
  transport?:'wss'|'webhook'; error?:string|null;
  event:string; message_id:number; room_id:string; status:DeliveryStatus; reminders:number;
  sent_at:number|null; ack_at?:number|null; read_at:number|null; reply_at:number|null;
};

// A paged receipt can predate the latest notification, but a later live reply or acknowledgement wins.
function deliveryStatus(status?:DeliveryStatus, latest?:DeliveryStatus) {
  if (status === 'replied' || latest === 'replied') return 'replied';
  if (latest === 'acknowledged' && status === 'retrieved') return latest;
  if (!status || !latest) return status ?? latest;
  if (status === 'pending' || status === 'notified') return latest;
  if ((status === 'delayed' || status === 'failed') && latest !== 'pending' && latest !== 'notified') return latest;
  return status;
}
type Events = {
  local:boolean;
  subscriptions:{agent_id:string; paused:boolean; rooms:{id:string; muted:boolean}[]; logs:Log[]}[];
};

export function useDiscussionEnd(turn:Msg['discussion'],replied:boolean) {
  const [,tick]=useState(0);
  const until=turn?.expires_at;
  const state=replied ? undefined : turn?.closed ?? (until!=null && until<=Date.now()?'expired':undefined);
  useEffect(()=>{
    if(state || replied || !until)return;
    const timer=setTimeout(()=>tick(n=>n+1),Math.max(0,until-Date.now()+1));
    return ()=>clearTimeout(timer);
  },[until,state,replied]);
  return state && w(state==='stopped'?'討論已中止':'討論已逾時');
}

export function DeliveryIssue({message,open}:{message:Msg;open:()=>void}) {
  if (message.discussion?.closed || !message.receipts?.some(r => (!message.discussion || r.actor === message.discussion.actor) &&
    (r.attention || r.status && issues.has(r.status)))) return null;
  return <button type="button" className="grid size-8 shrink-0 place-items-center rounded-full text-amber-800 dark:text-amber-300"
    aria-label={w('交付異常')+' · #'+message.id} title={w('交付詳情')} aria-haspopup="dialog" onClick={open}>
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10.3 4a2 2 0 0 1 3.4 0l8.2 14a2 2 0 0 1-1.7 3H3.8a2 2 0 0 1-1.7-3Z M12 9v4m0 4h.01"/>
    </svg>
  </button>;
}

export function DeliveryDetails({message,room,names,agents,close}:{
  message:Msg; room:Room; names:Map<string,string>; agents:Agent[]; close:()=>void;
}) {
  const {resolved} = useLanguage();
  const [events,setEvents] = useState<Events>();
  const [failed,fail] = useState(false);
  const [revision,reload] = useState(0);
  const [busy,setBusy] = useState(false);
  const [sent,setSent] = useState<string[]>([]);
  const [error,setError] = useState<string>();
  const receipts = new Map(message.receipts?.map(r => [r.actor,r]));
  const members = new Set(room.members);
  const isBot = (id:string) => id !== 'user' && id !== 'codex';
  const {discussion} = message;
  const end = useDiscussionEnd(discussion, !!discussion && !!receipts.get(discussion.actor)?.replied_at);
  const actors = discussion ? [discussion.actor] : [...new Set([...members,...message.mentions,...receipts.keys()])]
    .filter(id => id !== message.sender_id && (receipts.has(id) || isBot(id)));
  const needed = actors.some(isBot);
  useEffect(() => {
    if (!needed) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]);
    void request<Events>(url,{signal,cache:'no-store'}).then(data => {
      if (!controller.signal.aborted) setEvents(data);
    }).catch(() => { if (!controller.signal.aborted) fail(true); });
    return () => controller.abort();
  },[needed,revision]);

  async function remind(agent_id:string) {
    if (busy || !events?.local || end) return;
    setBusy(true);
    setError(undefined);
    try {
      const result = await request<Events>(url,{method:'POST',signal:AbortSignal.timeout(15000),
        body:JSON.stringify({action:'remind',agent_id,message_id:message.id})});
      setEvents(result);
      setSent(previous => [...previous,agent_id]);
    } catch { setError(agent_id); }
    finally { setBusy(false); }
  }

  const date = new Intl.DateTimeFormat(resolved,{dateStyle:'medium',timeStyle:'medium'});
  return <GlassDialog open onOpenChange={open => { if (!open && !busy) close(); }}>
    <GlassDialogContent>
      <GlassDialogTitle>{w('交付詳情')} · #{message.id}</GlassDialogTitle>
      <div className="grid min-w-0 gap-2 overflow-auto overscroll-contain text-sm wrap-anywhere" data-glass-skip="">
        {discussion && <p className="font-medium">{w('討論輪次')} {discussion.turn}/{discussion.total || '∞'}</p>}
        {!actors.length ? <p>{w('無收件紀錄')}</p> : !needed ? null : failed ? <div role="alert">
          {w('無法載入通知紀錄')}
          <button type="button" className="wk-link" onClick={() => {fail(false);reload(n=>n+1);}}>{w('重新載入')}</button>
        </div> : !events ? <p role="status">{w('載入中')}</p> :
          !events.local && <p>{t('請在主機上進行此操作。')}</p>}
        {!!actors.length && <p className="text-xs text-(--muted)">{w('查收說明')}</p>}
        {actors.map(actor => {
          const name = names.get(actor) || actor;
          const receipt = receipts.get(actor);
          const sub = isBot(actor) ? events?.subscriptions.find(s => s.agent_id === actor) : undefined;
          const logs = sub?.logs.filter(l => l.room_id === room.id && l.message_id === message.id &&
            l.event !== 'work.task_completed') ?? [];
          const log = logs[0];
          const earliest = (field: 'ack_at' | 'read_at' | 'reply_at') => {
            const at = Math.min(...logs.map(l => l[field] ?? Infinity));
            return Number.isFinite(at) ? at : undefined;
          };
          const muted = sub?.rooms?.find(r => r.id === room.id)?.muted;
          const member = members.has(actor);
          const mentioned = message.mentions.includes(actor);
          // Only the inbox path writes retrieved_at and notification log read_at.
          const retrievedAt = receipt?.retrieved_at ?? earliest('read_at');
          const reply = receipt?.replied_at ?? earliest('reply_at');
          const status = reply != null ? 'replied' : deliveryStatus(receipt?.status,log?.status);
          const stage = receipt || log
            ? receiptState({...receipt,actor,retrieved_at:retrievedAt,status}) : undefined;
          const reminders = Math.max(receipt?.reminders ?? 0,...logs.map(l => l.reminders ?? 0));
          const closed = !stage?.read && status !== 'ignored' ? receipt?.closed_unconfirmed_at : undefined;
          // Transport rows store their last attempt. They do not establish when the bot retrieved the message.
          const latestAttempt = Math.max(0, ...logs.map(l => l.sent_at ?? 0));
          const checkPlatform = !end && member && !room.archived && !sub?.paused && !muted &&
            !stage?.delivered && !receipt?.attention && !receipt?.working && message.state !== 'cancelled' &&
            (status === 'delayed' || status === 'failed') &&
            logs.some(l => !l.error && l.sent_at != null && (l.transport === 'wss' || l.ack_at != null));
          const times = [[w('最近通知時間'),latestAttempt || undefined],[w('接收端已接受通知'),earliest('ack_at')],[w('已送達'),retrievedAt],
            [w('收件工作已結束'),closed],
            [w('已讀'),receipt?.acknowledged_at],[w('已要求接續'),receipt?.reminded_at],[w('已接續'),receipt?.resumed_at],
            [w('最近進度'),receipt?.progress_at],[w('已回覆'),reply]] as const;
          const canRemind = !end && closed == null && !receipt?.attention && !receipt?.working && logs.some(l => l.can_remind) &&
            events?.local && sub && !sub.paused && !muted && !room.archived && member &&
            receipt && message.state !== 'cancelled' && status && remindable.has(status);
          return <section key={actor} className="grid min-w-0 gap-1 rounded-2xl bg-(--wash) p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <strong>{discussion && w('收件者')+' · '}<bdi>{name}</bdi></strong>
              <span className={status && issues.has(status) ? 'text-amber-800 dark:text-amber-300' : undefined}>
                {end && !stage?.replied ? (stage?.milestone ? stage.milestone+' · ' : '')+end :
                  stage?.label ?? w('無收件紀錄')}
              </span>
            </div>
            <p className="text-xs text-(--muted)">
              {room.archived ? w('已封存') : !member ? w('已離開對話') : w(room.kind === 'group' ? '群組可見' : '私訊')}
              {room.kind === 'group' && !discussion && ' · '+w(mentioned ? '已提及' : '未提及')}
              {sub?.paused && ' · '+w('暫停通知')}{muted && ' · '+w('群組已靜音')}
            </p>
            {!end && isBot(actor) && member && receipt && !stage?.delivered && !room.archived &&
              message.state !== 'cancelled' && <ReceiverIssue actor={actor}/>}
            {end ? null : closed != null ? <p className="text-sm">{w('收件結束說明')}</p>
              : checkPlatform ? <p className="text-sm">{w('未取件說明')}</p>
              : receipt?.attention && !stage?.replied ? <p role="alert">{w('尚未收到後續進度')} · {w('請先核對執行結果')}</p>
              : !stage?.delivered && !sub?.paused && !muted && member && !room.archived &&
                (status === 'delayed' || status === 'failed' || status === 'blocked') && <p>{w('檢查收件設定')}</p>}
            {times.map(([label,time]) => time != null && <p key={label} className="text-xs">
              {label} · <time dateTime={new Date(time).toISOString()}>{date.format(time)}</time>
            </p>)}
            {isBot(actor) && stage?.delivered && retrievedAt == null &&
              <p className="text-xs text-(--muted)">{w('沒有送達時間紀錄')}</p>}
            {stage?.read && !stage.replied && receipt?.acknowledged_at == null &&
              <p className="text-xs text-(--muted)">{w('沒有已讀時間紀錄')}</p>}
            {!end && member && isBot(actor) && !room.archived && (stage?.delivered || checkPlatform) && !stage?.replied &&
              <ViewReceiver platform={agents.find(a=>a.id===actor)?.platform}/>}
            {isBot(actor) && (receipt || log) && (reminders > 0 || canRemind || sent.includes(actor)) &&
              <div className="flex flex-wrap items-center justify-between gap-x-2">
              {reminders > 0 && <span>{w('提醒次數')} · {reminders}</span>}
              {sent.includes(actor) ? <span role="status">{w('已要求提醒')}</span> :
                canRemind && <button type="button" className="wk-link" aria-label={w('提醒')+' · '+name}
                  disabled={busy} onClick={() => void remind(actor)}>{w('提醒')}</button>}
            </div>}
            {error === actor && <p role="alert">{w('無法確認提醒結果')}</p>}
          </section>;
        })}
      </div>
      <GlassDialogFooter><GlassDialogClose disabled={busy}>{t('關閉')}</GlassDialogClose></GlassDialogFooter>
    </GlassDialogContent>
  </GlassDialog>;
}
