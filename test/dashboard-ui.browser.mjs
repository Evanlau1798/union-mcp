import assert from 'node:assert/strict';

// Run with an Ego Page against the Vite regression fixture; no production data is changed.
export async function runDashboardRegressions(page, baseUrl = 'http://127.0.0.1:5173') {
  await page.goto(`${baseUrl}/test/regressions.html`, { timeout: 60000 });
  await page.waitForFunction(() => Boolean(window.dashboardTest));
  const results = [];
  const check = async (name, work) => {
    try { await work(); results.push({ name, passed: true }); }
    catch (error) { results.push({ name, passed: false, error: String(error) }); }
  };
  const expect = (ok, message) => assert.ok(ok, message);
  const mount = () => page.evaluate(() => window.dashboardTest.mount());
  const queryCount = n => page.waitForFunction(n => window.dashboardTest.requests().length >= n, n, { timeout: 6000 });
  const visible = text => page.waitForFunction(text => document.querySelector('main').textContent.includes(text), text, { timeout: 3000 });

  await check('theme colors switch together without delayed CSS transitions, in both directions', async () => {
    await mount();
    for (let i = 0; i < 2; i++) {
      const sample = await page.evaluate(async () => {
        const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
        await new Promise(resolve => {
          const observer = new MutationObserver(() => {
            if (document.documentElement.dataset.theme !== next) return;
            observer.disconnect(); requestAnimationFrame(resolve);
          });
          observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
          document.getElementById('theme-toggle').click();
        });
        return { theme: document.documentElement.dataset.theme,
          transitions: document.getAnimations().filter(a => a instanceof CSSTransition && a.playState === 'running').length };
      });
      expect(sample.transitions === 0, `${sample.theme}: ${sample.transitions} theme transitions still running`);
      await page.waitForFunction(() => !document.querySelector('[data-theme-switching], [data-sweep], [data-glass-gather]') && !document.getElementById('theme-toggle').inert, undefined, { timeout: 8000 });
    }
    expect(await page.evaluate(() => getComputedStyle(document.getElementById('theme-toggle')).transitionDuration !== '0s'), 'hover transitions must remain enabled');
  });

  await check('long channel labels stay on one line in the menu and selected trigger', async () => {
    await mount();
    await page.click('loc=role:combobox[name="篩選通道"]');
    const label = 'Local stdio (union-production-openai-state)';
    const option = await page.evaluate(label => {
      const el = [...document.querySelectorAll('[role=option]')].find(el => el.textContent === label);
      const text = el.querySelector('span') ?? el;
      return { whiteSpace: getComputedStyle(text).whiteSpace, title: text.getAttribute('title') };
    }, label);
    expect(option.whiteSpace === 'nowrap' && option.title === label, JSON.stringify(option));
    await page.click('loc=role:option[name="Local stdio (union-production-openai-state)"]');
    const trigger = await page.evaluate(() => {
      const el = document.querySelector('[role=combobox]');
      const text = el.querySelector('[title]');
      const arrow = el.querySelector('svg');
      return { title: text?.getAttribute('title'), whiteSpace: getComputedStyle(text).whiteSpace,
        contained: text.getBoundingClientRect().right <= arrow.getBoundingClientRect().left,
        clipped: getComputedStyle(text).overflow === 'hidden' };
    });
    expect(trigger.title === label && trigger.whiteSpace === 'nowrap' && trigger.contained && trigger.clipped, JSON.stringify(trigger));
  });

  await check('traffic has no refresh/history-mode controls and the live list keeps updating', async () => {
    await mount();
    expect(await page.evaluate(() => !document.querySelector('button[aria-label="查詢最新 200 筆歷史紀錄"]') && !document.querySelector('main').textContent.includes('回到即時串流')), 'obsolete history controls remain');
    await page.evaluate(() => window.dashboardTest.feed(['new-live-progress']));
    await visible('new-live-progress');
  });

  await check('filtered searches keep refreshing, including updated selected request details', async () => {
    await mount();
    await page.fill('input[aria-label="搜尋流量"]', 'progress');
    await queryCount(1);
    await page.evaluate(() => window.dashboardTest.resolve(0, ['progress-before']));
    await visible('progress-before');
    await queryCount(2);
    await page.evaluate(() => window.dashboardTest.resolve(1, ['progress-after']));
    await visible('progress-after');
    expect(await page.evaluate(() => !document.querySelector('main').textContent.includes('progress-before')), 'old selection remains after it left the filtered result');
  });

  await check('late results and unauthorized errors from an old filter cannot replace the current query', async () => {
    await mount();
    await page.fill('input[aria-label="搜尋流量"]', 'old');
    await queryCount(1);
    await page.fill('input[aria-label="搜尋流量"]', 'new');
    await queryCount(2);
    await page.evaluate(() => window.dashboardTest.resolve(1, ['new-result']));
    await visible('new-result');
    await page.evaluate(() => window.dashboardTest.resolve(0, ['stale-result']));
    await page.evaluate(() => new Promise(r => setTimeout(r, 100)));
    expect(await page.evaluate(() => !document.querySelector('main').textContent.includes('stale-result')), 'stale response replaced current query');
    await page.fill('input[aria-label="搜尋流量"]', 'stale-auth');
    await queryCount(3);
    await page.fill('input[aria-label="搜尋流量"]', '');
    await page.evaluate(() => window.dashboardTest.reject(2, 401));
    await page.evaluate(() => new Promise(r => setTimeout(r, 100)));
    expect(await page.evaluate(() => window.dashboardTest.unauthorized() === 0), 'obsolete 401 logged out the live view');
  });

  await check('slow queries do not overlap and transient failures retry automatically', async () => {
    await mount();
    await page.fill('input[aria-label="搜尋流量"]', 'slow');
    await queryCount(1);
    await page.evaluate(() => new Promise(r => setTimeout(r, 2400)));
    expect(await page.evaluate(() => window.dashboardTest.requests().length === 1), 'slow requests overlapped');
    await page.evaluate(() => window.dashboardTest.reject(0, 503));
    await queryCount(2);
    await page.evaluate(() => window.dashboardTest.resolve(1, ['recovered-result']));
    await visible('recovered-result');
  });

  await check('current-query authentication failure stops background polling', async () => {
    await mount();
    await page.fill('input[aria-label="搜尋流量"]', 'auth');
    await queryCount(1);
    await page.evaluate(() => window.dashboardTest.reject(0, 401));
    await page.waitForFunction(() => window.dashboardTest.unauthorized() === 1);
    await page.evaluate(() => new Promise(r => setTimeout(r, 2400)));
    expect(await page.evaluate(() => window.dashboardTest.requests().length === 1), '401 kept polling');
  });
  await check('a stalled HTTP request expires and the query resumes automatically', async () => {
    await mount();
    await page.evaluate(() => window.dashboardTest.honorAbort());
    await page.fill('input[aria-label="搜尋流量"]', 'stalled');
    await queryCount(1);
    await page.waitForFunction(() => window.dashboardTest.requests().length >= 2, undefined, { timeout: 14000 });
    await page.evaluate(() => window.dashboardTest.resolve(1, ['timeout-recovered']));
    await visible('timeout-recovered');
  });
  await mount();
  return results;
}

