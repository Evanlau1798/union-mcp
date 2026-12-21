import { useEffect, useState } from 'react';
import { api } from '@/api';
import type { ChannelView, RequestView } from '@/types';
import { CopyButton } from '@/components/CopyButton';
import { GlassButton } from '@/components/liquid-glass';
import { t } from '@/i18n';
import { useDiagnostics } from './Diagnostics';
import { Launch } from './Platform';
import { check, saveStep, title, type Platform } from './flow';
import { label } from './words';

type Ticket = {id: string; code: string; expires_at: number};
type State = {state: 'expired' | 'locked' | 'pending' | 'unavailable' | 'interrupted'} | {
  state:'verified'; request_id:string; verified_at:number; platform:Platform; channel_id:string;
};

export function Verification({platform, channel, complete, canDiagnose, inspect}: {
  platform: Platform; channel: ChannelView; canDiagnose: boolean; complete: (id:string) => void; inspect?: (request: RequestView) => void;
}) {
  const [ticket, set] = useState<Ticket>();
  const [status, result] = useState<State>();
  const [attempt, retry] = useState(0);
  const [failed, fail] = useState(false);
  const [time, elapsed]=useState(0);
  const [test, inspectChannel]=useState(false);
  const channel_id = channel.channel_id;
  const diagnosis=useDiagnostics(channel,canDiagnose && test && status?.state==='pending');
  useEffect(()=>{
    elapsed(0); inspectChannel(false);
    if(status?.state!=='pending')return;
    const prompt=window.setTimeout(()=>elapsed(15),15000);
    const slow=window.setTimeout(()=>elapsed(60),60000);
    return ()=>{window.clearTimeout(prompt);window.clearTimeout(slow);};
  },[status?.state,attempt]);
  useEffect(() => {
    const ctrl = new AbortController();
    let current: Ticket | undefined;
    let timer: number;
    set(undefined); result(undefined);
    function failedCheck(error: unknown) {
      if (!ctrl.signal.aborted) result({state: error instanceof TypeError ? 'interrupted' : 'unavailable'});
    }
    function cancel() {
      if (current) void check({action: 'cancel', id: current.id}).catch(() => {});
    }
    async function poll() {
      if (!current || ctrl.signal.aborted) return;
      try {
        const state = await check<State>({action: 'status', id: current.id}, ctrl.signal);
        if (ctrl.signal.aborted) return;
        if (state.state === 'verified') {
          if (state.channel_id !== channel_id || state.platform !== platform) throw new Error();
          saveStep();
          complete(current.id);
        }
        result(state);
        if (state.state === 'pending') timer = window.setTimeout(poll, document.hidden ? 3500 : 1100);
      } catch (error) { failedCheck(error); }
    }
    timer = window.setTimeout(async () => {
      try {
        current = await check<Ticket>({action: 'start', platform, channel_id});
        if (ctrl.signal.aborted) { cancel(); return; }
        set(current);
        await poll();
      } catch (error) { failedCheck(error); }
    }, 0);
    return () => { ctrl.abort(); window.clearTimeout(timer); cancel(); };
  }, [attempt, channel_id, platform, complete]);

  if (status?.state === 'verified') return <>
    <div className="setup-done" role="status">
      <span aria-hidden="true">✓</span>
      <p>{label('verified', channel.name)}</p>
      <time>{new Date(status.verified_at).toLocaleString(document.documentElement.lang || undefined)}</time>
    </div>
    {channel.kind === 'http_cloudflare' && <p>{label('httpProof', title(platform))}</p>}
    {inspect && <button type="button" className="setup-link" onClick={async () => {
      try {inspect(await api.detail(status.request_id));} catch {fail(true);}
    }}>{label('record')} →</button>}
    {failed && <p role="alert">{label('unavailable')}</p>}
    <details><summary>{label('firstTask')}</summary>
      <CopyButton inlineFeedback value={label('readOnly')} label={label('copyTask')} />
    </details>
  </>;
  if (status && status.state !== 'pending') return <>
    <p role="alert">{label(status.state)}</p>
    <GlassButton type="button" material="tinted" pull={false} className="chip primary" onClick={() => retry(v => v+1)}>{label('retry')}</GlassButton>
  </>;
  if (!ticket) return <p role="status">{t('檢查中...')}</p>;
  return <>
    <p>{label(platform === 'chatgpt' || platform === 'gemini' ? 'at' : 'connector')}</p>
    <div className="grid min-w-0 gap-1.5">
      <CopyButton inlineFeedback keepTogether={ticket.code} label={label('copyTest')} value={label(platform === 'muse' ? 'verifyTool' : 'challenge', ticket.code)} />
      <time className="muted text-[13px] text-balance" dateTime={new Date(ticket.expires_at).toISOString()}>
        {label('validUntil', new Date(ticket.expires_at).toLocaleTimeString(document.documentElement.lang || undefined))}
      </time>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-x-2">
      <Launch platform={platform} />
      <p role="status" className="muted text-[13px]">{label('pending')}</p>
    </div>
    {platform==='chatgpt' && <p className="muted text-[13px]">{label('reviewVerify')}</p>}
    <details><summary>{label('testHelp')}</summary>
      {platform==='chatgpt' && <p>{label('chatSearch')}</p>}
      {channel.kind==='stdio_openai_tunnel' && <p>{label('desktopOnly')}</p>}
      <p>{label('find')}</p><Launch platform={platform} configure />
    </details>
    <details><summary>{label('old')}</summary>
      <p>{label('oldHelp')}</p>
      <CopyButton inlineFeedback keepTogether={ticket.code} label={label('copyTest')} value={'Union MCP context({"action":"open","cwd":".","task":"Union MCP verify '+ticket.code+'"})'} />
    </details>
    {time === 60 && <span className="muted">{label(canDiagnose ? 'stillWaiting' : 'checkManually')}</span>}
    {time > 0 && canDiagnose && (test ? diagnosis.pane :
      <button type="button" className="setup-link" onClick={()=>inspectChannel(true)}>{label('diagnose')}</button>)}
  </>;
}
