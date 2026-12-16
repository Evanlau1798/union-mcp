import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createConfirm, GlassDialog, GlassDialogClose, GlassDialogContent, GlassDialogDescription, GlassDialogFooter, GlassDialogTitle } from '../components/liquid-glass/glass-dialog';
import { roomName, useFeed } from './data';
import type { Snapshot } from '../develop/data';
import { c } from './composerWords';
import { sessionLinks } from './quote';
import { toast } from '../components/liquid-glass/glass-toast';
import type { Agent, Draft, Room } from './data';
import {
  completeMention, Highlight, manualTrigger, mentionDirectory, mentionHits, mentionOptions, mentionTrigger, type Position,
} from './mentions';
import { w } from './words';
import { Avatar } from '../work-admin/Avatar';

const ignore=()=>{}; // An inline retry control handles failed catalogs.
const warning='傳送後，目前和未來的成員都能即時查看連結中的對話及後續訊息。';

export function useShare() {
  const [ask]=useState(()=>createConfirm());
  return {
    ask,
    dialog:<GlassDialog alert controller={ask.controller}>
      <GlassDialogContent>
        <GlassDialogTitle>{c('分享對話')}</GlassDialogTitle>
        <GlassDialogDescription>{c(warning)}</GlassDialogDescription>
        <GlassDialogFooter>
          <GlassDialogClose>{w('取消')}</GlassDialogClose>
          <GlassDialogClose value="confirm" variant="solid">{c('分享對話')}</GlassDialogClose>
        </GlassDialogFooter>
      </GlassDialogContent>
    </GlassDialog>,
  };
}

