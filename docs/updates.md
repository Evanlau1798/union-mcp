# Commit Updates and Recovery

Union MCP checks the public GitHub `main` branch when its runtime starts. Context initialization and `task_close` receipts include `update_check`; an available update also includes `agent_notice`, instructing the web agent to mention it in its final response. This is a reminder, not permission to install. No MCP tool is added, and the registered instructions and schemas stay fixed between checks.

`npm run build` stamps `dist/build-info.json` with the source checkout commit. Runtime checks use that installed artifact, never the agent's working directory. Only an explicit boolean `dirty: false` is accepted. Untracked source counts as dirty; Git inspection failures, archives without their own Git checkout, and older unstamped packages report an unknown revision. Build from a clean commit before deploying a version that should receive update notices.

Checks use unauthenticated requests to the public GitHub API, with a two-second total deadline, bounded response bodies and an hourly cache shared by contexts in the same host. Network failures and GitHub rate limits do not block local operations or imply that the installed version is current. Set `UNION_MCP_UPDATE_CHECK=off` in the launcher to disable these requests.

| `update_check.status` | Meaning |
|---|---|
| `available` | GitHub has a verified newer descendant; remind the user at task end. |
| `current` | Installed and GitHub commits match. |
| `local_ahead` / `diverged` | A different remote commit is not a verified upgrade. |
| `unavailable` | The bounded check failed; freshness is unknown. |
| `unknown_revision` | No clean installed commit could be established. |
| `disabled` | Network checking was disabled explicitly. |

## Configure the Windows updater

Copy [union-update.example.json](../examples/union-update.example.json) to your ignored `.artifacts/union-update.json`. Use native absolute paths throughout. The `repository` must be your trusted local Git checkout. The updater fetches `main` from the fixed official `https://github.com/Evanlau1798/union-mcp` URL into `refs/union-mcp/update-main`; it does not select a source from `origin`, modify your source branch, or alter untracked files. Local Git configuration and build scripts remain trusted inputs.

`startup_config` selects the existing [duplicate-safe startup configuration](autostart.md). Each target identifies one service in that file, its launcher and its exact durable state directory. Select only Union runtime services; leave shared Cloudflare and unrelated applications out of `targets`. The service must be running and healthy before an update starts. Its launcher must contain exactly one explicit line in this format:

```powershell
& 'C:\Program Files\nodejs\node.exe' 'C:\path\to\union-mcp\dist\server.js'
```

Both launchers must select the same stamped runtime with `maintenance_protocol: 1`. Older packages need an initial manual deployment of this version before using the updater. Build this checkout before invoking its script; the updater uses `dist/maintenance.js`. Environment settings, private URLs, credentials and state directories remain in their existing configuration. HTTP targets need a `ready_port` in the startup configuration. OpenAI Tunnel targets need `health_url_file`, matching the tunnel client's local health URL file; the updater checks `/readyz` and verifies that its listener belongs to that service. Optional `ready_timeout_ms` is 1,000–120,000, default 45,000.

Service startup is sequential. Both update and recovery allow 45 seconds plus 25 seconds per selected service for the startup script, covering its per-service 20-second readiness wait and controller overhead. If a native controller times out, the updater waits for its process to exit before attempting recovery of any partially started target services.

## Run from an external terminal

Run as the same Windows user that owns the services. Use a PowerShell terminal outside the managed MCP process tree; the updater refuses to stop a tree containing itself. Do not invoke it as a long-running `run` job inside the service being updated.

```powershell
& 'C:\Program Files\nodejs\node.exe' `
  'C:\path\to\union-mcp\scripts\update.mjs' `
  'C:\path\to\union-mcp\.artifacts\union-update.json'
```

The updater:

1. Checks paths, exact process identities, ownership, installed revision, tracked source cleanliness and absence of queued/running jobs or reserved/dispatched operations. As with the runtime, a missing receipt file means an empty store; unsupported versions, array maps and malformed state refuse switching.
2. Fetches official `main`, refuses non-descendant revisions, and builds a detached Git worktree under `.artifacts/updates/`. Dependencies are installed with `npm ci --ignore-scripts`; the trusted repository's build script then runs.
3. Checks the candidate's stamped commit and performs a real stdio MCP initialize/list/context/close smoke test before stopping any service.
4. Acquires exclusive maintenance leases in each exact state directory, waiting up to 30 seconds for admitted requests to finish, and rechecks idle state. New tool calls receive `UPDATE_IN_PROGRESS` throughout switching, readiness and recovery. It saves original launcher bytes in a private release directory, replaces launchers, and restarts only the configured service trees through `start-services.ps1` using a private startup configuration containing only `targets`. Stopped services outside `targets` stay stopped during both update and recovery. It confirms expected runtime identity and stable readiness before releasing the leases.
5. On startup failure, stops the candidate, restores original launcher bytes and restarts/verifies the previous runtime. Old runtime directories are retained throughout.

For an explicitly authorized local-only deployment, append `--commit FULL_40_CHARACTER_LOCAL_SHA` to the same command. This selects that exact existing local commit instead of fetching GitHub; it does not publish it or move the source branch. The installed commit must still be its ancestor, and clean isolated building, smoke checks, maintenance draining, target isolation and rollback are unchanged. Without `--commit`, updates continue to use official GitHub main. Uncommitted source is never a deployment candidate. A local-only commit may report `unavailable` in the GitHub freshness check until GitHub knows the revision; inspect the installed commit rather than treating that as an update failure.

| Result | Exit code | Interpretation |
|---|---|---|
| `updated` | 0 | Candidate passed startup verification. |
| `current` | 0 | No newer commit; services were not restarted. |
| `failed` | 1 | This invocation stopped before switching services. |
| `rolled_back` | 1 | Candidate failed; the previous runtime was restored and verified. |
| `rollback_failed` | 1 | Recovery could not be confirmed; inspect the retained transaction and backups. |

`transaction.json`, `result.json` and native-controller logs remain in the release directory. The updater serializes invocations using a lock next to `startup_config`. An interrupted process may leave that lock: inspect the recorded process and transaction before manually recovering; do not delete the lock of a running update or replay an uncertain transaction.

Rollback restores code selection and launchers. It does not undo user files, provider actions or durable state migrations. Running jobs prevent switching; an unfinished request drain stops the update before switching. If durable state nevertheless shows active work during recovery, automatic recovery stops rather than terminating that work. Power loss, forced termination and incompatible future state formats may require manual recovery; `rollback_failed` never claims success.
