import {useEffect,useState} from 'react';
import {api} from '@/api';
import type {ChannelView} from '@/types';
import {GlassInput} from './liquid-glass/glass-input';
import {GlassDialog,GlassDialogContent,GlassDialogTitle,GlassDialogDescription,GlassDialogFooter,GlassDialogClose} from './liquid-glass/glass-dialog';

const httpFields=[['port','本機連接埠'],['public_url','對外 HTTPS 網址'],['issuer','Cloudflare Access Issuer'],['audience','Access Audience'],['allowed_email','允許登入信箱'],['cloudflared_executable','cloudflared 執行檔']];
const openaiFields=[['tunnel_id','Tunnel ID'],['openai_tunnel_executable','OpenAI Tunnel 執行檔']];
const providerFields=[['ego_browser_executable','Ego Browser 執行檔'],['codex_caller_thread_id','Codex Caller Thread ID'],['codex_daemon_home','Codex Daemon Home'],['codex_daemon_executable','Codex Daemon 執行檔'],['antigravity_root','Antigravity 目錄'],['agent_desktop_executable','Agent Desktop 執行檔'],['agent_desktop_sha256','Agent Desktop SHA-256'],['cua_driver_executable','CUA Driver 執行檔'],['cua_driver_sha256','CUA Driver SHA-256']];
export function ChannelEditor({channel,onClose,onSave}:{channel:ChannelView;onClose:()=>void;onSave:(id:string,patch:Record<string,unknown>,password:string)=>Promise<void>}){
 const [name,setName]=useState(channel.name),[autostart,setAutostart]=useState(channel.autostart),[fields,setFields]=useState<Record<string,string>>({}),[providers,setProviders]=useState<Record<string,string>>({});
 const [initial,setInitial]=useState<Record<string,unknown>|null>(null),[password,setPassword]=useState(''),[secret,setSecret]=useState(''),[error,setError]=useState(''),[saving,setSaving]=useState(false);
 const canEditProviders=channel.managed&&((channel.kind==='stdio_local'&&channel.service_names.length===0)||typeof initial?.launcher_path==='string');
 useEffect(()=>{let active=true;api.channelConfiguration(channel.channel_id).then(({configuration})=>{if(!active)return;setInitial(configuration);setFields(Object.fromEntries(Object.entries(configuration).filter(([,v])=>typeof v==='string'||typeof v==='number').map(([k,v])=>[k,String(v)])));setProviders((configuration.providers??{}) as Record<string,string>);}).catch(err=>{if(active)setError(err.message);});return()=>{active=false;};},[channel.channel_id]);
 const save=async()=>{
  if(saving||!initial)return;setSaving(true);setError('');
  const patch:Record<string,unknown>={name};
  if(channel.managed){
   if(channel.service_names.length)patch.autostart=autostart;
   for(const [key] of channel.kind==='http_cloudflare'?httpFields:channel.kind==='stdio_openai_tunnel'?openaiFields:[])if(fields[key]!==String(initial[key]??''))patch[key]=key==='port'?Number(fields[key]):fields[key];
   if(canEditProviders&&JSON.stringify(providers)!==JSON.stringify(initial.providers??{}))patch.providers=Object.fromEntries(Object.entries(providers).filter(([,v])=>v.trim()));
   if(secret)patch[channel.kind==='http_cloudflare'?'cloudflare_tunnel_token':'openai_api_key']=secret;
  }
  try{await onSave(channel.channel_id,patch,password);setSecret('');onClose();}catch(err){setError(err instanceof Error?err.message:'儲存失敗');}finally{setPassword('');setSaving(false);}
 };
 const input=(key:string,label:string,value:string,set:(value:string)=>void,type='text')=><label key={key} className="block min-w-0 space-y-1.5 text-xs"><span className="text-[#86868B]">{label}</span><GlassInput aria-label={label} type={type} value={value} onValueChange={set} clearable={false} material="tinted" className="w-full min-w-0 max-w-full"/></label>;
 return <GlassDialog open onOpenChange={open=>{if(!open&&!saving)onClose();}}><GlassDialogContent className="w-[calc(100vw_-_2rem)]! max-w-xl!">
  <GlassDialogTitle>編輯通道「{channel.name}」</GlassDialogTitle><GlassDialogDescription>{channel.managed?'新連線參數與憑證需重啟後才生效，儲存不會中斷目前服務。':'外部實例可修改顯示名稱；連線參數由原啟動設定管理。'}</GlassDialogDescription>
  <form className="flex min-h-0 min-w-0 flex-col gap-4" onSubmit={event=>{event.preventDefault();void save();}}>
   <div className="max-h-[55dvh] min-w-0 space-y-4 overflow-y-auto px-1 pb-2">
    {input('name','通道名稱',name,setName)}
    {channel.managed&&(channel.kind==='http_cloudflare'?httpFields:channel.kind==='stdio_openai_tunnel'?openaiFields:[]).filter(([key])=>key!=='cloudflared_executable'||channel.service_names.some(name=>name.includes('cloudflare'))).map(([key,label])=>input(key,label,fields[key]??'',value=>setFields(prev=>({...prev,[key]:value})),key==='port'?'number':'text'))}
    {canEditProviders?<details><summary className="cursor-pointer text-xs">工具提供者設定</summary><div className="mt-3 space-y-3">{providerFields.map(([key,label])=>input(key,label,providers[key]??'',value=>setProviders(prev=>({...prev,[key]:value}))))}</div></details>:channel.managed&&<p className="text-xs text-[#86868B]">工具提供者設定由原啟動檔管理。</p>}
    {channel.managed&&channel.kind!=='stdio_local'&&input('secret','新憑證（留白表示保留，僅寫入加密檔案）',secret,setSecret,'password')}
    {channel.service_names.length>0&&<label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={autostart} onChange={event=>setAutostart(event.target.checked)}/>開機自動啟動</label>}
    <label className="block min-w-0 space-y-1.5 text-xs"><span>再次輸入控制台密碼以確認修改</span><GlassInput aria-label="確認修改密碼" type="password" material="tinted" autoComplete="current-password" value={password} onValueChange={setPassword} clearable={false} required className="w-full min-w-0 max-w-full"/></label>
    {error&&<p role="alert" className="text-xs text-red-500">{error}</p>}
   </div><GlassDialogFooter className="mx-0!"><GlassDialogClose disabled={saving}>取消</GlassDialogClose><GlassDialogClose variant="solid" type="submit" disabled={saving||!initial||!password}>{saving?'儲存中…':'確認儲存'}</GlassDialogClose></GlassDialogFooter>
  </form>
 </GlassDialogContent></GlassDialog>;
}
