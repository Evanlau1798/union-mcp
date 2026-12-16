import { useState } from 'react';
import { languageState } from '../i18n';
import { c } from './composerWords';
import type { Attachment } from './data';

const labels = {
  下載:['Download','下载','ダウンロード'],
  已失效:['No longer available','已失效','期限切れ'],
  無法預覽:['Preview unavailable','无法预览','プレビューできません'],
} as const;
function label(key:keyof typeof labels) {
  const lang=languageState().resolved;
  return lang==='zh-TW'?key:labels[key][{en:0,'zh-CN':1,ja:2}[lang]];
}

export function TimelineAttachment({file,preview}:{file:Attachment;preview:(url:string)=>void}) {
  const [failed,fail]=useState(false);
  const name=<bdi>{file.name}</bdi>;
  if (file.expired || !/^[a-z0-9_-]+$/i.test(file.id))
    return <div className="wk-file"><span>{name} · {label('已失效')}</span></div>;
  const url='/api/work/attachments/'+encodeURIComponent(file.id);
  const size=file.size<1048576?Math.ceil(file.size/1024)+' KB':(file.size/1048576).toFixed(1)+' MB';
  return <div className="wk-file">
    {/^image\/(png|jpeg|webp|gif|avif)$/i.test(file.mime) && (failed ? <small>{label('無法預覽')}</small> :
      <button type="button" aria-label={c('放大圖片')+' · '+file.name} onClick={()=>preview(url)}>
        <img loading="lazy" src={url} alt="" onError={()=>fail(true)}/>
      </button>)}
    <a download href={url}>{label('下載')} · {name} <small>{size}</small></a>
  </div>;
}
