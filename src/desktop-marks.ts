import { PNG } from 'pngjs';
import { calibratedBounds, type DesktopPixels, type DesktopRef, type Rect } from './desktop-observation.js';
import { UnionError } from './errors.js';

const glyphs = [
  '111101101101111', '010110010010111', '111001111100111', '111001111001111', '101101111001001',
  '111100111001111', '111100111101111', '111001001001001', '111101111101111', '111101111001111',
];
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
type DesktopImage = { type: 'image'; mimeType: 'image/png'; data: string };

export function readCalibratedDesktopImage(source: DesktopImage, pixels: DesktopPixels) {
  const { width, height } = pixels;
  const bounds = calibratedBounds(pixels);
  const input = Buffer.from(source.data, 'base64');
  if (input.length < 24 || !input.subarray(0, 8).equals(signature) || input.readUInt32BE(16) !== width ||
    input.readUInt32BE(20) !== height || width * height > 16 * 1024 * 1024 || width < 24 || height < 20) {
    throw new UnionError('DESKTOP_IMAGE_INVALID', 'The native PNG does not match the bounded observation dimensions.');
  }
  let image: PNG;
  try { image = PNG.sync.read(input); }
  catch { throw new UnionError('DESKTOP_IMAGE_INVALID', 'The native PNG could not be decoded.'); }
  let left = width, top = height, right = 0, bottom = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (image.data[(y * width + x) * 4 + 3] === 0) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + 1);
      bottom = Math.max(bottom, y + 1);
    }
  }
  // DPI virtualization can return an unscaled window surrounded by transparent pixels.
  if (left > 2 || top > 2 || width - right > 2 || height - bottom > 2) {
    throw new UnionError('DESKTOP_COORDINATES_UNCONFIRMED', 'The native screenshot contains transparent window padding.');
  }
  return { image, bounds };
}

export function drawSetOfMarks(source: DesktopImage, pixels: DesktopPixels, elements: DesktopRef[]) {
  const { width, height } = pixels;
  const { image, bounds } = readCalibratedDesktopImage(source, pixels);
  const labels: Array<Rect & { element: number }> = [];
  const paint = (x: number, y: number, w: number, h: number, color: number[]) => {
    for (let row = Math.max(0, y); row < Math.min(height, y + h); row++) {
      for (let column = Math.max(0, x); column < Math.min(width, x + w); column++) {
        const offset = (row * width + column) * 4;
        image.data.set(color, offset);
      }
    }
  };
  const ink = [17, 47, 118, 255];
  const white = [255, 255, 255, 255];
  for (const item of elements) {
    const frame = item.bounds;
    if (!frame || frame.width <= 0 || frame.height <= 0 || labels.length >= 128) continue;
    const x = Math.max(0, Math.floor((frame.x - bounds.x) * width / bounds.width));
    const y = Math.max(0, Math.floor((frame.y - bounds.y) * height / bounds.height));
    const right = Math.min(width, Math.ceil((frame.x + frame.width - bounds.x) * width / bounds.width));
    const bottom = Math.min(height, Math.ceil((frame.y + frame.height - bounds.y) * height / bounds.height));
    if (right <= x || bottom <= y) continue;
    const labelWidth = String(item.element).length * 8 + 6;
    const labelHeight = 16;
    if (labelWidth > width) continue;
    const sits = [y, bottom - labelHeight, y + labelHeight, bottom].map(top => ({
      x: Math.min(x, width - labelWidth), y: Math.max(0, Math.min(top, height - labelHeight)),
      width: labelWidth, height: labelHeight,
    }));
    const label = sits.find(p => labels.every(q =>
      p.x + p.width <= q.x || q.x + q.width <= p.x || p.y + p.height <= q.y || q.y + q.height <= p.y));
    if (!label) continue;
    labels.push({ ...label, element: item.element });
    paint(x, y, right - x, 2, ink);
    paint(x, bottom - 2, right - x, 2, ink);
    paint(x, y, 2, bottom - y, ink);
    paint(right - 2, y, 2, bottom - y, ink);
  }
  for (const label of labels) {
    paint(label.x, label.y, label.width, label.height, ink);
    const digits = String(label.element);
    for (let n = 0; n < digits.length; n++) {
      const glyph = glyphs[Number(digits[n])];
      for (let bit = 0; bit < glyph.length; bit++) {
        if (glyph[bit] === '1') paint(label.x + 3 + n * 8 + (bit % 3) * 2, label.y + 3 + Math.floor(bit / 3) * 2, 2, 2, white);
      }
    }
  }
  const rendered = PNG.sync.write(image).toString('base64');
  if (rendered.length > 12 * 1024 * 1024) throw new UnionError('LIMIT_EXCEEDED', 'The annotated image exceeds the image byte limit.');
  return { image: { ...source, data: rendered }, marked: labels.map(label => label.element) };
}
