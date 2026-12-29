import {useEffect,useRef,useState} from 'react';
import {useLanguage} from '@/i18n';
import {ApiError,request} from '@/api';
import {GlassButton,GlassSelect} from './liquid-glass';
import type {ChannelView} from '@/types';

const words={
  target:['預計套用期限','Proposed grant duration','预计应用期限','変更後の認可期間'],
  basis:['估算用的授權期限','Grant duration for estimate','估算用授权期限','通知の計算に使う認可期間'],
  checking:['檢查中…','Checking…','检查中…','確認中…'],
  applying:['套用中…','Applying…','应用中…','適用中…'],
  minutes:['分鐘','minutes','分钟','分'],
  period:['OAuth 授權期限','OAuth grant duration','OAuth 授权期限','OAuth 認可期間'],
  days:['天','days','天','日'],
  expiry:['短效權杖每 15 分鐘到期。授權有效期間，由平台嘗試自動更新。','Access tokens expire after 15 minutes. The platform can refresh them while the grant is valid.','短期令牌每 15 分钟到期。授权有效期内由平台尝试自动更新。','アクセストークンは15分で失効します。認可期間内はプラットフォームが更新できます。'],
  check:['檢查現有設定','Check current settings','检查现有设置','現在の設定を確認'],
  apply:['套用到共用應用','Apply to shared app','应用到共享应用','共有アプリに適用'],
  now:['目前授權／權杖期限','Current grant / token lifetimes','当前授权／令牌期限','現在の認可／トークン期間'],
  auto:['未明訂','Unspecified','未设置','未指定'],
  ok:['已確認設定相符。已失效的連接器仍需重新登入。','Settings verified. Reconnect any expired accounts.','设置已核实。已失效的连接器仍需重新登录。','設定を確認しました。期限切れのアカウントは再ログインが必要です。'],
  dirty:['請先儲存通道變更，再檢查授權。','Save your channel changes before checking.','请先保存通道更改。','先に接続の変更を保存してください。'],
  changed:['設定已變更或無法核對。請重新檢查。','Settings changed or could not be matched. Check again.','设置已更改或无法核对，请重新检查。','設定が変わったか一致しません。再確認してください。'],
  key:['請在進階設定檢查 Cloudflare API 權杖及 Access 應用讀寫權限。','Check the Cloudflare API token and Access app read/write permissions in Advanced settings.','请在高级设置检查 Cloudflare API 令牌和 Access 应用读写权限。','詳細設定で Cloudflare API トークンと Access アプリの読み書き権限を確認してください。'],
  failed:['未能確認結果。請先檢查 Cloudflare，勿重複送出。','Result unconfirmed. Check Cloudflare before retrying.','未能确认结果。请先检查 Cloudflare，勿重复提交。','結果は未確認です。再試行の前に Cloudflare を確認してください。'],
  impact:['變更會影響此主機的所有連接器。請避免同時在 Cloudflare 編輯。','This affects all connectors on this host. Avoid editing in Cloudflare at the same time.','更改影响此主机所有连接器。请避免同时在 Cloudflare 编辑。','このホストの全コネクタに適用します。Cloudflare での同時編集は避けてください。'],
  signed:['我剛完成重新登入，設定提醒','I just signed in again. Set reminder','我刚完成重新登录，设置提醒','再ログインしたので通知を設定'],
  reminder:['重新登入提醒','Sign-in reminder','重新登录提醒','再ログインの目安'],
  estimate:['依你選的期限估算，僅在此瀏覽器的收件頁提醒。Union 無法查看實際到期日。','Estimate based on the period you select. Only shown here in this browser. Union cannot see the actual expiry.','按所选期限估算，仅在此浏览器的收件页提醒。Union 无法查看实际到期日。','選択した期間から推定し、このブラウザーの受信ページにのみ表示します。実際の期限は取得できません。'],
  due:['授權可能即將到期，請檢查 ChatGPT 連線。','Authorization may expire soon. Check the ChatGPT connection.','授权可能即将到期，请检查 ChatGPT 连接。','認可期限が近い可能性があります。ChatGPT の接続を確認してください。'],
  remove:['移除提醒','Remove reminder','移除提醒','通知を解除'],
  storage:['無法在此瀏覽器儲存提醒。','This browser could not save the reminder.','无法在此浏览器保存提醒。','このブラウザーに保存できません。'],
  link:['檢查 ChatGPT 外掛連線','Check ChatGPT plugin connection','检查 ChatGPT 插件连接','ChatGPT プラグインの接続を確認'],
  lost:['通知已送達不代表登入仍有效。若外掛設定顯示「需要更新驗證」，請選原帳戶的「重新連線」。','A delivered notification does not confirm sign-in. If authentication needs updating, reconnect the original account in plugin settings.','通知已送达不代表登录仍有效。若插件提示需要更新验证，请重新连接原账户。','通知受信だけではログインは確認できません。認証の更新が必要なら、プラグイン設定で元のアカウントを再接続してください。'],
} as const;
function useWords(){
  const {resolved}=useLanguage();
  return (key:keyof typeof words)=>words[key][{'zh-TW':0,en:1,'zh-CN':2,ja:3}[resolved]];
}
export function GrantPeriod({days,set,disabled,label='period'}:{days:number;set:(days:number)=>void;disabled?:boolean;label?:'period'|'target'|'basis'}){
  const l=useWords();
  return <div className="grid gap-1 text-sm" onChange={e=>e.stopPropagation()}>
    <GlassSelect label={l(label)} value={String(days)} disabled={disabled}
      options={[1,7,14].map(n=>({value:String(n),label:n+' '+(n===1&&l('days')==='days'?'day':l('days'))}))}
      onValueChange={v=>{if(v)set(Number(v))}}/>
    {label!=='basis'&&<p className="muted text-xs">{l('expiry')}</p>}
  </div>;
}
type Plan={host:string;session:string|null;access:string|null;matches:boolean;revision:string};
export function CloudflareGrant({channel,busy,dirty,lock,opened}:{channel:ChannelView;busy:boolean;dirty:boolean;lock:(v:boolean)=>void;opened:(v:boolean)=>void}){
  const l=useWords();
  const [days,set]=useState(14),[plan,preview]=useState<Plan>(),[error,fail]=useState<keyof typeof words>();
  const result=useRef<HTMLDivElement>(null);
  const [phase,update]=useState<'checking'|'applying'>();
  useEffect(()=>{
    const el=result.current;
    if(!el||!el.getClientRects().length||(!plan&&!error))return;
    el.focus({preventScroll:true});el.scrollIntoView({block:'nearest'});
  },[plan,error]);
  const fmt=(value:string|null)=>value==='15m'?'15 '+l('minutes'):value&&['24h','168h','336h'].includes(value)
    ?parseInt(value)/24+' '+(value==='24h'&&l('days')==='days'?'day':l('days')):value??l('auto');
  async function check(revision?:string){
    lock(true);update(revision?'applying':'checking');fail(undefined);preview(undefined);
    try{
      preview(await request<Plan>('/api/cloudflare/grant',{method:'POST',body:JSON.stringify({
        channel_id:channel.channel_id,created_at:channel.created_at,days,revision})}));
    }catch(e){
      const code=e instanceof ApiError?e.code:'';
      fail(code==='CF_NOT_FOUND'?'changed':/CF_(TOKEN|UNAUTHORIZED|FORBIDDEN)/.test(code)?'key':'failed');
    }finally{lock(false);update(undefined)}
  }
  return <details className="space-y-2 text-sm wrap-anywhere" onToggle={e=>opened(e.currentTarget.open)}>
    <summary>{l('period')}</summary>
    <GrantPeriod label="target" days={days} set={v=>{set(v);preview(undefined);fail(undefined)}} disabled={busy||dirty}/>
    {dirty?<p>{l('dirty')}</p>:<>
      {!plan&&<GlassButton type="button" disabled={busy} onClick={()=>void check()}>{l(phase??'check')}</GlassButton>}
      {error&&<div ref={result} tabIndex={-1} className="outline-none" role="alert">{l(error)}</div>}
      {plan&&<div ref={result} tabIndex={-1} role="status" className="grid gap-2 outline-none">
        <p>{plan.host}<br/>{l('now')} · {fmt(plan.session)} / {fmt(plan.access)}</p>
        {plan.matches?<p>{l('ok')}</p>:<>
          <p>{l('impact')}</p>
          <GlassButton type="button" disabled={busy} onClick={()=>void check(plan.revision)}>{l('apply')} · {fmt(days*24+'h')} / {fmt('15m')}</GlassButton>
        </>}
      </div>}
    </>}
  </details>;
}

