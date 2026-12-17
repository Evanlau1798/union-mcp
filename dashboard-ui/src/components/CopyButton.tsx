import { useState } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import { Copy01Icon } from '@hugeicons/core-free-icons';
import { GlassButton } from './liquid-glass';
import { toast } from './liquid-glass/glass-toast';
import { t } from '@/i18n';
import { w } from '../work-admin/labels';

type Props = {
  label: string; compact?: boolean; disabled?: boolean; autoFocus?: boolean;
  success?: string; className?: string;
} & ({value:string; onCopy?:never} | {value?:never; onCopy:()=>void});

export function CopyButton({value,label,onCopy,compact,success,disabled,autoFocus,className=''}:Props) {
  const [failed,setFailed]=useState(false);
  async function copy() {
    if (onCopy) return onCopy();
    try {
      await navigator.clipboard.writeText(value);
      setFailed(false);
      toast.success(success ?? w('已複製'));
    } catch {
      setFailed(true);
      toast.error(t('無法存取剪貼簿，請手動選取複製'));
    }
  }
  return <>
    <GlassButton size="sm" pull={false} material="tinted" type="button" autoFocus={autoFocus}
      className={`reset-command min-w-0 rounded-2xl ${compact ? '' : 'w-full font-mono'} ${className}`}
      disabled={disabled} aria-label={label} title={label} onClick={copy}>
      <HugeiconsIcon icon={Copy01Icon} className="size-3.5 shrink-0 text-[#6E6E73] dark:text-[#98989D]" />
      <code className="min-w-0 flex-1 text-left whitespace-pre-wrap wrap-anywhere">{compact || onCopy ? label : value}</code>
    </GlassButton>
    {failed && <div role="alert" className="basis-full text-xs wrap-anywhere">
      {t('無法存取剪貼簿，請手動選取複製')}
      <p className="select-all whitespace-pre-wrap">{value}</p>
    </div>}
  </>;
}
