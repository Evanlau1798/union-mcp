import {useState, type ReactNode} from 'react';
import {Select, SelectContent, SelectItem, SelectLabel, SelectList, SelectTrigger, SelectValue} from '@ui-sdk/react/select';
import {GlassDialog, GlassDialogClose, GlassDialogContent, GlassDialogFooter, GlassDialogTitle} from '../components/liquid-glass/glass-dialog';
import {w} from '../work/words';
import {d} from './labels';

export function FlatSelect({label,className,options,value,onValueChange,disabled,icon,hint}:{
  label:string;className:string;options:{value:string;label:string}[];value:string;
  onValueChange:(value:string|null)=>void;disabled?:boolean;icon?:ReactNode;hint?:string;
}) {
  return <Select disabled={disabled} value={value} onValueChange={onValueChange}>
    <div className={className}>
      <SelectLabel className="sr-only">{label}</SelectLabel>
      <SelectTrigger className="dev-flat" title={hint??value}>
        {icon}<span className="truncate"><SelectValue/></span>
      </SelectTrigger>
    </div>
    <SelectContent className="dev-menu" side="top" sideOffset={6}>
      <SelectList>
        {options.map(o=><SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
      </SelectList>
    </SelectContent>
  </Select>;
}

export function ConfirmFull({cwd,busy,cancel,submit}:{
  cwd:string;busy:boolean;cancel:()=>void;submit:(password:string)=>void;
}){
  const [password,setPassword]=useState('');
  return <GlassDialog open onOpenChange={open=>{if(!open&&!busy)cancel()}}>
    <GlassDialogContent>
      <GlassDialogTitle>{d('允許這一輪完整存取？')}</GlassDialogTitle>
      <form className="wk-form dev-projects" onSubmit={e=>{
        e.preventDefault();
        if(password&&!busy){submit(password);setPassword('')}
      }}>
        <code dir="ltr">{cwd}</code>
        <p>{d('AI 可執行命令、連網及修改專案外的檔案，執行前不會再詢問。')}</p>
        <label>{d('本機密碼')}<input required type="password" autoComplete="current-password"
          disabled={busy} value={password} onChange={e=>setPassword(e.target.value)}/></label>
        <GlassDialogFooter>
          <GlassDialogClose disabled={busy} type="button">{w('取消')}</GlassDialogClose>
          <GlassDialogClose disabled={!password||busy} type="submit" variant="solid">{d('允許')}</GlassDialogClose>
        </GlassDialogFooter>
      </form>
    </GlassDialogContent>
  </GlassDialog>;
}
