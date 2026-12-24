import { CopyButton } from '@/components/CopyButton';
import { memo, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { t, useLanguage } from '../i18n';
import { MenuItem } from '@ui-sdk/react/menu';
import { AlarmClockIcon, Copy01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { RowMenu } from './Navigation';
import { toast } from '../components/liquid-glass/glass-toast';
import { conversationRows, Receipts, TaskCard, type ConversationRow } from './Conversation';
import { DeliveryDetails, DeliveryIssue } from './Delivery';
import { Avatar, UserAvatar } from '../work-admin/Avatar';
import type { Agent, Change, Feed, Msg, Session } from './data';
import { MentionText } from './mentions';
import { sessionPattern } from './quote';
import { SessionLink } from './SessionLink';
import { TimelineAttachment } from './TimelineAttachment';
import { groupTools, ToolRecord, ToolStack } from './ToolStack';
import { w, visibleText } from './words';
import { History, Picture } from './History';
import { Formula, Mermaid } from './RichBlocks';

type Prose = { text: string; mentions: string[]; names: Map<string,string>; originals: Map<string,string> };
async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(w('已複製'));
  } catch { toast.error(t('無法存取剪貼簿，請手動選取複製')); }
}
function inline(text: string, { mentions, names, originals, allowFormula }: Prose & {allowFormula:()=>boolean}) {
  const plain = (value: string, key: number) => mentions.length && value.includes('@')
    ? <MentionText key={key} text={value} mentions={mentions} names={names} originals={originals}/> : value;
  function prose(value:string,key:number) {
    const parts:ReactNode[]=[];
    let start=0;
    for (const match of value.matchAll(sessionPattern)) {
      const id=match[1].toLowerCase();
      parts.push(plain(value.slice(start,match.index),start),<SessionLink names={names} key={id+':'+match.index} id={id}/>);
      start=match.index+match[0].length;
    }
    return start ? [...parts,plain(value.slice(start),start)] : plain(value,key);
  }
  const tokens = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|(?<!!)\[[^\]\n]{1,256}\]\((?:https?|union):\/\/[^\s)]+\)|(?<!\\)\\\(.{1,2048}?\\\)|(?<![\\$])\$(?![\s$])(?:\\[^\n]|[^$\\\n])+(?<!\s)\$(?![\d$]))/gi;
  return text.split(tokens).map((s,i) => {
    if (!(i % 2)) return prose(s,i);
    if (s.startsWith('`')) return <code key={i}>{s.slice(1,-1)}</code>;
    if (s.startsWith('**')) return <strong key={i}>{prose(s.slice(2,-2),i)}</strong>;
    if (s.startsWith('*')) return <em key={i}>{prose(s.slice(1,-1),i)}</em>;
    if (s.startsWith('$') || s.startsWith('\\(')) {
      if (!allowFormula()) return s;
      const n = s.startsWith('$') ? 1 : 2;
      return <Formula key={i} tex={s.slice(n,-n)}>{prose(s,i)}</Formula>;
    }
    const end = s.indexOf('](');
    const href = s.slice(end+2,-1);
    if (/^union:/i.test(href)) {
      const [match]=href.matchAll(sessionPattern);
      return match?.[0]===href ? <span key={href+':'+i}>{plain(s.slice(1,end),i)} <SessionLink names={names} id={match[1].toLowerCase()}/></span> : s;
    }
    if (!URL.canParse(href)) return plain(s,i);
    const url = new URL(href);
    if (url.username || url.password) return plain(s,i);
    return <a key={i} href={href} rel="noopener noreferrer" target="_blank">{plain(s.slice(1,end),i)}</a>;
  });
}

