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

function Capability({channel,usable}: {channel: ChannelView; usable: boolean}) {
  const compatible = channel.kind === 'http_cloudflare' && channel.managed && !!channel.config.public_url;
  const verified = channel.setup_checks?.filter(c => Object.hasOwn(platformNames, c.platform))
    .map(c => title(c.platform as Platform)).join(' · ');
  return <>
    <dl className="grid min-w-0 grid-cols-1 gap-2 rounded-2xl bg-(--wash) p-3 text-sm">
      {[[text('tool'), verified ? verified + ' · ' + text('ready') : text(usable ? 'continuePair' : 'unknown')],
        [text('who'), text(compatible ? 'support' : 'gap')],
        [text('away'), text(compatible ? 'depends' : 'gap')]].map(([key, value]) =>
        <div key={key} className="flex justify-between gap-3">
          <dt className="muted shrink-0">{key}</dt>
          <dd className="min-w-0 text-end wrap-anywhere">{value}</dd>
        </div>)}
    </dl>
    {!compatible && <p>{text('onlyTools')}</p>}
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
  const current = list.find(c => c.channel_id === selected) ?? (selected === undefined && list.length === 1 ? list[0] : undefined);
  const usable = current?.managed && current.kind === 'http_cloudflare' && !channelProblem(current)
    && !current.config.work_restart_required && typeof current.config.public_url === 'string';
  const manual = step === 'manual';
  const recipient = step === 'recipient' && usable;
  function focus() {
    requestAnimationFrame(() => root.current?.focus({ preventScroll: false }));
  }
  return <div ref={root} tabIndex={-1} className="grid min-w-0 grid-cols-1 gap-3 outline-none">
    {manual || recipient ? <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{text(manual ? 'client' : 'recipient')}</h3>
        <button className="setup-link" type="button" onClick={() => {go('channel');focus();}}>{text('return')}</button>
      </div>
      {manual && <p className="muted">{text('clientInfo')}</p>}
      {recipient && <p className="muted wrap-anywhere">{text('useRoute', current.name)} · {String(current.config.public_url)}</p>}
      <Pair key={manual ? 'manual' : current?.channel_id} data={data} change={op =>
        change(op, recipient && !op.task_id ? String(current.config.public_url) : undefined)}
        selectCreated={selectCreated} linked={!!recipient} resume={resume} />
    </> : <>
      {!list.length && <h3 className="font-semibold">{text('route')}</h3>}
      {!!list.length && <GlassSelect tempo="quick" label={text('route')} value={current?.channel_id ?? '-'}
        options={[...(!current ? [{value:'-',label:text('select')}] : []), ...list.map(c => ({
          value:c.channel_id,label:c.name + (c.name === names[c.kind] ? '' : ' · ' + names[c.kind]),
        }))]} onValueChange={id => choose(id ?? undefined)} />}
      {current && <>
        <Capability channel={current} usable={!!usable} />
        <ChannelRecovery key={current.channel_id} channel={current} />
        {current.config.work_restart_required === true && <p role="status">{text('notReady')}</p>}
      </>}
      {!list.length ? <p>{text('none')}</p> : !usable && <p className="muted">{text('compatible')}</p>}
      {usable && <GlassButton {...chip} className="chip primary justify-self-end"
        onClick={() => { choose(current.channel_id); go('recipient'); focus(); }}>{text('useRoute',current.name)}</GlassButton>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {!usable && <GlassButton {...chip} aria-haspopup="dialog" onClick={() => add(true)}>
          {list.length ? text('optional') : t('新增通道')}
        </GlassButton>}
        <button type="button" className="setup-link text-xs" onClick={() => {go('manual');focus();}}>{text('manual')}</button>
      </div>
    </>}
    {(manual || recipient) && <p className="muted text-xs leading-relaxed">{pairText('permissions')}</p>}
    <AddChannelDialog open={adding} channels={channels} finalFocus={() => root.current}
      onOpenChange={add} onCreated={c => choose(c.channel_id)} />
  </div>;
}
