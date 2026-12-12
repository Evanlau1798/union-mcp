import { createHmac, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import * as z from 'zod/v4';
import { desktopGuides as guides } from './contracts.js';
import { desktopCommand, type WindowObservation } from './desktop-actions.js';
import { type DesktopCaptureMode, type DesktopControlRequest, type DesktopDelivery, type DesktopProvider, type DesktopRequest, type DesktopWindow } from './desktop-contracts.js';
import { drawSetOfMarks, readCalibratedDesktopImage } from './desktop-marks.js';
import { indexedElements, matchesWindow, nativeSnapshot, nativeWindows, publicWindow, type DesktopPixels, type DesktopRef } from './desktop-observation.js';
import { DesktopConnection, type DesktopProviderOptions, identifyDesktop, providerVersions, withPhysicalDesktop } from './desktop-provider.js';
import { rangeReader } from './desktop-range.js';
import { sha256 } from './documents.js';
import { UnionError } from './errors.js';
import { type ContextState, type HostState } from './host-state.js';
import { type OperationRecord } from './store.js';

const tool = 'computer_use.control';
const maxObservations = 512;
const observationLifetime = 120000;
const pixelSize = z.object({ width: z.number().int().positive(), height: z.number().int().positive() });
const nativeApps = z.object({ apps: z.array(z.unknown()).max(2000) });
const cuaWindows = z.object({ windows: z.array(z.object({
  window_id: z.number().int().positive(), pid: z.number().int().positive(),
  bounds: z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() }),
})) });
const cuaSnapshot = z.object({
  pid: z.number().int().positive(), window_id: z.number().int().positive(), snapshot_id: z.string(),
  tree_markdown: z.string().max(1024 * 1024), elements_complete: z.boolean(),
  screenshot_width: z.number().int().nonnegative().optional(), screenshot_height: z.number().int().nonnegative().optional(),
  elements: z.array(z.object({
    element_token: z.string().min(1).max(512), label: z.string().max(4096).nullish(), role: z.string().max(128).optional(),
    value: z.string().max(65536).nullish(), enabled: z.boolean().optional(), selected: z.boolean().optional(),
    frame: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).optional(),
  })).max(512),
});
type Binding = { contextId: string; id: string; primaryId: string; provider: DesktopProvider; namespace: string; docIds: string[] };
type DesktopRead = Extract<DesktopRequest, { action: 'capture' }> | DesktopControlRequest;

export class HostDesktop {
  private readonly bindings = new Map<string, Binding>();
  private readonly connections = new Map<string, Promise<DesktopConnection>>();
  private readonly connectionStops = new Map<string, AbortController>();
  private readonly snapshots = new Map<string, WindowObservation>();
  private readonly operationKey = randomBytes(32);
  private readonly stopping = new AbortController();
  private closing?: Promise<void>;
  private running?: Promise<void>;
  private readonly waiters = new Set<() => void>();

  private get queued(): number { return this.waiters.size + (this.running ? 1 : 0); }

  constructor(private readonly state: HostState, private readonly providers: Partial<Record<DesktopProvider, DesktopProviderOptions>>) {}

  private ready(context: ContextState, required = guides): void {
    this.state.docs.assertReady(context, this.state.docs.synchronize(context, undefined, undefined, required), required);
  }

  private recheck(contextId: string, scope: number, required: string[]): ContextState {
    const context = this.state.getContext(contextId);
    if (context.scopeRevision !== scope) throw new UnionError('SCOPE_CHANGED', 'The desktop context scope changed.');
    this.ready(context, required);
    return context;
  }

  private bindingKey(contextId: string, provider: DesktopProvider): string { return contextId + '\0' + provider; }

  private namespace(contextId: string): string {
    return 'union-' + sha256(JSON.stringify([this.state.backendInstance, contextId])).slice(0, 32);
  }

