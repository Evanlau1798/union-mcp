import {useState, type ReactNode } from 'react';
import { ArrowRight01Icon, ComputerTerminal01Icon, Globe02Icon, Link01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ChannelKind, ChannelView } from '@/types';
import { Avatar } from '@/work-admin/Avatar';
import geminiLogo from './gemini-color.svg';
import { nextChannelStep } from '@/components/ChannelRecovery';
import { FieldLink } from '@/components/ChannelSetup';
import { clearCheckpoint, loadCheckpoints, matches, names, platforms, title, type Page, type Platform, type SetupDraft } from './flow';
import { label } from './words';
import { cfLabel } from './cfAutoWords';
import { progressOf, progressTitle } from './SetupSession';

export function Choice({ name, hint, icon, onClick }: {
  name: string; hint?: string; icon?: ReactNode; onClick: () => void;
}) {
  return <button type="button" className="connection-choice" onClick={onClick}>
    {icon ? <span className="connection-symbol">{icon}</span> : <span />}
    <span className="grid min-w-0 gap-1">
      <strong className="text-[15px] leading-snug font-semibold">{name}</strong>
      {hint && <span className="muted text-balance text-[13px] leading-snug">{hint}</span>}
    </span>
    <HugeiconsIcon icon={ArrowRight01Icon} size={16} className="muted" />
  </button>;
}

function symbol(icon: typeof Globe02Icon) {
  return <HugeiconsIcon icon={icon} size={22} />;
}

function logo(p: Platform) {
  if (p === 'other') return symbol(Globe02Icon);
  if (p === 'desktop') return symbol(ComputerTerminal01Icon);
  return <span className="setup-brand" data-monochrome={p === 'chatgpt' || p === 'grok' || undefined}>
    {p === 'gemini' ? <img alt="" src={geminiLogo} /> : <Avatar agent={{ name: title(p) }} />}
  </span>;
}

