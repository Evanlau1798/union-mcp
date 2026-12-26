import { workEnabled } from '@/features';
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { GlassButton, GlassCard } from '@/components/liquid-glass';
import { loadCheckpoint, title, type Page, type Platform, type SetupDraft } from './flow';
import { label } from './words';
import { cfLabel } from './cfAutoWords';

// Mounted with the signed-in console. Only a title and step are shared outside the wizard.
type Progress = { name: string; platform: Platform; page: Page; tunnel: boolean };
const SetupContext = createContext<{
  progress?: Progress;
  report: (value?: Progress) => void;
}>({report: () => {}});

export function SetupSession({ children }: { children: ReactNode }) {
  const [progress, report] = useState<Progress | undefined>(() => {
    const saved = loadCheckpoint([]);
    return saved && !saved.draft.channelId ? progressOf(saved.draft) : undefined;
  });
  const state = useMemo(() => ({progress, report}), [progress]);
  return <SetupContext.Provider value={state}>{children}</SetupContext.Provider>;
}

export const useSetupSession = () => useContext(SetupContext);

export function progressOf(draft?: SetupDraft): Progress | undefined {
  if (!draft?.page) return;
  const name = draft.values.name.trim() || draft.cfDraft?.channelName?.trim() || '';
  return { name, platform: draft.p, page: draft.page,
    tunnel: draft.kind === 'stdio_openai_tunnel' };
}

export function progressTitle(progress: Progress) {
  const {name, platform, page, tunnel} = progress;
  const step = captions(platform, tunnel, false)[page];
  return [name, title(platform), step !== title(platform) && step].filter(Boolean).join(' · ');
}

export function captions(platform: Platform, tunnel: boolean, resume: boolean) {
  return {
    platform:label(resume ? 'existingPlatform' : 'platform'), other: label('other'),
    route:label('chooseRoute'), reuse:label('chooseExisting'), domain:label('domain'), missing:label('domain'),
    zone:label('zone'), activate:label('install', 'Cloudflare'), cf_key:cfLabel('keyTitle'), cf_config:cfLabel('configTitle'), host:label('host'), identity:label('identity'),
    access:label('accessInfo'), tunnel:label('route'), token:label('token'), id:label('startTunnel'), key:label('key'),
    desktop:label('desktop'), summary:label('summary'),
    attach:tunnel ? label('addPlugin') : label('clientLink', title(platform)),
    check:label('verify', title(platform)),
  } satisfies Record<Page, string>;
}

export function FirstConnection({ start, later }: { start: (resume: boolean) => void; later: () => void }) {
  const {progress} = useSetupSession();
  return (
    <div className="page-scroll h-full overflow-y-auto px-4 sm:px-6">
      <div className="mx-auto flex min-h-full max-w-2xl flex-col justify-center py-5 md:pb-16">
        <GlassCard material="tinted" className="panel intro-connect">
          <span className="intro-mark"><img src="/union.svg?v=2" width="58" height="58" alt="" /></span>
          <h1 className="text-balance text-[clamp(1.6rem,3vw,2.2rem)] leading-tight font-semibold tracking-tight">{label('welcome')}</h1>
          <p className="muted min-w-0 max-w-md text-[15px] leading-relaxed wrap-anywhere">
            {progress ? progressTitle(progress) : label('intro')}
          </p>
          {workEnabled && !progress && <p className="muted max-w-md text-sm">{label('localTip')}</p>}
          <div className="mt-3 flex flex-wrap justify-center gap-2.5">
            <GlassButton pull={false} material="tinted" className="min-h-11! bg-[#007aff] px-6! text-white" aria-haspopup="dialog" onClick={() => start(!!progress)}>
              {label(progress ? 'resume' : 'begin')}
            </GlassButton>
            {progress && <GlassButton pull={false} material="tinted" className="chip min-h-11! px-5!"
              aria-haspopup="dialog" onClick={() => start(false)}>{label('pickService')}</GlassButton>}
            <GlassButton pull={false} material="tinted" className="chip min-h-11! px-6!" onClick={later}>{label('later')}</GlassButton>
          </div>
        </GlassCard>
      </div>
    </div>
  );
}
