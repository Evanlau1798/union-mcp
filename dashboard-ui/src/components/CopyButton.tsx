import { useEffect, useState } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import { Copy01Icon } from '@hugeicons/core-free-icons';
import { GlassButton } from './liquid-glass';
import { toast } from './liquid-glass/glass-toast';
import { t } from '@/i18n';
import { w } from '../work-admin/labels';

type Props = {
  label: string; compact?: boolean; disabled?: boolean; autoFocus?: boolean;
  success?: string; inlineFeedback?: boolean; className?: string;
} & ({value:string; keepTogether?:string; onCopy?:never} | {value?:never; keepTogether?:never; onCopy:()=>void});

export function CopyButton({value,keepTogether,label,onCopy,compact,success,inlineFeedback,disabled,autoFocus,className=''}:Props) {
  const [failed,setFailed]=useState(false);
  const [copied, setCopied] = useState(0);
  useEffect(() => {
    setFailed(false);
    setCopied(0);
  }, [value]);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(0), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  async function copy() {
    if (onCopy) return onCopy();
    try {
      await navigator.clipboard.writeText(value);
      setFailed(false);
      // A bottom toast would cover both wizard actions on small screens.
      if (compact || inlineFeedback) setCopied(n => n + 1);
      else toast.success(success ?? w('已複製'));
    } catch {
      setFailed(true);
      setCopied(0);
    }
  }
  const display = compact || onCopy ? label : keepTogether
    ? value?.split(keepTogether).flatMap((part,i) => i ? [<span key={i} className="whitespace-nowrap">{keepTogether}</span>,part] : [part])
    : value;
  return <>
    <GlassButton size="sm" pull={false} material="tinted" type="button" autoFocus={autoFocus}
      className={`reset-command min-w-0 max-w-full rounded-2xl ${compact ? '' : 'w-full shrink font-mono'} ${className}`}
      disabled={disabled} aria-label={label} title={label} onClick={copy}>
      {copied > 0 ? <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5 shrink-0 text-emerald-700 dark:text-emerald-400">
        <path d="m2.5 8 3.3 3.5 7.7-8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
      </svg> : <HugeiconsIcon icon={Copy01Icon} className="size-3.5 shrink-0 text-[#6E6E73] dark:text-[#98989D]" />}
      <code className="min-w-0 flex-1 text-left whitespace-pre-wrap wrap-anywhere">{display}</code>
    </GlassButton>
    {(compact || inlineFeedback) && !onCopy && <span role="status" className="sr-only">{copied > 0 ? success ?? w('已複製') : ''}</span>}
    {failed && <div role="alert" className="basis-full text-xs wrap-anywhere">
      {t('無法存取剪貼簿，請手動選取複製')}
      <p className="select-all whitespace-pre-wrap">{value}</p>
    </div>}
  </>;
}