export function Choices({
  page, platform, channels, resume, go, select, useChannel, choose, startCfAuto, resumeDraft, draft,
}: {
  draft?: SetupDraft;
  page: Page;
  platform: Platform;
  channels: ChannelView[];
  resume?: ChannelView;
  go: (step: Page) => void;
  select: (p: Platform) => void;
  useChannel: (p: Platform, channel: ChannelView) => void;
  choose: (p: Platform, kind: ChannelKind, step?: Page) => void;
  startCfAuto: () => void;
  resumeDraft: (saved: { draft: SetupDraft; channel?: ChannelView }) => void;
}) {
  const [reset,setReset]=useState<Platform>();
  const persisted=resume?[]:loadCheckpoints(channels);
  const savedSlots=draft&&!resume&&!persisted.some(s=>s.draft.p===draft.p&&s.draft.channelId===draft.channelId)
    ? [{draft,channel:undefined},...persisted] : persisted;
  function enterPlatform(p: Platform) {
    // The other-platforms card opens a menu shared by two independent drafts.
    if (p === 'other' && page === 'platform') return select(p);
    const pending = savedSlots.find(slot => !slot.draft.channelId && slot.draft.p === p &&
      !['platform','reuse','route','other'].includes(slot.draft.page));
    if (pending) resumeDraft(pending);
    else select(p);
  }
  const reusable = channels.filter(c => matches(c, platform));
  const pending = reusable.some(nextChannelStep);
  const cloud = channels.some(c => matches(c, 'other'));
  const other = <Choice name="Cloudflare" hint={label(platform === 'chatgpt' ? 'chatCloudflareHint' : 'remoteHint')} icon={symbol(Globe02Icon)}
    onClick={() => choose(platform, 'http_cloudflare')} />;
  const tunnel = <Choice name="OpenAI Tunnel" hint={label('tunnelHint')} icon={logo('chatgpt')}
    onClick={() => choose('chatgpt', 'stdio_openai_tunnel')} />;
  const offerTunnel = platform === 'chatgpt' && !channels.some(c => c.kind === 'stdio_openai_tunnel' && matches(c, platform));
  switch (page) {
    case 'platform':
      return <>
        <p className="muted">{label('platformHint')}</p>
        {savedSlots.filter(s=>s.draft.page!=='platform').map(saved=>{
          const progress=progressOf(saved.draft);
          const subtitle=saved.channel?nextChannelStep(saved.channel)??label('verify',title(saved.draft.p)):progress?.name?progressTitle({...progress,name:''}):undefined;
          const p=saved.draft.p;
          return <div key={JSON.stringify([p,saved.draft.channelId])} className="grid gap-1"><button type="button" className="setup-draft" onClick={() => resumeDraft(saved)}>
          <span className="grid min-w-0 gap-1 wrap-anywhere">
            {saved.channel ? label('continueChannel', saved.channel.name) :
              progress ? label('continueChannel', progress.name || progressTitle(progress)) :
              label('restartDraft', title(saved.draft.p) + ' · ' + names[saved.draft.kind])}
            {subtitle && <span className="muted text-[13px] leading-snug">{subtitle}</span>}
          </span>
          <HugeiconsIcon aria-hidden icon={ArrowRight01Icon} size={16} className="muted" />
        </button>
          {!saved.channel&&<div className="flex flex-wrap justify-end gap-2 text-[13px]">
            {reset===p?<><span role="alert">{label('restartDraft',title(p))}</span>
              <button type="button" className="setup-link" onClick={()=>setReset(undefined)}>{label('keepDraft')}</button>
              <button type="button" className="setup-link" onClick={()=>{clearCheckpoint({p});setReset(undefined);select(p)}}>{label('discardDraft')}</button>
            </>:<button type="button" className="setup-link" onClick={()=>setReset(p)}>{label('restart')}</button>}
          </div>}
        </div>;})}
        <div className="connection-choices">
          {platforms.map(p => <Choice key={p} name={title(p)} icon={logo(p)}
            hint={resume ? undefined : label(p === 'other' ? 'otherHint' : p === 'chatgpt' ? 'chatHint' : cloud ? 'reuseHint' : 'remoteHint')}
            onClick={() => enterPlatform(p)} />)}
        </div>
      </>;
    case 'other':
      return <div className="connection-choices">
        <Choice name={label('web')} icon={logo('other')} hint={label(cloud ? 'reuseHint' : 'remoteHint')} onClick={() => enterPlatform('other')} />
        <Choice name={label('desktop')} icon={logo('desktop')} hint={label('desktopInfo')} onClick={() => enterPlatform('desktop')} />
      </div>;
    case 'reuse':
      return <>
        <p className="muted">{pending ? label('reusePending') : label('reuseInfo', title(platform))}</p>
        <div className="connection-choices">
          {reusable.map(c => {
            const step = nextChannelStep(c);
            const verified = c.setup_checks?.some(row => row.platform === platform);
            const status = step ?? (verified ? label('pastCheck', title(platform)) : label('notVerified'));
            const destination = c.kind === 'http_cloudflare' ? c.config.public_url : names[c.kind];
            return <Choice key={c.channel_id} name={label(step ? 'continueChannel' : 'useExisting', c.name)}
              hint={c.name === destination ? status : destination + ' · ' + status}
              icon={symbol(Link01Icon)} onClick={() => useChannel(platform, c)} />;
          })}
          {offerTunnel && tunnel}
        </div>
        <button type="button" className="setup-link" onClick={() => platform === 'chatgpt' && !offerTunnel ? go('route') :
          choose(platform, platform === 'desktop' ? 'stdio_local' : 'http_cloudflare')}>{label('new')}</button>
      </>;
    case 'route':
      return <div className="connection-choices">
        <div className="setup-recommend">
          <small>{label('routePassiveBadge')}</small>
          {tunnel}
        </div>
        <div className="setup-recommend">
          <small>{label('routeActiveBadge')}</small>
          {other}
        </div>
      </div>;
    case 'domain':
      return <>
        <p>{label('domainWhy', title(platform))}</p>
        <div className="connection-choices">
          <Choice name={label('yes')} onClick={() => go('zone')} />
          <Choice name={label('no')} onClick={() => go('missing')} />
          <Choice name={label('unsure')} hint={label('domainCheck')} onClick={() => go('missing')} />
        </div>
      </>;
    case 'missing':
      return <>
        <p>{label('domainCheck')}</p>
        <p className="muted">{label('domainMissing')}</p>
        <button className="setup-link" type="button" onClick={() => enterPlatform('chatgpt')}>{label('switchChat')} →</button>
      </>;
    case 'zone':
    case 'activate':
      return <>
        <p>{label(page === 'zone' ? 'zoneCheck' : 'zoneHelp')}</p>
        <FieldLink field="domains" />
        {page === 'zone' ? <div className="connection-choices">
          <div className="setup-recommend">
            <small>{label('recommended')}</small>
            <Choice name={cfLabel('autoChoice')} hint={cfLabel('autoHint')} onClick={startCfAuto} />
          </div>
          <Choice name={cfLabel('manualChoice')} hint={cfLabel('manualHint')} onClick={() => go('host')} />
          <Choice name={label('no') + ' / ' + label('unsure')} onClick={() => go('activate')} />
        </div> : <p className="muted">{label('pendingZone')}</p>}
      </>;
  }
  return null;
}
