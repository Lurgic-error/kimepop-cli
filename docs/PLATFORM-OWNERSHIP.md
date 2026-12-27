# Service ownership and regeneration

Local verification used synthetic workspaces from the working tree at `768c969`, Node.js 25.9.0 and Go 1.26.12 on macOS arm64. The evidence paths below are relative to `completion/platform/ownership/`. No user folders, deployment targets, accounts or production databases were involved.

## Review contracts

- Open a draft module at `?view=module&module=supplier` and choose **Move or copy**. Select an existing owner or create a service. **Duplicate service** on `?view=service&owner=vendors` copies its business definitions. A move retains resource and field IDs. Copies acquire independent identities. Copied references, including polymorphic targets, are remapped once per field. New owners appear in the draft, export and navigation. Equal module names require the service's `memberId` in a link. An ambiguous URL opens no editor.
- Review names, field counts, internal dependencies and affected callers. Incompatible module names, reserved IAM services, protected permissions, archived definitions, a dependency left on the other side of a service boundary or a move tied to a contract or requirement block the change. An explicit copy prefix can resolve ordinary name conflicts. Integrations, accounts, credentials, database records and approved grants stay with their original owner.
- Open an existing workspace folder and navigate to `?view=workspace&member=catalog`. **Move module** submits `task=workspace` and `operation=move-module` to `/review`. Only in-scope business services with matching runtime, database and generator versions qualify. The host stages both source trees, verifies static declarations and actor compatibility, regenerates each side, checks ownership and lists the exact changes before `/apply`. The selected top-level module and all its children move together. Business files with custom changes inside the moving family require manual review. Other authored files remain in place. Generated folders differing only by case cannot merge.
- Read **Data and rollback plan** before changing callers. The operation changes source and the service manifest. Back up both databases, prepare the destination schema, pause writes, transfer approved data through owner-controlled paths and verify counts, versions, tenant scope and sequence state. An operator must coordinate the data and caller cutover separately.
- If a response is lost, reload and choose **Check status**. For the latest unchanged move in the original folder session, **Review rollback** submits `operation=rollback-module` with the original receipt. The host checks both source and backup fingerprints again at apply. The restore is a separately reviewed change. A changed source, changed backup, different session or host restart prevents that shortcut. Keep the source backup under `.kimepop/.gui-backups/` and version control for manual recovery after a restart. Any new database writes must be reconciled before a caller rollback.

## Publish a separate copy

Choose this path when a developer or build must see the whole reviewed tree at once. It leaves the checkout open and your edits in the draft.

1. On a desktop, open the project folder or the workspace that owns the services. Review the file list and the proposed changes.
2. Select **Publish a separate copy**. Check the relative destination and choose **Publish copy**. In the operating system picker, choose a private parent directory outside the original on a local volume that supports atomic directory rename. The browser cannot supply a path.
3. Use **Open project** to select `Kimepop-<review ID>/source` in that directory. Install dependencies and configure private settings for the new folder. Keep the original available until you have verified the copy.

The host verifies the source revision and the prepared files before one directory rename. It refuses to reuse an existing destination. An interrupted preparation can leave a private `.incomplete` directory. Never run or deploy it. If a response is lost, use **Check status**. If the host closed, inspect the named `source` folder on disk. Do not submit the change again until the outcome is known.

The copy includes eligible authored files. In a workspace, it includes the manifests and declared service trees only. It omits Git history, installed packages, GUI backups, local `.env` files other than `.env.example`, and known database and key files. Review authored files for other private data. The copy uses the source limits of 16 MiB per file and 256 MiB total including path and metadata charges.

Open the entire workspace to publish a workspace change. Single member sessions, tenant deployments, recovery operations, schedule retirement and hosts without a native folder picker do not offer this action. The in-place path below backs up and replaces individual files. A process stop during that path can leave a mixed tree. A copy does not move data, change the running deployment or record a save against the original.

## Restore the last source save for a single service

Open a generated Go or Node.js project with the Node.js GUI host. For a new design, generate and extract the project first. Open its folder, edit a field and choose **Review changes**. Expand **Backups and recovery** to see the planned backup path before applying. The host saves replaced and removed files in `.kimepop/.gui-backups/<review-id>/` and lists newly created paths in `added.json`.

1. After an eligible save, choose **Review source restore** in the result or in **Project tools**. Stay in the same folder session. Finish or undo unsaved edits, stop the managed server and let active operations and migrations finish.
2. Compare the service, current and previous revisions, affected paths, additions, updates and removals. **Cancel** leaves the saved files in place. **Restore N files** backs up the current files again and reverses the reviewed save. A lost response can be checked with **Check status** or by reloading the same tab.
3. Check database migrations and stored data separately before resuming writes. Restoring source never restores records. The host rechecks the source revision and the original backup at confirmation. A changed source, changed backup, link at a restored path, later save, new session or host restart can prevent guided recovery.

