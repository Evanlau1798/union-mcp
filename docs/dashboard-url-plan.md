# Keeping the official dashboard URL

Status — proposal only. The current `/dashboard/` page still checks discovery and redirects to the loopback dashboard. No change to the installed service, DNS, TLS, or login policy is required for this release.

## Goal and boundaries

Keep `https://union-mcp.evanlau1798.com/dashboard/` in the address bar during routine monitoring. Keep passwords, sessions, channel data, screenshots and traffic on the PC. A first visit, sensitive action or recovery may require a clearly identified local window.

The existing dashboard rejects framing in `src/dashboard-http.ts` and its login cookie is `HttpOnly; SameSite=Strict` in `src/dashboard-auth.ts`. A cross-site frame cannot reuse that login reliably. Changing browser history cannot change the origin of a loaded page. Never proxy dashboard requests through GitHub Pages or the public MCP tunnel.

## Proposed first milestone

1. Retain the existing unauthenticated discovery endpoint. Negotiate a supported embedded-view version before opening a frame. For a missing service, keep installation and repair instructions. For an older service or denied permission, offer the current top-level local page.
2. Add a dedicated loopback-only monitoring document. Allow the exact HTTPS site origin as its sole frame ancestor. Keep the existing denial on every other dashboard document. Apply a restrictive CSP to the frame and disallow nested frames. Load assets only from the installed build. A parent page can be replaced by any page on the same origin, so the path alone is never a security boundary.
3. Start locked. The local frame requests a short-lived, single-use pairing challenge from the local service. With a user gesture, open the ordinary local dashboard for login and approval. Show the requested scope and a matching code in both local views. Require an authenticated, CSRF-protected confirmation. Never collect passwords on the public site.
4. Bind approval to an unpredictable secret held only in the requesting frame. Exchange it once over loopback for an expiring, in-memory, read-only capability. Do not place secrets in URLs, persistent browser storage, logs or parent messages. Reject replay, cross-site API calls and unapproved scopes. Use authenticated streaming fetch for updates rather than credentials in event-stream URLs.
5. Serve only aggregate metrics in the pilot. Keep raw traffic, images, clipboard access, password prompts and all changes in a top-level local window. Do not pass application data to the parent. Revoke grants on logout, password reset, service restart and expiry. Make disconnect available locally.
6. Before extending the scope, review malicious parent overlays, spoofed login prompts and origin compromise. Require independent local confirmation for sensitive actions. Do not enable unattended remote management.

## Acceptance gates

- Check Chrome, Edge, Firefox and Safari with local-network access allowed, denied and unavailable, with third-party cookies disabled and with the popup blocked. Verify the original local fallback works in each unsupported case.
- Reject unrelated origins, nested frames, LAN access to the embedded route, expired and reused challenges, and mutations attempted with a monitoring grant.
- Confirm no sensitive data reaches the parent, network logs, public servers or browser history. Verify logout and revocation with multiple tabs and back/forward navigation.
- Ship behind a local opt-in. Disabling it must revoke outstanding grants immediately and restore the current redirect.

References include [CSP frame ancestors](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/frame-ancestors), [cookie scope](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie) and [local network access](https://developer.chrome.com/blog/local-network-access).
