import type { ReactNode } from 'react';
import type { ChannelView } from '@/types';
import { ChannelRecovery } from '@/components/ChannelRecovery';
import { EgoStatus, type Clients } from '@/components/ChannelClients';
import { FieldLink } from '@/components/ChannelSetup';
import { cfLabel } from './cfAutoWords';
import { PlatformSetup } from './Platform';
import { title, type Platform } from './flow';
import { label } from './words';
import { geminiClientLabel } from './geminiClientWords';

export function PlatformAttachment({ channel, platform, clients, blocked, recheck, diagnosticPane, diagnosticHealthy, notStarted, confirmedUris,
  callbacksReadBack, autoRedirect, manualOpen, onEnableAutoRedirect, onRestartChoice }: {
  channel: ChannelView; platform: Platform; clients: Clients; blocked: boolean; recheck?: boolean;
  diagnosticPane: ReactNode; diagnosticHealthy: boolean; notStarted?: boolean; confirmedUris?: string[]; callbacksReadBack?: boolean;
  autoRedirect?: ReactNode; manualOpen?: boolean; onEnableAutoRedirect?: () => void; onRestartChoice?: () => void;
}) {
  const cloudflare = channel.kind === 'http_cloudflare';
  const gemini = cloudflare && platform === 'gemini';
  const setup = <PlatformSetup {...{ channel, platform, confirmedUris, autoRedirect, manualOpen, onEnableAutoRedirect }} />;
  const callbackList = cloudflare && !!confirmedUris?.length && <ul>{confirmedUris.map(u => <li key={u}><code>{u}</code></li>)}</ul>;
  const callbackLabel = cfLabel(callbacksReadBack ? 'confirmedCallbacks' : 'callbacks');
  const browser = <><EgoStatus clients={clients}/><p>{cfLabel('browserAfterCheck')}</p></>;
  const restart = !blocked && cloudflare && onRestartChoice && <button type="button" className="setup-link text-xs" onClick={onRestartChoice}>
    {label('restartChoice')}
  </button>;
  return <>
    {notStarted && <p role="alert">{cfLabel('notStarted')}</p>}
    {(!gemini || !diagnosticHealthy) && diagnosticPane}
    <ChannelRecovery channel={channel} />
    {!blocked && (recheck && !cloudflare ? <>
      <p>{label('pluginRecheck', title(platform))}</p>
      <details>
        <summary>{label('pluginSteps')}</summary>
        <div className="grid min-w-0 gap-3">{setup}</div>
      </details>
    </> : setup)}
    {gemini ? <details open={manualOpen || undefined}>
      <summary>{label('geminiHelp')}</summary>
      <div className="grid min-w-0 gap-2">
        <p>{label('geminiManualCallback')}</p>
        <p>{label('geminiCallbackError')}</p>
        <p>{geminiClientLabel('manual')}</p>
        <div><FieldLink field="audience" /></div>
        {diagnosticHealthy && diagnosticPane}
        {callbackList && <div><p>{callbackLabel}</p>{callbackList}</div>}
        {browser}
        {restart}
      </div>
    </details> : <>
      {callbackList && <details><summary>{callbackLabel}</summary>{callbackList}</details>}
      <details><summary>{label('browserAsk')}</summary>{browser}</details>
      {restart}
    </>}
  </>;
}
