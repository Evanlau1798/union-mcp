import { useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { NavigationContext, type SetupFlow, type SetupLocation } from '@/navigation';
import { makeDraft, initial, emptyCfDraft, type Page, type Platform, type Values, type CfDraft } from './flow';
import { initialWizardState, restoredSteps } from './wizardState';
import type { ChannelKind, ChannelView } from '@/types';

type Options=Parameters<typeof initialWizardState>[0];

export type CallbackReceipt = { key: string; uris: string[]; uri?: string };

export function useGeminiCallbackReceipt(open: boolean, flow?: SetupFlow) {
  // Browser navigation remounts each wizard step. The receipt belongs to the open dialog.
  const scope = useMemo(() => ({ open, flow }), [open, flow]);
  const active = useRef<typeof scope | undefined>(undefined);
  const [saved, setSaved] = useState<{ scope: typeof scope; receipt: CallbackReceipt }>();
  useLayoutEffect(() => {
    active.current = scope;
    setSaved(undefined);
    return () => { active.current = undefined; };
  }, [scope]);

  function remember(receipt?: CallbackReceipt) {
    if (open && active.current === scope) setSaved(receipt ? { scope, receipt } : undefined);
  }
  return [saved?.scope === scope ? saved.receipt : undefined, remember] as const;
}

function restore(step:SetupLocation|undefined, options:Options){
  const draft=step?.draft;
  if(!draft)return initialWizardState(options);
  const created=draft.channelId?options.channels.find(c=>c.channel_id===draft.channelId&&c.created_at===draft.channelCreatedAt):undefined;
  if(draft.channelId&&!created)return initialWizardState({channels:options.channels});
  return {
    platform:draft.p,kind:draft.kind,created,
    trail:restoredSteps(draft,options.channels),
    form:{...initial(),...draft.values},
    cfDraft:draft.cfDraft??emptyCfDraft(draft.p,options.channels),
    redirectUriDraft:draft.redirectUriDraft??'',
    cfKeyReturn:draft.page==='cf_key'?{page:created?'attach' as const:'cf_config' as const}:undefined,
  };
}

export function useWizardBoot(options:Options){
  const nav=useContext(NavigationContext);
  const [boot]=useState(()=>restore(nav?.entry.setup,options));
  return boot;
}

export function useSetupHistory(open:boolean,locked:boolean,done:boolean,platform:Platform,kind:ChannelKind,
    trail:Page[],form:Values,cfDraft:CfDraft,channel:ChannelView|undefined,redirectUriDraft:string){
  const nav=useContext(NavigationContext);
  const flow=nav?.entry.setup?.flow;
  const save=nav?.saveStep;
  useLayoutEffect(()=>{
    if(!flow||!open||!save)return;
    flow.locked=locked;
    // Store only the existing allow-listed draft. In particular, going forward to
    // a summary that requires a secret must request that secret again.
    save(flow,makeDraft(platform,kind,trail,form,{cfDraft,channel,redirectUriDraft}),trail,done);
    return ()=>{flow.locked=false;};
  },[flow,save,open,locked,done,platform,kind,trail,form,cfDraft,channel,redirectUriDraft]);
  return flow;
}
