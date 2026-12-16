import { useState } from 'react';
import { request } from '../api';
import { GlassButton, GlassSelect } from '../components/liquid-glass';
import { GlassDialog, GlassDialogClose, GlassDialogContent, GlassDialogFooter, GlassDialogTitle } from '../components/liquid-glass/glass-dialog';
import { chip } from '../work/Composer';
import { w } from '../work/words';
import { type ErrorHandler, type Project, type Projects, useResource } from './data';
import { d } from './labels';
import './project-dialog.css';

export function ProjectManager({projects,error,saved,close}:{
  projects:Project[]; error:ErrorHandler; saved:()=>void; close:()=>void;
}) {
  const [selected,select]=useState<Project>();
  const [root,setRoot]=useState('');
  const [name,rename]=useState('');
  const [busy,setBusy]=useState(false);
  const [password,setPassword]=useState('');
  const action=selected?w(selected.archived?'取消封存':'封存'):d('新增專案');
  async function submit() {
    if (busy || !password || (!selected && !root.trim())) return;
    const input=selected?{action:'archive',id:selected.id,archived:!selected.archived}
      :{action:'register',root:root.trim(),name:name.trim()||undefined};
    setBusy(true);
    try {
      await request<Projects>('/api/work/projects',{method:'POST',body:JSON.stringify({...input,password}),
        signal:AbortSignal.timeout(15000)});
      saved();
      close();
    } catch(e) { error(e); }
    finally { setPassword(''); setBusy(false); }
  }
  return <GlassDialog open onOpenChange={value=>{if(!value&&!busy)close();}}>
    <GlassDialogContent>
      <GlassDialogTitle>{d('專案')}</GlassDialogTitle>
      <form className="wk-form dev-projects" onSubmit={e=>{e.preventDefault();void submit();}}>
        <GlassSelect tempo="quick" disabled={busy} label={d('專案')} hideLabel value={selected?.id??'-'}
          onValueChange={id=>{select(projects.find(p=>p.id===id));setPassword('');}}
          options={[{value:'-',label:d('新增專案')}, ...projects.map(p=>({
            value:p.id,label:p.name+(p.archived?' · '+w('已封存'):''),
          }))]}/>
        {selected ? <code>{selected.root}</code> : <>
          <label>{w('工作目錄')}<input required value={root} disabled={busy} onChange={e=>setRoot(e.target.value)}/></label>
          <label>{w('名稱')}<input maxLength={100} placeholder={w('選填')} value={name} disabled={busy} onChange={e=>rename(e.target.value)}/></label>
        </>}
        <label>{d('本機密碼')}<input type="password" autoComplete="current-password" required
          value={password} disabled={busy} onChange={e=>setPassword(e.target.value)}/></label>
        <GlassDialogFooter>
          <GlassDialogClose disabled={busy} type="button">{w('取消')}</GlassDialogClose>
          <GlassDialogClose disabled={busy||!password||(!selected&&!root.trim())} type="submit" variant="solid">{action}</GlassDialogClose>
        </GlassDialogFooter>
      </form>
    </GlassDialogContent>
  </GlassDialog>;
}

type Origin='preexisting'|'during'|'unknown';
function origin(value?:Origin) {
  return d(value==='preexisting'?'執行前已存在':value==='during'?'執行期間有變更（來源未確認）':'來源未知');
}
type FileRow={origin?:Origin;path:string;added:number;removed:number;status:string;omitted:boolean};
export function Diff({project,error,taskId}:{project:Project;error:ErrorHandler;taskId:string}) {
  const [path,select]=useState('');
  const [version,reload]=useState(0);
  const url='/api/work/projects/'+encodeURIComponent(project.id)+'/diff?task='+encodeURIComponent(taskId);
  const listing=useResource<{files:FileRow[];truncated:boolean}>(url,error,version);
  const detail=useResource<{origin?:Origin;path:string;diff:string;truncated:boolean}>(
    path?url+'&path='+encodeURIComponent(path):undefined,error,version);
  const result=path?detail:listing;
  return <div className="wk-scroll dev-diff">
    <div className="wk-tools">
      {path && <button className="wk-link" onClick={()=>select('')}>‹ {w('返回')}</button>}
      <GlassButton {...chip} onClick={()=>reload(version+1)}>{w('重新載入')}</GlassButton>
    </div>
    <p>{d('工作目錄與HEAD的差異')}</p>
    {!result?.data && <p role="status">{w(result?'操作失敗':'載入中')}</p>}
    {path ? <>
      <strong>{path}</strong>{detail?.data && <p>{origin(detail.data.origin)}</p>}
      <pre>{detail?.data?.diff.split('\n').map((line,i)=><span key={i}
        data-sign={line[0]}>{line}{'\n'}</span>)}</pre>
    </> : listing?.data && <>
      {!listing.data.files.length && <p>{w('沒有結果')}</p>}
      {listing.data.files.map(file=><button className="wk-row" disabled={file.omitted} key={file.path}
        onClick={()=>select(file.path)} title={file.path}>
        <span>{file.status}</span><strong>{file.path}</strong>
        <span>{file.omitted?'…':('+'+file.added+' −'+file.removed)}</span>
        <small>{origin(file.origin)}</small>
      </button>)}
    </>}
    {result?.data?.truncated && <p>{d('部分內容已省略')}</p>}
  </div>;
}
