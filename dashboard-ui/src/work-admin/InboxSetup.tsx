import { canManageChannels } from '@/features';
import { useContext, useRef, useState } from 'react';
import { AddChannelDialog } from '@/components/AddChannelDialog';
import { AvailableChannels, ChannelRecovery, channelProblem } from '@/components/ChannelRecovery';
import { GlassButton, GlassSelect } from '@/components/liquid-glass';
import { t } from '@/i18n';
import { names, title, platformNames, type Platform } from '@/onboarding/flow';
import type { ChannelView } from '@/types';
import { chip, Pair, type Change, type Snapshot } from './AgentForms';
import { inboxLabel as text } from './inboxWords';
import { pairText } from './pairCopy';

function protectedChannel(channel: ChannelView) {
  const origin = channel.config.public_url;
  if (!channel.managed || channel.kind !== 'http_cloudflare' || typeof origin !== 'string') return false;
  try {
    const url = new URL(origin);
    return url.protocol === 'https:' && url.origin === origin;
  } catch { return false; }
}

function suggestedBot(channel: ChannelView) {
  const sources = new Set([channel.config.onboarding_platform,
    ...(channel.setup_checks ?? []).map(check => check.platform)].filter(Boolean));
  if (sources.size !== 1) return;
  if (sources.has('muse')) return 'Muse';
  if (sources.has('grok')) return 'Grok Bot';
  if (sources.has('chatgpt')) return 'ChatGPT Dots';
}

function readyChannel(channel: ChannelView) {
  return protectedChannel(channel) && !channelProblem(channel) && !channel.config.work_restart_required;
}

export function useManualOnly() {
  const { channels } = useContext(AvailableChannels);
  return !canManageChannels && !channels.some(readyChannel);
}

function Capability({channel,usable}: {channel: ChannelView; usable: boolean}) {
  const compatible = protectedChannel(channel);
  const unavailable = compatible ? 'pendingSetup' : channel.kind === 'stdio_openai_tunnel' ? 'notOnTunnel' : 'gap';
  const verified = channel.setup_checks?.filter(c => Object.hasOwn(platformNames, c.platform))
    .map(c => title(c.platform as Platform)).join(' · ');
  return <>
    {usable && <p role="status">{text('support')} · {text('away')}{' '}{text('depends')}</p>}
    <details><summary>{text('capabilities')}</summary>
    <p className="my-2">{pairText('routeInfo')}</p>
    <dl className="grid min-w-0 grid-cols-1 gap-2 rounded-2xl bg-(--wash) p-3 text-sm">
      {[[text('tool'), verified ? verified + ' · ' + text('ready') : text(usable ? 'continuePair' : 'unknown')],
        [text('who'), text(usable ? 'support' : unavailable)],
        [text('away'), text(usable ? 'depends' : unavailable)]].map(([key, value]) =>
        <div key={key} className="flex justify-between gap-3">
          <dt className="muted shrink-0">{key}</dt>
          <dd className="min-w-0 text-end wrap-anywhere">{value}</dd>
        </div>)}
    </dl>
    </details>
    {!compatible && <p>{text(channel.kind === 'stdio_openai_tunnel' ? 'tunnelTools' : 'onlyTools')}</p>}
  </>;
}

