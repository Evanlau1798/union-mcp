import { useEffect, useRef, useState, type ReactNode } from 'react';
import { GlassButton } from '../components/liquid-glass/glass-button';
import { GlassTabs } from '../components/liquid-glass/glass-tabs';
import { link, t, useMedia } from './preferences';

function ClientOptions(){
  const clients=[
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
      text:t('Copy this command into PowerShell and press Enter.','將下方指令貼到 PowerShell，按 Enter 執行。','将下方命令粘贴到 PowerShell，按 Enter 执行。','次のコマンドを PowerShell に貼り付け、Enter キーを押します。'),
      panel:install,
    },
    {
      title:t('Sign in to the dashboard','登入控制台','登录控制台','ダッシュボードにサインイン'),
      text:t('Choose a local username and enter your password twice in the terminal. Use that account to sign in on this PC.',
          '在終端機設定帳號並輸入兩次密碼，再用這組帳號登入這部電腦的控制台。',
          '在终端设置账号并输入两次密码，再用这个账号登录这台电脑的控制台。',
          'ターミナルでユーザー名とパスワードを設定します。パスワードを再入力したら、この PC のダッシュボードにサインインします。'),
      panel:<img src={media('overview')+'.jpg'} alt={t('Overview with live channels','控制台總覽與在線通道','控制台总览与在线通道','概要とオンラインのチャンネル')}/>,
    },
    {
      title:t('Choose a channel','選擇通道','选择通道','チャンネルを選択'),
      text:t('Open Channels → Add. Use a different name and state directory for each connection.',
          '前往通道 → 新增通道。每條連線使用不同名稱與狀態目錄。',
          '前往通道 → 添加通道。每个连接使用不同的名称和状态目录。',
          'チャンネルから追加を選びます。接続ごとに異なる名前と状態ディレクトリを使ってください。'),
      panel:<img src={media('channels')+'.jpg'} alt={t('Channels','通道','通道','チャンネル')}/>,
    },
    {
      title:t('Connect your client','連接用戶端','连接客户端','クライアントを接続'),
      text:t('Follow the instructions for your client. For Gemini, set up Cloudflare Tunnel first.',
          '依照使用的客戶端選擇下方教學。使用 Gemini 時，請先設定 Cloudflare Tunnel。',
          '根据使用的客户端选择下方教程。使用 Gemini 时，请先设置 Cloudflare Tunnel。',
          'お使いのクライアントに合わせて設定します。Gemini の場合は、先に Cloudflare Tunnel を設定してください。'),
      panel:<ClientOptions/>,
    },
    {
      title:t('Verify the connection','驗證連線','验证连接','接続を確認'),
      text:t('Ask the AI to open and close a context without reading any files. Look for both calls in Traffic.',
          '請 AI 開啟再關閉一個工作階段，不讀取任何檔案。在流量頁確認兩筆呼叫。',
          '请 AI 打开再关闭一个会话，不读取任何文件。在流量页确认两次调用。',
          'ファイルを読まずにコンテキストを開いて閉じるよう AI に依頼。通信で両方の呼び出しを確認します。'),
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
    <h1>{t('Connect your first AI.','連接第一個 AI 服務。','连接第一个 AI 服务。','最初の AI を接続。')}</h1>
    <div className="guide-stage" key={index}>
      <div>
        <span className="step-count">{String(index+1).padStart(2,'0')} / {String(steps.length).padStart(2,'0')}</span>
        <h2>{step.title}</h2>
        <p>{step.text}</p>
        <a href={link('docs')}>{t('Agent instructions','Agent 設定文件','智能体配置文档','エージェント用ガイド')} →</a>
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
