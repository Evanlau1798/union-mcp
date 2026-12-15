import { useEffect, useRef, useState, type ReactNode } from 'react';
import { GlassButton } from '../components/liquid-glass/glass-button';
import { GlassTabs } from '../components/liquid-glass/glass-tabs';
import { link, t, useMedia } from './preferences';

function ClientOptions(){
  const clients=[
    ['stdio',t('Local stdio','本機 Stdio','本机 Stdio','ローカル stdio'),
      t('Select local stdio. Save, then copy command, args and env into your desktop client and restart it.',
        '選「本機 Stdio」建立通道，把產生的 command、args 和 env 分別填進桌面程式的 MCP 設定，再重新啟動桌面程式。',
        '选择「本机 Stdio」并创建通道。把生成的 command、args 和 env 分别填到桌面客户端的 MCP 配置里，然后重启客户端。',
        '「ローカル stdio」でチャンネルを作成し、表示された command、args、env をデスクトップアプリの MCP 設定にそれぞれコピーします。設定を保存してアプリを再起動してください。')],
    ['chatgpt','ChatGPT',t('Create a Secure MCP Tunnel in OpenAI Platform. In the OpenAI channel enter its ID and restricted runtime key locally, start it and select that tunnel in your custom ChatGPT app.',
      '在 OpenAI Platform 建立 Secure MCP Tunnel。回到本機控制台，選「OpenAI 通道」，填入 Tunnel ID 和只開放 Tunnels Read、Use 的金鑰。啟動後，在 ChatGPT 的自訂應用程式選取這條隧道。',
      '在 OpenAI Platform 创建 Secure MCP Tunnel。在本机控制台选择「OpenAI 通道」，填入 Tunnel ID 和只有 Tunnels Read、Use 权限的密钥。启动通道后，在 ChatGPT 的自定义应用中选择这条隧道。',
      'OpenAI Platform で Secure MCP Tunnel を作成します。PC の「OpenAI チャンネル」に Tunnel ID と Tunnels Read、Use の権限だけを付けたキーを入力します。起動後、ChatGPT のカスタムアプリでこのトンネルを選びます。')],
    ['cloudflare','Cloudflare Tunnel',t('Protect a dedicated hostname with Access and allow only your email. Route it to 127.0.0.1:28329. Set the Remote HTTP channel to the same port. Enter the origin, Access issuer, audience, email and tunnel token. Start and verify anonymous access is refused.',
      '先用 Access 限制專用網域，只允許自己的信箱登入，再將隧道指向 127.0.0.1:28329。在「HTTP 遠端」把連接埠也設為 28329，填入公開網址、Access 簽發者、AUD、信箱和隧道權杖。啟動後，確認未登入時無法存取 MCP。',
      '先为专用主机名设置 Access，只允许自己的邮箱登录，再把隧道指向 127.0.0.1:28329。在「HTTP 远端」中将端口也设为 28329，填写公网地址、Access 签发者、AUD、邮箱和隧道令牌。启动后确认未登录时无法访问 MCP。',
      '専用ホスト名へのアクセスを Access で自分のメールアドレスだけに制限し、転送先を 127.0.0.1:28329 にします。「リモート HTTP」でもポートを 28329 に設定し、公開オリジン、発行者、AUD、メールアドレス、トークンを入力します。起動後、未認証で MCP に接続できないことを確認します。')],
    ['gemini','Gemini',t('After Cloudflare is ready, add a connected app in Gemini using your HTTPS address ending in /mcp. Authorize through Access and open a new chat.',
      '設定好 Cloudflare 後，到 Gemini 的「已連結的應用程式」新增自訂應用程式。填入以 /mcp 結尾的 HTTPS 網址，通過 Access 驗證後開啟新對話。',
      '设置好 Cloudflare 后，在 Gemini 的关联应用中添加自定义应用。填入以 /mcp 结尾的 HTTPS 地址，通过 Access 验证后新建对话。',
      'Cloudflare の設定が済んだら、Gemini の連携アプリにカスタムアプリを追加します。末尾が /mcp の HTTPS アドレスを入力し、Access で認証してから新しいチャットを開きます。')]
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
      text:t('Open Channels → Add. Use a different name and state directory for each connection.',
          '打開「通道」，按「新增通道」。每個通道都要取不同的名稱，狀態目錄也請分開。',
          '打开「通道」，点击「新增通道」。每个通道都要单独命名，使用各自的状态目录。',
          '「チャンネル」で「チャンネルを追加」を選びます。名前と状態ディレクトリはチャンネルごとに分けてください。'),
      panel:<img src={media('channels')+'.jpg'} alt={t('Channels','通道','通道','チャンネル')}/>,
    },
    {
      title:t('Connect your client','設定 AI 連線','连接 AI 客户端','アプリを接続'),
      text:t('Follow the instructions for your client. For Gemini, set up Cloudflare Tunnel first.',
          '選擇你要連線的服務或桌面程式。如果要用 Gemini，請先完成 Cloudflare Tunnel 的設定。',
          '选择你要使用的服务或桌面客户端。如果要用 Gemini，请先配置 Cloudflare Tunnel。',
          '使いたいサービスまたはアプリを選びます。Gemini を使う場合は、先に Cloudflare Tunnel を設定してください。'),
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