This shortcut covers one ordinary regeneration with eligible static module declarations. It excludes framework upgrades, IAM and enterprise projects, protected fields, numbering, workflow policies, changes to project records and unsupported declarations. Use **Review rollback** for an eligible workspace move. Guided restore ends with the original folder session.

The focused checks in `tests/source-recovery.cjs` and `tests/browser/source-recovery.cjs` covered both runtimes. See `completion/platform/ops/source-journey/recovery/verification.md` for bounds and results.

## Check a save after the builder stops

Open the same source folder with the Node.js GUI host. In a Go or Node.js service, choose **Project tools → Source history**. For a workspace save, choose **Source history** below the service list. Each service has its own history. Use the same operating system account and private console directory. A copied or replaced folder starts a separate history.

1. Choose the save by action and time. **Saved** means the host finished publishing the reviewed files. **Rejected** means the host verified that the original revision remained in place. **Outcome unknown** means the host prepared the save and could not confirm publication. Some files may have changed. Allow any active save to finish before inspecting files.
2. **Check status** reads the current files and backup again. The counts compare only the reviewed paths, including file modes, against the proposed and previous versions. **Other changes** includes new local edits. A later edit can change those counts while the original receipt stays the same. Checking a save never reapplies it or grants permission to restore.
3. Open **Compare files** to check each file by its position in the saved review. Each page checks up to 12 positions against the current checkout and the backup. **Matches original** after a planned addition means the file is absent. **Matches review** after a planned removal means it is absent. An unreadable checkout leaves its status unavailable. For eligible public module declarations, compare top-level fields and explicit field indexes across the original, reviewed and current versions. These counts exclude composite indexes. Older receipts, protected declarations and unverifiable originals show file status only. The comparison never merges files.
4. Use **Copy save ID** to identify the matching backup under `.kimepop/.gui-backups/`. Verify the original files and the added file list. Preserve a separate copy of the current checkout and any later edits. Compare the reviewed originals and `added.json` with trusted version control. Rehearse recovery in the copy before changing working files. Leave any `.pending-*` staging files out of the restored source. If an interrupted project cannot open, start with the backup and version control in a separate folder. Check stored data independently.

### Recover reviewed files into a separate folder

Stop editors and keep an independent copy first. Open the original source folder directly in the desktop builder. In **Project tools → Source history**, inspect the latest unconfirmed save and compare the files.

1. Choose **Review recovery**. Check the project name, save ID, number of affected files and total size of the copy in files. A changed original or invalid backup blocks recovery.
2. Choose **Choose folder and copy** and select a private parent folder outside the project. The host creates a fresh `Kimepop-<attempt>/source` inside it. It restores the previous versions of reviewed files in the copy, leaves out planned additions and preserves unrelated source edits. No existing folder is replaced.
3. If the response is lost, choose **Check copy status** or reopen the same save. If you see **Verify copy**, choose the same parent folder. The host checks the file set, contents and permissions without sending a second write. A mismatch leaves the outcome unknown. Keep the files and investigate instead of repeating the operation.
4. Open the recovered folder separately. Check dependencies, local secrets, database settings and version history. A confirmed copy leaves the original save unconfirmed and the original files untouched.

If a missing declaration prevents opening the project or the host lacks a desktop picker, use either CLI from the original Go, Node.js or workspace directory with the same private console home. The commands read the original operator’s local history. Choose one launcher for the following steps.

| Task | Go launcher | Node.js launcher |
| --- | --- | --- |
| List recent saves | `kimepop-go source-history` | `kimepop source-history` |
| Compare one save with current files | `kimepop-go source-history --id SAVE_ID` | `kimepop source-history --id SAVE_ID` |
| List older saves | `kimepop-go source-history --before SAVE_ID` | `kimepop source-history --before SAVE_ID` |
| Recover an unconfirmed save | `kimepop-go recover-source SAVE_ID ../recovered` | `kimepop recover-source SAVE_ID ../recovered` |

Replace `SAVE_ID` with the ID from this folder’s history. Use only one selector per request. Both launchers use the local console’s source journal. For these two commands the Go launcher requires Node.js and a matching Kimepop CLI installation. Install it outside the project or set `KIMEPOP_NODE_CLI` to the absolute path of a trusted installation’s `bin/cli.js`. A relative path or mismatched designer is rejected. There is no automatic installation or fallback to a different CLI after a rejected selection.

