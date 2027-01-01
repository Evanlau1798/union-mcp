import type { MouseEvent } from 'react';
import type { ChannelKind, ChannelView } from '@/types';
import { nextChannelStep } from '@/components/ChannelRecovery';
import { duplicate } from './FormSteps';
import {
  emptyCfDraft,
  initial,
  isAutoCloudflareChannel,
  loadChannelProgress,
  loadCheckpoint,
  makeDraft,
  matches,
  platforms,
  saveChannelProgress,
  saveCheckpoint,
  type CfDraft,
  type Page,
  type Platform,
  type SetupDraft,
  type Values,
} from './flow';

export type CfKeyReturn = {
  page: 'cf_config' | 'attach';
  reason?: 'expired' | 'missing' | 'forbidden';
};

export const nextPage: Partial<Record<Page, Page>> = {
  activate: 'host', host: 'identity', identity: 'access', access: 'tunnel', tunnel: 'token', token: 'summary', id: 'key',
  key: 'summary', desktop: 'summary', attach: 'check',
};

export function revealDetails({ target, currentTarget }: MouseEvent<HTMLDivElement>) {
  const section = target instanceof Element && target.closest('summary')?.parentElement;
  if (!(section instanceof HTMLDetailsElement) || section.open) return;
  section.addEventListener('toggle', () => requestAnimationFrame(() => {
    if (!section.open || !section.isConnected) return;
    const pane = getComputedStyle(currentTarget).overflowY === 'visible'
      ? currentTarget.closest('.setup-shell') ?? currentTarget : currentTarget;
    const frame = pane.getBoundingClientRect();
    const rect = section.getBoundingClientRect();
    const shift = Math.min(rect.top - frame.top, rect.bottom - frame.bottom + 6);
    if (shift > 0) pane.scrollTop += shift;
  }), { once: true });
}

export function restoredSteps(draft: SetupDraft, channels: ChannelView[]) {
  if (draft.page === 'reuse' && !channels.some(c => matches(c, draft.p))) {
    const fallback: Page = draft.p === 'chatgpt' ? 'route' : draft.p === 'desktop' ? 'desktop' : 'domain';
    return [...draft.trail.slice(0, -1), fallback];
  }
  const guard = draft.kind === 'stdio_openai_tunnel' ? 'id' : 'host';
  const at = draft.trail.indexOf(guard);
  const collision = at >= 0 && duplicate(guard, { form: { ...initial(), ...draft.values }, channels });
  return collision ? draft.trail.slice(0, at + 1) : draft.trail;
}

function resumableProgress(channel: ChannelView) {
  const progress = loadChannelProgress(channel);
  if (progress && Number.isFinite(progress.updatedAt) && matches(channel, progress.platform)) return progress;
}

export function pendingSetupPlatform(channel: ChannelView): Platform | undefined {
  const progress = resumableProgress(channel);
  if (progress && channel.setup_checks && !channel.setup_checks.some(check => check.platform === progress.platform)) {
    return progress.platform;
  }
}

export function rememberedPlatform(resume?: ChannelView): Platform | undefined {
  if (!resume) return;
  if (resume.kind === 'stdio_local') return 'desktop';
  if (resume.kind === 'stdio_openai_tunnel') return 'chatgpt';
  const perChannel = resumableProgress(resume);
  if (perChannel) return perChannel.platform;
  const stored = resume.config.onboarding_platform;
  if (typeof stored === 'string' && (platforms as readonly string[]).includes(stored)) return stored as Platform;
  const cp = loadCheckpoint([resume]);
  if (cp?.channel?.channel_id === resume.channel_id) return cp.draft.p;
  const checked = [...new Set((resume.setup_checks ?? []).map(c => c.platform))];
  if (checked.length === 1 && (platforms as readonly string[]).includes(checked[0])) return checked[0] as Platform;
  if (/^muse(?:\s+\d+)?$/i.test(resume.name)) return 'muse';
  if (/^grok(?:\s+\d+)?$/i.test(resume.name)) return 'grok';
  if (/^gemini(?:\s+\d+)?$/i.test(resume.name)) return 'gemini';
}