function snippet(value:string,language:string) {
  if(!/^(?:js|tsx?|jsx|typescript|javascript|python|py|json|go|rust|rs|java|css|cpp|c|cs)$/i.test(language.trim()))return value;
  const tokens=/("[^"\n]*"|'[^'\n]*'|\b(?:const|let|var|class|def|return|async|await|function|import|export|from|if|else|for|while|public|private|fn|true|false|null|None|\d+)\b)/g;
  return value.split(tokens).map((t,i)=>i%2===0?t:
    <span key={i} className={/^["']/.test(t)?'text-emerald-700 dark:text-emerald-300':
      /^\d/.test(t)?'text-orange-700 dark:text-orange-300':'text-violet-700 dark:text-violet-300'}>{t}</span>);
}

function cells(line: string) {
  const row = line.trim();
  const values: string[] = [];
  let start = 0;
  for (const part of row.matchAll(/`[^`]+`|\\[\\|]|\|/g)) {
    if (part[0] !== '|') continue;
    if (part.index) values.push(row.slice(start,part.index));
    start = part.index + 1;
  }
  if (start < row.length) values.push(row.slice(start));
  return values.map(s => s.trim().replaceAll('\\|','|'));
}

function tableAt(input: string[], i: number) {
  if (!input[i].includes('|') || !input[i+1]?.includes('-')) return;
  const rule = cells(input[i+1]);
  if (!rule.length || rule.length > 64 || !rule.every(s => /^:?-+:?$/.test(s))) return;
  const header = cells(input[i]);
  if (header.length !== rule.length) return;
  const align = rule.map(s => s.endsWith(':') ? s.startsWith(':') ? 'center' : 'right' : 'left');
  const rows = [];
  let end = i+1;
  while (input[end+1]?.includes('|') && !input[end+1].startsWith('```')) {
    const row = cells(input[end+1]);
    if (row.length > header.length || (rows.length+1)*header.length > 2048) break;
    rows.push(row);
    end++;
  }
  return { header, align, rows, end };
}

// Only HTTP(S) becomes an external link. Session references open an in-app preview.
const Markdown = /* @__PURE__ */ memo(function Markdown(inputProps: Prose) {
  useLanguage();
  // Share the per-message limit across tables, inline math, and display blocks.
  let remaining = 32;
  const props = {...inputProps, allowFormula:() => remaining-- > 0};
  const blocks: ReactNode[] = [];
  let lines: string[] = [];
  let code = false;
  let language = '';
  let list = '';
  function flush(closed = false) {
    if (!lines.length) return;
    const value = lines.join('\n');
    const Tag = list === 'ol' ? 'ol' : 'ul';
    const key = blocks.length;
    if (code) {
      const source = <div key={key} className="wk-snippet">
        <div><span>{language}</span><CopyButton compact value={value} label={w('複製程式碼')}/></div>
        <pre><code>{snippet(value,language)}</code></pre>
      </div>;
      const type = closed ? language.trim().toLowerCase() : '';
      if (type === 'mermaid' && value.length <= 6000) {
        blocks.push(<Mermaid key={key} source={value}>{source}</Mermaid>);
      } else if ((type === 'math' || type === 'latex' || type === 'tex') && props.allowFormula()) {
        blocks.push(<Formula key={key} tex={value} display fenced>{source}</Formula>);
      } else blocks.push(source);
    } else blocks.push(list ? <Tag key={key}>{lines.map((s,i) => <li key={i}>{inline(s,props)}</li>)}</Tag> :
      <p key={key}>{inline(value,props)}</p>);
    lines = [];
    list = '';
  }
  const input = props.text.split(/\r?\n/);
  for (let i = 0; i < input.length; i++) {
    const line = input[i];
    if (line.startsWith('```')) { flush(code); code = !code; language = line.slice(3,35); continue; }
    if (code) { lines.push(line); continue; }
    const table = tableAt(input,i);
    const trimmed = line.trim();
    const close = trimmed.startsWith('$$') ? '$$' : trimmed.startsWith('\\[') ? '\\]' : '';
    if (table) {
      flush();
      const { header, align, rows, end } = table;
      blocks.push(<div className="wk-table" key={blocks.length} tabIndex={0}>
        <table>
          <thead><tr>{header.map((s,j) => <th key={j} scope="col" style={{textAlign:align[j]}}>{inline(s,props)}</th>)}</tr></thead>
          <tbody>{rows.map((row,k) => <tr key={k}>{header.map((_,j) =>
            <td key={j} style={{textAlign:align[j]}}>{inline(row[j] ?? '',props)}</td>)}</tr>)}</tbody>
        </table>
      </div>);
      i = end;
    } else if (close && (trimmed.length === 2 || trimmed.endsWith(close))) {
      let end = i;
      if (trimmed.length === 2) {
        while (end+1 < input.length && end-i < 80 && !input[end+1].startsWith('```')) {
          if (input[++end].trim() === close) break;
        }
        if (end === i || input[end].trim() !== close) { lines.push(line); continue; }
      }
      flush();
      const raw = input.slice(i,end+1).join('\n');
      blocks.push(props.allowFormula() ? <Formula key={blocks.length} tex={raw.trim().slice(2,-2)} display>{raw}</Formula> : raw);
      i = end;
    } else if (/^#{1,6} /.test(line)) { flush(); blocks.push(<h3 key={blocks.length}>{inline(line.replace(/^#+ /,''),props)}</h3>); }
    else if (/^> /.test(line)) { flush(); blocks.push(<blockquote key={blocks.length}>{inline(line.slice(2),props)}</blockquote>); }
    else if (!line) flush();
    else {
      const prefix = /^(?:([-*+])|\d+\.) /.exec(line);
      const kind = prefix ? prefix[1] ? 'ul' : 'ol' : '';
      if (kind !== list) flush();
      list = kind;
      lines.push(line.slice(prefix?.[0].length ?? 0));
    }
  }
  flush();
  const content = <div className="wk-markdown">{blocks}</div>;
  return props.text.length > 2400 ? <details><summary>{w('展開全文')} · {props.text.length}</summary>{content}</details> : content;
});

export function Earlier({feed}: {feed: Feed}) {
  return feed.more ? <button className="wk-link" disabled={feed.paging} onClick={feed.earlier}>
    {feed.paging ? w('載入中') : w('更早的訊息')}
  </button> : null;
}

type Props = {
  automation?:(id:string)=>void;
  follow?: Ref<() => void>;
  session?: Session; develop?: (taskId:string) => void; latest?: () => void; newer?: boolean;
  feed: Feed; names: Map<string,string>; change: Change; target?: number; unread?: number;
  agents: Agent[]; onReply?: (msg: Msg) => void; canClear?: boolean;
} & ({ onTools: (msg: Msg) => void; records?: never } | { records: Msg[]; onTools?: never });
export function Messages({ automation,feed, names, agents, change, target, unread, onReply, onTools, records, canClear, develop, session, latest, newer, follow }: Props) {
  const { resolved } = useLanguage();
  const originals = useMemo(() => new Map(agents.map(a => [a.id,a.name])),[agents]);
  const list = useRef<HTMLDivElement>(null);
  const pinned = useRef(!records);
  const [away, setAway] = useState(false);
  const [picture, setPicture] = useState<string>();
  const [delivery, showDelivery] = useState<number>();
  const jumped = useRef<number | undefined>(undefined);
  const through = useRef(0);
  const rows = records ?? feed.data?.messages;
  const [quoteId, jump] = useState<number>();
  const [boundary, setBoundary] = useState<number>();
  const me = feed.data?.me;
  const firstUnread = unread && rows ? rows.filter(m => m.sender_id !== me).at(-unread)?.id : undefined;
  useLayoutEffect(() => {
    if (!boundary && firstUnread) setBoundary(firstUnread);
  },[firstUnread,boundary]);
  const history = useMemo<ConversationRow[]>(() => develop ?
    conversationRows(rows ?? [],feed.data?.tasks ?? [],target,boundary ?? firstUnread,resolved) :
    records ?? groupTools(rows ?? []), [records,rows,!!develop,feed.data?.tasks,target,boundary,firstUnread,resolved]);
  // Keep the existing card or stack mounted when a reply points to one of its events.
  const original = quoteId ? rows?.find(m => m.id === quoteId) : undefined;
  const destination = original && (history.find(row => row.id === quoteId || row.tools?.some(t => t.id === quoteId))
    ?? history.find(row => row.card?.id === original.task_id));
  const last = rows?.at(-1);
  const room = feed.data?.rooms.find(r => r.id === last?.room_id);
  const selected = delivery && rows?.find(m => m.id === delivery && m.room_id === room?.id);
  const positionKey = !target && !records && session && last
    ? (develop ? 'scroll:'+last.room_id : 'scroll:task:'+last.task_id) : undefined;
  const restored = useRef(false);
  const anchor = positionKey && !restored.current
    ? session?.get(positionKey) as {id:number; offset:number; last:number; expanded?:Map<string,boolean>} | undefined : undefined;
  const [expanded,setExpanded] = useState(()=>new Map<string,boolean>());
  const toggling = useRef(false);
  function toggle(id:string,value:boolean) {
    // Expanding a long output should keep the clicked line in view, even at the live edge.
    pinned.current=false;
    toggling.current=true;
    setExpanded(previous=>new Map(previous).set(id,value));
  }
  const [seen,setSeen] = useState(0);
  const hit = rows?.find(m => m.id === target);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el || !rows) return;
    if (!restored.current && positionKey && el.clientHeight) {
      if (anchor?.expanded && expanded!==anchor.expanded) {
        setExpanded(anchor.expanded);
        return;
      }
      restored.current = true;
      const item = anchor && el.querySelector<HTMLElement>(`[data-message="${anchor.id}"]`);
      if (anchor && item) {
        el.scrollTop += item.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.offset;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 36;
        setSeen(anchor.last);
        setAway(!pinned.current);
        return;
      }
    }
    if (hit && jumped.current !== hit.id) {
      jumped.current = hit.id;
      el.querySelector(`[data-message="${hit.id}"]`)?.scrollIntoView({ block:records ? 'start' : 'center' });
      pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 36;
    } else if (pinned.current && el.clientHeight) el.scrollTop = el.scrollHeight;
  }, [hit, rows, records, positionKey, anchor, expanded]);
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

  function remember(el:HTMLDivElement) {
    if (!el.clientHeight) return;
    pinned.current = el.scrollHeight - el.clientHeight - el.scrollTop < 36;
    if (positionKey) {
      if (pinned.current) session?.delete(positionKey);
      else {
        const top = el.getBoundingClientRect().top;
        for (const item of el.querySelectorAll<HTMLElement>('[data-message]')) {
          const rect = item.getBoundingClientRect();
          if (rect.bottom <= top) continue;
          session?.set(positionKey,{ id:Number(item.dataset.message), offset:rect.top-top, last:away && seen ? seen : last?.id, expanded });
          break;
        }
      }
    }
    if (!away && !pinned.current) setSeen(last?.id ?? 0);
    setAway(!pinned.current);
  }
  useLayoutEffect(()=>{
    if (toggling.current && list.current) remember(list.current);
    toggling.current=false;
  },[expanded]);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el || !quoteId || !rows) return;
    const item = destination && el.querySelector<HTMLElement>(`[data-message="${destination.id}"]`);
    if (item) {
      const rect = item.getBoundingClientRect();
      el.scrollTop += rect.top - el.getBoundingClientRect().top - Math.max(0,(el.clientHeight-rect.height)/2);
      item.focus({ preventScroll:true });
      item.querySelector('.wk-content')?.animate([
        { backgroundColor:'color-mix(in srgb, var(--accent) 25%, transparent)', boxShadow:'0 0 0 3px var(--accent)' },
        { backgroundColor:'transparent', boxShadow:'0 0 0 3px transparent' },
      ],1000);
      remember(el);
      jump(undefined);
    } else if (feed.more && rows[0]?.id > quoteId) {
      if (!feed.paging) void feed.earlier().then(ok => {
        if (ok === false) jump(id => id === quoteId ? undefined : id);
      });
    } else {
      toast.error(w('找不到原訊息'));
      jump(undefined);
    }
  },[quoteId,destination,rows,feed.paging,feed.more]);
  function toEnd() {
    jump(undefined);
    pinned.current = true;
    setAway(false);
    if (positionKey) session?.delete(positionKey);
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }
  // Only a successful send from this composer follows the conversation.
  // An incoming message (including one from another device) leaves history in place.
  useImperativeHandle(follow, () => toEnd);
  if (!rows) return <div className="wk-log">
    <p role="status" className="wk-empty">{w(feed.failed ? '操作失敗' : '載入中')}</p>
  </div>;
  const map = new Map(rows.map(m => [m.id, m]));
  const fresh = newer || !!(seen && last && last.id > seen);
  const date = new Intl.DateTimeFormat(resolved, { ...(develop ? {} : {month:'short',day:'numeric'}), hour:'2-digit', minute:'2-digit' });
  return <div className={develop?'wk-log':'wk-log wk-timeline'}>
    <div className="wk-scroll" tabIndex={0} aria-label={w(records ? '工具紀錄' : '訊息')} ref={list} onScroll={e=>remember(e.currentTarget)}>
      {!records && <Earlier feed={feed}/>}
      {!history.length && <p className="wk-empty">{w('尚無訊息')}</p>}
      <History rows={history} target={destination?.id ?? target ?? anchor?.id} render={(row:ConversationRow) => {
          const m = row.tools?.find(t => t.id === target) ?? row;
          const own = m.sender_id === feed.data?.me;
          const image = m.image_id && '/api/work/images/' + encodeURIComponent(m.image_id);
          const placeholder = (image && m.text==='📷') || (m.attachments?.length && m.text==='📎');
          const canCopy = row.tools ? row.tools.some(tool=>tool.text.trim()) : !placeholder && !!m.text.trim();
          const kind = m.kind;
          const chat = kind === 'message' && room && room.kind !== 'development' && room.id === m.room_id && !records;
          const reply = m.reply_to && map.get(m.reply_to);
          const quote = reply ? <MentionText text={reply.text.slice(0,160)} mentions={reply.mentions} names={names} originals={originals}/> : '#' + m.reply_to;
          return <div key={row.id} className="wk-entry" data-continued={row.continued}>
            {row.divider && <div className="wk-divider">{row.divider}</div>}
            {row.unread && <div className="wk-divider wk-unread">{w('未讀')}</div>}
            <article data-message={m.id} data-own={own} data-hit={m.id === target} tabIndex={-1}>
            {(develop || onReply) && <div className="wk-byline">
              {!row.continued && (own ? <UserAvatar/> : m.sender_id==='automation'
                ? <span aria-hidden="true" className="wk-avatar grid size-10 shrink-0 place-items-center rounded-full bg-(--wash) text-(--accent)"><HugeiconsIcon icon={AlarmClockIcon} size={18}/></span>
                : <Avatar agent={agents.find(a => a.id === m.sender_id)}/>)}
              <strong className={row.continued ? 'sr-only' : ''}>{names.get(m.sender_id) ?? m.sender_id}</strong>
              {m.automation&&automation&&<button className="wk-link max-w-full truncate" onClick={()=>automation(m.automation!.rule_id)}>{m.automation.title}</button>}
              <time dateTime={new Date(m.created_at).toISOString()}>{date.format(m.created_at)}</time>
            </div>}
            <div className="wk-content">
            {row.card && develop ? <TaskCard task={row.card} names={names} summary={row.summary} develop={develop}/> :
            row.tools && onTools ? <ToolStack tools={row.tools} open={onTools} expanded={expanded} toggle={toggle}/> :
            (m.text || m.reply_to || kind!=='message' && kind!=='image') && <div className="wk-bubble">
              {m.reply_to && <blockquote><button type="button" className="wk-quote" aria-label={w('前往原訊息')}
                onClick={() => jump(m.reply_to!)}>{quote}</button></blockquote>}
              {records ? <ToolRecord message={m}/> : <>
                {kind !== 'commentary' && kind !== 'message' && kind !== 'image' &&
                  (develop || (kind!=='result' && !(own && kind==='plan'))) && <b className="wk-kind">{w(kind)}</b>}
                {kind !== 'stop' && <Markdown text={visibleText(m.text)} mentions={m.mentions} names={names} originals={originals}/>}
              </>}
              {kind === 'steer' && <div className="wk-tags">
                {w(m.state === 'adopted' ? '已採用' : m.state === 'cancelled' ? '已取消' : m.state === 'read' ? '已讀' : '等待採用')}
                {canClear && m.state === 'stored' && <button onClick={() => void change({
                  action:'clear', task_id:m.task_id, message_id:m.id,
                })}>{w('清除指示')}</button>}
              </div>}
            </div>}
            {image && <button className="wk-photo" aria-label={w('圖片')} onClick={() => setPicture(image)}>
              <img loading="lazy" src={image} alt={w('圖片')}/>
            </button>}
            {m.attachments?.map(file=><TimelineAttachment key={file.id} file={file} preview={setPicture}/>)}
            {(canCopy || onReply || chat) && <div className="wk-message-actions">
            <RowMenu name={(names.get(m.sender_id) ?? m.sender_id)+' · #'+m.id}>
              {canCopy && <MenuItem onSelect={() => void copy(row.tools ? row.tools.map(tool=>tool.text).join('\n') : visibleText(m.text))}>
                <HugeiconsIcon icon={Copy01Icon} aria-hidden="true" className="mr-2 inline size-4"/>{w('複製訊息')}
              </MenuItem>}
              {onReply && <MenuItem onSelect={() => onReply(m)}>{w('回覆')}</MenuItem>}
              {chat && <MenuItem onSelect={() => showDelivery(m.id)}>{w('交付詳情')}</MenuItem>}
            </RowMenu></div>}
            </div>
            {(develop || chat) && (m.discussion || !!m.receipts?.length) && <div className="flex max-w-full items-start">
              {chat && <DeliveryIssue message={m} open={() => showDelivery(m.id)}/>}
              <Receipts receipts={m.receipts ?? []} discussion={m.discussion} group={room?.kind === 'group'} names={names}
                open={chat ? () => showDelivery(m.id) : undefined}/>
            </div>}
          </article></div>;
      }}/>
    </div>
    {selected && room && <DeliveryDetails key={selected.id} message={selected} room={room} names={names} agents={agents}
      close={() => showDelivery(undefined)}/>}
    {picture && <Picture src={picture} close={() => setPicture(undefined)}/>}
    {(away || latest) && <button type="button" className="wk-latest" data-new={fresh}
      title={w('最新訊息')} aria-label={w(fresh ? '新訊息' : '最新訊息')} onClick={() => {
        if (latest) return latest();
        toEnd();
        list.current?.focus({ preventScroll:true });
      }}>
      <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 4v16m-7-7 7 7 7-7"/></svg>
      {fresh && w('新訊息')}
    </button>}
  </div>;
}
