import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { useGeminiCallbackReceipt } from '@/onboarding/setupHistory';
import { useNavigation } from '@/navigation';
import { canManageChannels } from '@/features';
import type { ChannelView, RequestView } from '@/types';
import { progressOf, useSetupSession } from '@/onboarding/SetupSession';
import { loadCheckpoint, type SetupDraft } from '@/onboarding/flow';
import type { GeminiClientAttempts, GeminiClientSession } from '@/onboarding/GeminiClient';
import { GlassDialog, GlassDialogContent } from './liquid-glass/glass-dialog';
import { Wizard } from './ChannelWizard';
import '@/onboarding/setup.css';

export type AddChannelProps = {
  open: boolean;
  first?: boolean;
  continueDraft?: boolean;
  reportToWelcome?: boolean;
  resume?: ChannelView;
  finalFocus?: ComponentProps<typeof GlassDialogContent>['finalFocus'];
  channels: ChannelView[];
  onOpenChange: (open: boolean) => void;
  onCreated: (channel: ChannelView) => void;
  onRequest?: (request: RequestView) => void;
};

export function AddChannelDialog(props: AddChannelProps) {
  return canManageChannels ? <ChannelSetup {...props} /> : null;
}

function ChannelSetup(props: AddChannelProps) {
  const setup = useNavigation()?.entry.setup;
  const geminiReceipt = useGeminiCallbackReceipt(props.open, setup?.flow);
  // Keep duplicate protection through wizard navigation without retaining credentials.
  const geminiAttempts = useRef<GeminiClientAttempts>(new Map());
  // A history step can remount Wizard. Credentials live only within one open flow.
  const geminiSession = useMemo<GeminiClientSession>(() => ({}), [props.open, setup?.flow]);
  useLayoutEffect(() => () => { delete geminiSession.ready; }, [geminiSession]);
  const [locked, lock] = useState(false);
  const [draft, save] = useState<SetupDraft>();
  const { report } = useSetupSession();
  useEffect(() => {
    if (props.open) return;
    const activeDraft = draft ?? loadCheckpoint(props.channels)?.draft;
    if (props.reportToWelcome) report(activeDraft && !activeDraft.channelId ? progressOf(activeDraft) : undefined);
    if (!draft) return;
    const timer = window.setTimeout(() => save(undefined), 30 * 60_000);
    return () => window.clearTimeout(timer);
  }, [props.open, props.reportToWelcome, props.channels, draft, report]);
  return <GlassDialog open={props.open} onOpenChange={open => { if (!locked) props.onOpenChange(open); }}>
    <GlassDialogContent finalFocus={props.finalFocus} tint={0.94} className="setup-dialog">
      <Wizard key={setup?.revision} {...props} lock={lock} draft={draft} save={save} geminiReceipt={geminiReceipt} geminiAttempts={geminiAttempts.current} geminiSession={geminiSession} />
    </GlassDialogContent>
  </GlassDialog>;
}
