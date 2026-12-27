# Go compatibility and verification

The original reference suite was recorded against Node 3.3.2. Run the checks again for each candidate. Generated Go services run independently of Node. Workspace archives
that include Node.js services use the companion CLI. Go 0.4 matches the tested
contracts below. The full Node suite contains 1,123 cases, including 1,097 unit and project tests
and 26 integration tests. They include JavaScript source transformations and MongoDB internals.
The Go tests combine example cases, replay from the reference, live HTTP
comparisons and native replacement contracts.

## Case-by-case inventory

The [case ledger](GO-CASES.tsv) lists each original file, line and case title.
873 rows cite one or more of 189 distinct Go tests covering the corresponding contracts. The other
250 rows record the platform-specific reason for retaining the assertion
in Node alone. The verification script runs both groups in Node. Tests sharing
a contract can share a Go target. A comma-separated entry requires every named
test to pass and binds the assertion inventory to each of their source bodies. For example, one table of projection cases
covers the different write paths. A Go target can also use a different
mechanism, such as SQL revision checks in place of MongoDB sessions.

[The checker](../scripts/check-go-cases.cjs) joins the actual Node results
to the ledger and requires a top-level Go pass for each named target.
It rejects stale, missing and duplicate cases. It checks execution and
traceability. It cannot determine whether the assertions are equivalent.
When a reference case changes, review the assertions, extend the Go tests
and then update its row. Keep platform exceptions specific to the original
mechanism. Never use a platform reason for an unimplemented portable behavior.

## Assertion inventory

[Assertion traces](GO-ASSERTIONS.tsv) list the method, source line, column
and call count for each observed assertion within its owning test. The
[preload](../scripts/trace-node-assertions.cjs) isolates concurrent tests
and nested cases, including shared helper calls, named test imports and direct calls to assert. It records no assertion
values. The original suite also runs without the preload.

The reference run has 4,068 executed assertion sites and 14,097 calls.
There are 11,757 calls in mapped cases and 2,340 in platform cases. Seven
sites are shared between those groups. Two integration parents delegate
all checks to their nine children. The `assert.fail` guard on the unexpected
success path in `repositoryTransactions.test.js` is intentionally never hit.

The [drift check](../scripts/check-go-assertions.cjs) also compares truncated
SHA-256 hashes of the reference file and the named Go test function. It
flags edits to expected values even if a test keeps its name. The hash
does not include Go helpers or fixtures. A passing trace establishes which
checks ran in Node and which Go targets passed. It does not prove that
each individual predicate has the same meaning in Go.

For a deliberate change, first set up the tools and environment below, including the compiled Go CLI. Run these commands from the repository root and review each affected row before replacing the tracked inventory.

```sh
export KP_PRIVATE_PG_BIN="$(cd "$KIMEPOP_POSTGRES_BIN" && pwd -P)"
trace_dir=$(mktemp -d)
KIMEPOP_ASSERTIONS="$trace_dir" node --require ./scripts/trace-node-assertions.cjs --test tests/*.test.js tests/integration/*.test.js
node scripts/check-go-assertions.cjs "$trace_dir" --print > "$trace_dir/review.tsv"
diff -u docs/GO-ASSERTIONS.tsv "$trace_dir/review.tsv"
```

Nine previous platform cases now have Go checks. These cover absent and malformed role
catalogues, request-local login credits, login with the local limiter, unrendered authentication documentation,
the core actor schema, upgrade previews and compilation counts for generation
and diagnostics. The remaining platform reasons are in the case ledger.

## Reproduce the checks locally

