import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { HugeiconsIcon } from '@hugeicons/react';
import { Moon02Icon, Sun03Icon } from '@hugeicons/core-free-icons';
import { GlassButton } from '../components/liquid-glass/glass-button';
import { GlassSelect } from '../components/liquid-glass/glass-select';
import { GlassAppearance, useGlassAppearance } from '../components/liquid-glass/appearance';
import { Guide } from './Guide';
import { Docs } from './Docs';
import { Showcase } from './Showcase';
import { languages, link, local, media, route, selectedLanguage, setMetadata, switchLanguage, t, useAppearance } from './preferences';
import './site.css';

const github='https://github.com/Evanlau1798/union-mcp';
const command='irm https://union-mcp.evanlau1798.com/install | iex';
const docs=t('Agent instructions','Agent 設定文件','智能体配置文档','エージェント用ガイド');
const dashboard=t('Dashboard','控制台','控制台','ダッシュボード');

function Install() {
  const [label,setLabel]=useState(t('Copy','複製','复制','コピー'));
  return <div className="install">
    <div className="command"><code>{command}</code>
      <GlassButton size="md" onClick={async()=>{
        try{await navigator.clipboard.writeText(command);setLabel(t('Copied','已複製','已复制','コピー済み'));}
        catch{setLabel(t('Copy manually','請手動複製','请手动复制','手動でコピー'));}
      }}><span aria-live="polite">{label}</span></GlassButton>
    </div>
    <small>Windows x64 · PowerShell　<a href={github+'/releases/latest'}>{t('Download ZIP ↓','下載 ZIP ↓','下载 ZIP ↓','ZIP をダウンロード ↓')}</a></small>
  </div>;
}

function Dashboard({offline}:{offline:boolean}){
  return <article>
    <h1 aria-live="polite">{offline?t('Open on this PC','在這部電腦開啟','在这台电脑上打开','この PC で開く')
      :t('Looking for Union MCP…','正在尋找本機控制台…','正在查找本地控制台…','Union MCP を検索中…')}</h1>
    {offline&&<>
      <p>{t('The browser could not reach the dashboard. Allow local network access or try the direct link. On a phone, use the private HTTPS link from Settings on your PC.',
        '瀏覽器無法連上控制台。請允許存取本機網路或嘗試直接開啟。手機請使用電腦設定內的私人 HTTPS 網址。',
        '浏览器无法连接控制台。请允许访问本地网络或尝试直接打开。手机请使用电脑设置中的私有 HTTPS 网址。',
        'ブラウザから接続できません。ローカルネットワークへのアクセスを許可するか、直接開いてください。スマートフォンでは PC の設定にあるプライベート HTTPS リンクを使います。')}</p>
      <p>{t('Already installed? Check the dashboard in Union MCP.exe and confirm locally if it needs to restart.',
        '已安裝的話，請用 Union MCP.exe 檢查控制台。若需要重新啟動，請在本機確認。',
        '如果已安装，请用 Union MCP.exe 检查控制台。如需重启，请在本地确认。',
        'インストール済みなら Union MCP.exe で状態を確認し、必要に応じて PC 上で再起動を承認してください。')}</p>
      <div className="actions">
        <GlassButton asChild><a href="union-mcp://repair">{t('Check and repair','檢查並修復','检查并修复','確認と修復')}</a></GlassButton>
        <a href={local}>127.0.0.1:28330 ↗</a>
        <a href={link('docs')+'#repair'}>{t('Troubleshoot','疑難排解','故障排除','トラブルシューティング')} →</a>
      </div>
      <h2>{t('First time here?','尚未安裝？','尚未安装？','初めてですか？')}</h2><Install/>
    </>}
  </article>;
}

