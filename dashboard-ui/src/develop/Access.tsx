import {ArrowDown01Icon} from '@hugeicons/core-free-icons';
import {HugeiconsIcon} from '@hugeicons/react';
import {type ReactNode} from 'react';
import {Select, SelectContent, SelectItem, SelectLabel, SelectList, SelectTrigger, SelectValue} from '@ui-sdk/react/select';
import {GlassDialog, GlassDialogClose, GlassDialogContent, GlassDialogFooter, GlassDialogTitle} from '../components/liquid-glass/glass-dialog';
import {c} from '../work/composerWords';
import {w} from '../work/words';
import {d} from './labels';

export function FlatSelect({label,className,options,value,onValueChange,disabled,icon,hint,open,onOpenChange}:{
  open?:boolean;onOpenChange?:(value:boolean)=>void;
  label:string;className:string;options:{value:string;label:string}[];value:string;
  onValueChange:(value:string|null)=>void;disabled?:boolean;icon?:ReactNode;hint?:string;
}) {
  return <Select open={open} onOpenChange={onOpenChange} disabled={disabled} value={value} onValueChange={onValueChange}>
    <div className={className}>
      <SelectLabel className="sr-only">{label}</SelectLabel>
      <SelectTrigger className="dev-flat" title={hint??value}>
        {icon}<span className="truncate"><SelectValue/></span>
        {!icon && <HugeiconsIcon icon={ArrowDown01Icon} size={13} aria-hidden className="shrink-0 opacity-75"/>}
      </SelectTrigger>
    </div>
    <SelectContent className="dev-menu" side="top" sideOffset={6}>
      <SelectList>
        {options.map(o=><SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
      </SelectList>
    </SelectContent>
  </Select>;
}

export function ConfirmFull({cwd,cancel,submit}:{cwd:string;cancel:()=>void;submit:()=>void}) {
  return <GlassDialog alert open onOpenChange={open=>{if(!open)cancel()}}>
    <GlassDialogContent>
      <GlassDialogTitle>{c('允許這個對話完整存取？')}</GlassDialogTitle>
      <code dir="ltr" className="wrap-anywhere">{cwd}</code>
      <p>{d('AI 可執行命令、連網及修改專案外的檔案，執行前不會再詢問。')}</p>
      <GlassDialogFooter>
        <GlassDialogClose>{w('取消')}</GlassDialogClose>
        <GlassDialogClose onClick={submit} variant="solid">{d('允許')}</GlassDialogClose>
      </GlassDialogFooter>
    </GlassDialogContent>
  </GlassDialog>;
}