Use a local or self-hosted machine with the repository's Go toolchain,
Node dependencies installed via `npm ci`, a local `mongod`, PostgreSQL server
binaries, matching `pg_dump` and `pg_restore` clients, `govulncheck` and `gitleaks` on PATH. Set `KIMEPOP_TEST_POSTGRES`
through the environment to a test-only DSN with permission to create and drop
schemas. Set `KIMEPOP_POSTGRES_BIN` to the directory containing `initdb` and
`pg_ctl`. Run as an unprivileged account. Use a supported Node runtime
with built-in SQLite. Include a generated SQLite project's dependencies
and MongoDB and SQL drivers in `NODE_PATH`. The verification suite also runs
managed GUI processes, private local schedules and a synthetic release runner.
Build the companion binary and enable these tests before invoking the gate.
On smaller machines set `KIMEPOP_TEST_CONCURRENCY=2` to limit concurrent
Node test files during each reference pass. Omit it to use Node’s default.
The Go race run allows 60 minutes per package by default. On a heavily
loaded host the scaffold package may spend that hour building its generated
services. If the log reports a package timeout, rerun the full gate with
`KIMEPOP_GO_TEST_TIMEOUT=90m` or `KIMEPOP_GO_TEST_TIMEOUT=120m`. Record the
original timeout and the rerun budget. Both runs require the same tests,
race checks and coverage thresholds.
The gate sets `KP_PRIVATE_PG_BIN` from `KIMEPOP_POSTGRES_BIN`. Catalogue inspection and the two concurrent workflow tests create separate short-lived loopback clusters with fresh credentials. Their databases are independent of the disposable Go test DSN.

```sh
work=$(mktemp -d)
export KIMEPOP_GO="$work/kimepop-go" KIMEPOP_GUI_HOME="$work/console"
export KIMEPOP_GUI_TEST_GO="$KIMEPOP_GO"
export KP_SCHEDULE_TEST=1 KP_GO_RELEASE_TEST=1 KP_WORKER_TEST=1 KP_OPERATIONS_LIVE=1
go build -o "$KIMEPOP_GO" ./cmd/kimepop-go
./scripts/verify-go.sh
```

Remove the temporary directory after stopping the fixtures and preserving
the release evidence. No external runner or customer database is needed.

The [local script](../scripts/verify-go.sh) prints the revision and working
tree status, checks module integrity and dependency drift, runs vet, dependency
and secret scans, both Node suites, and the Go suite with live comparisons,
coverage and race detection. It fails on skipped tests. Child Go processes
inherit race detection. The [coverage check](../scripts/go-coverage.awk)
counts each instrumented statement block once across test packages. It
requires 80% overall and for storage, HTTP and scaffolding, 85% for application,
90% for schema and 95% for identity. Coverage excludes the generated
subprocesses. Measure each business domain and its critical rules independently.

For release evidence, run `staticcheck ./...` in both the generator and a
generated project. Build the CLI and the target service from the verified
tree. Record the checksums and generate separate software bills of materials
with `cyclonedx-gomod bin -json -output service.cdx.json ./service` and
the corresponding CLI command. Verify that the inventory belongs to the
binary being promoted. Scan each final container image in its own release
environment. Repeat after any code or dependency change.

For development, `go test -count=1 ./...` runs without external databases
or Node. It skips the optional checks unless configured. Run a focused live
comparison with `KIMEPOP_NODE_PARITY=1 go test -count=1 -v ./internal/scaffold -run TestLiveNodeHTTP`.
The Node fixture starts a private MongoDB replica set on loopback. PostgreSQL
uses a temporary schema. The separate recovery drill creates its own cluster.

## How the comparisons work

- [Original assertion replay](../scripts/replay/adapter.cjs) runs seven
  unchanged Node test files in child processes. The adapter sends naming,
  field and actor declarations, registry generation,
  permission resolution, password and token calls through private pipes
  to Go. The runner compares the resulting assertion locations and counts
  with the unmodified run. The 106 cases and 295 assertion invocations include
  JavaScript fixture and source checks. Only the intercepted operations
  exercise Go. For example, Node still constructs negative token fixtures
  using a short key or an artificial expiry, then Go verifies the token.
  [Per-case call counts](../scripts/replay/calls.json) pin which Go operations
  actually ran inside each test. 93 cases call Go within their own body. The
  remaining 13 include setup constants, JavaScript file generation and other
  reference-only checks. CommonJS serialization stays in Node. The assertion
  digest for live comparisons includes the shared comparator and fixtures.
  No request values or generated credentials are written to the ledger.


