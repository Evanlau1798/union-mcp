import { useEffect, useState } from 'react';
import { GlassButton } from '../components/liquid-glass/glass-button';
import { GlassSelect } from '../components/liquid-glass/glass-select';

const slugs=['introduction','install','stdio','chatgpt','cloudflare','gemini','verification'];
function inline(line:string) {
  return line.split(/(https?:\/\/[^\s）]+|\x60[^\x60]+\x60)/g).map((value,key)=>{
    if(value.startsWith('`')) return <code key={key}>{value.slice(1,-1)}</code>;
    if(!value.startsWith('http'))return value;
    const url=value.replace(/[.,]+$/,'');
    return <span key={key}>{/^https:\/\/(github\.com|platform\.openai\.com)\//.test(url)
      ? <a href={url}>{url} ↗</a>:<code>{url}</code>}{value.slice(url.length)}</span>;
  });
}

export function Docs({zh}:{zh:boolean}){
  const t=(en:string,tw:string)=>zh?tw:en;
  const lang=zh?'.zh-TW':'';
  const [sections,setSections]=useState<string[]>([]);
  const [failed,setFailed]=useState(false);
  const [copied,setCopied]=useState('');
  const [slug,setSlug]=useState(location.hash.slice(1));
  useEffect(()=>{
    const hash=()=>{setSlug(location.hash.slice(1));setCopied('');window.scrollTo(0,0);};
    window.addEventListener('hashchange',hash);
    void fetch('/docs'+lang+'.md').then(async r=>{
      if(!r.ok)throw Error();
      const parts=(await r.text()).split(/^## /m);
      if(parts.length!==slugs.length)throw Error();
      setSections(parts);
    }).catch(()=>setFailed(true));
    return ()=>window.removeEventListener('hashchange',hash);
  },[lang]);
  const i=Math.max(0,slugs.indexOf(slug));
  const titles=sections.map((s,index)=>index===0?t('Introduction','簡介'):s.split('\n')[0]);
  const content=sections[i]?.trim()||'';
  const [heading,...lines]=content.split('\n');
  const previous=i>0 && <a href={'#'+slugs[i-1]}>← {titles[i-1]}</a>;
  return <div className="manual">
    <aside><h2>{t('Getting started','開始使用')}</h2>
      {titles.map((title,k)=><div key={title}>
        {k===2&&<h2>{t('Connections','通道設定')}</h2>}
        {k===6&&<h2>{t('Support','疑難排解')}</h2>}
        <a aria-current={k===i?'page':undefined} href={'#'+slugs[k]}>{title}</a>
      </div>)}
    </aside>
    <article>
      <div className="chapters"><GlassSelect label={t('Section','章節')} hideLabel value={slugs[i]}
        options={titles.map((label,k)=>({label,value:slugs[k]}))} onValueChange={v=>{if(v)location.hash=v;}}/></div>
      <div className="doc-head"><span>{t('Documentation','使用文件')}　/　{titles[i]}</span>
        <GlassButton size="sm" disabled={!content} onClick={async()=>{
          try{await navigator.clipboard.writeText((i?'# ':'')+content);setCopied(t('Copied','已複製'));}
          catch{setCopied(t('Open Markdown','開啟 Markdown'));}
        }}><span aria-live="polite">{copied||t('Copy page','複製此頁')}</span></GlassButton>
      </div>
      {failed&&<p role="alert">{t('Unable to load this guide.','文件載入失敗。')} <a href={'/docs'+lang+'.md'}>Markdown ↗</a></p>}
      <h1>{heading.replace(/^# /,'')}</h1>
      {lines.map((line,k)=>line&&<p key={k}>{inline(line)}</p>)}
      {(i===0||i===6)&&<img src={i?'/dashboard-traffic.png':'/dashboard-overview.png'} alt={i?t('Request history','流量紀錄'):t('Overview','總覽')}/>}
      <nav>{previous}{i<6&&<a href={'#'+slugs[i+1]}>{titles[i+1]} →</a>}</nav>
    </article>
    <aside><h2>{t('For AI agents','給 AI 助理')}</h2>
      <a href={'/docs/'+slugs[i]+lang+'.md'}>Markdown ↗</a>
      <a href={'/llms'+lang+'.txt'}>llms.txt ↗</a>
      <a href={'/llms-full'+lang+'.txt'}>llms-full.txt ↗</a>
      <h2>{t('Resources','其他資源')}</h2>
      <a href={'/guide'+(zh?'?lang=zh-TW':'')}>{t('Visual guide','圖文教學')} →</a>
      <a href="https://github.com/Evanlau1798/union-mcp/issues">GitHub issues ↗</a>
    </aside>
  </div>;
}
