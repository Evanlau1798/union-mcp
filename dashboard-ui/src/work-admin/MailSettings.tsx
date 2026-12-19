import { useEffect, useRef, useState, type ComponentType } from 'react';
import { ApiError, request } from '@/api';
import { t, useLanguage } from '@/i18n';
import { GlassButton, GlassInput, GlassSelect } from '@/components/liquid-glass';
import { botNames } from '@/work/data';
import type { Confirmation } from './WorkSettings';
import { w } from './labels';

type Account = { id: string; kind: 'gmail' | 'smtp'; email: string };
type Senders = {
  google_client?: 'bundled' | 'saved';
  local: boolean; accounts: Account[]; login?: 'pending' | 'failed' | 'success' | 'expired' | 'duplicate'; url?: string; revoked?: boolean;
};
type Route = {
  agent_id: string; account_id: string; to: string; delay_seconds: number; enabled: boolean;
  auto_enable: boolean; verified_at: number | null; expires_at: number | null; last_at: number | null;
  last_result: 'sent' | 'failed' | 'unknown' | 'cancelled' | null; used: number; next_at: number | null;
};
export type Routes = { local: boolean; routes: Route[]; recent_until?: number; revisions: Record<string, string> };
export function mailResult(result: NonNullable<Route['last_result']>) {
  if (result === 'cancelled') return t('已取消');
  return w(result === 'sent' ? '已寄出' : result === 'failed' ? '寄送失敗' : '寄送結果待確認');
}
type Bot = { agent_id: string; name: string; paired: boolean; paused: boolean };
type Controls = {
  Confirm: ComponentType<Confirmation>;
  post: (body: Record<string, unknown>, accounts?: boolean) => Promise<void>;
};
const accountsUrl = '/api/work/mail-accounts';
export const routesUrl = '/api/work/mail';
const input = { size: 'sm', material: 'tinted', clearable: false, autoComplete: 'off', className: 'w-full min-w-0' } as const;
const validAddress = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;

function AddAccount({ Confirm, post, client, recentUntil }: Controls & { recentUntil?: number; client?: Senders['google_client'] }) {
  const [file, select] = useState<File>();
  const [host, setHost] = useState('');
  const [email, setEmail] = useState('');
  const [secret, setSecret] = useState('');
  const [port, setPort] = useState('465');
  return <>
    {client ? <div className="flex flex-wrap items-center justify-between gap-2">
      <span>{client === 'saved' ? w('沿用本機的 Google 登入設定') : w('新增 Gmail')}</span>
      <Confirm title={w('新增 Gmail')} action={w('以 Google 登入')} valid recentUntil={recentUntil}
        warning={w('僅授權寄件，不讀取信箱。請在本機完成 Google 登入。')}
        save={password => post({ action: 'gmail', password: password || undefined }, true)} />
    </div> : <p className="muted">{w('此版本未設定 Google 登入。請在進階設定中提供桌面 OAuth 用戶端或使用 SMTP。')}</p>}
    <details className="rounded-2xl bg-(--wash) p-3">
      <summary>{w('進階設定')} · {w('自訂')} Gmail OAuth</summary>
      <div className="mt-3 grid min-w-0 gap-2">
        <p>{w('僅授權寄件，不讀取信箱。請在本機完成 Google 登入。')}</p>
        <label className="grid gap-2">{w('Google 桌面應用程式 OAuth 用戶端 JSON')}
          <input type="file" className="max-w-full min-w-0 file:mr-2 file:rounded-xl file:bg-(--wash) file:p-2" accept=".json,application/json"
            onChange={e => select(e.target.files?.[0])} />
        </label>
        {file && file.size > 16384 && <p role="alert">{w('請檢查信箱設定後再試。')} (16 KB)</p>}
        <Confirm title={w('新增 Gmail')} action={w('使用自訂設定登入')} valid={!!file?.size && file.size <= 16384}
          warning={w('僅授權寄件，不讀取信箱。請在本機完成 Google 登入。')}
          save={async password => {
            if (!file) return;
            await post({ action: 'gmail', client_json: await file.text(), password }, true);
          }} />
      </div>
    </details>
    <details className="rounded-2xl bg-(--wash) p-3" onToggle={e => { if (!e.currentTarget.open) setSecret(''); }}>
      <summary>{w('進階設定')} · SMTP</summary>
      <div className="mt-3 grid grid-cols-1 gap-3">
        <label>{w('SMTP 伺服器')}
          <GlassInput {...input} placeholder="smtp.example.com" value={host} maxLength={253} onValueChange={setHost} />
        </label>
        <GlassSelect label={w('加密連線')} tempo="quick" value={port} onValueChange={v => v && setPort(v)}
          options={[{ value:'465', label:'465 · TLS' }, { value:'587', label:'587 · STARTTLS' }]} />
        <label>{w('寄件信箱')}
          <GlassInput {...input} type="email" value={email} maxLength={254} onValueChange={setEmail} />
        </label>
        <label>{w('SMTP 密碼')}
          <GlassInput {...input} type="password" autoComplete="new-password" maxLength={512} value={secret} onValueChange={setSecret} />
        </label>
        <Confirm title={w('新增 SMTP 信箱')} action={w('新增 SMTP 信箱')}
          valid={validAddress(email) && !!secret && /^[a-z\d.-]+\.[a-z]{2,63}$/i.test(host)}
          warning={host + ' · ' + email + ' · ' + w('以寄件信箱登入，請確認這是你的郵件服務商提供的伺服器。')}
          save={async password => {
            await post({ action: 'smtp', host, port: Number(port), email, username: email, smtp_password: secret, password }, true);
            setSecret(''); setHost(''); setEmail('');
          }} />
      </div>
    </details>
  </>;
}