- [Declaration replay](../internal/scaffold/node_contract_test.go) checks 299
  distinct inputs captured from 11 Node test suites. For 93 invalid inputs
  the Go error must also match the original assertion's regular expression.
  It compares acceptance,
  names, paths, statuses, field shapes, visibility, actions, permissions,
  display fields, lifecycle graphs, action inputs, assignments, names, dependencies, transaction flags, module descriptions and actor declarations as applicable. Each fixture identifies
  its original source line. [The binding check](../scripts/check-go-bindings.cjs)
  joins 539 case and fixture pairs from 256 Node tests to specific, passing
  Go subtests. Four additional fixtures run during suite setup. A passing
  declaration check says nothing about unrelated generator output in the
  same Node test.
- [Field validation](../internal/schema/node_rules_test.go) checks 224 inputs
  against the original field rules, including exact diagnostic strings.
  Both fixture sets replay offline. To update deliberately, run
  `node internal/scaffold/testdata/capture.cjs` and
  `node internal/schema/testdata/capture.cjs`, then review both diffs.
  Multiple cases can share a declaration. A fixture count is not a count of
  translated tests.
- [Generator comparison](../internal/scaffold/compatibility_test.go) generates
  a Node service with IAM, a submodule, references and three custom action
  targets. It imports that service and checks 63 paths, methods and permissions
  in both directions. The five local authentication endpoints have separate
  [HTTP contracts](../internal/scaffold/iam_http_test.go).
- [Live requests](../internal/scaffold/live_test.go) send the same 114 requests
  to generated Express routes backed by MongoDB and an imported Go service
  using each SQL adapter. The reference injects a fixed synthetic identity
  and a silent logger. Go verifies a signed token for that actor, including a declared date and a missing optional attribute. The [comparison](../internal/scaffold/testdata/live_test.go)
  checks status, JSON shape, data, errors, metadata, version changes and ID
  consistency. It removes MongoDB bookkeeping, assigns stable ordinals to
  generated IDs and checks timestamp syntax in place of wall-clock equality.
  It covers CRUD, lookup, sort, paging, status, archive, restore, bulk operations
  custom action transitions, reference failures and invalid requests for a single module.
  The strict default compares 104 full normalized responses. Three additional
  responses exercise optional count suppression and seven have explicit
  expectations for both implementations. The same requests run again on fresh
  databases in migration mode. All 114 then require full normalized equality.
  For eight historical conversions (97–98 and 108–113), current Node preserves
  null or rejects the original input. Strict Go must match these current responses.
  Legacy Go receives the original input and must match a second Node request
  with the historical converted value. The comparison does not reorder
  results or discard fields to make the legacy mode pass.

## Migrating Node HTTP clients

For a service with the module key `widget`, set
`KIMEPOP_NODE_COMPAT_MODULES=widget` before starting the service. A comma
separates exact module keys. The handler reads this setting at startup.
There is no wildcard and clients cannot opt in by sending a header.
Leave it unset for new services. Removing it and restarting restores strict
parsing. Reverting this setting cannot recover original inputs that have
already been converted. Preserve a backup and review affected clients before
enabling it.

IAM, enterprise, privacy and query-policy modules retain strict behavior.
Casts are limited to declared public fields without field permissions,
computed values or automatic numbering. They apply to standard JSON creates
and updates, including bulk, and custom query inputs. They do not apply to
patch documents. Authorization, validation, scoping and transaction checks
still run. Legacy boolean conversions in particular can be surprising.
Current Node matches the strict column for requests 97–98 and 108–113.
Check the following cases against the service's business rules before
opting in. Each row is a separate comparison against a live Node service.

