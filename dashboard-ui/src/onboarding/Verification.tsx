import { useEffect, useState } from 'react';
import { useNavigation } from '@/navigation';
import { api } from '@/api';
import type { ChannelView, RequestView } from '@/types';
import { CopyButton } from '@/components/CopyButton';
import { MusePermission } from '@/components/MusePermission';
import { GlassButton } from '@/components/liquid-glass';
import { t } from '@/i18n';
import { Launch } from './Platform';
import { check, clearChannelProgress, title, type Platform } from './flow';
import { label } from './words';

type Ticket = {id: string; code: string; expires_at: number};
type State = {state: 'expired' | 'locked' | 'pending' | 'unavailable' | 'interrupted'} | {
  state:'verified'; request_id:string; verified_at:number; platform:Platform; channel_id:string;
};

function WaitingGraphic() {
  return (
    <svg className="setup-waiting-art" viewBox="0 0 72 44" width="72" height="44" fill="none" aria-hidden="true">
      <rect x="3" y="8" width="22" height="17" rx="5" stroke="currentColor" strokeWidth="1.8" opacity="0.88" />
      <path d="M9 25l-2 5 6-5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" opacity="0.88" />
      <line x1="8" y1="14" x2="20" y2="14" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" opacity="0.65" />
      <line x1="8" y1="19" x2="16" y2="19" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" opacity="0.45" />
      <circle className="setup-waiting-dot d1" cx="31" cy="17" r="2.2" fill="currentColor" />
      <circle className="setup-waiting-dot d2" cx="38" cy="17" r="2.2" fill="currentColor" />
      <circle className="setup-waiting-dot d3" cx="45" cy="17" r="2.2" fill="currentColor" />
      <circle className="setup-waiting-ring" cx="59" cy="18" r="10" stroke="currentColor" strokeWidth="1.5" />
      <rect x="51" y="10" width="16" height="13" rx="3" stroke="currentColor" strokeWidth="1.8" />
      <path d="M55 27h8M59 23v4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <circle className="setup-waiting-core" cx="59" cy="16.5" r="2.3" fill="currentColor" />
    </svg>
  );
}

export function Verification({platform, channel, complete, inspect}: {
  platform: Platform; channel: ChannelView; complete: (id:string) => void; inspect?: (request: RequestView) => void;
}) {
  const [ticket, set] = useState<Ticket>();
  const [status, result] = useState<State>();
  // Leaving this step cancels its ticket. A history traversal must not issue
  // a replacement, even when the user originally reached it via a shortcut.
  const step=useNavigation()?.entry.setup;
  const [attempt, retry] = useState(() => step?.revision && step.draft?.page==='check' ? -1 : 0);
  const [failed, fail] = useState(false);
  const [slow, setSlow] = useState(false);
  const channel_id = channel.channel_id;
  useEffect(() => {
    setSlow(false);
    if (status?.state !== 'pending') return;
    const timer = window.setTimeout(() => setSlow(true), 60000);
    return () => window.clearTimeout(timer);
  }, [status?.state, attempt]);
  useEffect(() => {
    if(attempt<0)return;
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
          clearChannelProgress(channel.channel_id, channel.created_at, platform);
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
  }, [attempt, channel_id, channel.created_at, platform, complete]);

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
  if(attempt<0)return <>
    <p>{label('cancelledOnLeave')}</p>
    <GlassButton type="button" material="tinted" pull={false} className="chip primary" onClick={()=>retry(0)}>{label('retry')}</GlassButton>
  </>;
  if (!ticket) return <p role="status">{t('檢查中...')}</p>;
  return <>
    <p>{label(platform === 'chatgpt' || platform === 'gemini' ? 'at' : 'connector')}</p>
    {platform === 'muse' && <MusePermission url={channel.config.public_url} />}
    <div className="grid min-w-0 gap-1.5">
      <CopyButton inlineFeedback keepTogether={ticket.code} label={label('copyTest')} value={label(platform === 'muse' ? 'verifyTool' : 'challenge', ticket.code)} />
      <time className="muted text-[13px] text-balance" dateTime={new Date(ticket.expires_at).toISOString()}>
        {label('validUntil', new Date(ticket.expires_at).toLocaleTimeString(document.documentElement.lang || undefined))}
      </time>
    </div>
    <div className="setup-waiting" role="status" aria-live="polite">
      <WaitingGraphic />
      <div className="setup-waiting-copy">
        <strong>{label('waitingTitle')}</strong>
        <span>{label('waitingDetail')}</span>
      </div>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-x-2">
      <Launch platform={platform} />
    </div>
    {platform==='chatgpt' && <p className="muted text-[13px]">{label('reviewVerify')}</p>}
    {slow && <p className="muted text-[13px]" role="status">{label('checkManually')}</p>}
    <details><summary>{label('testHelp')}</summary>
      {platform==='chatgpt' && <p>{label('chatSearch')}</p>}
      {channel.kind==='stdio_openai_tunnel' && <p>{label('desktopOnly')}</p>}
      <p>{label('find')}</p><Launch platform={platform} configure />
    </details>
    <details><summary>{label('old')}</summary>
      <p>{label('oldHelp')}</p>
      <CopyButton inlineFeedback keepTogether={ticket.code} label={label('copyTest')} value={'Union MCP context({"action":"open","cwd":".","task":"Union MCP verify '+ticket.code+'"})'} />
    </details>
  </>;
}
