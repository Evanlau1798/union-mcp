import type { RequestStatus,ChannelView,Activity } from './types';

export const formatTime = new Intl.DateTimeFormat('zh-TW', { timeStyle: 'medium', hour12: false }).format;

export const requestStatus: Record<RequestStatus, { label: string; dot: string }> = {
  running: { label: '執行中', dot: 'bg-[#007AFF] dark:bg-[#0A84FF]' },
  completed: { label: '已完成', dot: 'bg-[#34C759]' },
  blocked_frozen: { label: '急停阻擋', dot: 'bg-[#FF9500]' },
  blocked_paused: { label: '已熔斷', dot: 'bg-[#FF9500]' },
  aborted: { label: '已中止', dot: 'bg-[#FF3B30] dark:bg-[#FF453A]' },
  error: { label: '失敗', dot: 'bg-[#FF3B30] dark:bg-[#FF453A]' },
};
export function channelColor(ch?:ChannelView){
 return ch?.config.monitoring?.color??(ch?.kind==='http_cloudflare'?'#378CFF':'#A17BFF');
}
export const toolLabel=(r:Pick<Activity,'tool'|'action'>)=>r.action?r.tool+'.'+r.action:r.tool;
export const isSlow=(r:Activity,ch:ChannelView|undefined,threshold=2000,now=Date.now())=>
 (r.duration_ms??(r.status==='running'?now-r.started_at:0))>=(ch?.config.monitoring?.slow_ms??threshold);
export const failed=(r:Activity)=>!['completed','running'].includes(r.status);
