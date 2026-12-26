import { useEffect, useState } from 'react';
import { GlassButton } from '../components/liquid-glass/glass-button';
import { GlassSelect } from '../components/liquid-glass/glass-select';

import { slugs } from '../../site-guide';
import { locale, link, t, useMedia } from './preferences';

const groups:Record<string,string>={
  introduction:t('Getting started','開始使用','开始使用','はじめに'),
  stdio:t('Desktop and OpenAI Tunnel','桌面程式與 OpenAI Tunnel','桌面客户端与 OpenAI Tunnel','デスクトップと OpenAI Tunnel'),
  cloudflare:t('Remote HTTP','HTTP 遠端','HTTP 远端','リモート HTTP'),
  verification:t('Check the connection','檢查連線','检查连接','接続チェック'),
  overview:t('Dashboard','控制台','控制台','ダッシュボード'),
  updates:t('Support','更新與疑難排解','更新与故障排查','更新とトラブル対処'),
};
function inline(line:string) {
  return line.split(/(https?:\/\/[^\s）]+|\x60[^\x60]+\x60)/g).map((value,key)=>{
    if(value.startsWith('`')) return <code key={key}>{value.slice(1,-1)}</code>;
    if(!value.startsWith('http'))return value;
    const url=value.replace(/[.,]+$/,'');
    return <span key={key}>{/^https:\/\/(github\.com|platform\.openai\.com)\//.test(url)
      ? <a href={url}>{url} ↗</a>:<code>{url}</code>}{value.slice(url.length)}</span>;
  });
}

export function Docs(){
  const media=useMedia();
  const lang=locale==='en'?'':'.'+locale;
  const [sections,setSections]=useState<string[]>([]);
  const [failed,setFailed]=useState(false);
  const [copied,setCopied]=useState(false);
  const [slug,setSlug]=useState(location.hash.slice(1));
  useEffect(()=>{
    const hash=()=>{setSlug(location.hash.slice(1));setCopied(false);window.scrollTo(0,0);};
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
  const titles=sections.map((s,index)=>index===0?t('Introduction','簡介','简介','ガイドの使い方'):s.split('\n')[0]);
  const content=sections[i]?.trim()||'';
  const [heading,...lines]=content.split('\n');
  const screenshot=i===0?'overview':slugs[i]==='verification'?'traffic':['overview','traffic','connections','channels','settings'].includes(slugs[i])?slugs[i]:null;
  const previous=i>0 && <a href={'#'+slugs[i-1]}>← {titles[i-1]}</a>;
  return <div className="manual">
    <aside>
      {titles.map((title,k)=><div key={slugs[k]}>
        {groups[slugs[k]]&&<h2>{groups[slugs[k]]}</h2>}
        <a aria-current={k===i?'page':undefined} href={'#'+slugs[k]}>{title}</a>
      </div>)}
    </aside>
    <article>
      <div className="chapters"><GlassSelect label={t('Section','章節','章节','章')} hideLabel value={slugs[i]}
        options={titles.map((label,k)=>({label,value:slugs[k]}))} onValueChange={v=>{if(v)location.hash=v;}}/></div>
      <div className="doc-head"><span>{t('Documentation','使用手冊','使用手册','マニュアル')}　/　{titles[i]}</span>
        <GlassButton size="sm" disabled={!content} onClick={async()=>{
          try{await navigator.clipboard.writeText((i?'# ':'')+content);setCopied(true);}
          catch{location.assign('/docs/'+slugs[i]+lang+'.md');}
        }}><span aria-live="polite">{copied?t('Copied','已複製','已复制','コピー済み'):t('Copy page','複製此頁','复制此页','ページをコピー')}</span></GlassButton>
      </div>
      {failed&&<p role="alert">{t('Unable to load this guide.','文件載入失敗。','文档加载失败。','ガイドを読み込めません。')} <a href={'/docs'+lang+'.md'}>Markdown ↗</a></p>}
      <h1>{heading.replace(/^# /,'')}</h1>
      {lines.map((line,k)=>{
        if(line.startsWith('### '))return <h2 key={k}>{line.slice(4)}</h2>;
        if(line.startsWith('> '))return <blockquote key={k}>{inline(line.slice(2))}</blockquote>;
        if(line.startsWith('`')&&line.endsWith('`')&&line.includes('` → `'))
          return <ol className="doc-flow" key={k}>{line.slice(1,-1).split('` → `').map(step=><li key={step}>{step}</li>)}</ol>;
        return line&&<p key={k}>{inline(line)}</p>;
      })}
      {screenshot&&<><small>{t("Earlier dashboard layout","舊版控制台畫面","旧版控制台界面","旧版の画面")}</small><img src={media(screenshot)+'.jpg'} alt={titles[slugs.indexOf(screenshot)]}/></>}
      <nav>{previous}{i<slugs.length-1&&<a href={'#'+slugs[i+1]}>{titles[i+1]} →</a>}</nav>
    </article>
    <aside><h2>{t('For AI agents','給 AI 助理','供 AI 助手使用','AI エージェント向け')}</h2>
      <a href={'/docs/'+slugs[i]+lang+'.md'}>Markdown ↗</a>
      <a href={'/llms'+lang+'.txt'}>llms.txt ↗</a>
      <a href={'/llms-full'+lang+'.txt'}>llms-full.txt ↗</a>
      <h2>{t('Resources','其他資源','其他资源','参考資料')}</h2>
      <a href={link('guide')}>{t('Visual guide','圖文教學','图文教程','図解ガイド')} →</a>
      <a href="https://github.com/Evanlau1798/union-mcp/issues">{t('GitHub issues','在 GitHub 回報問題','在 GitHub 反馈问题','GitHub で問題を報告')} ↗</a>
    </aside>
  </div>;
}