| Request number | Input | Strict Go | Historical migration mode |
| --- | --- | --- | --- |
| 97 | Query boolean `enabled=1` | 400 | false |
| 98 | Query array `flags=true&flags=F` | 400 | true, false |
| 99 | `Prefer: count=none`, first page | Suppress totals | Return total 5 and pages 5 |
| 100 | Same preference, second page | Suppress totals | Return total 5 and pages 5 |
| 101 | Same preference, empty result | Suppress totals | Return total 0 and pages 1 |
| 102 | Lookup `q=a&q=b` | 400 | Search for the prefix `a,b` |
| 103 | `page=1.5&limit=1.5` | 400 | Truncate offset and row count while retaining fractional metadata |
| 104 | `name=One&name=Two` | 400 | Match the literal value `One,Two` |
| 105 | `isArchived=wrong` | 400 | Return active records only |
| 106 | `includeArchived=maybe` | 400 | Return active records only |
| 107 | `sort=name&sort=-name` | 400 | Use descending creation time |
| 108 | Null numeric quantity | Preserve null | Store 0 |
| 109 | Blank numeric string | 400 | Store 0 |
| 110 | Numeric quantity supplied as false | 400 | Store 0 |
| 111 | True quantity, mixed boolean array and dates containing null and 0 | 400 | Store 1, flags false/false/false/true/true and two Unix epoch dates |
| 112 | Array containing the string `bad` as a boolean | 400 | Store false |
| 113 | Date array containing numeric 0 | 400 | Store the Unix epoch |
| 114 | Numeric string `0x10` | 400 | Store 16 |

For the managed repositories, one compatibility bulk insert shares a
creation timestamp and assigns randomly generated IDs in ascending order
to preserve the input order under the default sort. The comparison also
exercises a separate six-record insert and read. The compatibility scope
is bounded by the tested conversions. It does not implement arbitrary
JavaScript evaluation or every possible JavaScript type conversion.

## List performance and access checks

A list can serve a page as soon as it has found one more authorized row.
The default response still counts all authorized rows for clients that need
page numbers. Clients that send `Prefer: count=none` receive the same data
and navigation without the `total` and `pages` fields.

The application evaluates policy before the page boundary. Applying a SQL
limit before evaluating the policy could lose visible rows or make a denied
row change `hasNext`. Both HTTP and nested actions therefore share the same
[page collector](../internal/application/read.go). This saves application
decoding and policy calls on early pages. A database can still scan or sort
the full set. The [HTTP tests](../internal/core/paging_test.go) check how
many rows the service consumes. The [adapter tests](../internal/store/action_page_test.go)
exercise boolean filters, projection and authorized pages on both databases.

To roll back, remove the preference in clients and replace any new hook
calls to `ListPage` before restoring an earlier runtime. No database schema
change is required. For custom query arrays, repeat keys and send canonical
boolean values before migrating clients. Review an upgrade with
`kimepop-go upgrade --dry-run`. Resolve a conflicting `go.sum` digest against
the reviewed dependency version before retrying. The upgrade preserves
existing checksums and only appends missing entries.

## Empty transition tables

The Node spec normalizer and guide define an empty transition table as
unrestricted among declared statuses. The Node entity builder previously
treated the empty object as a graph with no edges. The checkout includes
a one-line correction to that builder and a separate regression under
`scripts/lifecycle.test.cjs`. That correction left the then-current 871
cases unchanged. The case inventory has since grown.
Existing deployments should review empty tables before upgrading. Declare
each terminal status explicitly with an empty target array to block moves.
Once any graph entry exists, an omitted status remains terminal.

## Test inventory by reference suite

The numbers below count original Node cases. Links identify the main Go
checks by behavior. A row can include source-specific assertions that still
run only under Node.

