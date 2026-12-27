# Follow a field into generated source

Open a generated service project and choose **Schema**. Search for the qualified name, such as `crmSurvey.rating`, and press Enter. Choose **Inspect selection**. The side panel keeps the selected field on the diagram. Its controls switch to one section picker on a narrow screen.

## What each view means

- **Definition** identifies the current service and selected module or field. Edit settings and Open fields use the existing validated editors.
- **References** shows module-local links and generated parent references. It identifies list storage, requiredness and configured delete and archive policies. A list of reference IDs does not create a junction table.
- **Indexes and API** shows the draft's indexes, path segment, permission overrides and custom actions. A separate list shows the saved module's generated methods, exact configured paths and documented grants. A grant in the list is a requirement. The service still checks the account, tenant and record when you send a request.
- **Changes** compares the saved source snapshot with the draft and identifies the baseline revision. **Recent edits** lists the settings changed for that field or module in the current [edit history](PLATFORM-EDIT-HISTORY.md). A pending edit is local. Saved source alone cannot prove that a running database matches.
- **Generated code** stages a private regeneration and shows saved and proposed public declarations. A supported generated Go module uses `module_gen.go`. The Node.js model uses `_generated/schema.js`. Copy a declaration or its changes independently.
- **Migration plan** shows the difference between the saved and draft offline plans for Go, including operations naming the selection. Saved and draft totals cover the service. The matching additions and removals are a subset. Review the full plan for dependent and indirectly affected objects. Node model indexes are not evidence of SQL statements, so the SQL panel explicitly reports when the preview is unavailable.
- **CLI declaration** follows the workspace's current CLI preview. A browser-only draft can show the commands without inspecting a source folder.

For an index walkthrough, open field settings, select **Indexed**, apply settings and finish the edit. Search for the same field and inspect **Changes**, **Generated code** and **Migration plan**. In **Review files and SQL**, check the file list, comparison and any separate documentation refresh. Cancel, then use **Undo** on Schema. Reopening the same field should now show the original declaration. Applying source edits and applying a database revision are separate actions.

## Compare a previous module specification

1. Open a saved service. In **Schema**, search for the module or one of its fields and select **Inspect selection → Changes → Compare specification**.
2. Confirm the module name and saved revision. Choose one public UTF-8 JSON file up to 256 KiB. For a Node.js service you can also select its static `.spec.js` declaration. Use a previous version of the same module. Only use a file appropriate to share with this local console.
3. Choose **Compare with saved module**. The console compares the whole module as it exists on disk. It excludes pending edits and reads no records. The list shows changed paths, the kind of change and whether it needs review. Longer lists can be filtered by path. Check migrations and dependent clients separately.
4. Use **Remove previous file** to clear the selection or **Back to changes** to return to the field. Leaving the comparison discards that file selection. If the project changed during review, reopen the saved project before comparing again.

The host checks the project session and source revision. For Go, the host runs the native command in a private temporary directory and deletes it afterwards. Node.js reads literal declarations using the CLI comparison code. The inspector rejects protected, imported and executable definitions. Results contain paths and compatibility decisions. File values, examples and defaults stay out of the report, URL and draft.

For a public JSON baseline in the service directory, run `kimepop-go spec-diff claim previous.json` or `kimepop spec-diff claim previous.json`. On Node.js the baseline is the JSON object from the older declaration. An incompatible change prints a report and returns a nonzero status. A missing or invalid input is an error.

## Open a saved endpoint

1. In **Indexes and API**, choose **Open in API testing** for the desired method. The inspector checks the current service session, source revision, path and grants again. The tester opens a blank request without sending it.
2. Review the request in API testing. Browser Back returns to the same field and endpoint. If the source changed, reopen the project and inspect the new declaration. Finish or cancel inline edits before leaving the canvas.
3. You can also press Ctrl+K or ⌘K and search for “API Studio”, “API suite” or “API collection”. Search for “Swagger” to open the API documentation. Press ? outside an input for shortcut help.

Browser drafts and new fields have no saved endpoints yet. Managed IAM modules direct you to the identity tools. The inspector lists generated API documentation for the module, excluding auxiliary console routes. It does not start a service or scan a live network. Use a running local project in **API testing** to execute a request.

## Ownership and safety

