import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { ConnectionTask } from '../../../src/dashboard-connections';
import type { ChannelView, RequestView } from '@/types';
import { channelColor } from '@/request-display';
import { GlassButton } from './liquid-glass';

const Clock = createContext(0);

// Share one timer across the list. Only elapsed labels subscribe to ticks.
function LiveClock({ timestamp, ticking, children }: { timestamp: number; ticking: boolean; children: ReactNode }) {
  const [now, setNow] = useState(timestamp);
  useEffect(() => {
    if (!ticking) return;
    const origin = performance.now();
    let timer: number;
    const update = () => setNow(timestamp + performance.now() - origin);
    function resume() {
      window.clearInterval(timer);
      if (document.hidden) return;
      update();
      timer = window.setInterval(update, 1000);
    }
    resume();
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [timestamp, ticking]);
  return <Clock.Provider value={Math.max(timestamp, now)}>{children}</Clock.Provider>;
}

function Elapsed({ start, threshold }: { start: number; threshold: number }) {
  const ms = Math.max(0, Math.floor(useContext(Clock) - start));
  const seconds = Math.floor(ms / 1000);
  const duration = seconds < 60 ? seconds + ' 秒' : Math.floor(seconds / 60) + ' 分 ' + seconds % 60 + ' 秒';
  return (
    <span className={'tabular-nums ' + (ms >= threshold ? 'text-amber-700 dark:text-amber-400' : 'muted')}>
      <span className="sr-only">{ms >= threshold ? '慢請求，' : ''}已經過</span>{duration}
    </span>
  );
}

export const stageNames = { queued: '排隊中', processing: 'MCP 處理中', downstream: '下游執行中' };

type Props = {
  tasks: ConnectionTask[];
  channels: Map<string, ChannelView>;
  threshold?: number;
  timestamp: number;
  ticking: boolean;
  selectedKey?: string;
  inspect: (request: RequestView) => void;
};

export function LiveCommands({ tasks, channels, threshold = 2000, selectedKey, inspect, timestamp, ticking }: Props) {
  const [expanded, setExpanded] = useState(false);
  const many = tasks.length > 3;
  useEffect(() => {
    if (!many) setExpanded(false);
  }, [many]);
  return (
    <section aria-label="執行中的指令" className="min-w-0 border-t border-[var(--edge)] text-xs">
      {!tasks.length && <p className="muted pt-3">目前沒有執行中的指令</p>}
      {many && (
        <div className="flex items-center justify-between gap-2 pt-2">
          <h2>即時指令 <span className="muted tabular-nums">{tasks.length}</span></h2>
          <GlassButton size="md" material="tinted" className="chip link" pull={false}
            aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? '收合列表' : '顯示全部'}
          </GlassButton>
        </div>
      )}
      <ul className={'divide-y divide-[var(--edge)] ' + (many && !expanded ? 'max-h-42 overflow-x-hidden overflow-y-auto md:max-h-36' : '')}>
        <LiveClock timestamp={timestamp} ticking={ticking && tasks.length > 0}>
          {tasks.map(task => {
            const channel = channels.get(task.request.channel_id);
            return (
              <li key={task.key} className="h-14 md:h-12">
                <button
                  type="button"
                  aria-pressed={task.key === selectedKey}
                  onClick={() => inspect(task.request)}
                  className="grid h-full w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 rounded-lg px-2 py-1.5 text-left transition-[background-color] hover:bg-[var(--wash)] focus-visible:-outline-offset-2! aria-pressed:bg-[var(--wash)] md:grid-cols-[minmax(160px,21%)_minmax(0,1fr)_auto] md:gap-5"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: channelColor(channel) }} />
                    <b className="max-w-[58%] shrink-0 truncate" title={task.source}>{task.source}</b>
                    <span className="muted truncate font-mono" title={task.name}>{task.name}</span>
                  </span>
                  <span className="col-span-2 row-start-2 min-w-0 truncate font-mono text-[13px] md:col-span-1 md:row-auto"
                    title={task.command}>{task.command}</span>
                  <span className="flex items-center gap-2 font-medium md:gap-3">
                    <span className="text-[var(--accent)]">
                      {task.background && <span className="max-sm:sr-only">背景 · </span>}
                      {stageNames[task.stage]}
                    </span>
                    <span className="text-right sm:min-w-16">
                      <Elapsed start={task.startedAt} threshold={channel?.config.monitoring?.slow_ms ?? threshold} />
                    </span>
                  </span>
                  <span className="sr-only">查看指令詳細資訊</span>
                </button>
              </li>
            );
          })}
        </LiveClock>
      </ul>
    </section>
  );
}