| Reference suites and case counts | Go checks |
|---|---|
| spec 31, specFreeText 20, inflection 6, projectConfig 13, actorSnapshotGenerator 11 | [Normalization and naming](../internal/scaffold/node_contract_test.go), [examples](../internal/scaffold/generator_contract_test.go), [generated service](../internal/scaffold/testdata/parity_test.go) |
| generators 157, e2e 45, kimepopReference 18 | [Project generation](../internal/scaffold/cli_test.go), [OpenAPI and examples](../internal/scaffold/generator_contract_test.go), [controllers](../internal/scaffold/controllers_test.go), [live requests](../internal/scaffold/live_test.go) |
| node-generated-quality 3 | [Generated lifecycle and restricted contracts](../internal/scaffold/generated_quality_test.go), [authored tests across upgrades](../internal/scaffold/parity_test.go) |
| doctor 83, state 7, upgrade 30 | [Drift and diagnostics](../internal/scaffold/doctor_contract_test.go), [authored state](../internal/scaffold/state_test.go), [legacy imports](../internal/scaffold/legacy_import_test.go), [Go upgrades](../internal/scaffold/enterprise_test.go) |
| codemods 110 | JavaScript rewriting runs under Node only. Go imports static legacy declarations and preserves authored Go files. |
| core 66, customActions 20 | [Lifecycle](../internal/application/node_actions_test.go), [hooks](../internal/application/action_contract_test.go), [events](../internal/application/subscribers_test.go), [middleware](../internal/core/action_middleware_test.go), [lookup and sorting](../internal/application/lookup_test.go) |
| refs 16, generatedReferencesRun 1, integration/relations 9 | [Reference checks](../internal/application/relations_test.go), [generated APIs](../internal/scaffold/testdata/parity_test.go) |
| schemaIndexes 15, integration/indexes 4 | [Conflict and ordering checks](../internal/scaffold/indexes_test.go), [storage](../internal/store/sql_test.go) |
| repositoryProjectionLeak 5, repositoryTransactions 8, integration/transactions 3, withTransaction 7 | [Projection and storage](../internal/store/sql_test.go), [concurrent writes and retries](../internal/store/transactions_test.go), [rollback](../internal/application/service_test.go) |
| addIam 17, iamPresetOverrides 10, permissionRegistry 3 | [Preset and drift](../internal/scaffold/parity_test.go), [registry checks](../internal/scaffold/doctor_contract_test.go) |
| iamAuthAuditTrail 6, iamAuthChangePassword 8, iamAuthControllersMisc 7, iamAuthRoutes 9, iamAuthSwagger 9, iamAuthUseCases 35, iamUsersChangePassword 5 | [Use cases](../internal/application/iam_test.go), [HTTP](../internal/scaffold/iam_http_test.go), [OpenAPI](../internal/scaffold/state_test.go), [service exercise](../internal/scaffold/testdata/parity_test.go) |
| iamPasswords 19, iamTokens 19, iamActorSnapshotTokenRoundTrip 1, iamPermissions 15 | [Password and token cases](../internal/identity/node_test.go), [resolution](../internal/application/permissions_test.go), [expansion](../internal/identity/expand_test.go) |
| iamLoginRateLimit 20, trustProxyWarning 11 | [Budgets](../internal/core/auth_http_test.go), [multiple replicas](../internal/store/transactions_test.go), [forwarding](../internal/core/proxy_test.go) |
| field-parity 33, field-csv 2, guided-fields 5, numbering 5, integration/field-csv 2, integration/field-types 1, integration/number-backfill 1, integration/numbering 1 | [Validation and import](../internal/migration), [schema](../internal/schema) |
| designer-graph 3, designer-inspection 2, designer-review 2, gui-source-inspection 5 | The local companion inspects service boundaries, source revisions, SQL operations and masked database results. See database review and [source inspection](PLATFORM-SOURCE-INSPECTOR.md). |
| gui-field-protection 12, gui-tenant-field-keys 7 | The local companion validates private settings, preserves existing keys and protects tenant isolation. [Generated storage](PLATFORM-DOCUMENT-PROTECTION.md) has independent tests. |
| gui-workflow-policy 21 | [Workflow definitions](../internal/schema/workflow_rules_test.go), [review quorums](../internal/application/workflow_policy_test.go), [concurrent writes](../internal/store/transactions_test.go) |
| gui 3, gui-project 5, gui-mixed-services 9, gui-services 7, gui-module-names 1, gui-source-receipts 2, gui-tenant-binding 3 | [Workspace archives](../cmd/kimepop-go/console_archive_test.go), [issuer database](../gui/issuer_database_test.go) and local project session checks |
| module-naming 3, gui-project-naming 4, gui-schema 7 | [CLI naming and route conflicts](../internal/scaffold/plural_defaults_test.go), [designer naming checks](../gui/plural_test.go), [staged changes to existing projects](../tests/gui-project-naming.test.js) and [browser draft validation](../tests/gui-schema.test.js) |
| gui-domain 18, gui-handler-contracts 6, gui-indexes 1, gui-typed-defaults 3, integration/domain 2, integration/sqlite 1 | [Domain and generator tests](../internal/scaffold), [typed values](../internal/schema) |
| gui-admin 5, gui-admin-collections 6, gui-archive 1, gui-audit 2, gui-database 3, gui-migration-history 1, gui-object 7, gui-operations 18, gui-reports 3, gui-settings 5, integration/admin-version 1 | Console checks operate on both targets through the local [project host](../gui/server.js). |
| iamAccountPolicy 3, iamSessionIssuer 2, iamTenantScope 3, integration/account-policy 1 | [Sessions and accounts](../internal/application), [issuer checks](../internal/core) |