The authenticated source endpoint `POST /review` accepts an optional `inspect` object with `module` and an optional `field`. Selection is resolved against the staged design in the current service. Unknown objects, arrays, arbitrary path keys, a stale revision and non-generation tasks are rejected. The read-only response contains no apply identifier. It preserves a pending reviewed change. Files and the revision are checked again before returning. A browser rejects mismatched service, selection or revision data.

Only static Node JSON exports with supported comment or strict-mode prologues and exact shipped IAM presets can be opened through this path. Authored custom code stays in the project. The preview excludes protected declarations, unsupported model syntax, invalid text, large and binary data. It is intentionally conservative. An unavailable excerpt is a reason to inspect the project on disk, never proof that a file will not change. The preview is bounded to 256 KiB per source file, 64 KiB of text per comparison and one combined comparison budget. Paths, action and comparison availability remain visible when an excerpt is withheld.

**Recovery** starts with the source review. An apply receipt belongs to its original session and revision. Use **Check status** after a lost response. A confirmed source backup can restore the files captured by that review. Editor undo does not reverse a disk commit or a database migration. If a concurrent edit changed the source, reopen and compare before staging a new review. Never retry an uncertain write as a new operation.

## Local checks

The working tree was based on `768c9690a848`. Tests used temporary generated services and loopback-only browser sessions. No customer project, live production database, repository push or release was involved. Evidence lives under `completion/platform/source-inspector/`.

```sh
go build -o "$W/go-current" ./cmd/kimepop-go
export KIMEPOP_GO="$W/go-current" KIMEPOP_GUI_TEST_GO="$W/go-current"
node --test --test-concurrency=1 tests/gui-project.test.js tests/gui-project-naming.test.js tests/gui-source-receipts.test.js tests/gui-source-inspection.test.js tests/designer-review.test.js
node --test --test-concurrency=1 tests/gui-source-receipts.test.js tests/gui-source-inspection.test.js tests/designer-review.test.js tests/browser/source-inspector.cjs tests/browser/source-changes.cjs
KIMEPOP_GUI_ENGINE=webkit node --test --test-concurrency=1 tests/browser/source-inspector.cjs
```

Use a private GUI home and separate `KP_EVIDENCE` folders per browser run. Set `NODE_PATH` to the checkout and generated application dependencies where required.

| Check | Verdict | Conditions and evidence |
|---|---|---|
| Source and host behavior | Met | The initial preview incorrectly issued an apply ID. The corrected Node and Go services preserve an outstanding approval, show the generated field, reject stale revisions and preserve custom use cases or hooks across two regenerations. `inspect-red.log` and `source-backend-final.log` cover the change and 18 passing tests. |
| Access, redaction and static syntax | Met | Missing session, foreign origin, unknown field, malformed selection and injected path were rejected. Protected declarations stayed hidden. Static comments and strict prologues were retained. `inspect-private-red.log`, `inspect-static-red.log` and `inspect-static-green.log`. |
| Indexed field journey | Met | Both runtimes in Chromium and WebKit. `crmSurvey.rating` changed from unchecked to indexed. Generated source carried the index. The Go offline plan added one matching operation. The Node path explicitly stated SQL was unavailable. Undo restored the saved declaration. `source-rerun.log`, `source-webkit.log` and `go-plan.png`. |
| B1 connected borders | Met | Sampled 1120 dark and 1807 light. Definition rows, generated snippets and their headings share one perimeter. See `rerun/go-code-1120-dark.png` and `webkit/node-code-1807-light.png`. |
| B2 pickers | Met | At 320 px with a 32 px root font the picker opened, Escape returned focus and pointer selection restored References. See the draft journey in both browser logs. |
| B3 joined choices | Met | At 1120 px, ArrowRight from Definition selected Changes with the matching pressed state. Generated code and Migration plan showed their respective content. `source-rerun.log`. |
| B4 responsive space | Met | Both engines checked document, drawer and control widths at 1807 × 1315 light, 1120 × 780 dark, 768 × 900 forced colors where supported and 320 × 740 dark. At 320 the computed root font measured 32 px. See `rerun/go-code-320-dark.png` and `webkit/node-code-320-dark.png`. |
| B5 headers and values | Met | The sampled 1120 and 320 px declarations have copy actions in their headers. The plan distinguishes zero matching removals from an unavailable comparison. `go-plan.png` and `rerun/node-code-320-dark.png`. |
| W1 task return | Met | Search by qualified name, inspect, press Escape and verify focus returns to Inspect selection. Undo and reopen the same field. Both browser logs. |
| W2 identity | Met | API checks reject mismatched, stale and malformed target identities. Both runtimes keep a ready source review usable after inspecting the same draft. `source-backend-final.log`. |
| W3 draft | Met | Advanced settings staged an index, inspection preserved the draft and Undo restored the exact field proposal before any apply. `go-changes.png` and `source-rerun.log`. |
| W4 file scope | Met | Real source paths are resolved on the host. Tests compare exact generated excerpts to disk and compare authored files byte-for-byte before and after regeneration. `source-backend-final.log`. No arbitrary file upload was added. |
| W5 confirmed writes | Met | Test-only source apply, repeated receipt lookup, stale revision, read-only cancellation and unchanged author files were verified. `source-rerun.log` and `source-backend-final.log`. |
| W6 uncertain writes | Met | Chromium source receipt tests in both runtimes deliberately dropped responses and checked cancelled, rejected, applied and newer revisions. Their writes were confined to generated temporary projects. `source-rerun.log`. |
| W7 bulk decisions | Not applicable | The inspector targets one field or module. It has no selectable bulk action. |
| W8 export scope | Not applicable | The inspector copies the visible snippet. It starts no filtered export job. |

