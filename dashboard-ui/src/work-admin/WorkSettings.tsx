import { w as chat } from '../work/words';
import { isolatedPreview } from '@/features';
import { useEffect, useState, type ReactNode } from 'react';
import { ApiError, request } from '@/api';
import { t, useLanguage } from '@/i18n';
import { d } from '@/develop/labels';
import { GlassButton, GlassInput, GlassSelect } from '@/components/liquid-glass';
import {
  GlassDialog, GlassDialogClose, GlassDialogContent, GlassDialogDescription, GlassDialogFooter, GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog';
import { toast } from '@/components/liquid-glass/glass-toast';
import { w } from './labels';
import { MailSettings } from './MailSettings';

type Preferences = { local: boolean; default_access: 'project' | 'full'; max_chain: number };
type Policy = { local: boolean; days: number; capacity_mb: number; used_bytes: number };
const preferencesUrl = '/api/work/preferences';
const policyUrl = '/api/work/attachment-policy';
const replyLimits = [1, 3, 5, 10, 20, 50, 0];

function Limit({ label, value, set, min, max, disabled }: {
  label: string; value: string; set: (v: string) => void; min: number; max: number; disabled: boolean;
}) {
  return <label>{label}
    <GlassInput size="sm" material="tinted" clearable={false} type="number" className="number-field"
      aria-label={label} disabled={disabled} min={min} max={max} required value={value} onValueChange={set} />
  </label>;
}

export type Confirmation = {
  action?: string; title: string; warning: string; valid: boolean; save: (password: string) => Promise<void>;
  recentUntil?: number; review?: ReactNode;
};

function Save(props: Confirmation & { onCancel?: () => void; unlimited?: boolean }) {
  const { valid, unlimited } = props;
  // Keep the visible recipients and the submitted revisions together across background refreshes.
  const [opened, setOpened] = useState<Confirmation>();
  const { action, title, warning, review, save, recentUntil = 0 } = opened ?? props;
  const [needsPassword, requirePassword] = useState(true);
  const [blocked, block] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!opened || needsPassword) return;
    const timer = setTimeout(() => requirePassword(true), Math.max(0, recentUntil - Date.now()));
    return () => clearTimeout(timer);
  }, [opened, needsPassword, recentUntil]);
  const canSubmit = !!opened && (!!review || valid) && (!needsPassword || password) && !busy && !blocked && (!unlimited || confirmed);
  async function submit() {
    if (!canSubmit) return;
    if (!needsPassword && recentUntil <= Date.now()) return requirePassword(true);
    setBusy(true);
    setPassword('');
    setError('');
    try {
      await save(password);
      setOpened(undefined);
      if (!action) toast.success(t('已儲存。'));
    } catch (err) {
      if (err instanceof ApiError && err.status === 403 && err.code === 'PASSWORD_REQUIRED') {
        requirePassword(true);
      } else if (err instanceof ApiError && err.status === 409 && err.code === 'MAIL_CHANGED') {
        block(true);
        return setError(w('設定已變更。請關閉視窗，重新核對各 Bot 的設定。'));
      } else if (review && (!(err instanceof ApiError) || err.status >= 500)) {
        block(true);
        return setError(w('送出結果不明。請先查看各 Bot 的狀態，避免重複寄送。'));
      }
      setError(err instanceof ApiError && err.code === 'MAIL_SMTP' ? w('無法登入 SMTP，請檢查主機、連接埠與憑證。')
        : err instanceof ApiError && err.code === 'MAIL_INVALID' ? w('請檢查信箱設定後再試。')
        : err instanceof ApiError && err.code === 'MAIL_LOGIN' ? w('Google 授權未完成，請重新登入。')
        : err instanceof ApiError && err.status === 403 ? err.message
        : err instanceof ApiError && err.status === 429 ? t('密碼驗證失敗過多，請稍後重試。') : t('無法儲存'));
    } finally {
      setBusy(false);
    }
  }
  return <>
    <GlassButton disabled={!valid} size="sm" material="tinted" className="chip primary self-end"
      onClick={() => {
        setConfirmed(false); block(false); setError('');
        requirePassword(!props.recentUntil || props.recentUntil <= Date.now());
        setOpened(props);
      }}>{action ?? t('確認儲存')}</GlassButton>
    <GlassDialog open={!!opened} onOpenChange={next => {
      if (!busy && !next) { props.onCancel?.(); setOpened(undefined); setPassword(''); setError(''); }
    }}>
      <GlassDialogContent>
        <GlassDialogTitle>{title}</GlassDialogTitle>
        <div className="min-h-0 overflow-y-auto overscroll-contain wrap-anywhere" tabIndex={review ? 0 : undefined}>
          <GlassDialogDescription className="mt-0!">{warning}</GlassDialogDescription>
          {review}
        </div>
        <form className="grid max-h-[60dvh] shrink-0 grid-cols-1 gap-4 overflow-y-auto px-2 -mx-2" onSubmit={e => { e.preventDefault(); void submit(); }}>
          {unlimited && <label className="flex items-start gap-2 py-2 text-sm">
            <input type="checkbox" required disabled={busy} checked={confirmed} className="size-5 shrink-0"
              onChange={e => setConfirmed(e.target.checked)} />
            {w('我了解額度風險，仍要允許無限制回覆。')}
          </label>}
          {needsPassword && !blocked && <label className="grid gap-2">{t('再次輸入控制台密碼')}
            <GlassInput type="password" autoComplete="current-password" className="w-full" material="tinted"
              disabled={busy} clearable={false} value={password} onValueChange={setPassword} required maxLength={256} />
          </label>}
          {error && <p role="alert">{error}</p>}
          <GlassDialogFooter>
            <GlassDialogClose disabled={busy}>{blocked ? t('關閉') : t('取消')}</GlassDialogClose>
            {!blocked && <GlassDialogClose type="submit" variant="solid" disabled={!canSubmit}>{review ? w('確認送出') : action ?? t('確認儲存')}</GlassDialogClose>}
          </GlassDialogFooter>
        </form>
      </GlassDialogContent>
    </GlassDialog>
  </>;
}

