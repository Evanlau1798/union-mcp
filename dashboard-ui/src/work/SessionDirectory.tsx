import {createContext, useContext, useId, useLayoutEffect, useRef, useState} from 'react';
import {GlassDialog, GlassDialogClose, GlassDialogContent, GlassDialogFooter, GlassDialogTitle} from '../components/liquid-glass/glass-dialog';
import {c} from './composerWords';
import {w} from './words';

export type Entry = {id:string;name:string;archived:boolean};
export const SessionDirectory = createContext<ReadonlyMap<string,Entry>>(new Map());

export function ChatIcon(){
  return <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinejoin="round" className="shrink-0">
    <path d="M21 12c0 5-4.2 9-9.5 9a10 10 0 0 1-4.4-1L3 21l1-4a9 9 0 0 1-1.5-5C2.5 7 6.6 3 12 3s9 4 9 9Z"/>
    <path strokeLinecap="round" d="M8 10h8m-8 4h5"/>
  </svg>;
}

export function LinkLabel({id}:{id:string}){
  const entry=useContext(SessionDirectory).get(id);
  return <><ChatIcon/><span className="truncate">{entry?.name||w('工作階段')+' · '+id.slice(0,8)}</span></>;
}

export function SessionSearch({exclude,choose,close}:{exclude?:string;choose:(id:string)=>void;close:()=>void}){
  const directory=useContext(SessionDirectory);
  const [query,search]=useState('');
  const [index,select]=useState(0);
  const list=useRef<HTMLDivElement>(null);
  const listId=useId();
  const filter=query.trim().toLowerCase().replace(/^union:\/\/session\//,'');
  const options=Array.from(directory.values()).filter(e=>e.id!==exclude&&
    (!filter||e.name.toLowerCase().includes(filter)||e.id.startsWith(filter)));
  const current=index<options.length?index:0;
  useLayoutEffect(()=>{
    list.current?.children[current]?.scrollIntoView({block:'nearest'});
  },[current,query]);
  return <GlassDialog open onOpenChange={open=>{if(!open)close()}}>
    <GlassDialogContent>
      <GlassDialogTitle>{w('選擇對話')}</GlassDialogTitle>
      <input autoFocus className="wk-session-search" type="text" autoComplete="off" role="combobox"
        aria-expanded="true" aria-controls={listId} aria-activedescendant={options.length?listId+'-'+current:undefined}
        aria-label={c('搜尋名稱或 ID')} placeholder={c('搜尋名稱或 ID')} value={query}
        onChange={e=>{search(e.target.value);select(0)}}
        onKeyDown={e=>{
          if(e.nativeEvent.isComposing || e.keyCode===229 || !options.length)return;
          if(e.key==='ArrowDown'||e.key==='ArrowUp'){
            e.preventDefault();
            select((current+(e.key==='ArrowDown'?1:-1)+options.length)%options.length);
          }else if(e.key==='Enter'){
            e.preventDefault();
            if(!e.repeat)choose(options[current].id);
          }
        }}/>
      <div ref={list} className="wk-session-results" role="listbox" aria-label={w('工作階段')} id={listId}>
        {options.map((entry,i)=><div key={entry.id} role="option" aria-selected={i===current} id={listId+'-'+i}
          title={entry.name+' · '+entry.id} onMouseDown={e=>e.preventDefault()} onClick={()=>choose(entry.id)}>
          <ChatIcon/><span className="truncate">{entry.name}</span>
          <small>{entry.archived?w('已封存')+' · ':''}{entry.id.slice(0,8)}</small>
        </div>)}
      </div>
      {!options.length&&<p role="status">{w('沒有結果')}</p>}
      <GlassDialogFooter><GlassDialogClose>{w('取消')}</GlassDialogClose></GlassDialogFooter>
    </GlassDialogContent>
  </GlassDialog>;
}
