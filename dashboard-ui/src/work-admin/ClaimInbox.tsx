import { useEffect, useState } from 'react';
import { CopyButton } from '@/components/CopyButton';
import { GlassButton } from '@/components/liquid-glass';
import { chip, platformLabel } from './AgentForms';
import { w } from './labels';
import { useBefore } from './Delivery';
import { inboxLabel as text } from './inboxWords';

export type Claim = {id?:string;expires_at?:number;discovered_at?:number};
export type Code = {id:string;code:string;expires_at:number};

export function ClaimInbox({platform, claim, issue}: {
  platform: string; claim: Claim; issue: () => Promise<Code|undefined>;
}) {
  const [secret, setSecret] = useState<Code>();
  const fresh = useBefore(claim.expires_at);
  useEffect(() => {
    if (!fresh || secret?.id !== claim.id) setSecret(undefined);
  }, [fresh, secret, claim.id]);
  return <details className="bot-claim" open={!!claim.id || !!claim.discovered_at || undefined}>
    <summary className="font-medium">{text(claim.id || claim.discovered_at ? 'activate' : 'afterLogin')}</summary>
    <div className="grid min-w-0 grid-cols-1 gap-2">
    <p>{text('challenge',platformLabel(platform))}</p>
    {secret && secret.id === claim.id && fresh ? <>
      <CopyButton compact label={text('copy')} value={text('prompt',secret.code)} className="justify-self-start" />
      <p className="muted text-xs" role="status">{w('到期時間')} · {new Date(secret.expires_at).toLocaleTimeString()}</p>
    </> : <>
      {claim.id && !fresh && <p role="status">{text('stale')}</p>}
      <GlassButton {...chip} className="chip primary justify-self-start" onClick={async () => setSecret(await issue())}>
        {text(claim.id ? 'newCode' : 'issueCode')}
      </GlassButton>
    </>}
    </div>
  </details>;
}
