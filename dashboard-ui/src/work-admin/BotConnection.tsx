import { FieldLink } from '@/components/ChannelSetup';
import { AvailableChannels, ChannelRecovery, channelProblem } from '@/components/ChannelRecovery';
import { AddChannelDialog } from '@/components/AddChannelDialog';
import { ClaimInbox, type Code, type Claim } from './ClaimInbox';
import { inboxLabel as text } from './inboxWords';
import { pairText as say } from './pairCopy';
import { useContext, useEffect, useRef, useState } from 'react';
import { ApiError, request } from '@/api';
import { t, useLanguage } from '@/i18n';
import { GlassButton, GlassSelect, Switch } from '@/components/liquid-glass';
import { toast } from '@/components/liquid-glass/glass-toast';
import { CopyButton } from '@/components/CopyButton';
import { MusePermission } from '@/components/MusePermission';
export { CopyButton };
import { chip, isDots, platformLabel } from './AgentForms';
import { useBefore } from './Delivery';
import { w } from './labels';

export type BotProps = { id: string; setBusy: (busy: boolean) => void };
type Connection = {
  agent_id: string; url: string; generation: number; claim?: Claim; reply_wait?: boolean; status: 'pending' | 'requested' | 'paired';
  requested_at?: number; paired_at?: number; last_seen?: number; opened_at?: number;
  recovery?: { id: string; requested_at: number; expires_at: number };
  issue?: { code: string; at: number };
};
export type Connections = { local: boolean; origin?: string; claim_code?:Code; restart_required?: boolean; connections: Connection[] };
const reasons = {
  ACCESS_REJECTED: 'Access 驗證未通過', HOST_REJECTED: 'Host 不符', ORIGIN_REJECTED: 'Origin 不符',
  PAIRING_REQUIRED: '需要配對', CONNECTOR_CHANGED: '連接器已變更', ACCOUNT_MISMATCH: '帳戶不符',
  RECOVERY_CONFLICT: '重新連結要求衝突', REVOKED_CONNECTOR: '連接器已撤銷', TOOL_REJECTED: '工具拒絕請求',
} as const;

