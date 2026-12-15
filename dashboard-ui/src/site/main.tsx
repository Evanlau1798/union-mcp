import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { HugeiconsIcon } from '@hugeicons/react';
import { Moon02Icon, Sun03Icon } from '@hugeicons/core-free-icons';
import { GlassButtonGroup, GlassButtonGroupItem, GlassButtonGroupSeparator } from '../components/liquid-glass/glass-button-group';
import { GlassButton } from '../components/liquid-glass/glass-button';
import { GlassSelect } from '../components/liquid-glass/glass-select';
import { GlassAppearance } from '../components/liquid-glass/appearance';
import { Docs } from './Docs';
import { Showcase } from './Showcase';
import { automatic, languages, link, local, media, route, selectedLanguage, setMetadata, switchLanguage, t, useAppearance } from './preferences';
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

function Guide(){
  return <article className="guide">
    <h1>{t('Connect your first AI.','連接第一個 AI 服務。','连接第一个 AI 服务。','最初の AI を接続。')}</h1>
    <ol>
      <li>
        <h2>{t('Install Union MCP','安裝 Union MCP','安装 Union MCP','Union MCP をインストール')}</h2>
        <p>{t('Copy this command into PowerShell and press Enter.','將下方指令貼到 PowerShell，按 Enter 執行。','将下方命令粘贴到 PowerShell，按 Enter 执行。','次のコマンドを PowerShell に貼り付け、Enter キーを押します。')}</p>
        <Install/>
      </li>
      <li>
        <h2>{t('Sign in to the dashboard','登入控制台','登录控制台','ダッシュボードにサインイン')}</h2>
        <p>{t('Choose a local username and enter your password twice in the terminal. Use that account to sign in on this PC.',
          '在終端機設定帳號並輸入兩次密碼，再用這組帳號登入這部電腦的控制台。',
          '在终端设置账号并输入两次密码，再用这个账号登录这台电脑的控制台。',
          'ターミナルでユーザー名とパスワードを設定します。パスワードを再入力したら、この PC のダッシュボードにサインインします。')}</p>
        <img src={media('overview')+'.jpg'} alt={t('Overview with live channels','控制台總覽與在線通道','控制台总览与在线通道','概要とオンラインのチャンネル')}/>
      </li>
      <li>
        <h2>{t('Choose a channel','選擇通道','选择通道','チャンネルを選択')}</h2>
        <p>{t('Open Channels → Add. Use a different name and state directory for each connection.',
          '前往通道 → 新增通道。每條連線使用不同名稱與狀態目錄。',
          '前往通道 → 添加通道。每个连接使用不同的名称和状态目录。',
          'チャンネルから追加を選びます。接続ごとに異なる名前と状態ディレクトリを使ってください。')}</p>
        <img loading="lazy" src={media('channels')+'.jpg'} alt={t('Channels','通道','通道','チャンネル')}/>
      </li>
      <li>
        <h2>{t('Connect your client','連接用戶端','连接客户端','クライアントを接続')}</h2>
        <p>{t('Follow the instructions for your client. For Gemini, set up Cloudflare Tunnel first.',
          '依照使用的客戶端選擇下方教學。使用 Gemini 時，請先設定 Cloudflare Tunnel。',
          '根据使用的客户端选择下方教程。使用 Gemini 时，请先设置 Cloudflare Tunnel。',
          'お使いのクライアントに合わせて設定します。Gemini の場合は、先に Cloudflare Tunnel を設定してください。')}</p>
        {[
          ['stdio',t('Local stdio','本機 stdio','本机 stdio','ローカル stdio'),
            t('Select local stdio. Save, then copy command, args and env into your desktop client and restart it.',
              '選擇本機 stdio，儲存後將 command、args 和 env 複製到桌面客戶端，再重啟客戶端。',
              '选择本机 stdio，保存后将 command、args 和 env 复制到桌面客户端，再重启客户端。',
              'ローカル stdio を選んで保存。command、args、env をデスクトップクライアントにコピーし、クライアントを再起動します。')],
          ['chatgpt','ChatGPT',t('Create a Secure MCP Tunnel in OpenAI Platform. In the OpenAI channel enter its ID and restricted runtime key locally, start it and select that tunnel in your custom ChatGPT app.',
            '在 OpenAI Platform 建立 Secure MCP Tunnel。在本機 OpenAI 通道填入 ID 與限權金鑰，啟動後於 ChatGPT 自訂應用選取隧道。',
            '在 OpenAI Platform 创建 Secure MCP Tunnel。在本地 OpenAI 通道填写 ID 和受限密钥，启动后在 ChatGPT 自定义应用中选择隧道。',
            'OpenAI Platform で Secure MCP Tunnel を作成。PC の OpenAI チャンネルに ID と権限を制限したキーを入力して起動し、ChatGPT のカスタムアプリでそのトンネルを選びます。')],
          ['cloudflare','Cloudflare Tunnel',t('Protect a dedicated hostname with Access and allow only your email. Route it to 127.0.0.1:28329. In the HTTP channel enter the origin, Access issuer, audience, email and tunnel token. Start and verify anonymous access is refused.',
            '用 Access 保護專用主機名稱，只允許自己的信箱。Tunnel 指向 127.0.0.1:28329。在 HTTP 通道填入網站來源、簽發者、AUD、信箱與 Tunnel 權杖。啟動後確認匿名請求受到拒絕。',
            '用 Access 保护专用主机名，仅允许自己的邮箱。Tunnel 指向 127.0.0.1:28329。在 HTTP 通道填写网站来源、签发者、AUD、邮箱与 Tunnel 令牌。启动后确认匿名请求被拒绝。',
            '専用ホスト名を Access で保護し、自分のメールアドレスだけを許可。127.0.0.1:28329 に転送し、HTTP チャンネルにオリジン、発行者、AUD、メールアドレスとトンネルトークンを入力。起動後、匿名アクセスが拒否されることを確認します。')],
          ['gemini','Gemini',t('After Cloudflare is ready, add a connected app in Gemini using your HTTPS address ending in /mcp. Authorize through Access and open a new chat.',
            '完成 Cloudflare 設定後，在 Gemini 新增連結應用，輸入結尾為 /mcp 的 HTTPS 網址。經 Access 授權後開新對話。',
            '完成 Cloudflare 设置后，在 Gemini 添加关联应用，输入以 /mcp 结尾的 HTTPS 网址。通过 Access 授权后打开新对话。',
            'Cloudflare の設定後、末尾が /mcp の HTTPS アドレスを Gemini の連携アプリに追加。Access で認証して新しいチャットを開きます。')]
        ].map(([slug,title,text])=><section key={slug}><h3><a href={link('docs')+'#'+slug}>{title} →</a></h3><p>{text}</p></section>)}
      </li>
      <li>
        <h2>{t('Verify the connection','驗證連線','验证连接','接続を確認')}</h2>
        <p>{t('Ask the AI to open and close a context without reading any files. Look for both calls in Traffic.',
          '請 AI 開啟再關閉一個工作階段，不讀取任何檔案。在流量頁確認兩筆呼叫。',
          '请 AI 打开再关闭一个会话，不读取任何文件。在流量页确认两次调用。',
          'ファイルを読まずにコンテキストを開いて閉じるよう AI に依頼。通信で両方の呼び出しを確認します。')}</p>
        <img loading="lazy" src={media('traffic')+'.jpg'} alt={t('Traffic log','流量紀錄','流量记录','通信履歴')}/>
      </li>
    </ol>
    <a href={link('docs')}>{docs} →</a>
  </article>;
}