export function InboxSetup({ data, change, selectCreated, resume }: {
  data: Snapshot; change: (op: Parameters<Change>[0], origin?: string) => void;
  selectCreated?: boolean; resume: (id: string) => void;
}) {
  const { channels } = useContext(AvailableChannels);
  const [selected, choose] = useState<string>();
  const [adding, add] = useState(false);
  const [step, go] = useState<'channel'|'recipient'|'manual'>('channel');
  const root = useRef<HTMLDivElement>(null);
  const list = channels.filter(c => c.kind in names);
  const ready = list.filter(readyChannel);
  const candidates = ready.length ? ready : list.filter(protectedChannel);
  const suggested = candidates.length === 1 ? candidates[0] : list.length === 1 ? list[0] : undefined;
  const current = selected === undefined ? suggested : list.find(c => c.channel_id === selected);
  const usable = current && readyChannel(current);
  const route = usable ? current : ready.length === 1 ? ready[0] : undefined;
  const manualOnly = useManualOnly();
  const manual = manualOnly || step === 'manual';
  const recipient = !manualOnly && step === 'recipient' && usable;
  function focus() {
    requestAnimationFrame(() => root.current?.focus({ preventScroll: false }));
  }
  return <div ref={root} tabIndex={-1} className="grid min-w-0 grid-cols-1 gap-3 outline-none">
    {manual || recipient ? <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{text(manual ? 'client' : 'recipient')}</h3>
        {!manualOnly && <button className="setup-link" type="button" onClick={() => {go('channel');focus();}}>{text('return')}</button>}
      </div>
      {manual && <p className="muted">{manualOnly ? text('previewManual') : text('clientInfo')}</p>}
      {recipient && <p className="muted wrap-anywhere">{text('useRoute', current.name)} · {String(current.config.public_url)}</p>}
      <Pair key={manual ? 'manual' : current?.channel_id} data={data} change={op =>
        change(op, recipient && !op.task_id ? String(current.config.public_url) : undefined)}
        initialPlatform={recipient ? suggestedBot(current) : undefined}
        selectCreated={selectCreated} linked={!!recipient} resume={resume} />
    </> : <>
      {!list.length && <h3 className="font-semibold">{text('route')}</h3>}
      {!!list.length && <GlassSelect tempo="quick" label={text('route')} value={current?.channel_id ?? '-'}
        options={[...(!current ? [{value:'-',label:text('select')}] : []), ...list.map(c => ({
          value:c.channel_id,label:c.name + (c.name === names[c.kind] ? '' : ' · ' + names[c.kind]),
        }))]} onValueChange={id => choose(id ?? undefined)} />}
      {current && <>
        <Capability channel={current} usable={!!usable} />
        {protectedChannel(current) && (current.paused
          ? <p role="status">{text('pausedRoute',current.name)}</p>
          : <ChannelRecovery key={current.channel_id} channel={current} />)}
        {current.config.work_restart_required === true && !channelProblem(current) && <p role="status">{text('notReady')}</p>}
      </>}
      {!route && <details><summary>{pairText('routeHelp')}</summary>
        <p className="mt-2">{pairText('tunnelSteps')}</p>
      </details>}
      {!list.length ? <p>{text('none')}</p> : !route && !current?.config.work_restart_required &&
        (!current || !protectedChannel(current)) && <p className="muted">{text(ready.length ? 'compatible' : candidates.length ? 'checkExisting' : 'needRoute')}</p>}
      {route && <GlassButton {...chip} className="chip primary max-w-full min-w-0 justify-self-end"
        onClick={() => { choose(route.channel_id); go('recipient'); focus(); }}>
        <span className="block min-w-0 truncate">{text('useRoute',route.name)}</span>
      </GlassButton>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {canManageChannels && !ready.length && (candidates.length
          ? <button type="button" className="setup-link text-xs" aria-haspopup="dialog" onClick={() => add(true)}>{text('optional')}</button>
          : <GlassButton {...chip} aria-haspopup="dialog" onClick={() => add(true)}>
            {list.length ? text('optional') : t('新增通道')}
          </GlassButton>)}
        <button type="button" className="setup-link text-xs" onClick={() => {go('manual');focus();}}>{text('manual')}</button>
      </div>
    </>}
    {(manual || recipient) && <p className="muted text-xs leading-relaxed">{pairText('permissions')}</p>}
    <AddChannelDialog open={adding} channels={channels} finalFocus={() => root.current}
      onOpenChange={add} onCreated={c => choose(c.channel_id)} />
  </div>;
}
