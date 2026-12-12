import * as z from 'zod/v4';

const id = z.string().min(1).max(512);
const context_id = id;
const delivery = z.enum(['background', 'foreground']);
const provider = z.enum(['agent-desktop', 'cua-driver']).default('agent-desktop');
const target = {
  context_id, delivery: delivery.default('background'), provider_instance_id: id, provider,
};
const capture = z.enum(['som', 'vision', 'ax']);
const window = z.object({ window_id: id, pid: z.number().int().positive(), process_instance: id }).strict();
const control = {
  ...target, observation_id: id, operation_id: id, capture_after: capture.optional(),
};
const element = z.number().int().min(1).max(4096);
const coordinate = z.tuple([z.number().int().min(0).max(65535), z.number().int().min(0).max(65535)]);
const point = z.union([z.object({ element }).strict(), z.object({ coordinate }).strict()]);
const pointer = { element: element.optional(), coordinate: coordinate.optional() };
const exactlyOnePoint = (value: { element?: number; coordinate?: [number, number] }) =>
  (value.element === undefined) !== (value.coordinate === undefined);

const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('guide'), context_id, provider, inline: z.boolean().optional() }).strict(),
  z.object({ ...target, action: z.literal('list_apps') }).strict(),
  z.object({ ...target, action: z.literal('list_windows') }).strict(),
  z.object({ ...target, action: z.literal('wait'), seconds: z.number().min(0).max(30) }).strict(),
  z.object({ ...target, action: z.literal('capture'), target: window, mode: capture.default('som'), detail: z.enum(['compact', 'full']).default('compact') }).strict(),
  z.object({ ...control, action: z.literal('click'), ...pointer }).strict().refine(exactlyOnePoint),
  z.object({ ...control, action: z.literal('double_click'), ...pointer }).strict().refine(exactlyOnePoint),
  z.object({ ...control, action: z.literal('right_click'), ...pointer }).strict().refine(exactlyOnePoint),
  z.object({ ...control, action: z.literal('middle_click'), ...pointer }).strict().refine(exactlyOnePoint),
  z.object({ ...control, action: z.literal('drag'), from: point, to: point }).strict(),
  z.object({
    ...control, action: z.literal('scroll'), direction: z.enum(['up', 'down', 'left', 'right']),
    amount: z.number().int().min(1).max(50).default(3), ...pointer,
  }).strict().refine(exactlyOnePoint),
  z.object({ ...control, action: z.literal('type'), element, text: z.string().min(1).max(65536) }).strict(),
  z.object({ ...control, action: z.literal('set_value'), element, value: z.string().max(65536).describe('Native provider value; application display units can differ. Verify with a fresh AX capture.') }).strict(),
  z.object({ ...control, action: z.literal('key'), keys: z.string().min(1).max(128), element: element.optional() }).strict(),
  z.object({ ...control, action: z.literal('focus_app') }).strict(),
  z.object({ ...control, action: z.literal('set_window_frame'),
    x: z.number().int().min(-65535).max(65535), y: z.number().int().min(-65535).max(65535),
    width: z.number().int().min(1).max(32768), height: z.number().int().min(1).max(32768),
  }).strict(),
]);

export const desktopTool = {
  description: 'Acquire only the selected desktop provider guide (inline=true for full text); list apps/windows, wait or capture a window in som/vision/ax mode (compact elements by default, detail:full for the tree); or click/double_click/right_click/middle_click, drag, scroll, type, set_value, key, focus_app or set_window_frame on an exact window observation. set_window_frame uses desktop coordinates from capture.window_frame (visible frame), which can differ from window.bounds (outer frame). Input can modify application data or trigger external actions. Background and foreground delivery are explicit. Background AX clicks are supported by the supplemental provider; background pixel gestures are refused before dispatch. set_value uses native units; Slider postcondition reports independent native RangeValue readback separately from uncertain delivery. Requires exact provider identity, current observation and operation ID for input.',
  schema, readOnly: false, destructive: true,
};
export type DesktopRequest = z.infer<typeof schema>;
export type DesktopCaptureMode = z.infer<typeof capture>;
export type DesktopDelivery = z.infer<typeof delivery>;
export type DesktopProvider = z.infer<typeof provider>;
export type DesktopWindow = z.infer<typeof window>;
export type DesktopControlRequest = Extract<DesktopRequest, { operation_id: string }>;
