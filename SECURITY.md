# Security Policy

## Trust Model and Security Boundaries

Union MCP is a **user-authorized native local tool host**, not an operating-system sandbox.

- **Native account permissions**: File operations, process execution (`run`), downstream MCP connections (`mcp`), browser automation (`browser_use`), desktop input (`computer_use`), and Codex session control (`codex_send` / `codex_resume` / `codex_stop`) execute with the privileges of the local OS user account running `node dist/server.js`.
- **Document-first gate vs. OS isolation**: The mandatory document-reading gate (`context` and `read`) ensures agents receive full project rules and capability guides before protected operations run. Declared `cwd` and `targets` define rule discovery scope, not an OS filesystem sandbox.
- **Remote HTTP exposure**: Never expose the local HTTP server directly to the public internet or bind it to a non-loopback interface. The MCP HTTP transport binds exclusively to `127.0.0.1`, accepts only `POST /mcp`, validates `Host` and `Origin`, and verifies Cloudflare Access RS256 JWTs (`Cf-Access-Jwt-Assertion`) against the configured `issuer`, `audience`, and `allowed_email`.
- **Dashboard access** is local by default. [Optional LAN sharing](docs/dashboard.md#connect-a-phone) lets authenticated devices on one private IPv4 subnet administer services and see stored images. Verify the new HTTPS certificate fingerprint on every activation. Disable sharing when finished and remove any optional firewall rule separately. Never publish the dashboard.
- **Context IDs are not credentials**: A `context_id` tracks per-task reading coverage and snapshots inside a trusted host principal. It must never be treated as authentication or multi-user isolation.
- **Pinned provider binaries**: Optional Desktop providers (`agent-desktop` and `cua-driver`) require exact paired executable paths and SHA-256 digests in the trusted launch environment.
- **Credential handling**: Never commit `.env` files, HTTP configs containing production identities, DPAPI token files, OAuth client secrets, or tunnel keys. Keep private runtime files inside `.artifacts/` or another gitignored directory outside the repository.

## Supported Versions

Security fixes are applied to the latest commit on the default branch.

| Version | Supported |
|---|---|
| 0.7.x (default branch) | Yes |
| Earlier versions | No |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, report them privately using GitHub Security Advisories:

- https://github.com/Evanlau1798/union-mcp/security/advisories/new

Include as much of the following information as possible:

- Affected component or tool (for example: HTTP JWT verification, path canonicalization, document gate, autostart scripts, or a specific provider adapter)
- Exact Node.js version, OS version, and reproduction steps
- Observed impact and any suggested mitigation

You will receive an acknowledgement once the report is reviewed, and coordinated disclosure will be arranged once a fix is verified.
