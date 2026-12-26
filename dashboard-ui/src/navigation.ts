import { useOverlayHistory,dismissLayer } from './overlayHistory';
import type { Inspection } from './develop/Develop';
import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import type { TabKey } from './components/TopBar';
import type { Activity } from './types';
import { workEnabled } from './features';

import type { ChannelView } from './types';
import type { SetupDraft } from './onboarding/flow';
export type SetupSource = 'first' | 'choose' | 'continue' | Pick<ChannelView,'channel_id'|'created_at'>;
export type SetupFlow = {
  source: SetupSource;
  base: number;
  floor: number;
  finished?: boolean;
  after?: number;
  locked?: boolean;
  begin?: Promise<unknown>;
};
export type SetupLocation = {
  flow: SetupFlow;
  draft?: SetupDraft;
  trail?: string[];
  revision: number;
};
export type Group = 'features'|'work'|'images'|'about'|'connections'|'bots'|'advanced';
function readGroup(): Group | undefined {
  if(/^#\/?channels$/.test(location.hash))return 'connections';
  const key = location.hash.match(/^#\/?settings\/(features|images|work|about|connections|bots|advanced)$/)?.[1] as Group|undefined;
  return !workEnabled && (key==='bots'||key==='work') ? undefined : key;
}

export const tabs: TabKey[] = ['overview', ...(workEnabled ? ['work' as const] : []), 'activity', 'settings'];
function readTab() {
  if(readGroup()||/^#\/?settings\//.test(location.hash))return 'settings';
  if(/^#\/?(sessions|traffic)$/.test(location.hash))return 'activity';
  if (workEnabled && ['#work/develop','#work/messages'].includes(location.hash)) return 'work';
  const tab = location.hash.replace(/^#\/?/, '') as TabKey;
  return tabs.includes(tab) ? tab : 'overview';
}

type Visit = {
  id: string;
  tab: TabKey;
  group?: Group;
  fromList?: boolean;
  channel?: string;
  tool?: string;
  filters: Map<string, unknown>;
  scroll: number;
  listScroll: number;
};
export type RouteMode='back'|'replace';
export type WorkLocation = { tool?:import('./work/ToolStack').ToolSelection; automation?:import('./automation/data').Route; room: string; inspection?: Inspection; develop?: boolean; project?: string; task?: string; message?: number };
type ChannelRef=Pick<ChannelView,'channel_id'|'created_at'>;
type Entry = { editor?:ChannelRef; picture?:string; temporary?:boolean; setup?: SetupLocation; visit: Visit; index: number; selected?: Activity; media?:boolean; work?: WorkLocation };
type Navigation = {
  hidden?: boolean;
  editChannel:(channel:ChannelRef)=>void;
  closeEditor:(after?:()=>void)=>void;
  picture:(url?:string)=>void;
  openGroup: (group?:Group,channel?:string)=>void;
  saveStep: (flow:SetupFlow, draft:SetupDraft, trail:string[], done:boolean)=>void;
  closeSetup: ()=>void;
  entry: Entry;
  media: (show:boolean)=>void;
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
  overview: createVisit('overview'), activity: createVisit('activity'),
});

function defaultVisit(tab: TabKey, homes: ReturnType<typeof createHomes>) {
  if(tab==='settings')return {...createVisit(tab),group:readGroup()};
  if(tab==='activity'&&/^#\/?(traffic|sessions)$/.test(location.hash)){
    const visit=createVisit(tab);
    if(location.hash.endsWith('traffic'))visit.filters.set('minutes',0);
    return visit;
  }
  return homes[tab];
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
  const lastIndex=useRef(0);
  const leavingEditor=useRef<{editor:ChannelRef;after?:()=>void}|null>(null);
  const trigger=useRef<HTMLElement|null>(null);
  const dismissing=useRef(false);
  const retryGuard=useRef<Entry|null>(null);
  const write = useCallback((next: Entry, replace = false) => {
    if(active.current.temporary&&!next.temporary&&!replace){
      next={...next,index:active.current.index};
      replace=true;
    }
    const key = crypto.randomUUID();
    const { index, visit } = next;
    history[replace ? 'replaceState' : 'pushState']({ key, index }, '', '#' + visit.tab + (visit.group?'/'+visit.group:''));
    if(!replace)lastIndex.current=index;
    entries.current.set(key, next);
    if (entries.current.size > 100) entries.current.delete(entries.current.keys().next().value!);
    active.current = next;
    setEntry(next);
  }, []);
  const mark=useCallback(()=>{
    const current=active.current;
    if(!current.temporary)write({...current,index:current.index+1,temporary:true});
  },[write]);
  const release=useCallback(()=>{
    if(active.current.temporary&&!dismissing.current&&history.state?.index===active.current.index){
      dismissing.current=true;
      history.back();
    }
  },[]);
  const layers=useOverlayHistory(ready,mark,release);
  useLayoutEffect(() => {
    write(active.current, true);
    function restore() {
      const current = active.current;
      const found = entries.current.get(history.state?.key);
      const destination=found?.index ?? (Number.isSafeInteger(history.state?.index) ? history.state.index : current.index+1);
      if (found === current) {
        if(retryGuard.current===current){
          retryGuard.current=null;
          guard.current?.();
          return;
        }
        if(current.temporary&&dismissing.current){
          dismissing.current=false;
          const top=layers.current.at(-1);
          if(top)dismissLayer(top);else release();
        }
        return;
      }
      if(current.temporary && layers.current.length){
        dismissing.current=true;
        history.go(current.index-destination||1);
        return;
      }
      if(found?.temporary){
        history.go(found.index<current.index||found.index>=lastIndex.current?-1:1);
        return;
      }
      if(current.temporary&&found?.index===current.index-1){
        dismissing.current=false;
        active.current=found;
        setEntry(found);
        if(found.editor&&leavingEditor.current?.editor===found.editor)history.back();
        return;
      }
      dismissing.current=false;
      const leaving=leavingEditor.current;
      const closing=leaving&&leaving.editor===current.editor&&found?.index===current.index-1;
      if (!closing && (guard.current || current.setup?.flow.locked)) {
        // Wait until we have restored the guarded entry. Otherwise opening
        // the discard dialog truncates the very forward entry we need.
        retryGuard.current=current;
        history.go(current.index-destination||1);
        return;
      }
      leavingEditor.current=null;
      if((current.editor&&!found?.editor)||(current.picture&&!found?.picture)){
        const opener=trigger.current;
        requestAnimationFrame(()=>{
          if(found===active.current&&opener?.isConnected)opener.focus({preventScroll:true});
          if(closing&&found===active.current)leaving?.after?.();
        });
      }
      const flow=found?.setup?.flow;
      if(found&&flow&&(flow.finished||found.index<flow.floor)){
        // Do not replace expired entries with duplicate visits. Returning to the
        // active entry is handled by the identity check above.
        const target=found.index<current.index?flow.base:flow.finished?(flow.after??flow.base):flow.floor;
        history.go(target-found.index);
        return;
      }
      if (!found || found.visit.tab !== readTab() || found.visit.group!==readGroup()) {
        const tab = readTab();
        write({ visit: defaultVisit(tab,homes), index: history.state?.index ?? current.index + 1 }, true);
      } else {
        if(found.setup)found.setup.revision=(current.setup?.revision??found.setup.revision)+1;
        active.current = found;
        setEntry(found);
      }
    }
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, [write, homes,layers,release]);

  const scrolled = useRef(new WeakSet<HTMLElement>());
  useLayoutEffect(() => {
    if (!ready) return;
    const page = document.querySelector<HTMLElement>('main [data-current] .page-scroll');
    if (!page) return;
    const visit = entry.visit;
    // Fresh panels already start at zero. Only a reused pane (e.g. another
    // settings category) needs an explicit reset, which forces layout.
    if (visit.scroll) scrolled.current.add(page);
    if (scrolled.current.has(page)) page.scrollTop = visit.scroll;
    const save = () => {
      visit.scroll = page.scrollTop;
      if (visit.scroll) scrolled.current.add(page);
      else scrolled.current.delete(page);
    };
    page.addEventListener('scroll', save);
    return () => page.removeEventListener('scroll', save);
  }, [entry.visit, ready]);
  const inspect = useCallback((selected: Activity) => {
    const { visit, index } = active.current;
    if (!active.current.selected) write({ visit, index: index + 1, selected });
  }, [write]);
  const media = useCallback((show:boolean)=>{
    const current=active.current;
    if(!current.selected||!!current.media===show||current.temporary)return;
    if(show)write({...current,index:current.index+1,media:true});
    else history.back();
  },[write]);
  const close = useCallback(() => {
    if (active.current.selected) history.go(active.current.media?-2:-1);
  }, []);
  const navigate = useCallback((tab: TabKey, target?: {channel?: string; tool?: string; request?: Activity}) => {
    const current=active.current;
    if (!tabs.includes(tab))return;
    const same=current.visit.tab===tab;
    if(same&&!target?.request)return;
    if(current.setup?.flow.finished)current.setup.flow.after=current.index+1;
    if(same&&target?.request){
      write({visit:current.visit,index:current.index+1,selected:target.request});
      return;
    }
    const visit = target ? createVisit(tab, target.channel, target.tool) : defaultVisit(tab, homes);
    write({ visit, index: active.current.index + 1 });
    if (target?.request) inspect(target.request);
  }, [homes, inspect, write]);
  const clearVisits = useCallback(() => {
    entries.current.clear();
    leavingEditor.current=null;retryGuard.current=null;trigger.current=null;guard.current=null;dismissing.current=false;
    const fresh = createHomes();
    setHomes(fresh);
    write({ visit: defaultVisit(readTab(), fresh), index: active.current.index }, true);
  }, [write]);
  const editChannel=useCallback(({channel_id,created_at}:ChannelRef)=>{
    const current=active.current;
    if(current.editor||guard.current)return;
    trigger.current=document.activeElement as HTMLElement|null;
    write({visit:current.visit,index:current.index+1,editor:{channel_id,created_at}});
  },[write]);
  const closeEditor=useCallback((after?:()=>void)=>{
    const {editor,temporary}=active.current;
    if(!editor||leavingEditor.current)return;
    leavingEditor.current={editor,after};
    // A discard prompt first releases its own transient entry.
    if(!temporary)history.back();
  },[]);
  const picture=useCallback((url?:string)=>{
    const current=active.current;
    if(current.temporary||guard.current)return;
    if(!url){if(current.picture)history.back();return;}
    if(!current.work||current.picture||!/^\/api\/work\/(?:images|attachments)\/[a-zA-Z0-9_-]+$/.test(url))return;
    trigger.current=document.activeElement as HTMLElement|null;
    write({...current,picture:url,index:current.index+1});
  },[write]);
  const openGroup = useCallback((group?: Group,channel?:string) => {
    const {index,visit}=active.current;
    if(guard.current || visit.tab==='settings'&&visit.group===group)return;
    if(!group&&visit.fromList){history.back();return;}
    const fromList=visit.tab==='settings'&&!visit.group;
    write({visit:{...createVisit('settings',channel),group,fromList},index:index+1});
  },[write]);
  const openSetup = useCallback((source:SetupSource)=>{
    const current=active.current;
    if(guard.current||current.setup)return;
    const base=current.index-(current.temporary?1:0);
    const flow:SetupFlow={source:typeof source==='string'?source:{channel_id:source.channel_id,created_at:source.created_at},base,floor:base+1};
    write({visit:current.visit,index:base+1,setup:{flow,revision:0}});
  },[write]);
  const closeSetup = useCallback(()=>{
    const {setup,index}=active.current;
    if(setup&&!setup.flow.locked)history.go(setup.flow.base-index);
  },[]);
  const saveStep = useCallback((flow:SetupFlow, draft:SetupDraft, trail:string[], done:boolean)=>{
    const current=active.current,step=current.setup;
    if(!step||step.flow!==flow||flow.finished)return;
    if(done){flow.finished=true;step.draft=undefined;return;}
    const previous=step.trail;
    if(!previous||previous.join('/')===trail.join('/')){
      step.draft=draft;
      step.trail=trail;
      return;
    }
    if(trail.length<previous.length&&previous.slice(0,trail.length).join('/')===trail.join('/')&&current.index>flow.floor){
      // The on-screen Back button and browser Back share the same entries.
      history.go(Math.max(flow.floor-current.index,trail.length-previous.length));
      return;
    }
    const replace=trail.length<=previous.length;
    const index=replace?current.index:current.index+1;
    if(draft.channelId&&!step.draft?.channelId&&trail[0]==='attach')flow.floor=index;
    write({...current,index,setup:{flow,draft,trail,revision:step.revision}},replace);
  },[write]);
  const openWork = useCallback((work?:WorkLocation,mode?:RouteMode)=>{
    if(!workEnabled||guard.current)return;
    const {index,work:current,temporary}=active.current;
    // Go back to the actual source of a drill-down, including a shortcut
    // directly from another conversation. Never synthesize an inbox visit.
    if(mode==='back' && index>0 && !temporary)return history.back();
    let replace=mode==='replace';
    if(current && work && !temporary){
      if(current.automation && work.automation){
        const a=current.automation,b=work.automation;
        if(a.id===b.id && !!a.edit===!!b.edit && a.destination===b.destination)return;
      }else if(!current.automation&&!work.automation && current.room===work.room &&
               current.task===work.task && current.develop===work.develop &&
               current.project===work.project && current.message===work.message){
        // Tabs within an inspector change its state, not its history depth.
        replace=!!current.inspection===!!work.inspection && current.tool?.id===work.tool?.id;
      }
    }
    write({visit:homes.work,index:replace?index:index+1,work},replace);
  },[write,homes]);
  return { entry, homes, media, navigate, picture, editChannel, closeEditor, openGroup, openSetup, saveStep, closeSetup, guard, close, inspect, clearVisits, openWork };
}
