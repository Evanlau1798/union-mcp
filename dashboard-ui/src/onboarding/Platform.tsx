import type { ReactNode } from 'react';
import type { ChannelView } from '@/types';
import { ArchiveDownload } from '@/components/ChatGPTSetup';
import { CopyButton } from '@/components/CopyButton';
import { MusePermission } from '@/components/MusePermission';
import { canExport } from '@/components/chatgptArchive';
import { clientSettings } from '@/components/ConnectionGuide';
import { FieldLink, OfficialLink } from '@/components/ChannelSetup';
import { connectText as say } from '@/components/connectionCopy';
import { StepExample } from './StepExample';
import { Transfer } from './FormSteps';
import { label } from './words';
import { callbackMode } from './cfReceipt';
import { cfLabel } from './cfAutoWords';
import { title, type Platform } from './flow';

const service = {
  chatgpt: 'https://chatgpt.com/', muse: 'https://muse.ai/', grok: 'https://grok.com/', gemini: 'https://gemini.google.com/',
  desktop: undefined, other: undefined,
};
export function Launch({platform, configure}: { platform: Platform; configure?: boolean }) {
  const url = configure && platform === 'chatgpt' ? 'https://chatgpt.com/plugins' :
    configure && platform === 'grok' ? 'https://grok.com/connectors' :
    configure && platform === 'gemini' ? 'https://gemini.google.com/customize/connectors' : service[platform];
  if (!url) return null;
  const route = !configure ? undefined : platform === 'chatgpt' ? say('plugins') :
    platform === 'grok' ? 'Connectors' : platform === 'gemini' ? 'Settings → Connectors' : undefined;
  return <OfficialLink className="setup-link" url={url} route={route}>
    {configure && platform === 'chatgpt' ? say('plugins') :
      configure && platform === 'gemini' ? label('geminiConnectors') : label('open', title(platform))}
  </OfficialLink>;
}

export function PlatformSetup({
  platform, channel, autoRedirect, onEnableAutoRedirect, confirmedUris,
}: {
  platform: Platform; channel: ChannelView; confirmedUris?: string[]; autoRedirect?: ReactNode; onEnableAutoRedirect?: () => void;
}) {
  if (channel.kind === 'stdio_openai_tunnel') {
    const id = channel.config.tunnel_id;
    return <>
      <Launch platform={platform} configure />
      <div className="setup-tunnel-pair">
        <ol className="setup-plugin-steps">
          <li>
            <p>{label('choosePlugin')}</p>
            <Transfer name={label('pluginName')} value="Union MCP" />
          </li>
          <li>
            <p>{label('pluginManual')}</p>
            <Transfer name="Tunnel ID" value={String(id)} />
          </li>
          <li>
            <p>{label('tunnelAuth')}</p>
            <p className="font-medium">{label('pluginConnect')}</p>
          </li>
        </ol>
        <StepExample name="chatgpt-tunnel" />
      </div>
      <details>
        <summary>{label('pluginHelp')}</summary>
        <p>{label('pluginPermissions')}</p>
        <FieldLink field="tunnel_id" />
      </details>
      {canExport(id) && <details>
        <summary>{label('pluginFallback')}</summary>
        <div className="grid justify-items-start gap-2">
          <p>{label('pluginZip')}</p>
          <ArchiveDownload id={id} />
          <StepExample name="chatgpt-add" />
        </div>
      </details>}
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
  if (platform === 'chatgpt') {
    return <>
      <Launch platform={platform} configure />
      <ol className="setup-plugin-steps">
        <li>
          <p>{label('chatWeb')}</p>
          <Transfer name={label('mcpServerUrl')} value={settings} />
        </li>
        <li><p>{label('chatWebOAuth')}</p></li>
        <li><p>{label(callbackMode(confirmedUris)==='wildcard' ? 'chatWebAutoCb' : 'chatWebManualCb')}</p></li>
      </ol>
      {autoRedirect ?? <details open>
        <summary>{label('callback')}</summary>
        {onEnableAutoRedirect && (
          <button type="button" className="setup-link mb-2 text-[13px]" onClick={onEnableAutoRedirect}>
            {cfLabel('useApiCallback')} →
          </button>
        )}
        <p>{label('exact')}</p>
        <FieldLink field="audience" />
      </details>}
    </>;
  }
  if (platform === 'gemini') {
    return <>
      <Launch platform={platform} configure />
      <ol className="setup-plugin-steps">
        <li>
          <p>{label('gemini')}</p>
          <Transfer name={label('mcpServerUrl')} value={settings} />
        </li>
        <li><p>{label('geminiOAuthNote')}</p></li>
        <li><p>{label('geminiCallbackNote')}</p></li>
      </ol>
      {autoRedirect ?? <details>
        <summary>{label('callback')}</summary>
        {onEnableAutoRedirect && (
          <button type="button" className="setup-link mb-2 text-[13px]" onClick={onEnableAutoRedirect}>
            {cfLabel('useApiCallback')} →
          </button>
        )}
        <p>{label('exact')}</p>
        <FieldLink field="audience" />
      </details>}
    </>;
  }
  return <>
    <p>{label(platform === 'desktop' || platform === 'other' ? 'linkWeb' : platform, title(platform))}</p>
    {platform === 'muse' ? <>
      <div className="setup-actions">
        <CopyButton compact label={label('privateChat')} value={label('museInvite',settings)} />
        <Launch platform={platform} configure />
      </div>
      <details><summary>{label('inspectPrompt')}</summary><p className="select-text">{label('museInvite',settings)}</p></details>
      <MusePermission url={channel.config.public_url} />
    </> : <>
      <Launch platform={platform} configure />
      <Transfer name="MCP URL" value={settings} />
    </>}
    {autoRedirect ?? <details>
      <summary>{label('callback')}</summary>
      {onEnableAutoRedirect && (
        <button type="button" className="setup-link mb-2 text-[13px]" onClick={onEnableAutoRedirect}>
          {cfLabel('useApiCallback')} →
        </button>
      )}
      <p>{label('exact')}</p>
      <FieldLink field="audience" />
    </details>}
  </>;
}