  private async connection(binding: Binding, delivery: DesktopDelivery): Promise<DesktopConnection> {
    this.assertAvailable(this.stopping.signal);
    this.state.getContext(binding.contextId);
    const identity = identifyDesktop(this.providers[binding.provider], binding.provider);
    if (identity.id !== binding.id) throw new UnionError('DESKTOP_PROVIDER_CHANGED', 'The pinned provider identity changed.');
    const key = this.bindingKey(binding.contextId, binding.provider) + '\0' + (binding.provider === 'cua-driver' ? 'direct' : delivery);
    let pending = this.connections.get(key);
    if (pending && !(await pending).isConnected() && this.connections.get(key) === pending) {
      this.connections.delete(key);
      this.connectionStops.get(key)?.abort();
      this.connectionStops.delete(key);
      for (const [id, snapshot] of this.snapshots) {
        if (snapshot.contextId === binding.contextId && snapshot.providerId === binding.id) this.snapshots.delete(id);
      }
      pending = undefined;
    }
    if (!pending) {
      this.assertAvailable(this.stopping.signal);
      const connection = new DesktopConnection(identity.executable, binding.namespace, delivery, binding.provider);
      const stop = new AbortController();
      pending = connection.open(AbortSignal.any([this.stopping.signal, stop.signal])).then(() => connection);
      this.connections.set(key, pending);
      this.connectionStops.set(key, stop);
      void pending.catch(() => {
        if (this.connections.get(key) === pending) {
          this.connections.delete(key);
          this.connectionStops.delete(key);
        }
      });
    }
    return pending;
  }

  private async acquire(context: ContextState, provider: DesktopProvider, scope: number, inline = false) {
    const key = this.bindingKey(context.id, provider);
    const { id } = identifyDesktop(this.providers[provider], provider);
    const primaryId = provider === 'agent-desktop' ? id : identifyDesktop(this.providers['agent-desktop']).id;
    const namespace = this.namespace(context.id);
    const binding = { contextId: context.id, id, primaryId, provider, namespace, docIds: [] as string[] };
    const native = await this.connection(binding, 'background');
    const source: string[] = [];
    if (provider === 'cua-driver') {
      const supplementalGuide = native.guide();
      if (!supplementalGuide?.trim() || Buffer.byteLength(supplementalGuide) > 1024 * 1024) {
        throw new UnionError('DESKTOP_GUIDE_INCOMPLETE', 'The pinned supplemental provider did not supply its installed guide.');
      }
      source.push(supplementalGuide);
    } else {
      source.push(await native.getGuide('agent-desktop'), await native.getGuide('agent-desktop-windows'));
    }
    this.assertAvailable(this.stopping.signal);
    const current = this.recheck(context.id, scope, guides);
    if (identifyDesktop(this.providers[provider], provider).id !== id) throw new UnionError('DESKTOP_PROVIDER_CHANGED', 'The installed desktop version changed while acquiring its guide.');
    const prefix = context.id + '\0';
    const related = [...this.bindings.entries()].filter(([entry]) => entry !== key && entry.startsWith(prefix));
    for (const docId of this.bindings.get(key)?.docIds ?? []) {
      if (related.every(([, item]) => !item.docIds.includes(docId))) current.dynamicDocs.delete(docId);
    }
    for (const raw of source) {
      const body = Buffer.from(raw, 'utf8');
      const docId = 'guide:desktop-installed:' + sha256(JSON.stringify([id, sha256(body)]));
      current.dynamicDocs.set(docId, { id: docId, path: identifyDesktop(this.providers[provider], provider).executable, kind: 'provider_guide', requires: guides, staticBody: body });
      binding.docIds.push(docId);
    }
    this.state.docs.synchronize(current);
    this.bindings.set(key, binding);
    return { context_id: context.id, provider, provider_instance_id: id, provider_version: providerVersions[provider], namespace, doc_ids: binding.docIds,
      ...(inline && this.state.docs.inlineDocuments(current, binding.docIds)) };
  }

