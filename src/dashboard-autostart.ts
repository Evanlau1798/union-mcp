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
  canRun?: () => boolean;
  runExclusive?: <T>(work: () => Promise<T>) => Promise<T>;
  onChannelStarted?: () => void;
}): Promise<{ started: string[]; skipped: string[]; failed: string[] }> {
  const started: string[] = [];
  const skipped: string[] = [];
  const failed: string[] = [];
  const active = () => !params.isClosing?.() && (params.canRun?.() ?? true) && !params.store.getControlState().global_freeze;
  if (!active()) {
    return { started, skipped: params.store.listChannels().map(c => c.channel_id), failed };
  }
  let views: DashboardChannelView[];
  try {
    views = (await params.channels.listChannelViews(true)).channels;
  } catch {
    return { started, skipped, failed };
  }
  for (const ch of views) {
    if (!active()) break;
    if (!shouldAutoStartChannel(ch)) {
      skipped.push(ch.channel_id);
      continue;
    }
    const exec = async (): Promise<'started' | 'skipped'> => {
      if (!active()) return 'skipped';
      const fresh = params.store.getChannel(ch.channel_id);
      if (!fresh || !fresh.managed || !fresh.autostart || fresh.paused) return 'skipped';
      await params.channels.controlChannelServices(ch.channel_id, 'start');
      return 'started';
    };
    try {
      const outcome = await (params.runExclusive ? params.runExclusive(exec) : exec());
      if (outcome === 'started') {
        started.push(ch.channel_id);
        params.onChannelStarted?.();
      } else {
        skipped.push(ch.channel_id);
      }
    } catch {
      failed.push(ch.channel_id);
    }
  }
  return { started, skipped, failed };
}