export function usePicker(draft:Draft,save:(patch:Pick<Draft,'text'|'mentions'>)=>void,disabled:boolean,
  exclude?:string,room?:Room,agents:Agent[]=[]) {
  const share=useShare();
  const [version,retry]=useState(0);
  const box=useRef<HTMLTextAreaElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const composing = useRef(false);
  const caret = useRef<number | null>(null);
  const lastPosition = useRef(0);
  const [position, setPosition] = useState<Position | null>(null);
  const [active, setActive] = useState(0);
  const members = agents.filter(a => !a.archived && room?.members.includes(a.id));
  const names = new Map(agents.map(a => [a.id,a.name]));
  names.set('user',w('我'));
  const directory = mentionDirectory(names,members.map(a => a.id),draft.mentions);
  const hits = mentionHits(draft.text,directory);
  const trigger = position && (position.manual ? { ...position, query:'' } : mentionTrigger(draft.text,position,hits));
  const query=trigger?.query.toLowerCase()??'';
  const links=sessionLinks(draft.text);
  const catalog=useFeed((trigger&&!disabled)||links.length?'':null,String(version),ignore,true);
  const data=catalog.data as Snapshot|undefined;
  const allNames=new Map(data?.agents.map(a=>[a.id,a.name]));
  allNames.set('user',w('我'));
  allNames.set('codex',w('本機 AI'));
  const entries=[
    ...(data?.sessions??[]).map(s=>({id:s.id,label:s.name})),
    ...(data?.rooms??[]).filter(r=>r.kind!=='development')
      .map(r=>({id:r.id,label:(r.kind==='dm'?'@':'#')+' '+roomName(r,allNames)})),
  ].filter(s=>s.id!==exclude);
  const options=trigger && !disabled ? [
    ...mentionOptions(members,directory.handles,query),
    ...entries.filter(s=>('session '+s.label).toLowerCase().includes(query)),
  ] : [];
  const selected = active < options.length ? active : 0;
  const menu = !!trigger && !disabled && (!!options.length || !query || query==='session');

  function syncScroll() {
    if (box.current && mirror.current) mirror.current.scrollTop = box.current.scrollTop;
  }
  useLayoutEffect(()=>{
    const input=box.current!;
    function resize() {
      input.style.height='auto';
      input.style.height=input.scrollHeight+'px';
      syncScroll();
    }
    resize();
    const observer=new ResizeObserver(resize);
    observer.observe(input);
    return ()=>observer.disconnect();
  },[draft.text]);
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
  function choose(agent: Agent|{id:string;label:string}) {
    if (!trigger || disabled || composing.current) return false;
    const prefix=draft.text.slice(0,trigger.start);
    const link=prefix+(prefix&&!/\s$/.test(prefix)?' ':'')+'union://session/'+agent.id+' ';
    const next='label' in agent ? {text:link+draft.text.slice(trigger.end),caret:link.length,handle:''}
      : completeMention(draft.text,trigger,agent.id,directory);
    setPosition(null);
    if (!next || !box.current || next.text.length > box.current.maxLength) {
      toast.error(w('超過訊息長度'));
      return false;
    }
    caret.current = next.caret;
    save({text:next.text,mentions:next.handle?{...draft.mentions,[agent.id]:next.handle}:draft.mentions});
    return true;
  }

  return {
    box, composing, hits, members,
    confirm:()=>!links.length || share.ask(),
    dismiss:()=>setPosition(null),
    button:<button type="button" className="wk-icon" disabled={disabled} aria-expanded={menu}
      aria-label={w('提及')+' / @Session'} title={w('提及')+' / @Session'} aria-haspopup="listbox"
      aria-controls={menu ? listId : undefined} onMouseDown={e=>e.preventDefault()} onClick={toggleMenu}>@</button>,
    preview:<>
      {!!links.length && <>
        <div className="chat-chips">
          {links.map(id=><span key={id} className="chat-chip" title={'union://session/'+id}>
            <span className="truncate">@Session · {entries.find(s=>s.id===id)?.label??id}</span>
          </span>)}
        </div>
        <small role="alert" className="block">{c(warning)}</small>
        {share.dialog}
      </>}
      {menu && <div ref={list} id={listId} className="wk-mentions glass-tools" role="listbox"
        aria-label={w('提及')+' / @Session'} onMouseDown={e=>e.preventDefault()}>
        {options.map((a,i)=><div key={a.id} role="option" id={listId+'-'+i} aria-selected={selected===i}
          onMouseMove={()=>setActive(i)} onClick={()=>choose(a)}>
          {'label' in a?<><small>@Session</small><span className="truncate" title={a.id}>{a.label}</span></>
            :<><Avatar agent={a}/><span>@{directory.handles.get(a.id)}</span><small>{a.platform}</small></>}
        </div>)}
        {catalog.failed?<button type="button" onClick={()=>retry(n=>n+1)}>{w('重新載入')}</button>
          :!options.length&&<small>{w(data?'沒有結果':'載入中')}</small>}
      </div>}
    </>,
    mirror:<div className="wk-mirror" aria-hidden="true" ref={mirror}>
      <Highlight text={draft.text} hits={hits}/>{draft.text.endsWith('\n') && '\n'}
    </div>,
    props:{
      ref:box,
      'aria-autocomplete':'list' as const, 'aria-haspopup':'listbox' as const,
      'aria-controls':menu ? listId : undefined, 'aria-activedescendant':menu&&options.length?listId+'-'+selected:undefined,
      onScroll:syncScroll, onBlur:()=>setPosition(null),
      onSelect:(e:React.SyntheticEvent<HTMLTextAreaElement>)=>suggest(e.currentTarget),
      onClick:(e:React.MouseEvent<HTMLTextAreaElement>)=>suggest(e.currentTarget,'click'),
      onCompositionStart:()=>{ composing.current=true;setPosition(null); },
      onCompositionEnd:(e:React.CompositionEvent<HTMLTextAreaElement>)=>{ composing.current=false;suggest(e.currentTarget,'typing'); },
      value:draft.text,
    },
    suggest,
    handled(e:React.KeyboardEvent<HTMLTextAreaElement>) {
      if (composing.current || e.nativeEvent.isComposing || e.keyCode===229) return true;
      if (!menu || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return false;
      if (e.key==='Escape') setPosition(null);
      else if (options.length && (e.key==='ArrowDown'||e.key==='ArrowUp'))
        setActive((selected+(e.key==='ArrowDown'?1:-1)+options.length)%options.length);
      else if ((e.key==='Enter'||e.key==='Tab') && options[selected]) {
        if (!choose(options[selected]) && e.key==='Tab') return false;
      } else if (e.key!=='Enter') return false;
      e.preventDefault();
      return true;
    },
  };
}