function Controls({initial}:{initial:Preferences}){
  const [saved, setSaved] = useState(initial);
  const [access, setAccess] = useState(initial.default_access);
  const [chain, setChain] = useState(initial.max_chain);
  const validLimit = replyLimits.includes(chain);
  const unlimited = chain === 0;
  const limitNote = unlimited ? w('Bot 可能持續互相回覆，耗盡使用額度。')
    : !validLimit && initial.local ? w('目前沿用舊上限。儲存前請選擇新的上限。') : w('達到上限後，Bot 需等你發言才能繼續互相回覆。');
  const local=initial.local;
  const full = access === 'full';
  const accessNote = w('適用於所有專案的新開發對話。') + (full ? ' ' + d('AI 可執行命令、連網及修改專案外的檔案，執行前不會再詢問。') : ' ' + d('僅能列出、讀取和編輯專案文字檔。'));
  return <>
    <div className="panel settings-group work-settings">
      <GlassSelect label={w('預設存取權')} tempo="quick" disabled={!local} value={access}
        onValueChange={value => { if (value === 'project' || value === 'full') setAccess(value); }}
        options={[{ value: 'project', label: d('專案內可寫') }, { value: 'full', label: d('完整存取') }]} />
      <p role="status" className={full ? 'text-sm text-red-700 dark:text-red-300' : 'muted text-xs'}>{accessNote}</p>
      <GlassSelect label={w('Bot 連續回覆上限')+' · '+chat('新群組預設')} tempo="quick" disabled={!local}
        value={validLimit ? String(chain) : null} placeholder={String(chain)}
        onValueChange={value => { if (value) setChain(Number(value)); }}
        options={replyLimits.map(n => ({ value: String(n), label: n===1?chat('僅回覆使用者'):n ? String(n) : w('無限制') }))} />
      <p role="status" className={unlimited ? 'text-sm text-red-700 dark:text-red-300' : 'muted text-xs'}>{limitNote}</p>
    </div>
    {local && (access !== saved.default_access || chain !== saved.max_chain) &&
      <Save title={w('工作區權限與限制')} warning={unlimited ? limitNote + ' ' + accessNote : accessNote}
        valid={validLimit} unlimited={unlimited}
        onCancel={() => { setAccess(saved.default_access); setChain(saved.max_chain); }}
        save={async password => {
          setSaved(await request<Preferences>(preferencesUrl, {
            method: 'PUT', body: JSON.stringify({ default_access: access, max_chain: chain, confirm_unlimited: unlimited, password }), signal: AbortSignal.timeout(15000),
          }));
        }} />}

    {!local && <p className="muted text-xs">{t('請在主機上進行此操作。')}</p>}
  </>;
}

