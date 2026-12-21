import { languageState } from '@/i18n';
import { platformNames, title, type Platform } from './flow';
import { label } from './words';

const clocks = new Map<string, Intl.DateTimeFormat>();

export function ChannelCheck({ platform, verified_at }: { platform: string; verified_at: number }) {
  if (!Object.hasOwn(platformNames, platform) || !Number.isFinite(verified_at)) return null;
  const { resolved } = languageState();
  let clock = clocks.get(resolved);
  if (!clock) {
    clock = new Intl.DateTimeFormat(resolved, { dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' });
    clocks.set(resolved, clock);
  }
  return <span className="inline-flex flex-wrap gap-x-1.5">
    <span>{label('pastCheck', title(platform as Platform))}</span>
    <time className="whitespace-nowrap tabular-nums" dateTime={new Date(verified_at).toISOString()}>
      {clock.format(verified_at)}
    </time>
  </span>;
}
