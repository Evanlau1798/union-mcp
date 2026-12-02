import * as z from 'zod/v4';
import { type DesktopWindow } from './desktop-contracts.js';
import { UnionError } from './errors.js';

const bounds = z.object({ x: z.number(), y: z.number(), width: z.number().nonnegative(), height: z.number().nonnegative() });
const nativeWindow = z.object({
  id: z.string().min(1).max(512), pid: z.number().int().positive(), process_instance: z.string().min(1).max(512),
  title: z.string(), app_name: z.string(), is_focused: z.boolean().optional(), visible: z.boolean().optional(),
  minimized: z.boolean().optional(), bounds: bounds.optional(),
});
export const nativeWindows = z.array(nativeWindow).max(2000);
export const nativeSnapshot = z.object({
  complete: z.boolean(), snapshot_id: z.string().min(1).max(512), tree: z.unknown(),
  ref_count: z.number().int().nonnegative(), window: z.object({ id: z.string() }),
});
export type NativeWindow = z.infer<typeof nativeWindow>;
export type Rect = z.infer<typeof bounds>;
export type DesktopPixels = { width: number; height: number; bounds?: Rect };

export function calibratedBounds(pixels: DesktopPixels): Rect {
  const { width, height, bounds } = pixels;
  if (!bounds || bounds.width <= 0 || bounds.height <= 0 || width <= 0 || height <= 0) {
    throw new UnionError('DESKTOP_COORDINATES_UNCONFIRMED', 'The window bounds and native pixels do not share a verified coordinate scale.');
  }
  // The pinned provider omits up to one border pixel per side, then downsamples large captures.
  if (Math.abs(width - bounds.width) <= 2 && Math.abs(height - bounds.height) <= 2) {
    return { x: bounds.x + (bounds.width - width) / 2, y: bounds.y + (bounds.height - height) / 2, width, height };
  }
  const scale = Math.min(width / bounds.width, height / bounds.height);
  if (scale >= 1 || Math.abs(width - bounds.width * scale) > 2 || Math.abs(height - bounds.height * scale) > 2) {
    throw new UnionError('DESKTOP_COORDINATES_UNCONFIRMED', 'The native capture is not a proportional window thumbnail.');
  }
  return bounds;
}
const node = z.object({
  ref_id: z.string().min(1).max(512).optional(), bounds: bounds.optional(),
  name: z.string().optional(), role: z.string().optional(), available_actions: z.array(z.string()).optional(),
  value: z.string().nullish(), enabled: z.boolean().optional(), selected: z.boolean().optional(),
  children: z.array(z.unknown()).optional(),
});
export type DesktopRef = {
  element: number; ref_id: string; name?: string; role?: string; bounds?: Rect; available_actions?: string[];
  value?: string | null; enabled?: boolean; selected?: boolean;
};

export function matchesWindow(row: NativeWindow, target: DesktopWindow): boolean {
  return row.id === target.window_id && row.pid === target.pid && row.process_instance === target.process_instance;
}

export function publicWindow(row: NativeWindow) {
  const { id, ...fields } = row;
  return { window_id: id, ...fields };
}

export function indexedElements(tree: unknown, snapshotId: string): DesktopRef[] {
  const result: DesktopRef[] = [];
  const visited = new Set<string>();
  const pending = [tree];
  let total = 0;
  while (pending.length) {
    if (++total > 4096) throw new UnionError('DESKTOP_OBSERVATION_LIMIT', 'The native accessibility tree exceeds the observation limit.');
    const value = node.safeParse(pending.pop());
    if (!value.success) throw new UnionError('DESKTOP_PROTOCOL_ERROR', 'The provider returned an invalid accessibility node.');
    const { ref_id, children, ...metadata } = value.data;
    if (ref_id) {
      if (!ref_id.startsWith('@' + snapshotId + ':') || visited.has(ref_id)) {
        throw new UnionError('DESKTOP_PROTOCOL_ERROR', 'The provider returned invalid accessibility references.');
      }
      visited.add(ref_id);
      result.push({ element: result.length + 1, ref_id, ...metadata });
    }
    if (children) pending.push(...[...children].reverse());
  }
  return result;
}
