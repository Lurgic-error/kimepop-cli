# Combining saved designs

Open **Projects → Combine designs** at `?view=projects`. Select two or more Kimepop designer JSON files, up to 16 MiB combined. Choose one as primary, resolve service names, inspect the proposed owners, ports and integrations, then choose **Create draft**. Existing projects and files remain intact. To reverse the import, delete the new browser draft from Projects. Durable browser storage is required.

## What carries over

- Each design must pass its own reference, permission, engine and schema checks before combining. Old version 1 drafts gain a fresh architecture record in memory. Uploaded files never leave the browser. Source folders, generated spec files, ZIPs, accounts, database rows, arbitrary environment settings and local credentials are outside the accepted format.
- The result has a fresh project ID and the primary design's version and description. The operator chooses the display name. The primary service names the output folder. Service, module, field and relationship IDs persist. Definitions keep workflows, business rules, permissions, requirements, service profiles, lifecycle settings and domain labels. Original groups keep their relative positions on the map and the importer offsets overlapping groups vertically.
- Choose the identity provider's file as primary. Resolve multiple issuers, incompatible enterprise settings, duplicate IDs or explicit permission conflicts in the source designs first. An enabled or disabled integration keeps its versioned service names. Ordinary service aliases update requirement ownership. Same-named business modules in distinct services appear in review, with their owners. Shared grants cannot silently combine across an IAM boundary.
- A service empty of business modules can remain the primary service or a standalone identity provider. Each other imported service needs an owned module. The workspace planner allocates one local port per generated service starting at 3100. Review shows changed ports before creation. It makes no claim about port availability on a future host.
- The importer rechecks the combined size after reading the files. The number of available port numbers, the byte budget and the browser's storage quota limit the result. Groups of standalone designs without custom positions open on the automatic grid.
- `gui/web/design-import.mjs` stages and validates, `gui/web/design-import.js` handles three-step review, and `gui/web/app.js` and `gui/web/project-switcher.js` create one separate browser draft. The local Node asset list is in `gui/server.js`. Go embeds the same files through `gui/server.go`.

## Carry a service setup between machines

1. Open **Architecture → Project catalogue → Inspect → Edit setup** for the service. Choose an environment and select **Include**. Choose the setting names the developer will need. For Development and Testing you can also choose **Run tests**, **Run integration tests** or both. Switch environments to prepare another list. The editor retains each selection until you save or discard it.
2. Choose **Save setup**. The service entry now lists the selected environments, setting names and local test tasks. For a source workspace, choose **Review architecture**, check the named changes and apply them. For a design, use **Save design** to download the editable file. The import review identifies database defaults inherited from older files. Explicitly invalid choices block the import.
3. For a complete source handoff, open **Workspace operations** in the existing workspace, review **Export project** and download the ZIP. Extract it to a new folder on the receiving machine. Choose **Open project** and select the root folder containing `services.json`. The project record is in `project.kimepop.json`. A standalone generated project can be opened at its own root. Use **Combine designs** for designer JSON files only.
4. In **Workspace operations**, choose Development or Testing and select **Portable setup**. Choose a task to see exact service names, any matches outside the current filter and why individual services are excluded. **Use selection** checks the workspace again and updates the current screen. It runs no commands and leaves saved profiles unchanged. Configure private values locally. Use **Local setup** in Development to inspect connections, settings and dependencies. Review the test run separately.
5. To remove an environment, reopen the setup, clear **Include** for that environment and save. Confirm the names before removal. To change an owner’s generator or database, remove its declarations first and prepare the new target after the change. Renaming a service during import keeps its setup and shared deployment group.

Version 1 stores an optional `setup` on each service. It records the generator command, database and named environments. Only supported setting names and fixed test task identifiers are accepted. Stage and production profiles carry a checklist only. Database addresses, keys, arbitrary commands, local API test libraries and test results remain private. Saved workflow scenarios are part of their module declarations. Check the original library for referenced API tests and rerun them after import. The generated workspace records the actual generator version and authored-file ownership in each service’s `.kimepop/state.json`. The designer does not install a particular generator version.

Both installed CLIs accept the same saved design. Choose one command and a new output filename.

```sh
kimepop build-design commerce.kimepop.json -o node-entry.zip
kimepop-go build-design commerce.kimepop.json -o go-entry.zip
```