  private assertAvailable(signal: AbortSignal): void {
    if (signal.aborted) throw new UnionError('DESKTOP_NOT_SENT', 'The desktop request stopped before dispatch.');
  }

  async call(request: DesktopRequest, callerSignal?: AbortSignal): Promise<Record<string, unknown>> {
    const signal = callerSignal ? AbortSignal.any([callerSignal, this.stopping.signal]) : this.stopping.signal;
    this.assertAvailable(signal);
    let context = this.state.getContext(request.context_id);
    const scope = context.scopeRevision;
    this.ready(context);
    if (this.state.beforeStart) await this.state.beforeStart();
    context = this.recheck(context.id, scope, guides);
    this.assertAvailable(signal);
    if (request.action === 'guide') return this.acquire(context, request.provider, scope, request.inline);
    const binding = this.bindings.get(this.bindingKey(context.id, request.provider));
    if (!binding || binding.id !== request.provider_instance_id) {
      throw new UnionError('DESKTOP_PROVIDER_CHANGED', 'Acquire the exact pinned desktop guide in this context.');
    }
    const required = [...guides, ...binding.docIds];
    this.ready(context, required);
    const revision = this.state.docs.requiredRevision(context, required);
    const check = () => {
      const current = this.recheck(context.id, scope, required);
      if (this.state.docs.requiredRevision(current, required) !== revision) {
        throw new UnionError('DOCUMENT_STALE', 'The prepared desktop guide changed before dispatch.');
      }
      this.assertAvailable(signal);
    };
    if (request.action === 'wait') {
      try { await delay(request.seconds * 1000, undefined, { signal }); }
      catch { throw new UnionError('DESKTOP_NOT_SENT', 'The requested wait was cancelled.'); }
      return { ...this.metadata(binding, request.delivery), waited_seconds: request.seconds };
    }
    if (request.action === 'list_windows') {
      return { ...this.metadata(binding, request.delivery), windows: (await this.windows(binding, signal)).map(publicWindow) };
    }
    if (request.action === 'list_apps') {
      const source = await this.primary(binding);
      check();
      const reply = await source.call('desktop_list_apps', {}, signal);
      const parsed = nativeApps.safeParse(reply.data);
      if (!parsed.success) throw this.protocolError();
      return { ...this.metadata(binding, request.delivery), apps: parsed.data.apps };
    }
    return this.serial(async () => {
      check();
      if (request.action === 'capture') return this.capture(binding, request, request.target, request.mode, check, signal);
      const dispatch = () => this.control(binding, context, request, check, signal);
      return request.delivery === 'foreground' ? withPhysicalDesktop(dispatch) : dispatch();
    }, signal);
  }

  private async serial<T>(run: () => Promise<T>, signal: AbortSignal): Promise<T> {
    this.assertAvailable(signal);
    if (this.queued >= 32) throw new UnionError('LIMIT_EXCEEDED', 'The bounded desktop input queue is full.');
    return new Promise<T>((resolve, reject) => {
      const cancel = () => {
        if (this.waiters.delete(start)) {
          reject(new UnionError('DESKTOP_NOT_SENT', 'The queued desktop request stopped before dispatch.'));
        }
      };
      const start = () => {
        signal.removeEventListener('abort', cancel);
        const work = Promise.resolve().then(() => {
          this.assertAvailable(signal);
          return run();
        });
        this.running = work.then(resolve, reject).then(() => {
          this.running = undefined;
          const next = this.waiters.values().next().value;
          if (next) {
            this.waiters.delete(next);
            next();
          }
        });
      };
      if (this.running) {
        this.waiters.add(start);
        signal.addEventListener('abort', cancel, { once: true });
      } else start();
    });
  }

  private metadata(binding: Binding, delivery: DesktopDelivery) {
    return { context_id: binding.contextId, namespace: binding.namespace, provider: binding.provider, provider_instance_id: binding.id, delivery };
  }

  private protocolError(): UnionError {
    return new UnionError('DESKTOP_PROTOCOL_ERROR', 'The pinned desktop provider returned an invalid native observation.');
  }

