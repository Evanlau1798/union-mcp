import {LinkLabel} from './SessionDirectory';
import {nav} from './navLabels';
import {useEffect,useState} from 'react';
import {request} from '../api';
import {GlassDialog,GlassDialogTitle,GlassDialogContent,GlassDialogClose,GlassDialogFooter} from '../components/liquid-glass/glass-dialog';
import {w,visibleText} from './words';

import type {Msg} from './data';
import {TimelineAttachment} from './TimelineAttachment';
import {Picture} from './History';

type Props={id:string;names:Map<string,string>};
type Page={name:string;status?:string;messages:(Pick<Msg,'id'|'text'|'kind'|'sender_id'|'image_id'|'attachments'>&{output?:string})[];cursor:string|null};
function Preview({id,names}:Props){
  const [picture,show]=useState<string>();
  const [data,set]=useState<Page>();
  const [cursor,older]=useState<string>();
  const [failed,fail]=useState(false);
  useEffect(()=>{
    const abort=new AbortController();
    void request<Page>('/api/work',{method:'POST',signal:abort.signal,body:JSON.stringify({
      action:'read_chat',session_id:id,cursor,turn_limit:25,include_outputs:true
    })}).then(next=>{
      if(!abort.signal.aborted)set(prev=>({...next,messages:[...next.messages,...(prev?.messages??[])]}));
    }).catch(()=>{if(!abort.signal.aborted)fail(true)});
    return ()=>abort.abort();
  },[id,cursor]);
  const peer=data?.messages.find(m=>m.sender_id!=='user');
  const title=data?.name==='DM'&&peer?names.get(peer.sender_id):data?.name;
  return <GlassDialogContent>
    <GlassDialogTitle>{title??w('工作階段')}</GlassDialogTitle>
    <div className="grid gap-3 max-h-[55dvh] overflow-auto text-sm">
      {failed?<p role="alert">{w('操作失敗')}</p>:!data?<p>{w('載入中')}</p>:data.cursor&&
        <button className="wk-link" disabled={data.cursor===cursor} onClick={()=>older(data.cursor!)}>{w('更早的訊息')}</button>}
      {data?.messages.map(m=><div key={m.id} className="whitespace-pre-wrap wrap-anywhere">
        <small className="block opacity-60">{m.sender_id==='user'?w('我'):names.get(m.sender_id)}
          {m.kind!=='message'&&' · '+w(m.kind==='image'?'圖片':m.kind)}</small>{visibleText(m.text)}
        {m.output&&<details><summary>{w('詳情')}</summary>{m.output}</details>}
        {m.attachments?.map(file=><TimelineAttachment key={file.id} file={file} preview={show}/>)}
        {m.image_id&&<button className="wk-link block" onClick={()=>show('/api/work/images/'+encodeURIComponent(m.image_id!))}>{w('圖片')}</button>}
      </div>)}
    </div>
    {picture&&<Picture src={picture} close={()=>show(undefined)}/>}
    <GlassDialogFooter><GlassDialogClose>{nav('關閉')}</GlassDialogClose></GlassDialogFooter>
  </GlassDialogContent>;
}
export function SessionLink({id,names}:Props){
  const [open,set]=useState(false);
  return <><button className="wk-link wk-session-link" title={'union://session/'+id} onClick={()=>set(true)}><LinkLabel id={id}/></button>
    {open&&<GlassDialog open onOpenChange={set}><Preview id={id} names={names}/></GlassDialog>}</>;
}