type Draft = {
  agent_id: string; revision: string; account_id: string; to: string; seconds: string;
  mode: '只測試' | '測試通過後啟用' | '啟用備援';
};

function Setup({ mail, accounts, bots, Confirm, post }: Controls & { mail: Routes; accounts: Account[]; bots: Bot[] }) {
  const { resolved } = useLanguage();
  const [selected, select] = useState<Draft[]>([]);
  const names = botNames(bots.map(b => ({ name: b.name, id: b.agent_id })));
  const now = Date.now();
  const date = (at: number) => new Date(at).toLocaleString(resolved);
  const sender = (id?: string) => accounts.find(a => a.id === id);
  const rows = bots.map(bot => {
    const id = bot.agent_id;
    const route = mail.routes.find(r => r.agent_id === id);
    const draft = selected.find(d => d.agent_id === id);
    const revision = mail.revisions?.[id];
    const waiting = !!route?.expires_at && route.expires_at > now && !route.verified_at;
    const eligible = !!revision && !route?.enabled && !waiting && bot.paired && !bot.paused;
    const canTest = (route?.used ?? 0) < 20 && (route?.next_at ?? 0) <= now;
    const enable = draft?.mode === '啟用備援';
    const account = sender(enable ? route?.account_id : draft?.account_id);
    const previous = route && route.account_id === draft?.account_id ? route.to : undefined;
    const valid = eligible && account && draft && draft.revision === revision && (enable ? route?.verified_at :
      canTest && (draft.to ? validAddress(draft.to) && draft.to !== route?.to : previous) &&
      Number.isInteger(+draft.seconds) && +draft.seconds >= 10 && +draft.seconds <= 3600);
    return { id, bot, name: names.get(id) ?? bot.name, route, draft, revision, waiting, eligible, canTest, account, enable, valid, previous };
  });
  const batch = rows.flatMap(row => row.draft ? [{ ...row, draft: row.draft }] : []);
  const items = batch.map(({ id, draft, enable, account }) => {
    const base = { agent_id: id, revision: draft.revision, account_id: account?.id };
    return enable ? { ...base, action: 'enable' } : {
      ...base, action: 'test', ...(draft.to ? { to: draft.to } : { reuse_recipient: true }),
      delay_seconds: +draft.seconds, auto_enable: draft.mode === '測試通過後啟用',
    };
  });
  const changed = batch.length !== selected.length || batch.some(r => !r.eligible || r.revision !== r.draft.revision || !r.account);
  return <>
    {!bots.some(b => b.paired) ? <p>{w('請先在「通道 → Bots」完成配對。')}</p> : <p>{w('勾選要設定的 Bot，每次最多 10 個。')}</p>}
    {changed && <div role="alert">{w('設定已變更，請重新選擇 Bot。')}
      <GlassButton className="chip link" onClick={() => select([])}>{t('取消')}</GlassButton></div>}
    {rows.map(({ id, bot, name, route, draft, revision, waiting, eligible, canTest, enable, previous }) => {
      const status = !route ? '未啟用' : route.enabled ? '已啟用' : route.verified_at ? '測試通過'
        : route.last_result === 'failed' ? '寄送失敗' : waiting ? '等待驗證'
        : route.last_result === 'unknown' ? '寄送結果待確認' : route.expires_at ? '測試逾時' : '未啟用';
      const address = name + ' · ' + (sender(route?.account_id)?.email ?? '—') + ' → ' + route?.to;
      const send = (action: string) => (password: string) => post({ action, agent_id: id, password });
      const update = (patch: Partial<Draft>) => select(list => list.map(d => d.agent_id === id ? { ...d, ...patch } : d));
      const options: Draft['mode'][] = route?.verified_at ? ['啟用備援', '只測試', '測試通過後啟用'] : ['只測試', '測試通過後啟用'];
      return <section key={id} className="grid min-w-0 grid-cols-1 gap-2 rounded-2xl bg-(--wash) p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="flex min-w-0 items-center gap-2 py-1">
            {(eligible || draft) && <input type="checkbox" className="size-5 shrink-0" checked={!!draft}
              disabled={!draft && (selected.length >= 10 || (!canTest && !route?.verified_at))}
              onChange={e => select(e.target.checked ? [...selected, {
                agent_id: id, revision, account_id: route?.account_id ?? accounts[0].id, to: '',
                seconds: String(route?.delay_seconds ?? 60), mode: options[0],
              }] : selected.filter(d => d.agent_id !== id))} />}
            <strong><bdi>{name}</bdi></strong>
          </label>
          <span role="status">{w(status)}{status === '測試通過' && ' · ' + w('未啟用')}{bot.paused && ' · ' + w('通知已暫停')}</span>
        </div>
        {route && <>
          <div className="muted grid gap-1 text-xs tabular-nums">
            <p><bdi>{sender(route.account_id)?.email ?? '—'}</bdi> → <bdi>{route.to}</bdi> · {route.delay_seconds} s</p>
            {route.verified_at ? <span>{w('測試通過')} · {date(route.verified_at)}</span>
              : waiting && <span>{w(route.auto_enable ? '測試通過後啟用' : '只測試')} · {w('到期時間')} · {date(route.expires_at!)}</span>}
            {route.last_result && <span>{mailResult(route.last_result)}{route.last_at && ' · ' + date(route.last_at)}</span>}
            <span>{w('寄送額度')} · {route.used} / 20</span>
            {route.next_at && route.next_at > now && <span>{w('下次可寄送時間')} · {date(route.next_at)}</span>}
          </div>
          {waiting && <p>{w('請等待 Bot 回覆，最長 10 分鐘，不必手動回覆。')}</p>}
          {status === '寄送失敗' && <p>{w('請重新勾選 Bot，核對寄件信箱和收件地址後再試。')}</p>}
          {status === '測試逾時' && <p>{w('請確認平台收到測試信，並檢查 Bot 是否有權查收和回覆 Union 原私訊。')}</p>}
          <div key={JSON.stringify([revision, route.account_id, route.to, route.enabled, route.auto_enable])}
            className="flex flex-wrap justify-end gap-2">
            <Confirm action={w('移除備援')} title={w('移除備援')} valid warning={address + ' · ' + w('停止寄送並取消待寄通知。')} save={send('remove')} />
            {waiting && route.auto_enable && <Confirm action={w('取消自動啟用')} title={w('取消自動啟用')}
              valid={!!revision} recentUntil={mail.recent_until}
              warning={address + ' · ' + w('這次測試將失效。即使 Bot 稍後回覆，也不會啟用備援。')}
              save={password => post({action:'cancel_activation',agent_id:id,revision,password:password || undefined})} />}
            {route.enabled && <Confirm action={w('停用備援')} title={w('停用備援')} valid
              warning={address + ' · ' + w('停止寄送並取消待寄通知。')} save={send('disable')} />}
          </div>
        </>}
        {!bot.paired && <p>{w('請先在「通道 → Bots」完成配對。')}</p>}
        {draft && eligible && draft.revision === revision && <fieldset className="grid min-w-0 grid-cols-1 gap-3" aria-label={name}>
          <div className="flex flex-wrap gap-x-4">
            {options.map(mode => <label key={mode} className="flex items-center gap-2 py-2">
              <input type="radio" name={'mail-' + id} className="size-4 shrink-0" checked={draft.mode === mode}
                disabled={mode !== '啟用備援' && !canTest} onChange={() => update({ mode })} />{w(mode)}
            </label>)}
          </div>
          {!enable && <>
            <GlassSelect label={w('寄件信箱')} tempo="quick" value={draft.account_id} onValueChange={v => v && update({ account_id: v })}
              options={accounts.map(a => ({ value:a.id, label:a.email + ' · ' + (a.kind === 'smtp' ? 'SMTP' : 'Gmail') }))} />
            <label>{previous ? w('Bot 收件地址（留空沿用原地址）') : w('Bot 收件地址')}
              <GlassInput {...input} type="email" value={draft.to} placeholder={previous ?? w('請填寫完整的 Bot 收件地址。')}
                maxLength={254} onValueChange={to => update({ to })} />
            </label>
            <details>
              <summary>{w('進階設定')}</summary>
              <label className="my-2 grid gap-1">{w('等待秒數')} (10–3600)
                <GlassInput {...input} type="number" min={10} max={3600} step={1} value={draft.seconds} onValueChange={seconds => update({ seconds })} />
              </label>
              <p className="muted text-xs">{w('預設 60 秒。接收器確定離線時可提前寄送。')}</p>
            </details>
          </>}
        </fieldset>}
      </section>;
    })}
    <Confirm action={w('檢查設定') + ' (' + selected.length + ')'} title={w('檢查設定')}
      valid={!changed && batch.length > 0 && batch.every(r => r.valid)} recentUntil={mail.recent_until}
      warning={w('請核對每個 Bot 的寄件人、收件人和動作。')}
      review={<ul className="grid gap-2 py-2 text-sm">
        {batch.map(({ id, name, draft, account, enable, route, previous }) => <li key={id} className="rounded-xl bg-(--wash) p-3">
          <strong><bdi>{name}</bdi> · {w(draft.mode)}</strong>
          <p>{w('寄件信箱')} · <bdi>{account?.email}</bdi></p>
          <p>{w('Bot 收件地址')} · <bdi>{enable ? route?.to : draft.to || previous}</bdi></p>
          <p>{w('等待秒數')} · {enable ? route?.delay_seconds : draft.seconds}</p>
        </li>)}
        {batch.some(r => !r.enable) && <li>{w('測試會取代該 Bot 的原設定。選擇「只測試」不會自動啟用備援。')}</li>}
      </ul>}
      save={async password => {
        await post({ action: 'setup', items, password: password || undefined });
        select([]);
      }} />
    <p className="muted text-xs">{w('每個 Bot 每日上限 20 封。尚未查收時依序至少等 5、15、30、60 分鐘，之後每小時最多一封。')}</p>
  </>;
}