For an unconfirmed save, choose a new, private destination outside the original tree. The command matches the signed-in operator’s private receipt to the backup and file list, restores reviewed originals, omits planned additions and verifies the copied bytes and modes. A missing reviewed file can be recovered. A changed reviewed file requires manual reconciliation. Other source files reflect their current state. This is a source copy only. Check excluded files such as private settings, keys, dependencies, databases and Git history separately. Check the file count in the receipt. Never run a directory marked `.recovery-incomplete`. Reopen the copy, compare with version control and run the application checks before any replacement. Nothing in this command switches folders or restarts a service.

The private history starts with reviewed saves made through a supporting host. It excludes CLI writes, archive downloads and edits made outside the builder. It stores action, time, save ID, counts and fingerprints. The browser receives status, counts and the save ID without source text or private paths. Keep the console home outside the checkout. If the host cannot record the attempt, it stops before publishing source. A later confirmation failure can leave an unconfirmed receipt for inspection.

## Check a new project archive

Open **Overview → Project summary → Generation history** on a valid draft. The drawer shows requests for the exact current design among the last 32 generations in this tab. Editing a field can hide earlier results. Reopening the same design in that tab shows them again. This activity list uses session storage and clears when the tab session ends. If storage is blocked, results last only until reload.

**Archive received** means the browser received a ZIP with the expected opening and closing records. Compare the byte count with the downloaded file and verify the extracted project before using it. Browser history cannot establish that the download was saved or that every entry is intact. For **Outcome unknown**, choose **Check status**. This asks the local builder about the original request once and never submits a second generation. **Prepared without transfer** means the builder completed the archive but the tab did not receive a complete file. The builder cannot redeliver this ZIP from its status record. The activity list keeps an opaque design fingerprint, request time, outcome and received byte count. A pending request retains its lookup ID. It stores no source, archive contents or build error details.

## Evidence

`gui/source-ownership.js` protects tracked, modified and untracked human source during project and transfer review. A missing authored policy blocks replacement by a fresh generator default. Generated output with its expected ownership markers remains regenerable. `gui/module-transfer.js` owns the source inspection and verified recovery path. The draft planner and dialogs live in `gui/web/module-transfer.mjs` and `gui/web/module-transfer.js`.

| Contract | Result | Evidence |
|---|---|---|
| Source regeneration | Met for tested files | `source-owner-red.log` then `source-owner-final.log`. Modified handlers, local access decisions, business logic, domain rules, events, integrations, tests, configuration, migrations and README content survived reviewed changes and two CLI regenerations in both languages. The authored authorization test still rejected the unprivileged caller. |
| Draft ownership | Met | `transfer-plan-red.log` then `transfer-plan-green.log`. `transfer-alias-red.log` and `transfer-alias-green.log` include a prefix equal to another original polymorphic target. |
| Source move and restore | Met for compatible consumer services | `transfer-workspace-red.log`, `transfer-undo-red.log` then `transfer-undo-rerun.log`. Real service files, manifests, generated Go module builds, Node schema loading and byte comparisons after regeneration. A synchronous fixture process previously stalled a local connection. The test now awaits child processes. |
| Static compatibility checks | Met | `transfer-boundary-red-host.log` and `transfer-boundary-green.log` cover invalid actor declarations, case collisions and shorthand relationship diagnostics. The earlier `transfer-boundary-red.log` failed during an unrelated host integration and proved no behavior. |
| IAM catalogue regeneration | Met | `registry-red.log` and `registry-green.log`. An unmodified Go registry can update when a consumer changes. An isolated render from the original specs must first match the old registry byte for byte. A manual entry blocks the replacement. |
| Browser workflows | Met | `transfer-undo-ui-green/` for Chromium and `transfer-undo-webkit/` for WebKit. The tests inspect an exported Go workspace and change a real generated Node workspace. |

## Simple UX checks

The screenshots in each browser evidence folder use `1440-light`, `768-dark`, `768-forced` and `320-dark`. The last uses 200% root text size. Reduced motion was requested. Forced colors are browser emulation.

