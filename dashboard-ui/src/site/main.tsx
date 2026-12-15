import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { GlassButton } from '../components/liquid-glass/glass-button';
import { GlassAppearance } from '../components/liquid-glass/appearance';
import './site.css';

const github = 'https://github.com/Evanlau1798/union-mcp';
const command = 'irm https://union-mcp.evanlau1798.com/install | iex';
const local = 'http://127.0.0.1:28330';
const route = location.pathname.split('/')[1];
const zh = new URLSearchParams(location.search).get('lang') === 'zh-TW';
const t = (en: string, tw: string) => zh ? tw : en;
const link = (page: string) => '/'+page+(zh ? '?lang=zh-TW' : '');
document.documentElement.lang = t('en','zh-Hant');

function Install() {
  const [label, setLabel] = useState(t('Copy','複製'));
  return <div className="install">
    <div className="command"><code>{command}</code>
      <GlassButton size="md" onClick={async () => {
        try { await navigator.clipboard.writeText(command); setLabel(t('Copied','已複製')); }
        catch { setLabel(t('Copy manually','請手動複製')); }
      }}><span aria-live="polite">{label}</span></GlassButton>
    </div>
    <small>Windows x64 · PowerShell　<a href={github+'/releases/latest'}>{t('Download ZIP ↓','下載 ZIP ↓')}</a></small>
  </div>;
}

function Dashboard() {
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch(local+'/api/discovery',{credentials:'omit',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(3500)});
        if (res.ok && (await res.json()).product === 'union-mcp') { location.replace(local); return; }
      } catch { /* A blocked loopback request and an offline dashboard share a manual fallback. */ }
      setOffline(true);
    })();
  },[]);
  return <article>
    <h1>{offline ? t('Open on this PC','在這部電腦開啟') : t('Looking for Union MCP…','正在尋找本機控制台…')}</h1>
    {offline && <>
      <p>{t('Start Union MCP.exe, allow local network access in your browser, or open the dashboard directly. On a phone, use the private HTTPS link from Settings on your PC.','請啟動 Union MCP.exe，允許瀏覽器存取本機網路，或直接開啟控制台。手機請使用電腦設定內的私人 HTTPS 網址。')}</p>
      <GlassButton asChild><a href="union-mcp://dashboard">{t('Launch Union MCP','啟動 Union MCP')}</a></GlassButton>　<a href={local}>127.0.0.1:28330 ↗</a>
      <h2>{t('First time here?','尚未安裝？')}</h2><Install/>
    </>}
  </article>;
}

function Guide(){
  return <article>
    <h1>{t('Connect your first AI.','連接第一個 AI 服務。')}</h1>
    <p>{t('Run in PowerShell. Choose a local username and set your password twice in the terminal. Sign in to the dashboard on this PC.','在 PowerShell 執行。在終端機設定帳號並輸入兩次密碼，再登入這部電腦的控制台。')}</p>
    <Install/>
    <img src="/dashboard-overview.png" alt={t('Union MCP overview with live channels','控制台總覽與在線通道')}/>
    <h2>{t('Choose a channel','選擇通道')}</h2>
    <p>{t('Open Channels → Add. Use a different name and state directory for each connection.','前往通道 → 新增通道。每條連線使用不同名稱與狀態目錄。')}</p>
    {[
      ['Local stdio',t('Select local stdio. Save, then copy command, args and env into your desktop client and restart it.','選擇本機 stdio，儲存後將 command、args 和 env 複製到桌面客戶端，再重啟客戶端。')],
      ['ChatGPT',t('Create a Secure MCP Tunnel in OpenAI Platform. In the OpenAI channel enter its ID and restricted runtime key locally, start it and select that tunnel in your custom ChatGPT app.','在 OpenAI Platform 建立 Secure MCP Tunnel。在本機 OpenAI 通道填入 ID 與限權金鑰，啟動後於 ChatGPT 自訂應用選取隧道。')],
      ['Cloudflare Tunnel',t('Protect a dedicated hostname with Access and allow only your email. Route it to 127.0.0.1:28329. In the HTTP channel enter the origin, Access issuer, audience, email and tunnel token. Start and verify anonymous access is refused.','用 Access 保護專用主機名稱，只允許自己的信箱。Tunnel 指向 127.0.0.1:28329。在 HTTP 通道填入網站來源、簽發者、AUD、信箱與 Tunnel 權杖。啟動後確認匿名請求受到拒絕。')],
      ['Gemini',t('After Cloudflare is ready, add a connected app in Gemini using your HTTPS address ending in /mcp. Authorize through Access and open a new chat.','完成 Cloudflare 設定後，在 Gemini 新增連結應用，輸入結尾為 /mcp 的 HTTPS 網址。經 Access 授權後開新對話。')]
    ].map(([title,text])=><section key={title}><h3>{title}</h3><p>{text}</p></section>)}
    <h2>{t('Verify the connection','驗證連線')}</h2>
    <p>{t('Ask the AI to open and close a context without reading any files. Look for both calls in Traffic.','請 AI 開啟再關閉一個工作階段，不讀取任何檔案。在流量頁確認兩筆呼叫。')}</p>
    <img loading="lazy" src="/dashboard-traffic.png" alt={t('Traffic log','流量紀錄')}/>
    <a href={link('docs')}>{t('Agent instructions','Agent 設定文件')} →</a>
  </article>;
}

