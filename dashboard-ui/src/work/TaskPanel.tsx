import { useEffect, useMemo, useRef, useState } from 'react';
import { GlassButton, GlassSelect, GlassTabs } from '../components/liquid-glass';
import type { ErrorHandler } from '../develop/data';
import { useLocalModels } from '../develop/LocalModels';
import { d } from '../develop/labels';
import { ChatBox, SendButton } from './ChatBox';
import { chip, primary } from './Composer';
import { botNames, type Agent, type Change, type Feed, type Msg, type Room, type Session, type Task } from './data';
import { Messages } from './Messages';
import { groupTools, type ToolSelection } from './ToolStack';
import { w } from './words';

type Props = {
  error: ErrorHandler; session?:Session; embedded?:boolean;
  room: Room; tasks: Task[]; agents: Agent[]; selected: string; feed: Feed; change: Change;
  choose: (id: string) => void; close: () => void; expand: () => void; wide: boolean; names: Map<string,string>;
  tool?: ToolSelection; toolFeed: Feed; switchTab: (tab: ToolSelection['tab']) => void;
  onTools: (m: Msg) => void; onReply?: (m: Msg) => void;
};
function Start({ room, agents, change, choose, resume, error }: Pick<Props,'error'|'room'|'agents'|'change'|'choose'> & { resume?: Task }) {
  const available = resume ? [] : agents.filter(a => !a.archived && a.id !== 'codex' && room.members.includes(a.id));
  const names = botNames(agents);
  const [agent, assign] = useState(resume ? 'codex' : available[0]?.id ?? '');
  const [title, setTitle] = useState('');
  const [cwd, setCwd] = useState(resume?.cwd ?? '');
  const [thread, setThread] = useState(resume?.thread_id ?? '');
  const [busy, setBusy] = useState(false);
  const native = agent === 'codex';
  const {status,notice} = useLocalModels(native,error);
  const valid = !!title.trim() && (native ? status==='ready' && !!cwd.trim() : available.some(a => a.id === agent));
  async function start() {
    if (busy || !valid) return;
    setBusy(true);
    const result = await change({ action:native ? 'codex_start' : 'task', room_id:room.id,
      title:title.trim(), cwd:cwd.trim() || undefined, agent_id:native ? undefined : agent,
      thread_id:native && thread.trim() || undefined });
    setBusy(false);
    if (result?.task_id) choose(result.task_id);
    if (result?.pending) choose('');
  }
  return <form className="wk-form" onSubmit={e => { e.preventDefault(); void start(); }}>
    <GlassSelect tempo="quick" label={w('指派給')} placeholder={w('指派給')} value={agent||null} disabled={busy}
      options={[{value:'codex', label:w('本機 AI')},
        ...available.map(a => ({value:a.id, label:names.get(a.id)+' · '+a.platform}))]}
      onValueChange={id => { if (id && id !== agent) { assign(id); setCwd(''); setThread(''); } }}/>
    {notice}
    {agent && (!native || status==='ready') && <>
      <label>{w('工作內容')}
        <textarea required rows={3} maxLength={4096} value={title} onChange={e => setTitle(e.target.value)}/>
      </label>
      <label>{w('工作目錄')}
        <input required={native} placeholder={native ? undefined : w('選填')} maxLength={32767} value={cwd} onChange={e => setCwd(e.target.value)}/>
      </label>
      {native && <label>{w('執行緒')}
        <input placeholder={w('選填')} maxLength={512} value={thread} onChange={e => setThread(e.target.value)}/>
      </label>}
      <GlassButton {...primary} type="submit" disabled={!valid || busy}>
        {w(native && thread.trim() ? '續接' : '啟動')}
      </GlassButton>
    </>}
  </form>;
}

