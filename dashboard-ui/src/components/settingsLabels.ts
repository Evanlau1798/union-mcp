import { Briefcase01Icon, Image01Icon, InformationCircleIcon, Settings02Icon } from '@hugeicons/core-free-icons';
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
      { id: 'features', label: features, icon: Settings02Icon },
      ...(workEnabled ? [{ id: 'work', label: 'Work', icon: Briefcase01Icon }] as const : []),
      { id: 'images', label: t('圖片'), icon: Image01Icon },
      { id: 'about', label: about, icon: InformationCircleIcon },
    ] as const,
    saveNote,
  };
}
