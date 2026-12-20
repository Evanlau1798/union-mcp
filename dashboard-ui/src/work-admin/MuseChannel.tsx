import { useContext, useRef, useState } from 'react';
import { t } from '@/i18n';
import { AvailableChannels, ChannelRecovery } from '@/components/ChannelRecovery';
import { emptyWake, WakeFields, wakeFields } from '@/components/ChannelSetup';
import { channelText } from '@/components/channelCopy';
import { GlassButton } from '@/components/liquid-glass';
import { chip } from './AgentForms';
import { pairText as say } from './pairCopy';

// Edit only the missing notification endpoint, never the Access identity or the tunnel token.
export function MuseChannel({ origin }: { origin?: string }) {
  const { channels, edit } = useContext(AvailableChannels);
  const [expanded, expand] = useState(false);
  const [wake, setWake] = useState(emptyWake);
  const [error, report] = useState('');
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const eligible = channels.filter(c => c.kind === 'http_cloudflare' && c.managed
    && c.config.public_url === origin && !c.config.imported_from_autostart);
  if (!origin || !edit || eligible.length !== 1) return <p>{say('noReceiver')}</p>;
  const channel = eligible[0];
  if (channel.config.wake_origin) return <>
    <ChannelRecovery key={channel.channel_id} channel={channel}/>
    <p>{say('receiverWaiting')}</p>
  </>;
  return <div className="grid min-w-0 gap-2">
    <p><bdi>{channel.name}</bdi> · {origin}</p>
    <GlassButton {...chip} type="button" disabled={saving} aria-expanded={expanded}
      className="chip link justify-self-start" onClick={() => expand(!expanded)}>{say('setupWake')}</GlassButton>
    {expanded && <form className="grid min-w-0 gap-2" onSubmit={async event => {
      event.preventDefault();
      event.stopPropagation();
      if (pending.current) return;
      const settings = wakeFields(wake, origin, String(channel.config.port));
      if (!settings?.wake_origin) { report(channelText('invalidWake')); return; }
      pending.current = true;
      setSaving(true);
      try { await edit(channel.channel_id, settings); }
      catch { report(t('修改通道失敗')); }
      finally { pending.current = false; setSaving(false); }
    }}>
      <fieldset className="min-w-0" disabled={saving}>
        <WakeFields expanded value={wake} onChange={value => { report(''); setWake(value); }}/>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <GlassButton {...chip} type="submit" disabled={saving || !wake.origin.trim()}
        className="chip primary justify-self-end">{t('確認儲存')}</GlassButton>
    </form>}
  </div>;
}
