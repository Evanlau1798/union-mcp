import { useEffect, useState } from 'react';
import type { Msg } from './data';
import { w } from './words';
import './tool-stack.css';

export type HistoryRow = Msg & { tools?: Msg[] };
export type ToolSelection = { id: number; fromTask: boolean; tab: 'task' | 'tools' };

function toolKind(kind: Msg['kind']) {
  if (kind === 'tool' || kind === 'file' || kind === 'search' || kind === 'mcp') return kind;
}

const failed=(m:Msg)=>/^\[(failed|declined|unconfirmed)\b/.test(m.text);
function Timer({start}:{start:number}){
  const [now,tick]=useState(Date.now);
  useEffect(()=>{const timer=setInterval(()=>tick(Date.now()),1000);return ()=>clearInterval(timer)},[]);
  return <time className="tabular-nums">{Math.max(0,Math.floor((now-start)/1000))}s</time>;
}

// Group the loaded feed before splitting it into virtualized blocks.
export function groupTools(messages: Msg[]) {
  const rows: HistoryRow[] = [];
  for (const m of messages) {
    if (!toolKind(m.kind)) {
      rows.push(m);
      continue;
    }
    const prev = rows.at(-1);
    if (prev?.tools && prev.kind===m.kind && !failed(prev) && !failed(m) && m.task_id && prev.task_id === m.task_id &&
        prev.sender_id === m.sender_id && prev.room_id === m.room_id) {
      prev.tools.push(m);
    } else rows.push({ ...m, tools:[m] });
  }
  return rows;
}

export function ToolStack({ message, count, open }: {
  message: Msg; count: number; open: (msg: Msg) => void;
}) {
  return <><button type="button" className="wk-tool-stack" onClick={() => open(message)}>
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="m3 7 9-4 9 4-9 4-9-4Zm0 5 9 4 9-4M3 17l9 4 9-4"/>
    </svg>
    <strong>{count > 1 ? w(toolKind(message.kind) ?? 'tool') + ' · ' + count : w(toolKind(message.kind) ?? 'tool')}</strong>
    <code>{message.text.slice(0,120).split('\n',1)[0]}</code>
    {message.phase==='started' && <Timer start={message.created_at}/>}
    <span aria-hidden="true">›</span>
  </button>{failed(message)&&<div className="wk-bubble"><ToolRecord message={message}/></div>}</>;
}

export function ToolRecord({ message }: { message: Msg }) {
  return <div className="wk-tool-record">
    <b className="wk-kind">{w(toolKind(message.kind) ?? 'tool')}</b>
    <pre>{message.text}</pre>
    {message.detail && message.detail !== message.text && <pre>{message.detail}</pre>}
  </div>;
}
