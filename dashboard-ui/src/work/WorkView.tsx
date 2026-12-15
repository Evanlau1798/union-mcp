import { memo, useEffect, useReducer, useState } from 'react';
import { GlassButton } from '../components/liquid-glass';
import { useLanguage } from '../i18n';
import type { WorkLocation } from '../navigation';
import { Composer, chip } from './Composer';
import { Inbox, RoomEditor, type Edit } from './Inbox';
import { Messages } from './Messages';
import { TaskPanel } from './TaskPanel';
import { roomName, useFeed, useWork, type Msg, type Session } from './data';
import { w } from './words';
import './work.css';

type Props = {
  revision: number | null; onUnauthorized: () => void; session: Session;
  location?: WorkLocation; open: (next?: WorkLocation) => void;
};
export const WorkView = memo(function WorkView({ revision, onUnauthorized, session, location, open }: Props) {
  useLanguage();
  const { change, refresh, reload, error } = useWork(session, onUnauthorized);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [edit, setEdit] = useState<Edit>();
  const [reply, setReply] = useState<Msg>();
  const [wide, setWide] = useState(false);
  const [, updateDrafts] = useReducer(n => n + 1, 0);
  const id = location?.room;
  const task = location?.task;
  const target = location?.message;
  const details = task !== undefined;
  const version = revision + '/' + refresh;
  const inbox = useFeed('', version, error);
  const results = useFeed(query ? JSON.stringify({ search:query }) : null, version, error);
  const chat = useFeed(id ? JSON.stringify({ room_id:id, before:target ? target+1 : undefined }) : null, version, error);
  const timeline = useFeed(task ? JSON.stringify({ room_id:id, task_id:task }) : null, version, error);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 220);
    return () => clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    setWide(false);
    const panel = document.querySelector<HTMLElement>(details ? '.wk-task' : id ? '.wk-chat' : '.wk-inbox');
    if (panel && !panel.contains(document.activeElement) && matchMedia('(max-width: 767px)').matches)
      panel.querySelector<HTMLElement>('button, input')?.focus({ preventScroll:true });
  }, [id, details]);
  const data = inbox.data;
  const room = data?.rooms.find(r => r.id === id);
  const tasks = data?.tasks.filter(t => t.room_id === id) ?? [];
  const names = new Map(data?.agents.map(a => [a.id,a.name]));
  names.set('user',w('我'));
  const enter = (room: string) => open({ room });
  const choose = (task: string) => { if (id) open({ room:id, task }); };
  return <div data-current="" className="wk" data-panel={details ? 'task' : id ? 'chat' : 'inbox'}
    data-wide={details && wide} data-page="work">
    <Inbox feed={query ? results : inbox} names={names} location={location} session={session}
      edit={setEdit} open={open} reload={reload} search={search} setSearch={setSearch}/>
    {data && edit && <RoomEditor agents={data.agents} edit={edit} close={() => setEdit(undefined)}
      enter={enter} change={change}/>}
    {room && data ? <>
      <section className="wk-chat" aria-label={roomName(room,names)}>
        <div className="wk-header">
          <button className="wk-link wk-back" onClick={() => open()}>‹ {w('返回')}</button>
          <h2 title={roomName(room,names)}>{roomName(room,names)}</h2>
          <GlassButton {...chip} onClick={() => setEdit(room)}>{w('編輯')}</GlassButton>
          <GlassButton {...chip} aria-expanded={details} onClick={() => details ? enter(room.id) : choose(tasks[0]?.id ?? '')}>
            {w(details ? '收合' : '詳情')}
          </GlassButton>
        </div>
        {(chat.failed || timeline.failed || inbox.failed) && <button className="wk-link" onClick={reload}>{w('重新載入')}</button>}
        <Messages key={room.id + '/' + target} feed={chat} change={change} target={target}
          names={names} unread={target ? 0 : room.unread} onReply={room.archived ? undefined : setReply} onTask={choose}/>
        {target && <button className="wk-link" onClick={() => enter(room.id)}>↓ {w('最新訊息')}</button>}
        {room.archived ? <p className="wk-empty">{w('已封存')}</p> :
          <Composer key={room.id} room={room} agents={data.agents} change={change} session={session}
            onSent={() => { if (target) enter(room.id); }}
            reply={reply?.room_id === room.id ? reply : undefined} resetReply={() => setReply(undefined)} onDraft={updateDrafts}/>}
      </section>
      {details && <TaskPanel key={room.id} room={room} tasks={tasks} agents={data.agents} selected={task}
        feed={timeline} change={change} choose={choose} close={() => enter(room.id)} expand={() => setWide(!wide)}
        wide={wide} names={names}/>}
    </> : <section className="wk-chat wk-placeholder">
      <svg width="56" height="56" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.25" fill="none" aria-hidden="true">
        <path strokeLinejoin="round" d="M6 18H5a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h14a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3h-7l-6 4zM7 9h10M7 13h6"/>
      </svg>
      <h2>{w(!data ? inbox.failed ? '操作失敗' : '載入中' : '選擇對話')}</h2>
      {id && <button className="wk-link" onClick={() => open()}>{w('返回')}</button>}
      {inbox.failed && <button className="wk-link" onClick={reload}>{w('重新載入')}</button>}
    </section>}
  </div>;
});
