import {useEffect, useRef, useState} from 'react';
import {useLanguage} from '@/i18n';
import {GlassButton} from '@/components/liquid-glass';
import {CopyButton} from '@/components/CopyButton';
import {chip} from './AgentForms';
import type {Catalog, Subscription} from './EventSubscriptions';
import type {useCatalog} from './BotConnection';
import {w} from './labels';

const labels = {
  title:['加速收件','Faster delivery','加速收信','受信を高速化'],
  hint:['準備開始討論時再啟用。Dots 會派一個雲端子代理等候下一則通知，最多 5 分鐘，可能消耗額度。',
    'Start just before a discussion. A Dots cloud subagent waits for one notification for up to 5 minutes. This may use your quota.',
    '准备开始讨论时再启用。Dots 会派一个云端子代理等候下一条通知，最多 5 分钟，可能消耗额度。',
    '会話の直前に開始します。Dots のクラウドサブエージェントが次の通知を最長 5 分間待ちます。利用枠を消費する場合があります。'],
  normal:['平時仍由原生事件收件。','Native events remain enabled.','平时仍通过原生事件收信。','通常のイベント受信は有効なままです。'],
  need:['請先在 AI 連接設定通知網址，並確認通道已更新、正在執行。','Set up a notification URL in AI connections and check that the channel is updated and running.',
    '请先在 AI 连接设置通知网址，并确认通道已更新、正在运行。','AI 接続で通知 URL を設定し、接続が最新版で実行中か確認してください。'],
  verify:['請先確認 Dots 的原生訂閱仍有效。','Check that your Dots subscription is still active.','请先确认 Dots 的原生订阅仍有效。','Dots のイベント購読が有効か確認してください。'],
  create:['產生一次性指令','Create one-time instruction','生成一次性指令','使い切りの指示を生成'],
  private:['指令含限時授權，只能貼到自己的 Dots 私人對話。','Paste this temporary grant only into your private Dots chat.',
    '指令含限时授权，只能粘贴到自己的 Dots 私人对话。','一時的な権限が含まれます。自分の Dots の個人チャットにのみ貼り付けてください。'],
  copy:['複製加速指令','Copy instruction','复制加速指令','指示をコピー'],
  copied:['已複製，請到 Dots 貼上並送出。','Copied. Paste and send in Dots.','已复制，请到 Dots 粘贴并发送。','コピーしました。Dots に貼り付けて送信してください。'],
  failed:['無法複製，請允許存取剪貼簿再試。','Allow clipboard access and retry.','无法复制，请允许访问剪贴板后重试。','クリップボードへのアクセスを許可して再試行してください。'],
  ready:['已連線，等候下一則通知','Connected. Waiting for one notification','已连接，等待下一条通知','接続済み。次の通知を待っています'],
  waiting:['等待 Dots 連線','Waiting for Dots to connect','等待 Dots 连接','Dots の接続待ち'],
  stop:['停止加速','Stop acceleration','停止加速','高速化を停止'],
  lost:['如未送出指令，請先停止加速再重新產生。','If you did not send the instruction, stop acceleration and create a new one.',
    '如未发送指令，请先停止加速再重新生成。','指示が未送信の場合は停止してからもう一度生成してください。'],
  ended:['本次待命已結束，舊指令已失效。','Standby ended. The previous instruction is no longer valid.','本次待命已结束，旧指令已失效。','待機は終了しました。以前の指示は無効です。'],
  host:['如需為 Dots 加速收件，請在主機上設定。','Set up faster delivery for Dots on the host PC.','如需为 Dots 加速收信，请在主机上设置。','Dots の受信の高速化はホスト PC で設定してください。'],
} as const;

export function boostLocalHint(language:ReturnType<typeof useLanguage>['resolved']){
  return labels.host[{'zh-TW':0,en:1,'zh-CN':2,ja:3}[language]];
}

type Props = {item:Subscription; post:ReturnType<typeof useCatalog<Catalog>>['post']; disabled:boolean};
export function DotsBoost({item,post,disabled}:Props){
  const {resolved}=useLanguage();
  const l=(key:keyof typeof labels)=>labels[key][{'zh-TW':0,en:1,'zh-CN':2,ja:3}[resolved]];
  const [grant,setGrant]=useState<{id:string;text?:string;failed?:boolean}>();
  const [ended,setEnded]=useState(false);
  const section=useRef<HTMLDetailsElement>(null);
  const previous=useRef<string|undefined>(undefined);
  const wake=item.wake;
  const id=wake?.boost_id;
  const until=wake?.expires_at;
  const live=id&&until&&until>Date.now();
  const connected=live&&wake?.connected;
  const pending=live&&grant?.id===id?grant:undefined;
  useEffect(()=>{
    if(!id||!until||connected)setGrant(undefined);
    if(previous.current&&!id)setEnded(true);
    previous.current=id;
    if(!id||!until)return;
    if(section.current)section.current.open=true;
    setEnded(false);
    const timer=setTimeout(()=>{setGrant(undefined);setEnded(true);},Math.max(0,until-Date.now()));
    return ()=>clearTimeout(timer);
  },[id,until,connected]);
  async function start(){
    const reply=await post({action:'boost',agent_id:item.agent_id});
    const state=reply?.subscriptions.find(s=>s.agent_id===item.agent_id)?.wake;
    if(reply?.wake_instruction&&state?.boost_id&&!state.connected&&state.expires_at>Date.now())
      setGrant({id:state.boost_id,text:reply.wake_instruction});
  }
  async function copy(){
    if(!pending?.text||!until||until<=Date.now())return;
    try{
      await navigator.clipboard.writeText(pending.text);
      setGrant(prev=>prev===pending?{id:pending.id}:prev);
    }catch{setGrant(prev=>prev===pending?{...pending,failed:true}:prev);}
  }
  const available=!!item.boost?.length;
  if(!id&&(disabled||item.device||wake||!item.active_events.some(e=>e==='work.direct_message'||e==='work.mentioned')))return null;
  return <details className="min-w-0 rounded-2xl bg-(--wash) p-3" ref={section}>
    <summary className="font-medium">{l('title')} · {w('實驗性')}</summary>
    <div className="mt-2 grid min-w-0 gap-2 wrap-anywhere">
      <p>{l('hint')} {!ended&&l('normal')}</p>
      {live?<><p role="status">{l(connected?'ready':'waiting')} · {w('期限')} {new Date(until).toLocaleTimeString(resolved)}</p>
        {!connected&&<>
          <p>{l('private')}</p>
          {!pending?.text&&<p role="status">{pending&&l('copied')} {l('lost')}</p>}
          {pending?.failed&&<p role="alert">{l('failed')}</p>}
          <div className="flex flex-wrap items-center gap-3">
            {pending?.text&&<CopyButton compact onCopy={copy} label={l('copy')} />}
            <a href="https://chatgpt.com/dots/" target="_blank" rel="noopener noreferrer" className="py-2 text-(--accent) underline">{w('開啟 Dots')} ↗</a>
          </div>
        </>}
        <GlassButton {...chip} className="chip link justify-self-start" onClick={()=>void post({action:'stop_boost',agent_id:item.agent_id,boost_id:id})}>{l('stop')}</GlassButton>
      </>:<>
        {ended&&<p role="status">{l('ended')} {l('normal')}</p>}
        {available?<GlassButton {...chip} className="chip primary justify-self-start" onClick={start}>{l('create')}</GlassButton>
          :<p>{item.boost?l('verify'):l('need')}</p>}
      </>}
    </div>
  </details>;
}
