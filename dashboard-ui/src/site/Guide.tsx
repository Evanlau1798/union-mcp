import { useEffect, useRef, useState, type ReactNode } from 'react';
import { GlassButton } from '../components/liquid-glass/glass-button';
import { GlassTabs } from '../components/liquid-glass/glass-tabs';
import { link, t, useMedia } from './preferences';

function ClientOptions(){
  const experimental=t('Experimental','實驗性','实验性','実験的');
  const untested=t('Untested. If the client supports remote MCP and OAuth, follow the pairing steps and check the inbox manually. Automatic wake is unverified.',
    '尚未實測。若用戶端支援遠端 MCP 與 OAuth，請依通用步驟配對，再手動查收。自動喚醒尚未確認。',
    '尚未实测。如果客户端支持远程 MCP 和 OAuth，请按通用步骤配对，再手动查收。自动唤醒尚未确认。',
    '未検証です。リモート MCP と OAuth に対応していれば、共通手順でペアリングし、手動で受信を確認します。自動起動も未検証です。');
  const clients=[
    ['cloudflare',t('Cloudflare · Recommended for cloud apps','Cloudflare · 雲端首選','Cloudflare · 云端首选','Cloudflare · クラウド向け推奨'),
      t('Protect a dedicated hostname with Access and Managed OAuth. Route the tunnel to the HTTP channel on port 28329 in this example. Keep the dashboard private.',
        '用 Access 和受管理的 OAuth 保護專用主機名稱，將隧道指向 HTTP 通道（本例為 28329）。請勿公開控制台。',
        '用 Access 和托管 OAuth 保护专用主机名，将隧道指向 HTTP 通道（本例为 28329）。请勿公开控制台。',
        '専用ホスト名を Access と Managed OAuth で保護し、トンネルを HTTP チャンネル（例ではポート 28329）に転送します。ダッシュボードは公開しません。')],
    ['dots','ChatGPT Dots',t('Allow the exact callback in Access, switch back to DCR and subscribe to direct messages. Dots replied after we left the page in 5/5 tests. Timing varied. Check reads and replies separately from HTTP 200.',
      '在 Access 加入精確回呼、切回 DCR，配對後訂閱私訊。實測離頁後 5/5 自動回覆，延遲不一。HTTP 200 只代表平台接受回呼，請另核對查收與回覆。',
      '在 Access 添加准确的回调地址，切回 DCR，配对后订阅私信。实测离开页面后 5/5 自动回复，延迟不一。HTTP 200 只代表平台接受回调，请另核对查收和回复。',
      'Access に正確なコールバックを登録し、DCR に戻して接続後に DM を購読します。ページを離れた後も 5/5 件で自動返信がありました。応答時間は一定ではありません。HTTP 200 とは別に読み取りと返信を確認してください。')],
    ['muse','Muse Web',t('With explicit permission, give only this bot’s HTTPS URL in the private connector setup conversation. Never send credentials. The shortest interval Muse accepted was 1 minute. It rejected 30 seconds. Scheduled checks can be delayed.',
      '取得明確授權後，僅在 Muse 私人連接器設定對話提供該 Bot 的 HTTPS 網址，絕不提供憑證。實測原生排程最短 1 分鐘，30 秒遭拒，查收不保證即時。',
      '获得明确授权后，仅在 Muse 私人连接器设置对话中提供该 Bot 的 HTTPS 网址，绝不提供凭据。实测定时任务最短间隔为 1 分钟，30 秒被拒绝，查收不保证即时。',
      '明示的な許可を得てから、Muse の非公開のコネクタ設定用チャットで専用 HTTPS URL だけを伝えます。認証情報は送信しません。定期実行は最短 1 分で、30 秒は拒否されました。受信には時間がかかる場合があります。')],
    ['gemini','Gemini',t('Add a custom app in Connected apps. Use the redirect URI from Gemini and verify the app in a new Auto chat.',
      '在「已連結的應用程式」新增自訂應用程式。使用 Gemini 提供的重新導向 URI，在自動模式的新對話中驗證。',
      '在“已关联的应用”中添加自定义应用。使用 Gemini 提供的重定向 URI，在自动模式的新对话中验证。',
      '「接続済みアプリ」にカスタムアプリを追加し、Gemini が示すリダイレクト URI を使います。自動モードの新しいチャットで確認します。')],
    ['grok','Grok Bot · '+experimental,untested],
    ['duet','Claude Duet · '+experimental,untested],
    ['stdio',t('Local stdio','本機 Stdio','本机 Stdio','ローカル stdio'),
      t('Select local stdio. Save, then copy command, args and env into your desktop client and restart it.',
        '選「本機 Stdio」建立通道，把產生的 command、args 和 env 分別填進桌面程式的 MCP 設定，再重新啟動桌面程式。',
        '选择「本机 Stdio」并创建通道。把生成的 command、args 和 env 分别填到桌面客户端的 MCP 配置里，然后重启客户端。',
        '「ローカル stdio」でチャンネルを作成し、表示された command、args、env をデスクトップアプリの MCP 設定にそれぞれコピーします。設定を保存してアプリを再起動してください。')],
  ];
  return <div className="guide-clients">
    {clients.map(([slug,title,text])=><details key={slug} name="client">
      <summary>{title}</summary>
      <p>{text}</p>
      <a href={link('docs')+'#'+slug}>{t('Read guide','查看教學','查看教程','ガイドを読む')} →</a>
    </details>)}
  </div>;
}

