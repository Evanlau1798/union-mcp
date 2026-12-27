import { useLanguage } from '@/i18n';
import { label } from '@/onboarding/words';

/** Show the exact host to check. Only Muse can show the scope of its grant. */
export function MusePermission({ url, receiver = false }: { url: unknown; receiver?: boolean }) {
  useLanguage();
  if (typeof url !== 'string') return null;
  const endpoint = URL.parse(url);
  if (!endpoint || endpoint.protocol !== (receiver ? 'wss:' : 'https:') ||
    endpoint.username || endpoint.password) return null;
  return <div className="grid min-w-0 gap-1 text-[13px] leading-relaxed wrap-anywhere">
    <p className="muted">{label(receiver ? 'museNotifyHost' : 'museHost')} <bdi className="font-medium text-(--ink)">{endpoint.hostname}</bdi></p>
    <details className="muse-grant">
      <summary className="cursor-pointer text-(--accent)">{label('museScope')}</summary>
      <p>{label('museAlways')}</p>
      <p className="muted mt-1">{label('museOnce')}</p>
    </details>
  </div>;
}
