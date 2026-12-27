# Advanced queries in generated services

Use a SQL report for a live read against the owning service's SQLite or PostgreSQL database. Use the existing in-memory QuerySet for an approved snapshot. In the generated administration page, **Add group** combines up to six groups with standalone conditions, within a total of 24 rules. Choose **All** or **Any** separately for the page and each group. Select [**This page** or **All pages**](QUERY-SCOPE.md) before applying a query. All pages accepts up to 500 authorized records. Editing a condition leaves the previous results visible until you apply it. The browser never submits SQL or chooses a database view.

## Define the boundary

Create a service-owned reporting view under a fixed name beginning with `kp_report_`. Project the allowed rows for each assignment and lifecycle state with four text columns `kp_tenant`, `kp_subject`, `kp_purpose` and `kp_revision`. Check current grants before each read. Derive the scope from authenticated context and server-side authorization. Define the view and allowed output fields in trusted service code. Never pass caller-supplied scope, names or permissions to the constructor. Keep private columns out of the view and the allowed projection. See the [synthetic fixture](../internal/analytics/testdata/reports.sql) for an example that includes a deliberately hidden column for testing.

Each base read binds all four scope values. Combining different scopes is forbidden. Reporting views let the owner enforce assignment and lifecycle rules specific to its domain while leaving storage private. The generator cannot infer these rules or create the views. Scope predicates alone cannot establish a grant. Use a read-only database role, a fixed trusted search path, query deadlines and indexes on scope and join keys. Avoid logging query parameters.

## Find orders with sales

In a generated Go service, import the project's `internal/analytics` package. Supply a verified `analytics.ReportScope` and the service's database or transaction.

```go
orders := analytics.SQLReport("kp_report_orders", scope, "code", "area", "units", "price")
sales := analytics.SQLReport("kp_report_sales", scope, "parent", "units").
    Filter(analytics.Where("units", "gt", 0))
report := orders.Annotate("gross", "units", "*", "price").
    Correlate("sold", "code", sales, "parent", analytics.Measure{"sum", "units"}).
    Filter(analytics.Where("sold", "gt", 0)).
    Values("code", "gross", "sold").OrderBy("-gross", "code").Slice(0, 50)
rows, err := report.List(ctx, db)
```

In Node.js, supply a verified object with `tenant`, `subject`, `purpose` and `revision` and the service's Knex connection or transaction.

```js
import { condition } from "./src/core/utils/query.mjs";
import { sqlReport } from "./src/core/utils/query-sql.mjs";

const orders = sqlReport("kp_report_orders", scope, ["code", "area", "units", "price"]);
const sales = sqlReport("kp_report_sales", scope, ["parent", "units"])
  .filter(condition("units", "gt", 0));
const report = orders.annotate("gross", "units", "*", "price")
  .correlate("sold", "code", sales, "parent", ["sum", "units"])
  .filter(condition("sold", "gt", 0))
  .values("code", "gross", "sold").orderBy("-gross", "code").slice(0, 50);
const rows = await report.list(db);
```

The result has one row per matching order. Multiple sales contribute to one sum. Each list call executes one fresh parameterized statement. Inspect the list statement and bindings with `SQL()` in Go and `sql()` in Node.js. Invalid plans return errors on compilation or execution in Go and throw during construction or execution in Node.js.

## Read a single result or column

The following calls use the same scoped orders and report as above. The report has an explicit 50-row slice. Pass a transaction when successive reads need to share the transaction's view of the data.

| Go | Node.js | Result |
| --- | --- | --- |
| `orders.Count(ctx, db)` | `await orders.count(db)` | Count all matches in SQL, including matches beyond the delivery limit. |
| `report.Exists(ctx, db)` | `await report.exists(db)` | True when at least one row is in the selected page. |
| `orders.Get(ctx, db, analytics.Where("code", "exact", "A"))` | `await orders.get(db, condition("code", "exact", "A"))` | Exactly one match. The optional predicate must precede any slice. |
| `report.First(ctx, db)` | `await report.first(db)` | First row in the chosen order. |
| `report.Last(ctx, db)` | `await report.last(db)` | Last row of the selected page, including any trailing null sort values. |
| `report.ValuesList(ctx, db, "code")` | `await report.valuesList(db, "code")` | A flat list of one approved field in result order, preserving duplicates and nulls. |

