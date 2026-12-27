# Testing generated APIs

Use the local editor for a generated Go or Node.js project. Open **Server** and start the development service on a disposable database. Connect a test account in the same service, then open **API testing** (`?view=api`). The project must be open through the local console session. A browser link on its own does not grant access.

## Check one endpoint

1. Choose the module and endpoint. **Documentation** describes the current project. **Swagger** opens the running service's own interactive documentation when available.
2. Supply path IDs and query parameters. Guided fields use the declared contract. Switch to the raw query for parameterized examples such as `limit={{size}}`.
3. Open **Request options**. Enter environment values as JSON, for example `{"size":5}`. Reference values as `{{name}}` in path, query, header or JSON values. A variable occupies a whole value. Use `Accept-Language`, `If-Match`, `If-None-Match` or `Prefer` once each. Authentication has its own control.
4. For a read, use the current session, an anonymous request or a temporary test bearer. Alternative profiles require authenticated mode. A temporary credential applies only to that read or test run. It never replaces the active session. When testing writes, use the active account and confirm the specific request.
5. Choose **Send request**. Check the status, duration and response. The console redacts protected fields. A successful response alone does not demonstrate the intended business outcome.

## Verify the error format

Open **Request options** and select **Request problem details** on a regular API request. The console sends `Accept: application/problem+json`. Keep `Accept` out of the headers editor. The checkbox supplies the only allowed value, including in saved collections. File transfers keep their existing format.

To try it on a service that requires sign-in, select a protected GET route and choose **Anonymous**. Send the request and check for HTTP 401 and **Problem details verified**. The console checks the media type and the six response members before discarding the error text and field paths. An older service may display **Problem details unavailable**. Clear the checkbox to use its existing JSON errors.

Save an **Error without data** check to require this format on future runs. A mismatched status, missing or extra member, ordinary JSON response or protected field fails the check. Positive assertions keep their usual meaning. See [Error responses](PLATFORM-ERRORS.md) for direct requests, upgrades and limits.

## Test a file write

1. Open **API testing** on a disposable test project. For a Go module with file uploads, choose the **POST** on the record’s `/files` route. For an upgraded Node.js module with record read, update and attachment routes, choose the individual **PATCH**, then **Stored file**. Select an empty, public `file`, `image` or `document` field. Image fields require an image.
2. Enter the record ID or supply its placeholder through **Request options → Environment values**. Choose **Upload file** and select one synthetic file. Check its type, size, destination and retention before choosing **Store file**. The console saves a private version using the project’s File storage policy. Repeating a name creates a separate version. This step leaves the service record unchanged.
3. For a new Node.js version, choose **Grant access**. Verify the file, record and module. Enter the exact ID of the user who will send the request. Confirm the grant separately. Access lasts 15 minutes for that user and record on this server. **Granting access retains the private version indefinitely**, including after revocation. A grant alone leaves the record unchanged.
4. Choose **Send request**. Review the target, file name, type, version and byte count. For a reference, check the destination field and current record version. Confirm **Send POST** or **Send PATCH**. The host rechecks the digest. The Go service receives one multipart file. The Node.js service receives a JSON reference to the granted version and checks authorization before updating the empty field. If the record has changed, review it again.

To reuse an existing version, open **Choose stored file**, select the version and choose **Use file**. Node.js requires an active grant. Manage existing grants and verification in **File storage**. **Remove file** clears the current selection and keeps stored versions. Switching the field or body mode also clears the selection. An unsent JSON edit stays in the editor when switching modes.

If the browser loses a reply, choose **Check status**. For an interrupted console upload or grant, return to the file request and choose **Use recovered version**. Re-enter the record ID after reload and review the grant before submitting. If the host confirms that a request has not arrived, **Cancel unsent request** can block its late delivery. A service write has its own receipt. Checking a receipt never repeats the write.

**Save request** keeps the route, public field where applicable, variable names, access profile and labels. Use non-sensitive names. File selections, file contents, raw IDs, credentials and request values stay out of the template. Open it again in **Collections** and supply fresh values and a file version. A collection run skips these manual writes. The editor supports one managed version per request. It does not send arbitrary multipart fields, local file paths or remote URLs.

## Exercise a collection

- In **Collections** (`?view=api&studio=collections`), choose **Generate checks**, select a module and name the collection. The generated reads verify a list of records, anonymous denial when applicable and a random missing ID where a detail route exists.
- Select **Check an existing test record** to verify the returned ID matches a runtime `recordId`. A declared attachment list adds a file-list check and, in authenticated mode, an anonymous denial. For negative access tests, choose a different restricted or expired credential and supply it only when running.
- To add a custom request, choose **Save request** on the request page. Name the request and collection. A read assertion checks the expected status and a public response path such as `data`, `data.0.name` or `data.productId`. Choose the content check. Exact value and array length use a named variable supplied at runtime. Every denial must include a structured error with no application data. The tester checks returned private fields before redaction.
- **Run collection** lists the selected reads and their conditions before execution. Supply run variables and any temporary bearer. The runner validates every selected route and binding before the first call. It executes GET requests sequentially. Saved write templates always require individual review and are counted separately. Reads have a seven-second request budget within a 40-second collection budget.
- Check the pass and failure counts, then choose **Open run report**. Compare the expected check with the received status. An HTTP 200 can still fail an array length check. For a failed check with a matching saved template, choose **Inspect request** to reopen the endpoint. This does not send a request. Enter fresh environment values and credentials before testing again.
- **History** (`?view=api&studio=history`) shows the latest 50 runs. Open a report for the status, assertion, timing and reason for each result. **Download report** exports that run's metadata as JSON, including failures and manual skips. Requested data and raw responses are excluded.

## Move between services