export function MailSettings({ Confirm }: Pick<Controls, 'Confirm'>) {
  const [data, setData] = useState<[Senders, Routes, Bot[]]>();
  const [error, fail] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const [login, setLogin] = useState<string>();
  const [warning, warn] = useState(false);
  const reading = useRef<AbortController | null>(null);
  const pending = data?.[0].login === 'pending' || data?.[1].routes.some(r => r.expires_at && r.expires_at > Date.now());
  useEffect(() => {
    if (busy) return;
    async function load() {
      if (reading.current) return;
      const controller = reading.current = new AbortController();
      const options = { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]), cache: 'no-store' } as const;
      try {
        const [accounts, routes, bots] = await Promise.all([
          request<Senders>(accountsUrl, options), request<Routes>(routesUrl, options),
          request<{ subscriptions: Bot[] }>('/api/work/events', options),
        ]);
        if (controller.signal.aborted) return;
        if (accounts.login !== 'pending') setLogin(undefined);
        setData([accounts, routes, bots.subscriptions]);
        fail(false);
      } catch (err) {
        if (controller.signal.aborted) return;
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) setData(undefined);
        fail(true);
      } finally {
        if (reading.current === controller) reading.current = null;
      }
    }
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, pending ? 4000 : 30000);
    return () => { clearInterval(timer); reading.current?.abort(); reading.current = null; };
  }, [revision, pending, busy]);

  const post: Controls['post'] = async (body, accounts) => {
    reading.current?.abort();
    setBusy(true);
    try {
      const result = await request<Senders | Routes>(accounts ? accountsUrl : routesUrl, {
        method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(60000),
      });
      if ('accounts' in result) {
        if (body.action === 'gmail') {
          if (!result.url?.startsWith('https://accounts.google.com/o/oauth2/v2/auth?')) throw new ApiError(400, 'MAIL_LOGIN', '');
          setLogin(result.url);
          // Browsers may block a popup after the async confirmation. Keep the manual link below.
          window.open(result.url, '_blank', 'noopener,noreferrer');
        } else if (result.login !== 'pending') setLogin(undefined);
        if (body.action === 'remove') warn(result.revoked === false);
        const { url, ...senders } = result;
        setData(d => d && [senders, d[1], d[2]]);
      } else setData(d => d && [d[0], result, d[2]]);
    } finally {
      setBusy(false);
      refresh(n => n + 1);
    }
  };
  const title = <h2 className="mt-3 px-1">{w('郵件備援')}</h2>;
  const retry = <div role="alert">{w('無法讀取 Work 資料')}
    <GlassButton className="chip link" onClick={() => refresh(n => n + 1)}>{t('重試')}</GlassButton></div>;
  if (!data) return <>{title}{error ? retry : <p role="status">{t('載入中…')}</p>}</>;
  const [senders, mail, bots] = data;
  if (!senders.local || !mail.local) return <>{title}<p>{t('請在主機上進行此操作。')}</p></>;
  return <>{title}
    {error && retry}
    <fieldset disabled={busy} className="panel grid min-w-0 grid-cols-1 gap-3 p-4 text-sm wrap-anywhere [&_summary]:cursor-pointer">
      <p className="muted">{w('請先配對 Bot，再選擇平台認得的本人信箱。郵件只提醒查收，不附對話內容。')}</p>
      {senders.accounts.map(a => <div key={a.id} className="flex flex-wrap items-center justify-between gap-2">
        <bdi>{a.email} · {a.kind === 'gmail' ? 'Gmail' : 'SMTP'}</bdi>
        <Confirm valid title={w('移除信箱')} action={w('移除信箱')} warning={a.email + ' · ' + w('移除本機憑證，同時取消使用此信箱的所有 Bot 備援。')}
          save={password => post({ action: 'remove', id: a.id, password }, true)} />
      </div>)}
      {warning && <p role="alert">{w('請在 Google 帳戶檢查並撤銷授權。')}</p>}
      {senders.login === 'failed' && <p role="alert">{w('Google 授權未完成，請重新登入。')}</p>}
      {senders.login === 'duplicate' && <p role="alert">{w('這個 Gmail 已經連結。請選擇另一個帳戶。')}</p>}
      {senders.login === 'expired' && <p role="alert">{w('Google 登入已逾時，請重新新增 Gmail。')}</p>}
      {senders.login === 'pending' ? <>
        <p role="status">{w('請在 10 分鐘內完成 Google 授權。若未開啟新分頁，請按下方按鈕。')}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <Confirm valid title={w('取消登入')} action={w('取消登入')} warning={w('正在等待 Google 授權')}
            save={password => post({ action: 'cancel', password }, true)} />
          {login && <GlassButton className="chip primary" onClick={() => window.open(login, '_blank', 'noopener,noreferrer')}>
            {w('以 Google 登入')} ↗
          </GlassButton>}
        </div>
      </> : <AddAccount Confirm={Confirm} post={post} client={senders.google_client} recentUntil={mail.recent_until} />}
      {!!senders.accounts.length && <Setup mail={mail} accounts={senders.accounts} bots={bots} Confirm={Confirm} post={post} />}
    </fieldset>
  </>;
}