  private async primary(binding: Binding) {
    return binding.provider === 'agent-desktop' ? this.connection(binding, 'background') : this.connection({
      ...binding, provider: 'agent-desktop', id: binding.primaryId,
    }, 'background');
  }

  private async windows(binding: Binding, signal?: AbortSignal) {
    const primary = await this.primary(binding);
    const { data } = await primary.call('desktop_list_windows', {}, signal);
    const parsed = nativeWindows.safeParse(data);
    if (!parsed.success) throw this.protocolError();
    return parsed.data;
  }

  private async locate(binding: Binding, target: DesktopWindow, signal?: AbortSignal) {
    const rows = (await this.windows(binding, signal)).filter(row => matchesWindow(row, target));
    if (rows.length !== 1) throw new UnionError('DESKTOP_WINDOW_CHANGED', 'The exact desktop window and process identity could not be confirmed.');
    return rows[0];
  }

  private expireWindow(windowId: string): void {
    for (const [id, observation] of this.snapshots) {
      if (observation.window.id === windowId || this.state.now() >= observation.expiresAt) this.snapshots.delete(id);
    }
  }

  private async capture(
    binding: Binding, request: DesktopRead, target: DesktopWindow, mode: DesktopCaptureMode,
    check: () => void, signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const window = await this.locate(binding, target, signal);
    if (window.minimized && mode !== 'ax') {
      throw new UnionError('UNSUPPORTED_CAPABILITY', 'A minimized desktop window supports AX observation only.');
    }
    const native = await this.connection(binding, request.delivery);
    check();
    const result = binding.provider === 'cua-driver'
      ? await this.captureSupplemental(native, binding, window, mode, signal)
      : await this.capturePrimary(native, window.id, mode, signal);
    check();
    const after = await this.locate(binding, target, signal);
    check();
    if (JSON.stringify(after.bounds) !== JSON.stringify(window.bounds)) {
      throw new UnionError('DESKTOP_OBSERVATION_STALE', 'Window geometry changed during capture.');
    }
    this.expireWindow(window.id);
    if (this.snapshots.size >= maxObservations) throw new UnionError('LIMIT_EXCEEDED', 'The bounded desktop observation limit was reached.');
    const id = this.state.id('desktop_obs');
    const { images, refs, nativeSnapshotId, tree, complete, pixels, markedElements } = result;
    this.snapshots.set(id, {
      id, contextId: binding.contextId, provider: binding.provider, providerId: binding.id, delivery: request.delivery,
      expiresAt: this.state.now() + observationLifetime, window, refs, nativeSnapshotId, pixels,
    });
    return {
      ...this.metadata(binding, request.delivery), window: publicWindow(window), observation_id: id, mode,
      ...('frameBounds' in result ? { window_frame: result.frameBounds } : {}),
      complete, elements: refs, ...('detail' in request && request.detail === 'full' ? { tree } : {}),
      native_snapshot_id: nativeSnapshotId, ...(pixels ? { width: pixels.width, height: pixels.height, coordinate_space: 'screenshot_pixels' } : {}),
      ...(markedElements ? { marked_elements: markedElements } : {}),
      ...(images.length ? { content: images } : {}),
    };
  }

  private async capturePrimary(native: DesktopConnection, window_id: string, mode: DesktopCaptureMode, signal?: AbortSignal) {
    if (mode === 'som') throw new UnionError('UNSUPPORTED_CAPABILITY', 'Select the supplemental desktop provider for an aligned Set-of-Mark capture.');
    if (mode === 'vision') {
      const shot = await native.call('desktop_screenshot', { window_id }, signal);
      const size = pixelSize.safeParse(shot.data);
      if (!size.success || shot.images.length !== 1) throw this.protocolError();
      return { images: shot.images, refs: [], nativeSnapshotId: undefined, tree: undefined, complete: true, pixels: size.data, markedElements: undefined };
    }
    const reply = await native.call('desktop_snapshot', { window_id, include_bounds: true, max_depth: 24 }, signal);
    const snapshot = nativeSnapshot.safeParse(reply.data);
    if (!snapshot.success || snapshot.data.window.id !== window_id) throw this.protocolError();
    const { snapshot_id, tree, complete } = snapshot.data;
    return { images: [], refs: indexedElements(tree, snapshot_id), nativeSnapshotId: snapshot_id, tree, complete, pixels: undefined, markedElements: undefined };
  }

