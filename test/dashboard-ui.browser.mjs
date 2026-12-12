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
  const mount = () => page.evaluate(() => window.dashboardTest.mount());
  const queryCount = n => page.waitForFunction(n => window.dashboardTest.requests().length >= n, n, { timeout: 6000 });
  const visible = text => page.waitForFunction(text => document.querySelector('main').textContent.includes(text), text, { timeout: 3000 });

  await check('sliding glass covers the original label and relinquishes it at rest', async () => {
    await page.evaluate(() => window.dashboardTest.mount(['fixture'], true));
    const result = await page.evaluate(async () => {
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      await frame(); await frame();
      const nav = [...document.querySelectorAll('[aria-label="主導覽"]')].find(el => el.offsetWidth);
      const canvas = nav.querySelector('canvas');
      const tabs = nav.querySelectorAll('[role=radio]');
      tabs[tabs.length - 1].click();
      for (let i = 0; i < 12 && !nav.hasAttribute('data-glass-moving'); i++) await frame();
      const label = tabs[2].lastElementChild;
      const box = label.getBoundingClientRect();
      const highlight = nav.querySelector('[data-glass-highlight]');
      // Hit-test the actual paint order, independent of Tailwind classes or specific z-index values.
      const pointer = canvas.style.pointerEvents;
      canvas.style.pointerEvents = 'auto';
      const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      canvas.style.pointerEvents = pointer;
      return { covered: top === canvas, hidden: getComputedStyle(highlight).opacity === '0' };
    });
    assert.deepEqual(result, { covered: true, hidden: true });
    await page.waitForFunction(() => [...document.querySelectorAll('[aria-label="主導覽"]')].some(nav =>
      nav.offsetWidth && nav.querySelector('[aria-checked=true]')?.textContent === '設定' &&
      getComputedStyle(nav.querySelector('[data-glass-highlight]')).opacity === '1'));
  });

  await check('dashboard reduced motion skips lens rendering on selection', async () => {
    await page.evaluate(() => window.dashboardTest.mount(['fixture'], true));
    assert.equal(await page.evaluate(async () => {
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const html = document.documentElement;
      const previous = html.dataset.reduced;
      try {
        html.dataset.reduced = 'true';
        await frame(); await frame();
        const nav = [...document.querySelectorAll('[aria-label="主導覽"]')].find(el => el.offsetWidth);
        nav.querySelector('[role=radio]').click();
        await frame(); await frame();
        return nav.hasAttribute('data-glass-moving');
      } finally {
        if (previous === undefined) delete html.dataset.reduced;
        else html.dataset.reduced = previous;
      }
    }), false);
  });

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
      assert.ok(sample.transitions === 0, `${sample.theme}: ${sample.transitions} theme transitions still running`);
      await page.waitForFunction(() => !document.querySelector('[data-theme-switching], [data-sweep], [data-glass-gather]') && !document.getElementById('theme-toggle').inert, undefined, { timeout: 8000 });
    }
    assert.ok(await page.evaluate(() => getComputedStyle(document.getElementById('theme-toggle')).transitionDuration !== '0s'), 'hover transitions must remain enabled');
  });

  await check('traffic toolbar aligns fields and leaves room between glass filters', async () => {
    await mount();
    const { heights, gaps } = await page.evaluate(() => {
      const fields = [
        document.querySelector('main [role=combobox]'),
        document.querySelector('[aria-label="搜尋流量"]').closest('[data-glass-host]'),
        document.querySelector('[aria-label="進階篩選"]'),
      ];
      const filters = [...document.querySelectorAll('main button[aria-pressed]')]
        .filter(el => ['全部', '執行中', '異常', '慢請求', '包含圖片'].includes(el.innerText.trim()))
        .map(el => el.getBoundingClientRect());
      return { heights: fields.map(el => el.offsetHeight),
        gaps: filters.slice(1).map((box, i) => box.y === filters[i].y ? box.left - filters[i].right : box.top - filters[i].bottom) };
    });
    assert.equal(gaps.length, 4);
    assert.ok(gaps.every(gap => gap >= 8), JSON.stringify(gaps));
    assert.deepEqual(heights, [40, 40, 40]);
  });

  await check('channel picker exposes full labels and supports keyboard selection and reset', async () => {
    await mount();
    const picker = 'role:combobox[name="篩選通道"]';
    await page.click(picker);
    await page.waitForSelector('[role="option"]', {timeout: 1500});
    await page.waitForFunction(() => {
      const trigger = document.querySelector('main [role=combobox]');
      const popup = document.querySelector('[data-glass-popup]');
      return popup && popup.offsetWidth === trigger.offsetWidth && !popup.hasAttribute('data-glass-off');
    }, undefined, { timeout: 1800 });
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await queryCount(1);
    assert.equal(await page.evaluate(() => window.dashboardTest.requests()[0].channelId), 'long');
    assert.ok(await page.evaluate(() => {
      const selected = document.querySelector('[role="combobox"]');
      return selected.textContent.includes('Local stdio (union-production-openai-state)') && selected.getBoundingClientRect().right <= innerWidth;
    }));
    await page.click(picker);
    await page.keyboard.press('Home');
    await page.keyboard.press('Enter');
    await visible('live-one');
    assert.ok(await page.evaluate(() => document.querySelector('[role="combobox"]').textContent.includes('全部通道')));
  });

  await check('clearing a search restores the updated live list and selection', async () => {
    await mount();
    await page.fill('input[aria-label="搜尋流量"]', 'previous');
    await queryCount(1);
    await page.evaluate(() => window.dashboardTest.resolve(0, ['previous']));
    await visible('previous');
    await page.evaluate(() => window.dashboardTest.feed(['new-live-progress']));
    await page.click('role:button[name="清除搜尋"]', {timeout: 1500});
    await visible('new-live-progress');
    assert.ok(await page.evaluate(() => !document.querySelector('main').textContent.includes('previous')), 'stale inspector');
  });

  await check('opening details keeps the inspected request during live refresh', async () => {
    await page.evaluate(() => window.dashboardTest.mount(['old-request']));
    await visible('old-request');
    await page.click('text="顯示詳細資訊"');
    await page.waitForSelector('[role=dialog]');
    await page.evaluate(() => window.dashboardTest.feed(['new-request', 'old-request']));
    await visible('new-request');
    assert.ok(await page.evaluate(() => document.querySelector('[role=dialog]')?.textContent.includes('old-request')), 'lost open details');
    await page.keyboard.press('Escape');
  });

  await check('Escape dismisses mobile details one layer at a time', async () => {
    try {
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 760, deviceScaleFactor: 1, mobile: false });
      await mount();
      await page.click('section button');
      await page.click('text="顯示詳細資訊"');
      await page.waitForSelector('[role=dialog]');
      await page.keyboard.press('Escape');
      await page.waitForSelector('[role=dialog]', { state: 'hidden' });
      assert.ok(await page.evaluate(() => document.querySelector('aside').offsetWidth > 0), 'closing dialog also left inspector');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.activeElement === document.querySelector('section button'));
    } finally {
      await page.cdp('Emulation.clearDeviceMetricsOverride');
    }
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
    assert.ok(await page.evaluate(() => document.querySelector('aside').textContent.includes('progress-after')), 'automatic preview should follow the filtered results until pinned');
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
    assert.ok(await page.evaluate(() => !document.querySelector('main').textContent.includes('stale-result')), 'stale response replaced current query');
    await page.fill('input[aria-label="搜尋流量"]', 'stale-auth');
    await queryCount(3);
    await page.fill('input[aria-label="搜尋流量"]', '');
    await page.evaluate(() => window.dashboardTest.reject(2, 401));
    await page.evaluate(() => new Promise(r => setTimeout(r, 100)));
    assert.ok(await page.evaluate(() => window.dashboardTest.unauthorized() === 0), 'obsolete 401 logged out the live view');
  });

  await check('slow queries do not overlap and transient failures retry automatically', async () => {
    await mount();
    await page.fill('input[aria-label="搜尋流量"]', 'slow');
    await queryCount(1);
    await page.evaluate(() => new Promise(r => setTimeout(r, 2400)));
    assert.ok(await page.evaluate(() => window.dashboardTest.requests().length === 1), 'slow requests overlapped');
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
    assert.ok(await page.evaluate(() => window.dashboardTest.requests().length === 1), '401 kept polling');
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
  results.push(await checkVersionPanel(page));
  return results;
}

export async function checkVersionPanel(page) {
  const name = 'settings checks on first open, reuses a fresh result and lets manual retry report failure';
  try {
    await page.evaluate(() => window.dashboardTest.versions());
    const latest = () => page.waitForFunction(() => document.body.innerText.includes('已是最新版本'), undefined, { timeout: 4000 });
    await latest();
    await page.evaluate(() => window.versionTest.show());
    await latest();
    assert.equal(await page.evaluate(() => window.versionTest.checks()), 1);
    await page.click('loc=role:button[name="檢查更新"]');
    await page.waitForFunction(() => document.body.innerText.includes('目前無法確認更新'), undefined, { timeout: 4000 });
    assert.equal(await page.evaluate(() => window.versionTest.checks()), 2);
    return { name, passed: true };
  } catch (error) { return { name, passed: false, error: String(error) }; }
}

export async function runResponsiveDashboardRegression(page) {
  const results = [];
  try {
    await page.evaluate(() => window.dashboardTest.mount(['mobile-live'], true));
    for (const width of [360, 390, 768, 1024]) {
      await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: false });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const state = await page.evaluate(() => ({
        offscreen: [...document.querySelectorAll('header button,header [role=radio]')].filter(el => {
          const box = el.getBoundingClientRect(); return box.left < 0 || box.right > innerWidth;
        }).map(el => el.getAttribute('aria-label') ?? el.textContent),
        backVisible: [...document.querySelectorAll('main button')].some(b => b.offsetWidth && b.textContent.includes('返回清單')),
        contentTop: document.querySelector('h1').getBoundingClientRect().top,
        headerBottom: document.querySelector('header').getBoundingClientRect().bottom,
      }));
      assert.equal(state.backVisible, false, 'return to list is only for mobile details');
      assert.deepEqual(state.offscreen, [], `offscreen controls at ${width}px`);
      assert.ok(state.contentTop >= state.headerBottom, `header overlaps content at ${width}px`);
      results.push({ width, passed: true });
    }
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    await page.evaluate(() => window.dashboardTest.freeze('A long maintenance reason that wraps across several lines in a narrow window.'));
    await page.waitForFunction(() => document.querySelector('h1').getBoundingClientRect().top >= document.querySelector('header').getBoundingClientRect().bottom);
    results.push({ frozenNotice: true, passed: true });
    await page.evaluate(() => window.dashboardTest.mount(Array.from({length:40},(_,i)=>'traffic-'+i),true));
    await page.waitForFunction(() => document.querySelector('main').textContent.includes('traffic-39'));
    const scroll = async top => page.evaluate(top => {
      const list = [...document.querySelectorAll('main div')].find(e=>e.scrollHeight>e.clientHeight && getComputedStyle(e).overflowY==='auto');
      list.scrollTop = top;
    }, top);
    await scroll(165);
    const navVisible = () => page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const nav = document.querySelector('nav');
      await Promise.all(nav.getAnimations().map(animation => animation.finished.catch(() => {})));
      return nav.getBoundingClientRect().bottom <= innerHeight + 1;
    });
    assert.ok(await navVisible(), 'scrolling request rows must not hide navigation');
    await page.click('loc=role:radio[name="總覽"]');
    await page.waitForSelector('main .page-scroll');
    assert.equal(await page.evaluate(() => document.querySelector('main .page-scroll').getBoundingClientRect().top - document.querySelector('main').getBoundingClientRect().top), 0);
    await scroll(165);
    await page.waitForFunction(() => document.querySelector('nav').getBoundingClientRect().top >= innerHeight,undefined,{timeout:1800});
    await scroll(100);
    await page.waitForFunction(() => document.querySelector('nav').getBoundingClientRect().bottom <= innerHeight + 1,undefined,{timeout:1800});
    assert.ok(await page.evaluate(() => {
      const style=getComputedStyle(document.querySelector('nav'));
      return style.backgroundColor==='rgba(0, 0, 0, 0)' && style.backgroundImage==='none';
    }), 'mobile navigation needs a transparent surround');
    results.push({ scrollNavigation: true, passed:true });
  } finally {
    await page.cdp('Emulation.clearDeviceMetricsOverride');
    await page.evaluate(() => window.dashboardTest.mount());
  }
  assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue('--nav-offset')), '', 'unmounted header left stale layout state');
  return results;
}
