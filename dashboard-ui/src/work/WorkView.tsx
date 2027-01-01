import {Picture} from './History';
import {useNavigation} from '../navigation';
import {Automations} from '../automation/Automations';
import {a} from '../automation/words';
import {useMeta,type Route} from '../automation/data';
import {SessionDirectory, type Entry} from './SessionDirectory';
import { Develop, type Inspection } from '../develop/Develop';
import { Sidebar } from '../develop/Sidebar';
import { ProjectManager } from '../develop/Projects';
import { useResource, type Projects, type Snapshot } from '../develop/data';
import { memo, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Dialog, DialogBackdrop, DialogContent } from '@ui-sdk/react/dialog';
import { GlassButton } from '../components/liquid-glass';
import { useLanguage } from '../i18n';
import { Avatar } from '../work-admin/Avatar';
import type { WorkLocation, RouteMode } from '../navigation';
import { Composer, chip } from './Composer';
import { ConversationInfo } from './Conversation';
import { Inbox, RoomEditor, type Edit } from './Inbox';
import { DrawerButton, Navigation } from './Navigation';
import { Welcome } from './Welcome';
import { RoomDelivery, RoomStatus } from './RoomDelivery';
import { Messages } from './Messages';
import { TaskPanel } from './TaskPanel';
import type { ToolSelection } from './ToolStack';
import { botNames, conversations, roomName, useFeed, useWork, type Msg, type Session } from './data';
import { w } from './words';
import './work.css';

