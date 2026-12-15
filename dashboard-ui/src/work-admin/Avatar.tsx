import { useState } from 'react';

type Identity = { name: string; avatar?: string | null };

function localImage(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 32768 &&
    /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(value);
}

export function Avatar({ agent }: { agent: Identity | undefined }) {
  const [failed, setFailed] = useState<string>();
  const src = agent?.avatar;
  return (
    <span aria-hidden="true" className="wk-avatar grid size-10 shrink-0 place-items-center overflow-hidden rounded-full bg-(--wash) font-semibold text-(--accent)">
      {localImage(src) && src !== failed
        ? <img alt="" src={src} className="size-full object-cover" onError={() => setFailed(src)} />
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
