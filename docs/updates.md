# Release Updates and Recovery

## Windows packages from v1.2.0

The Windows x64 ZIP includes Node and runtime dependencies. Extract it into a private writable directory. Keep the folder in place once you have registered services. Settings, credentials and logs are in `data` for new installations. The v1.2.1 launcher supports `union-mcp://dashboard` and `union-mcp://repair` for the current Windows user. See [dashboard recovery](dashboard.md#dashboard-recovery).

Existing v1.1.1 installations first build the release once with the old updater. In the updated dashboard, check for updates again and choose **轉換為免編譯版**. This preserves the original data directory and startup registrations. A custom launcher containing PowerShell expressions must be converted to literal environment settings first. After an update, refresh any standalone stdio client whose configuration still points to an earlier Node or server path. External clients control their own restarts.

The dashboard verifies the published tag, signed manifest and archive digest, checks idle state and maintenance leases, then switches managed processes and verifies health. Keep the original directories until the new runtime and all clients are working. After an unconfirmed interruption, do not retry or remove locks until service ownership, the version pointer and transaction backups have been reconciled. Only dashboard updates started on v1.2.0 or newer transfer permanent LAN access, subject to network revalidation.

The release workflow uses a main-only `windows-release` environment. Set `UNION_SIGNING_KEY` there to a base64 PKCS#8 RSA private key matching the public key in the installer and verifier. Never put the private key in the repository. A key change needs a trusted bridge release before rotation. CI builds unsigned previews only.

## Migrating v1.2.0 with OpenAI Tunnel

The v1.2.0 updater can strip backslashes from Windows paths in the tunnel configuration. If you use OpenAI Tunnel with a source installation, use the corrected updater below instead of retrying the old conversion button.

1. Wait for active and queued jobs to finish. If the last attempt reported `rolled_back`, verify that the previous services are healthy. If the outcome is unknown or recovery failed, stop and reconcile the transaction before continuing. Keep the original data directory, service configuration and backups.
2. Download **Union-MCP-win-x64.zip** from the [official v1.2.1 release](https://github.com/Evanlau1798/union-mcp/releases/tag/v1.2.1). Extract it into a separate temporary directory. Leave the original installation untouched. Do not launch the extracted app.
3. Leave the original dashboard running. Open PowerShell in the extracted root, alongside `Union MCP.exe`. Replace the sample path below with the absolute path to the **existing** `union-update.json`. For a source checkout, look in the original repository's `.artifacts` directory. Run this locally, outside the MCP service being updated.

```powershell
& '.\runtime\node.exe' '.\runtime\scripts\update.mjs' 'C:\union-mcp\.artifacts\union-update.json' --migrate
```

The temporary updater verifies the latest stable package, stops the verified managed processes including the dashboard and installs the package under the original data directory. The release may be newer than the updater itself. Rollback protection applies during the switch.

4. Sign back in, verify the installed version and run a read-only operation through each channel. Update stale standalone stdio paths if necessary. Keep the old directories and backups until the new services pass these checks.

## Source checkout and CLI updates

Union MCP checks the latest published stable GitHub Release when its runtime starts. Context initialization and `task_close` receipts include `update_check`; an available release also includes `agent_notice`, instructing the web agent to mention it in its final response. This is a reminder, not permission to install. No MCP tool is added, and the registered instructions and schemas stay fixed between checks. Unreleased `main` commits, drafts and prereleases do not generate update notices.

`npm run build` stamps `dist/build-info.json` with the source checkout commit. Runtime checks use that installed artifact, never the agent's working directory. Only an explicit boolean `dirty: false` is accepted. Untracked source counts as dirty; Git inspection failures, archives without their own Git checkout, and older unstamped packages report an unknown revision. Build from a clean commit before deploying a version that should receive update notices.

A clean build can also record up to 256 ancestor commit IDs. After resolving the published tag to an exact commit, the checker can recognize an ancestor as `local_ahead` without submitting the installed commit for remote comparison. An absent ancestor entry proves nothing about the ordering. The checker then tries GitHub Compare as before. A 404 at that stage returns `unavailable` with `reason: comparison_unavailable`, never permission to install or downgrade.

Checks use unauthenticated requests to the public GitHub API, with a two-second total deadline, bounded response bodies and an hourly cache shared by contexts in the same host. Network failures and GitHub rate limits do not block local operations or imply that the installed version is current. Set `UNION_MCP_UPDATE_CHECK=off` in the launcher to disable these requests.

| `update_check.status` | Meaning |
|---|---|
| `available` | The latest stable Release points to a verified newer descendant; remind the user at task end. |
| `current` | Installed and latest Release commits match. |
| `local_ahead` / `diverged` | A different remote commit is not a verified upgrade. |
| `unavailable` | The bounded check failed, or `reason: no_published_release` means no stable Release exists. No update is advertised. |
| `unknown_revision` | No clean installed commit could be established. |
| `disabled` | Network checking was disabled explicitly. |

## Configure the Windows updater

Copy [union-update.example.json](../examples/union-update.example.json) to your ignored `.artifacts/union-update.json`. Use native absolute paths throughout. The `repository` must be your trusted local Git checkout. The updater resolves the latest published Release tag, fetches that tag from the fixed official `https://github.com/Evanlau1798/union-mcp` URL into a unique private Git ref, and verifies its peeled commit against GitHub's tag metadata. It never follows `target_commitish: main`, falls back to a branch, selects a source from `origin`, modifies your source branch, or alters untracked files. Annotated tags are resolved with a bounded chain; tag movement between lookup and fetch refuses installation. Local Git configuration and build scripts remain trusted inputs.

`startup_config` selects the existing [duplicate-safe startup configuration](autostart.md). Each target identifies one service in that file, its launcher and its exact durable state directory. Select only Union runtime services; leave shared Cloudflare and unrelated applications out of `targets`. The service must be running and healthy before an update starts. Its launcher must contain exactly one explicit line in this format:

```powershell
& 'C:\Program Files\nodejs\node.exe' 'C:\path\to\union-mcp\dist\server.js'
```

When `startup_config` registers `union-dashboard`, its running PowerShell wrapper must use `-File` and the shared `start-dashboard.ps1`. Keep the dashboard outside `targets`. The updater builds the UI and server from one commit, checks their package versions, and switches the dashboard last. It verifies the new project root and served index before completing. Recovery restores the dashboard launcher along with the server launchers. A CLI installation without a registered dashboard can update the server alone.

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

1. Checks paths, exact process identities, ownership, installed build stamps and absence of queued/running jobs or reserved/dispatched operations. As with the runtime, a missing receipt file means an empty store; unsupported versions, array maps and malformed state refuse switching.
2. Fetches the official latest stable Release tag, refuses non-descendant revisions, and builds a clean, detached local clone under `.artifacts/updates/`. Dependencies are installed with `npm ci --ignore-scripts`; the trusted repository's build script then runs.
3. Checks the candidate's stamped commit and performs a real stdio MCP initialize/list/context/close smoke test before stopping any service.
4. Acquires exclusive maintenance leases in each exact state directory, waiting up to 30 seconds for admitted requests to finish, and rechecks idle state. New tool calls receive `UPDATE_IN_PROGRESS` throughout switching, readiness and recovery. It saves original launcher bytes in a private release directory, replaces launchers, and restarts only the configured service trees through `start-services.ps1` using a private startup configuration containing only `targets`. Stopped services outside `targets` stay stopped during both update and recovery. It confirms expected runtime identity and stable readiness before releasing the leases.
5. On startup failure, stops the candidate, restores original launcher bytes and restarts/verifies the previous runtime. Old runtime directories are retained throughout.

For an explicitly authorized local-only deployment, append `--commit FULL_40_CHARACTER_LOCAL_SHA` to the same command. This selects that exact existing local commit instead of fetching GitHub; it does not publish it or move the source branch. The installed commit must still be its ancestor, and clean isolated building, smoke checks, maintenance draining, target isolation and rollback are unchanged. Without `--commit`, updates only use the official latest stable Release. The dashboard uses `--release-commit EXPECTED_SHA` to revalidate that its checked Release is still current before installing; a changed release requires another check. Uncommitted source is never a deployment candidate. A local-only commit can be ahead of the latest Release and should not be downgraded.

## Publish a Release manually

Release notes must always be written in English. Describe user-facing changes and installation or upgrade requirements; omit test results, verification records and internal review details. Replace automatically generated commit lists with curated notes when preparing a Release.

1. Keep both package manifests and lockfiles, the MCP server version and the tool catalog revision in sync. Push the reviewed changes to `main`.
2. Open **Actions → Publish release → Run workflow**, select `main`, and enter the matching stable tag, for example `v1.2.0`. This uses GitHub's [manual workflow trigger](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow).
3. The reusable Windows CI builds/typechecks the backend and dashboard, then runs core tests and serialized native operation tests. Only after success can the publication job atomically create a tag at that exact verified commit. An active **Union MCP release tags** tag ruleset must prohibit updates/deletions of `refs/tags/v*`, with no bypass actors or excluded tags. The publisher verifies this protection, rejects a raced tag on a different SHA, creates a draft, rechecks protection/identity, and only then publishes it as stable/latest. A same-SHA rerun safely resumes a draft or recognizes a published Release without duplication. Missing protection fails before mutations. Source archives are supplied by GitHub; this workflow does not publish npm packages or change local services.

Repository administrators can install the small ruleset exported as `releaseTagRuleset` from `scripts/publish-release.mjs` through GitHub Settings → Rules → Rulesets, or the repository rulesets REST API. This protects version tags only; new tags can still be created and `main` is unaffected. An administrator verifies the empty bypass list and records the ruleset ID, exact public `updated_at` revision and empty bypass list in `.github/release-policy.json`. GitHub hides bypass actors from tokens without ruleset write access, so the contents-only publication job requires the same admin-attested revision; any later ruleset edit fails closed until an administrator verifies and commits a new policy revision. This avoids giving Actions administration privileges or storing another secret. Keep protection active throughout publication. Deliberately changing it requires administration access and is outside the normal writer/concurrent-publication threat boundary.

The read-only CI also runs on `main` pushes and pull requests. Only the manual publication job receives `contents: write`; PR checks receive no publishing credentials. Merely pushing does not create a Release. After publication, new checks report `latest_release`, `latest_release_url` and its exact `latest_commit`; the existing hourly cache/deadline still applies. No published Release means no installable update, even when `main` has newer commits.

| Result | Exit code | Interpretation |
|---|---|---|
| `updated` | 0 | Candidate passed startup verification. |
| `current` | 0 | No newer commit; services were not restarted. |
| `failed` | 1 | This invocation stopped before switching services. |
| `rolled_back` | 1 | Candidate failed; the previous runtime was restored and verified. |
| `rollback_failed` | 1 | Recovery could not be confirmed; inspect the retained transaction and backups. |

`transaction.json`, `result.json` and native-controller logs remain in the release directory. The updater serializes invocations using a lock next to `startup_config`. An interrupted process may leave that lock: inspect the recorded process and transaction before manually recovering; do not delete the lock of a running update or replay an uncertain transaction.

Rollback restores code selection and launchers. It does not undo user files, provider actions or durable state migrations. Running jobs prevent switching; an unfinished request drain stops the update before switching. If durable state nevertheless shows active work during recovery, automatic recovery stops rather than terminating that work. Power loss, forced termination and incompatible future state formats may require manual recovery; `rollback_failed` never claims success.
