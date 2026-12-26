import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { HugeiconsIcon } from '@hugeicons/react';
import { Globe02Icon, Moon02Icon, Sun03Icon } from '@hugeicons/core-free-icons';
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
const docs=t('Agent instructions','AI 助理設定指南','AI 助手配置指南','AI エージェント向けガイド');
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
    <small><span>{t('Paste in PowerShell','貼到 PowerShell 執行','粘贴到 PowerShell 执行','PowerShell に貼り付け')}</span><span aria-hidden="true">·</span><a href={github+'/releases/latest/download/Union-MCP-win-x64.zip'}>{t('Windows x64 ZIP ↓','下載 Windows x64 ZIP ↓','下载 Windows x64 ZIP ↓','Windows x64 ZIP ↓')}</a></small>
  </div>;
}

function Dashboard({offline}:{offline:boolean}){
  return <article>
    <h1 aria-live="polite">{offline?t('Open on this PC','連不上這台電腦的控制台','无法连接本机控制台','ダッシュボードに接続できません')
      :t('Looking for Union MCP…','正在連線到本機控制台…','正在连接本机控制台…','この PC のダッシュボードに接続しています…')}</h1>
    {offline&&<>
      <p>{t('The browser could not reach the dashboard. Allow local network access or try the direct link. On a phone, use the private HTTPS link from Settings on your PC.',
        '請允許瀏覽器存取區域網路，或在安裝 Union MCP 的電腦上直接開啟下方網址。如果你用的是手機，請改用電腦上控制台「設定」裡的區網 HTTPS 網址。',
        '请允许浏览器访问本地网络，或在安装了 Union MCP 的电脑上直接打开下方网址。如果你用的是手机，请使用电脑上控制台「设置」里显示的局域网 HTTPS 地址。',
        'ブラウザでローカルネットワークへのアクセスを許可するか、Union MCP をインストールした PC で下のリンクを開いてください。スマートフォンからは、PC のダッシュボードの「設定」に表示される LAN 用の HTTPS アドレスを使います。')}</p>
      <p>{t('Already installed? Open Union MCP in Windows Start. If it still won’t open, use Union MCP Maintenance to check the installation offline.',
        '已經安裝了嗎？從 Windows 開始選單開啟「Union MCP」。仍無法開啟時，可用「Union MCP 維護」離線檢查。',
        '已经安装了吗？从 Windows 开始菜单打开“Union MCP”。仍无法打开时，可用“Union MCP 维护”离线检查。',
        'インストール済みの場合は Windows のスタートメニューで「Union MCP」を開いてください。開けない場合は「Union MCP メンテナンス」でオフライン点検ができます。')}</p>
      <div className="actions">
        <GlassButton asChild><a href="union-mcp://repair">{t('Check and repair','檢查並修復','检查并修复','確認と修復')}</a></GlassButton>
        <a href={local}>127.0.0.1:28330 ↗</a>
        <a href={link('docs')+'#repair'}>{t('Troubleshoot','疑難排解','故障排除','トラブルシューティング')} →</a>
      </div>
      <h2>{t('First time here?','還沒安裝？','尚未安装？','まだインストールしていない場合')}</h2><Install/>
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
          '透過開源的 Union MCP，讓 ChatGPT、Gemini 和本機 AI 工具共用同一台電腦。打開控制台，就能看到每個 AI 執行了哪些指令。',
          '用开源的 Union MCP 把 ChatGPT、Gemini 和本地 AI 工具连到同一台电脑。在控制台里，你可以看到每个 AI 执行了哪些命令。',
          'Union MCP は、ChatGPT や Gemini、ローカルの AI ツールを 1 台の PC につなぐオープンソースのソフトウェアです。各 AI が実行したコマンドを、ひとつの画面で確認できます。')}</p>
        <Install/>
      </div>
      <div className="stage">
        {(['dark','light'] as const).map(mode=><img key={mode} width="1440" height="900"
          src={media('overview',mode)+'.jpg'} fetchPriority={mode===appearance?'high':'low'}
          aria-hidden={mode!==appearance} alt={'Union MCP '+dashboard}/>)}
      </div>
    </div>
    <Showcase/>
    <div className="start"><GlassButton asChild size="lg"><a href={link('guide')}>{t('Connect a service','開始設定連線','开始配置连接','接続方法を見る')} →</a></GlassButton></div>
  </>;
}

function LanguagePicker({compact=false}:{compact?:boolean}){
  const label=t('Language','語言','语言','言語');
  const system=t('System','跟隨系統','跟随系统','システム設定');
  return <GlassSelect label={label} hideLabel value={selectedLanguage??'auto'} tempo="quick"
    className={compact?'site-language':''}
    options={[{value:'auto',label:compact?<span className="inline-flex items-center gap-1.5">
      <HugeiconsIcon icon={Globe02Icon} size={16} aria-hidden="true"/>{system}
    </span>:system},...languages]} onValueChange={switchLanguage}/>;
}

function Footer(){
  return <footer>
    <div className="identity">
      <a className="brand" href={link('')}><img width="36" height="36" src="/union.svg?v=2" alt=""/>Union MCP</a>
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
    <div className="language"><LanguagePicker/></div>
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
      <a className="brand" href={link('')}><img width="32" height="32" src="/union.svg?v=2" alt=""/>Union MCP</a>
      <a href={link('guide')}>{t('Guide','教學','教程','ガイド')}</a>
      <a href={link('docs')}>{t('Docs','文件','文档','マニュアル')}</a>
      <div className="site-appearance">
      <LanguagePicker compact/>
      <GlassButton className="theme-toggle" material="clear" size="md" tint={0.4}
        aria-label={toggle} title={toggle} onClick={toggleTheme}>
        <HugeiconsIcon icon={dark?Sun03Icon:Moon02Icon}/>
      </GlassButton>
      </div>
      <GlassButton asChild size="sm"><a href={link('dashboard')}>{dashboard} ↗</a></GlassButton>
    </header>
    <main>{route==='dashboard'?<Dashboard offline={offline}/>:route==='guide'?<Guide install={<Install/>}/>:route==='docs'?<Docs/>:<Home/>}</main>
    <Footer/>
  </GlassAppearance.Provider>;
}
setMetadata();
createRoot(document.getElementById('root')!).render(<App/>);
