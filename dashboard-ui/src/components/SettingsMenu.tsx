import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { useNavigation, type Group } from '@/navigation';
import { t } from '@/i18n';
import { GlassButton } from './liquid-glass';

const query = '(min-width:768px)';
function subscribe(notify:()=>void){
  const media=matchMedia(query);
  media.addEventListener('change',notify);
  return ()=>media.removeEventListener('change',notify);
}
type Item = {id:Group; label:string; note:string};
export function SettingsMenu({groups,selected}:{groups:readonly Item[];selected?:Group}){
  const {openGroup}=useNavigation();
  const desktop=useSyncExternalStore(subscribe,()=>matchMedia(query).matches,()=>true);
  const current=groups.find(item=>item.id===selected);
  const root=useRef<HTMLDivElement>(null);
  const last=useRef(selected);
  useLayoutEffect(()=>{
    const previous=last.current;
    last.current=selected;
    if(!root.current || previous===selected || !matchMedia('(width < 768px)').matches)return;
    const next=root.current.querySelector<HTMLElement>(selected?'h1':'[data-category="'+previous+'"]');
    next?.focus({preventScroll:!!selected});
  },[selected]);
  return <div className="settings-rail" ref={root} data-detail={current?'yes':'no'}>
    <div className="settings-heading">
      {current && <GlassButton material="tinted" pull={false} className="settings-back" onClick={()=>openGroup()}>
        <span aria-hidden>‹</span> {t('設定')}
      </GlassButton>}
      <h1 className="text-2xl font-semibold tracking-tight" tabIndex={-1}>
        <span className="settings-root-title">{t('設定')}</span>
        {current && <span className="settings-child-title">{current.label}</span>}
      </h1>
    </div>
    <nav className="glass-tools" aria-label={t('設定')}>
      {groups.map(({id,label,note})=>
        <GlassButton key={id} data-category={id} material="tinted" pull={false} tempo="quick"
          className={selected===id||!selected&&id==='features'?'rounded-xl settings-current':'rounded-xl'}
          aria-current={(selected??(desktop?'features':undefined))===id?'page':undefined} onClick={()=>openGroup(id)}>
          <span className="setting-title">{label}<span className="setting-note">{note}</span></span>
        </GlassButton>)}
    </nav>
    {current && <p className="settings-summary muted">{current.note}</p>}
  </div>;
}
