import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { applyTheme, turnTheme, type ThemeMode } from '../theme';
import { useGlassAppearance } from '../components/liquid-glass/appearance';
import { browserLocale } from '../browser-locale';

export const languages = [
  {value:'en',label:'English'}, {value:'zh-TW',label:'繁體中文'},
  {value:'zh-CN',label:'简体中文'}, {value:'ja',label:'日本語'},
] as const;
type Language = typeof languages[number]['value'];
function read(key:string) {
  try { return localStorage.getItem('union-site-'+key); } catch { return null; }
}
function save(key:string,value:string) {
  try { localStorage.setItem('union-site-'+key,value); } catch { /* Storage may be disabled. */ }
}
function language(value:string|null) {
  return languages.find(l=>l.value===value)?.value;
}
export const route = location.pathname.split('/')[1];
export const selectedLanguage = language(new URLSearchParams(location.search).get('lang')) ?? language(read('lang'));
export const locale = selectedLanguage ?? browserLocale(navigator.language);
if(!selectedLanguage)window.addEventListener('languagechange',()=>{
  if(browserLocale(navigator.language)!==locale)location.reload();
});
export const t = (en:string,tw:string,cn:string,ja:string) => ({en,'zh-TW':tw,'zh-CN':cn,ja})[locale];
export const media = (page:string,theme?:ThemeMode) =>
  '/media/'+(theme==='light'?'light/':'')+(locale==='zh-CN'?'zh-TW':locale)+'/'+page;

export function useMedia(){
  const theme=useGlassAppearance();
  return (page:string)=>media(page,theme);
}
export const link = (page:string,lang:Language|undefined=selectedLanguage) => '/'+(page?page+'/':'')+(lang?'?lang='+lang:'');

export function switchLanguage(value:string|null) {
  const lang=language(value);
  if(!lang&&value!=='auto')return;
  save('lang',lang??'auto');
  const url=new URL(location.href);
  if(lang)url.searchParams.set('lang',lang);
  else url.searchParams.delete('lang');
  location.assign(url);
}

export function setMetadata() {
  const title = ({
    guide:t('Connect a service','連接服務','连接服务','サービスを接続'),
    docs:t('Agent documentation','Agent 設定文件','智能体配置文档','エージェント用ガイド'),
    dashboard:t('Open dashboard','開啟控制台','打开控制台','ダッシュボードを開く')
  } as Record<string,string>)[route] ?? t('Intelligence, United.','多個 AI，一個入口。','多个 AI，一个入口。','複数の AI を、ひとつに。');
  const description=t(
    'Connect ChatGPT, Gemini and local AI clients to one Windows PC with an open-source web harness.',
    '用開源 Web Harness 將 ChatGPT、Gemini 與本機 AI 客戶端連到同一台 Windows 電腦。',
    '用开源 Web Harness 将 ChatGPT、Gemini 与本地 AI 客户端连接到同一台 Windows 电脑。',
    'オープンソースの Web ハーネスで ChatGPT、Gemini、ローカルの AI クライアントを 1 台の Windows PC に接続。');
  document.title='Union MCP — '+title;
  document.documentElement.lang=locale;
  const base='https://union-mcp.evanlau1798.com';
  const entries={'description':description,'og:title':document.title,'og:description':description,
    'og:locale':t('en_US','zh_TW','zh_CN','ja_JP'),'og:url':base+link(route,locale),'og:image':base+media('overview')+'.jpg'};
  for(const [name,content] of Object.entries(entries)){
    const meta=document.querySelector<HTMLMetaElement>('meta[name="'+name+'"],meta[property="'+name+'"]')!;
    meta.content=content;
  }
  for(const {value} of [...languages,{value:'x-default'}] as const){
    const alternate=document.createElement('link');
    alternate.rel='alternate';
    alternate.hreflang=value;
    alternate.href=base+link(route,value==='x-default'?'en':value);
    document.head.append(alternate);
  }
}

export const local='http://127.0.0.1:28330';
const scheme=matchMedia('(prefers-color-scheme: dark)');
const system=():"light"|"dark"=>scheme.matches?'dark':'light';
export function useAppearance() {
  const [choice,setChoice]=useState<ThemeMode|'auto'>(()=>{
    const saved=read('theme');
    return saved==='dark'||saved==='light'?saved:'auto';
  });
  const [os,setOs]=useState(system);
  const [dashboard,setDashboard]=useState<ThemeMode>();
  const pending=useRef<ThemeMode|null>(null);
  const [offline,setOffline]=useState(false);
  const appearance=choice==='auto'?dashboard??os:choice;
  useLayoutEffect(()=>{
    applyTheme(appearance);
  },[appearance]);
  useEffect(()=>{
    const changed=()=>setOs(system());
    scheme.addEventListener('change',changed);
    return ()=>scheme.removeEventListener('change',changed);
  },[]);
  const discover=route==='dashboard'||choice==='auto';
  useEffect(()=>{
    if(!discover)return;
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),3500);
    let disposed=false;
    void (async()=>{
      try{
        if(route!=='dashboard'){
          const permission=await navigator.permissions.query({name:'local-network-access' as PermissionName});
          if(permission.state!=='granted')return;
        }
        if(controller.signal.aborted)return;
        const res=await fetch(local+'/api/discovery',{credentials:'omit',redirect:'error',cache:'no-store',signal:controller.signal});
        const data=res.ok&&await res.json();
        if(disposed)return;
        if(data?.product==='union-mcp'){
          if(route==='dashboard')location.replace(local);
          else if(data.theme==='light'||data.theme==='dark')setDashboard(data.theme);
          return;
        }
      }catch{ /* A blocked request and an offline dashboard share the same fallback. */ }
      finally{ clearTimeout(timeout); }
      if(!disposed&&route==='dashboard')setOffline(true);
    })();
    return ()=>{ disposed=true;clearTimeout(timeout);controller.abort(); };
  },[discover]);
  function toggleTheme(){
    const next=(pending.current??appearance)==='dark'?'light':'dark';
    pending.current=next;
    save('theme',next);
    turnTheme(next,()=>{
      if(pending.current!==next)return;
      pending.current=null;
      flushSync(()=>setChoice(next));
    });
  }
  return {toggleTheme,appearance,offline};
}
