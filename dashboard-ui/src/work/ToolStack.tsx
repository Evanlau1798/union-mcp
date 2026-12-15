import type { Msg } from './data';
import { w } from './words';
import './tool-stack.css';

export type HistoryRow = Msg & { tools?: Msg[] };
export type ToolSelection = { id: number; fromTask: boolean; tab: 'task' | 'tools' };

function toolKind(kind: Msg['kind']) {
  if (kind === 'tool' || kind === 'file' || kind === 'search' || kind === 'mcp') return kind;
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
    if (prev?.tools && m.task_id && prev.task_id === m.task_id &&
        prev.sender_id === m.sender_id && prev.room_id === m.room_id) {
      prev.tools.push(m);
    } else rows.push({ ...m, tools:[m] });
  }
  return rows;
}

export function ToolStack({ message, count, open }: {
  message: Msg; count: number; open: (msg: Msg) => void;
}) {
  return <button type="button" className="wk-tool-stack" onClick={() => open(message)}>
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="m3 7 9-4 9 4-9 4-9-4Zm0 5 9 4 9-4M3 17l9 4 9-4"/>
    </svg>
    <strong>{count > 1 ? w('工具紀錄') + ' · ' + count : w(toolKind(message.kind) ?? 'tool')}</strong>
    <code>{message.text.slice(0,120).split('\n',1)[0]}</code>
    <span aria-hidden="true">›</span>
  </button>;
}

export function ToolRecord({ message }: { message: Msg }) {
  return <div className="wk-tool-record">
    <b className="wk-kind">{w(toolKind(message.kind) ?? 'tool')}</b>
    <pre>{message.text}</pre>
    {message.detail && message.detail !== message.text && <pre>{message.detail}</pre>}
  </div>;
}