export function useCatalog<T>(path: string, setBusy: BotProps['setBusy'], interval: number, refresh = 0, autoRefreshOnly = false) {
  const [snapshot, setSnapshot] = useState<{path:string; value:T}>();
  // A new Bot or channel must never expose actions from the previous response, even for one render.
  const data = snapshot?.path === path ? snapshot.value : undefined;
  const [failed, fail] = useState(false);
  const [error, report] = useState('');
  const [revision, reload] = useState(0);
  const reading = useRef<AbortController | null>(null);
  const posting = useRef(false);
  useEffect(() => {
    if (!interval) return;
    async function read() {
      if (posting.current || reading.current) return;
      const controller = reading.current = new AbortController();
      try {
        const value = await request<T>(path, {
          cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        });
        if (!controller.signal.aborted) { setSnapshot({path, value}); fail(false); }
      } catch {
        if (!controller.signal.aborted) fail(true);
      } finally {
        if (reading.current === controller) reading.current = null;
      }
    }
    void read();
    const visible = () => { if (!document.hidden) void read(); };
    const timer = setInterval(visible, interval);
    document.addEventListener('visibilitychange', visible);
    return () => {
      document.removeEventListener('visibilitychange', visible);
      clearInterval(timer);
      reading.current?.abort();
      reading.current = null;
    };
  }, [path, revision, interval, refresh]);
  async function post(body: { action: string; agent_id: string; [field: string]: unknown }) {
    if (posting.current || failed || !data) return;
    posting.current = true;
    reading.current?.abort();
    report('');
    setBusy(true);
    try {
      if (body.action === 'away') {
        const { agent_id, revision, selected } = body;
        await request('/api/work/away', { method: 'POST', signal: AbortSignal.timeout(15000),
          body: JSON.stringify({ agent_id, revision, selected }) });
        const value = await request<T>(path, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
        setSnapshot({path, value});
        return value;
      }
      const result = await request<T>(path, {
        method: 'POST', signal: AbortSignal.timeout(15000), body: JSON.stringify(body),
      });
      setSnapshot({path, value:{ ...result, wake_instruction: undefined, claim_code: undefined }});
      return result;
    } catch (err) {
      const code = err instanceof ApiError ? err.code : '';
      report(code === 'LOCAL_ONLY' ? t('請在主機上進行此操作。')
        : body.action === 'test' && body.room_id ? w('群組測試未確認，請檢查成員資格、靜音與群組通知。')
        : body.action === 'remind' ? w('提醒未確認，請檢查投遞狀態與提醒次數。')
        : code === 'WORK_DENIED' || code === 'WORK_INVALID' ? w('請重新整理並確認目前的連線。')
        : code === 'DM_ARCHIVED' ? w('請先在工作區還原已封存的私訊。')
        : body.action === 'test' && code === 'INVALID_ARGUMENT' ? w('未能傳送測試私訊，請重新整理並確認私訊訂閱。')
        : w('無法確認操作結果'));
      reload(n => n + 1);
    } finally {
      posting.current = false;
      setBusy(false);
    }
  }
  const alert = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error) alert.current?.scrollIntoView({block: 'nearest'});
  }, [error]);
  const feedback = <>
    {!data && !failed && <p role="status">{t('載入中…')}</p>}
    {(failed || error) && <p ref={alert} role="alert">{failed ? w('無法讀取 Work 資料') : error}</p>}
    {(!autoRefreshOnly || failed || error) && <GlassButton {...chip} className="chip link justify-self-start" onClick={() => {
      report(''); reload(n => n + 1);
    }}>{failed ? t('重試') : w('重新整理')}</GlassButton>}
  </>;
  return { data: failed ? undefined : data, post, feedback, failed };
}

export const isMuse = (platform: string) => /^muse(\.ai)?$/i.test(platform.trim());