export function channelAttachTrail(channel: ChannelView, platform: Platform, progressPage?: Page): Page[] {
  if (platform === 'gemini' && channel.kind === 'http_cloudflare') return ['attach'];
  const recheck = channel.setup_checks?.some(c => c.platform === platform);
  return !nextChannelStep(channel) && !recheck && progressPage === 'check' ? ['attach', 'check'] : ['attach'];
}

export function initialWizardState(params: {
  resume?: ChannelView;
  continueDraft?: boolean;
  draft?: SetupDraft;
  channels: ChannelView[];
}): {
  platform: Platform;
  kind: ChannelKind;
  trail: Page[];
  form: Values;
  cfDraft: CfDraft;
  redirectUriDraft: string;
  created?: ChannelView;
  cfKeyReturn?: CfKeyReturn;
} {
  const { resume, continueDraft, draft, channels } = params;
  const resumedPlatform = rememberedPlatform(resume);
  const channelProgress = resume ? loadChannelProgress(resume,resumedPlatform) : undefined;
  const persisted = continueDraft && !resume ? (draft ? { draft, channel: undefined } : loadCheckpoint(channels)) : undefined;
  const initialDraft = persisted?.draft;
  const platform: Platform = initialDraft?.p ?? resumedPlatform ?? 'chatgpt';
  const kind: ChannelKind = initialDraft?.kind ?? resume?.kind ?? 'stdio_openai_tunnel';
  const created = resume && resumedPlatform ? resume : persisted?.channel;
  let trail: Page[] = ['platform'];
  if (initialDraft) {
    trail = persisted?.channel
      ? (initialDraft.page === 'check' && !(platform === 'gemini' && persisted.channel.kind === 'http_cloudflare') ? ['attach', 'check'] : ['attach'])
      : restoredSteps(initialDraft, channels);
  } else if (resume && resumedPlatform) {
    trail = channelAttachTrail(resume, resumedPlatform, channelProgress?.page);
  }
  return {
    platform,
    kind,
    trail,
    form: { ...initial(), ...initialDraft?.values },
    cfDraft: initialDraft?.cfDraft ?? emptyCfDraft(platform, channels),
    redirectUriDraft: initialDraft?.redirectUriDraft ?? channelProgress?.redirectUriDraft ?? '',
    created,
    cfKeyReturn: initialDraft?.page === 'cf_key' ? { page: 'cf_config' } : undefined,
  };
}

export function persistWizardState(params: {
  open: boolean;
  done: boolean;
  resume?: ChannelView;
  created?: ChannelView;
  channel?: ChannelView;
  page: Page;
  platform: Platform;
  kind: ChannelKind;
  trail: Page[];
  form: Values;
  cfDraft: CfDraft;
  redirectUriDraft: string;
  save: (draft?: SetupDraft) => void;
}) {
  const { open, done, resume, created, channel, page, platform, kind, trail, form, cfDraft, redirectUriDraft, save } = params;
  if (!open || done) return;
  if (channel && (page === 'attach' || page === 'check')) {
    saveChannelProgress(channel, { platform, page, ...(redirectUriDraft ? { redirectUriDraft } : {}) });
    const cp = makeDraft(platform, channel.kind, trail, initial(), {
      cfMode: isAutoCloudflareChannel(channel) ? 'auto' : channel.kind === 'http_cloudflare' ? 'manual' : undefined,
      channel,
      redirectUriDraft,
    });
    saveCheckpoint(cp);
    save(undefined);
    return;
  }
  if (resume || created || page === 'platform') return;
  if (page === 'other' || page === 'route' || page === 'reuse') {
    save(makeDraft(platform, kind, trail, initial()));
    return;
  }
  const cfMode = page === 'cf_key' || page === 'cf_config' ? 'auto'
    : kind === 'http_cloudflare' && ['host', 'identity', 'access', 'tunnel', 'token', 'summary'].includes(page) ? 'manual'
    : undefined;
  const cp = makeDraft(platform, kind, trail, form, {
    cfMode,
    cfDraft: kind === 'http_cloudflare' ? cfDraft : undefined,
  });
  save(cp);
  saveCheckpoint(cp);
}
