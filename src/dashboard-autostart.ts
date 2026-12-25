import type { DashboardChannelManager, DashboardChannelView } from './dashboard-channels.js';
import type { TelemetryStore } from './telemetry-store.js';

function requiresChannelSecret(channel: DashboardChannelView): boolean {
  if (channel.kind === 'stdio_openai_tunnel') return true;
  if (channel.kind === 'http_cloudflare') {
    return channel.service_names.some(name => name === 'cloudflare' || name.startsWith('cloudflare-tunnel'));
  }
  return false;
}

export function shouldAutoStartChannel(channel: DashboardChannelView): boolean {
  if (!channel.managed || channel.kind === 'stdio_local') return false;
  if (!channel.autostart || channel.paused) return false;
  if (channel.service_names.length === 0) return false;
  if (requiresChannelSecret(channel) && !channel.secret_status?.configured) return false;
  if (channel.service_statuses.some(st => st.ambiguous)) return false;
  if (channel.service_statuses.length === 0) return true;
  return channel.service_statuses.some(st => !st.running);
}

export async function startAutostartChannels(params: {
  store: TelemetryStore;
  channels: DashboardChannelManager;
  isClosing?: () => boolean;
  onChannelStarted?: () => void;
}): Promise<{ started: string[]; skipped: string[]; failed: string[] }> {
  const started: string[] = [];
  const skipped: string[] = [];
  const failed: string[] = [];
  if (params.isClosing?.()) return { started, skipped, failed };
  if (params.store.getControlState().global_freeze) {
    return { started, skipped: params.store.listChannels().map(c => c.channel_id), failed };
  }
  let views: DashboardChannelView[];
  try {
    views = (await params.channels.listChannelViews(true)).channels;
  } catch {
    return { started, skipped, failed };
  }
  for (const ch of views) {
    if (params.isClosing?.() || params.store.getControlState().global_freeze) break;
    if (!shouldAutoStartChannel(ch)) {
      skipped.push(ch.channel_id);
      continue;
    }
    try {
      await params.channels.controlChannelServices(ch.channel_id, 'start');
      started.push(ch.channel_id);
      params.onChannelStarted?.();
    } catch {
      failed.push(ch.channel_id);
    }
  }
  return { started, skipped, failed };
}
