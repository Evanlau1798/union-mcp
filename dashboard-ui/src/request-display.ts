import { activityDuration as duration } from '../../src/dashboard-connections';
import { t, languageState } from '@/i18n';
import type { RequestStatus,ChannelView,Activity } from './types';

const clocks = new Map<string, Intl.DateTimeFormat>();
export function formatTime(value: number | Date) {
  const { resolved } = languageState();
  let clock = clocks.get(resolved);
  if (!clock) {
    clock = new Intl.DateTimeFormat(resolved, { timeStyle: 'medium', hourCycle: 'h23' });
    clocks.set(resolved, clock);
  }
  return clock.format(value);
}
export function activityDuration(value: number) {
  if (value < 60000) return duration(value);
  return t('{0}分 {1}秒', Math.floor(value / 60000), Math.floor(value / 1000) % 60);
}

export const requestStatus: Record<RequestStatus, { label: string; dot: string }> = {
  running: { get label() { return t('執行中'); }, dot: 'bg-[#007AFF] dark:bg-[#0A84FF]' },
  completed: { get label() { return t('已完成'); }, dot: 'bg-[#34C759]' },
  blocked_frozen: { get label() { return t('急停阻擋'); }, dot: 'bg-[#FF9500]' },
  blocked_paused: { get label() { return t('已熔斷'); }, dot: 'bg-[#FF9500]' },
  aborted: { get label() { return t('已中止'); }, dot: 'bg-[#FF3B30] dark:bg-[#FF453A]' },
  error: { get label() { return t('失敗'); }, dot: 'bg-[#FF3B30] dark:bg-[#FF453A]' },
};
export function channelColor(ch?:ChannelView){
 return ch?.config.monitoring?.color??(ch?.kind==='http_cloudflare'?'#378CFF':'#A17BFF');
}
export const toolLabel=(r:Pick<Activity,'tool'|'action'>)=>r.action?r.tool+'.'+r.action:r.tool;
export const isSlow=(r:Activity,ch:ChannelView|undefined,threshold=2000,now=Date.now())=>
 (r.duration_ms??(r.status==='running'?now-r.started_at:0))>=(ch?.config.monitoring?.slow_ms??threshold);
export const failed=(r:Activity)=>!['completed','running'].includes(r.status);
