import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLanguage } from '../i18n';
import { Avatar } from '../work-admin/Avatar';
import type { Agent, Change, Feed, Msg } from './data';
import { MentionText } from './mentions';
import { groupTools, ToolRecord, ToolStack } from './ToolStack';
import { w } from './words';
import { History, Picture } from './History';

type Prose = { text: string; mentions: string[]; names: Map<string,string> };
function inline(text: string, { mentions, names }: Prose) {
  const prose = (value: string, key: number) => mentions.length && value.includes('@')
    ? <MentionText key={key} text={value} mentions={mentions} names={names}/> : value;
  const tokens = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]\n]{1,256}\]\(https?:\/\/[^\s)]+\))/gi;
  return text.split(tokens).map((s,i) => {
    if (!(i % 2)) return prose(s,i);
    if (s.startsWith('`')) return <code key={i}>{s.slice(1,-1)}</code>;
    if (s.startsWith('**')) return <strong key={i}>{prose(s.slice(2,-2),i)}</strong>;
    if (s.startsWith('*')) return <em key={i}>{prose(s.slice(1,-1),i)}</em>;
    const end = s.indexOf('](');
    return <a key={i} href={s.slice(end+2,-1)} rel="noopener noreferrer" target="_blank">{prose(s.slice(1,end),i)}</a>;
  });
}

