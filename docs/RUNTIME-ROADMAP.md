# Go and Node.js runtime guide

Use the register for acceptance by requirement. R01–R13 cover the original roadmap. Implementation here is limited to Go and Node.js. Additional runtimes are deferred for this work. The separate planning entries describe future work.

## Start with a relation

1. Create one SQLite or PostgreSQL service. Give it two modules, such as a warehouse and an item. Give the warehouse a required title. Give the item a required warehouse reference and an integer quantity.
2. In each module open **Indexes**, **Change storage**, **Use relational storage**, **Review storage**, then **Apply storage**. Start with the warehouse. Save the design and reopen it. Choosing storage changes the design. The database changes during migration.
3. Keep checked references within their owning service. Use distinct column names ignoring case. Check the [Node.js example and migrations](NODE-RELATIONAL.md) or the [Go example and scoped expansion](GO.md#querying-a-related-record). For a populated service, stop writers, back up, test recovery and preview the upgrade. Check the reviewed revision against a disposable copy before applying it.
4. Create the warehouse, then an item referencing its public ID. Verify that a missing parent is rejected. In Go, declare the fixed expansion and request it using `expand`. In Node.js, use [joinRelated](NODE-RELATIONAL.md#join-two-approved-pages-in-sql) to join approved pages by a checked foreign key. It verifies both versions in SQL. Node.js also supports [named HTTP expansion](NODE-RELATIONAL.md#expand-related-records-over-http) with fixed public fields. Application code can join authorized projections in either runtime.

Both approaches use typed columns and database constraints for supported scalar modules. They preserve the service envelope for framework data. See architecture and rollback. Direct table access is for the owning service and authorized maintenance only.

## Query authorized rows

For live SQLite and PostgreSQL reports, see [scoped joins, annotations, correlated subqueries and windows](ADVANCED-QUERIES.md). The examples below operate on approved snapshots.

Apply tenant, purpose, record, field and action permissions before creating each input. Query objects capture the approved scalar fields once. Build a fresh input when authorization or data changes. The operations execute on evaluation. These APIs never accept arbitrary SQL.

In a generated Node.js service, start an ES module at the project root.

```js
import { query, condition } from "./src/core/utils/query.mjs";

const approved = [{ region: "West", units: 10 }, { region: "West", units: 2 }];
const stock = query(approved, ["region", "units"]);
const totals = stock.filter(condition("units", "gt", 0))
  .groupBy("region").aggregate({ total: ["sum", "units"] })
  .having(condition("total", "gte", 10)).orderBy("-total").list();
// [{ region: "West", total: 12 }]
const ranked = stock.window("place", "rank", ["region"], ["-units"]).list();
```

In the Go service, import its generated `internal/analytics` package. Return the error to the caller.

```go
func totals() ([]analytics.Row, error) {
    approved := []analytics.Row{
        {"region": "West", "units": 10},
        {"region": "West", "units": 2},
    }
    stock := analytics.Query(approved, "region", "units")
    return stock.Filter(analytics.Where("units", "gt", 0)).
        GroupBy("region").
        Aggregate(map[string]analytics.Measure{"total": {Op: "sum", Field: "units"}}).
        Having(analytics.Where("total", "gte", 10)).
        OrderBy("-total").List()
}
```

| Task | Node.js | Go |
| --- | --- | --- |
| Compose conditions | `condition`, `all`, `any`, `not`, `filter`, `exclude` | `Where`, `All`, `Any`, `Not`, `Filter`, `Exclude` |
| Select fields and rows | `values`, `distinct`, `orderBy`, `slice` | `Values`, `Distinct`, `OrderBy`, `Slice` |
| Join a unique target by ID | `join(labels, "region", "key", { area: "name" }, "left")` | `Join(labels, "region", "key", map[string]string{"area":"name"}, true)` |
| Match a subquery | `inQuery("region", labels, "key")` | `InQuery("region", labels, "key")` |
| Combine identical projections | `union`, `intersection`, `difference` | `Union`, `Intersection`, `Difference` |
| Running total | `window("total", "running_sum", ["region"], ["day"], "units")` | `Window("total", "running_sum", []string{"region"}, []string{"day"}, "units")` |
| Evaluate | `list`, `first`, `last`, `count`, `exists` | `List`, `First`, `Last`, `Count`, `Exists` |
| Require one row | `get(condition("region", "exact", "West"))` | `Get(analytics.Where("region", "exact", "West"))` |
| Read one field as a list | `valuesList("units")` | `ValuesList("units")` |
| Index rows by a unique text field | `inBulk("id")` | `InBulk("id")` |

For an index, include the ID in the initial approved projection. Empty, missing and repeated IDs are rejected. The map holds copies and changing it never writes to the service. A single-row lookup distinguishes no results from multiple matches. Snapshot first and last use the current order including any slice.

Comparisons include exact, lt, lte, gt, gte, contains, icontains, startswith, endswith, in and isnull. Prefix a descending sort field with a minus sign. Slices exclude the end. Missing values sort last. Null join keys never match. Use `count`, `sum`, `avg`, `min` and `max` for groups. A window returns rows in the requested stable order. The other window functions are `row_number`, `rank` and `dense_rank`. Omit the measure for these in Node.js and pass an empty string in Go. Use an explicit tie breaker for deterministic running totals.

Keep inputs within 10,000 rows, 256 columns and 64 query steps across branches. A set operation or membership subquery also limits the combined input to 10,000 rows. Use exact domain arithmetic for monetary decisions. The numeric summaries use floating point. See the executable [Go](../internal/analytics/queryset_test.go) and [Node.js](../tests/queryset.cjs) examples. QuerySet parity remains open, including arbitrary annotations, correlated database queries, bulk writes and general SQL execution.

## Build administration and forms

Run `node bin/cli.js build-admin review.kimepop.json review-admin` from a checkout with a reviewed single-service design and a new output path. Follow [the hosting and form walkthrough](GENERATED-ADMIN.md). Use **Add condition**, **All** or **Any**, **Sort by**, **Group by**, **Total** and **Apply query**. Choose [This page or All pages](QUERY-SCOPE.md) to set the scope for results, groups and totals. All pages reads up to 500 authorized records. Service counts use the service's own query. Try **Design form** to reorder public inputs, set visibility and preview a reusable layout. Keep the reviewed layout alongside the service. Use --profile to select registers, public fields and actions for a build. Try a conditional step, a registered scalar component, verified attachments and a reviewed batch edit. IAM management, nested registers and protected workflow decisions remain outside the administration client.

## Run durable jobs

In Go use [jobs.Service](GO.md#schedule-jobs-and-send-notifications). In Node.js connect the generated SQL adapter to the owning SQLite or PostgreSQL database. Provision the optional queue once with a migration role and stopped workers. Keep application handlers under source control. This example assumes a service-owned `rebuild` function.

```js
const { jobs } = require("./src/core");
async function prepare() {
  await jobs.install();
}
function reports(tenant, rebuild) {
  return jobs.workers({ tenant, handlers: {
    report: async ({ id, due, progress, signal }) => {
      await progress(10);
      await rebuild({ tenant, id, due, signal });
    },
  } });
}
async function schedule(queue, firstRunMillis) {
  await queue.schedule({ id: "stock", kind: "report", at: firstRunMillis,
    tries: 3, intervalMinutes: 60, backoff: 1 });
}
```

Use a verified tenant and a stable first-run time. Call `await queue.runOnce()` from a supervised polling loop with idle delay. It returns whether work was claimed. Inspect `await queue.status()` for the outcome and history. Omit the interval for one-time work. A retry keeps the original occurrence. Deduplicate side effects by tenant, ID and due instant. Backoff starts in seconds and doubles on retries. Use `cancel(id)` or, after reconciliation, `retry(id)`. Compact completed and cancelled work with `compact(beforeMillis)` after the deduplication period. Protect all operator actions.

Node.js permits one active lease per tenant, 60 seconds per attempt, 1–16 attempts, 4,096 jobs and 8 MiB per queue. The lease signal is cooperative. A failed or expired attempt can leave external effects. Keep required deliveries in an outbox and use idempotent consumers. No HTTP worker management endpoint is installed.

## Cache, localize and extend

- Use a scope key containing the service, tenant, subject, purpose, permission revision and query. Authorize before reading. Invalidate after commit. See [Node.js memory and Redis](NODE-CACHE.md) and [Go cache tests](../internal/integration/cache_test.go).
- In Node.js use `require("./src/core").locale("sw", "TZ", "Africa/Dar_es_Salaam")`. Call `text("field.name")`, `date(instant)` or `money(128005n, "TZS", 2)`. In Go install `kimepop-go extension install locale` and use `locale.Load("sw", "TZ", "Africa/Dar_es_Salaam", time.January)`. Check errors before using the pack. Supply integer minor units and the actual scale. Formatting never exchanges currencies. For service clients load [reviewed labels](LOCALE-CATALOGUES.md). The [administration catalogue](GENERATED-ADMIN.md#choose-language-currency-and-time-zone) is separate.
- Set trusted public keys independently as described in [signed extensions](GO.md#signed-local-extensions). Run `kimepop-go extension search ./go-bundles postal` or `node bin/cli.js extension search ./node-bundles postal`. Each command checks all JSON bundles in its directory before filtering. Keep installation separate. Use the [shared marketplace](MARKETPLACE.md) to publish, search and fetch pinned versions.
- Search the bundled reference with `kimepop-go handbook "relational"` or `node bin/cli.js handbook "relational"`. The search returns a file, heading, line and excerpt for matching sections. See [CLI commands](CLI-SURFACES.md), [51 walkthroughs](DEVELOPER-TASKS.md), [support policy](SUPPORT-POLICY.md) and [local deployment rehearsals and the Django benchmark](SERVICE-QUALIFICATION.md).

## Follow-up on 27 December 2026

The [roadmap view](http://127.0.0.1:4322/?group=roadmap) records the current checks. Of the ten previously partial objectives, nine met their recorded checks in the tested scope. R11 still lacks an approved release history. R01 covers native scalar SQL modules. R03 and R04 cover single-service administration profiles and reusable forms. R08 covers English and Kiswahili. R09 uses an operator-hosted catalogue. R10 covers the current task inventory. R13 compares the measured HTTP workload. R06 and R07 keep their existing results. No additional language was introduced.

| Objective | Demonstrated | Limits |
| --- | --- | --- |
| R02 · Advanced query builder | [14 matching Django result sets and scoped relationships](ADVANCED-QUERIES.md), [atomic commands](QUERY-MUTATIONS.md) and [visual queries](QUERY-SCOPE.md) | Measured behaviors only. All pages loads up to 500 authorized records. |
| R05 · Production qualification | [Independent local observer, cutover, recovery and rollback](SERVICE-QUALIFICATION.md#local-failover-results) | Local machine only. No production deployment or infrastructure approval. |
| R11 · Long-term support | [Two Node.js tags and three development snapshots per runtime](SUPPORT-POLICY.md) | No designated pair or sustained maintenance history. |

The latest local results record 104 passes, four failures and one cancellation in the combined run. All five affected checks passed separately. The compact register checks cover resizing, keyboard selection and filtered downloads. The follow-up results include an 88-test combined run with no failures or skips, the separate deployment report and the initial failures and reruns. The latest query helpers also passed focused Go race and generated-project checks. The walkthrough outcomes preserve four initial failures and the passing reruns. The [administration checks](GENERATED-ADMIN.md#recovery-after-a-lost-batch-or-upload-response) cover a simulated response loss after real writes. Upgrade services before distributing a client that relies on the attachment version check. No release or hosted deployment was performed.

## Local verification

The [grouped visual query tests](ADVANCED-QUERIES.md#local-evidence) and [generated client checks](GENERATED-ADMIN.md) include separate layout and workflow results for the expanded interfaces.

Earlier local test results include 49 roadmap tests, 13 register tests and 22 reference checks. The first broad suite found the missing generated reference for `storage`. After the fix, `KP_OPERATIONS_LIVE=1 npm test` passed 1,094 tests with three opt-in skips. Each skipped test passed in its own run of `tests/gui-operations.test.js` using `KP_GO_RELEASE_TEST=1`, `KP_SCHEDULE_TEST=1` and `KP_WORKER_TEST=1` alongside the live flag. The signed release check used an isolated fixture and local runner. A separate offline package check extracted the npm archive, searched the handbook, generated both administration clients and loaded the generated Node.js service modules.

26–27 December 2026 UTC. Modified development tree at `768c9690a8487a82fa3ae4458f508e50da8c8d47`. The service reports record their own generated source digests. Node.js 25.9.0, Go 1.26.12, SQLite 3.53.2 and 3.54.1, PostgreSQL 16.16 and Redis 7.4.12 ran locally. The separate [restore rehearsal](NODE-RELATIONAL.md#verification-and-restore) also used PostgreSQL 17.12. Matching client and server versions passed after the 17.12 client failed against 16.16.

Use [local verification prerequisites](GO-PARITY.md#reproduce-the-checks-locally), the generated SQL service dependencies, Playwright, Chromium and node-redis. Set `KIMEPOP_GO` and `KIMEPOP_GUI_TEST_GO` to the same freshly built absolute CLI path. Set `KP_PRIVATE_PG_BIN` to an isolated PostgreSQL distribution's bin directory and put matching dump and restore tools on PATH. The cache test uses a pinned local Docker image. Check skip counts if prerequisites are absent.

```sh
KP_REHEARSAL=1 KP_HISTORY=1 KP_PRIVATE_CACHE=1 KP_RELATIONAL_BACKUPS=1 KP_OPERATIONS_LIVE=1 npm run test:roadmap
node --test scripts/register.test.cjs tests/browser/register.cjs tests/acceptance/command-coverage.cjs tests/acceptance/command-evidence.cjs
go test -race ./internal/analytics ./internal/jobs ./internal/integration ./internal/addons/locale
go test -count=1 ./internal/scaffold -run 'TestGeneratedQuerySet|TestNative|TestExtensionSearch'
go test -race -count=1 ./internal/store -run 'TestNative|TestPersistentQueue|TestJobIsolation'
go vet . ./cmd/... ./internal/...
```

The Go store PostgreSQL cases require `KIMEPOP_TEST_POSTGRES` pointing to an empty disposable test database. The Go Redis test uses `go test -race -tags assurance ./internal/integration -run '^TestRemoteCache$/^redis$'` with a local Docker Unix socket in DOCKER_HOST.

Initial checks exposed missing forward joins, Node.js refusal of the storage option, a missing native migration, a missing query module and a register still returning 51 entries. Follow-up tests caught case-insensitive column collisions, mutable query inputs, missing windows and a retry changing the occurrence. [The live service test](../tests/roadmap-services.cjs) found 62 units in each private database, 12 units in the authorized results and a 403 for a principal without read permission. The Node.js and Go generation tests verified fresh output, upgrade and retained authored files. The query examples also compile in a regenerated Go application.

[The worker test](../tests/runtime-tools.cjs) stopped a real Node.js child after progress committed in SQLite and PostgreSQL. The parent advanced a controlled clock across lease expiry and backoff. Only the second attempt recovered the original occurrence. The [cache test](../tests/node-cache.cjs) also crossed a process boundary. No multi-host failover was attempted. Go vet passed for the project packages. The in-place whole-tree command stopped on an ignored scratch file at `tmp/master18/closing/edge1.go`. An initial isolated copy was missing the replay test helper. The corrected copy matched all 740 Go files and the module manifests byte for byte. Module verification, tidy diff and offline `go vet ./...` passed there. The complete release gate, independent production qualification, a measured equivalent Django application and deployment approval remain outstanding.

### Interface acceptance

Chromium used synthetic designs and a static visual-query fixture. See [administration acceptance](GENERATED-ADMIN.md#local-acceptance) for generated Go and Node.js SQLite HTTP evidence, including denial, version conflict, localization and interrupted response handling. The [query test](../tests/browser/query-builder.cjs) used 1,440, 768 and 320 CSS px, including 320 with 200% root text in dark mode. The [storage test](../tests/browser/storage-choice.cjs) used 1,240, 768 and 320 with 200% text at the smallest width. [Register checks](../tests/browser/register.cjs) included 1,440, 768, 320 and 320 at 200%.

| Check | Result | Observed outcome |
| --- | --- | --- |
| B1 | Met | The wide query and storage review show connected rows and single dividers. |
| B2 | Met | The 768 px picker accepted pointer selection. Enter, arrow and Escape returned focus to the trigger. |
| B3 | Met | All and Any changed the returned identities. The P2 selector retained its pressed state through reload. |
| B4 | Met | Overflow checks passed through 320 px at 200%. The storage actions stacked and remained usable. |
| B5 | Met | At 1,440 px query actions aligned with the title. At 768 px the review kept its heading, values and controls reachable. |
| W1 | Met | Roadmap and P2 survived reload. At 320 px and 200% Escape returned focus to Open R12. Wide and narrow views. |
| W2 | Met | Sorting kept original row identities. The generated clients rejected a substituted response ID and guarded dirty edits. No standalone record URL exists. |
| W3 | Met | The fixture kept a pending 99 while refreshing with the previous condition. Clearing restored original rows. The sorted group totals were West 2 and East 10. |
| W4 | Not applicable | These controls do not transfer documents. |
| W5 | Met | Enter, Space and pointer review saved the storage choice in the local draft for both runtimes. Reload and generation planning reproduced it. The separate service tests rejected stale writes. |
| W6 | Met | The generated clients blocked repeated writes through reload after a simulated lost response to a real commit. Manual reconciliation is required. Automatic status lookup is unavailable. |
| W7 | Not applicable | No batch decision action or selection was introduced. |
| W8 | Met | The synchronous P2 JSON export contained exactly R12 and R13 after returning from details. There is no queued export job on this route. |

Other browser engines, assistive technology, production hosting and independent translation review are **Not verified**.
