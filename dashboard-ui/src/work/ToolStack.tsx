import { useEffect, useState } from 'react';
import type { Msg } from './data';
import { w } from './words';
import './tool-stack.css';

export type HistoryRow = Msg & { tools?: Msg[] };
export type ToolSelection = { id: number; fromTask: boolean; tab: 'task' | 'tools' };

export function toolKind(kind: Msg['kind']) {
  if (kind === 'tool' || kind === 'file' || kind === 'search' || kind === 'mcp') return kind;
}

const failed=(m:Msg)=>/^\[(failed|declined|unconfirmed)\b/.test(m.text);
export function routineStatus(m:Msg) {
  return m.kind==='status' && m.sender_id==='codex' && !m.attachments?.length && !m.image_id &&
    /^(?:Codex: running \((?:project|full|workspace-write|read-only)\)|Codex turn (?:completed|stopped))$/.test(m.text);
}
function Timer({start}:{start:number}){
  const [now,tick]=useState(Date.now);
  useEffect(()=>{const timer=setInterval(()=>tick(Date.now()),1000);return ()=>clearInterval(timer)},[]);
  return <time className="tabular-nums">{Math.max(0,Math.floor((now-start)/1000))}s</time>;
}

// Group the loaded feed before splitting it into virtualized blocks.
export function groupTools(messages: Msg[]) {
  const rows: HistoryRow[] = [];
  for (const m of messages) {
    if (routineStatus(m)) continue;
    if (!toolKind(m.kind)) {
      rows.push(m);
      continue;
    }
    const prev = rows.at(-1);
    if (prev?.tools && !prev.attachments?.length && !m.attachments?.length && !prev.image_id && !m.image_id &&
        !failed(prev) && !failed(m) && m.task_id && prev.task_id === m.task_id &&
        prev.sender_id === m.sender_id && prev.room_id === m.room_id) {
      prev.tools.push(m);
    } else rows.push({ ...m, tools:[m] });
  }
  return rows;
}

type StackProps = {
  tools:Msg[]; open:(msg:Msg)=>void; expanded:Map<string,boolean>; toggle:(id:string,value:boolean)=>void;
};

function Summary({message,count,expanded,toggle}:{
  message:Msg; count?:number; expanded:boolean; toggle:()=>void;
}) {
  const text=message.text.replace(/^\[(?:running|success)(?: · exit 0)?\] /,'');
  return <button type="button" className="wk-tool-stack" aria-expanded={expanded} onClick={toggle}>
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor"
      strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="m6 3 5 5-5 5"/></svg>
    <strong>{count ? w('工具紀錄')+' · '+count : w(toolKind(message.kind) ?? 'tool')}</strong>
    <code>{text.slice(0,160).split('\n',1)[0]}</code>
    {message.phase==='started' && <Timer start={message.created_at}/>}
  </button>;
}

export function ToolStack({tools,open,expanded,toggle}:StackProps) {
  const grouped=tools.length>1;
  const key='group:'+tools[0].id;
  const visible=expanded.get(key) ?? tools.some(m=>expanded.get('item:'+m.id));
  const latest=tools.find(m=>m.phase==='started') ?? tools[tools.length-1];
  return <div className="wk-tool-list">
    {grouped && <Summary message={latest} count={tools.length} expanded={visible} toggle={()=>toggle(key,!visible)}/>}
    {(!grouped || visible) && tools.map(m=>{
      const id='item:'+m.id;
      const show=expanded.get(id) ?? failed(m);
      return <div className="wk-tool-item" key={m.id} data-failed={failed(m)}>
        <div>
          <Summary message={m} expanded={show} toggle={()=>toggle(id,!show)}/>
          <button type="button" className="wk-icon" title={w('詳情')} aria-label={w('詳情')+' · '+m.text.slice(0,80)}
            onClick={()=>open(m)}>↗</button>
        </div>
        {show && <ToolRecord message={m}/>}
      </div>;
    })}
  </div>;
}

export function ToolRecord({ message }: { message: Msg }) {
  return <div className="wk-tool-record">
    <b className="wk-kind">{w(toolKind(message.kind) ?? 'tool')}</b>
    <pre>{message.text}</pre>
    {message.detail && message.detail !== message.text && <pre>{message.detail}</pre>}
  </div>;
}
