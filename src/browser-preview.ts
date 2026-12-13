import type { CallToolResult } from '@modelcontextprotocol/server';
import { PNG } from 'pngjs';
import { sha256 } from './documents.js';

// A conservative budget for a mixed text + image tool result, not a host protocol limit.
const inlineBytes = 160 * 1024;
type Block = CallToolResult['content'][number];
type Preview = { block: Block; metadata: Record<string, number | string> };
const previews = new WeakMap<Block, Preview>();

function resize(source: PNG, scale: number): PNG {
  const width = Math.max(1, Math.floor(source.width * scale));
  const height = Math.max(1, Math.floor(source.height * scale));
  const output = new PNG({ width, height });
  // Average each source region, weighting colours by opacity to avoid exposing transparent pixels.
  for (let y = 0; y < height; y++) {
    const top = Math.floor(y * source.height / height);
    const bottom = Math.floor((y + 1) * source.height / height);
    for (let x = 0; x < width; x++) {
      const left = Math.floor(x * source.width / width);
      const right = Math.floor((x + 1) * source.width / width);
      let r = 0, g = 0, b = 0, a = 0;
      for (let row = top; row < bottom; row++) {
        for (let col = left; col < right; col++) {
          const offset = (row * source.width + col) * 4;
          const alpha = source.data[offset + 3];
          r += source.data[offset] * alpha;
          g += source.data[offset + 1] * alpha;
          b += source.data[offset + 2] * alpha;
          a += alpha;
        }
      }
      const i = (y * width + x) * 4;
      output.data[i] = Math.round(r / (a || 1));
      output.data[i + 1] = Math.round(g / (a || 1));
      output.data[i + 2] = Math.round(b / (a || 1));
      output.data[i + 3] = Math.round(a / ((bottom - top) * (right - left)));
    }
  }
  return output;
}

function preview(block: Block, budget: number): Preview | undefined {
  if (block.type !== 'image' || block.mimeType !== 'image/png' || block.data.length <= 4 * Math.floor(budget / 3)) return;
  const cached = previews.get(block);
  if (cached && Number(cached.metadata.bytes) <= budget) return cached;
  const raw = Buffer.from(block.data, 'base64');
  if (raw.length < 33 || raw[24] !== 8 || ![2, 6].includes(raw[25]) || raw[28] !== 0) return;
  const width = raw.readUInt32BE(16), height = raw.readUInt32BE(20);
  if (!width || !height || width > 16384 || height > 16384 || width * height > 16 * 1024 * 1024) return;
  const source = PNG.sync.read(raw);
  let scale = 1;
  let image: PNG = source;
  // Try lossless recompression first. Always resize from the original to preserve small text.
  for (let attempt = 0; attempt < 5; attempt++) {
    const bytes = PNG.sync.write(image, { deflateStrategy: 0, deflateLevel: 6, filterType: 0 });
    if (bytes.length <= budget) {
      const result = {
        block: { ...block, data: bytes.toString('base64') },
        metadata: { original_width: width, original_height: height, width: image.width, height: image.height,
          bytes: bytes.length, sha256: sha256(bytes) },
      };
      previews.set(block, result);
      return result;
    }
    scale *= Math.min(0.86, Math.sqrt(budget / bytes.length) * 0.94);
    image = resize(source, scale);
  }
}

export function browserPreviews(blocks: Block[], receipt: Record<string, unknown>): Block[] {
  if (receipt.round_state !== 'completed' || !blocks.length || !Array.isArray(receipt.images) ||
      receipt.images.length !== blocks.length || blocks.some(b => b.type !== 'image')) return blocks;
  const budget = Math.floor(inlineBytes / blocks.length);
  const metadata: Record<string, number | string>[] = [];
  const result = blocks.map((block, index) => {
    try {
      const item = preview(block, budget);
      if (item) {
        metadata.push({ index, ...item.metadata });
        return item.block;
      }
    } catch { /* A preview failure must not lose the original attachment or the completion receipt. */ }
    return block;
  });
  if (metadata.length) receipt.image_previews = metadata;
  return result;
}