  private async captureSupplemental(native: DesktopConnection, binding: Binding, window: { id: string; pid: number }, mode: DesktopCaptureMode, signal?: AbortSignal) {
    const window_id = Number(/^w-(\d+)$/.exec(window.id)?.[1]);
    if (!Number.isSafeInteger(window_id) || window_id <= 0) throw this.protocolError();
    const pid = window.pid;
    const listed = cuaWindows.safeParse((await native.call('list_windows', { pid }, signal)).data);
    const bounds = listed.success ? listed.data.windows.find(row => row.window_id === window_id && row.pid === pid)?.bounds : undefined;
    if (!bounds) throw new UnionError('DESKTOP_WINDOW_CHANGED', 'The supplemental provider did not confirm the exact window.');
    const reply = await native.call('get_window_state', { pid, window_id, session: binding.namespace, max_elements: 512,
      max_depth: 24, tree_format: 'both', full_output: true, include_screenshot: mode !== 'ax' }, signal);
    if (Buffer.byteLength(JSON.stringify(reply.data) ?? '') > 2 * 1024 * 1024) throw this.protocolError();
    const result = cuaSnapshot.safeParse(reply.data);
    if (!result.success || result.data.pid !== pid || result.data.window_id !== window_id) throw this.protocolError();
    const snapshot = result.data;
    const refs: DesktopRef[] = mode === 'vision' ? [] : snapshot.elements.map((row, index) => ({
      element: index + 1, ref_id: row.element_token, name: row.label ?? undefined, role: row.role,
      value: row.value, enabled: row.enabled, selected: row.selected,
      bounds: row.frame && { x: row.frame.x, y: row.frame.y, width: row.frame.w, height: row.frame.h },
    }));
    let pixels: DesktopPixels | undefined = snapshot.screenshot_width && snapshot.screenshot_height
      ? { width: snapshot.screenshot_width, height: snapshot.screenshot_height, bounds } : undefined;
    if (mode !== 'ax' && (!pixels || reply.images.length !== 1)) throw this.protocolError();
    const som = mode === 'som' && pixels ? drawSetOfMarks(reply.images[0], pixels, refs) : undefined;
    if (mode === 'vision' && pixels) {
      try { readCalibratedDesktopImage(reply.images[0], pixels); }
      catch (error) {
        if (!(error instanceof UnionError) || error.code !== 'DESKTOP_COORDINATES_UNCONFIRMED') throw error;
        pixels = { width: pixels.width, height: pixels.height };
      }
    }
    return {
      images: som ? [som.image] : mode === 'ax' ? [] : reply.images, refs, markedElements: som?.marked,
      frameBounds: bounds,
      nativeSnapshotId: snapshot.snapshot_id, tree: mode === 'vision' ? undefined : snapshot.tree_markdown,
      complete: mode === 'vision' || snapshot.elements_complete, pixels: mode === 'ax' ? undefined : pixels,
    };
  }

