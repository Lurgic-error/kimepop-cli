# Requesting the same error format in Go and Node.js

Generated APIs keep their existing JSON responses by default. For structured errors, select **Request options → Request problem details** in [API Studio](PLATFORM-API-STUDIO.md), or send `Accept: application/problem+json` to a generated API route. Successful requests retain their normal format. Request authentication, access checks, status codes, transactions and retry rules still apply.

## Try a protected read

Use a private local fixture with JWT authentication and a `claim` module. Set `API_ORIGIN` to its current loopback origin. This example sends no credentials.

```sh
curl --include --header 'Accept: application/problem+json' "$API_ORIGIN/api/v1/claims"
```

On an authenticated service, this example returns HTTP 401 with `Content-Type: application/problem+json`. The short description can vary by runtime or locale.

```json
{
  "type": "about:blank",
  "title": "Unauthorized",
  "status": 401,
  "code": "AUTHENTICATION_ERROR",
  "detail": "Authentication required",
  "fields": []
}
```

Use the HTTP status for control flow. `code` describes the error family. `fields` is an array of JSON Pointer strings, such as `["/name"]` for a missing required name. It can be empty. Node.js limits hints to public readable and writable fields of one matching authenticated module and uses generic descriptions. A client must not infer permission from a hint or parse `detail` to decide whether to retry. A HEAD response carries no body.

The generated middleware recognizes the explicit media type case-insensitively, optionally with a `q` value. Quality must be positive and at least as high as an explicit `application/json` choice. A wildcard alone, `q=0`, lookalike types and values inside quotes keep the ordinary format. The optional representation adds `Vary: Accept`. Prefer the single explicit header for portable requests.

## Upgrade an existing service

Back up the source first. On a clean working tree, run `kimepop-go upgrade --dry-run` or `kimepop upgrade --dry-run` and inspect the selected files. Run the corresponding `upgrade` and `generate` commands, rebuild and restart the service, then repeat the read both with and without the header. Check one allowed read and one rejected read before relying on this format.

Go installs the managed `internal/core/rest.go`. Node.js installs `src/core/utils/problemDetails.js`, and only replaces a recognized stock `src/app.js`. For a customized startup, review the upgrade diagnostic and manually adapt the existing middleware inside `createApp`, before the request context and module routes. Preserve local limits and the existing authentication and error handlers.

```js
const problemDetails = require("./core/utils/problemDetails")(config.app.apiPrefix, mongoose);
app.use(problemDetails.respond);
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(problemDetails.parserFailure);
```

The middleware formats generated error responses at the HTTP boundary, after record processing and replay bookkeeping. The parser adapter handles recognized body errors before request processing. The API profile does not standardize gateway errors, custom handlers writing arbitrary bytes, console host responses, file transfers, health checks or service link protocols. Runtime validation policies and available operations can differ. See [Go comparison coverage](GO-PARITY.md) for those differences. API Studio discards error text and fields before returning a response to the browser. Older services can keep their original response, which fails a saved problem-format denial assertion.

To revert the request behavior, clear the checkbox or remove the explicit media type. Restore the earlier source snapshot and rebuild to roll back the entire middleware change. This feature performs no database migration.

## Reproduce the checks

Use the [local GUI test dependencies](GUI.md#repeat-the-local-gui-checks). From the repository root run the commands below. The integration cases create disposable SQLite services, including synthetic grants and idempotency keys. To test an independent historical Go project too, first set `KIMEPOP_TEST_PRIOR_GO` to the absolute path of a trusted earlier Go CLI. Without it only that historical case is skipped.

```sh
PRIVATE_BIN=$(mktemp -d)
export KIMEPOP_GO="$PRIVATE_BIN/problem-go" KIMEPOP_GUI_HOME="$PRIVATE_BIN/console"
go build -o "$KIMEPOP_GO" ./cmd/kimepop-go
export KIMEPOP_GUI_TEST_GO="$KIMEPOP_GO" KP_OPERATIONS_LIVE=1
go test -count=1 -run '^(TestProblemNegotiation|TestVersionedRequests|TestRESTVersions)' ./internal/core ./internal/scaffold
node --test --test-concurrency=1 tests/problem-negotiation.cjs tests/api-studio.cjs
for engine in chromium firefox webkit
do
  KIMEPOP_GUI_ENGINE="$engine" node --test --test-concurrency=1 --test-name-pattern='API Studio opts' tests/browser/api-studio.cjs
done
```
