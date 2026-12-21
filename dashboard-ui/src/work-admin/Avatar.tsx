import { useState } from 'react';

type Identity = { name: string; platform?: string | null; avatar?: string | null };

function brand(value?: string | null) {
  switch (value?.trim().toLowerCase().replace(/[\s_-]+/g, '')) {
    case 'dots': case 'chatgptdots': case 'openai': case 'chatgpt': case 'codex':
      return new URL('./openai.svg', import.meta.url).href;
    case 'grok': case 'grokbot': case 'xai':
      return new URL('./grok.svg', import.meta.url).href;
    case 'muse': case 'muse.ai':
      return new URL('./muse-color.svg', import.meta.url).href;
    case 'claude': case 'claudeduet': case 'anthropic':
      return new URL('./claude-color.svg', import.meta.url).href;
  }
}

function localImage(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 32768 &&
    /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(value);
}

export function UserAvatar() {
  return <span aria-hidden="true" className="wk-avatar wk-user-avatar size-10 shrink-0"/>;
}

export function Avatar({ agent }: { agent: Identity | undefined }) {
  const [failedCustom, setFailedCustom] = useState<string>();
  const [failedBrand, setFailedBrand] = useState<string>();
  const custom = agent?.avatar;
  const useCustom = localImage(custom) && custom !== failedCustom;
  // Pairing defaults to Dots even when a different bot name was entered.
  const src = useCustom ? custom : agent?.platform === 'Work client' ? undefined : brand(agent?.name) ?? brand(agent?.platform);
  return (
    <span aria-hidden="true" className="wk-avatar grid size-10 shrink-0 place-items-center overflow-hidden rounded-full bg-(--wash) font-semibold text-(--accent)">
      {src && src !== failedBrand
        ? <img alt="" src={src} className={useCustom ? 'size-full object-cover' : 'size-full bg-white object-contain p-[17%]'}
            onError={() => useCustom ? setFailedCustom(src) : setFailedBrand(src)} />
        : (Array.from(agent?.name?.trim() ?? '')[0]?.toUpperCase() || '?')}
    </span>
  );
}

export async function makeAvatar(file: File) {
  if (file.type !== 'image/png' && file.type !== 'image/jpeg') throw new Error('format');
  const bitmap = await createImageBitmap(file);
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    const size = Math.min(96, side);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!size || !ctx) throw new Error('canvas');
    ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
    if (file.type === 'image/png') {
      const png = canvas.toDataURL('image/png');
      if (localImage(png)) return png;
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, size, size);
    }
    const jpeg = canvas.toDataURL('image/jpeg', 0.85);
    if (!localImage(jpeg)) throw new Error('encoding');
    return jpeg;
  } finally {
    bitmap.close();
  }
}