  private async control(binding: Binding, context: ContextState, request: DesktopControlRequest, check: () => void, signal?: AbortSignal) {
    const { owner, store, backendInstance } = this.state;
    const operationId = request.operation_id;
    const hash = createHmac('sha256', this.operationKey).update(JSON.stringify(request)).digest('hex');
    const duplicate = (previous: OperationRecord) => {
      if (previous.tool !== tool || previous.payload_sha256 !== hash || previous.result?.context_id !== context.id) {
        throw new UnionError('OPERATION_CONFLICT', 'This operation ID is already bound to a different desktop action.');
      }
      return { ...this.state.formatDuplicateOperation(previous), payload_compared: true };
    };
    const previous = store.getOperation(owner, operationId);
    if (previous) return duplicate(previous);
    const view = this.snapshots.get(request.observation_id);
    if (!view || view.contextId !== context.id || view.providerId !== binding.id || request.delivery !== view.delivery ||
      this.state.now() >= view.expiresAt) {
      throw new UnionError('DESKTOP_OBSERVATION_STALE', 'Capture a new observation on this exact provider, window and delivery lane.');
    }
    const target = { window_id: view.window.id, pid: view.window.pid, process_instance: view.window.process_instance };
    const present = await this.locate(binding, target, signal);
    if (JSON.stringify(present.bounds) !== JSON.stringify(view.window.bounds)) {
      throw new UnionError('DESKTOP_OBSERVATION_STALE', 'Window geometry changed after the bound observation.');
    }
    const connection = await this.connection(binding, request.delivery);
    if (this.snapshots.get(view.id) !== view) {
      throw new UnionError('DESKTOP_OBSERVATION_STALE', 'The provider connection changed after capture.');
    }
    const action = desktopCommand(request, view, binding.namespace);
    if (!connection.has(action.method)) throw new UnionError('UNSUPPORTED_CAPABILITY', 'The pinned provider does not support this exact action.');
    const current = await this.locate(binding, target, signal);
    if (JSON.stringify(current.bounds) !== JSON.stringify(view.window.bounds) || current.minimized !== present.minimized) {
      throw new UnionError('DESKTOP_OBSERVATION_STALE', 'Window state changed before desktop input.');
    }
    if (request.delivery === 'foreground' && request.action !== 'focus_app' && (!current.is_focused || current.minimized || current.visible === false)) {
      throw new UnionError('DESKTOP_FOREGROUND_REQUIRED', 'The exact observed window must be visible and in the foreground before physical input.');
    }
    check();
    const identity = { ...this.metadata(binding, request.delivery), ...target, operation_id: operationId, action: request.action,
      observation_id: request.observation_id, automatic_retry_safe: false };
    const { existing } = store.reserveOperation({ owner, operationId, tool, payloadHash: hash, backendInstance, result: identity });
    if (existing) return duplicate(existing);
    this.expireWindow(view.window.id);
    store.updateOperation(owner, operationId, { dispatch_state: 'dispatched' });
    let actionState = 'accepted';
    let nativeResult: unknown;
    let errorCode: string | undefined;
    try {
      nativeResult = (await connection.call(action.method, action.args, signal)).data;
      if (request.action === 'focus_app') {
        const focused = await this.locate(binding, target, signal);
        if (!focused.is_focused || focused.minimized || focused.visible === false) {
          actionState = 'unknown'; errorCode = 'DESKTOP_FOCUS_UNCONFIRMED';
        }
      } else if (binding.provider === 'cua-driver') {
        const receipt = z.object({ delivery: z.object({ mode: z.string() }), route: z.string().optional(), effect: z.string().optional() }).safeParse(nativeResult);
        const geometryConfirmed = request.action === 'set_window_frame' && receipt.success &&
          receipt.data.effect === 'confirmed' && receipt.data.route === 'system_api' && receipt.data.delivery.mode === 'not_applicable';
        if (receipt.success && receipt.data.effect === 'refused') {
          actionState = 'not-sent'; errorCode = 'DESKTOP_NATIVE_REFUSED';
        } else if (!geometryConfirmed && (request.action === 'set_window_frame' || !receipt.success || receipt.data.delivery.mode !== request.delivery ||
          request.delivery === 'background' && receipt.data.route === 'global_input')) {
          actionState = 'unknown';
          errorCode = 'DESKTOP_DELIVERY_UNCONFIRMED';
        }
      }
    }
    catch (cause) {
      actionState = cause instanceof UnionError && cause.details.native_delivery === 'not_delivered' ? 'not-sent' : 'unknown';
      errorCode = cause instanceof UnionError ? cause.code : 'DESKTOP_OUTCOME_UNKNOWN';
      if (actionState === 'unknown' && request.delivery === 'foreground') await connection.close();
    }
    let postcondition;
    if (request.action === 'set_value' && binding.provider === 'cua-driver' && actionState !== 'not-sent' &&
      z.object({ route: z.literal('accessibility') }).safeParse(nativeResult).success && request.value.trim() !== '' && Number.isFinite(Number(request.value))) {
      try {
        const range = await rangeReader.read(view.window, view.refs[request.element - 1]!, signal);
        const present = await this.locate(binding, target, signal);
        if (range && JSON.stringify(present.bounds) === JSON.stringify(view.window.bounds)) {
          postcondition = { status: range.native_value === Number(request.value) ? 'satisfied' : 'mismatched',
            kind: 'native_range_value', requested: Number(request.value), ...range };
        }
      } catch { /* A failed readback cannot establish delivery or justify a retry. */ }
    }
    const result = { ...identity, action_state: actionState, native_result: nativeResult,
      ...(postcondition ? { postcondition } : {}),
      ...(request.action === 'set_value' ? { value_semantics: 'provider_native' } : {}),
      ...(errorCode ? { error_code: errorCode } : {}) };
    const dispatch_state = actionState === 'accepted' ? 'completed' : actionState === 'not-sent' ? 'failed' : 'unknown';
    store.updateOperation(owner, operationId, { dispatch_state, result });
    let after: Record<string, unknown> | undefined;
    let captureError: string | undefined;
    if (request.capture_after && (actionState === 'accepted' || postcondition?.status === 'satisfied')) {
      try { after = await this.capture(binding, request, target, request.capture_after, check, signal); }
      catch (error) { captureError = error instanceof UnionError ? error.code : 'DESKTOP_CAPTURE_FAILED'; }
    }
    const { content, ...observation } = after ?? {};
    return { ...result, dispatch_state, native_result: nativeResult, deduplicated: false, payload_compared: false,
      ...(after ? { capture_after: observation } : {}), ...(captureError ? { capture_after_error: captureError } : {}),
      ...(content ? { content } : {}),
    };
  }

