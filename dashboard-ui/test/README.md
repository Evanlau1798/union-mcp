# Dashboard browser regressions

These tests mount the real React components and CSS in Chromium, with a controlled
`api.requests` boundary. They do not log in or modify live dashboard data. No extra
test packages are required.

1. Run `npm.cmd --prefix dashboard-ui run dev -- --host 127.0.0.1`.
2. Follow the installed Ego Browser skill to create a dedicated TaskSpace and Page.
3. In an Ego Node script, import `runDashboardRegressions` from the absolute file URL
   of `test/dashboard-ui.browser.mjs`, then call it with the Page. Its optional
   second argument is the Vite origin (default `http://127.0.0.1:5173`).
4. Check that every returned case has `passed: true`; failures retain their assertion
   or timeout message. Finish the owned TaskSpace in a separate final script and
   stop the Vite process started for this test.

For responsive coverage, call `runResponsiveDashboardRegression(page)` from the
same module after the main regression function. It checks 390/768/1024 px layouts,
wrapped freeze notices and layout cleanup, then restores the viewport.

Coverage includes both theme directions, long channel labels, live stream updates,
filtered polling, stale results/errors, slow requests, retries, authentication
expiry and recovery from stalled HTTP requests. The fixture HTML is a Vite-only
test entry and is not included in the production bundle.