| Check | Result | Method and observation |
|---|---|---|
| B1 | Met | `source-consequences-*` and `source-rollback-*` show uniform surfaces. The expanded file list no longer pushes the outline past the dialog. |
| B2 | Met | `draft-transfer-*` and `source-selection-*` use the shared owner picker. Pointer selection, cancellation and keyboard dismissal retain the selected destination. |
| B3 | Not applicable | No view, period or filter segments were added. The action and destination are form values. |
| B4 | Met | The browser checks the visible dialog, labels, headers, actions and page at all four settings. The earlier `source-ui-filter/` run found a four-pixel overrun on the expanded file list. |
| B5 | Met | `draft-review-*` and `source-rollback-*` pair the named change and counts with the existing full-width review and action regions. |
| W1 | Met for the tested return paths | Back from source review restores the prior destination. Reload, Ctrl+K and rail search select the intended copy. |
| W2 | Met | Duplicated names resolve by owner and ambiguous links expose no edit button. A separate session cannot restore a move. |
| W3 | Met | Escape and Keep editing retain the new service. Validation preserves the prefix field, and Back preserves the source choice. |
| W4 | Not applicable | Transfer review accepts no user-supplied file path or file contents. The server reads two members of the selected workspace. |
| W5 | Met | Author edits, missing files and stale backups prevent unsafe writes. A confirmed restore returns the original revision. |
| W6 | Met | The browser drops a real apply response after server success. A status check after reload resolves the same attempt. Exactly one apply request was observed before rollback. |
| W7 | Met for one named family | The reviewed names, child count, file list, final ownership and separately confirmed restore match the manifest. There is no bulk-selection queue. |
| W8 | Not applicable | No report export changed. ZIP inspection checked the generated module declarations in both service folders. |

## Reproduction

Use an isolated GUI home, the repository's local browser-test dependencies and disposable generated-project dependencies on `NODE_PATH`. The Go executable is built into private scratch space. Each browser run needs its own `KP_EVIDENCE` folder.

```sh
go build -o "$T/go-new" ./cmd/kimepop-go
export KIMEPOP_GO="$T/go-new" KIMEPOP_GUI_TEST_GO="$T/go-new"
node --test --test-concurrency=1 tests/module-transfer.cjs tests/workspace-transfer.cjs tests/workspace-host.cjs tests/ownership-regeneration.cjs tests/gui-source-inspection.test.js
KIMEPOP_GUI_ENGINE=chromium node --test --test-concurrency=1 tests/browser/module-transfer.cjs
KIMEPOP_GUI_ENGINE=webkit node --test --test-concurrency=1 tests/browser/module-transfer.cjs
KIMEPOP_GUI_ENGINE=chromium node --test --test-concurrency=1 tests/browser/workbench.cjs tests/browser/service-authoring.cjs tests/browser/service-profiles.cjs tests/browser/services.cjs tests/browser/workspace.cjs tests/browser/workspace-directory.cjs
```

The combined host gate passed 29 of 29 in `ownership-registry-final.log`. Both final browser runs passed 2 of 2 in `transfer-final-chromium/` and `transfer-final-webkit/`. The adjacent suite initially hit an unavailable workspace dependency during integration. After that dependency landed, `transfer-adjacent-recheck/` exposed the IAM registry regression. The correction passed the directory checks and all 34 adjacent tests in `ownership-adjacent-final/`.

For the read-only history checks, run the following in the same local environment. The last command requires two trusted earlier CLI snapshots at absolute paths and runs only the supplied languages.

```sh
node --test --test-concurrency=1 tests/source-files.cjs tests/gui-source-receipts.test.js tests/source-history.cjs tests/source-recovery.cjs tests/source-recovery-copy.cjs
KIMEPOP_GUI_ENGINE=chromium node --test --test-concurrency=1 tests/browser/source-history.cjs tests/browser/source-recovery.cjs tests/browser/source-recovery-copy.cjs
KP_PRIOR_GO_CLI="$T/older-go" KP_PRIOR_NODE_CLI="$T/older-node/bin/cli.js" node --test --test-concurrency=1 tests/integration/source-upgrades.cjs
```

Cross-runtime source moves, automatic transfer of custom code between incompatible projects, data cutover, automatic rollback across host restarts and a general three-way merge remain outside this verified path. Existing CLI force behavior is unchanged. No production approval is implied.

### Read the comparison before saving

When a path was included in the latest confirmed save, the file review compares its saved bytes and permissions with both the current and proposed versions. It distinguishes an unchanged original, a proposed return to the saved version that would replace local edits, and a proposal that differs from both. Check the local edits before replacing them. No text is merged automatically. New paths and paths outside the checkpoint have no comparison. After an unconfirmed save, check Source history first. A comparison never bypasses the source revision or ownership checks.

A stopped save can leave a mixture of old and reviewed files. The host checks the latest non-rejected publication before starting a review and again before applying it. A mixed, edited or unverifiable pending batch blocks new work. Inspect **Source history** and recover the previous version in an unused folder. Check any local edits separately. Reading history never rewrites your checkout. A complete match to either the previous or the reviewed files allows a new review without claiming that the earlier request was acknowledged.