export async function runResponsiveDashboardRegression(page) {
  const results = [];
  try {
    await page.evaluate(() => window.dashboardTest.mount(['mobile-live'], true));
    for (const width of [390, 768, 1024]) {
      await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: false });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const state = await page.evaluate(() => ({
        offscreen: [...document.querySelectorAll('header button,header [role=radio]')].filter(el => {
          const box = el.getBoundingClientRect(); return box.left < 0 || box.right > innerWidth;
        }).map(el => el.getAttribute('aria-label') ?? el.textContent),
        contentTop: document.querySelector('h1').getBoundingClientRect().top,
        headerBottom: document.querySelector('header').getBoundingClientRect().bottom,
      }));
      assert.deepEqual(state.offscreen, [], `offscreen controls at ${width}px`);
      assert.ok(state.contentTop >= state.headerBottom, `header overlaps content at ${width}px`);
      results.push({ width, passed: true });
    }
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    await page.evaluate(() => window.dashboardTest.freeze('A long maintenance reason that wraps across several lines in a narrow window.'));
    await page.waitForFunction(() => document.querySelector('h1').getBoundingClientRect().top >= document.querySelector('header').getBoundingClientRect().bottom);
    results.push({ frozenNotice: true, passed: true });
  } finally {
    await page.cdp('Emulation.clearDeviceMetricsOverride');
    await page.evaluate(() => window.dashboardTest.mount());
  }
  assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue('--nav-offset')), '', 'unmounted header left stale layout state');
  return results;
}
