import {a} from '../automation/words';
import { HugeiconsIcon as CopyIcon } from '@hugeicons/react';
import { Copy01Icon } from '@hugeicons/core-free-icons';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@ui-sdk/react/menu';
import { GlassDialog, GlassDialogClose, GlassDialogContent, GlassDialogDescription, GlassDialogFooter, GlassDialogTitle } from '../components/liquid-glass/glass-dialog';
import { toast } from '../components/liquid-glass/glass-toast';
import { t } from '../i18n';
import { type Change, type Share } from './data';
import { w } from './words';
import { nav } from './navLabels';

export function DrawerButton({open}:{open:()=>void}) {
  return <button type="button" className="wk-icon wk-drawer-button" aria-label={nav('開啟側欄')} aria-haspopup="dialog" onClick={open}>
    <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <rect x="2.5" y="4" width="19" height="16" rx="3"/><path d="M9 4v16"/>
    </svg>
  </button>;
}

export function RowMenu({name,children}:{name:string;children:ReactNode}) {
  return <Menu>
    <MenuTrigger className="wk-icon wk-more" aria-label={nav('更多操作')+' · '+name} title={nav('更多操作')}>
      <svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
        <circle cx="4" cy="10" r="1.6"/><circle cx="10" cy="10" r="1.6"/><circle cx="16" cy="10" r="1.6"/>
      </svg>
    </MenuTrigger>
    <MenuContent className="wk-actions" align="end" sideOffset={4} collisionPadding={8}>{children}</MenuContent>
  </Menu>;
}

type Target = {id:string;name:string};
export const Navigation = createContext<{schedule?:(id:string)=>(()=>void)|undefined;change:Change;targets:Target[];deleted:(id:string)=>void} | null>(null);
type Chat = Target & {pinned?:boolean;archived:boolean;session?:boolean;locked?:boolean;orphaned?:boolean};
type Panel = '重新命名'|'分享至'|'管理分享'|'複製連結'|'刪除對話';