function Storage({policy}:{policy:Policy}){
  const {resolved}=useLanguage();
  const local=policy.local;
  const [storage, setStorage] = useState(policy);
  const [days, setDays] = useState(policy.days);
  const [capacity, setCapacity] = useState(String(policy.capacity_mb));
  const day = new Intl.NumberFormat(resolved, { style: 'unit', unit: 'day', unitDisplay: 'long' });
  const shorter = days > 0 && (storage.days === 0 || days < storage.days);
  const retentionNote = shorter ? w('縮短保留時間會立即刪除過期附件，無法復原。') : w('達到容量上限後將無法再上傳附件。');
  return <>
    <h2 className="mt-3 px-1">{w('工作區附件')}</h2>
    <div className="panel settings-group work-settings">
      <GlassSelect label={t('保留時間')} tempo="quick" disabled={!local} value={String(days)}
        onValueChange={value => { if (value) setDays(Number(value)); }}
        options={[1, 7, 30, 90, 365, 0].map(n => ({ value: String(n), label: n ? day.format(n) : w('永久') }))} />
      <Limit label={t('容量上限') + ' (MB)'} disabled={!local} min={100} max={102400} value={capacity} set={setCapacity} />
      <p className="muted text-xs">{t('已使用 {0} MB', (storage.used_bytes / 1048576).toFixed(2))} · {retentionNote}</p>
    </div>
    {local && (days !== storage.days || +capacity !== storage.capacity_mb) &&
      <Save title={w('工作區附件')} warning={retentionNote} valid={Number.isInteger(+capacity) && +capacity >= 100 && +capacity <= 102400}
        save={async password => {
          setStorage(await request<Policy>(policyUrl, {
            method: 'PUT', body: JSON.stringify({ days, capacity_mb: +capacity, password }), signal: AbortSignal.timeout(15000),
          }));
        }} />}
    {!local && <p className="muted text-xs">{t('請在主機上進行此操作。')}</p>}
  </>;
}

export function WorkSettings({section}:{section:'work'|'images'|'bots'}){
  const [data,setData]=useState<Preferences|Policy>();
  const [failed,setFailed]=useState(false);
  const [retry,refresh]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]);
    setFailed(false);
    request<Preferences|Policy>(section==='images'?policyUrl:preferencesUrl,{signal})
      .then(value=>{if(!controller.signal.aborted)setData(value);})
      .catch(()=>{if(!controller.signal.aborted)setFailed(true);});
    return ()=>controller.abort();
  },[section,retry]);
  return <>
    {section==='work'&&<h2 className="mt-3 px-1">{w('工作區權限與限制')}</h2>}
    {failed?<div role="alert">{w('無法讀取 Work 資料')} <GlassButton className="chip link" onClick={()=>refresh(n=>n+1)}>{t('重試')}</GlassButton></div>
      :!data||('days' in data)!==(section==='images')?<p role="status">{t('載入中…')}</p>
      :'days' in data?<Storage policy={data}/>
      :section==='work'?<Controls initial={data}/>
      :!isolatedPreview&&data.local&&<MailSettings Confirm={Save}/>}
  </>;
}