Open an authorized member from the services workspace. **Explorer** (`?view=api&studio=explorer`) lists the workspace's generated endpoint paths in groups of 20. Filter by service and module, then search by method or path. Changing service refreshes the module list. Opening a row rechecks membership and revision, resolves that service's configured API prefix and opens its own editor. It sends no API request and transfers no request values or credentials. Browser Back restores the directory filters, search and focus. If a previously selected module was removed, use **Show all modules** to recover without switching services. Direct service sessions and isolated tenant sessions do not inherit a parent workspace grant.

## Storage and recovery

The local project console stores names, generated routes, placeholder bindings, profile names, assertions and summary evidence under its private state directory. The library is shared within the local project and tenant scope and keyed by the project path, tenant, service purpose, issuer and audience. Give templates descriptive labels without secrets or real record identifiers. Credential values, run values, raw bodies and file bytes do not belong to saved plans. Keep up to 25 requests per collection and 250 per library.

A revision check and exclusive writer protect concurrent changes. After a confirmed conflict, refresh the library and inspect the current version before editing. If a save, removal, generation or run loses its response, choose **Check status**. The editor keeps the same receipt ID through reload. If the operation is confirmed and the report fails to load, choose **Check status** again. This retrieves the result without repeating the operation. The latest 500 receipts are retained. If there is no receipt, inspect saved requests and history before choosing **I checked the library**. Removing a request leaves its past run evidence intact.

## Check API request limits

1. Open the service, stop its managed server and choose **Environment → API request limits**. Enter requests per minute for a user, an endpoint or a tenant. Leave a box empty to omit that limit. Review the additions and removals before saving. Restart the service to use the new policy.
2. In **API testing**, send a permitted list request twice with a per-user limit of one. The first read should succeed. The second should return HTTP 429 with `RATE_LIMITED` and a `Retry-After` header. A different authorized user should still be able to read unless a shared endpoint or tenant limit is exhausted.
3. Restarting a worker does not reset an open window. If the console loses the save response, choose **Check status** to retrieve the receipt. When the launch environment supplies a policy, edit it there. Remove a conflicting local policy explicitly before starting the service.

For a service started outside the console, set `KIMEPOP_TRAFFIC_POLICY` in its trusted environment. For example, `{"perUser":30,"perEndpoint":90,"perTenant":300}` limits requests over one-minute windows. Generated Go and Node.js module routes charge all applicable counters together. The endpoint scope groups record IDs on the same route. A service without a tenant uses a shared tenant budget. Node.js uses the verified user ID and the configured deployment tenant. MongoDB requires transactions. When counter storage is unavailable, the Node.js service refuses to dispatch the request.

The three controls cover generated module routes. Auth endpoints, custom routers, documentation and infrastructure probes have separate protections. Node.js refuses unsupported policy keys at startup. Go also has service-principal and resource controls. Upgrade older generated runtimes before using these settings. Use a dedicated test service for low limits.

## Verification and limits

Build the Go CLI to a private `KIMEPOP_GO` path and provide the generated service dependencies and Playwright via the local test environment. Run from the repository root.

```sh
go build -o "$KIMEPOP_GO" ./cmd/kimepop-go
node --test --test-concurrency=1 tests/api-studio.cjs
node --test --test-concurrency=1 tests/request-limits.cjs tests/request-limit-settings.cjs tests/browser/request-limits.cjs
KP_OPERATIONS_LIVE=1 KIMEPOP_GUI_TEST_GO="$KIMEPOP_GO" node --test --test-concurrency=1 tests/browser/api-workflow-access.cjs tests/request-limits-live.cjs
node --test --test-concurrency=1 tests/browser/api-studio.cjs tests/browser/api-workspace.cjs
node --test --test-concurrency=1 tests/studio-uploads.cjs
KP_OPERATIONS_LIVE=1 KIMEPOP_GUI_TEST_GO="$KIMEPOP_GO" node --test --test-concurrency=1 --test-name-pattern='saves a manual file|Studio uploads a local version' tests/browser/api-studio.cjs
KIMEPOP_GUI_ENGINE=webkit node --test --test-concurrency=1 tests/browser/api-studio.cjs tests/browser/api-workspace.cjs
```

The service tests generate disposable SQLite projects, create a test record, exercise distinct signed credentials, verify passing and deliberately failing checks against live HTTP responses, compare exported results with stored metadata and retrieve the exact uploaded Go attachment bytes. The browser tests interrupt a completed run's response, interrupt the next result lookup and reload between attempts. They verify one submission and a matching report ID. A separate case prevents a request from reaching the host and checks manual reconciliation. The workspace tests include a nondefault API prefix, invalid parent grants and browser history.

Generated reads do not automatically provision accounts, mint credentials, mutate business data, replay workflow actions or inspect private tables. A reviewer must supply relevant accounts for assignment, organization, tenant, purpose and revocation cases. Test database effects, event delivery and concurrent changes separately in isolated service fixtures such as the [service integration tests](PLATFORM-INTEGRATIONS.md). Both CLI launchers use the same existing-project console. No independent command-line suite runner is bundled with this interface.

### Follow an operation between owners

Save the workspace architecture before relying on a permanent operation reference. **API testing → Explorer** shows an Operation ID built from the persisted module UUID, method and route below the module mount. Search for the ID or the public path. A move changes the owner and sometimes the URL. The operation ID follows the module. Parameter names and prefixes are excluded from the ID. A new verb or a new custom subpath represents a different operation. Existing OpenAPI names and method/path addresses are unchanged.

A legacy workspace lacking saved identities, or a workspace with membership drift, continues to use route addresses until its architecture has been reviewed. A duplicate identity prevents selection. Opening a request still checks the actual service, module, source revision and route, including that service's API prefix.
