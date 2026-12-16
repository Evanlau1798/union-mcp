import { useEffect, useRef, useState } from 'react';
import { Folder01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { request } from '../api';
import { GlassButton } from '../components/liquid-glass';
import { GlassDialog, GlassDialogAction, GlassDialogClose, GlassDialogContent, GlassDialogFooter, GlassDialogTitle } from '../components/liquid-glass/glass-dialog';
import { chip } from '../work/Composer';
import { w } from '../work/words';
import { type ErrorHandler, type Project, useResource } from './data';
import { d } from './labels';
import './project-dialog.css';

type Directories={path:string;parent:string|null;dirs:{name:string;path:string}[];roots:string[];truncated:boolean};

function Password({busy,value,set}:{busy:boolean;value:string;set:(password:string)=>void}) {
  return <label>{d('本機密碼')}<input type="password" autoComplete="off" required
    value={value} disabled={busy} onChange={e=>set(e.target.value)}/></label>;
}

function AccessNotice() {
  return <p>{d('AI 可列出、讀取和編輯此資料夾及子資料夾的文字檔。常見憑證位置會被排除，其他私人檔案仍可能被讀取。')}</p>;
}

export function ConfirmHome({cwd,busy,cancel,submit}:{
  cwd:string;busy:boolean;cancel:()=>void;submit:(password:string)=>void;
}) {
  const [password,set]=useState('');
  return <GlassDialog open onOpenChange={open=>{if(!open&&!busy)cancel();}}>
    <GlassDialogContent>
      <GlassDialogTitle>{d('允許在家目錄工作？')}</GlassDialogTitle>
      <form className="wk-form dev-projects" onSubmit={e=>{
        e.preventDefault();
        if(password&&!busy){submit(password);set('');}
      }}>
        <code dir="ltr">{cwd}</code>
        <AccessNotice/>
        <Password busy={busy} value={password} set={set}/>
        <GlassDialogFooter>
          <GlassDialogClose disabled={busy}>{w('取消')}</GlassDialogClose>
          <GlassDialogClose disabled={!password||busy} type="submit" variant="solid">{d('允許')}</GlassDialogClose>
        </GlassDialogFooter>
      </form>
    </GlassDialogContent>
  </GlassDialog>;
}

function Folder() {
  return <HugeiconsIcon icon={Folder01Icon} size={18} className="shrink-0" aria-hidden/>;
}

export function ProjectManager({projects,local,error,saved,close,choose}:{
  projects:Project[]; local:boolean; error:ErrorHandler; saved:()=>void; close:()=>void; choose:(id:string)=>void;
}) {
  const [edit,setEdit]=useState<Project|'add'>();
  const [root,setRoot]=useState('');
  const [name,rename]=useState('');
  const [busy,setBusy]=useState(false);
  const [password,setPassword]=useState('');
  const [directory,setDirectory]=useState<Directories>();
  const [loading,setLoading]=useState(false);
  const pending=useRef<AbortController | null>(null);
  useEffect(()=>()=>pending.current?.abort(),[]);
  const selected=edit==='add'?undefined:edit;
  const action=selected?w(selected.archived?'取消封存':'封存'):d('新增專案');
  const recent=projects.filter(p=>!p.archived);
  const archived=projects.filter(p=>p.archived);
  function back() {
    pending.current?.abort();
    setLoading(false);
    setEdit(undefined);
    setPassword('');
    setDirectory(undefined);
    setRoot('');
    rename('');
  }
  async function browse(path?:string) {
    if(busy||loading||(!local&&!password))return;
    const controller=new AbortController();
    pending.current=controller;
    setLoading(true);
    try {
      const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]);
      const data=local
        ? await request<Directories>('/api/work/directories'+(path?'?path='+encodeURIComponent(path):''),{signal})
        : await request<Directories>('/api/work/projects',{method:'POST',signal,body:JSON.stringify({action:'browse',path,password})});
      if(controller.signal.aborted)return;
      setDirectory(data);
      setRoot(data.path);
    } catch(e) {
      if(!controller.signal.aborted)error(e);
    } finally { if(!controller.signal.aborted)setLoading(false); }
  }
  const locked=busy||loading;
  const canSubmit=!locked && !!password && (!!selected || (!!root.trim() && directory?.parent!==null));
  async function submit() {
    if (!canSubmit) return;
    const input=selected?{action:'archive',id:selected.id,archived:!selected.archived}
      :{action:'register',root:root.trim(),name:name.trim()||undefined};
    setBusy(true);
    try {
      const result=await request<{project?:Project}>('/api/work/projects',{method:'POST',body:JSON.stringify({...input,password}),
        signal:AbortSignal.timeout(15000)});
      saved();
      if(!selected && result.project)choose(result.project.id);
      else close();
    } catch(e) { error(e); }
    finally { setPassword(''); setBusy(false); }
  }
  function row(p:Project) {
    const archive=w(p.archived?'取消封存':'封存');
    return <div className="dev-project-row" key={p.id}>
      <button type="button" disabled={p.archived} onClick={()=>choose(p.id)}>
        <Folder/><span><strong>{p.name}</strong><small dir="ltr">{p.root}</small></span>
      </button>
      {p.id!=='home' && <button type="button" className="wk-link" aria-label={archive+' · '+p.name}
        onClick={()=>setEdit(p)}>{archive}</button>}
    </div>;
  }
  return <GlassDialog open onOpenChange={value=>{if(!value&&!busy)close();}}>
    <GlassDialogContent>
      <GlassDialogTitle>{edit?action:d('選擇專案')}</GlassDialogTitle>
      {!edit ? <>
        <div className="wk-form dev-projects">
          <section><h3>{d('最近存取')}</h3>{recent.map(row)}
            {!recent.length && <p>{w('沒有結果')}</p>}</section>
          {!!archived.length && <details><summary>{w('已封存')} · {archived.length}</summary>{archived.map(row)}</details>}
        </div>
        <GlassDialogFooter>
          <GlassDialogClose>{w('取消')}</GlassDialogClose>
          <GlassDialogAction onClick={()=>{setEdit('add');if(local)void browse();}}>{d('新增專案')}</GlassDialogAction>
        </GlassDialogFooter>
      </> : <form className="wk-form dev-projects" onSubmit={e=>{e.preventDefault();void submit();}}>
        {selected ? <>
          <code dir="ltr">{selected.root}</code>
          {!selected.archived && <p>{d('封存會撤銷專案授權並取消尚未派送的指令，執行中的工作會繼續。')}</p>}
        </> : <>
          <div className="dev-path">
            <label>{w('工作目錄')}<input dir="ltr" required maxLength={32767} value={root} disabled={locked}
              onChange={e=>{setRoot(e.target.value);setDirectory(undefined);}}/></label>
            <button className="wk-link" type="button" disabled={locked||(!local&&!password)}
              onClick={()=>browse(root.trim()||undefined)}>{d('瀏覽')}</button>
          </div>
          {!local && !directory && <p>{d('輸入密碼以瀏覽伺服器資料夾')}</p>}
          {loading && <p role="status">{w('載入中')}</p>}
          {directory && <div className="dev-folders" key={directory.path}>
            <div className="wk-tools">
              <button type="button" disabled={locked} onClick={()=>browse()}>{d('家目錄')}</button>
              {directory.roots.map(path=><button type="button" dir="ltr" key={path} disabled={locked}
                onClick={()=>browse(path)}>{path}</button>)}
            </div>
            {directory.parent && <button type="button" disabled={locked} onClick={()=>browse(directory.parent!)}>↑ {d('上層目錄')}</button>}
            {directory.dirs.map(dir=><button type="button" key={dir.path} disabled={locked} onClick={()=>browse(dir.path)}>
              <Folder/><bdi>{dir.name}</bdi></button>)}
            {!directory.dirs.length && <p>{d('沒有子資料夾')}</p>}
            {directory.truncated && <p>{d('部分內容已省略')}</p>}
          </div>}
          <label>{w('名稱')}<input maxLength={100} placeholder={w('選填')} value={name} disabled={busy} onChange={e=>rename(e.target.value)}/></label>
        </>}
        {(!selected || selected.archived) && <AccessNotice/>}
        <Password busy={locked} value={password} set={setPassword}/>
        <GlassDialogFooter>
          <GlassDialogAction disabled={busy} onClick={back}>{w('返回')}</GlassDialogAction>
          <GlassDialogClose disabled={!canSubmit} type="submit" variant="solid">{action}</GlassDialogClose>
        </GlassDialogFooter>
      </form>}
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