  async sweep(): Promise<void> {
    const contexts = new Set([...this.bindings.keys(), ...this.connections.keys()].map(key => key.split('\0')[0]!));
    await Promise.all([...contexts].filter(id => this.state.contexts.get(id)?.state !== 'active')
      .map(id => this.closeContext(id)));
  }

  async closeContext(contextId: string): Promise<void> {
    for (const [id, snapshot] of this.snapshots) if (snapshot.contextId === contextId) this.snapshots.delete(id);
    for (const key of this.bindings.keys()) if (key.startsWith(contextId + '\0')) this.bindings.delete(key);
    const closing: Promise<unknown>[] = [];
    for (const [key, pending] of this.connections) {
      if (!key.startsWith(contextId + '\0')) continue;
      this.connections.delete(key);
      this.connectionStops.get(key)?.abort();
      this.connectionStops.delete(key);
      closing.push(pending.then(connection => connection.close(), () => {}));
    }
    await Promise.all(closing);
  }

  async closeAllContexts(): Promise<void> {
    const contexts = new Set([...this.bindings.keys(), ...this.connections.keys()].map(key => key.split('\0')[0]!));
    await Promise.all([...contexts].map(id => this.closeContext(id)));
  }

  shutdown(): Promise<void> {
    this.stopping.abort();
    this.closing ??= (this.running ?? Promise.resolve()).then(async () => {
      const pending = [...this.connections.values()];
      this.connections.clear();
      this.connectionStops.clear();
      await Promise.allSettled(pending.map(link => link.then(connection => connection.close())));
    });
    return this.closing;
  }
}