function Setup({ platform: p, stage }: { platform: string; stage: 'channel' | 'link' | 'receive' }) {
  const { resolved } = useLanguage();
  const chapter = isDots(p) ? 'dots' : isMuse(p) ? 'muse'
    : /^grok[ _-]*bot$/i.test(p.trim()) ? 'grok' : /^claude[ _-]*duet$/i.test(p.trim()) ? 'duet'
    : /^gemini$/i.test(p.trim()) ? 'gemini' : /^stdio$/i.test(p.trim()) ? 'stdio' : 'channels';
  const docs = (slug: string) => 'https://union-mcp.evanlau1798.com/docs/' + slug + (resolved === 'en' ? '' : '.' + resolved) + '.md';
  const steps = chapter === 'dots' ? [
    w('在 ChatGPT 網頁新增自訂 MCP 伺服器，貼上此 Bot 的完整網址。在同一表單的進階 OAuth 設定，從 DCR 切到手動設定用戶端，複製專屬回呼網址。'),
    say('callback'),
    w('回到原表單，切回 DCR 再建立並授權外掛。'),
  ] : chapter === 'muse' ? [
    say('museConnect'),
    w('Muse Web 沒有獨立的網址欄。取得使用者明確授權後，僅在自己的 Muse 私人連接器設定對話提供此 Bot 不含密碼的 HTTPS 網址。勿公開網址或傳送任何憑證。'),
    w('請在 Muse 私人連接器設定對話確認專屬 OAuth 回呼網址，再將完整網址加入 Access 允許清單。'),
    w('請 Muse 使用 Streamable HTTP 和 Access OAuth，核對主機後再授權。'),
  ] : [
    w('僅在 Access 登記此平台提供的精確 OAuth 回呼網址，保留既有項目。'),
    w('若平台支援遠端 MCP，請新增此 Bot 的專屬網址，透過 Access 登入。'),
  ];
  // Only fixed guide names belong in a prompt that can leave the dashboard.
  const prompt = [
    w('請先檢查現有設定，再依下列文件協助我連接 Union MCP Bot。'),
    ...(chapter === 'stdio' ? [] : [
      text('private'), w('用 Access 登入原則保護 HTTPS 網址，開啟 Managed OAuth 和動態用戶端註冊（DCR）。'),
      say('useBotLink'), ...steps, text('challenge',platformLabel(p)),
    ]),
    ...(chapter === 'dots' ? [w('開啟 Dots') + ' https://chatgpt.com/dots/'] : []),
    ...(chapter === 'dots' || chapter === 'muse' ? [
      say('testInClient'), ...(chapter === 'muse' ? [say('museUse')] : []), say('check'),
    ] : []),
    'https://github.com/Evanlau1798/union-mcp/blob/main/docs/connect' + (resolved === 'en' ? '' : '.' + resolved) + '.md',
    ...(['gemini', 'stdio', 'channels'].includes(chapter) ? [docs(chapter)] : []),
    ...(chapter === 'stdio' ? [] : [docs('cloudflare')]), docs('verification'),
    w('操作瀏覽器前請先讀取並使用 ego-browser skill。登入、授權與配對確認由我操作。請勿在對話中索取或貼出專屬網址、配對碼、權杖或密碼。'),
  ].join('\n');
  return <div className="grid min-w-0 grid-cols-1 gap-2 text-sm wrap-anywhere">
    {(stage !== 'channel' || chapter === 'stdio') && <details className="rounded-2xl bg-(--wash) p-3">
      <summary className="font-medium">{platformLabel(p)} · {w('安裝檢查')}</summary>
      {stage === 'link' && <div className="mt-2 grid justify-items-start gap-1">
        <CopyButton compact value={prompt} label={w('複製給 AI 的提示')} />
        <p className="muted text-xs leading-relaxed">{say('promptHelp')}</p>
      </div>}
      {stage === 'receive' ? null : chapter === 'stdio' ? <p className="mt-2">{w('不開放外部通道時，請用 stdio 和私下保存的 Work 權杖。遺失時可在「資料」重新配對。請勿將權杖貼到對話中。')}</p> : <>
        <ol className="mt-2 list-decimal space-y-2 pl-5">
          <li>{w('用 Access 登入原則保護 HTTPS 網址，開啟 Managed OAuth 和動態用戶端註冊（DCR）。')}</li>
          {steps.map(step => <li key={step}>{step}</li>)}
        </ol>
        <FieldLink field="audience" />
        {!isDots(p) && !isMuse(p) && <p className="mt-2">{w('此平台的 MCP Events 支援與自動喚醒能力尚未確認。')}</p>}
      </>}
      {stage === 'receive' && <><p className="mt-2"><strong>{w('原生排程')}</strong> · {w('若平台支援排程，可在「資料 → 喚醒設定」取得指令。請在平台確認執行時間和停止期限。')}</p>
      {isMuse(p) && <p>{w('Muse 排程最快每分鐘查收一次。也可在「訊息接收」試用雲端事件接收。')}</p>}
      <p className="mt-2"><strong>{w('手動查收')}</strong> · {w('開啟對話，請 Bot 使用已配對的連接器查收一次 Work 未讀訊息。')}</p></>}
    </details>}
  </div>;
}

