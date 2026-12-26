import { isValidElement, useEffect, useRef, useState, type ReactNode } from 'react';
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
    ['chatgpt','ChatGPT · OpenAI Tunnel',t('Create a Secure MCP Tunnel in OpenAI Platform. Start the OpenAI channel on your PC and select that tunnel in ChatGPT.',
      '在 OpenAI Platform 建立 Secure MCP Tunnel，啟動電腦上的「OpenAI 通道」，再到 ChatGPT 選取這條隧道。',
      '在 OpenAI Platform 创建 Secure MCP Tunnel，启动电脑上的“OpenAI 通道”，再到 ChatGPT 选择这条隧道。',
      'OpenAI Platform で Secure MCP Tunnel を作成します。PC の「OpenAI チャンネル」を起動し、ChatGPT でそのトンネルを選びます。')],
    ['cloudflare',t('Cloudflare · Recommended for cloud apps','Cloudflare · 雲端首選','Cloudflare · 云端首选','Cloudflare · クラウド向け推奨'),
      t('Protect a dedicated hostname with Access and Managed OAuth. Route the tunnel to the HTTP channel on port 28329 in this example. Keep the dashboard private.',
        '用 Access 和受管理的 OAuth 保護專用主機名稱，將隧道指向 HTTP 通道（本例為 28329）。請勿公開控制台。',
        '用 Access 和托管 OAuth 保护专用主机名，将隧道指向 HTTP 通道（本例为 28329）。请勿公开控制台。',
        '専用ホスト名を Access と Managed OAuth で保護し、トンネルを HTTP チャンネル（例ではポート 28329）に転送します。ダッシュボードは公開しません。')],
    ['dots','ChatGPT Dots',t('Register the plugin’s exact redirect URI in Access. Switch back to dynamic client registration and authorize the plugin.',
      '在 Access 登記這個外掛的完整回呼網址，切回動態用戶端註冊，再授權外掛。',
      '在 Access 登记此插件的完整回调地址，切回动态客户端注册，再授权插件。',
      'Access にプラグインの正確なリダイレクト URI を登録します。動的クライアント登録に戻してプラグインを認可します。')],
    ['muse','Muse Web',t('Register the private connector’s callback in Access. Use the HTTPS endpoint ending in /mcp and authorize in the browser. Keep credentials out of chat.',
      '在 Access 登記私人連接器的回呼網址，使用以 /mcp 結尾的 HTTPS 網址，在瀏覽器授權。請勿在對話中提供憑證。',
      '在 Access 登记私人连接器的回调地址，使用以 /mcp 结尾的 HTTPS 地址，在浏览器授权。请勿在对话中提供凭据。',
      'Access に非公開コネクタのコールバックを登録します。末尾が /mcp の HTTPS URL を使い、ブラウザーで認可します。チャットには認証情報を送らないでください。')],
    ['gemini','Gemini',t('Add a custom app in Connected apps. Use the redirect URI from Gemini and verify the app in a new Auto chat.',
      '在「已連結的應用程式」新增自訂應用程式。使用 Gemini 提供的重新導向 URI，在自動模式的新對話中驗證。',
      '在“已关联的应用”中添加自定义应用。使用 Gemini 提供的重定向 URI，在自动模式的新对话中验证。',
      '「接続済みアプリ」にカスタムアプリを追加し、Gemini が示すリダイレクト URI を使います。自動モードの新しいチャットで確認します。')],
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
      text:t('Paste the command into PowerShell, or download the Windows x64 ZIP. Right-click the ZIP, choose Extract All, then double-click Union MCP.exe in the extracted folder.',
          '把指令貼到 PowerShell 執行，或直接下載 Windows x64 ZIP。要用 ZIP 安裝，請在壓縮檔上按右鍵，選「解壓縮全部」，再打開解壓後的資料夾，按兩下 Union MCP.exe。',
          '把命令粘贴到 PowerShell 执行，或直接下载 Windows x64 ZIP。使用 ZIP 时，右键点击压缩包，选择“全部解压缩”，然后打开解压后的文件夹，双击 Union MCP.exe。',
          'コマンドを PowerShell に貼り付けて実行するか、Windows x64 版の ZIP をダウンロードします。ZIP を右クリックして「すべて展開」を選び、展開先の Union MCP.exe をダブルクリックします。'),
      panel:install,
    },
    {
      title:t('Sign in to the dashboard','登入控制台','登录控制台','ダッシュボードにサインイン'),
      text:t('Follow the local account setup prompts. Choose Union MCP in Windows Start to sign in.',
          '依終端機提示建立本機帳號，再從 Windows 開始選單開啟「Union MCP」登入。',
          '按终端提示创建本机账号，再从 Windows 开始菜单打开“Union MCP”登录。',
          'ターミナルの案内に従ってアカウントを作成し、Windows のスタートメニューで「Union MCP」を開いてサインインします。'),
      panel:<img src={media('overview')+'.jpg'} alt={t('Overview with live channels','控制台總覽與在線通道','控制台总览与在线通道','概要とオンラインのチャンネル')}/>,
    },
    {
      title:t('Choose a channel','選擇通道','选择通道','チャンネルを選択'),
      text:t('Open Settings → AI connections. Add a channel and choose the AI you want to connect. For a desktop app on this PC, choose local stdio.',
          '在「設定 → AI 連接」新增通道，選擇要連接的 AI。同一台電腦上的桌面程式可用本機 stdio。',
          '在“设置 → AI 连接”添加通道，选择要连接的 AI。同一台电脑上的桌面客户端可用本机 stdio。',
          '「設定 → AI 接続」でチャンネルを追加し、接続する AI を選びます。同じ PC のアプリにはローカル stdio を使えます。'),
      panel:<img src={media('channels')+'.jpg'} alt={t('AI connections in an earlier version','舊版 AI 連接','旧版 AI 连接','旧版の AI 接続')}/>,
    },
    {
      title:t('Connect your client','設定 AI 連線','连接 AI 客户端','アプリを接続'),
      text:t('Choose your client. For Dots, Muse or Gemini, set up Cloudflare first and use the protected HTTPS URL ending in /mcp.',
          '選擇用戶端。使用 Dots、Muse 或 Gemini 時，先設定 Cloudflare，再用受保護且以 /mcp 結尾的 HTTPS 網址連線。',
          '选择客户端。使用 Dots、Muse 或 Gemini 时，先配置 Cloudflare，再用受保护且以 /mcp 结尾的 HTTPS 地址连接。',
          'クライアントを選びます。Dots、Muse、Gemini では先に Cloudflare を設定し、末尾が /mcp の保護された HTTPS URL を使います。'),
      panel:<ClientOptions/>,
    },
    {
      title:t('Verify the connection','驗證連線','验证连接','接続を確認'),
      text:t('Send the short test message from setup to your AI. Check the result in Activity. If the request is older than the selected range, choose Search all history.',
          '把精靈提供的測試訊息傳給 AI，再到「活動」查看結果。如果超過目前的時間範圍，請選「查全部紀錄」。',
          '把向导提供的测试消息发给 AI，再到“活动”查看结果。如果超出当前时间范围，请选“查全部记录”。',
          'ウィザードのテストメッセージを AI に送り、「アクティビティ」で結果を確認します。表示期間より前の記録は「全履歴を検索」で探せます。'),
      panel:<img src={media('traffic')+'.jpg'} alt={t('Activity in an earlier version','舊版活動紀錄','旧版活动记录','旧版のアクティビティ')}/>,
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
        {isValidElement(step.panel)&&step.panel.type==='img'&&<small>{t('Earlier dashboard layout','舊版控制台畫面','旧版控制台界面','旧版の画面')}</small>}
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
