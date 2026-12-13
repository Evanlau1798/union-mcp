import { useState, useEffect } from 'react';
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

export function Preferences({ initial }: { initial?: Policy }) {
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
      toast.warning('無法保存瀏覽器偏好');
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
      .catch(() => report('無法讀取監控設定'));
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
      toast.success(mode === 'clear' ? '已清除圖片' : '已儲存監控設定');
      dialog('');
    } catch (err) {
      report(err instanceof Error ? err.message : '無法儲存');
      pass('');
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <div className="panel settings-group">
        <label>
          玻璃透明度
          <input type="range" min="0" max="100" value={prefs.glass} onChange={(e) => local({ glass: +e.target.value })} />
        </label>
        <Switch label="減少動態效果" size="sm" labelSide="left" checked={prefs.reduced} onChange={(checked) => local({ reduced: checked })} />
        <Switch label="精簡列表" size="sm" labelSide="left" checked={prefs.compact} onChange={(checked) => local({ compact: checked })} />
      </div>
      <h2 className="mt-3 px-1">流量與監控</h2>
      <div className="panel settings-group">
        <GlassSelect
          label="預設時間軸"
          tempo="quick"
          value={String(prefs.minutes)}
          options={[1, 5, 15, 60].map((n) => ({ value: String(n), label: n + ' 分鐘' }))}
          onValueChange={(v) => {
            if (v) local({ minutes: Number(v) });
          }}
        />
        <Switch label="展開重複輪詢" size="sm" labelSide="left" checked={prefs.polls} onChange={(checked) => local({ polls: checked })} />
        {policy && (
          <label>
            慢請求門檻（ms）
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
      <h2 className="mt-3 px-1">圖片與儲存</h2>
      {policy && (
        <div className="panel settings-group">
          <Switch disabled={used === undefined} label="收集圖片" size="sm" labelSide="left" checked={policy.enabled} onChange={(checked) => patch({ enabled: checked })} />
          <GlassSelect
            label="保留時間"
            disabled={used === undefined}
            tempo="quick"
            value={String(policy.hours)}
            options={[1, 6, 12, 24].map((n) => ({ value: String(n), label: n + ' 小時' }))}
            onValueChange={(v) => {
              if (v) patch({ hours: Number(v) });
            }}
          />
          <GlassSelect
            label="容量上限"
            disabled={used === undefined}
            tempo="quick"
            value={String(policy.capacity_mb)}
            options={[64, 128, 256, 512, 1024, 2048].map((n) => ({ value: String(n), label: n + ' MB' }))}
            onValueChange={(v) => {
              if (v) patch({ capacity_mb: Number(v) });
            }}
          />
          <div>
            <span className="muted text-xs">本機加密 · {used === undefined ? '用量待確認' : `已使用 ${(used / 1048576).toFixed(2)} MB`}</span>
            <GlassButton size="sm" material="tinted" className="chip danger" disabled={used === undefined} onClick={() => dialog('clear')}>
              立即清除
            </GlassButton>
          </div>
        </div>
      )}
      {dirty && (
        <GlassButton size="md" material="tinted" className="chip primary self-end" onClick={() => dialog('save')}>
          儲存監控設定
        </GlassButton>
      )}
      {!mode && error && <p role="alert">{error}</p>}
      <GlassDialog
        open={!!mode}
        onOpenChange={(open) => {
          if (!open && !busy) dialog('');
        }}
      >
        <GlassDialogContent>
          <GlassDialogTitle>{mode === 'clear' ? '清除所有圖片？' : '儲存監控設定？'}</GlassDialogTitle>
          <GlassDialogDescription>
            {mode === 'clear' ? '保留流量紀錄，清除後無法再從控制台檢視這些圖片。' : '套用至所有服務。調低保存上限會移除超出範圍的圖片。'}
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
              aria-label="控制台密碼"
              autoComplete="current-password"
              required
              placeholder="控制台密碼"
              value={password}
              onValueChange={pass}
            />
            {error && (
              <p role="alert" className="text-red-500">
                {error}
              </p>
            )}
            <GlassDialogFooter>
              <GlassDialogClose disabled={busy}>取消</GlassDialogClose>
              <GlassDialogClose type="submit" variant={mode === 'clear' ? 'destructive' : 'solid'} disabled={busy || !password}>
                {mode === 'clear' ? '確認清除' : '確認儲存'}
              </GlassDialogClose>
            </GlassDialogFooter>
          </form>
        </GlassDialogContent>
      </GlassDialog>
    </>
  );
}
