import { useLayoutEffect, useState } from 'react';
import { api, ApiError } from '@/api';
import { useNavigation } from '@/navigation';
import { GlassButton } from './liquid-glass';
import { GlassInput } from './liquid-glass/glass-input';
import {
  GlassDialog, GlassDialogClose, GlassDialogContent, GlassDialogDescription, GlassDialogFooter, GlassDialogTitle,
} from './liquid-glass/glass-dialog';

export function RestartControl({ disabled }: { disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const { guard } = useNavigation();
  const busy = !!progress;
  const remote = location.protocol === 'https:';

  useLayoutEffect(() => {
    if (!busy) return;
    const stay = () => {};
    guard.current = stay;
    return () => { if (guard.current === stay) guard.current = null; };
  }, [busy, guard]);

  async function restart() {
    if (busy || !password) return;
    setError('');
    setPassword('');
    setProgress('正在檢查工作並重新啟動各條線路…');
    try {
      await api.systemRestart(password);
      if (remote) {
        setProgress('正在重新啟動控制台。請在主機重新開啟區網連入後，再重新整理此頁。');
        return;
      }
      setProgress('正在重新連線至控制台…');
      // The new dashboard has a fresh session store. Never replay the restart.
      const deadline = Date.now() + 90000;
      while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 1200));
        try {
          const response = await fetch('/api/auth/me', {cache:'no-store', signal:AbortSignal.timeout(4000)});
          if (response.ok && (await response.json()).authenticated === false) {
            location.reload();
            return;
          }
        } catch { /* The old listener has closed. */ }
      }
      setError('尚未連回控制台。請從工作列開啟 Union MCP，確認服務狀態。');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '連線中斷，請先確認服務狀態再重試。');
    }
    setProgress('');
  }

  return (
    <div className="flex items-center justify-between gap-3 px-5 py-3.5">
      <span className="text-sm font-medium">所有線路與控制台</span>
      <GlassButton size="sm" pull={false} material="tinted" type="button" className="chip link shrink-0"
        disabled={disabled || busy} onClick={() => setOpen(true)}>
        全部重啟
      </GlassButton>
      <GlassDialog open={open} onOpenChange={next => {
        if (busy) return;
        setOpen(next);
        setPassword('');
        setError('');
      }}>
        <GlassDialogContent>
          <GlassDialogTitle>{busy ? '正在重新啟動 Union MCP' : '重新啟動所有線路與控制台？'}</GlassDialogTitle>
          <GlassDialogDescription>
            使用中的受管線路會短暫中斷。控制台重啟後需重新登入，區網連入也會關閉。
          </GlassDialogDescription>
          {busy ? (
            <p role="status" className="mb-2 text-sm">{progress}</p>
          ) : (
            <form className="space-y-4" onSubmit={event => { event.preventDefault(); void restart(); }}>
              <label className="block text-xs">
                再次輸入控制台密碼
                <GlassInput material="tinted" className="mt-2 w-full" type="password" autoComplete="current-password"
                  value={password} onValueChange={setPassword} clearable={false} required />
              </label>
              {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
              <GlassDialogFooter>
                <GlassDialogClose>取消</GlassDialogClose>
                <GlassDialogClose type="submit" variant="solid" disabled={!password}>確認重啟</GlassDialogClose>
              </GlassDialogFooter>
            </form>
          )}
        </GlassDialogContent>
      </GlassDialog>
    </div>
  );
}
