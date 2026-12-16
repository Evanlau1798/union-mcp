import { useEffect, useId, useState, type ReactNode } from 'react';
import type { WorkLocation } from '../navigation';
import type { Snapshot, Projects } from '../develop/data';
import { roomName } from '../work/data';
import { request } from '../api';
import { t } from '../i18n';
import { GlassDialog, GlassDialogContent, GlassDialogTitle } from './liquid-glass/glass-dialog';

type Item = { value: string; label: string; icon: ReactNode; where?: WorkLocation };

export function QuickJump({ pages, go, openWork }: { openWork?:(where:WorkLocation)=>void; pages: Item[]; go: (value: string) => void }) {
  const [open, show] = useState(false);
  const [query, search] = useState('');
  const [index, select] = useState(0);
  const id = useId();
  const title = t('快速切換');
  const [extra,setExtra] = useState<Item[]>([]);
  useEffect(()=>{
    if (!open || !openWork) return;
    const controller=new AbortController();
    const {signal}=controller;
    void Promise.all([request<Snapshot>('/api/work',{signal}),request<Projects>('/api/work/projects',{signal})])
      .then(([data,projects])=>{
        if(signal.aborted)return;
        const names=new Map(data.agents.map(a=>[a.id,a.name]));
        setExtra([
          ...data.rooms.filter(r=>!r.archived&&r.kind!=='development').map(r=>({
            label:roomName(r,names),icon:r.kind==='group'?'#':'@',value:r.id,where:{room:r.id}})),
          ...projects.projects.filter(p=>!p.archived).map(p=>({
            label:p.name,icon:'▤',value:p.id,where:{room:'',develop:true,project:p.id}})),
          ...(data.sessions??[]).filter(s=>!s.archived).map(s=>({
            label:s.name,icon:'›_',value:s.id,where:{room:'',develop:true,task:s.task_id}}))
        ]);
      }).catch(()=>{if(!signal.aborted)setExtra([])});
    return ()=>controller.abort();
  },[open,openWork]);
  useEffect(()=>{if(open)document.getElementById(id+index)?.scrollIntoView({block:'nearest'})},[id,index,open]);
  const items = [...pages,...extra].filter(p => (p.label + ' ' + p.value).toLowerCase().includes(query.trim().toLowerCase()));
  function launch() {
    setExtra([]);
    search('');
    select(0);
    show(true);
  }
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
          (event.key !== '/' && event.key.toLowerCase() !== 'k') ||
          document.querySelector('[role="dialog"],[role="alertdialog"],[role="listbox"],[role="menu"]')) return;
      if (event.ctrlKey || event.metaKey) {
        if (event.key.toLowerCase() !== 'k') return;
        event.preventDefault();
        if (!event.repeat) launch();
      } else if (event.key === '/' && event.target instanceof HTMLElement && !event.target.closest('textarea,input,[contenteditable="true"]')) {
        const field = document.querySelector<HTMLInputElement>('[data-current] input[type="search"]');
        if (field?.getClientRects().length && !field.disabled) {
          event.preventDefault();
          field.focus();
          field.select();
        }
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, []);
  function choose(item: Item) {
    show(false);
    if(item.where)openWork?.(item.where);else go(item.value);
  }
  return <>
    <button type="button" onClick={launch} aria-label={title} title={title}
      aria-keyshortcuts="Control+k Meta+k"
      className="hidden xl:flex gap-1.5 items-center rounded-full px-2.5 py-1.5 text-xs font-medium opacity-70 hover:opacity-100 hover:bg-black/5 dark:hover:bg-white/10">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="size-4" aria-hidden="true">
        <circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>
      </svg>
      <kbd>{globalThis.navigator?.platform?.startsWith('Mac') ? '⌘ K' : 'Ctrl K'}</kbd>
    </button>
    <GlassDialog open={open} onOpenChange={show}>
      <GlassDialogContent>
        <GlassDialogTitle>{title}</GlassDialogTitle>
        <input autoFocus role="combobox" aria-label={title} aria-expanded="true" aria-controls={id}
          aria-activedescendant={items.length ? id + index : undefined}
          className="w-full rounded-xl px-3 py-2 bg-black/5 dark:bg-white/10 outline-blue-500"
          value={query} placeholder={t('主導覽')} onChange={e => { search(e.target.value); select(0); }}
          onKeyDown={e => {
            if (!items.length || e.nativeEvent.isComposing) return;
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              select((index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              choose(items[index]);
            }
          }}/>
        <div id={id} role="listbox" aria-label={t('主導覽')} className="grid max-h-[52dvh] overflow-auto">
          {items.map((item, i) => <button key={item.value} id={id + i} type="button" role="option"
            tabIndex={-1} aria-selected={i === index} onClick={() => choose(item)} onPointerMove={() => select(i)}
            className="flex items-center gap-3 rounded-xl px-3 py-2 text-sm [&_svg]:size-4 aria-selected:bg-blue-500 aria-selected:text-white">
            {item.icon}<span className="truncate">{item.label}</span>
          </button>)}
          {!items.length && <div role="status" className="text-sm opacity-70 p-2">{t('找不到頁面')}</div>}
        </div>
      </GlassDialogContent>
    </GlassDialog>
  </>;
}
