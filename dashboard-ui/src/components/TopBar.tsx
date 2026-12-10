import { HugeiconsIcon } from '@hugeicons/react';
import {
  Activity01Icon,
  Add01Icon,
  Alert02Icon,
  DashboardSquare01Icon,
  Layers01Icon,
  Logout01Icon,
  Moon02Icon,
  ServerStack01Icon,
  Settings02Icon,
  Sun03Icon,
  User02Icon,
} from '@hugeicons/core-free-icons';
import { useState } from 'react';
import { GlassButton, GlassTabs } from '@/components/liquid-glass';
import {
  createConfirm,
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogIcon,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog';
import type { ThemeMode } from '@/theme';

export type TabKey = 'overview' | 'traffic' | 'sessions' | 'channels' | 'settings';

type Props = {
  tab: TabKey;
  onTabChange: (tab: TabKey) => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
  username?: string;
  frozen: boolean;
  freezeReason?: string | null;
  connected: boolean;
  onUnfreeze: () => Promise<void>;
  onOpenAddChannel: () => void;
  onLogout: () => Promise<void>;
};

export function TopBar({
  tab,
  onTabChange,
  theme,
  onToggleTheme,
  username,
  frozen,
  freezeReason,
  connected,
  onUnfreeze,
  onOpenAddChannel,
  onLogout,
}: Props) {
  const [confirmUnfreeze] = useState(() => createConfirm());
  const [unfreezing, setUnfreezing] = useState(false);

  const handleUnfreezeClick = async () => {
    if (unfreezing) return;
    if (await confirmUnfreeze()) {
      setUnfreezing(true);
      try {
        await onUnfreeze();
      } finally {
        setUnfreezing(false);
      }
    }
  };

  return (
    <div className="flex shrink-0 flex-col">
      <header className="flex min-h-16 flex-wrap items-center justify-between gap-3 border-b border-neutral-200 bg-white px-5 py-2 dark:border-white/10 dark:bg-[#11161f]">
        <div className="flex shrink-0 items-center gap-2.5">
          <span
            className="flex items-center gap-2 text-sm font-semibold tracking-tight text-neutral-900 dark:text-white"
            title={frozen ? '全域急停凍結中' : connected ? '已建立即時監控連線' : '即時串流重新連線中'}
          >
            <span
              className={`size-2 shrink-0 rounded-full ${
                frozen ? 'bg-rose-500' : connected ? 'bg-emerald-500 dark:bg-emerald-400' : 'bg-amber-500 dark:bg-amber-400'
              }`}
            />
            Union MCP
          </span>
          {!connected && !frozen ? (
            <span className="inline-flex items-center rounded-full border border-amber-500/35 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-500/15 dark:text-amber-200">
              重新連線中
            </span>
          ) : null}
        </div>

        <GlassTabs
          aria-label="主導覽"
          size="md"
          value={tab}
          onValueChange={val => onTabChange(val as TabKey)}
          options={[
            { value: 'overview', label: '總覽', icon: <HugeiconsIcon icon={DashboardSquare01Icon} /> },
            { value: 'traffic', label: '流量', icon: <HugeiconsIcon icon={Activity01Icon} /> },
            { value: 'sessions', label: '連線', icon: <HugeiconsIcon icon={Layers01Icon} /> },
            { value: 'channels', label: '通道', icon: <HugeiconsIcon icon={ServerStack01Icon} /> },
            { value: 'settings', label: '設定', icon: <HugeiconsIcon icon={Settings02Icon} /> },
          ]}
        />

        <div className="flex shrink-0 items-center gap-2">
          {username ? (
            <span
              className="hidden items-center gap-1.5 rounded-full border border-neutral-200 bg-neutral-100 px-3 py-1.5 text-xs text-neutral-700 xl:inline-flex dark:border-white/10 dark:bg-[#192130] dark:text-white/80"
              title={`目前已登入帳號：${username}`}
            >
              <HugeiconsIcon icon={User02Icon} className="size-3.5 text-neutral-500 dark:text-white/55" />
              <span className="max-w-28 truncate">{username}</span>
            </span>
          ) : null}

          <GlassButton
            size="sm"
            material="clear"
            aria-label={theme === 'dark' ? '切換為淺色模式' : '切換為深色模式'}
            title={theme === 'dark' ? '切換為淺色模式' : '切換為深色模式'}
            className="w-9 px-0!"
            icon={
              <HugeiconsIcon
                icon={theme === 'dark' ? Sun03Icon : Moon02Icon}
                className={theme === 'dark' ? 'text-amber-300' : 'text-neutral-700'}
              />
            }
            onClick={onToggleTheme}
          />

          <GlassButton
            size="sm"
            material="clear"
            icon={<HugeiconsIcon icon={Add01Icon} />}
            onClick={onOpenAddChannel}
            title="新增 MCP 通道"
          >
            新增通道
          </GlassButton>

          <GlassButton
            size="sm"
            material="clear"
            aria-label="登出"
            title="登出控制台"
            className="w-9 px-0!"
            icon={<HugeiconsIcon icon={Logout01Icon} />}
            onClick={() => void onLogout()}
          />
        </div>
      </header>

      {frozen ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 border-b border-rose-300 bg-rose-50 px-5 py-2.5 text-xs text-rose-900 dark:border-rose-500/40 dark:bg-rose-950/85 dark:text-rose-100"
        >
          <div className="flex items-center gap-2.5">
            <HugeiconsIcon icon={Alert02Icon} className="size-4 shrink-0 text-rose-600 dark:text-rose-400" />
            <span>
              <strong className="font-semibold text-rose-950 dark:text-white">全域急停已啟動</strong>
              {' — '}所有 MCP 通道目前均已阻擋新工具呼叫
              {freezeReason ? `（原因：${freezeReason}）` : ''}。
            </span>
          </div>
          <GlassButton
            size="sm"
            material="tinted"
            disabled={unfreezing}
            className="bg-emerald-600 text-white"
            onClick={() => void handleUnfreezeClick()}
          >
            {unfreezing ? '解除中...' : '解除全域急停'}
          </GlassButton>
        </div>
      ) : null}

      <GlassDialog alert controller={confirmUnfreeze.controller}>
        <GlassDialogContent>
          <GlassDialogIcon>
            <HugeiconsIcon icon={Alert02Icon} />
          </GlassDialogIcon>
          <GlassDialogTitle>解除全域急停？</GlassDialogTitle>
          <GlassDialogDescription>
            解除後，未個別熔斷的 MCP 通道將立即恢復接受新的工具呼叫。
          </GlassDialogDescription>
          <GlassDialogFooter>
            <GlassDialogClose>取消</GlassDialogClose>
            <GlassDialogClose variant="solid" value="confirm">確認解除</GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>
    </div>
  );
}