## Differences to review before migration

- Go uses Go templates, types and SQL transactions. Express wiring, Mongoose
  projections, EJS strings and JavaScript AST codemods remain in the Node
  suite. The importer handles static declarations and does not execute
  arbitrary expressions, translate user-written JavaScript or migrate data.
- Go omits MongoDB bookkeeping fields. SQL commits synchronized copies with
  the source edit. Search, collation, sparse and partial predicates and null
  ordering can differ between databases. Review query plans on production-sized
  data. Go rejects invalid boolean values and unsupported index options.
  Standard create and update project declared fields and ignore extra keys.
  Enterprise and IAM reject protected and undeclared fields. Request limits
  remain in force.
- Standard hard delete now permits active records with authorization and a
  reason. Review grants before upgrading. Enterprise adds an archival and
  independent human review requirement. The enterprise profile requires
  external identity and mutual TLS. Read the [migration guide](GO.md).
- Go upgrades recognize untouched 0.1, 0.2, 0.3 and earlier 0.4 starters. Reconcile edited
  startup code and preserved policies manually. Test custom behavior against
  the service's real API clients and downstream consumers.

## Enterprise acceptance

The [identity tests](../internal/core/enterprise_test.go) cover key overlap,
revocation, tenant and audience checks, MFA claims, service grants, nested
permissions and independent review. The [process drill](../internal/scaffold/enterprise_transport_test.go)
runs the generated API and delivery worker with mutual TLS, a cold SQLite
restore and concurrent reads. The [PostgreSQL drill](../internal/store/recovery_test.go)
exercises failed migration rollback, cold restore and pending delivery.
The [outbox](../internal/store/outbox_test.go) and [checkpoint](../internal/store/checkpoint_test.go)
contracts cover retry, deduplication and audit verification on both adapters.

Before admitting production traffic, require ownership and a threat model
for each workflow, independent review of allowed and denied decisions,
and tested business-specific repositories. Exercise real issuer rotation,
client certificate trust, database privileges, receiver replay, recovery,
failover and incident response. Set workload-specific latency and recovery
objectives. Secure audit evidence separately, check file handling and malware
scanning where uploads exist, and enforce human control over AI advice.
Record deployment approval, revision, backup and rollback evidence separately.

## Checks that require external environments

The local engine gate requires the real drivers and vendor databases. A
translated amd64 SQL Server process on an arm64 host exercises the engine
but does not measure native x86-64 operation. To establish that separately,
repeat `scripts/verify-go-roadmap.sh --native` on owned infrastructure with
an isolated SQL Server database on a verified x86-64 machine. Record the
machine architecture from host inventory, engine edition, build, image
digest, source hash and test results. The SQL engine's reported bitness
alone cannot establish the host architecture.

For production acceptance use the signed release and private settings in
[the service guide](GO.md). Record the deployed digest and revision,
positive and negative identity tests, tenant and purpose isolation, TLS
trust and key rotation. Test least-privilege database access and denial of
cross-service access with synthetic data. Repeat backup, restore, failover,
outbox reconciliation, representative load and rollback drills against
the approved infrastructure. Verify each service's policies and integrations
with its owner. Keep these results separate from local scaffold verification.