function Docs(){
  const [guide,setGuide] = useState('');
  useEffect(()=>{ void fetch('/docs.md').then(r=>r.ok?r.text():'').then(setGuide).catch(()=>{}); },[]);
  return <article><h1>{t('Agent guide','Agent 設定指南')}</h1>
    <a href="/docs.md">Markdown ↗</a>
    {guide.split('\n').map((s,i)=>s.startsWith('## ') ? <h2 key={i}>{s.slice(3)}</h2> : s && !s.startsWith('# ') ? <p key={i}>{s.replaceAll('`','')}</p> : null)}
  </article>;
}

function Home(){
  return <>
    <div className="hero">
      <div className="intro">
        <h1>{t('Intelligence,','多個 AI，')} <span>{t('United.','一個入口。')}</span></h1>
        <p>{t('Connect ChatGPT, Gemini and local AI clients to your PC through one open-source web harness.','用一個開源 Web Harness，將 ChatGPT、Gemini 和本機 AI 客戶端連到你的電腦。')}</p>
        <Install/>
      </div>
      <div className="stage"><img src="/dashboard-overview.png" fetchPriority="high" alt={t('Union MCP dashboard','Union MCP 控制台')}/></div>
    </div>
    <article className="feature"><div><h2>{t('One view of every call.','每次呼叫，一目了然。')}</h2>
      <p>{t('See what ran, how long it took and what came back. Follow a request across channels from your PC or phone.','從電腦或手機查看指令、耗時與回傳內容，追蹤各個通道的請求。')}</p>
      <GlassButton asChild><a href={link('guide')}>{t('Connect a service','連接服務')} →</a></GlassButton></div>
      <img loading="lazy" src="/dashboard-mobile.png" alt={t('Mobile overview','手機總覽')}/>
    </article>
  </>;
}

function App(){
  return <GlassAppearance.Provider value="light">
    <header><a className="brand" href={link('')}><img width="32" height="32" src="/union.svg" alt=""/>Union MCP</a>
      <a href={link('guide')}>{t('Guide','教學')}</a><a className="wide" href={link('docs')}>Docs</a>
      <a href={zh?'?lang=en':'?lang=zh-TW'}>{t('繁中','EN')}</a>
      <GlassButton asChild size="sm"><a href={link('dashboard')}>{t('Dashboard','控制台')} ↗</a></GlassButton>
    </header>
    <main>{route==='dashboard'?<Dashboard/>:route==='guide'?<Guide/>:route==='docs'?<Docs/>:<Home/>}</main>
    <footer><a href={github}>GitHub ↗</a><a href={link('docs')}>Agent docs</a><a href={github+'/blob/main/LICENSE'}>Apache 2.0</a></footer>
  </GlassAppearance.Provider>;
}
createRoot(document.getElementById('root')!).render(<App/>);
