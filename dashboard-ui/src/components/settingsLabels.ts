import { w } from '@/work/words';
import { t, type Locale } from '@/i18n';
import { workEnabled } from '@/features';

const labels = {
  'zh-TW': ['功能', '關於', '慢請求門檻和圖片設定會一起儲存。'],
  'zh-CN': ['功能', '关于', '慢请求阈值和图片设置会一起保存。'],
  en: ['Features', 'About', 'The slow request threshold and image settings are saved together.'],
  ja: ['機能', '情報', '低速リクエストのしきい値と画像設定は一緒に保存されます。'],
} as const;

export function settingsLabels(locale: Locale) {
  const [features, about, saveNote] = labels[locale];
  return {
    groups: [
      { id: 'features', label: features },
      ...(workEnabled ? [{ id: 'work', label: w('工作區') }] as const : []),
      { id: 'images', label: t('圖片') },
      { id: 'about', label: about },
    ] as const,
    saveNote,
  };
}