// Navigation keeps this selection in memory. Never put command output in history.
type Location = WorkLocation & { tool?: ToolSelection };
const projectKey = 'union-work-project';
type Props = {
  revision: number | null; onUnauthorized: () => void; session: Session;
  location?: Location; open: (next?: Location,mode?:RouteMode) => void;
};
export const WorkView = /* @__PURE__ */ memo(function WorkView({ revision, onUnauthorized, session, location:historyEntry, open }: Props) {
  const {entry:{picture},picture:showPicture}=useNavigation();
  const location=historyEntry && !session.has('deleted:'+(historyEntry.develop?historyEntry.task:historyEntry.room)) ? historyEntry : undefined;
  const language=useLanguage();
  const { change, refresh, reload, error } = useWork(session, onUnauthorized);
  const [search, setSearch] = useState(() => String(session.get('inbox-search') ?? ''));
  const [query, setQuery] = useState(search.trim());
  const [edit, setEdit] = useState<Edit>();
  const [reply, setReply] = useState<{ message: Msg; afterBack: boolean }>();
  const [wide, setWide] = useState(false);
  const follow = useRef<() => void>(null);
  const [, updateDrafts] = useReducer(n => n + 1, 0);
  const [manage,showProjects] = useState(false);
  const [drawer,setDrawer] = useState(false);
  const showDrawer=()=>setDrawer(true);
  useEffect(()=>{
    // Portal menus share the same input mode. Keep the first tap's hit target even when hidden.
    const input=(e:PointerEvent)=>document.documentElement.toggleAttribute('data-work-touch',e.pointerType==='touch');
    window.addEventListener('pointerover',input,true);
    return ()=>{
      window.removeEventListener('pointerover',input,true);
      document.documentElement.removeAttribute('data-work-touch');
    };
  },[]);
  useEffect(()=>setDrawer(false),[location]);
  useEffect(()=>{
    if(!drawer)return;
    const desktop=matchMedia('(min-width: 768px)');
    const dismiss=()=>setDrawer(false);
    desktop.addEventListener('change',dismiss);
    return ()=>desktop.removeEventListener('change',dismiss);
  },[drawer]);
  const [generation,bump] = useState(0);
  const panel=location?.inspection;
  function inspectLocal(inspection?:Inspection) {
    if (!location?.develop) return;
    if (inspection && !panel) opener.current=document.activeElement as HTMLElement;
    open({...location,inspection},inspection?undefined:'back');
  }
  const listing = useResource<Projects>('/api/work/projects',error,generation+refresh);
  const catalog=listing?.data;
  const home=catalog?.home;
  const folders=catalog?.projects.filter(p=>p.root!==home?.root || (home.registered && !p.archived))??[];
  const base=home && (folders.find(p=>p.root===home.root)??home);
  if(home && base===home)folders.push(home);
  const projects=folders.filter(p=>!p.archived);
  const [lastProject,remember]=useState(()=>{
    try { return localStorage.getItem(projectKey); } catch { return null; }
  });
  const selected=location?.project??lastProject;
  // Don't enable sending to home while a newly registered ID awaits the catalog refresh.
  const pending=location?.project && location.project!=='home' && !catalog?.projects.some(p=>p.id===location.project);
  const project=pending?undefined:projects.find(p=>p.id===selected)??base;
  useEffect(()=>{
    if(!location?.develop || location.task || !catalog || pending) return;
    const id=project?.id??null;
    if(id===lastProject) return;
    remember(id);
    try {
      if(id) localStorage.setItem(projectKey,id);
      else localStorage.removeItem(projectKey);
    } catch { /* Keep the choice in memory when storage is unavailable. */ }
  },[location,catalog,pending,project?.id,lastProject]);
  const manageProjects=catalog ? ()=>{setDrawer(false);showProjects(true);} : undefined;
  const navigate=(next:Location)=>{setDrawer(false);open(next);};
  const develop = (task?:string,project?:string) => navigate({room:'',develop:true,task,project});
  const local = !!location?.develop;
  const id = local ? undefined : location?.room;
  const task = local ? undefined : location?.task;
  const info = task === ':info';
  const target = location?.message;
  const tool = location?.tool;
  const details = task !== undefined;
  const opener = useRef<HTMLElement | null>(null);
  const version = revision + '/' + refresh;
  const meta=useMeta(version,onUnauthorized);
  const automate=(automation:Route={},mode?:RouteMode)=>{setDrawer(false);open({room:'',automation},mode)};
  const snapshot = useFeed('', version, error, true);
  const raw:Snapshot|undefined = snapshot.data;
  function deleted(key:string) {
    const roomId=raw?.sessions?.find(s=>s.id===key)?.room_id??key;
    session.delete('draft:'+roomId);
    session.delete('dev-draft:'+key);
    session.delete('scroll:'+roomId);
    session.set('deleted:'+roomId,true);
    for(const t of raw?.tasks??[])if(t.room_id===roomId){
      session.delete('scroll:task:'+t.id);
      session.set('deleted:'+t.id,true);
    }
    if(reply?.message.room_id===roomId)setReply(undefined);
    setDrawer(false);
    updateDrafts();
  }
  const inbox = { ...snapshot, data:useMemo(()=>raw && conversations(raw),[raw]) };
  const current = location?.task ? raw?.tasks.find(t=>t.id===location.task) : undefined;
  const inspecting = local && !!panel && panel.task===current?.id;
  const results = useFeed(query ? JSON.stringify({ search:query }) : null, version, error);
  const chat = useFeed(id ? JSON.stringify({ room_id:id, before:target ? target+1 : undefined }) : null, version, error);
  const timeline = useFeed(task && !info ? JSON.stringify({ room_id:id, task_id:task }) : null, version, error);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 220);
    return () => clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    setWide(false);
    if (!details && !inspecting && opener.current) {
      const button = opener.current;
      opener.current = null;
      if (button.isConnected && button.getClientRects().length) {
        button.focus({preventScroll:true});
        return;
      }
    }
    const panel = document.querySelector<HTMLElement>(details || inspecting ? '.wk-task' : location ? '.wk-chat' : '.wk-inbox');
    if (panel && !panel.contains(document.activeElement) && matchMedia('(max-width: 767px)').matches)
      panel.querySelector<HTMLElement>('button, input')?.focus({ preventScroll:true });
  }, [location, details, inspecting]);
  const data = inbox.data;
  const room = data?.rooms.find(r => r.id === id);
  const latestChat = !target && chat.data?.revision === data?.revision ? chat.data : data;
  const tasks = data?.tasks.filter(t => t.room_id === id) ?? [];
  const related = data?.tasks.filter(t => t.room_id === id || t.public_room_id === id) ?? [];
  const names = useMemo(()=>{
    const result=botNames(raw?.agents??[]);
    result.set('automation',a('自動化'));
    result.set('user',w('我'));
    result.set('codex',w('本機 AI'));
    return result;
  },[raw,language]);
  const enter = (room: string) => open({ room });
  const latest = () => {
    if (!id) return;
    session.delete('scroll:'+id);
    enter(id);
  };
  const close = () => { if (id) open({ room:id, message:target },'back'); };
  const choose = (task: string) => { if (id) open({ room:id, task, message:target }); };
  const inspect = (m: Msg, fromTask: boolean) => open({
    room:m.room_id, task:m.task_id ?? '', message:target, tool:{ id:m.id, fromTask, tab:'tools' },
  });
  const switchTab = (tab: ToolSelection['tab']) => {
    if (location && tool) open({ ...location, tool:{ ...tool, tab } });
  };
  const replyTo = room?.archived ? undefined : (message: Msg) => {
    // history.go is asynchronous. Wait for the composer to be visible before it takes focus.
    const afterBack = details && matchMedia('(max-width: 767px)').matches;
    setReply({ message, afterBack });
    setWide(false);
    if (afterBack) close();
  };
  const {directory,targets}=useMemo(()=>{
    const directory=new Map<string,Entry>();
    const sessions=new Map(raw?.sessions?.map(s=>[s.room_id,s]));
    for(const r of raw?.rooms??[]){
      const s=sessions.get(r.id);
      if(!s && r.kind==='development')continue;
      const id=s?.id??r.id;
      const prefix=r.kind==='dm'?'@ ':r.kind==='group'?'# ':'';
      directory.set(id,{id,name:s?.name??prefix+roomName(r,names),archived:!!(r.archived||s?.archived)});
    }
    return {directory,targets:Array.from(directory.values()).filter(t=>!t.archived)};
  },[raw,names]);
  // Keep the entry panel full-width until the first snapshot establishes whether an inbox is needed.
  const first = !location?.automation && !local && !id && !drawer && !search &&
    (!raw || (!raw.rooms.length && !raw.tasks.length && !raw.sessions?.length && !raw.approvals.length));
  const sidebar=<Inbox attention={meta.data?.attention} feed={query ? results : inbox} names={names} location={location} session={session}
    edit={next=>{setDrawer(false);setEdit(next);}} open={navigate} reload={reload} search={search} develop={develop}
    manage={manageProjects} dismiss={drawer?()=>setDrawer(false):undefined}
    list={(query,archived)=>raw && <Sidebar data={raw} query={query} archived={archived}
      projects={projects} current={local ? current?.session_id??current?.id : undefined}
      choose={develop} start={p=>develop(undefined,p?.id)}/>}
    setSearch={text => { session.set('inbox-search',text); setSearch(text); }}/>;
  return <div data-current="" className={local?'wk dev':'wk'} data-panel={details || inspecting ? 'task' : location || first ? 'chat' : 'inbox'}
    onClickCapture={e => {
      if (local || details || !(e.target instanceof Element)) return;
      const button = e.target.closest<HTMLElement>('.wk-chat .wk-tool-stack, .wk-chat [aria-expanded]:not(.wk-more)');
      if (button) opener.current = button;
    }}
    onKeyDown={e => {
      if ((!details && !inspecting) || e.key !== 'Escape' || e.defaultPrevented || e.repeat || e.nativeEvent.isComposing ||
          document.querySelector('[role="dialog"],[role="alertdialog"],[role="listbox"],[role="menu"]')) return;
      e.preventDefault();
      if (inspecting) inspectLocal(undefined);
      else if (tool?.fromTask && tool.tab === 'tools') switchTab('task');
      else close();
    }}
    data-wide={details && wide} data-page="work">
    {picture&&location&&<Picture routed src={picture} close={()=>showPicture()}/>}
    <SessionDirectory value={directory}>
    <Navigation value={{change,targets,deleted,schedule:room=>meta.data?.destinations.some(d=>d.room===room)
      ?()=>automate({edit:true,destination:room}):undefined}}>
      {drawer ? <Dialog open onOpenChange={setDrawer}>
        <DialogBackdrop className="wk-shade"/>
        <DialogContent className="wk wk-drawer" data-panel="inbox" aria-label={w('收件匣')}>{sidebar}</DialogContent>
      </Dialog> : !first && sidebar}
    </Navigation>
    {manage && catalog && <ProjectManager projects={folders}
      close={()=>showProjects(false)} choose={id=>{showProjects(false);develop(undefined,id);}}
      error={error} saved={()=>bump(v=>v+1)}/>}
    {data && edit && <RoomEditor reload={reload} agents={data.agents} edit={edit} close={() => setEdit(undefined)}
      enter={enter} change={change}/>}
    {location?.automation ? <Automations route={location.automation} open={automate} meta={meta} names={names} rooms={directory}
      version={version} session={session} drawer={showDrawer} reload={reload} onUnauthorized={onUnauthorized} message={(room,message)=>navigate({room,message})}/> :
    !local && !id && data ? <Welcome attention={meta.data?.attention} automate={()=>automate()} first={first} refreshFailed={first && snapshot.failed} agents={data.agents} rooms={data.rooms} change={change} enter={enter}
      back={showDrawer} local={()=>develop()} group={()=>setEdit('group')} reload={reload}/> :
    local && raw ? <Develop session={session} version={version} data={raw} failed={snapshot.failed}
      taskId={location?.task} projectId={project?.id} projects={projects} listed={!!listing}
      panel={panel} inspect={inspectLocal} change={change} error={error} reload={reload}
      open={develop} chat={enter} back={showDrawer} local={catalog?.local===true} manage={manageProjects}
      defaultAccess={catalog?.default_access??'project'}/> : room && data ? <>
      <RoomStatus key={room.id} id={!room.archived && room.members.length > 1 ? room.id : undefined} reload={reload}>
      <section className="wk-chat" aria-label={roomName(room,names)}>
        <div className="wk-header">
          <DrawerButton open={showDrawer}/>
          {room.kind === 'group' && room.avatar && <Avatar agent={{name:'#', avatar:room.avatar}}/>}
          <h2 title={roomName(room,names)}>{roomName(room,names)}</h2>
          <GlassButton {...chip} onClick={() => setEdit(room)}>{w('編輯')}</GlassButton>
          <GlassButton {...chip} aria-expanded={details} aria-label={w(details ? '收合' : '對話資訊')}
            onClick={() => details ? close() : choose(':info')}>
            {w(details ? '收合' : '詳情')}
          </GlassButton>
        </div>
        <RoomDelivery names={names}/>
        {(chat.failed || timeline.failed || inbox.failed) && <button className="wk-link" onClick={reload}>{w('重新載入')}</button>}
        <Messages automation={id=>automate({id})} follow={follow} key={room.id + '/' + target} feed={chat} change={change} target={target}
          names={names} agents={data.agents} unread={target ? 0 : room.unread}
          session={session} develop={develop} latest={target ? latest : undefined}
          newer={!!target && data.messages.some(m=>m.room_id===room.id && m.id>target)}
          onReply={replyTo} onTools={m => inspect(m,false)}/>
        {room.archived ? <p className="wk-empty">{w('已封存')}</p> :
          <Composer key={room.id} room={room}
            recent={latestChat?.messages.filter(m => m.room_id === room.id && m.kind === 'message').slice(-2) ?? []}
            agents={data.agents} change={change} session={session}
            onSent={() => target ? latest() : follow.current?.()}
            reply={reply?.message.room_id === room.id && !(details && reply.afterBack) ? reply.message : undefined}
            resetReply={() => setReply(undefined)} onDraft={updateDrafts}/>}
      </section>
      </RoomStatus>
      {info && <ConversationInfo room={room} agents={data.agents} names={names} tasks={related}
        close={close} choose={choose} develop={develop}/>}
      {details && !info && <TaskPanel error={error} key={room.id + '/' + task} room={room} tasks={tasks} agents={data.agents} selected={task}
        feed={timeline} change={change} choose={choose} close={close} expand={() => setWide(!wide)}
        tool={tool} toolFeed={tool?.fromTask ? timeline : chat} switchTab={switchTab} onTools={m => inspect(m,true)}
        onReply={replyTo} wide={wide} names={names}/>}
    </> : <section className="wk-chat wk-placeholder">
      <svg width="56" height="56" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.25" fill="none" aria-hidden="true">
        <path strokeLinejoin="round" d="M6 18H5a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h14a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3h-7l-6 4zM7 9h10M7 13h6"/>
      </svg>
      <h2>{w(!data ? inbox.failed ? '操作失敗' : '載入中' : '選擇對話')}</h2>
      {location && <DrawerButton open={showDrawer}/>}
      {inbox.failed && <button className="wk-link" onClick={reload}>{w('重新載入')}</button>}
    </section>}
    </SessionDirectory>
  </div>;
});
