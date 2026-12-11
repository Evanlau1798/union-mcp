import assert from 'node:assert/strict';

export async function runThemeMotionRegressions(page, origin = 'http://127.0.0.1:5173') {
  await page.goto(`${origin}/test/regressions.html`, { timeout: 60000 });
  await page.waitForFunction(() => Boolean(window.themeTest) && Boolean(document.querySelector('[data-glass-ready]')));
  const results = [];
  const check = async (name, work) => {
    try { await work(); results.push({ name, passed: true }); }
    catch (error) { results.push({ name, passed: false, error: String(error) }); }
  };
  const settled = () => page.waitForFunction(() => !document.querySelector('[data-sweep], [data-glass-gather], [data-theme-switching]') && !document.getElementById('theme-toggle').inert, undefined, { timeout: 8000 });
  await check('initial theme application never plays a sweep', async () => {
    assert.equal(await page.evaluate(() => Boolean(document.querySelector('[data-sweep], [data-glass-gather]'))), false);
  });
  await check('both theme directions use the library sweep and keep form contents and glass colors consistent', async () => {
    await page.fill('input[aria-label="搜尋流量"]', 'keep this input');
    for (let i = 0; i < 2; i++) {
      const next = await page.evaluate(() => document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
      await page.evaluate(() => {
        const root = document.documentElement;
        window.firstThemeFrame = new Promise(resolve => {
          const observer = new MutationObserver(() => {
            observer.disconnect();
            let frames = 0;
            const sample = () => {
              const picker = document.querySelector('[role=combobox]').dataset.glassTone;
              const canvas = document.querySelector('main button[aria-pressed=true] canvas');
              const pixel = canvas?.width && canvas.getContext('2d').getImageData(canvas.width/2, canvas.height/2, 1, 1).data;
              if ((!picker || !pixel?.[3]) && ++frames < 5) return requestAnimationFrame(sample);
              resolve({ picker, button: pixel?.[3] && (pixel[0] > 128 ? 'light' : 'dark') });
            };
            sample();
          });
          observer.observe(root, { attributeFilter: ['data-theme'] });
        });
      });
      await page.click('#theme-toggle');
      await page.waitForFunction(() => Boolean(document.querySelector('[data-glass-gather], [data-sweep-band], [data-sweep]')), undefined, { timeout: 1600 });
      await page.waitForFunction(next => document.documentElement.dataset.theme === next && window.themeTest.theme === next, next, { timeout: 6000 });
      await settled();
      const state = await page.evaluate(() => {
        const input = document.querySelector('input[aria-label="搜尋流量"]');
        const surface = input.closest('[data-glass-host]');
        // Normalize CSS Color 4 values without depending on the browser's serialization.
        const ctx = new OffscreenCanvas(1, 1).getContext('2d');
        ctx.fillStyle = getComputedStyle(input).color;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b, alpha] = ctx.getImageData(0, 0, 1, 1).data;
        return { value: input.value, tone: surface.dataset.glassTone, brightness: (r + g + b) / 3, alpha,
          theme: document.documentElement.dataset.theme, saved: localStorage.getItem('union-mcp-theme') };
      });
      assert.deepEqual(await page.evaluate(() => window.firstThemeFrame), {picker: next, button: next});
      assert.equal(state.value, 'keep this input');
      assert.equal(state.tone, next, 'search glass did not follow the page theme');
      assert.equal(state.alpha, 255);
      assert.ok(next === 'dark' ? state.brightness > 200 : state.brightness < 55, 'search text needs contrast with the glass');
      assert.equal(state.theme, next); assert.equal(state.saved, next);
    }
  });
  await settled();
  await check('rapid theme requests cannot be overwritten by an older delayed sweep callback', async () => {
    const next = await page.evaluate(() => document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
    await page.evaluate(next => { window.themeTest.set(next); window.themeTest.set(next === 'dark' ? 'light' : 'dark'); window.themeTest.set(next); }, next);
    await settled();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), next);
    assert.equal(await page.evaluate(() => window.themeTest.theme), next);
  });
  await check('reduced motion skips the sweep and immediately applies the selected theme', async () => {
    await page.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    try {
      const state = await page.evaluate(() => {
        const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
        window.themeTest.set(next);
        return { next, theme: document.documentElement.dataset.theme, sweep: Boolean(document.querySelector('[data-sweep], [data-glass-gather]')) };
      });
      assert.equal(state.theme, state.next); assert.equal(state.sweep, false);
      await settled();
    } finally { await page.cdp('Emulation.setEmulatedMedia', { features: [] }); }
  });
  await check('a browser without View Transitions still changes theme and preserves its controls', async () => {
    const state = await page.evaluate(() => {
      const original = document.startViewTransition;
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      try {
        document.startViewTransition = undefined;
        window.themeTest.set(next);
        return { next, theme: document.documentElement.dataset.theme, sweep: Boolean(document.querySelector('[data-sweep], [data-glass-gather]')) };
      } finally { document.startViewTransition = original; }
    });
    assert.equal(state.theme, state.next); assert.equal(state.sweep, false);
    await settled();
  });
  await check('an unmounted theme control cannot apply its delayed theme to a new mount', async () => {
    const original = await page.evaluate(() => {
      const original = document.documentElement.dataset.theme;
      window.themeTest.set(original === 'dark' ? 'light' : 'dark');
      window.dashboardTest.mount();
      return original;
    });
    await settled();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), original);
    assert.equal(await page.evaluate(() => window.themeTest.theme), original);
  });
  await page.evaluate(() => window.dashboardTest.mount());
  return results;
}
