import type { Inspection } from './develop/Develop';
import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import type { TabKey } from './components/TopBar';
import type { Activity } from './types';
import { workEnabled } from './features';

export const tabs: TabKey[] = ['overview', ...(workEnabled ? ['work' as const] : []), 'sessions', 'channels', 'traffic', 'settings'];
function readTab() {
  if (workEnabled && ['#work/develop','#work/messages'].includes(location.hash)) return 'work';
  const tab = location.hash.replace(/^#\/?/, '') as TabKey;
  return tabs.includes(tab) ? tab : 'overview';
}

type Visit = {
  id: string;
  tab: TabKey;
  channel?: string;
  tool?: string;
  filters: Map<string, unknown>;
  scroll: number;
  listScroll: number;
};
export type WorkLocation = { automation?:import('./automation/data').Route; room: string; inspection?: Inspection; develop?: boolean; project?: string; task?: string; message?: number };
type Entry = { visit: Visit; index: number; selected?: Activity; work?: WorkLocation };
type Navigation = {
  hidden?: boolean;
  entry: Entry;
  inspect: (item: Activity) => void;
  close: () => void;
  guard: { current: (() => void) | null };
};

export const NavigationContext = createContext<Navigation | null>(null);
export const useNavigation = () => useContext(NavigationContext)!;

// Only an opaque key and a relative position reach browser history. Filters,
// search text and inspected requests are local to this authenticated session.
const createVisit = (tab: TabKey, channel?: string, tool?: string): Visit =>
  ({ id: crypto.randomUUID(), tab, channel, tool, filters: new Map(), scroll: 0, listScroll: 0 });

const createHomes = () => ({
  work: createVisit('work'),
  overview: createVisit('overview'), traffic: createVisit('traffic'), sessions: createVisit('sessions'),
});

function defaultVisit(tab: TabKey, homes: ReturnType<typeof createHomes>) {
  return tab === 'overview' || tab === 'traffic' || tab === 'sessions' || tab === 'work' ? homes[tab] : createVisit(tab);
}

export function useVisitState<T>(key: string, initial: T) {
  const { entry: { visit } } = useNavigation();
  const state = useState<T>(() => visit.filters.has(key) ? visit.filters.get(key) as T : initial);
  useLayoutEffect(() => { visit.filters.set(key, state[0]); }, [visit, key, state[0]]);
  return state;
}

export function useDashboardNavigation(ready: boolean) {
  const [homes, setHomes] = useState(createHomes);
  const [entry, setEntry] = useState<Entry>(() => ({ visit: defaultVisit(readTab(), homes), index: 0 }));
  const active = useRef(entry);
  const entries = useRef(new Map<string, Entry>());
  const guard = useRef<(() => void) | null>(null);
  const write = useCallback((next: Entry, replace = false) => {
    const key = crypto.randomUUID();
    const { index, visit } = next;
    history[replace ? 'replaceState' : 'pushState']({ key, index }, '', '#' + visit.tab);
    entries.current.set(key, next);
    if (entries.current.size > 100) entries.current.delete(entries.current.keys().next().value!);
    active.current = next;
    setEntry(next);
  }, []);
  useLayoutEffect(() => {
    write(active.current, true);
    function restore() {
      const current = active.current;
      const found = entries.current.get(history.state?.key);
      if (found === current) return;
      if (guard.current) {
        history.go(current.index - (history.state?.index ?? current.index + 1) || 1);
        guard.current();
        return;
      }
      if (!found || found.visit.tab !== readTab()) {
        const tab = readTab();
        write({ visit: tab === 'work' ? homes.work : createVisit(tab), index: history.state?.index ?? current.index + 1 }, true);
      } else {
        active.current = found;
        setEntry(found);
      }
    }
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, [write, homes]);

  useLayoutEffect(() => {
    if (!ready) return;
    const page = document.querySelector<HTMLElement>('main [data-current] .page-scroll');
    if (!page) return;
    const visit = entry.visit;
    page.scrollTop = visit.scroll;
    const save = () => { visit.scroll = page.scrollTop; };
    page.addEventListener('scroll', save);
    return () => page.removeEventListener('scroll', save);
  }, [entry.visit, ready]);
  const inspect = useCallback((selected: Activity) => {
    const { visit, index } = active.current;
    if (!active.current.selected) write({ visit, index: index + 1, selected });
  }, [write]);
  const close = useCallback(() => {
    if (active.current.selected) history.back();
  }, []);
  const navigate = useCallback((tab: TabKey, target?: {channel?: string; tool?: string; request?: Activity}) => {
    if (!tabs.includes(tab) || active.current.visit.tab === tab) return;
    const visit = target ? createVisit(tab, target.channel, target.tool) : defaultVisit(tab, homes);
    write({ visit, index: active.current.index + 1 });
    if (target?.request) inspect(target.request);
  }, [homes, inspect, write]);
  const clearVisits = useCallback(() => {
    entries.current.clear();
    const fresh = createHomes();
    setHomes(fresh);
    write({ visit: defaultVisit(readTab(), fresh), index: active.current.index }, true);
  }, [write]);
  const openWork = useCallback((work?: WorkLocation) => {
    if (!workEnabled) return;
    const { visit, index, work: current } = active.current;
    if(current?.automation||work?.automation){
      if(work?.automation && current?.automation && work.automation.id===current.automation.id &&
          !!work.automation.edit===!!current.automation.edit && work.automation.destination===current.automation.destination)return;
      write({visit:homes.work,index:index+1,work});
      return;
    }
    if (current?.develop && work?.develop && current.task === work.task && (current.inspection || work.inspection)) {
      if (!work.inspection) return history.back();
      const replace = !!current.inspection;
      write({ visit, index: replace ? index : index + 1, work }, replace);
      return;
    }
    if (visit.tab !== 'work' || current?.develop || work?.develop) {
      const base = { visit: homes.work, index: index + 1 };
      if (!work?.develop && work?.room) {
        write(base);
        write({...base,index:index+2,work});
      } else write({...base,work});
      return;
    }
    const depth = (loc?: WorkLocation) => !loc ? 0 : loc.task === undefined ? 1 : 2;
    const switching = work && current && work.room !== current.room && current.task !== undefined;
    const delta = switching ? depth(work) : depth(work) - depth(current);
    if (delta < 0) return history.go(delta);
    if (delta === 2) write({ visit, index: index + 1, work: { room: work!.room } });
    write({ visit, index: index + delta, work }, !delta);
  }, [write,homes]);
  return { entry, homes, navigate, guard, close, inspect, clearVisits, openWork };
}