export function Guide({install}:{install:ReactNode}){
  const media=useMedia();
  const steps=[
    {
      title:t('Install Union MCP','安裝 Union MCP','安装 Union MCP','Union MCP をインストール'),
      text:t('Copy this command into PowerShell and press Enter.','複製這行指令，貼到 PowerShell，再按 Enter。','复制这行命令，粘贴到 PowerShell 中，按回车键运行。','このコマンドを PowerShell に貼り付けて、Enter キーを押します。'),
      panel:install,
    },
    {
      title:t('Sign in to the dashboard','登入控制台','登录控制台','ダッシュボードにサインイン'),
      text:t('Choose a local username and enter your password twice in the terminal. Use that account to sign in on this PC.',
          '在終端機裡設定帳號，輸入兩次密碼。接著在同一台電腦上開啟控制台，用剛才的帳號密碼登入。',
          '按终端提示设置用户名，输入两次密码。然后在这台电脑上打开控制台，用刚设置的账号和密码登录。',
          'ターミナルでユーザー名を決め、パスワードを 2 回入力します。同じ PC でダッシュボードを開き、作成したアカウントでサインインします。'),
      panel:<img src={media('overview')+'.jpg'} alt={t('Overview with live channels','控制台總覽與在線通道','控制台总览与在线通道','概要とオンラインのチャンネル')}/>,
    },
    {
      title:t('Choose a channel','選擇通道','选择通道','チャンネルを選択'),
      text:t('Choose Channels → Add channel. For cloud apps we recommend Remote HTTP through Cloudflare Tunnel. For a desktop client on this PC you can use local stdio.',
          '開啟「通道 → 新增通道」。雲端服務建議用 Cloudflare Tunnel 搭配「HTTP 遠端」。同一台電腦的桌面程式可改用本機 stdio。',
          '打开“通道 → 新增通道”。云端服务推荐使用 Cloudflare Tunnel 搭配“HTTP 远端”。同一台电脑的桌面客户端可改用本机 stdio。',
          '「チャンネル → チャンネルを追加」を開きます。クラウドでは Cloudflare Tunnel と「リモート HTTP」を推奨します。同じ PC のアプリではローカル stdio も使えます。'),
      panel:<img src={media('channels')+'.jpg'} alt={t('Channels','通道','通道','チャンネル')}/>,
    },
    {
      title:t('Connect your client','設定 AI 連線','连接 AI 客户端','アプリを接続'),
      text:t('In Channels → Bots → Pair, choose a platform first. Pair agent opens Connect. Wait for permission to configure the private connection. After authorization, confirm pairing on the PC and open Messages.',
          '在「通道 → Bots → 配對」先選平台。按「配對代理」後會直接開啟「連線配對」。取得使用者授權再進行私人設定。完成登入授權後，回主機確認配對，再開啟「訊息接收」。',
          '在“通道 → Bots → 配对”先选平台。点击“配对代理”后会直接打开“连接配对”。获得用户授权后再进行私人设置。完成登录授权后，回主机确认配对，再打开“消息接收”。',
          '「チャンネル → Bots → ペアリング」で先にプラットフォームを選びます。「ペアリングする」で「接続設定」が開きます。許可を得てから非公開の設定を行い、認証後に PC で承認して「受信設定」を開きます。'),
      panel:<ClientOptions/>,
    },
    {
      title:t('Verify the connection','驗證連線','验证连接','接続を確認'),
      text:t('Ask the AI to open and close a context without reading any files. Look for both calls in Traffic.',
          '請 AI「建立一個 Union MCP 工作階段後立即關閉，不要讀寫檔案」。打開「流量」，確認有建立和關閉的兩筆紀錄。',
          '请 AI「创建一个 Union MCP 会话后立即关闭，不要读写文件」。打开「流量」，确认能看到创建和关闭会话的两条记录。',
          'AI に「ファイルを読み書きせず、Union MCP のセッションを開いてすぐに閉じてください」と依頼します。「通信」に開始と終了の 2 件が記録されていれば接続完了です。'),
      panel:<img src={media('traffic')+'.jpg'} alt={t('Traffic log','流量紀錄','流量记录','通信履歴')}/>,
    }
  ];
  const [index,setIndex]=useState(0);
  const guide=useRef<HTMLElement>(null);
  const end=steps.length-1;
  const step=steps[index];
  function go(next:number){
    if(index===next)return;
    setIndex(next);
    if(window.scrollY>0)window.scrollTo({top:0,behavior:'instant'});
  }

  const gesture=useRef({time:0,delta:0,turned:false});
  useEffect(()=>{
    const root=guide.current!;
    function wheel(event:WheelEvent){
      if(event.ctrlKey||event.metaKey||event.shiftKey||!event.cancelable||Math.abs(event.deltaY)<=Math.abs(event.deltaX))return;
      const state=gesture.current;
      const direction=Math.sign(event.deltaY);
      const now=performance.now();
      if(now-state.time>180||Math.sign(state.delta)!==direction){
        state.delta=0;
        state.turned=false;
      }
      state.time=now;
      if(state.turned){event.preventDefault();return;}
      const bounds=root.getBoundingClientRect();
      if(direction>0 ? index===end||bounds.bottom>innerHeight+1 : index===0||bounds.top<0)return;
      event.preventDefault();
      state.delta+=event.deltaY*(event.deltaMode===0?1:event.deltaMode===1?16:innerHeight);
      if(Math.abs(state.delta)<32)return;
      state.turned=true;
      go(index+direction);
    }
    root.addEventListener('wheel',wheel,{passive:false});
    return ()=>root.removeEventListener('wheel',wheel);
  },[index,end]);

  const label=t('Setup steps','設定步驟','设置步骤','設定手順');
  const previous=t('Previous step','上一步','上一步','前の手順');
  const next=t('Next step','下一步','下一步','次の手順');
  return <article className="guide" ref={guide}>
    <h1>{t('Connect your first AI.','第一次連接 AI 服務','首次连接 AI 服务','はじめての接続')}</h1>
    <div className="guide-stage" key={index}>
      <div>
        <span className="step-count">{String(index+1).padStart(2,'0')} / {String(steps.length).padStart(2,'0')}</span>
        <h2>{step.title}</h2>
        <p>{step.text}</p>
        <a href={link('docs')}>{t('Agent instructions','AI 助理設定指南','AI 助手配置指南','AI エージェント向けガイド')} →</a>
      </div>
      {step.panel}
    </div>
    <nav aria-label={label}>
      <GlassButton material="clear" size="md" aria-label={previous} title={previous} disabled={index===0} onClick={()=>go(index-1)}>←</GlassButton>
      <GlassTabs aria-label={label} value={String(index)} onValueChange={value=>go(Number(value))}
        options={steps.map(({title},i)=>({value:String(i),label:i+1,'aria-label':(i+1)+'. '+title}))}/>
      <GlassButton material="clear" size="md" aria-label={next} title={next} disabled={index===end} onClick={()=>go(index+1)}>→</GlassButton>
    </nav>
    <span className="sr-only" aria-live="polite">{index+1} / {steps.length} · {step.title}</span>
  </article>;
}
