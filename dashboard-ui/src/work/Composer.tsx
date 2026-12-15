import { useEffect, useRef, useState } from 'react';
import { GlassButton } from '../components/liquid-glass';
import { toast } from '../components/liquid-glass/glass-toast';
import type { Agent, Change, Draft, Msg, Room, Session } from './data';
import { w } from './words';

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
  const [menu, showMenu] = useState(false);
  const members = agents.filter(a => !a.archived && room.members.includes(a.id));
  const handles = new Map(members.map(a => [a.id, draft.mentions?.[a.id] ??
    (members.some(b => b.id !== a.id && b.name === a.name) ? a.name + '·' + a.id.slice(0,8) : a.name)]));
  const mentions = new Set<string>();
  for (const hit of draft.text.matchAll(/(?:^|\s)@/g)) {
    const start = hit.index + hit[0].length;
    let best = '';
    let recipient = '';
    for (const [id, name] of handles) {
      if (name.length < best.length || !draft.text.startsWith(name, start)) continue;
      if (!/[\s,.!?，。！？、]/.test(draft.text[start + name.length] ?? ' ')) continue;
      recipient = name === best ? '' : id;
      best = name;
    }
    if (recipient) mentions.add(recipient);
  }

  function save(patch: Partial<Draft>) {
    const next = { ...draft, ...patch };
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
  const disabled = sending || reading;
  async function send() {
    if (disabled || (!draft.text.trim() && !draft.image)) return;
    setSending(true);
    const result = await change({ action:'send', room_id:room.id, text:draft.text, image:draft.image,
      mentions:[...mentions], reply_to:draft.reply?.id });
    if (result && session.get(key) === draft) {
      session.delete(key);
      onDraft();
      setDraft({ text:'' });
      showMenu(false);
      if (box.current) onSent();
    }
    setSending(false);
    requestAnimationFrame(() => box.current?.focus());
  }
  return <div className="wk-compose glass-tools">
    {draft.reply && <button className="wk-preview" disabled={disabled} onClick={() => save({ reply:undefined })}>
      <span>{w('回覆')} · {draft.reply.text}</span> ×
    </button>}
    {draft.image && <button className="wk-preview" disabled={disabled} aria-label={w('移除圖片')}
      onClick={() => save({ image:undefined, filename:undefined })}><span>{draft.filename}</span> ×</button>}
    {menu && <div className="wk-mentions">
      {members.map(a => <button key={a.id} disabled={disabled} onClick={() => {
        const name = handles.get(a.id)!;
        const text = draft.text.replace(/(?<!\S)@[^\s@]*$/, '');
        save({ text:text + (text && !/\s$/.test(text) ? ' ' : '') + '@' + name + ' ',
          mentions:{ ...draft.mentions, [a.id]:name } });
        showMenu(false);
        box.current?.focus();
      }}>@{a.name} · {a.platform} · {a.id.slice(0,8)}</button>)}
    </div>}
    {mentions.size > 0 && <div className="wk-tags">{[...mentions].map(id => <span key={id}>@{handles.get(id)}</span>)}</div>}
    <textarea ref={box} rows={2} maxLength={16000} readOnly={disabled} placeholder={w('訊息')} aria-label={w('訊息')}
      onPaste={e => {
        if (e.clipboardData.files.length) { e.preventDefault(); attach(e.clipboardData.files[0]); }
      }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === 'Escape') showMenu(false);
        if (e.key === 'Enter' && !e.shiftKey && !matchMedia('(pointer: coarse)').matches) {
          e.preventDefault();
          void send();
        }
      }}
      value={draft.text} onChange={e => {
        save({ text:e.target.value });
        showMenu(!!members.length && /(?:^|\s)@[^\s@]*$/.test(e.target.value));
      }}/>
    <div className="wk-tools">
      <button className="wk-icon" disabled={disabled || !members.length} aria-expanded={menu}
        aria-label={w('提及')} title={w('提及')} onClick={() => showMenu(!menu)}>@</button>
      <input hidden ref={file} type="file" accept="image/png,image/jpeg,image/webp" onChange={e => {
        attach(e.target.files?.[0]); e.target.value = '';
      }}/>
      <button className="wk-icon" aria-label={w('加入圖片')} title={w('圖片限制')} disabled={disabled} onClick={() => file.current?.click()}>
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="9" cy="9" r="1.5"/><path d="m4 18 5-5 3 3 4-5 5 6"/>
        </svg>
      </button>
      <span className="grow"/>
      <GlassButton {...primary} disabled={disabled || (!draft.text.trim() && !draft.image)} onClick={send}>
        {w('傳送')}
      </GlassButton>
    </div>
  </div>;
}
