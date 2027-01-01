import { useEffect, useState } from 'react';
import type { ChannelView } from '@/types';
import { t } from '@/i18n';
import { api } from '@/api';
import { GlassButton } from '@/components/liquid-glass';
import { check } from './flow';
import { cfLabel } from './cfAutoWords';
import { label } from './words';

type Result = {access:'protected'|'exposed'|'redirect'|'refused'|'unavailable'} |
  {profile:'parsed'|'invalid'|'unchecked'|'changed'|'legacy'|'unavailable'};
type Message = 'notReachable'|'accessOK'|'exposed'|'redirect'|'refused'|'parsed'|'invalid'|'unchecked'|'changed'|'legacy'|'accessNeeded';

export function RestartSetup({channel, finished}: {channel:ChannelView;finished:()=>void}) {
  const [busy,setBusy]=useState(false);
  const [error,fail]=useState(false);
  return <>
    <GlassButton className="chip link" size="sm" pull={false} type="button" disabled={busy}
      onClick={async()=>{
        fail(false); setBusy(true);
        try {
          await check({action:'restart',channel_id:channel.channel_id,created_at:channel.created_at});
          finished();
        }catch{ fail(true); }
        finally{setBusy(false);}
      }}>{busy?t('檢查中...'):label('restartIdle')}</GlassButton>
    {error&&<p role="alert">{label('restartBusy')}</p>}
  </>;
}

export function useDiagnostics(channel: ChannelView | undefined, enabled:boolean) {
  const [result, update] = useState<{key:string;message:Message}>();
  const [revision, rerun] = useState(0);
  const id = enabled && channel?.kind !== 'stdio_local' ? channel?.channel_id : undefined;
  const key = channel && JSON.stringify([channel.channel_id,channel.created_at,channel.config.public_url,
    channel.config.tunnel_id,channel.config.requires_restart]);
  const outcome = key && key === result?.key ? result.message : undefined;
  useEffect(()=>{
    if(!id || !key)return;
    update(undefined);
    const set = (message:Message) => update({key,message});
    const ctrl=new AbortController();
    const timer=window.setTimeout(()=>{
      void check<Result>({action:'diagnose',channel_id:id},ctrl.signal).then(data=>{
        if(ctrl.signal.aborted)return;
        const state='access' in data?data.access:data.profile;
        set(state==='protected'?'accessOK':state==='unavailable'?'notReachable':state);
      }).catch(err=>{ if(!ctrl.signal.aborted)set(err?.status===403?'accessNeeded':'notReachable'); });
    },50);
    return ()=>{ctrl.abort(); window.clearTimeout(timer);};
  },[id,key,revision]);

  const block=!!id&&(!outcome||['invalid','exposed','legacy','changed'].includes(outcome));
  const canDiagnose=channel?.kind!=='stdio_local' && outcome!=='unchecked' && outcome!=='accessNeeded' && outcome!=='exposed';
  const healthy=outcome==='parsed'||outcome==='accessOK';
  const retry=()=>{update(undefined);rerun(n=>n+1);};
  const pane=id&&channel?<div className="setup-inspect">
    <span role="status">{label(outcome==='notReachable' && channel.kind==='http_cloudflare' ? 'noRoute' : outcome??'running')}</span>
    {outcome==='legacy'&&<RestartSetup channel={channel} finished={retry}/>}
    {outcome && canDiagnose && !healthy &&
      <button type="button" className="setup-link" onClick={retry}>{label('diagnose')}</button>}
  </div>:null;
  return {block,pane,canDiagnose,healthy};
}

export type Offer={id:string;local:boolean;configured?:boolean};
export function BrowserOffer({offer,channel}:{offer:Offer;channel:ChannelView}) {
  const [stage,set]=useState<'ask'|'install'|'dismissed'|'saving'|'saved'|'restart'|'restartRequested'|'error'>('ask');
  const [detected,found]=useState<'checking'|'installed'|'missing'|'unknown'>('checking');
  const [version,reload]=useState(0);
  const [exe,setExe]=useState('');
  useEffect(()=>{
    if(stage!=='install'||!offer.local)return;
    let generation=0;
    const recheck=()=>{
      const current=++generation;
      found('checking');
      void api.tunnelClients().then(data=>{
        if(current===generation){setExe(data.ego??'');found(data.ego?'installed':data.ego_status==='missing'?'missing':'unknown');}
      }).catch(()=>{if(current===generation)found('unknown');});
    };
    recheck();
    window.addEventListener('focus',recheck);
    return ()=>{generation++;window.removeEventListener('focus',recheck);};
  },[stage,version,offer.local]);
  async function enable(){
    set('saving');
    try {
      const saved=await check<{restart:boolean}>({action:'browser',id:offer.id,channel_id:channel.channel_id,expected_path:exe});
      set(saved.restart?'restart':'saved');
    }catch{set('error');}
  }
  if(offer.configured)return <p role="status">{cfLabel('browserConfigured')}</p>;
  if(stage==='dismissed')return null;
  const button=(name:string,click:()=>void)=><button className="setup-link" type="button" onClick={click}>{name}</button>;
  return <section className="setup-browser">
    <h3 className="font-semibold">{label('browserAsk')}</h3>
    {stage==='ask'||stage==='install'?<>
      <p>{label('browserInfo')}</p>
      {stage==='install'&&<p role="status">{!offer.local?label('accessNeeded'):detected==='checking'?t('檢查中...'):
        detected==='installed'?cfLabel('detectedClient'):label(detected==='missing'?'browserInstall':'browserUnknown')}</p>}
      {stage==='install'&&detected==='installed'&&<code className="break-all">{exe}</code>}
      <div className="flex flex-wrap items-center gap-x-4">
        {stage==='ask'?button(label('setupBrowser'),()=>set('install')):offer.local&&detected!=='checking'&&(detected==='installed'
          ? button(label('browserConsent',channel.name),enable)
          : <>{detected==='missing'&&<a className="setup-link" href="https://lite.ego.app/" rel="noopener noreferrer" target="_blank">{label('open','Ego Browser')} ↗</a>}
            {button(label('reload'),()=>reload(v=>v+1))}</>)}
        {button(label('later'),()=>set('dismissed'))}
      </div>
    </>:stage==='saving'?<p role="status">{t('檢查中...')}</p>:stage==='error'?<div role="alert">{label('browserFailed')} {button(label('reload'),()=>set('install'))}</div>:<>
      <p role="status">{label(stage==='restartRequested'?'afterRestart':stage==='restart'?'browserSaved':channel.kind==='stdio_local'?'browserLocal':'browserNoRestart')}</p>
      {stage==='restart'&&<RestartSetup channel={channel} finished={()=>set('restartRequested')}/>}
    </>}
  </section>;
}