All six reads honor explicit slices. First and last require an order. Include a unique tie-breaker because the builder cannot infer which fields are unique. Empty results return `nil, nil` for these two calls in Go and `null` in Node.js. Get reads at most two rows. An empty result returns `sql.ErrNoRows` in Go or rejects with `error.code === "NO_ROWS"` in Node.js. Multiple matches produce `analytics.ErrMultipleRows` or `"MULTIPLE_ROWS"`. Handle database failures separately.

## Collect related rows

Use `Prefetch` to keep a page of orders intact and include the matching sales as an array under each order. The following calls use the approved orders and positive sales defined above.

```go
page := orders.Values("code").OrderBy("-code").Slice(1, 3)
rows, err := page.Prefetch(ctx, tx, "items", "code", sales.OrderBy("-units"), "parent", "units")
```

```js
const page = orders.values("code").orderBy("-code").slice(1, 3);
const rows = await page.prefetch(tx, "items", "code", sales.orderBy("-units"), "parent", "units");
```

The first statement selects the parent page. If it contains non-null keys, one more statement reads all matching children. Each order gets its own `items` array, empty for null or unmatched keys. Only `units` appears inside it. Pass a transaction with suitable snapshot isolation when changes between reads are unacceptable.

Both plans must have identical scope. Use matching scalar key types and exact equality semantics. Provide an ordered, unsliced child plan and at least one approved child field. Parent columns, the array name and child columns share the 64-column budget. Bound parameters across both reads, including each distinct non-null parent key, must fit within 800. Prefetch counts both plans and the relationship against the 16-stage limit. The 10,000-row budget includes parents and every returned child copy. Exceeding any limit fails the whole read. Select a smaller parent page or narrow the child filter to retry. Prefetch handles one relationship per call.

## Resolve declared relationships

