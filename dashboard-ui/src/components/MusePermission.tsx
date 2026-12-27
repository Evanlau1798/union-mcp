import { useLanguage } from '@/i18n';
import { label } from '@/onboarding/words';

/** Show the exact host to check. Only Muse can show the scope of its grant. */
export function MusePermission({ url, receiver = false }: { url: unknown; receiver?: boolean }) {
  useLanguage();
  if (typeof url !== 'string') return null;
  const endpoint = URL.parse(url);
  if (!endpoint || endpoint.protocol !== (receiver ? 'wss:' : 'https:') ||
    endpoint.username || endpoint.password) return null;
  return <aside className="grid min-w-0 gap-1 rounded-xl bg-(--wash) p-3 text-[13px] leading-relaxed wrap-anywhere">
    <strong className="font-medium">{label(receiver ? 'museNotifyHost' : 'museHost')} <bdi>{endpoint.hostname}</bdi></strong>
    <p>{label('museAlways')}</p>
    <p className="muted">{label('museOnce')}</p>
  </aside>;
}