export function SignInReminder({id,missed}:{id:string;missed:boolean}){
  const key='union.oauth.review.'+id,l=useWords();
  const {resolved}=useLanguage();
  const [saved,save]=useState<{at:number;days:number}|null>(()=>{
    try{
      const value=JSON.parse(localStorage.getItem(key)??'null');
      if([1,7,14].includes(value?.days)&&Number.isSafeInteger(value.at)&&value.at>0)return value;
    }catch{}
    return null;
  });
  const at=saved?.at??0;
  const [days,set]=useState<number>(saved?.days??14),[error,fail]=useState(false);
  const [now,tick]=useState(Date.now);
  useEffect(()=>{
    if(!at||now>=at)return;
    const timer=setTimeout(()=>tick(Date.now()),Math.min(3600000,Math.max(1,at-Date.now())));
    return ()=>clearTimeout(timer);
  },[now,at]);
  function change(time:number){
    const entry=time?{at:time,days}:null;
    try{if(entry)localStorage.setItem(key,JSON.stringify(entry));else localStorage.removeItem(key);save(entry);fail(false);tick(Date.now())}
    catch{fail(true)}
  }
  const due=at>0&&now>=at;
  return <div className="grid gap-1 text-sm wrap-anywhere">
    {due&&<strong role="status">{l('due')}</strong>}
    {missed&&<p>{l('lost')}</p>}
    {(missed||due)&&<a className="setup-link" href="https://chatgpt.com/plugins" target="_blank" rel="noopener noreferrer">{l('link')} ↗</a>}
    <details className="space-y-2">
      <summary>{l('reminder')}{saved?' · '+saved.days+' '+(saved.days===1&&l('days')==='days'?'day':l('days'))+' · '+new Date(at).toLocaleString(resolved,{dateStyle:'medium',timeStyle:'short'}):''}</summary>
      <p>{l('estimate')}</p>
      <GrantPeriod days={days} set={set} label="basis"/>
      <button className="setup-link" type="button" onClick={()=>change(Date.now()+(days===1?18:days*24-24)*3600000)}>{l('signed')}</button>
      {at>0&&<button type="button" className="setup-link block" onClick={()=>change(0)}>{l('remove')}</button>}
      {error&&<p role="alert">{l('storage')}</p>}
    </details>
  </div>;
}
