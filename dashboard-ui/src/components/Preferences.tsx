import { useState, useEffect } from 'react';
import { api } from '@/api';
import { readPreferences, display } from '@/preferences';
import type { Policy } from '@/types';
import { GlassDialog, GlassDialogContent, GlassDialogDescription, GlassDialogTitle } from './liquid-glass/glass-dialog';
import { toast } from './liquid-glass/glass-toast';

export function Preferences() {
  const [prefs, set] = useState(readPreferences);
  const [policy, update] = useState<Policy>(),
    [used, usage] = useState(0),
    [dirty, edit] = useState(false);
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
    if (policy) {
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
        <label>
          減少動態效果
          <input type="checkbox" className="switch" checked={prefs.reduced} onChange={(e) => local({ reduced: e.target.checked })} />
        </label>
        <label>
          精簡列表
          <input type="checkbox" className="switch" checked={prefs.compact} onChange={(e) => local({ compact: e.target.checked })} />
        </label>
      </div>
      <h2 className="mt-3 px-1">流量與監控</h2>
      <div className="panel settings-group">
        <label>
          預設時間軸
          <select className="field" value={prefs.minutes} onChange={(e) => local({ minutes: +e.target.value })}>
            {[1, 5, 15, 60].map((m) => (
              <option key={m} value={m}>
                {m} 分鐘
              </option>
            ))}
          </select>
        </label>
        <label>
          展開重複輪詢
          <input type="checkbox" className="switch" checked={prefs.polls} onChange={(e) => local({ polls: e.target.checked })} />
        </label>
        {policy && (
          <label>
            慢請求門檻（ms）
            <input
              type="number"
              className="field w-28"
              min="1"
              max="3600000"
              value={policy.slow_ms}
              onChange={(e) => patch({ slow_ms: +e.target.value })}
            />
          </label>
        )}
      </div>
      <h2 className="mt-3 px-1">圖片與儲存</h2>
      {policy && (
        <div className="panel settings-group">
          <label>
            收集圖片
            <input type="checkbox" className="switch" checked={policy.enabled} onChange={(e) => patch({ enabled: e.target.checked })} />
          </label>
          <label>
            保留時間
            <select className="field" value={policy.hours} onChange={(e) => patch({ hours: +e.target.value })}>
              {[1, 6, 12, 24].map((h) => (
                <option key={h} value={h}>
                  {h} 小時
                </option>
              ))}
            </select>
          </label>
          <label>
            容量上限
            <select className="field" value={policy.capacity_mb} onChange={(e) => patch({ capacity_mb: +e.target.value })}>
              {[64, 128, 256, 512, 1024, 2048].map((m) => (
                <option key={m} value={m}>
                  {m} MB
                </option>
              ))}
            </select>
          </label>
          <div>
            <span className="muted text-xs">本機加密 · 已使用 {(used / 1048576).toFixed(2)} MB</span>
            <button className="link" onClick={() => dialog('clear')}>
              立即清除
            </button>
          </div>
        </div>
      )}
      {dirty && (
        <button className="chip primary self-end" onClick={() => dialog('save')}>
          儲存監控設定
        </button>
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
            <input
              className="field w-full"
              type="password"
              aria-label="控制台密碼"
              autoComplete="current-password"
              required
              placeholder="控制台密碼"
              value={password}
              onChange={(e) => pass(e.target.value)}
            />
            {error && (
              <p role="alert" className="text-red-500">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" disabled={busy} className="chip" onClick={() => dialog('')}>
                取消
              </button>
              <button className="chip primary" disabled={busy || !password}>
                {mode === 'clear' ? '確認清除' : '確認儲存'}
              </button>
            </div>
          </form>
        </GlassDialogContent>
      </GlassDialog>
    </>
  );
}
