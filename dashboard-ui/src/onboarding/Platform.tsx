import type { ChannelView } from '@/types';
import { ArchiveDownload } from '@/components/ChatGPTSetup';
import { canExport } from '@/components/chatgptArchive';
import { clientSettings } from '@/components/ConnectionGuide';
import { FieldLink, OfficialLink } from '@/components/ChannelSetup';
import { connectText as say } from '@/components/connectionCopy';
import { StepExample } from './StepExample';
import { Transfer } from './FormSteps';
import { label } from './words';
import { title, type Platform } from './flow';

const service = {
  chatgpt: 'https://chatgpt.com/', muse: 'https://muse.ai/', grok: 'https://grok.com/', gemini: 'https://gemini.google.com/',
  desktop: undefined, other: undefined,
};
export function Launch({platform, configure}: { platform: Platform; configure?: boolean }) {
  const url = configure && platform === 'chatgpt' ? 'https://chatgpt.com/plugins' :
    configure && platform === 'grok' ? 'https://grok.com/connectors' : service[platform];
  if (!url) return null;
  const route = !configure ? undefined : platform === 'chatgpt' ? say('plugins') :
    platform === 'grok' ? 'Connectors' : undefined;
  return <OfficialLink className="setup-link" url={url} route={route}>
    {configure && platform === 'chatgpt' ? say('plugins') : label('open', title(platform))}
  </OfficialLink>;
}

export function PlatformSetup({ platform, channel }: { platform: Platform; channel: ChannelView }) {
  if (channel.kind === 'stdio_openai_tunnel') {
    const id = channel.config.tunnel_id;
    const manual = <>
      <p>{label('pluginManual')}</p>
      <StepExample name="chatgpt-tunnel" />
      <p>{label('tunnelAuth')}</p>
      <Transfer name={label('pluginName')} value="Union MCP" />
      <Transfer name="Tunnel ID" value={String(id)} />
    </>;
    return <>
      {canExport(id) ? <>
        <p>{label('choosePlugin')}</p>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <ArchiveDownload id={id} /><Launch platform={platform} configure />
        </div>
        <StepExample name="chatgpt-add" />
        <p className="muted text-[13px]">{label('pluginZip')}</p>
        <details><summary>{label('pluginFallback')}</summary>{manual}</details>
      </> : <><Launch platform={platform} configure />{manual}</>}
    </>;
  }
  const settings = clientSettings(channel);
  if (!settings) return <p role="alert">{label('unavailable')}</p>;
  if (channel.kind === 'stdio_local') return <>
    <p>{say('paste')}</p>
    <Transfer name={label('settingsJson')} value={settings} />
    <details><summary>{say('appSettings')}</summary>
      <dl className="grid gap-1 rounded-xl bg-(--wash) p-3 text-[13px]">
        <dt className="font-semibold">Claude Desktop</dt>
        <dd>{say('claudeMenu')}<code className="block select-text">%APPDATA%\Claude\claude_desktop_config.json</code></dd>
        <dt className="mt-2 font-semibold">Cursor</dt>
        <dd>{say('cursorPath')}<code className="block select-text">.cursor/mcp.json</code></dd>
      </dl>
    </details>
  </>;
  return <>
    <p>{label(platform === 'chatgpt' ? 'chatWeb' : platform === 'desktop' || platform === 'other' ? 'linkWeb' : platform, title(platform))}</p>
    <Launch platform={platform} configure />
    {platform === 'muse' && <Transfer name={label('privateChat')} value={label('museInvite',settings)} />}
    <Transfer name="MCP URL" value={settings} />
    <details open={platform === 'chatgpt' || platform === 'muse'}>
      <summary>{label('callback')}</summary>
      <p>{label('exact')}</p>
      <FieldLink field="audience" />
    </details>
  </>;
}
