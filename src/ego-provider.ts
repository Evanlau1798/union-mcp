import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { type BrowserRunRequest } from './browser-contracts.js';
import { sha256 } from './documents.js';
import { egoCapabilities } from './ego-capabilities.js';
import { UnionError } from './errors.js';
import { canonicalPath } from './native.js';
import { hashFileStreaming } from './spool.js';

const run = promisify(execFile);
const header = /^\[ego-browser:skill\] ego-browser usage guide v([0-9]+\.[0-9]+\.[0-9]+) \(windows\)\r?\n/;
const footer = /(?:^|\n)\[ego-browser:skill\] end of guide v([0-9]+\.[0-9]+\.[0-9]+)\s*$/;

export type EgoBrowserOptions = { executable: string };

export function egoIdentity(options: EgoBrowserOptions | undefined) {
  if (process.platform !== 'win32' || !options) throw new UnionError('EGO_UNCONFIGURED', 'Configure the installed Windows Ego executable in the trusted launch environment.');
  try {
    const executable = canonicalPath(options.executable);
    const file = statSync(executable, { bigint: true });
    if (!file.isFile() || path.basename(executable).toLowerCase() !== 'ego-browser.exe') throw new Error('Unexpected binary.');
    const digest = hashFileStreaming(executable);
    const after = statSync(executable, { bigint: true });
    if (after.dev !== file.dev || after.ino !== file.ino || after.size !== file.size || after.mtimeNs !== file.mtimeNs) throw new Error('Executable changed.');
    return { executable, instanceId: 'ego:' + sha256(JSON.stringify([executable, digest])).slice(0, 40) };
  } catch {
    throw new UnionError('EGO_IDENTITY_UNCONFIRMED', 'The configured Ego executable identity could not be verified.');
  }
}

export async function acquireEgoGuide(target: ReturnType<typeof egoIdentity>, maxBytes: number) {
  let streams: { stdout: Buffer; stderr: Buffer };
  try {
    streams = await run(target.executable, ['skill'], {
      cwd: path.dirname(target.executable), windowsHide: true, shell: false, encoding: 'buffer',
      timeout: 10000, maxBuffer: Math.min(maxBytes, 2 * 1024 * 1024),
    });
  } catch {
    throw new UnionError('EGO_GUIDE_UNAVAILABLE', 'The installed Ego guide could not be acquired.');
  }
  for (const body of [streams.stdout, streams.stderr]) {
    const text = body.toString('utf8');
    const declared = header.exec(text)?.[1], ending = footer.exec(text)?.[1];
    if (declared && declared === ending) return { body, version: declared, revision: sha256(body) };
  }
  throw new UnionError('EGO_GUIDE_INCOMPLETE', 'The installed Ego guide is missing its matching version or final marker.');
}

type EgoFileScope = { cwd: string; roots: string[]; files: string[] };

