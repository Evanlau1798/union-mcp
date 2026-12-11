import {useState} from 'react';
import type {ChannelView} from '@/types';
import {GlassInput} from './liquid-glass/glass-input';
import {GlassButton} from './liquid-glass';

export function ChannelName({channel,onRename}:{channel:ChannelView;onRename:(id:string,patch:Record<string,unknown>,password:string)=>Promise<void>}){
 const [editing,setEditing]=useState(false),[name,setName]=useState(channel.name),[password,setPassword]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const cancel=()=>{setEditing(false);setPassword('');setError('');setName(channel.name);};
 if(!editing)return <span className="inline-flex min-w-0 items-center gap-1.5"><span className="min-w-0 break-words text-sm font-medium" title={channel.name}>{channel.name}</span>{!channel.managed&&<button type="button" aria-label={`重新命名${channel.name}`} title="重新命名" className="grid size-9 shrink-0 place-items-center rounded-lg text-[#86868B] hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-[#007AFF] dark:hover:bg-white/10" onClick={()=>{setName(channel.name);setEditing(true);}}><svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" className="size-3.5"><path d="m15 5 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15l-1 6Z"/></svg></button>}</span>;
 return <form className="w-full max-w-lg min-w-0 space-y-3" onSubmit={event=>{event.preventDefault();if(busy)return;setBusy(true);setError('');void onRename(channel.channel_id,{name:name.trim()},password).then(cancel).catch(err=>setError(err instanceof Error?err.message:'重新命名失敗')).finally(()=>{setPassword('');setBusy(false);});}}>
  <label className="block space-y-1 text-xs"><span>通道名稱</span><GlassInput aria-label="新的通道名稱" material="tinted" className="w-full min-w-0" clearable={false} value={name} onValueChange={setName} required autoFocus maxLength={80}/></label>
  <label className="block space-y-1 text-xs"><span>控制台密碼</span><GlassInput aria-label="確認重新命名密碼" material="tinted" className="w-full min-w-0" type="password" clearable={false} autoComplete="current-password" value={password} onValueChange={setPassword} required/></label>
  {error&&<p role="alert" className="text-xs text-red-500">{error}</p>}<div className="flex gap-2"><GlassButton size="sm" type="submit" disabled={busy||!password||!name.trim()}>{busy?'儲存中…':'儲存名稱'}</GlassButton><button type="button" disabled={busy} className="px-3 text-xs text-[#86868B]" onClick={cancel}>取消</button></div>
 </form>;
}
