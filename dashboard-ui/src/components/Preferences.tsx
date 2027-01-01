import { t, useLanguage, applyLanguage, languageState, type Language } from '@/i18n';
import { useState, useEffect, useRef } from 'react';
import { api } from '@/api';
import { readPreferences, display } from '@/preferences';
import type { Policy } from '@/types';
import { GlassButton, GlassInput, GlassSelect, Switch } from './liquid-glass';
import {
  GlassDialogFooter,
  GlassDialogClose,
  GlassDialog,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogTitle,
} from './liquid-glass/glass-dialog';
import { toast } from './liquid-glass/glass-toast';

export function Preferences({ initial, images, saveNote }: { initial?: Policy; images:boolean; saveNote:string }) {
  const current = useLanguage();
  const [savingLanguage, setSavingLanguage] = useState(false);
  const languageTrigger = useRef<HTMLButtonElement>(null);
  const restoreLanguageFocus = useRef(false);
  useEffect(() => {
    if (savingLanguage || !restoreLanguageFocus.current) return;
    restoreLanguageFocus.current = false;
    if (document.activeElement === document.body) languageTrigger.current?.focus({preventScroll:true});
  }, [savingLanguage, current]);
  const languages: {value: Language; label: string}[] = [
    { value: 'system', label: t('跟隨系統') },
    { value: 'en', label: 'English' },
    { value: 'zh-TW', label: '繁體中文' },
    { value: 'zh-CN', label: '简体中文' },
    { value: 'ja', label: '日本語' },
  ];
  async function chooseLanguage(value: string | null) {
    const choice = languages.find(item => item.value === value);
    if (!choice || savingLanguage || choice.value === current.language) return;
    restoreLanguageFocus.current = true;
    setSavingLanguage(true);
    try {
      const saved = await api.language(choice.value);
      if (current === languageState()) applyLanguage(saved);
    } catch {
      toast.error(t('無法儲存語言偏好'));
    } finally {
      setSavingLanguage(false);
    }
  }
  const [prefs, set] = useState(readPreferences);
  // Keep the controls in place until the server confirms the editable values and usage.
  const [verified, update] = useState<Policy>(),
    [used, usage] = useState<number>(),
    [dirty, edit] = useState(false);
  const policy = verified ?? initial;
  const [mode, confirm] = useState(''),
    [password, pass] = useState(''),
    [busy, wait] = useState(false),
    [error, report] = useState('');
  function local(values: Partial<typeof prefs>) {
    const next = { ...prefs, ...values };
    set(next);
    display(next);
    try {
      localStorage.setItem('union-display', JSON.stringify(next));
    } catch {
      toast.warning(t('無法保存瀏覽器偏好'));
    }
  }
  useEffect(() => {
    let closed = false;
    api
      .monitoring()
      .then(({ used, ...settings }) => {
        if (!closed) {
          update(settings);
          usage(used);
        }
      })
      .catch(() => report(t('無法讀取監控設定')));
    return () => {
      closed = true;
    };
  }, []);
  function patch(values: Partial<Policy>) {
    if (policy && used !== undefined) {
      update({ ...policy, ...values });
      edit(true);
    }
  }
  function dialog(action: string) {
    confirm(action);
    pass('');
    report('');
  }
  async function submit() {
    if (!policy || busy) return;
    wait(true);
    try {
      const { used, ...settings } = await api.monitoring(mode === 'clear' ? 'clear' : policy, password);
      if (mode !== 'clear') {
        update(settings);
        edit(false);
      }
      usage(used);
      toast.success(mode === 'clear' ? t('已清除圖片') : t('已儲存監控設定'));
      dialog('');
    } catch (err) {
      report(err instanceof Error ? err.message : t('無法儲存'));
      pass('');
    } finally {
      wait(false);
    }
  }
  return (
    <>
      {images ? <>
        <h2 className="px-1">{t('圖片與儲存')}</h2>
        {policy && (
          <div className="panel settings-group">
            <Switch disabled={used === undefined} label={t('收集圖片')} size="sm" labelSide="left" checked={policy.enabled} onChange={(checked) => patch({ enabled: checked })} />
            <GlassSelect
              label={t('保留時間')}
              disabled={used === undefined}
              tempo="quick"
              value={String(policy.hours)}
              options={[1, 6, 12, 24].map((n) => ({ value: String(n), label: n + t(' 小時') }))}
              onValueChange={(v) => {
                if (v) patch({ hours: Number(v) });
              }}
            />
            <GlassSelect
              label={t('容量上限')}
              disabled={used === undefined}
              tempo="quick"
              value={String(policy.capacity_mb)}
              options={[64, 128, 256, 512, 1024, 2048].map((n) => ({ value: String(n), label: n + ' MB' }))}
              onValueChange={(v) => {
                if (v) patch({ capacity_mb: Number(v) });
              }}
            />
            <div>
              <span className="muted text-xs">{t('本機加密 ·')} {used === undefined ? t('用量待確認') : t('已使用 {0} MB', (used / 1048576).toFixed(2))}</span>
              <GlassButton size="sm" material="tinted" className="chip danger" disabled={used === undefined} onClick={() => dialog('clear')}>
                {t('立即清除')}
              </GlassButton>
            </div>
          </div>
        )}
      </> : <>
        <div className="panel settings-group">
          <GlassSelect className="settings-language" label={t('語言')} value={current.language} options={languages} tempo="quick"
            disabled={savingLanguage} triggerRef={languageTrigger} onValueChange={chooseLanguage} />
          <label>
            {t('玻璃透明度')}
            <input type="range" min="0" max="100" value={prefs.glass} onChange={(e) => local({ glass: +e.target.value })} />
          </label>
          <Switch label={t('減少動態效果')} size="sm" labelSide="left" checked={prefs.reduced} onChange={(checked) => local({ reduced: checked })} />
          <Switch label={t('精簡列表')} description={t('縮小活動清單的行距，讓同一頁顯示更多請求。')}
            size="sm" labelSide="left" checked={prefs.compact} onChange={(checked) => local({ compact: checked })} />
        </div>
        <h2 className="mt-3 px-1">{t('活動與監控')}</h2>
        <div className="panel settings-group">
          <GlassSelect
            label={t('預設時間軸')}
            tempo="quick"
            value={String(prefs.minutes)}
            options={[1, 5, 15, 60].map((n) => ({ value: String(n), label: n + t(' 分鐘') }))}
            onValueChange={(v) => {
              if (v) local({ minutes: Number(v) });
            }}
          />
          <Switch label={t('展開重複輪詢')} size="sm" labelSide="left" checked={prefs.polls} onChange={(checked) => local({ polls: checked })} />
          {policy && (
            <label>
              {t('慢請求門檻（ms）')}
              <GlassInput
                size="sm"
                material="tinted"
                clearable={false}
                type="number"
                className="number-field w-28"
                disabled={used === undefined}
                min="1"
                max="3600000"
                value={String(policy.slow_ms)}
                onValueChange={(value) => patch({ slow_ms: +value })}
              />
            </label>
          )}
        </div>
      </>}
      {dirty && (
        <GlassButton size="md" material="tinted" className="chip primary self-end" onClick={() => dialog('save')}>
          {t('儲存監控設定')}
        </GlassButton>
      )}
      {dirty && <p className="muted px-1 text-xs">{saveNote}</p>}
      {!mode && error && <p role="alert">{error}</p>}
      <GlassDialog
        open={!!mode}
        onOpenChange={(open) => {
          if (!open && !busy) dialog('');
        }}
      >
        <GlassDialogContent>
          <GlassDialogTitle>{mode === 'clear' ? t('清除所有圖片？') : t('儲存監控設定？')}</GlassDialogTitle>
          <GlassDialogDescription>
            {mode === 'clear' ? t('保留流量紀錄，清除後無法再從控制台檢視這些圖片。') : t('套用至所有服務。調低保存上限會移除超出範圍的圖片。')}
          </GlassDialogDescription>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <GlassInput
              clearable={false}
              material="tinted"
              className="w-full"
              type="password"
              aria-label={t('控制台密碼')}
              autoComplete="current-password"
              required
              placeholder={t('控制台密碼')}
              value={password}
              onValueChange={pass}
            />
            {error && (
              <p role="alert" className="text-red-500">
                {error}
              </p>
            )}
            <GlassDialogFooter>
              <GlassDialogClose disabled={busy}>{t('取消')}</GlassDialogClose>
              <GlassDialogClose type="submit" variant={mode === 'clear' ? 'destructive' : 'solid'} disabled={busy || !password}>
                {mode === 'clear' ? t('確認清除') : t('確認儲存')}
              </GlassDialogClose>
            </GlassDialogFooter>
          </form>
        </GlassDialogContent>
      </GlassDialog>
    </>
  );
}