function Instructions({ task, change }: { task:Task; change:Change }) {
  const [text, setText] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  async function submit(stop: boolean) {
    if (busy) return;
    setBusy(true);
    const result = await change({ action:stop ? 'stop' : 'steer', task_id:task.id, text:stop ? undefined : text });
    setBusy(false);
    if (result && !stop) setText('');
    setConfirm(false);
  }
  return <ChatBox tools={<>
      {confirm ? <>
        <GlassButton {...chip} disabled={busy} onClick={() => setConfirm(false)}>{w('取消')}</GlassButton>
        <GlassButton {...chip} className="chip danger" disabled={busy} onClick={() => submit(true)}>{w('確認停止')}</GlassButton>
      </> : <>
        <GlassButton {...chip} className="chip danger" disabled={busy} onClick={() => setConfirm(true)}>{w('停止工作')}</GlassButton>
        <span className="grow"/>
        <SendButton label={w('補充指示')} disabled={busy || !text.trim()} onClick={() => submit(false)}/>
      </>}
  </>}>
    <textarea aria-label={w('補充指示')} rows={2} disabled={busy} placeholder={w('補充指示')} value={text}
      maxLength={16000} onChange={e => setText(e.target.value)}/>
  </ChatBox>;
}

export function TaskPanel({ error, room, tasks, agents, selected, feed, change, choose, close, expand, wide, names,
  tool, toolFeed, switchTab, onTools, onReply, session, embedded }: Props) {
  const task = tasks.find(t => t.id === selected);
  const [resume, setResume] = useState<Task>();
  const active = !room.archived && task && ['queued','waiting','running'].includes(task.status);
  const showing = tool?.tab === 'tools';
  const messages = toolFeed.data?.messages;
  const records = useMemo(() => tool && messages
    ? groupTools(messages).find(row => row.tools?.some(m => m.id === tool.id))?.tools
    : undefined, [messages, tool?.id]);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    panel.current?.querySelector<HTMLElement>('.wk-scroll')?.focus({ preventScroll:true });
  }, [tool?.id, !!records]);
  return <section className="wk-task" aria-label={w('詳情')}>
    {!embedded && <div className="wk-header">
      {showing && tool.fromTask && <button className="wk-icon" aria-label={w('返回')} onClick={() => switchTab('task')}>‹</button>}
      <h2>{w('詳情')}</h2>
      <button className="wk-link wk-wide" onClick={expand}>{w(wide ? '收合' : '全寬')}</button>
      <button className="wk-icon" aria-label={w('收合')} onClick={close}>×</button>
    </div>}
    {tool && <GlassTabs size="sm" className="detail-tabs wk-tool-tabs" aria-label={w('詳情')}
      value={tool.tab} onValueChange={switchTab} options={[
        { value:'task', label:w('工作階段') }, { value:'tools', label:w('工具紀錄') },
      ]}/>}
    {showing && <div className="wk-tool-view" ref={panel}>
      {records ? <Messages key={tool.id} feed={toolFeed} records={records} names={names} agents={agents}
        change={change} onReply={onReply} target={tool.id}/> :
        <p className="wk-empty" role="status">{w(toolFeed.failed ? '操作失敗' : messages ? '沒有結果' : '載入中')}</p>}
    </div>}
    <div className="wk-session" hidden={showing}>
      <div className="wk-context">
        <GlassSelect tempo="quick" label={w('工作階段')} hideLabel value={selected || '-'}
          onValueChange={id => { setResume(undefined); choose(id && id !== '-' ? id : ''); }}
          options={[{value:'-',label:w(room.archived ? '工作階段' : '新增工作')},
            ...tasks.map(t => ({value:t.id,label:w(t.status)+' · '+t.title}))]}/>
      </div>
      {selected && !task ? <p className="wk-empty">{w('載入中')}</p> : task && !resume ? <>
        {(!embedded || task.thread_id) && <div className="wk-info">
          {!embedded && <strong>{names.get(task.agent_id) ?? task.agent_id} · {w(task.status)}</strong>}
          {!embedded && task.cwd && <code>{task.cwd}</code>}
          {task.thread_id && <code>{w('執行緒')} · {task.thread_id}</code>}
          {!room.archived && !active && task.thread_id && <GlassButton {...chip} onClick={() => setResume(task)}>
            {w('續接')}
          </GlassButton>}
        </div>}
        <Messages key={task.id} session={session} feed={feed} change={change} names={names} agents={agents} canClear={active} onTools={onTools}/>
        {active && <Instructions key={task.id} change={change} task={task}/>}
      </> : <div className="wk-scroll">
        {resume && <button className="wk-link" onClick={() => setResume(undefined)}>{w('取消')}</button>}
        {!room.archived && <Start error={error} key={resume?.id} room={room} agents={agents} change={change}
          choose={id => { setResume(undefined); choose(id); }} resume={resume}/>}
      </div>}
    </div>
  </section>;
}