### Limits

A full repository history timeline, renamed-file matching, arbitrary authored source browsing, a side-by-side editor and live database observation are outside this inspector. The code view shows the selected generated declaration with an inline comparison where available. The source-only operation filter uses names explicitly present in the offline text. Cross-service graph navigation and deployment checks require separate evidence. Real assistive-technology and physical touchscreen tests were not run.

## Saved endpoint and history checks on 24 December 2026

Run `node --test --test-concurrency=1 tests/browser/inspector-api.cjs` with a private `KIMEPOP_GUI_HOME`, the locally built `KIMEPOP_GO` and `KIMEPOP_GUI_TEST_GO`, and the browser dependencies. Chromium, Firefox and WebKit each passed four cases. The neighboring `source-inspector`, `schema-navigation`, `field-history` and `api-workspace` Chromium suites passed 23 cases together. The saved projects were temporary Go and Node.js SQLite scaffolds with IAM and an alternate API prefix. The browser used the real console host and read the generated declarations on disk. This was a navigation test with no service requests or changes to database records.

Local evidence is in `completion/platform/integrations/inspector-api-full-{chromium,firefox,webkit}/` with logs and commands in the parent directory.

| Check | Result | Observation |
|---|---|---|
| S03.02 | Met for saved endpoints and editor history | Every documented product route and grant matched its saved service. The selected field's local history showed Indexed and removed it after Undo. |
| S03.06 | Met for command navigation | Ctrl+K, ⌘K, ArrowDown, Enter, Escape and ? opened or closed the intended destination. A draft offered project setup. See `go-inspect-command.png`. |
| B1 | Met | Removed nested frames around revision details and endpoint rows. At 768 px the first forced-color run lost the separators. System-color rows now retain them. See `node-inspect-saved-768-100.png`. |
| B2 | Met | At 320 px with 200% text, Enter opened the picker and Escape restored focus. Pointer selection switched to Changes. |
| B3 | Met | On desktop, selecting Changes replaced the endpoint list with the matching history. Back restored Indexes and API. |
| B4 | Met | At 1440, 768 and 320 px, including 200% text at 320, route actions aligned or filled their stacked row. No horizontal overflow. See `go-inspect-saved-320-200.png`. |
| B5 | Met | The selected field, draft status and saved revision remained separate. Each list item paired its method and grant with a named action. |
| W1 | Met | Back restored the schema search, field, panel and endpoint button focus. Escape returned to Inspect selection. |
| W2 | Met | Managed users and a draft-only field performed no endpoint discovery. The saved service excluded the supplier and IAM routes from the product list. |
| W3 | Met | The Indexed proposal survived the round trip. The request opened with an empty query. Undo restored the original field. |
| W4 | Not applicable | The endpoint list transfers no files. |
| W5 | Met for read consistency | Changing generated API documentation on disk blocked a stale action. Restoring the bytes and reloading recovered the exact target. |
| W6 | Not applicable | Opening API testing sends no service request. |
| W7 | Not applicable | The list has no bulk action. |
| W8 | Not applicable | The list has no export job. |
