import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { SessionPicker } from './SessionPicker';
import { ChatBox, SendButton } from './ChatBox';
import { roomName } from './data';
import { toast } from '../components/liquid-glass/glass-toast';
import type { Agent, Change, Draft, Msg, Room, Session } from './data';
import {
  completeMention, Highlight, manualTrigger, mentionDirectory, mentionHits, mentionOptions, mentionTrigger, type Position,
} from './mentions';
import { w } from './words';
import { Avatar } from '../work-admin/Avatar';

export const primary = { material: 'tinted', size: 'sm', className: 'chip primary', pull: false } as const;
export const chip = { ...primary, className: 'chip' } as const;

type Props = {
  room: Room; agents: Agent[]; session: Session; change: Change;
  reply?: Msg; resetReply: () => void; onDraft: () => void; onSent: () => void;
};
export function Composer({ room, agents, session, change, reply, resetReply, onDraft, onSent }: Props) {
  const key = 'draft:' + room.id;
  const [draft, setDraft] = useState<Draft>(() => session.get(key) as Draft ?? { text:'' });
  const box = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const reader = useRef<FileReader | null>(null);
  const [sending, setSending] = useState(false);
  const [reading, setReading] = useState(false);
  const mirror = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const composing = useRef(false);
  const caret = useRef<number | null>(null);
  const lastPosition = useRef(0);
  const [position, setPosition] = useState<Position | null>(null);
  const [active, setActive] = useState(0);
  const members = agents.filter(a => !a.archived && room.members.includes(a.id));
  const names = new Map(agents.map(a => [a.id,a.name]));
  names.set('user',w('我'));
  const directory = mentionDirectory(names,members.map(a => a.id),draft.mentions);
  const hits = mentionHits(draft.text,directory);
  const disabled = sending || reading;
  const trigger = position && (position.manual ? { ...position, query:'' } : mentionTrigger(draft.text,position,hits));
  const options = trigger && !disabled ? mentionOptions(members,directory.handles,trigger.query) : [];
  const selected = active < options.length ? active : 0;
  const menu = options.length > 0;

  function syncScroll() {
    if (box.current && mirror.current) mirror.current.scrollTop = box.current.scrollTop;
  }
  useLayoutEffect(() => {
    if (caret.current !== null && box.current) {
      box.current.focus();
      box.current.setSelectionRange(caret.current,caret.current);
      lastPosition.current = caret.current;
      caret.current = null;
    }
    syncScroll();
  }, [draft]);
  useLayoutEffect(() => {
    list.current?.children[selected]?.scrollIntoView({ block:'nearest' });
  }, [selected,position,menu]);

  const suggest = useCallback((input: HTMLTextAreaElement, event?: 'typing' | 'click') => {
    const { selectionStart:start, selectionEnd:end } = input;
    const current = start === end ? start : -1;
    if (composing.current || input.readOnly || (!event && lastPosition.current === current)) return;
    lastPosition.current = current;
    setPosition(start === end ? { start, end, typing:event === 'typing' } : null);
    setActive(0);
  }, []);
  useEffect(() => {
    const input = box.current!;
    const moved = () => { if (document.activeElement === input) suggest(input); };
    input.addEventListener('selectionchange',moved);
    return () => input.removeEventListener('selectionchange',moved);
  }, [suggest]);
  function toggleMenu() {
    const input = box.current;
    if (!input || composing.current) return;
    input.focus();
    const range = { start:input.selectionStart, end:input.selectionEnd, typing:position?.typing };
    setPosition(menu ? null : manualTrigger(input.value,range,hits));
    setActive(0);
  }
  function choose(agent: Agent) {
    if (!trigger || disabled || composing.current) return false;
    const next = completeMention(draft.text,trigger,agent.id,directory);
    setPosition(null);
    if (!next || !box.current || next.text.length > box.current.maxLength) return false;
    caret.current = next.caret;
    save({ text:next.text, mentions:{ ...draft.mentions, [agent.id]:next.handle } });
    return true;
  }

  function save(patch: Partial<Draft>) {
    const next = { ...(session.get(key) as Draft ?? { text:'' }), ...patch };
    const had = session.has(key);
    if (next.text || next.reply || next.image) session.set(key, next);
    else session.delete(key);
    setDraft(next);
    if (had !== session.has(key)) onDraft();
  }
  useEffect(() => () => reader.current?.abort(), []);
  useEffect(() => {
    if (!reply) return;
    save({ reply });
    resetReply();
    box.current?.focus();
  }, [reply]);

  function attach(image?: File) {
    if (!image || sending || reading) return;
    if (!/^image\/(png|jpeg|webp)$/.test(image.type) || !image.size || image.size > 2097152) {
      toast.error(w('圖片限制'));
      return;
    }
    const input = reader.current = new FileReader();
    setReading(true);
    input.onload = () => {
      save({ image:String(input.result), filename:image.name });
      setReading(false);
    };
    input.onerror = () => { toast.error(w('操作失敗')); setReading(false); };
    input.readAsDataURL(image);
  }
  async function send() {
    if (disabled || composing.current || (!draft.text.trim() && !draft.image)) return;
    setSending(true);
    const result = await change({ action:'send', room_id:room.id, text:draft.text, image:draft.image,
      mentions:[...new Set(hits.map(h => h.id))], reply_to:draft.reply?.id });
    if (result && session.get(key) === draft) {
      session.delete(key);
      onDraft();
      setDraft({ text:'' });
      setPosition(null);
      if (box.current) onSent();
    }
    setSending(false);
    requestAnimationFrame(() => box.current?.focus());
  }
  const bots = members.map(a => a.name).join(', ');
  return <ChatBox header={<strong className="truncate">{room.kind === 'dm' ? '@' : '#'} {roomName(room,names)}</strong>}
    tools={<>
      <button className="wk-icon" disabled={disabled || !members.length} aria-expanded={menu}
        aria-label={w('提及')} title={w('提及')} aria-haspopup="listbox" aria-controls={menu ? listId : undefined}
        onMouseDown={e => e.preventDefault()} onClick={toggleMenu}>@</button>
      <input hidden ref={file} type="file" accept="image/png,image/jpeg,image/webp" onChange={e => {
        attach(e.target.files?.[0]); e.target.value = '';
      }}/>
      <button className="wk-icon" aria-label={w('加入圖片')} title={w('圖片限制')} disabled={disabled} onClick={() => file.current?.click()}>
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="9" cy="9" r="1.5"/><path d="m4 18 5-5 3 3 4-5 5 6"/>
        </svg>
      </button>
      <SessionPicker exclude={room.id} disabled={disabled} remaining={16000-draft.text.length}
        onInsert={text=>save({text:draft.text+text})}/>
      <span className="grow"/>
      <span className="chat-bots" title={bots}>Bots{bots && ' · ' + bots}</span>
      <SendButton label={w('傳送')} disabled={disabled || (!draft.text.trim() && !draft.image)} onClick={send}/>
    </>}
    onDragOver={e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
    onDrop={e => {
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      attach(e.dataTransfer.files[0]);
    }}>
    {draft.reply && <button className="wk-preview" disabled={disabled} onClick={() => save({ reply:undefined })}>
      <span>{w('回覆')} · {draft.reply.text}</span> ×
    </button>}
    {draft.image && <button className="wk-preview" disabled={disabled} aria-label={w('移除圖片')}
      onClick={() => save({ image:undefined, filename:undefined })}><span>{draft.filename}</span> ×</button>}
    {menu && <div ref={list} id={listId} className="wk-mentions glass-tools" role="listbox"
      aria-label={w('提及')} onMouseDown={e => e.preventDefault()}>
      {options.map((a,i) => <div key={a.id} role="option" id={listId+'-'+i} aria-selected={selected === i}
        onMouseMove={() => setActive(i)} onClick={() => choose(a)}>
        <Avatar agent={a}/><span>@{directory.handles.get(a.id)}</span><small>{a.platform}</small>
      </div>)}
    </div>}
    <div className="wk-editor">
      <div className="wk-mirror" aria-hidden="true" ref={mirror}>
        <Highlight text={draft.text} hits={hits}/>{draft.text.endsWith('\n') && '\n'}
      </div>
      <textarea ref={box} rows={2} maxLength={16000} readOnly={disabled} placeholder={w('訊息')} aria-label={w('訊息')}
        aria-autocomplete="list" aria-haspopup="listbox" aria-controls={menu ? listId : undefined}
        aria-activedescendant={menu ? listId+'-'+selected : undefined}
        onScroll={syncScroll} onBlur={() => setPosition(null)}
        onSelect={e => suggest(e.currentTarget)} onClick={e => suggest(e.currentTarget,'click')}
        onCompositionStart={() => { composing.current = true; setPosition(null); }}
        onCompositionEnd={e => { composing.current = false; suggest(e.currentTarget,'typing'); }}
        onPaste={e => {
          if (e.clipboardData.files.length) { e.preventDefault(); attach(e.clipboardData.files[0]); }
        }}
        onKeyDown={e => {
          if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (menu && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
            if (e.key === 'Escape') {
              e.preventDefault();
              setPosition(null);
              return;
            }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((selected + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
              return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
              if (choose(options[selected]) || e.key === 'Enter') e.preventDefault();
              return;
            }
          }
          if (e.key === 'Escape' && !disabled && draft.reply) {
            e.preventDefault();
            save({ reply:undefined });
          }
          if (e.key === 'Enter' && !e.shiftKey && !matchMedia('(pointer: coarse)').matches) {
            e.preventDefault();
            if (!e.repeat) void send();
          }
        }}
        value={draft.text} onChange={e => {
          save({ text:e.target.value });
          suggest(e.currentTarget,'typing');
        }}/>
    </div>
  </ChatBox>;
}
