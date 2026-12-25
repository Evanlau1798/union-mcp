import { HugeiconsIcon } from '@hugeicons/react';
import { RefreshIcon, ShutDownIcon } from '@hugeicons/core-free-icons';
import { t } from '@/i18n';
import { onboardingPreview } from '@/features';
import { label as onboarding } from '@/onboarding/words';
import { GlassButton, GlassCard } from './liquid-glass';

export type EndedState = 'shutdown' | 'uninstall-clean' | 'uninstall-keep';

export function SystemEndedScreen({ state, onRecheck }: { state: EndedState; onRecheck: () => void }) {
  return (
    <div className="grid h-dvh place-items-center p-6">
      <GlassCard className="flex w-full max-w-md flex-col items-center gap-4 p-7 text-center">
        <div className="flex size-11 items-center justify-center rounded-2xl bg-[#F2F2F7] text-[#1D1D1F] dark:bg-[#2C2C2E] dark:text-[#F5F5F7]">
          <HugeiconsIcon icon={ShutDownIcon} className="size-5" />
        </div>
        <div>
          <h1 className="text-base font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
            {state === 'shutdown'
              ? (onboardingPreview ? onboarding('previewStopped') : t('Dashboard 與工作列圖示已安全停機'))
              : t('已接受 Union MCP 解除安裝請求')}
          </h1>
          <p className="mt-1.5 text-xs leading-relaxed text-[#6E6E73] dark:text-[#98989D]">
            {state === 'shutdown'
              ? (onboardingPreview ? onboarding('previewOpen') : t('所有運作中的 MCP 通道未受影響。您現在可以關閉此瀏覽器分頁；日後若需重新開啟，請點選 Windows 開始功能表的「Union MCP」。'))
              : state === 'uninstall-clean'
                ? t('已開始解除安裝並要求清除設定與資料；控制台關閉後將進行本機清理，尚未確認完成。請於本機確認結果。')
                : t('已開始解除安裝並要求保留設定與資料；控制台關閉後將移除程式，尚未確認完成。請於本機確認結果。')}
          </p>
        </div>
        {state === 'shutdown' && (
          <GlassButton size="md" material="clear" icon={<HugeiconsIcon icon={RefreshIcon} />} onClick={onRecheck}>
            {t('檢查是否已重新啟動')}
          </GlassButton>
        )}
      </GlassCard>
    </div>
  );
}
