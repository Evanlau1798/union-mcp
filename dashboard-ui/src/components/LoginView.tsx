import { HugeiconsIcon } from '@hugeicons/react';
import { Copy01Icon, LockPasswordIcon, Shield01Icon, User02Icon } from '@hugeicons/core-free-icons';
import { useState } from 'react';
import { api, ApiError } from '@/api';
import { GlassActionButton, GlassBadge, GlassButton, GlassCard } from '@/components/liquid-glass';
import { GlassInput } from '@/components/liquid-glass/glass-input';
import { toast } from '@/components/liquid-glass/glass-toast';
import type { AuthState } from '@/types';

const BLUE_SWEEP = ['#0b3fb8', '#0a6cff', '#5aa9ff', '#d6e9ff'];

type Props = {
  auth: AuthState;
  onAuthenticated: (username: string) => void;
};

export function LoginView({ auth, onAuthenticated }: Props) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);

  const handleLogin = async () => {
    setError(null);
    if (!username.trim() || !password) {
      setError('請輸入帳號與密碼');
      throw new Error('Missing credentials');
    }
    try {
      const res = await api.login(username.trim(), password);
      setPassword('');
      return res;
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '登入失敗';
      setError(msg);
      throw err;
    }
  };

  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText('node dist/dashboard.js init-auth');
      toast.success('已複製指令');
    } catch {
      toast.error('複製失敗');
    }
  };

  return (
    <div className="relative grid h-dvh place-items-center p-6">
      <GlassCard className="flex w-full max-w-sm flex-col gap-5 p-7">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <HugeiconsIcon icon={Shield01Icon} className="size-5 text-[#0A84FF]" />
            <span className="text-lg font-semibold tracking-tight text-white">Union MCP</span>
          </div>
          <GlassBadge>{auth.configured ? 'LOCAL' : 'INIT'}</GlassBadge>
        </div>

        {!auth.configured ? (
          <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between gap-2 rounded-2xl border border-white/10 bg-black/35 px-4 py-3 font-mono text-xs text-sky-200">
              <span className="truncate">node dist/dashboard.js init-auth</span>
              <GlassButton
                size="sm"
                aria-label="複製初始化指令"
                className="w-8 shrink-0 !px-0"
                icon={<HugeiconsIcon icon={Copy01Icon} />}
                onClick={() => void copyCommand()}
              />
            </div>
            <GlassButton
              size="md"
              material="tinted"
              className="w-full bg-white/12 text-white"
              onClick={() => window.location.reload()}
            >
              重新檢查
            </GlassButton>
          </div>
        ) : (
          <form
            className="flex flex-col gap-4"
            onSubmit={event => {
              event.preventDefault();
            }}
          >
            <GlassInput
              size="lg"
              name="username"
              autoComplete="username"
              placeholder="帳號"
              aria-label="帳號"
              value={username}
              onValueChange={val => {
                setUsername(val);
                if (error) { setError(null); setResetKey(n => n + 1); }
              }}
              start={<HugeiconsIcon icon={User02Icon} />}
              className="w-full"
            />
            <GlassInput
              size="lg"
              name="password"
              type="password"
              autoComplete="current-password"
              placeholder="密碼"
              aria-label="密碼"
              value={password}
              onValueChange={val => {
                setPassword(val);
                if (error) { setError(null); setResetKey(n => n + 1); }
              }}
              start={<HugeiconsIcon icon={LockPasswordIcon} />}
              className="w-full"
            />

            {error ? (
              <div className="rounded-xl border border-rose-500/35 bg-rose-500/15 px-3.5 py-2 text-xs font-medium text-rose-200">
                {error}
              </div>
            ) : null}

            <GlassActionButton
              resetKey={resetKey}
              size="lg"
              material="tinted"
              className="w-full bg-[#0A84FF] text-white"
              pendingLabel="驗證中"
              successLabel="已登入"
              errorLabel="重試"
              onAction={async () => {
                const res = await handleLogin();
                return res;
              }}
              sweep={{
                from: 'center',
                colors: BLUE_SWEEP,
                change: () => onAuthenticated(username.trim()),
              }}
            >
              登入
            </GlassActionButton>
          </form>
        )}
      </GlassCard>
    </div>
  );
}