// Markdown is rendered as React text. Only authenticated attachments produce images.
const Markdown = memo(function Markdown(props: Prose) {
  const blocks: ReactNode[] = [];
  let lines: string[] = [];
  let code = false;
  function flush() {
    if (!lines.length) return;
    const value = lines.join('\n');
    blocks.push(code ? <pre key={blocks.length}><code>{value}</code></pre> : <p key={blocks.length}>{inline(value,props)}</p>);
    lines = [];
  }
  for (const line of props.text.split(/\r?\n/)) {
    if (line.startsWith('```')) { flush(); code = !code; }
    else if (code) lines.push(line);
    else if (/^#{1,6} /.test(line)) { flush(); blocks.push(<h3 key={blocks.length}>{inline(line.replace(/^#+ /,''),props)}</h3>); }
    else if (/^> /.test(line)) { flush(); blocks.push(<blockquote key={blocks.length}>{inline(line.slice(2),props)}</blockquote>); }
    else if (!line) flush();
    else lines.push(line.replace(/^[-*+] /,'• '));
  }
  flush();
  return <div className="wk-markdown">{blocks}</div>;
});

export function Earlier({feed}: {feed: Feed}) {
  return feed.more ? <button className="wk-link" disabled={feed.paging} onClick={feed.earlier}>
    {feed.paging ? w('載入中') : w('更早的訊息')}
  </button> : null;
}

type Props = {
  feed: Feed; names: Map<string,string>; change: Change; target?: number; unread?: number;
  agents: Agent[]; onReply?: (msg: Msg) => void; canClear?: boolean;
} & ({ onTools: (msg: Msg) => void; records?: never } | { records: Msg[]; onTools?: never });
export function Messages({ feed, names, agents, change, target, unread, onReply, onTools, records, canClear }: Props) {
  const { resolved } = useLanguage();
  const list = useRef<HTMLDivElement>(null);
  const pinned = useRef(!records);
  const [away, setAway] = useState(false);
  const [picture, setPicture] = useState<string>();
  const jumped = useRef<number | undefined>(undefined);
  const through = useRef(0);
  const rows = records ?? feed.data?.messages;
  const history = useMemo(() => records ?? groupTools(rows ?? []), [records, rows]);
  const last = rows?.at(-1);
  const hit = rows?.find(m => m.id === target);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el || !rows) return;
    if (hit && jumped.current !== hit.id) {
      jumped.current = hit.id;
      el.querySelector(`[data-message="${hit.id}"]`)?.scrollIntoView({ block:records ? 'start' : 'center' });
      pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 36;
    } else if (pinned.current && el.clientHeight) el.scrollTop = el.scrollHeight;
  }, [hit, rows, records]);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      if (pinned.current && el.clientHeight) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    observer.observe(el.querySelector('[role=log]')!);
    return () => observer.disconnect();
  }, [!!rows]);
  useEffect(() => {
    const el = list.current;
    if (!el || !last || !unread || away) return;
    function mark() {
      if (!el?.clientHeight || document.hidden || !pinned.current || !last || through.current >= last.id) return;
      through.current = last.id;
      void change({ action:'read', room_id:last.room_id, through:last.id }).then(result => {
        if (!result && through.current === last.id) through.current = 0;
      });
    }
    const observer = new ResizeObserver(mark);
    observer.observe(el);
    document.addEventListener('visibilitychange', mark);
    return () => { observer.disconnect(); document.removeEventListener('visibilitychange', mark); };
  }, [unread, last?.id, away, change]);

  if (!rows) return <p role="status" className="wk-empty">{w(feed.failed ? '操作失敗' : '載入中')}</p>;
  const map = new Map(rows.map(m => [m.id, m]));
  const date = new Intl.DateTimeFormat(resolved, { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' });
  return <div className="wk-log">
    <div className="wk-scroll" tabIndex={0} aria-label={w(records ? '工具紀錄' : '訊息')} ref={list} onScroll={e => {
      const el = e.currentTarget;
      pinned.current = el.scrollHeight - el.clientHeight - el.scrollTop < 36;
      setAway(!pinned.current);
    }}>
      {!records && <Earlier feed={feed}/>}
      {!rows.length && <p className="wk-empty">{w('尚無訊息')}</p>}
      <History rows={history} target={target} render={row => {
          const m = row.tools?.find(t => t.id === target) ?? row.tools?.at(-1) ?? row;
          const own = m.sender_id === feed.data?.me;
          const image = m.image_id && '/api/work/images/' + encodeURIComponent(m.image_id);
          const kind = m.kind;
          const reply = m.reply_to && map.get(m.reply_to);
          return <article key={row.id} data-message={m.id} data-own={own} data-hit={m.id === target}>
            <div className="wk-byline">
              <Avatar agent={own ? { name:w('我') } : agents.find(a => a.id === m.sender_id)}/>
              <strong>{names.get(m.sender_id) ?? m.sender_id}</strong>
              <time dateTime={new Date(m.created_at).toISOString()}>{date.format(m.created_at)}</time>
              {onReply && <button type="button" className="wk-reply" aria-label={w('回覆')}
                title={w('回覆')} onClick={() => onReply(m)}>
                <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
                  stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8">
                  <path d="m10 5-7 6 7 6v-4c5 0 8 1 11 6 0-7-3-10-11-10V5Z"/>
                </svg>
              </button>}
            </div>
            {row.tools && onTools ? <ToolStack message={m} count={row.tools.length} open={onTools}/> :
            <div className="wk-bubble">
              {m.reply_to && <blockquote>{reply
                ? <MentionText text={reply.text.slice(0,160)} mentions={reply.mentions} names={names}/>
                : '#' + m.reply_to}</blockquote>}
              {records ? <ToolRecord message={m}/> : <>
                {kind !== 'commentary' && kind !== 'message' && kind !== 'image' && <b className="wk-kind">{w(kind)}</b>}
                {kind !== 'stop' && <Markdown text={m.text} mentions={m.mentions} names={names}/>}
              </>}
              {image && <button aria-label={w('圖片')} onClick={() => setPicture(image)}>
                <img loading="lazy" src={image} alt={w('圖片')} onLoad={() => {
                  if (pinned.current && list.current) list.current.scrollTop = list.current.scrollHeight;
                }}/>
              </button>}
              {kind === 'steer' && <div className="wk-tags">
                {w(m.state === 'adopted' ? '已採用' : m.state === 'cancelled' ? '已取消' : m.state === 'read' ? '已讀' : '等待採用')}
                {canClear && m.state === 'stored' && <button onClick={() => void change({
                  action:'clear', task_id:m.task_id, message_id:m.id,
                })}>{w('清除指示')}</button>}
              </div>}
            </div>}
          </article>;
      }}/>
    </div>
    {picture && <Picture src={picture} close={() => setPicture(undefined)}/>}
    {away && <button className="wk-latest" onClick={() => {
      if (list.current) list.current.scrollTop = list.current.scrollHeight;
    }}>↓ {w('最新訊息')}</button>}
  </div>;
}
