import { type DesktopControlRequest, type DesktopDelivery, type DesktopProvider } from './desktop-contracts.js';
import { calibratedBounds, type DesktopPixels, type DesktopRef, type NativeWindow } from './desktop-observation.js';
import { UnionError } from './errors.js';

export type WindowObservation = {
  id: string; contextId: string; provider: DesktopProvider; providerId: string; delivery: DesktopDelivery; expiresAt: number;
  window: NativeWindow; refs: DesktopRef[]; nativeSnapshotId?: string;
  pixels?: DesktopPixels;
};
type Target = { element?: number; coordinate?: [number, number] };
export type DesktopCommand = { method: string; args: Record<string, unknown> };

function element(observation: WindowObservation, index: number | undefined): DesktopRef {
  const found = index === undefined ? undefined : observation.refs[index - 1];
  if (!found) throw new UnionError('DESKTOP_ELEMENT_NOT_FOUND', 'This element is outside the exact captured observation.');
  return found;
}

function localPoint(observation: WindowObservation, target: Target): [number, number] {
  const image = observation.pixels;
  if (!image || observation.provider !== 'cua-driver') {
    throw new UnionError('UNSUPPORTED_CAPABILITY', 'Pixel input requires a bound supplemental window image.');
  }
  const window = calibratedBounds(image);
  let coordinates = target.coordinate;
  if (!coordinates) {
    const entry = element(observation, target.element);
    const frame = entry.bounds;
    if (!frame) throw new UnionError('DESKTOP_COORDINATES_UNCONFIRMED', 'This observation did not identify the element frame.');
    coordinates = [
      Math.round((frame.x + frame.width / 2 - window.x) * image.width / window.width),
      Math.round((frame.y + frame.height / 2 - window.y) * image.height / window.height),
    ];
  }
  if (coordinates[0] < 0 || coordinates[0] >= image.width || coordinates[1] < 0 || coordinates[1] >= image.height) {
    throw new UnionError('DESKTOP_COORDINATES_UNCONFIRMED', 'The requested point is outside the bound window image.');
  }
  return coordinates;
}

function agentAction(request: DesktopControlRequest, observation: WindowObservation): DesktopCommand {
  const window_id = observation.window.id;
  const send = (method: string, args: Record<string, unknown>) => ({ method: 'desktop_' + method, args });
  const ref = (index: number | undefined) => element(observation, index).ref_id;
  switch (request.action) {
    case 'focus_app':
      return send('focus_window', { window_id });
    case 'key':
      if (request.element !== undefined) {
        throw new UnionError('UNSUPPORTED_CAPABILITY', 'Element-scoped key input is available from the supplemental provider.');
      }
      return send('press', { window_id, combo: request.keys });
    case 'set_value':
      return send('set_value', { ref_id: ref(request.element), value: request.value });
    case 'type':
      if (request.delivery === 'background') {
        throw new UnionError('UNSUPPORTED_CAPABILITY', 'The primary provider requires foreground typing. Select the supplemental provider for background typing.');
      }
      return send('type', { ref_id: ref(request.element), text: request.text });
    case 'click':
    case 'double_click':
    case 'right_click':
      if (request.coordinate || request.delivery === 'background') break;
      return send(request.action, { ref_id: ref(request.element) });
    case 'scroll':
      if (request.coordinate) break;
      return send('scroll', { ref_id: ref(request.element), direction: request.direction, amount: request.amount });
    case 'middle_click':
    case 'drag':
    case 'set_window_frame':
      break;
  }
  throw new UnionError('UNSUPPORTED_CAPABILITY', 'This input requires a fresh observation from the supplemental provider.');
}

export function desktopCommand(request: DesktopControlRequest, observation: WindowObservation, namespace: string): DesktopCommand {
  if (request.action === 'focus_app' && request.delivery !== 'foreground') {
    throw new UnionError('UNSUPPORTED_CAPABILITY', 'Focusing a window requires explicit foreground delivery.');
  }
  if (observation.provider === 'agent-desktop') return agentAction(request, observation);
  if (request.delivery === 'background' && (request.action === 'drag' ||
    ['click', 'double_click', 'right_click', 'middle_click'].includes(request.action) &&
      !(request.action === 'click' && request.element !== undefined))) {
    throw new UnionError('UNSUPPORTED_CAPABILITY', 'This provider cannot guarantee background pixel input. Use an AX click or explicitly authorized foreground input.');
  }
  const nativeWindowId = Number(/^w-(\d+)$/.exec(observation.window.id)?.[1]);
  if (!Number.isSafeInteger(nativeWindowId) || nativeWindowId <= 0) throw new UnionError('DESKTOP_WINDOW_CHANGED', 'The native window handle is invalid.');
  const delivery_mode = request.delivery;
  const session = namespace;
  const common = { pid: observation.window.pid, window_id: nativeWindowId, session };
  const input = { ...common, delivery_mode };
  const ref = (index: number | undefined) => ({ element_token: element(observation, index).ref_id });
  const pixel = (target: Target) => {
    const [x, y] = localPoint(observation, target);
    return { x, y };
  };
  switch (request.action) {
    case 'set_window_frame':
      return { method: 'set_window_frame', args: { ...common, x: request.x, y: request.y, width: request.width, height: request.height } };
    case 'focus_app':
      return { method: 'bring_to_front', args: common };
    case 'set_value':
      return { method: 'set_value', args: { ...input, ...ref(request.element), value: request.value } };
    case 'type':
      return { method: 'type_text', args: { ...input, ...ref(request.element), text: request.text } };
    case 'key': {
      const terms = request.keys.toLowerCase().split('+').map(term => term.trim());
      const key = terms.pop();
      if (!key || terms.some(term => !['ctrl', 'alt', 'shift', 'win'].includes(term))) {
        throw new UnionError('INVALID_ARGUMENT', 'Use one native key and supported modifier names.');
      }
      return { method: 'press_key', args: { ...input, key, modifiers: terms, ...(request.element ? ref(request.element) : {}) } };
    }
    case 'click':
    case 'double_click':
    case 'right_click':
    case 'middle_click': {
      if (request.action === 'middle_click' && request.delivery === 'background') {
        throw new UnionError('UNSUPPORTED_CAPABILITY', 'This supplemental provider can substitute a left activation for background middle-click.');
      }
      const button = request.action === 'right_click' ? 'right' : request.action === 'middle_click' ? 'middle' : 'left';
      const count = request.action === 'double_click' ? 2 : 1;
      const point = request.action === 'click' && request.element ? ref(request.element) : pixel(request);
      return { method: 'click', args: { ...input, ...point, button, count } };
    }
    case 'scroll':
      if (request.delivery === 'background') {
        throw new UnionError('UNSUPPORTED_CAPABILITY', 'The supplemental background scroll can route to global input.');
      }
      return { method: 'scroll', args: {
        ...input, ...(request.element ? ref(request.element) : pixel(request)), direction: request.direction, amount: request.amount,
      } };
    case 'drag': {
      const [from_x, from_y] = localPoint(observation, request.from);
      const [to_x, to_y] = localPoint(observation, request.to);
      return { method: 'drag', args: { ...input, from_x, from_y, to_x, to_y } };
    }
  }
}
