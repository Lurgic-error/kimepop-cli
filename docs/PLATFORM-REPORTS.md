# Review requirement evidence and prepare a project report

Open **Architecture → Project catalogue** in a design or source workspace. Use **Requirements** to find gaps for a particular service or feature. **Documentation** covers the entire project, even if the requirements list is filtered.

## Link the check you want to review

1. In the source workspace, open the owning service's [API Studio](PLATFORM-API-STUDIO.md). Save and run a GET check for the module. Choose an assertion that represents the expected outcome.
2. In **Requirements**, add or edit the requirement. Select its service and module, choose **Load API tests**, then choose a saved check. The selected test supplies the endpoint.
3. Choose **Save requirement**. In a source workspace, review and apply the architecture changes to persist the link in `project.kimepop.json`. Saving a design alone keeps a draft.

Loading tests and reviewing evidence only read saved results. They never start a service or issue a new request to the application. A design opened without its source workspace cannot resolve saved tests.

## Record an exception

Use **Assessment → Not applicable** when the requirement falls outside this project's scope. Choose **Blocked by external dependency** when another party or service must act before you can verify it. Enter the responsible team or role in **Owner** and explain the decision in **Reason**. A timeout or error response never sets an external blocker automatically.

If the requirement already links to a saved check, review its evidence before choosing **Unlink test**. The check remains in API Studio. Save the requirement, then review the architecture changes in a source workspace. Both the decision and reason appear in the review and full report, so keep private values out of the reason.

To remove an exception, change **Assessment** to **Assess from evidence** and save. You can link a current check again. Without a linked check the requirement returns to **Not verified**. Existing requirements continue to use this default.

## Share a list of gaps

Use **Find requirements**, check the matching count and choose **Review evidence**. The drawer captures the matching requirement IDs, including rows beyond the first 50. The project profile and count identify the scope. To review every requirement instead, open **Documentation → Review evidence**.

| What you see | What to do |
| --- | --- |
| No linked test, missing test or changed endpoint | Edit the requirement and choose a current saved check for this service and module. |
| No run or stale evidence | Run the saved check in API Studio on the current source revision. |
| No HTTP response | Inspect service readiness and the saved run before running the check again. |
| Lookup unavailable | Check the service workspace and retry the lookup. |
| Review unavailable | Check the selected project and your access. No file is offered while the review is blocked. |
| Response recorded | Inspect the HTTP status and assertion. Open **Evidence IDs** to compare the test, run, revision and time with API Studio. |
| Not applicable | Review the owner's decision in the full report if the project's scope changes. |
| Blocked by external dependency | Follow up with the owner about the dependency. Keep the requirement in the gap list until it can be checked. |

**Gaps** lists applicable requirements without a usable saved response, including external blockers. **All** also includes requirements marked **Not applicable** and current responses, even when an assertion failed. The switch appears when both groups exist. An expected 401 can pass a test of access denial. Zero gaps means every applicable requirement in the review has a current response. Read the assertions separately.

**No applicable requirements** means every matching requirement was marked **Not applicable**. The download includes these decisions with zero recorded responses.

**Download CSV** and **Download JSON** include every row in the displayed scope. Check the count before sharing. Both formats identify the review, project, profile and requirements. The diagnostic files omit owner names, reasons, criteria, request and response bodies, and raw errors. Treat the remaining service names, routes and identifiers as project information.

During lookup, **Hide review** keeps the original selection while you change the search. Use **Show evidence review** to return. **Retry lookup** reads saved results again for those IDs. **Cancel review** discards pending results and produces no download. Close the drawer to start a new selection. Leaving the page discards the review.

## Prepare a full report

Use **Documentation → Prepare report** after adding a requirement. The report captures the displayed design and requirements when preparation starts. It reads the linked checks for each service and verifies that the saved reviews still match those runs. Each saved result carries its own time, run ID and source revision. If the design or saved checks change, prepare another report. **Cancel report** stops preparation and discards late replies. Leaving the page also discards the pending download.

**Design only** uses projected routes. **Design with generated routes** includes the selected source catalogues. **Design with saved API checks** includes matching results from API Studio. All three include archived items. A report cannot confirm the schema or code running on a deployment.

If a linked test is missing, ambiguous, invalid or stale, correct it before exporting the report. **Review evidence** identifies affected requirements. If the service, module or field identities disagree with the project record, reopen the current source and reconcile ownership first. A failed lookup removes the earlier download buttons.

**Linked results** counts requirement rows with a saved result, including runs that received no HTTP response. **Distinct checks** counts each saved test once within its service. If two requirements link to one check, the report shows two linked results and one distinct check. The assertion and requirement columns have different meanings.