export function ChatActions({id,name,session,pinned,archived,locked,orphaned}:Chat) {
  const {change,targets,deleted,schedule}=useContext(Navigation)!;
  const arrange=!archived&&!session?schedule?.(id):undefined;
  const [panel,show]=useState<Panel>();
  const [value,setValue]=useState('');
  const [busy,setBusy]=useState(false);
  const [shares,setShares]=useState<Share[]>();
  const link='union://session/'+id;
  const edit=session ? {action:'session_edit',session_id:id} : {action:'edit_room',room_id:id};
  async function save(input:Record<string,unknown>) {
    if(busy)return;
    setBusy(true);
    const result=await change(input);
    setBusy(false);
    if(!result)return;
    if(input.action==='delete_chat')deleted(id);
    if(input.action==='list_shares') {
      const names=new Map(targets.map(t=>[t.id,t.name]));
      setShares(result.shares?.map(s=>({...s,name:names.get(s.target_id)??s.name})));
    }
    else if(input.action==='revoke_share')setShares(prev=>prev?.filter(s=>s.target_id!==input.target_id));
    else show(undefined);
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      toast.success(w('已複製'));
    } catch { show('複製連結'); }
  }
  const choices=panel==='分享至'?targets.filter(target=>target.id!==id):[];
  const selected=choices.find(target=>target.id===value);
  return <>
    <RowMenu name={name}>
      <MenuItem onSelect={()=>{setValue(name);show('重新命名');}}>{nav('重新命名')}</MenuItem>
      <MenuItem disabled={busy} onSelect={()=>void save({...edit,pinned:!pinned})}>{w(pinned?'取消置頂':'置頂對話')}</MenuItem>
      {arrange&&<MenuItem onSelect={arrange}>{a('安排工作')}</MenuItem>}
      <MenuItem onSelect={()=>void copy()}><CopyIcon icon={Copy01Icon} className="mr-2 inline size-4" aria-hidden="true"/>{nav('複製連結')}</MenuItem>
      <MenuItem onSelect={()=>{setValue('');show('分享至');}}>{nav('分享至')}</MenuItem>
      <MenuItem disabled={busy} onSelect={()=>{
        setShares(undefined);
        show('管理分享');
        void save({action:'list_shares',session_id:id});
      }}>{nav('管理分享')}</MenuItem>
      {!orphaned && <MenuItem disabled={busy||locked} onSelect={()=>void save({...edit,archived:!archived})}>
        {w(archived?'取消封存':'封存')}
      </MenuItem>}
      <MenuItem className="wk-delete" disabled={busy||locked} onSelect={()=>show('刪除對話')}>{nav('刪除')}</MenuItem>
    </RowMenu>
    {panel==='刪除對話' ? <GlassDialog alert open onOpenChange={open=>{if(!open&&!busy)show(undefined);}}>
      <GlassDialogContent>
        <GlassDialogTitle>{nav('刪除對話')}</GlassDialogTitle>
        <GlassDialogDescription className="break-words">
          <strong>{name} · {id.slice(0,8)}</strong><br/>{nav('刪除說明')}
        </GlassDialogDescription>
        <GlassDialogFooter>
          <GlassDialogClose disabled={busy}>{w('取消')}</GlassDialogClose>
          <GlassDialogClose variant="destructive" disabled={busy||locked}
            onClick={()=>void save({action:'delete_chat',session_id:id})}>{nav('刪除')}</GlassDialogClose>
        </GlassDialogFooter>
      </GlassDialogContent>
    </GlassDialog> : panel && <GlassDialog open onOpenChange={open=>{if(!open&&!busy)show(undefined);}}>
      <GlassDialogContent>
        <GlassDialogTitle>{nav(panel)}</GlassDialogTitle>
        <form className="wk-form wk-nav-form" onSubmit={e=>{
          e.preventDefault();
          if(panel==='重新命名' && value.trim())void save({...edit,name:value.trim()});
          if(panel==='分享至' && selected)void save({action:'share_chat',session_id:id,target_id:selected.id});
        }}>
          <strong>{name}</strong>
          {panel==='重新命名' && <label>{w('名稱')}
            <input required maxLength={100} disabled={busy} value={value} onChange={e=>setValue(e.target.value)}/>
          </label>}
          {panel==='複製連結' && <label>{t('無法存取剪貼簿，請手動選取複製')}
            <input readOnly dir="ltr" value={link} onFocus={e=>e.target.select()}/>
          </label>}
          {panel==='分享至' && <>
            <p>{nav('分享說明')}</p>
            <fieldset disabled={busy} aria-label={nav('分享至')}>
              {choices.map(target=><label key={target.id}>
                <input type="radio" name="target" checked={selected===target} onChange={()=>setValue(target.id)}/>
                {target.name} · {target.id.slice(0,8)}
              </label>)}
              {!choices.length && <p>{w('沒有結果')}</p>}
            </fieldset>
          </>}
          {panel==='管理分享' && (!shares ? <p role="status">{w(busy?'載入中':'操作失敗')}</p> :
            !shares.length ? <p>{nav('尚未分享')}</p> : <fieldset disabled={busy}>
              {shares.map(s=><div className="wk-tools" key={s.target_id}>
                <span>{s.name} · {s.target_id.slice(0,8)}</span>
                <button type="button" className="wk-link" aria-label={nav('撤銷分享')+' · '+s.name}
                  onClick={()=>void save({action:'revoke_share',session_id:id,target_id:s.target_id})}>{nav('撤銷分享')}</button>
              </div>)}
            </fieldset>)}
          <GlassDialogFooter>
            <GlassDialogClose disabled={busy}>{panel==='重新命名'||panel==='分享至'?w('取消'):nav('關閉')}</GlassDialogClose>
            {panel==='重新命名' && <GlassDialogClose type="submit" variant="solid" disabled={busy||!value.trim()}>{w('儲存')}</GlassDialogClose>}
            {panel==='分享至' && <GlassDialogClose type="submit" variant="solid" disabled={busy||!selected}>{nav('分享')}</GlassDialogClose>}
          </GlassDialogFooter>
        </form>
      </GlassDialogContent>
    </GlassDialog>}
  </>;
}