Use generated [Go](GO.md#querying-a-related-record) or [Node.js](NODE-RELATIONAL.md#expand-related-records-over-http) module definitions to avoid repeating key mappings in each report. For example, a member's checked reference `team:ref(team)` can support both directions. Declare `relations.club` on the member with `{"module":"team","via":"team","forward":true,"fields":["name"]}`. Declare `relations.members` on the team with `{"module":"member","via":"team","fields":["name"],"limit":1}`. Regenerate after editing the specs.

Build the registry per request using verified grants for **both** list and find on every registered module. This example requires `team:read` and `member:read`. Use the same trusted scope and service-owned view rules as above. Each view must expose a unique text ID for each visible record in scope, the link keys and the approved public list fields. Grants alone cannot establish row visibility.

In Go, import the generated `internal/modules/team` and `internal/modules/member` packages along with `internal/analytics`.

```go
reports, err := analytics.ModelReports(scope, grants,
    analytics.ReportModel{Module: team.Definition().Module, View: "kp_report_teams", Fields: []string{"teamId", "name"}},
    analytics.ReportModel{Module: member.Definition().Module, View: "kp_report_members", Fields: []string{"memberId", "name", "team"}},
)
if err != nil { return err }
aliases := reports["member"].RelatedNames() // ["club"]
members, err := reports["member"].OrderBy("memberId").SelectRelated(ctx, tx, "club")
if err != nil { return err }
teams, err := reports["team"].OrderBy("teamId").PrefetchRelated(ctx, tx, "members")
```

In Node.js, import the generated action registries from the service root.

```js
import { modelReports } from "./src/core/utils/query-sql.mjs";
import team from "./src/modules/team/_generated/actions.js";
import member from "./src/modules/member/_generated/actions.js";

const reports = modelReports(scope, grants,
  { module: team.actionRoutes.native, view: "kp_report_teams", fields: ["teamId", "name"] },
  { module: member.actionRoutes.native, view: "kp_report_members", fields: ["memberId", "name", "team"] },
);
const aliases = reports.member.relatedNames(); // ["club"]
const members = await reports.member.orderBy("memberId").selectRelated(tx, "club");
const teams = await reports.team.orderBy("teamId").prefetchRelated(tx, "members");
```

The forward call uses one left join. A member gets `club: {teamId, name}` or `club: null` when the target is absent or outside scope. The reverse call uses at most two statements. Each team gets a `members` array in ascending member ID order, limited to one here. The default reverse limit is 25, with a maximum of 100. The prefetch budgets above apply before trimming. Pass a transaction with suitable snapshot isolation for consistent reads.

Only registered relational modules with declared, checked public links participate. Missing grants, duplicate module or view names, missing targets and forbidden columns fail registration. Ambiguous visible target IDs fail the read. Filtering, ordering, slicing and projection that preserves the ID and link key retain discovery. Derived results such as unions lose it. Resolve one named link per call. The builder never guesses paths from column names or follows arbitrary nested paths.

## Build the plan

| Operation | Supported behavior |
| --- | --- |
| Filter and exclude | Combine all, any and negation with exact, gt, gte, lt, lte, in, isnull and icontains. Literal percent and underscore characters are escaped. |
| Annotate and correlate | Arithmetic between approved columns, with null for division by zero. Related count, sum, avg, min, max or existence. |
| Join and inQuery | Inner or left join with explicit projected aliases, or membership by one column. Joins can repeat rows. |
| Values, distinct, groupBy, aggregate and having | Project, deduplicate and filter aggregate results. |
| Union, intersection and difference | Both inputs must expose the same ordered fields. |
| Window | Partitioned rank, dense_rank, row_number and running_sum. Specify a deterministic order for running totals. |
| OrderBy and slice | Prefix descending columns with a minus sign. Slice requires order and ends the plan. The end index is exclusive. |

See [Go](../internal/analytics/sql_report_test.go) and [Node.js](../tests/sql-report.cjs) for matching calls. Limits include 64 output columns, 16 combined query stages, 800 bindings and 10,000 returned rows. Joins and aggregates can still scan many rows. Use a unique tie-breaker when paging. Use compatible scalar types. Database collation, Unicode case folding and numeric conversions can differ. SQLite returns existence flags as 0 or 1 and PostgreSQL returns booleans. Floating-point aggregates are unsuitable for exact accounting.

SQL reports are read-only. For changes to approved snapshots, see [service-authorized mutations](QUERY-MUTATIONS.md). The contracts above define the supported operations. Exhaustive Django API equivalence remains unverified. To roll back, stop callers, restore the previous generated runtime and remove the service-owned views after dependent reads have been retired. No storage migrations run automatically.

## Compare the query results

On 27 December 2026 a temporary Django 5.2.20 benchmark outside the project ran against SQLite 3.53.1. It used the same [synthetic data](../internal/analytics/testdata/reports.sql), east tenant, maker subject, stock purpose, v1 permission revision and active orders. Related sales used the same scope and positive units. Each of the 14 queries was evaluated five times with a fresh QuerySet. Results were stable. The count column in case three was renamed to match the output field. Rows, sample timings and digests contain no executable Django code.

| Cases | Compared behavior |
| --- | --- |
| 1–3 | Arithmetic, correlated sums and counts, grouped filtering, null results and ordering |
| 4–7 | Distinct values, related existence with slicing, membership and a literal string containing quotes |
| 8–9 | Filtered left join, partitioned rank and running totals |
| 10–12 | Difference, union and intersection |
| 13–14 | Literal percent in a case-insensitive search and membership by subquery |

All 14 returned the same rows as the [shared expected results](../internal/analytics/testdata/report-results.json) exercised by Go and Node.js on both engines. The [comparison test](../tests/query-equivalence.cjs) replays the captured results and checks the dataset digest. It cannot rerun the external benchmark. The [relationship](../tests/report-relations.cjs) and [mutation](QUERY-MUTATIONS.md) checks use real generated services and separate contracts. No Django write comparison or throughput ranking is implied. This evidence does not establish every Django method, relation depth or database-specific behavior.

## Local evidence

On 27 December 2026 at base `768c9690a8487a82fa3ae4458f508e50da8c8d47` with working-tree changes, Go 1.26.12 and Node.js 25.9.0 passed 14 shared result cases on PostgreSQL 16.16 and SQLite (modernc.org/sqlite v1.64.0 and better-sqlite3 12.11.1 with SQLite 3.53.2). These are real database reads of temporary synthetic views. The editor checks use a Chromium fixture with generated assets and three synthetic rows. No production endpoint or cross-browser qualification is implied.

Initially the generated SQL library and Add group control were missing. The expanded contract also failed before join, set and window support. A first visual rerun exposed an initialization error. After fixes, the focused runs passed including fresh generation, upgrade preview, upgrade and regeneration with authored files preserved. Go vet passed.

A follow-up regression first failed on missing Count in both runtimes. After adding all six read methods, the four focused Node.js tests passed with no skips, including both database comparisons. The Go SQL report race test and generated project test passed. Both runtimes used a rolled-back transaction with 10,001 matching rows. Count returned 10,001, last returned row 10,001 and flat delivery stopped at 10,000. The contract also checks authorization, explicit slice boundaries, null ordering and missing versus multiple matches.

The prefetch tests first failed on missing methods. The shared fixture then returned the selected parents B and A in that order, with child quantities [1] and [2, 1]. C had no visible children. Both runtimes rejected changed scope, unordered or sliced children, hidden fields, oversized results and excess bindings. A separate Go regression exposed a caller-owned projection changing between reads. Freezing the approved projection before the first read preserved the requested fields, and a repeated parent received independent child objects in two statements.

The [model report tests](../tests/report-relations.cjs) use [synthetic service views](../tests/fixtures/report-relations.sql). The local record covers both directions, grant checks, cross-scope rows, archived targets, collisions, upgrade preview and regeneration.

To repeat, provide Knex, better-sqlite3, pg and Playwright with Chromium in the test environment and set KP_PRIVATE_PG_BIN to the directory containing the local PostgreSQL executables. Missing database prerequisites skip the corresponding comparison.

```sh
go test -race ./internal/analytics
go vet ./internal/analytics
go test -count=1 -run '^TestGeneratedQuerySet$' ./internal/scaffold
go build -o ./kimepop-go ./cmd/kimepop-go
KIMEPOP_GO="$PWD/kimepop-go" node --test tests/queryset.cjs tests/sql-report.cjs tests/report-relations.cjs tests/browser/query-builder.cjs tests/browser/query-scope.cjs tests/query-equivalence.cjs tests/query-mutations.cjs
```

Wide light · Intermediate dark · Constrained light · Picker · [Interaction assertions](../tests/browser/query-builder.cjs)

| Check | Verdict | Observed in Chromium |
| --- | --- | --- |
| B1 | Met | The wide and intermediate group rows share full dividers and one outline. |
| B2 | Met | At 1440, 768 and 320 CSS px, including 200% text, the comparison picker fit. Keyboard Escape restored focus and pointer selection applied Greater than. |
| B3 | Met | Choosing Any with the nested dropdown returned only the matching row. Resizing restored the pressed segment. All had returned none. |
| B4 | Met | At all three widths the page and controls fit with no horizontal overflow, including 320 at 200% text. |
| B5 | Met | Group actions shared the heading and reflowed together at narrow widths. |
| W1 | Not applicable | The query editor opens no record or route. Removing a group returned focus to Add group. |
| W2 | Not applicable | No record editing or addressable record. Sorting retained the original objects in order 2, 0, 1. |
| W3 | Met | Keyboard creation focused the first field. After reflow and a data refresh at 320 with 200% text, draft 10 survived while applied 2 still selected row 0. Applying changed the result to row 1. |
| W4 | Not applicable | No files. |
| W5 | Not applicable | No persistent writes. |
| W6 | Not applicable | Filtering is synchronous and local. |
| W7 | Not applicable | The query editor makes no bulk decision. |
| W8 | Not applicable | No export. Group totals were checked against the filtered page. |