| Evidence | Assertion | Requirement |
| --- | --- | --- |
| No linked test or no HTTP response, with no declared exception | Not verified | Not verified |
| Owner identified a requirement outside the project scope | Not verified | Not applicable |
| Owner identified an external blocker | Not verified | Blocked by external dependency |
| Recorded response failed the check | Not met | Not met |
| Recorded response passed the check and a local review is missing or withdrawn | Met | Partially met |
| Recorded response passed and the developer confirmed all criteria for this version and run | Met | Met |

A single endpoint check covers only part of the acceptance criteria. The report grants no release authority.

### Review local acceptance

In a source workspace, save the architecture and resolve ownership changes first. Set an owner and acceptance criteria on the requirement and link a current passing API Studio check. Under **Documentation → Prepare report → Requirement results**, select **Review acceptance**. Inspect the recorded assertion, verify all criteria independently and choose **Source inspection** or **Manual test**. Confirm the criteria only after completing that work. **Record acceptance** refreshes the report. **Withdraw acceptance** restores the partial result and retains the previous decision in the local history.

The private builder stores a review against the exact saved project revision, requirement, service scope, source and run. Changing any of them requires a new review. The four report formats include the latest recorded method, time and receipt ID for each reviewed result. Transferring a design does not transfer a review or give another user an application role.

If the response is lost, select **Check status**. After a reload, prepare the report in the same tab and use **Check status** for that requirement. The check reads the saved receipt without repeating the write. A newer review can supersede the earlier decision. Always use the newly prepared result to see the current verdict.

The full report includes criteria and ownership information. CSV contains the requirements matrix. HTML, Markdown and JSON include all sections. To create a PDF, open the HTML file and use the browser's print command.

## Read the API reference

Start with **API coverage**. Check the service, route count, number of modules with routes, prefix and source revision. A prefix such as `/sales/v4` belongs to that service. The project release version is separate.

| Source | What it means |
| --- | --- |
| Design projection | The report uses `/api/v1` and the declared business operations, names and route overrides. Generated IAM presets and runtime extensions require source. Use this view when drafting or when unsaved module edits differ from the source. |
| Generated catalogue | The local console read the generated module documentation and applied the configured service prefix. This works with a stopped service. An unavailable or inconsistent source read stops the export. Reopen the service or workspace and check access before trying again. |
| Managed extension | The route depends on console features in the selected runtime. Check the corresponding record permission and any file grant. |

Find a method and path in **API reference**. Supply each path parameter in braces. Review common query parameters, public request fields, the body format and required permissions. An account can also be subject to record, field, tenant and purpose restrictions. A development authentication setting describes the local environment only. See [API testing](PLATFORM-API-STUDIO.md) for the separate Go multipart and Node.js managed file workflows.

Use **Operation ID** to match a route to the workspace endpoint directory or to a previous report. Kimepop combines the module ID, method and path after the module mount, replacing parameter names with `{}`. Renaming a draft module, moving it to another service or changing the API prefix preserves the key when its module ID and operation remain the same. A different method, operation path or module ID creates a new key. Generated IAM routes without a project module ID have no key. For requests, always use the current path and permissions. The service’s OpenAPI `operationId` follows its generator's naming rules.

The reference summarizes module routes. It omits private field inputs, example values, request bodies, credentials and connection details. It does not enumerate framework sign-in or health routes, every validator or all response variants. Keep exported service names, paths and grant names within the project. If a module has no route in the catalogue, check its generated documentation. Open the running service’s `/docs` for its full advertised schemas and use an authorized test to establish actual behavior.

## Read the catalogue and service checks

- **Service catalogue** separates business module counts from the generated IAM modules. **Module catalogue** lists each business module’s service, archived status and stable IDs. Use both IDs to distinguish same-name modules in different services.
- **Database dictionary** describes the fields in the design. Restricted fields have an access label and omit nested details. The dictionary omits record values, field defaults and custom action assignments. **Workflow definitions** lists states, transitions and rule IDs. **Operation permissions** lists declared or default grants. Check assignments and effective access in the running service.
- **API operations** lists collection segments and actions from the design. **System architecture** and **Integration catalogue** describe declared connections and their status. For delivery history, inspect the owning service.
- **Project guide** and **Service checks** provide instructions. Before running a command, verify the service folder and use an isolated test configuration. The offline migration preview can show a document contract even on an SQL-backed Node.js service. Review physical indexes and the live target separately. See database review, [source ownership](PLATFORM-OWNERSHIP.md) and [recovery procedures](PLATFORM-CAPABILITIES.md#recover-the-right-layer).
