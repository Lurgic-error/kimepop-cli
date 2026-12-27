# Workspace operations

Open an existing service workspace through the local builder, then choose **Operations**. The route is `?view=workspace&task=operations` within the current project session. New designs become eligible once generated and opened as source. The embedded designer has no access to working folders.

1. Choose an environment and task. Select services by name, or use **Select visible** after filtering. Review the count of any selected services outside the filter. **Save selection** records the default for this workspace and environment.
2. Review the services, order and consequences. Confirm once. Build and test commands operate on trusted local projects. Tests run application code, including any authored test setup, with its normal local side effects. Use isolated test settings.
3. Watch progress or hide the panel and reopen it. **Cancel remaining steps** prevents subsequent work. An already-running step may finish. The per-service result records skips and failures independently.
4. If the browser loses the reply, choose **Check status**. A received operation is never submitted again by lookup. Cancel a confirmed unused request before starting over. If an interrupted action has no trustworthy result, inspect the affected service before another change.

## Scope

| Register | Interface and effect | Evidence and limits |
|---|---|---|
| K13.01 | Validate runs the selected projects' doctor commands. | The local console uses each project's CLI and records the result. |
| K13.02–04 | Generate source compares all or selected services against their saved definitions. Each proposed change has a saved and proposed file summary. Apply rechecks the workspace revision and service folders and writes one backup under `.kimepop/.gui-backups`. | The generated Go and Node.js fixtures retained authored files. Only verified public declarations and verified guide outlines can appear inline in a workspace. Source generation leaves the database unchanged. |
| K13.05 | Build compiles Go against the local module cache, or checks the generated CommonJS sources with Node's compiler. | No release artifact, package installation or project build script. Node compilation checks syntax only. |
| K13.06, K13.16 | Run tests launches `go test -json -count=1 ./...` or the service's local Jest installation. Integration tests select Go contract, reference, record action and integration cases, or matching Node.js route, action, reference, event, integration and API suites. Both tasks include the generated service link checks described below. | A linked service must also pass its local client test. No external delivery or deployment is verified by these checks. |
| K13.07–10 | Start, stop, restart and check health on locally managed services. The review flags busy configured ports. The OS assigns loopback ports. | Actual readiness, lifecycle and conflict checks ran on two generated services for each runtime. A dependency test covered IAM and integration order, reverse shutdown, unavailable prerequisites and cycles. Running consumers cannot be left behind when a prerequisite is stopped. |
| K13.11–15 | Manage opens service-specific activity, server logs, jobs, events, tests, migrations, settings, extensions and releases. Local setup compares development settings and dependency checks across selected services. | Each console retains its own permission checks. The workspace shows operation metadata and queue counts. Raw service logs, connection strings and credentials stay out of the review. |
| K13.17 | Export project includes every current service, `services.json`, and available `project.kimepop.json` and root README. Review the complete scope before starting. | Reopen, download and verify the ZIP, or dismiss its private copy. Confirmed cancellation leaves no download. The portable source bundle excludes databases, backups, installed packages, local configurations and untracked root material. |
| K13.18–21 | Development permits local tasks, including runtime changes with local settings. Testing offers validation, compilation, tests and export. Staging and Production retain independent selections. Review dependencies and local checks before opening one service's Releases page. | The four profiles store selection preferences. They do not provision infrastructure, distribute secrets or authorize deployment. No staging or production target was contacted. |

The archive clears example environment values and screens likely credential files, private keys and common secret patterns. Matching connection examples in manuals are redacted. An arbitrary secret embedded in authored code can evade detection. Review the archive before sharing it. Keep restorable backups separately.

## Review generated changes

