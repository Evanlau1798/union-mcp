import { HugeiconsIcon } from '@hugeicons/react';
import {
  Activity01Icon,
  Add01Icon,
  DashboardSquare01Icon,
  Layers01Icon,
  Logout01Icon,
  ServerStack01Icon,
  Shield01Icon,
  ShutDownIcon,
} from '@hugeicons/core-free-icons';
import { useState } from 'react';
import {
  GlassButtonGroup,
  GlassButtonGroupItem,
  GlassButtonGroupSeparator,
  GlassSlideToConfirm,
  GlassTabs,
} from '@/components/liquid-glass';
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

export type TabKey = 'overview' | 'traffic' | 'sessions' | 'channels';

type Props = {
  tab: TabKey;
  onTabChange: (tab: TabKey) => void;
  frozen: boolean;
  connected: boolean;
  onToggleFreeze: (freeze: boolean) => Promise<void>;
  onOpenAddChannel: () => void;
  onSystemShutdown: () => Promise<void>;
  onLogout: () => Promise<void>;
};

export function TopBar({
  tab,
  onTabChange,
  frozen,
  connected,
  onToggleFreeze,
  onOpenAddChannel,
  onSystemShutdown,
  onLogout,
}: Props) {
  const [confirmShutdown] = useState(() => createConfirm());

  const handleShutdownClick = async () => {
    if (await confirmShutdown()) {
      await onSystemShutdown();
    }
  };

  return (
    <header className="flex min-h-16 shrink-0 flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-black/25 px-5 py-2">
      <div className="flex shrink-0 items-center gap-2.5">
        <span
          className="flex items-center gap-2 text-sm font-semibold tracking-tight text-white"
          title={frozen ? '全域急停凍結中' : connected ? '已建立即時監控連線' : '重新同步中'}
        >
          <span
            className={`size-2 rounded-full ${
              frozen ? 'bg-rose-500' : connected ? 'bg-emerald-400' : 'bg-amber-400'
            }`}
          />
          Union MCP
        </span>
        {frozen ? (
          <span className="inline-flex items-center rounded-full border border-rose-400/40 bg-rose-500/20 px-2.5 py-0.5 text-[11px] font-medium text-rose-200">
            全域急停中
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
        ]}
      />

      <div className="flex shrink-0 items-center gap-3">
        <div className="w-48 shrink-0">
          <GlassSlideToConfirm
            key={frozen ? 'unfreeze' : 'freeze'}
            size="sm"
            icon={<HugeiconsIcon icon={Shield01Icon} />}
            fillClassName={frozen ? 'bg-emerald-600 text-white' : 'bg-rose-600 text-white'}
            pendingLabel={frozen ? '解除中' : '凍結中'}
            successLabel={frozen ? '已恢復' : '已急停'}
            errorLabel="失敗"
            resetAfter={1600}
            onConfirm={() => onToggleFreeze(!frozen)}
          >
            {frozen ? '滑動解除凍結' : '滑動全域急停'}
          </GlassSlideToConfirm>
        </div>

        <GlassButtonGroup aria-label="快速動作" size="md" material="clear">
          <GlassButtonGroupItem reveal="新增通道" onClick={onOpenAddChannel}>
            <HugeiconsIcon icon={Add01Icon} />
          </GlassButtonGroupItem>
          <GlassButtonGroupSeparator />
          <GlassButtonGroupItem reveal="維護停機" className="text-rose-300" onClick={() => void handleShutdownClick()}>
            <HugeiconsIcon icon={ShutDownIcon} />
          </GlassButtonGroupItem>
          <GlassButtonGroupItem reveal="登出" onClick={() => void onLogout()}>
            <HugeiconsIcon icon={Logout01Icon} />
          </GlassButtonGroupItem>
        </GlassButtonGroup>
      </div>

      <GlassDialog alert controller={confirmShutdown.controller}>
        <GlassDialogContent>
          <GlassDialogIcon>
            <HugeiconsIcon icon={ShutDownIcon} />
          </GlassDialogIcon>
          <GlassDialogTitle>關閉工作列圖示與 Dashboard？</GlassDialogTitle>
          <GlassDialogDescription>
            運作中的 MCP 通道不受影響；之後可點擊開始功能表「Union MCP」一鍵重開。
          </GlassDialogDescription>
          <GlassDialogFooter>
            <GlassDialogClose>取消</GlassDialogClose>
            <GlassDialogClose variant="destructive" value="confirm">確認停機</GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>
    </header>
  );
}
