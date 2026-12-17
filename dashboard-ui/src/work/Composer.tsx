import { useEffect, useState } from 'react';
import { usePicker } from './SessionPicker';
import { useFiles } from './ComposerFiles';
import { ChatBox, SendButton } from './ChatBox';
import { c } from './composerWords';
import type { Agent, Change, Draft, Msg, Room, Session } from './data';
import { w } from './words';
import { Discussion } from './Discussion';

export const primary = { material: 'tinted', size: 'sm', className: 'chip primary', pull: false } as const;
export const chip = { ...primary, className: 'chip' } as const;

type Props = {
  room: Room; agents: Agent[]; session: Session; change: Change;
  reply?: Msg; resetReply: () => void; onDraft: () => void; onSent: () => void;
};
export function Composer({ room, agents, session, change, reply, resetReply, onDraft, onSent }: Props) {
  const key = 'draft:' + room.id;
  const [draft, setDraft] = useState<Draft>(() => session.get(key) as Draft ?? { text:'' });
  const [sending,setSending]=useState(false);
  const picker=usePicker(draft,save,sending,room.id,room,agents);
  const files=useFiles(draft.files,files=>save({files}),sending,()=>send());
  const ready=!!picker.message.trim() || !!draft.files?.length;

  function save(patch: Partial<Draft>) {
    const next = { ...(session.get(key) as Draft ?? { text:'' }), ...patch };
    const had = session.has(key);
    if (next.text || next.links?.length || next.reply || next.files?.length) session.set(key, next);
    else session.delete(key);
    setDraft(next);
    if (had !== session.has(key)) onDraft();
  }
  useEffect(() => {
    if (!reply) return;
    save({ reply });
    resetReply();
    picker.box.current?.focus();
  }, [reply]);

  const mentions=[...new Set(picker.hits.map(h=>h.id))];
  const participants=agents.filter(a=>room.members.includes(a.id)&&!a.archived&&!a.scope&&a.id!=='codex');
  const pair=mentions.length?mentions:participants.map(a=>a.id);
  const discuss=room.kind==='group'&&pair.length===2&&pair.every(id=>participants.some(a=>a.id===id))
    &&!draft.reply&&!draft.files?.length&&!draft.links?.length&&!/union:\/\/session\//i.test(picker.message);

  async function send(discussion=false) {
    if (sending || picker.composing.current || !ready) return;
    setSending(true);
    try {
      if (!await picker.confirm() || !picker.box.current) return;
      const attachments=await files.upload();
      if (!attachments || session.get(key)!==draft) return;
      const result=await change({action:'send',room_id:room.id,text:picker.message.trim()?picker.message:'',attachments,
        ...(discussion?{discussion:true,mentions:pair}:{mentions}),reply_to:draft.reply?.id});
      if (result && session.get(key)===draft) {
        session.delete(key);
        onDraft();
        setDraft({text:''});
        picker.dismiss();
        if (picker.box.current) onSent();
      }
    } finally {
      setSending(false);
      requestAnimationFrame(()=>picker.box.current?.focus());
    }
  }
  const bots=picker.bots;
  return <ChatBox {...files.drop} tools={<>
    {files.button}
    {discuss && <Discussion room={room.id} bots={pair.map(id=>participants.find(a=>a.id===id)!)}
      disabled={sending||!ready||picker.message.length>2000} start={()=>send(true)}/>}
    <span className="grow"/>
    {bots && <span className="chat-bots" title={bots}>{w('成員')} · {bots}</span>}
    <SendButton label={w('傳送')} disabled={sending||!ready} onClick={()=>send()}/>
  </>}>
    {draft.reply && <button className="wk-preview" disabled={sending} onClick={()=>save({reply:undefined})}>
      <span>{w('回覆')} · {draft.reply.text}</span> ×
    </button>}
    {files.preview}
    {picker.preview}
    <div className="wk-editor">
      {picker.mirror}
      <textarea {...picker.props} rows={1} maxLength={16000} readOnly={sending}
        placeholder={c(bots?'輸入訊息，@ 提及成員或引用對話':'輸入訊息，@ 引用對話')} aria-label={w('訊息')} onPaste={e=>{if(!picker.paste(e))files.onPaste(e)}}
        onKeyDown={e=>{
          if (picker.handled(e)) return;
          if (e.key==='Escape' && !sending && draft.reply) {
            e.preventDefault();
            save({reply:undefined});
          }
          if (e.key==='Enter' && !e.shiftKey && !matchMedia('(pointer: coarse)').matches) {
            e.preventDefault();
            if (!e.repeat) void send();
          }
        }}
        onChange={e=>{
          save({text:e.target.value});
          picker.suggest(e.currentTarget,'typing');
        }}/>
    </div>
  </ChatBox>;
}
