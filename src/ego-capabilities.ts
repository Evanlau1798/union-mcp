export const egoCapabilities = String.raw`
let active = true;
let pending = 0;
const pages = new WeakMap();
const clean = value => value === undefined ? undefined : harden(JSON.parse(JSON.stringify(value)));
function guard() {
  if (!active) problem("EGO_CONTROL_UNAVAILABLE", "This round relinquished native TaskSpace control.");
}
async function safe(run) {
  guard();
  pending++;
  try { return await run(); }
  catch (source) {
    const error = new Error(String(source?.message ?? source));
    Object.defineProperty(error, "name", { value: typeof source?.name === "string" ? source.name : "Error" });
    if (typeof source?.code === "string") error.code = source.code;
    try {
      const stack = source?.stack || globalThis.getStackString?.(source);
      if (typeof stack === "string") nativeStacks.set(error, stack.slice(0, 8192));
    } catch { /* Keep the original diagnostic fields when the stack is unavailable. */ }
    throw error;
  }
  finally { pending--; }
}
const call = (receiver, method) => (...args) => safe(async () => clean(await receiver[method](...clean(args))));
const last = run => safe(async () => {
  if (pending !== 1) problem("EGO_ACTIONS_PENDING", "Settle pending Page calls before handing off or finishing.");
  active = false;
  return clean(await run());
});
async function scopedFile(value, output = false) {
  const fail = () => problem("EGO_FILE_SCOPE", "Use a regular upload file or a new download destination inside the declared context scope.");
  if (typeof value !== "string" || !value) fail();
  try {
    const file = absolutePath(value, fileScope.cwd);
    const checked = output ? path.join(directoryPath(path.dirname(file)), path.basename(file)) : canonicalPath(file);
    if (!fileScope.roots.some(root => isWithin(checked, root)) && !fileScope.files.includes(checked)) fail();
    if (!output && !(await fs.stat(checked)).isFile()) fail();
    if (output && await fs.lstat(checked).then(() => true, error => {
      if (error.code === "ENOENT") return false;
      throw error;
    })) fail();
    return checked;
  } catch { return fail(); }
}
async function scopedFiles(files) {
  if (!Array.isArray(files) || files.length > 32) problem("EGO_FILE_SCOPE", "Select an array of up to 32 in-scope upload files.");
  return Promise.all(files.map(file => scopedFile(file)));
}
function lookup(handle) {
  const page = pages.get(handle);
  if (!page) problem("EGO_SPACE_MISMATCH", "The Page handle is outside the exact TaskSpace.");
  return page;
}
function exposePage(page, untracked = false) {
  if (!page || page.spaceId !== native.spaceId) {
    problem("EGO_SPACE_MISMATCH", "The Page belongs to another native TaskSpace.");
  }
  const handle = {
    label: page.label, targetId: page.targetId, spaceId: native.spaceId, openedBy: page.openedBy,
  };
  if (!untracked) {
    const methods = [
      "url", "title", "info", "snapshot", "goto", "reload", "waitForURL", "waitForSelector", "waitForLoadState",
      "waitForTimeout", "click", "dblclick", "hover", "dragAndDrop", "fill", "selectOption", "focus", "press",
      "acceptDialog", "dismissDialog",
    ];
    for (const method of methods) if (typeof page[method] === "function") handle[method] = call(page, method);
    for (const [device, names] of [
      ["mouse",["click","move","down","up","wheel"]], ["keyboard",["down","up","press","type","insertText","paste"]],
    ]) {
      if (page[device]) handle[device] = Object.fromEntries(names.filter(method => typeof page[device][method] === "function")
        .map(method => [method, call(page[device], method)]));
    }
    handle.evaluate = (source, ...args) => safe(async () => clean(await page.evaluate(pageCode(source), ...args.map(clean))));
    handle.waitForFunction = (source, ...args) => safe(async () => clean(await page.waitForFunction(pageCode(source), ...args.map(clean))));
    handle.setInputFiles = (selector, files) => safe(async () => clean(await page.setInputFiles(String(selector), await scopedFiles(files))));
    handle.fetch = (url, options) => safe(async () => {
      const config = clean(options);
      if (config?.saveAs === undefined) return clean(await page.fetch(String(url), config));
      const saveAs = await scopedFile(config.saveAs, true);
      return clean(await page.fetch(String(url), { ...config, saveAs }));
    });
    handle.waitForFileChooser = options => safe(async () => {
      const chooser = await page.waitForFileChooser(clean(options));
      return harden({ setFiles: files => safe(async () => clean(await chooser.setFiles(await scopedFiles(files)))) });
    });
    handle.waitForEvent = (event, options) => safe(async () => {
      if (typeof event !== "string") problem("EGO_EVENT_INVALID", "Select a native Page event name.");
      const result = await page.waitForEvent(event, clean(options));
      if (event === "popup") return exposePage(result);
      if (event === "download") return harden({
        saveAs: file => safe(async () => clean(await result.saveAs(await scopedFile(file, true)))),
        url: call(result, "url"), suggestedFilename: call(result, "suggestedFilename"),
      });
      return clean(result);
    });
    handle.close = () => safe(async () => {
      const current = (await native.tabs()).find(tab => tab.label === page.label && tab.label);
      if (!current?.targetId || borrowed.includes(current.targetId) || current.openedBy !== "agent") {
        problem("EGO_BORROWED_TAB", "A borrowed Page can be retained or released by this context.");
      }
      return clean(await page.close());
    });
  }
  const sealed = harden(handle);
  pages.set(sealed, page);
  return sealed;
}
function pageCode(source) {
  if (typeof source === "string" || typeof source === "function") return source;
  problem("EGO_PAGE_CODE_INVALID", "Use a function or a string for code evaluated in the Page.");
}
const task = harden({
  spaceId: native.spaceId,
  name: native.name,
  ownership: native.ownership,
  page(label) { guard(); return exposePage(native.page(String(label))); },
  newPage: () => safe(async () => exposePage(await native.newPage())),
  pages: () => safe(async () => harden((await native.pages()).map(page => exposePage(page)))),
  tabs: () => safe(async () => harden((await native.tabs()).map(({page, label, targetId, title, url, active, openedBy}) => ({
    label, targetId, title, url, active, openedBy, page: exposePage(page, !label),
  })))),
  adopt: (handle, options) => safe(async () => exposePage(await native.adopt(lookup(handle), clean(options)))),
  release: call(native, "release"),
  handOff: () => last(() => native.handOff()),
  finish: (options = {}) => last(async () => {
    if (borrowed.some(id => typeof id !== "string" || !id)) problem("EGO_TAB_ID_UNCONFIRMED", "The existing tabs could not be safely identified.");
    const labels = new Set(clean(options).keep ?? []);
    if (borrowed.length) {
      for (const tab of await native.tabs()) {
        if (!borrowed.includes(tab.targetId)) continue;
        labels.add(tab.label ?? (await native.adopt(tab.page)).label);
      }
    }
    return native.finish({ keep: [...labels] });
  }),
});
const scope = new Compartment(harden({
  task,
  captureImage: handle => safe(() => captureNativeImage(lookup(handle))),
  console: { log: (...values) => log(...clean(values)) },
}));
`;
