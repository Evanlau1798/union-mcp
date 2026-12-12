import assert from 'node:assert/strict';

export async function runAuthMotionRegressions(page, origin = 'http://127.0.0.1:5173') {
  await page.goto(`${origin}/test/regressions.html`, { timeout: 60000 });
  await page.waitForFunction(() => Boolean(window.dashboardTest));
  await page.evaluate(() => window.dashboardTest.mountAuth());
  const wait = fn => page.waitForFunction(fn, undefined, { timeout: 6000 });
  const settled = () => wait(() => !document.querySelector('[data-glass-gather], [data-sweep], [data-sweep-band]'));
  const submit = '[data-login-submit]';
  try {
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 1, mobile: false });
    await wait(() => document.querySelector('.reset-command')?.offsetHeight > 0);
    await page.fill('#dash-username', 'fixture');
    await page.fill('#dash-password', 'fixture');
    await page.evaluate(() => { window.initialHeight = document.querySelector('form').offsetHeight; });
    await page.evaluate(() => {
      const button = document.querySelector('[data-login-submit]');
      button.click();
      button.click();
    });
    await wait(() => document.querySelector('[role=alert]')?.textContent.includes('fixture login failed'));
    await settled();
    await wait(() => document.querySelector('.reset-command').checkVisibility({ visibilityProperty: true }) &&
      !document.querySelector('#dash-password').readOnly &&
      document.querySelector('form').offsetHeight >= window.initialHeight);
    assert.equal(await page.evaluate(() => window.authTest.attempts), 1);
    await page.click(submit);
    await wait(() => document.querySelector('[data-login-submit]')?.ariaBusy === 'true' &&
      !document.querySelector('.reset-command').checkVisibility({ visibilityProperty: true }) &&
      document.querySelector('[data-glass-gather]'));
    await wait(() => document.querySelector('form')?.offsetHeight < window.initialHeight);
    await wait(() => Boolean(document.querySelector('main')));
    await settled();
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await wait(() => document.querySelector('button[aria-label="登出"]')?.offsetWidth > 0);
    // Simulate a transition that finishes without delivering the swap callback.
    await page.evaluate(() => {
      const start = document.startViewTransition.bind(document);
      document.startViewTransition = () => {
        window.authTest.interrupted = true;
        return start(() => {});
      };
    });
    await page.click('button[aria-label="登出"]');
    await wait(() => window.authTest.interrupted);
    await wait(() => Boolean(document.querySelector('[data-login-submit]')));
    assert.equal(await page.evaluate(() => window.authTest.logouts), 1);
    await settled();
    await page.evaluate(() => {
      document.documentElement.dataset.reduced = 'true';
      window.authTest.interrupted = false;
    });
    await page.fill('#dash-username', 'fixture');
    await page.fill('#dash-password', 'fixture');
    await page.click(submit);
    await wait(() => Boolean(document.querySelector('main')));
    await page.click('button[aria-label="登出"]');
    await wait(() => Boolean(document.querySelector('[data-login-submit]')));
    assert.deepEqual(await page.evaluate(() => window.authTest), { attempts: 3, logouts: 2, interrupted: false });
  } finally {
    await page.cdp('Emulation.clearDeviceMetricsOverride');
    await page.goto('about:blank');
  }
}