1. In **Development**, select **Generate source** and choose the service owners. Select **Preview source changes**. The local host regenerates copies from saved module definitions. The preview leaves the working folders and database unchanged. A conflict with an authored file stops the review.
2. Use **Find a changed file** to search all results by action, service or path. The review lists up to 24 files per page. Open a row to compare saved and proposed byte counts, text line counts and affected ranges. A range runs from the first change to the last and may include unchanged lines. A dash means that version of the file is absent. Binary files show bytes only.
3. For supported Go module declarations and Node.js generated schemas, compare up to 32 verified public field lines per page. Use **Next** or **Previous** for the rest. A minus marks a saved line and a plus marks a proposed line. The review omits arbitrary code, field values and protected declarations. Large or unrecognized files can have only a summary. Inspect the actual source locally before applying changes you cannot verify from the summary.
4. If a comparison could not load, choose **Retry comparison**. A changed source, replaced service folder or expired review requires a fresh preview. Clear any filter that hides files. **Apply** affects every file in the reviewed set. To narrow the write, cancel, change the selected services and preview again.
5. To keep the original unchanged on a desktop, select [**Publish a separate copy**](PLATFORM-OWNERSHIP.md#publish-a-separate-copy). Only the selected services receive generated changes. Expand **unchanged services** to see which other services the copy includes. Choose **Publish copy** and select a private folder outside the starting workspace. The host copies the eligible files of every declared service, `services.json` and the saved `project.kimepop.json` when present. Other root files, including the workspace README, stay in the original folder.
6. If the response is lost, use **Check status** for that attempt. Wait for **Source copy ready** before opening `Kimepop-<review ID>/source` with **Open project**. Never open `.incomplete`. To prepare a ZIP from the copy, confirm its service list in **Operations**, select every service and choose **Export project**. The normal archive checks still apply. A private copy may include authored material that the ZIP must refuse.

For a full local comparison, make a disposable copy of the trusted workspace. Run `kimepop-go generate` or `kimepop generate` from the matching service directory in that copy with the same CLI version. Compare the original and regenerated files locally. Keep private code, credentials and data out of shared reports.

The local tests in `tests/workspace-preview.cjs`, `tests/browser/workspace-preview.cjs` and `tests/browser/workspace-preview-scale.cjs` use disposable projects. They check mixed Go and Node.js fields, authored-file protection, the read-only page lookup and 122 generated Go modules. The evidence is in `platform/ops/workspace-preview`. The separate-copy and export journey uses `tests/browser/workspace-generate-copy.cjs`.

## Configure local services

1. In **Operations**, choose **Development**, select the services and choose **Local setup**. The drawer lists every selected service, including any outside the filter. It reads configuration and recent build results without connecting to a database, installing packages or starting services.
2. For each service, check whether it inherits settings or has local overrides. Check the database type and whether it uses the project connection or a saved profile. A local address or file only indicates the configured location. Use **Connections** to test the target or select a profile.
3. Choose **Environment** beside the intended service to edit its settings. Review and save there. Use Back to return to the same selection and filter. Open **Local setup** again to see the new state. Saving a service selection is separate from saving that service's settings.
4. For Node.js, choose **Server** to review missing generated packages and the proposed installation. Existing lock files, package directories or custom manifests can require your project's normal installer. For Go, choose **Build** from the workspace task list to check imports. The drawer shows the latest matching development build among 20 recent receipts for the current workspace revision and service folders. Choose **Extensions** for bundled Go packages or signed extensions. Each installation requires its own review and confirmation.
5. If the review expires or configuration, service status or the selected SQLite file changes, choose **Refresh review**. A replaced service folder or changed source requires a workspace reload. Check the owners again before proceeding.

Development uses each service's existing local settings. Testing, Staging and Production have separate saved selections. They do not create additional environments or offer the local configuration drawer.

## Review a release selection

1. In **Workspace operations**, choose **Staging** or **Production**. Select services and choose **Review release selection**. The drawer includes checked services outside the current search. **Save selection** is a separate action.
2. Check the service names and runtimes. The list of dependencies outside your selection includes linked services and a separate identity provider where required. Confirm availability with the appropriate operator before proceeding. This screen does not contact a target.
3. Check validation, build, test and integration results for this source. The review uses the latest matching attempt in **Recent runs**, which shows up to 20 recently updated receipts in start-time order. Each result names Development or Testing. A missing result means there was no matching recent check. **Unconfirmed** means the workspace could not verify the matching service receipt. Run the check in the appropriate local profile to obtain fresh evidence.
4. Choose **Releases** beside the intended service. The host rechecks the selection, local evidence and service settings before opening the service with that target. Choose **Refresh review** if another operator changed a selection or newer evidence arrived. Reopen the workspace if a service folder or source revision changed.

Reviewing a selection never signs or sends a release. Check the artifact, exact environment and required approval in **Releases**. Local test results cannot confirm deployment or target health.

## Review local dependencies

1. Choose **Development** and **Start**, **Stop** or **Restart**. Select at least one service and choose **Review dependencies**. The review follows enabled workspace links and the standalone identity service. It reads the service list and managed process states without starting anything.
2. For **Start**, review the stopped services your selection needs. For **Stop** or **Restart**, review other running services that depend on your selection. Check the service names, reasons and count outside the filter. A service needed by several others appears once.
3. Choose **Include** to add the proposed services to the current selection. This rechecks the original selection and current service states. Cancelling leaves the selection unchanged. Use **Save selection** separately to change the default for this environment.
4. Choose **Review startup**, **Review shutdown** or **Review restart**. Check the exact order and confirm the command separately. The usual project, settings, tenant and process checks still apply. Only locally managed services are covered.

When an owner is stopped, start it before restarting its consumers. Restart a running owner whose source has changed before using it for startup. Wait for any service already changing state and choose **Refresh status**. If there is a cycle, review the enabled links in **Architecture**. If a workspace or service folder changed, reload and select the current services again. This check does not install packages or test external dependencies.

## Check a service link

1. In **Operations**, choose **Development** or **Testing**. Select the sender and receiver to check both sides. Selecting just one side checks that service only.
2. Choose **Run integration tests** and then **Review integration tests**. Check the service names, environment, dependencies and local client test notice before starting. When the workspace has a saved architecture, each selected service’s `integrations/contracts.json` must agree with its own links. Review missing files or mismatched declarations before retrying.
3. Open the service’s run log for **Service link tests** and the suite totals. **Inspect** opens the service’s **Automated tests** page. Choose **View details** for the latest test or open the matching entry under **Test runs** for an earlier run. The service link suite is `integrations` in Go and `integrations/client.test.cjs` in Node.js. The log omits assertion values, test names and process output.

Go runs `TestIntegrationBindings` with the selected Go tests. Node.js uses `node --test` for the generated client after Jest finishes. A source change between commands stops that check. **Incomplete** means the generated check was skipped or could not be identified, even if other tests passed. Keep the generated test name when adding your own checks. Review the service and start a fresh run after making corrections. To confirm live deliveries, inspect the service queue separately.

## Trust and recovery

- The existing local origin check and selected workspace session gate `POST /service`. The operations action reuses each selected member's console. A child session cannot act for its parent or siblings. Tenant-bound targets retain their dedicated operations boundary.
- A reviewed task binds names, workspace revision, service settings and managed-server state for five minutes. Source changes use the existing review and apply protocol. Changed selections, unresolved source writes, changed settings and stale reviews are rejected where they affect the requested action.
- The private workspace directory under `KIMEPOP_GUI_HOME` is keyed by folder and filesystem identity. It holds receipts, default selections and completed exports separately from the project. Receipt storage is required before submission. A late request after cancellation remains rejected. Closing a ZIP or hiding progress does not cancel a job.
- One operation runs at a time per workspace. Startup follows service dependencies and stops on failure. Successful earlier steps remain visible. Check each health result before retrying a failed service. Stopping services can interrupt active requests.
- Reconcile interrupted commands through per-service receipts. For source recovery, preserve a copy of the current checkout. Inspect the reviewed backup's originals and `added.json` against the changed paths, then restore into a separate copy before replacing any working files. Confirm that later edits and runtime data are safe.

The routes and controls live in `gui/web/service-workspace.js` and `gui/web/workspace-operations.js`. The host uses `gui/service-workspace.js`, `gui/workspace-operations.js`, `gui/workspace-setup.js`, `gui/workspace-source.js`, `gui/workspace-preview.js`, `gui/workspace-export.js`, `gui/workspace-build.js` and existing service operations. No additional remote execution endpoint is exposed.

## Local checks on 24 December

Use an isolated writable `KIMEPOP_GUI_HOME`, temporary folder, Go cache, cached dependencies and loopback-only fixtures. Set `KIMEPOP_GO` and `KIMEPOP_GUI_TEST_GO` to the same private binary, `KIMEPOP_NODE_CLI` to this tree's CLI, `KP_AXE` to a local axe-core browser script and `KP_EVIDENCE` to a private output directory.

```sh
nice -n 18 go build -o "$KIMEPOP_GO" ./cmd/kimepop-go
KP_OPERATIONS_LIVE=1 nice -n 18 node --test --test-concurrency=1 tests/workspace-{operations,operations-live,source,export}.cjs tests/browser/workspace-operations.cjs
nice -n 18 node --test --test-concurrency=1 tests/workspace-host.cjs tests/workspace-directory.cjs tests/workspace-transfer.cjs tests/operations-requests.cjs tests/browser/workspace-{directory,flow,startup}.cjs
```

The new group passed 17 of 17 checks with no skips. Adjacent workspace and child receipt checks passed 27 of 27. The new scripts passed Node syntax checks and the eleven new source, style and test files passed Prettier 3.8.1 with a 110-column line width. Local evidence is under `platform/performance/workspace`. The reports `combined.txt` and `adjacent-1.txt` list the individual cases. Screens below omit the common `workspace-ops-` prefix.

| Check | Verdict | Evidence and scope |
|---|---|---|
| B1 | Met | Desktop, details and roster screenshots show shared outlines and connected rows. No decorative edge was added. |
| B2 | Met | Pointer selection changed task and environment. Escape returned from service detail. The controls reuse the existing picker. |
| B3 | Not applicable | The operation list uses checkboxes and pickers. There is no new short joined choice. |
| B4 | Met | Chromium checked sibling heights and overflow at 1440, 1060, 768, 540 and 320 CSS px. Compare `roster-before-height-fix.png` with `roster-320-text200.png`. Doubled text, forced colors and reduced motion were tested. |
| B5 | Met | `desktop.png`, `details.png` and the roster images show action headers, numeric counts and aligned service rows. |
| W1 | Met | Back from Jobs restored search, selection, sort and keyboard focus. Enter opened service details and the architecture view. |
| W2 | Met | Malformed route parameters, unauthorized child requests and stale plans were rejected. |
| W3 | Met | Cancelling a review retained the filtered service selection. Saved preferences survived reload and environment changes. |
| W4 | Met | Downloaded Go and Node.js projects reopened from real ZIP bytes. Tests checked authored files, owner manifests and excluded local fixtures. |
| W5 | Met | Stale source and environment updates did not overwrite newer state. A blocked browser receipt write prevented submission. |
| W6 | Met | Browser interruption was simulated around a real build. Recovery showed exactly one build. An intercepted unsent command was cancelled and could not run late. Host interruption was simulated over a completed child receipt. |
| W7 | Met | Hidden selections remain disclosed. Review identifies each owner. Dependency and lifecycle checks were repeated before execution. |
| W8 | Met | Real ZIP retrieval, content checks, hiding progress, cancellation and dismissal used the original reviewed scope. |

Five scoped axe-core scans reported no violations for the checked WCAG tags on the operations page and active dialog. This is local workflow evidence. Full assistive technology certification and remote deployment verification remain outside these checks.

### Linked service tests

With the same private setup, run the focused host and browser checks from the repository root.

```sh
KP_OPERATIONS_LIVE=1 KIMEPOP_GUI_ENGINE=chromium nice -n 18 node --test --test-concurrency=1 tests/workspace-link-tests.cjs tests/browser/workspace-link-tests.cjs
```

All eight checks passed on a fixed copy of the local generator, test and GUI inputs. They covered a real failing Node.js client alongside passing Jest suites, a repair, a mixed Node.js and Go workspace, a skipped Go binding, empty and unfinished tests, an altered source, wrong service ownership and the return path from the failed run. Chromium also checked the receipt controls at 1440, 768 and 320 CSS pixels, with 200% text at the narrowest width. The private evidence is in `platform/ops/workspace-journey`. The tests did not submit a live service request to the other owner or exercise a release.

### Dependency selection checks

With the same private setup, run the workspace dependency checks serially.

```sh
KP_OPERATIONS_LIVE=1 KIMEPOP_GUI_ENGINE=chromium nice -n 18 node --test --test-concurrency=1 tests/workspace-dependencies.cjs tests/browser/workspace-dependencies.cjs
```

The host tests use generated services for workspace and folder identity, permissions, standalone IAM ownership and the local lifecycle. The mixed-runtime check starts a Go provider and a Node.js consumer with separate SQLite files. It verifies all three reviewed commands against the actual process states. A separate in-memory graph exercises 1,000 owners in both directions. The browser checks use generated Node.js services and include cancellation, failed reads, late responses and a real same-name folder replacement. Evidence is in `platform/ops/workspace-dependencies`.

## Check local setup

Use the private setup above with a cached Go toolchain and Node.js 24 or newer.

```sh
KP_OPERATIONS_LIVE=1 KIMEPOP_GUI_ENGINE=chromium nice -n 18 node --test --test-concurrency=1 tests/browser/workspace-local-setup.cjs tests/workspace-local-setup.cjs
```

The browser saves different API prefixes for two generated services, checks Back navigation, reviews package changes and cancels before installation. The host checks an actual local Go build and a saved SQLite profile. It rejects a same-name folder replacement and a database file replaced at the same path. PostgreSQL, MySQL and MongoDB addresses are classified offline. The layout checks cover 1440, 768 and 320 CSS pixels, including 200% text at 320. Evidence is in `platform/ops/workspace-environment`.

### Keep two release reviews open

Opening the same member from Staging and Production creates separate review sessions on the same local service host. Each tab keeps its reviewed target on reload. A conflicting link asks you to reopen Releases from Workspace operations. The host verifies the target again during approval preparation, planning and execution. A normal Manage session retains its independent target controls. Closing a check while it is loading returns focus to the review button and a delayed reply cannot start navigation. No deployment follows from opening a review.
