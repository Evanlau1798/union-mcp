import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import { PlusSignIcon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { GlassDialog, GlassDialogClose, GlassDialogContent, GlassDialogFooter, GlassDialogTitle } from '../components/liquid-glass/glass-dialog';
import { request } from '../api';
import { c } from './composerWords';
import { w } from './words';

const MB=1024*1024;
const limits='最多 10 個附件，每個上限 25 MB，合計 50 MB。';
// A restored draft holds the same File objects. Reuse IDs so an ambiguous send retries the same receipt.
const uploaded=new WeakMap<File,string>();

function Thumbnail({file}:{file:File}) {
  const [src,setSrc]=useState('');
  const [zoom,setZoom]=useState(false);
  useEffect(()=>{
    const url=URL.createObjectURL(file);
    setSrc(url);
    return ()=>URL.revokeObjectURL(url);
  },[file]);
  if (!src) return null;
  return <>
    <button type="button" aria-label={c('放大圖片')+' · '+file.name} onClick={()=>setZoom(true)}>
      <img className="size-11 rounded-lg object-cover" alt="" src={src}/>
    </button>
    {zoom && <GlassDialog open onOpenChange={setZoom}>
      <GlassDialogContent>
        <GlassDialogTitle className="wrap-anywhere">{file.name}</GlassDialogTitle>
        <img className="max-h-[65dvh] object-contain" alt={file.name} src={src}/>
        <GlassDialogFooter><GlassDialogClose>{c('關閉')}</GlassDialogClose></GlassDialogFooter>
      </GlassDialogContent>
    </GlassDialog>}
  </>;
}

export function useFiles(files:File[]=[], save:(files:File[])=>void, disabled:boolean, retry:()=>void) {
  const input=useRef<HTMLInputElement>(null);
  const controller=useRef<AbortController|null>(null);
  const [current,setCurrent]=useState<File>();
  const [failed,setFailed]=useState<File>();
  const [error,setError]=useState<typeof limits|'無法上傳空白檔案。'>();
  useEffect(()=>()=>controller.current?.abort(),[]);

  function attach(list:FileList) {
    if (!list.length || disabled) return;
    const next=[...files,...list];
    if (next.length>10 || next.some(f=>f.size>25*MB) || next.reduce((n,f)=>n+f.size,0)>50*MB)
      return setError(limits);
    if (next.some(f=>!f.size)) return setError('無法上傳空白檔案。');
    setError(undefined);
    save(next);
  }
  function remove(index:number) {
    setError(undefined);
    if (failed===files[index]) setFailed(undefined);
    save(files.filter((_,i)=>i!==index));
  }

  async function upload() {
    const abort=new AbortController();
    controller.current=abort;
    setError(undefined);
    setFailed(undefined);
    const ids:string[]=[];
    try {
      for (const file of files) {
        let id=uploaded.get(file);
        if (!id) {
          setCurrent(file);
          try {
            const result=await request<{id:string}>('/api/work/attachments?name='+encodeURIComponent(file.name),{
              method:'POST', body:file, signal:AbortSignal.any([abort.signal,AbortSignal.timeout(120000)]),
            });
            if (abort.signal.aborted) return;
            if (!result.id || typeof result.id!=='string') throw Error();
            id=result.id;
            uploaded.set(file,id);
          } catch {
            if (!abort.signal.aborted) setFailed(file);
            return;
          }
        }
        ids.push(id);
      }
      return ids;
    } finally {
      controller.current=null;
      setCurrent(undefined);
    }
  }
  return {
    upload,
    onPaste(e:ClipboardEvent) {
      if (!e.clipboardData.files.length) return;
      e.preventDefault();
      attach(e.clipboardData.files);
    },
    drop:{
      onDragOver(e:DragEvent) { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); },
      onDrop(e:DragEvent) {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        attach(e.dataTransfer.files);
      },
    },
    button:<>
      <input type="file" multiple hidden ref={input} disabled={disabled}
        onChange={e=>{if(e.target.files)attach(e.target.files);e.target.value='';}}/>
      <button className="wk-icon" type="button" aria-label={c('加入附件')} title={c(limits)}
        disabled={disabled} onClick={()=>input.current?.click()}>
        <HugeiconsIcon icon={PlusSignIcon} size={18} aria-hidden/>
      </button>
    </>,
    preview:<>
      {error && <small role="alert">{c(error)}</small>}
      {!!files.length && <div className="chat-chips" role="group" aria-label={c('附件')}>
        {files.map((file,i)=><div key={i+':'+file.name} className="chat-chip">
          {/^image\/(png|jpeg|webp|gif|avif)$/i.test(file.type) && <Thumbnail file={file}/>}
          <div className="min-w-0"><div className="truncate" title={file.name}>{file.name}</div>
            <small>{file.size<MB?Math.ceil(file.size/1024)+' KB':(file.size/MB).toFixed(1)+' MB'}</small>
          </div>
          <button type="button" disabled={disabled} aria-label={c('移除')+' · '+file.name} onClick={()=>remove(i)}>×</button>
        </div>)}
      </div>}
      {current && <div role="status" className="chat-progress">
        <span className="truncate">{c('上傳中')} · {current.name}</span>
        <button type="button" onClick={()=>controller.current?.abort()}>{w('取消')}</button>
      </div>}
      {failed && <div role="alert" className="chat-progress">
        <span className="truncate">{c('上傳失敗')} · {failed.name}</span>
        <button type="button" disabled={disabled} onClick={retry}>{c('重試')}</button>
      </div>}
    </>,
  };
}
