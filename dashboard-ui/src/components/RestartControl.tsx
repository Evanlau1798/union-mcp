import { useState } from 'react';
import { useRestart } from '@/useRestart';
import { GlassButton } from './liquid-glass';
import { GlassInput } from './liquid-glass/glass-input';
import {
  GlassDialog, GlassDialogClose, GlassDialogContent, GlassDialogDescription, GlassDialogFooter, GlassDialogTitle,
} from './liquid-glass/glass-dialog';

export function RestartControl({ disabled }: { disabled: boolean }) {
  const {restart, busy, step, error, offline, elapsed, stalled, clearError} = useRestart();
  const [open, setOpen] = useState(busy);
  const [password, setPassword] = useState('');
  const labels = {
    inspect:'正在核對服務與程序', idle:'正在確認工作已結束',
    stop:'正在停止', start:'正在啟動並檢查服務', dashboard:'正在交接控制台',
    reconnect:'正在重新連線至控制台', failed:'重新啟動失敗',
  };
  const service = step?.service === 'http' ? 'HTTP' : step?.service === 'openai' ? 'OpenAI stdio' : step?.service;
  const remote = location.protocol === 'https:';
  const reconnecting = step?.stage === 'reconnect' || offline;
  const label = offline ? '連線中斷，正在重新連線' : step ? labels[step.stage] : '正在確認重啟要求';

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
        clearError();
      }}>
        <GlassDialogContent>
          <GlassDialogTitle>{busy ? '正在重新啟動 Union MCP' : '重新啟動所有線路與控制台？'}</GlassDialogTitle>
          <GlassDialogDescription>
            使用中的受管線路會短暫中斷。控制台重啟後需重新登入，區網連入也會關閉。
          </GlassDialogDescription>
          {busy ? (
            <div className="mb-2 space-y-2.5 text-sm">
              <div className="flex items-start justify-between gap-3">
                <span role="status" className="min-w-0 break-words">{label}{!offline && service ? ' · ' + service : ''}</span>
                <span className="muted shrink-0 tabular-nums">{Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}</span>
              </div>
              <progress aria-label="重新啟動進度" className="block h-2 w-full accent-blue-500"
                max={step?.total || 1} value={step?.total ? step.completed : undefined} />
              <div className="muted flex justify-between gap-3 text-xs">
                <span>{remote && reconnecting ? '請在主機重新開啟區網連入，再重新整理此頁。'
                  : offline ? '正在等候控制台回應，請勿重複操作。'
                  : stalled ? '仍在等候 Windows 服務回應。' : '已完成步驟'}</span>
                {!!step?.total && <span className="shrink-0 tabular-nums">{step.completed} / {step.total}</span>}
              </div>
            </div>
          ) : (
            <form className="space-y-4" onSubmit={event => { event.preventDefault(); void restart(password); setPassword(''); }}>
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