The Go CLI delegates design compilation to the matching local Node.js companion. Mixed-runtime generation needs both generators. Keep the original files for rollback. A new browser draft can be discarded independently. For a saved architecture edit, restore the previous declarations through a new review or reopen the prior verified archive in another directory. Neither action restores database contents.

## Evidence

`tests/portable-design.cjs`, `gui/portable_setup_test.go` and `tests/browser/portable-design.cjs` cover target checks, legacy defaults, shared deployment groups, service-specific setup, review and confirmation, blocked reads, stale source, generated archives and separate browser import. `tests/portable-generation.cjs` compares both CLI outputs, adds two authored policies, exports a source ZIP and checks the reopened project graph, generated scenario tests, grants and policies. These checks use fresh local folders. A second physical machine and a live release are outside their scope.

The earlier file picker rejected a thirteenth file. The expanded checks in `tests/browser/design-import.cjs` combine 37 files into 37 services and reopen all 111 modules in Chromium. The model checks in `tests/design-import.cjs` also cover 100 mixed-runtime designs and retain all 300 module identities across the round trip. These two checks use synthetic projects.

Working tree based on `768c969`, Node.js 25.9.0 and Go 1.26.12, macOS arm64. With private local GUI state, disposable dependency paths and a different `KP_EVIDENCE` directory per browser, the following commands passed.

```sh
go build -o "$T/go-combine" ./cmd/kimepop-go
export KIMEPOP_GO="$T/go-combine" KIMEPOP_GUI_TEST_GO="$T/go-combine"
node --test --test-concurrency=1 tests/design-import.cjs tests/project-architecture.cjs tests/project-links.cjs tests/project-report.cjs
KIMEPOP_GUI_ENGINE=chromium node --test --test-concurrency=1 tests/browser/design-import.cjs
KIMEPOP_GUI_ENGINE=webkit node --test --test-concurrency=1 tests/browser/design-import.cjs
```

Evidence is under `completion/platform/ownership/`. The initial failures are `design-import-red.log` and `combine-ui-red/`. An early browser check captured the starter draft before initialization. It now waits for the saved starter. `combine-stage-webkit/` then exposed failed focus return on cancellation, fixed and rerun in `combine-focus-webkit/`. Final results were 22/22 in `combine-final-model.log` and 3/3 each in `combine-final-chromium/` and `combine-final-webkit/`.

| Check | Result | Evidence in the final runs |
|---|---|---|
| B1 | Met | `files-*` and `review-*` show uniform panels and disclosures. No decorative edge or extra frame was introduced. |
| B2 | Met | Browser file chooser accepts multiple files. Draft details and duplicate module disclosures use the shared chevron style. |
| B3 | Not applicable | A service choosing the primary role uses a named action per file. No segmented time, filter or view choice changed. |
| B4 | Met | At 1440 light, 768 dark, 768 forced colors and 320 CSS pixels with 200% root text, visible controls, sections and dialogs stay within bounds. Reduced motion was enabled. |
| B5 | Met | `files-*` shows a removal action alongside the named file. Details span one row. The review controls stay in the shared action footer. |
| W1 | Met for this flow | Back preserves renamed services. Cancelling returns focus to the launching button, including in WebKit. |
| W2 | Met | Conflicting identities, unknown owners, stale references and multiple IAM owners fail before a write. A single IAM provider must be explicitly selected as primary. |
| W3 | Met | Escaping and keeping edits preserves the service alias. A service-name conflict is recoverable at 320 pixels and 200% text, including a 600-pixel-high viewport. |
| W4 | Met | Actual JSON files were selected, removed and replaced. Invalid JSON retained valid files. No filenames persisted in the resulting draft. The exported ZIP was unpacked into a private directory, reopened and checked against the graph, permissions, transitions and references. |
| W5 | Met | A simulated storage-quota failure produced no extra draft, retained the review and allowed a single subsequent save. The pre-existing draft stayed byte-identical. |
| W6 | Not applicable | The import is a synchronous browser-storage commit after local preparation. There is no remote write receipt to recover. |
| W7 | Met for the selected files | The review showed the exact services and ports. The generated `services.json` matched the reviewed names, runtimes and ports. |
| W8 | Not applicable | This flow creates a local workspace draft. The generated ZIP was inspected separately. No filtered record export changed. |

The tests cover fresh generated archives in separate local folders. Consolidating hand-edited source trees, merging duplicate IAM owners, preserving imported environment values and transporting production records remain outside this verified path. No deployment or external communication was performed.
