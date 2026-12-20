import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createConfirm, GlassDialog, GlassDialogClose, GlassDialogContent, GlassDialogDescription, GlassDialogFooter, GlassDialogTitle } from '../components/liquid-glass/glass-dialog';
import { ChatIcon, LinkLabel, SessionSearch } from './SessionDirectory';
import { c } from './composerWords';
import { sessionLinks, sessionPattern } from './quote';
import { toast } from '../components/liquid-glass/glass-toast';
import { botNames, type Agent, type Draft, type Room } from './data';
import {
  completeMention, Highlight, mentionDirectory, mentionHits, mentionOptions, mentionTrigger, type Position,
} from './mentions';
import { w } from './words';
import { Avatar } from '../work-admin/Avatar';

export function useShare() {
  const [ask]=useState(()=>createConfirm());
  return {
    ask,
    dialog:<GlassDialog alert controller={ask.controller}>
      <GlassDialogContent>
        <GlassDialogTitle>{c('分享對話')}</GlassDialogTitle>
        <GlassDialogDescription>{c('現有及日後加入的成員都能查看連結中的完整對話，包括後續訊息。')}</GlassDialogDescription>
        <GlassDialogFooter>
          <GlassDialogClose>{w('取消')}</GlassDialogClose>
          <GlassDialogClose value="confirm" variant="solid">{c('分享對話')}</GlassDialogClose>
        </GlassDialogFooter>
      </GlassDialogContent>
    </GlassDialog>,
  };
}

function withLinks(text:string,links:string[]){
  return [text,...links.map(id=>'union://session/'+id)].filter(Boolean).join('\n');
}

export function usePicker(draft:Draft,save:(patch:Pick<Draft,'text'|'mentions'|'links'>)=>void,disabled:boolean,
  exclude?:string,room?:Room,agents:Agent[]=[]) {
  const share=useShare();
  const [search,setSearch]=useState<Position>();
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
  const labels = botNames(agents);
  const directory = mentionDirectory(names,members.map(a => a.id),draft.mentions,labels);
  const hits = mentionHits(draft.text,directory);
  const trigger = position && mentionTrigger(draft.text,position,hits);
  const query=trigger?.query.toLowerCase()??'';
  const raw=sessionLinks(draft.text);
  const links=draft.links??[];
  const message=withLinks(draft.text,links);
  const options:(Agent|'session')[]=trigger&&!disabled?mentionOptions(members,directory.handles,query):[];
  if(trigger&&!disabled&&'session'.startsWith(query)){
    if(query)options.unshift('session');
    else options.push('session');
  }
  const selected = active < options.length ? active : 0;
  const menu = !!trigger && !search && !!options.length;

  useLayoutEffect(()=>{
    if(position?.typing && trigger && query==='session' && !disabled && !composing.current){
      setSearch(trigger);
      setPosition(null);
    }
  },[position,draft.text,disabled]);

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
  function attach(ids:string[],start:number,end:number,insert=''){
    const text=draft.text.slice(0,start)+insert+draft.text.slice(end);
    const next=[...new Set([...links,...ids])];
    if(!box.current||withLinks(text,next).length>box.current.maxLength){
      toast.error(w('超過訊息長度'));
      return;
    }
    caret.current=start+insert.length;
    setPosition(null);
    save({text,links:next});
  }
  function close(){
    setSearch(undefined);
    box.current?.focus({preventScroll:true});
  }
  function choose(agent:Agent|'session') {
    if (!trigger || disabled || composing.current) return false;
    setPosition(null);
    if(agent==='session'){
      setSearch(trigger);
      return true;
    }
    const next=completeMention(draft.text,trigger,agent.id,directory);
    if (!next || !box.current || next.text.length > box.current.maxLength) {
      toast.error(w('超過訊息長度'));
      return false;
    }
    caret.current = next.caret;
    save({text:next.text,mentions:next.handle?{...draft.mentions,[agent.id]:next.handle}:draft.mentions});
    return true;
  }

  return {
    box, composing, hits, members, bots:members.map(a=>labels.get(a.id)).join(', '), message,
    paste(e:React.ClipboardEvent<HTMLTextAreaElement>){
      if(disabled||e.clipboardData.files.length||composing.current)return false;
      const value=e.clipboardData.getData('text/plain');
      const ids=sessionLinks(value);
      if(!ids.length)return false;
      e.preventDefault();
      const {selectionStart,selectionEnd}=e.currentTarget;
      attach(ids,selectionStart,selectionEnd,value.replace(sessionPattern,''));
      return true;
    },
    confirm:()=>{
      if(box.current && message.length>box.current.maxLength){
        toast.error(w('超過訊息長度'));
        return false;
      }
      return (!raw.length&&!links.length) || share.ask();
    },
    dismiss:()=>setPosition(null),
    preview:<>
      {search && <SessionSearch exclude={exclude} close={close} choose={id=>{
        if(!disabled)attach([id],search.start,search.end);
        close();
      }}/>}
      {(!!links.length||!!raw.length) && <>
        <div className="chat-chips">
          {[...new Set([...links,...raw])].map(id=><span key={id} className="chat-chip" title={'union://session/'+id}>
            <LinkLabel id={id}/>
            {links.includes(id)&&<button type="button" aria-label={c('移除')+' · '+id.slice(0,8)} disabled={disabled}
              onClick={e=>{
                save({text:draft.text,links:links.filter(x=>x!==id)});
                box.current?.toggleAttribute('data-pointer-focus',e.detail>0);
                box.current?.focus();
              }}>×</button>}
          </span>)}
        </div>
        {share.dialog}
      </>}
      {menu && <div ref={list} id={listId} className="wk-mentions glass-tools" role="listbox"
        aria-label={w('提及')+' / @session'} onMouseDown={e=>e.preventDefault()}>
        {options.map((a,i)=><div key={a==='session'?a:a.id} role="option" id={listId+'-'+i} aria-selected={selected===i}
          onMouseMove={()=>setActive(i)} onClick={()=>choose(a)}>
          {a==='session'?<><ChatIcon/><span>@session</span><small>{w('選擇對話')} ›</small></>
            :<><Avatar agent={a}/><span>@{labels.get(a.id)}</span>{a.platform!==a.name && <small>{a.platform}</small>}</>}
        </div>)}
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
