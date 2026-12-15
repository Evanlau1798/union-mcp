# Contributing to Union MCP

Thank you for your interest in contributing to Union MCP.

Unless explicitly stated otherwise, contributions are submitted under the [Apache License 2.0](LICENSE). Keep third-party notices intact and review the [brand policy](TRADEMARK.md) before redistributing a fork.

## Prerequisites

- **OS**: Windows 10 or Windows 11 (primary tested target; native PowerShell, Windows paths, and optional providers rely on Windows APIs)
- **Node.js**: `^22.13.0` or `>=23.4.0` (required for unflagged built-in `node:sqlite`)
- **npm**: bundled with Node.js

## Development Setup

```powershell
git clone https://github.com/Evanlau1798/union-mcp.git
cd union-mcp
npm.cmd ci --ignore-scripts --no-audit --no-fund
npm.cmd run typecheck
npm.cmd run build
npm.cmd test
```

## Coding and Verification Standards

1. **Preserve strict contracts**: Keep tool schemas strict (`zod` `.strict()`), preserve mandatory document-reading gates before protected handlers, and never silently retry or replay operations whose outcome is `unknown`.
2. **No silent fallbacks**: Invalid startup configuration, missing paired provider variables, or unsupported OS capabilities must fail explicitly with structured `UnionError` codes rather than silently falling back.
3. **Keep stdout pure**: In stdio mode, `stdout` carries MCP JSON-RPC frames exclusively. Diagnostic messages must go to `stderr`.
4. **Add regression tests**: Non-trivial behavioral changes should include focused tests under `test/` using Node's built-in test runner (`node:test` and `node:assert`).
5. **Run full checks before opening a PR**:
   ```powershell
   npm.cmd run typecheck
   npm.cmd run build
   npm.cmd test
   ```
6. **Keep documentation clean and sanitized**: Never include personal domains, local drive paths, email addresses, credentials, or emojis in tracked files, tests, or documentation.

## Submitting Changes

1. Fork the repository and create a focused branch from the default branch.
2. Make minimal, reviewable commits with clear descriptions.
3. Verify `typecheck`, `build`, and `test` all pass on your machine.
4. Open a pull request using the PR template and note the exact environment (OS and Node.js version) used for verification.

## Security Issues

If you discover a security vulnerability, follow [SECURITY.md](SECURITY.md) rather than opening a public issue or pull request.
