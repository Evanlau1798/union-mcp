import type { DragEventHandler, ReactNode } from 'react';
import './chat-box.css';

export function ChatBox({header,tools,children,onDragOver,onDrop}:{
  header?:ReactNode; tools:ReactNode; children:ReactNode;
  onDragOver?:DragEventHandler<HTMLDivElement>; onDrop?:DragEventHandler<HTMLDivElement>;
}) {
  return <div className="chat-box" onDragOver={onDragOver} onDrop={onDrop}>
    {header && <div className="chat-context">{header}</div>}
    <div className="wk-compose glass-tools">
      {children}
      <div className="wk-tools">{tools}</div>
    </div>
  </div>;
}

export function SendButton({label,disabled,onClick}:{label:string;disabled?:boolean;onClick:()=>void}) {
  return <button className="chat-send" type="button" disabled={disabled} onClick={onClick} aria-label={label} title={label}>
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 20V4m-7 7 7-7 7 7"/>
    </svg>
  </button>;
}