function Home(){
  const appearance=useGlassAppearance();
  return <>
    <div className="hero">
      <div className="intro">
        <h1>{t('Intelligence,','多個 AI，','多个 AI，','複数の AI を、')} <span>{t('United.','一個入口。','一个入口。','ひとつに。')}</span></h1>
        <p>{t('Connect ChatGPT, Gemini and local AI clients to your PC through one open-source web harness.',
          '用一個開源 Web Harness，將 ChatGPT、Gemini 和本機 AI 客戶端連到你的電腦。',
          '用一个开源 Web Harness，将 ChatGPT、Gemini 和本地 AI 客户端连接到你的电脑。',
          'オープンソースの Web ハーネスで ChatGPT、Gemini、ローカルの AI クライアントをお使いの PC に接続。')}</p>
        <Install/>
      </div>
      <div className="stage">
        {(['dark','light'] as const).map(mode=><img key={mode} width="1440" height="900"
          src={media('overview',mode)+'.jpg'} fetchPriority={mode===appearance?'high':'low'}
          aria-hidden={mode!==appearance} alt={'Union MCP '+dashboard}/>)}
      </div>
    </div>
    <Showcase/>
    <div className="start"><GlassButton asChild size="lg"><a href={link('guide')}>{t('Connect a service','連接服務','连接服务','サービスを接続')} →</a></GlassButton></div>
  </>;
}

function Footer(){
  return <footer>
    <div className="identity">
      <a className="brand" href={link('')}><img width="36" height="36" src="/union.svg" alt=""/>Union MCP</a>
      <a href="https://evanlau1798.com/">Evan Lau ↗</a>
    </div>
    <nav aria-label={t('Resources','資源','资源','リソース')}>
      <strong>{t('Resources','資源','资源','リソース')}</strong>
      <a href={link('guide')}>{t('Setup guide','設定教學','设置教程','設定ガイド')}</a>
      <a href={link('docs')}>{docs}</a>
      <a href={link('docs')+'#repair'}>{t('Troubleshoot','疑難排解','故障排除','トラブルシューティング')}</a>
    </nav>
    <nav aria-label={t('Project','專案','项目','プロジェクト')}>
      <strong>{t('Project','專案','项目','プロジェクト')}</strong>
      <a href={github}>GitHub ↗</a>
      <a href={github+'/releases'}>{t('Releases','版本紀錄','版本记录','リリース')}</a>
      <a href={github+'/issues'}>{t('Report an issue','回報問題','反馈问题','問題を報告')}</a>
    </nav>
    <div className="language">
        <GlassSelect label={t('Language','語言','语言','言語')} hideLabel value={selectedLanguage??'auto'}
          options={[{value:'auto',label:t('System','跟隨系統','跟随系统','システム設定')},...languages]} onValueChange={switchLanguage}/>
    </div>
    <div className="legal">
      <a href={github+'/blob/main/NOTICE'}>© 2026 Evanlau1798 · Union MCP</a>
      <a href={github+'/blob/main/LICENSE'}>Apache 2.0</a>
      <a href={github+'/blob/main/TRADEMARK.md'}>{t('Brand policy','商標政策','商标政策','商標ポリシー')}</a>
    </div>
  </footer>;
}

function App(){
  const {toggleTheme,appearance,offline}=useAppearance();
  const dark=appearance==='dark';
  const toggle=dark?t('Switch to light mode','切換為淺色模式','切换为浅色模式','ライトモードに切り替え')
    :t('Switch to dark mode','切換為深色模式','切换为深色模式','ダークモードに切り替え');
  return <GlassAppearance.Provider value={appearance}>
    <header>
      <a className="brand" href={link('')}><img width="32" height="32" src="/union.svg" alt=""/>Union MCP</a>
      <a href={link('guide')}>{t('Guide','教學','教程','ガイド')}</a>
      <a href={link('docs')}>{t('Docs','文件','文档','資料')}</a>
      <GlassButton className="theme-toggle" material="clear" size="md" tint={0.4}
        aria-label={toggle} title={toggle} onClick={toggleTheme}>
        <HugeiconsIcon icon={dark?Sun03Icon:Moon02Icon}/>
      </GlassButton>
      <GlassButton asChild size="sm"><a href={link('dashboard')}>{dashboard} ↗</a></GlassButton>
    </header>
    <main>{route==='dashboard'?<Dashboard offline={offline}/>:route==='guide'?<Guide install={<Install/>}/>:route==='docs'?<Docs/>:<Home/>}</main>
    <Footer/>
  </GlassAppearance.Provider>;
}
setMetadata();
createRoot(document.getElementById('root')!).render(<App/>);