function Home(){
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
      <div className="stage"><img src={media('overview')+'.jpg'} fetchPriority="high" alt={'Union MCP '+dashboard}/></div>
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
  const {choice,change,appearance,offline}=useAppearance();
  const dark=appearance==='dark';
  const toggle=dark?t('Switch to light mode','切換為淺色模式','切换为浅色模式','ライトモードに切り替え')
    :t('Switch to dark mode','切換為深色模式','切换为深色模式','ダークモードに切り替え');
  return <GlassAppearance.Provider value={appearance}>
    <header>
      <a className="brand" href={link('')}><img width="32" height="32" src="/union.svg" alt=""/>Union MCP</a>
      <a href={link('guide')}>{t('Guide','教學','教程','ガイド')}</a>
      <a href={link('docs')}>{t('Docs','文件','文档','資料')}</a>
      <div className="preferences">
        <GlassButtonGroup aria-label={t('Appearance','外觀','外观','外観')} size="md" material="clear" tint={0.4}>
          <GlassButtonGroupItem aria-label={toggle} title={toggle} onClick={()=>change(dark?'light':'dark')}>
            <HugeiconsIcon icon={dark?Sun03Icon:Moon02Icon}/>
          </GlassButtonGroupItem>
          <GlassButtonGroupSeparator/>
          <GlassButtonGroupItem aria-pressed={choice==='auto'} onClick={()=>change('auto')}>{automatic}</GlassButtonGroupItem>
        </GlassButtonGroup>
      </div>
      <GlassButton asChild size="sm"><a href={link('dashboard')}>{dashboard} ↗</a></GlassButton>
    </header>
    <main>{route==='dashboard'?<Dashboard offline={offline}/>:route==='guide'?<Guide/>:route==='docs'?<Docs/>:<Home/>}</main>
    <Footer/>
  </GlassAppearance.Provider>;
}
setMetadata();
createRoot(document.getElementById('root')!).render(<App/>);