export function egoRoundSource(request: BrowserRunRequest, directory: string, createdByContext: boolean, fileScope: EgoFileScope, expectedName?: string, maxOutputBytes = 16 * 1024 * 1024): string {
  return `
const fs = await import("node:fs/promises");
const path = await import("node:path");
const { absolutePath, canonicalPath, directoryPath, isWithin } = await import(${JSON.stringify(new URL('./native.js', import.meta.url).href)});
const { format } = await import("node:util");
const { appendFileSync } = await import("node:fs");
let printed = 0;
const log = (...values) => {
  const bytes = Buffer.from(format(...values) + "\\n");
  // One extra byte lets the durable spool retain its existing truncation signal.
  const remaining = ${maxOutputBytes} + 1 - printed;
  if (remaining <= 0) return;
  const chunk = bytes.subarray(0, remaining);
  appendFileSync(path.join(directory, "stdout.log"), chunk);
  printed += chunk.length;
};
const diagnostic = console.error.bind(console);
const nativeStacks = new WeakMap();
const directory = ${JSON.stringify(directory)};
const fileScope = ${JSON.stringify(fileScope)};
const target = ${JSON.stringify(request.target)};
const expectedName = ${JSON.stringify(expectedName ?? null)};
const statusFile = path.join(directory, "receipt.json");
const receipt = { phase: "target", space_id: null, created_by_context: ${createdByContext}, images: [] };
async function report() {
  const temp = statusFile + ".tmp";
  await fs.writeFile(temp, JSON.stringify(receipt), "utf8");
  await fs.rename(temp, statusFile);
}
function problem(code, message) { throw Object.assign(new Error(message), { code }); }
try {
  await import(${JSON.stringify(import.meta.resolve('ses'))});
  lockdown();
  if (typeof globalThis.ego !== "object" || typeof listTaskSpaces !== "function") {
    problem("EGO_IDENTITY_UNCONFIRMED", "The installed executable did not supply its native Ego runtime.");
  }
  const spaces = await listTaskSpaces();
  let native;
  if (target.kind === "new") {
    if (spaces.some(space => space.name === target.name)) problem("EGO_SPACE_NAME_CONFLICT", "This TaskSpace name is already in use.");
    receipt.space_name = target.name;
    receipt.phase = "acquiring";
    await report();
    native = await taskSpace(target.name);
  } else {
    const entry = spaces.find(space => space.id === target.space_id);
    if (!entry) problem("EGO_SPACE_UNKNOWN", "The requested native TaskSpace does not exist.");
    if (expectedName !== null && entry.name !== expectedName) problem("EGO_SPACE_MISMATCH", "The TaskSpace name changed since its binding.");
    let enter;
    if (target.access === "claim" && entry.ownership === "user") {
      enter = () => claimTaskSpace(entry.id);
    } else if (target.access === "resume" && entry.ownership === "agentDelegatedToUser") {
      enter = () => takeOverTaskSpace(entry.id);
    } else if (target.access === "continue" && entry.ownership === "agent") {
      enter = () => taskSpace(entry.id);
    } else {
      problem("EGO_CONTROL_UNAVAILABLE", "The TaskSpace ownership does not permit the requested access.");
    }
    receipt.space_id = entry.id;
    receipt.space_name = entry.name;
    receipt.phase = "acquiring";
    await report();
    native = await enter();
  }
  if (!Number.isSafeInteger(native.spaceId) || native.spaceId <= 0 ||
      (target.kind === "existing" && native.spaceId !== target.space_id)) {
    problem("EGO_SPACE_MISMATCH", "The provider returned a different TaskSpace.");
  }
  receipt.space_id = native.spaceId;
  receipt.phase = "bound";
  receipt.native_control_owner = "agent";
  await report();
  const borrowed = receipt.created_by_context ? [] : (await native.tabs()).map(tab => tab.targetId);
  let imageCount = 0;
  async function captureNativeImage(page) {
    if (!page || page.spaceId !== native.spaceId) problem("EGO_SPACE_MISMATCH", "The page belongs to a different TaskSpace.");
    if (imageCount >= 4) problem("EGO_IMAGE_LIMIT", "This round already allocated the maximum number of images.");
    const name = "image-" + imageCount++ + ".png";
    await page.screenshot({ path: path.join(directory, name) });
    receipt.images.push(name);
    return name;
  }
  ${egoCapabilities}
  receipt.phase = "source";
  await report();
  await scope.evaluate(${JSON.stringify('(async () => {\n' + request.source + '\n})()')});
  active = false;
  if (pending) problem("EGO_ACTIONS_PENDING", "The round ended before its Page calls settled.");
  receipt.phase = "completed";
  receipt.native_control_owner = (await listTaskSpaces()).find(space => space.id === native.spaceId)?.ownership ?? null;
  await report();
} catch (error) {
  for (const key of ["code","name"]) {
    try {
      const value = error?.[key];
      if (typeof value === "string" && value.length <= 96) receipt["error_" + key] = value;
    } catch { /* Error metadata must not replace the original native binding. */ }
  }
  try { await report(); } catch {}
  const nativeStack = nativeStacks.get(error);
  if (nativeStack) diagnostic(nativeStack);
  throw error;
}
`;
}