export function BotConnection({ id, platform, setBusy, preferred, receive, manual, changed }: BotProps & {
  platform: string; preferred?: string; receive: () => void; manual: boolean; changed: () => void;
}) {
  const { resolved } = useLanguage();
  const { channels } = useContext(AvailableChannels);
  const [adding, setAdding] = useState(false);
  const actions = useRef<HTMLDivElement>(null);
  const [revision, refresh] = useState(0);
  const [picked, pick] = useState(preferred);
  const routeQuery = new URLSearchParams({agent_id:id, ...(picked ? {origin:picked} : {})});
  const { data, post, feedback } = useCatalog<Connections>('/api/work/connections?' + routeQuery, setBusy, 4000, revision, true);
  const connection = data?.connections.find(c => c.agent_id === id);
  const issue = connection?.issue;
  const available = channels.filter(ch => ch.managed && ch.kind === 'http_cloudflare' && typeof ch.config.public_url === 'string' && (data?.local || (!data && picked)));
  const routes = available.filter(ch => (data?.origin ? ch.config.public_url === data.origin : data?.restart_required && ch.config.work_restart_required));
  const route = routes.length === 1 ? routes[0] : undefined;
  const blocked = !!route && !!channelProblem(route);
  const destination = isDots(platform) ? ['https://chatgpt.com/plugins', say('openChatGPT')]
    : isMuse(platform) ? ['https://muse.ai/', say('openMuse')] : undefined;
  const recovery = connection?.status === 'paired' ? connection.recovery : undefined;
  const valid = useBefore(recovery?.expires_at);
  async function resolve(action: 'recover' | 'reject') {
    if (!recovery || !data?.local || recovery.expires_at <= Date.now()) return;
    const result = await post({ action, agent_id: id, url: connection?.url, request_id: recovery.id });
    if (result) toast.success(w(action === 'recover' ? '已重新連結' : '已拒絕要求'));
  }
  const stale = connection && !connection.url.startsWith(data?.origin + '/');
  const unfinished = connection && connection.status !== 'paired' && !connection.claim;
  const inTime = useBefore(connection?.requested_at && connection.requested_at + 300000);
  const expired = connection?.status === 'requested' && !inTime;
  const [confirm, setConfirm] = useState<{ action: 'revoke' | 'rotate'; url: string }>();
  const time = (at?: number) => at ? ' · ' + new Date(at).toLocaleString(resolved) : '';
  const change = (action: 'create' | 'confirm' | 'rotate' | 'revoke') => {
    setConfirm(undefined);
    void post({ action, agent_id: id, url: connection?.url, origin:data?.origin,
      ...(action === 'confirm' ? {claim_id:connection?.claim?.id} : {}) }).then(result => { if (result) changed(); });
  };
  const link = connection && !stale && !unfinished && <div className="grid min-w-0 gap-2">
    <CopyButton value={connection.url} label={text('address')} />
    {!confirm && <div className="flex flex-wrap items-center gap-2">

      {destination && connection.status === 'pending' &&
        <a className="inline-flex min-h-10 items-center px-1 text-(--accent) underline-offset-2 hover:underline" href={destination[0]}
           target="_blank" rel="noopener noreferrer">{destination[1]} ↗</a>}
    </div>}
    <p className="muted text-xs">{isMuse(platform)
      ? w('僅限明確授權的 Muse 私人連接器設定對話使用。勿公開網址或傳送憑證。')
      : w('此網址僅供自己的外掛設定使用，勿貼到對話中。')}</p>
  </div>;
  return <>
    <div className="grid min-w-0 grid-cols-1 gap-3" ref={actions} tabIndex={-1}>
      {available.length > 1 && !connection && <GlassSelect label={text('route')} value={picked ?? '-'} tempo="quick"
        options={[{value:'-',label:text('select')},...available.map(c=>({value:String(c.config.public_url),label:c.name}))]}
        onValueChange={v=>pick(v && v!=='-' ? v : undefined)} />}
      {route && <ChannelRecovery key={route.channel_id} channel={route} />}
      {data && (!data.local ? <p className="muted">{t('請在主機上進行此操作。')}</p>
        : data.restart_required ? blocked ? null : <p role="status">{w('請在「設定 → AI 連接」重新啟動 HTTP 通道，再回來連接 Bot。')}</p>
        : !data.origin ? channels.some(ch => ch.managed && ch.kind === 'http_cloudflare')
          ? <p className="wrap-anywhere">{available.length>1 && !picked ? text('compatible') : say('origin')}</p>
          : <div className="grid justify-items-start gap-3">
            <p className="leading-relaxed">{channels.length ? text('onlyTools') : text('none')}</p>
            <GlassButton {...chip} className="chip primary" aria-haspopup="dialog" onClick={() => setAdding(true)}>{say('channel')}</GlassButton>
          </div>
        : !connection ? blocked ? null : <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="w-full">{say('make')}</p>
          <code className="muted min-w-0 text-xs wrap-anywhere">{data.origin}</code>
          <GlassButton {...chip} className="chip primary" onClick={() => change('create')}>{text('issue')}</GlassButton>
        </div> : <section className="grid min-w-0 grid-cols-1 gap-2 wrap-anywhere" data-glass-skip="">
          {stale ? <p role="alert">{w('通道來源已變更。請重新產生網址以重建連線，或撤銷舊連線。')}</p>
            : unfinished ? <p role="alert">{text('oldLink')}</p> : <>
            <strong role="status">{connection.status === 'paired' ? w('已配對') + time(connection.paired_at)
              : connection.status === 'requested' ? (expired ? w('已到期') : text('checkRequest')) + time(connection.requested_at)
              : !blocked && !connection.claim?.id && !connection.claim?.discovered_at && text('firstLink',platformLabel(platform))}</strong>
            {connection.status === 'requested' && connection.last_seen && <p className="muted text-xs">{w('上次連線')}{time(connection.last_seen)}</p>}
            {recovery && !confirm && <div key={recovery.id} className="grid gap-2 rounded-2xl bg-(--wash) p-3">
              <strong role="status">{w(valid ? '收到重新連結要求' : '已到期')} · {platformLabel(platform)}{time(recovery.requested_at)}</strong>
              {valid ? <>
                <p>{w('只確認你剛發起的要求。確認會取代舊授權，保留網址和有效訂閱。')}</p>
                <p className="muted text-xs">{w('到期時間')}{time(recovery.expires_at)}</p>
                <div className="flex flex-wrap justify-end gap-2">
                  <GlassButton {...chip} onClick={() => void resolve('reject')}>{w('拒絕要求')}</GlassButton>
                  <GlassButton {...chip} className="chip primary" onClick={() => void resolve('recover')}>{w('確認重新連結')}</GlassButton>
                </div>
              </> : <p>{w('請在原平台重新登入並使用原網址連線，再回來確認。')}</p>}
            </div>}
            {!blocked && connection.status === 'pending' && !connection.claim?.id && !connection.claim?.discovered_at &&
              <p>{say(isDots(platform) ? 'dotsConnect' : isMuse(platform) ? 'museConnect' : 'confirm')}</p>}
            {connection.status === 'pending' && isDots(platform) && <details>
              <summary>{say('dotsHelp')}</summary>
              <p className="mt-2">{say('dotsRetry')}</p>
              <a className="text-(--accent) underline" href="https://chatgpt.com/plugins" target="_blank" rel="noopener noreferrer">{say('openChatGPT')} ↗</a>
            </details>}
            {connection.status === 'paired' && !recovery && !blocked && <>
              <p>{text('next')}</p>
              <GlassButton {...chip} className="chip primary justify-self-start" onClick={receive}>{say('receive')}</GlassButton>
              <details><summary>{text('extraOptions')}</summary>
              <div className="grid min-w-0 gap-3">
              {connection.opened_at ? <p>{say('opened')}{time(connection.opened_at)}</p> : <>
                <p className="muted leading-relaxed">{say('trial')} {text('pending')}</p>
                <CopyButton compact value={(isMuse(platform) ? say('museUse') + '\n' : '') + say('check')} label={say('tryNow')} className="justify-self-start" />
              </>}
              <Switch controlled labelSide="left" size="sm" label={text('wait')} description={text(isDots(platform) ? 'dotsCost' : 'cost')}
                checked={!!connection.reply_wait} onChange={enabled=>void post({action:'reply_wait',agent_id:id,
                  url:connection.url,generation:connection.generation,enabled})} />
              </div></details>
            </>}
            {connection.status === 'requested' && connection.claim?.id && !expired && !confirm && <>
              <p>{text('recheck',platformLabel(platform))}</p>
              <GlassButton {...chip} className="chip primary justify-self-start" onClick={() => change('confirm')}>{w('確認配對')}</GlassButton>
            </>}
            {connection.status === 'pending' && (connection.claim?.id || connection.claim?.discovered_at
              ? <details><summary>{text('address')}</summary>{link}</details> : link)}
            {connection.status === 'pending' && connection.claim?.discovered_at && <p className="muted text-xs">{text('seen')}</p>}
            {isMuse(platform) && connection.claim && !blocked && !confirm && !stale &&
              (connection.status === 'pending' || expired) && <MusePermission url={connection.url} />}
            {connection.claim && !blocked && !confirm && (connection.status === 'pending' || expired) &&
              <ClaimInbox key={connection.url} platform={platform} claim={connection.claim}
                issue={async()=>(await post({action:'issue_claim',agent_id:id,url:connection.url}))?.claim_code} />}
          </>}
          {issue && <details className="text-xs">
            <summary>{w('連線診斷')} · {w('最近拒絕的請求')}{time(issue.at)}</summary>
            <strong>{Object.hasOwn(reasons, issue.code) ? w(reasons[issue.code as keyof typeof reasons]) : t('未知')}</strong>
            <p>{w('這筆請求可能來自其他用戶端。若沒有你的請求紀錄，請檢查平台和上游連線。')}</p>
            {issue?.code === 'ACCESS_REJECTED' && <p>{w('請在原平台重新登入並使用原網址連線，再回來確認。')}</p>}
          </details>}
          {confirm?.url === connection.url ? <>
            <p role="alert">{w(confirm.action === 'rotate' ? '重新產生網址' : '撤銷連線')} · {w('原網址和事件訂閱將立即失效。')}{manual && confirm.action === 'rotate' && ' ' + text('tokenEnds')}</p>
            <div className="flex flex-wrap justify-end gap-2">
              <GlassButton {...chip} onClick={() => setConfirm(undefined)}>{t('取消')}</GlassButton>
              <GlassButton {...chip} className="chip danger" onClick={() => change(confirm.action)}>{t('確認')}</GlassButton>
            </div>
          </> : <>
            <details className="text-xs" open={!!stale || !!unfinished}>
              <summary className="py-3">{say('advanced')}</summary>
              {connection.status === 'paired' && <div className="mb-3 grid min-w-0 gap-2">
                {connection.last_seen && <p className="muted">{w('上次連線')}{time(connection.last_seen)}</p>}
                {link}
              </div>}
              <div className="flex flex-wrap gap-2">
                <GlassButton {...chip} onClick={() => setConfirm({ action: 'rotate', url: connection.url })}>{w('重新產生網址')}</GlassButton>
                <GlassButton {...chip} className="chip danger" onClick={() => setConfirm({ action: 'revoke', url: connection.url })}>{w('撤銷連線')}</GlassButton>
              </div>
            </details>
          </>}
        </section>)}
      {feedback}
    </div>
    {data?.local && !stale && !unfinished && !recovery && connection?.status !== 'requested' &&
      <Setup platform={platform} stage={!connection ? 'channel' : connection.status === 'paired' ? 'receive' : 'link'} />}
    <AddChannelDialog open={adding} channels={channels}
      finalFocus={() => actions.current}
      onOpenChange={setAdding}
      onCreated={() => refresh(n => n + 1)} />
  </>;
}
