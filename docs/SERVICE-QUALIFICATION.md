# Local service qualification

A generated service must enforce record ownership, reject an unapproved write, detect a conflicting edit and reopen its committed data. The local rehearsal checks these conditions on two matching SQLite fixtures. It writes a report only after both services pass. It cannot approve a production rollout.

## Reproduce

Use the Node.js and Go versions and local generated-project dependencies described in [the verification guide](GO-PARITY.md#reproduce-the-checks-locally). Include the generated SQLite project's dependencies in `NODE_PATH`. Run from the development checkout and choose a new file in an existing directory.

```sh
node --test tests/qualify-services.cjs
node scripts/qualify-services.cjs /tmp/kimepop-local.json
node scripts/qualify-services.cjs --relational /tmp/kimepop-relational.json
```

The [runner](../scripts/qualify-services.cjs) builds a temporary Go CLI, creates one Go and one Node.js service from the same one-field claim design, applies migrations, then starts each through the existing local test launcher. Each owns a new database and a temporary signing secret. The launcher uses test instrumentation and an ephemeral loopback port. The runner accepts no target URL. It removes the fixtures after testing. Use an isolated checkout and avoid other workloads for repeatable timing.

1. A read-only principal tries to create a record and must receive 403. A granted owner performs five unmeasured reads of an empty register.
2. The owner creates 100 separate claims with integer quantities 1 through 100 and reads the first 25 records 100 times. A single HTTP client issues one request at a time. Measurements use elapsed milliseconds from fetch through JSON parsing, including authentication in the service. JWT signing, startup and data assertions fall outside the timer.
3. A second owner must see zero records and receive 403 or 404 on a direct lookup. Two updates race using the first record's original version. Exactly one must commit.
4. The runner stops the service normally, checks SQLite integrity and foreign keys and starts the same project again. Four pages must contain exactly the original record IDs and the expected values, including the winning update at version 2.
5. The report retains raw timing samples and nearest-rank percentiles. It records the base revision, worktree state and a digest of generated code and dependency manifests. That digest skips hidden files, external dependencies, databases, credentials and non-code assets. The SQLite version comes from the database header after shutdown.

## Observed run

Local evidence from 26 December 2026 covers a modified checkout at `768c9690a8487a82fa3ae4458f508e50da8c8d47`, Apple silicon, Node.js 25.9.0 and Go 1.26.12. Both services rejected the unauthorized write, isolated the second principal, returned 200 and 409 for competing edits, passed database checks and reopened 100 of 100 rows.

| Runtime | SQLite writer | Operation | Calls | p50 ms | p95 ms | p99 ms |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| Go | 3.54.1 | Create | 100 | 1.856 | 2.366 | 2.822 |
| Go | 3.54.1 | List | 100 | 1.587 | 2.180 | 2.339 |
| Node.js | 3.53.2 | Create | 100 | 3.006 | 3.862 | 5.531 |
| Node.js | 3.53.2 | List | 100 | 1.498 | 2.216 | 3.411 |

### Relational storage

The separate relational run used the same base and workload. Put `--relational` first. It also checks that every stored native quantity matches the expected values after the competing updates. Each service denied the unauthorized write, isolated the second owner, returned 200 and 409 and recovered all 100 records.

| Runtime | SQLite writer | Operation | Calls | p50 ms | p95 ms | p99 ms |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| Go | 3.54.1 | Create | 100 | 1.984 | 2.598 | 3.302 |
| Go | 3.54.1 | List | 100 | 2.071 | 2.690 | 3.074 |
| Node.js | 3.53.2 | Create | 100 | 3.096 | 4.753 | 12.817 |
| Node.js | 3.53.2 | List | 100 | 1.491 | 2.015 | 2.633 |

The first [unit checks](../tests/qualify-services.cjs) failed without the runner. The third failed before separate profiles were implemented. All three passed on rerun, including rejection of mismatched comparison profiles. Each profile ran once on a warm development host with different SQLite versions. These observations cannot establish performance superiority or a production capacity limit.

## Compare an independent Django run

An optional second path accepts a regular JSON file up to 64 KiB. The runner verifies the exact workload descriptor, numeric version, checks and sample counts, then recomputes Django percentiles locally. It ignores supplied summaries. Use a matching Django application with the same record access, persistence, audit, update and HTTP semantics on the same host. An independent reviewer must check those details separately. The importer cannot establish them from reported measurements.

```sh
node scripts/qualify-services.cjs /tmp/kimepop-rehearsal.json /tmp/equivalent-django.json
```

Set `runtime` to `django`, `version` to the measured release, `workload` to the exact top-level workload object in the report and `checks` to the same four verified booleans. Supply the raw durations in milliseconds as `samples.create` and `samples.list` arrays. Invalid workloads, unsuccessful checks, negative values and missing durations fail the run. The importer was tested with synthetic input. No independent Django measurements were supplied.

## Measure a local Django fixture

The live comparison uses one HTTP driver for all three services. The first and second retained runs used matching generated code and comparator digests on 27 December 2026 at the modified base above. The fixture was an external benchmark executable. It adds no generator or application runtime to this project.

```sh
node scripts/qualify-services.cjs --relational /tmp/sample-1.json --django-fixture "$LOCAL_BENCHMARK"
node scripts/qualify-services.cjs --relational /tmp/sample-2.json --django-fixture "$LOCAL_BENCHMARK"
node --test tests/qualify-services.cjs
```

Set `LOCAL_BENCHMARK` to the absolute path of a trusted, executable, regular file you have reviewed. The [launcher](../scripts/benchmark-fixture.cjs) executes it with local user privileges, no arguments and a private working directory. It supplies a temporary SQLite path in DATABASE_URL and a synthetic HS256 signing key in JWT_SECRET. Bind to 127.0.0.1 on an ephemeral port. On readiness write a single JSON line such as `{"runtime":"django","version":"5.2.20","port":41000}`. Accept SIGTERM and reopen the same database at the next launch. An executable is required for a new live run. The reports and replay checks work without it.

The comparator used Django 5.2.20, asgiref 3.14.0, sqlparse 0.6.1, PyJWT 2.15.1 and Waitress 3.0.2 with four threads. Review confirmed Django ORM storage in kp_native_claim, a unique claimId, indexed creator, integer quantity, version and timestamps, transactional audit rows, and authorization from exp, userId and permissions. The fixture accepts POST and paginated GET at /api/v1/claims and scoped GET and versioned PATCH at /api/v1/claims/{claimId}. Responses carry data and list meta.total. Use page numbers starting at one. Require claim:read, claim:create or claim:update as appropriate, or claim:* for the owner. Validate quantity as a safe integer. Return 201 for creation, 200 for a successful read or update, 409 for a conflict, 403 for insufficient access and 404 for another creator's record.

| Service | SQLite writer | Create p95 ms, run 1 / 2 | List p95 ms, run 1 / 2 |
| --- | --- | ---: | ---: |
| Go | 3.54.1 | 1.835 / 1.398 | 2.005 / 1.553 |
| Node.js | 3.53.2 | 3.442 / 2.809 | 2.544 / 1.567 |
| Django | 3.53.1 | 5.426 / 4.424 | 2.286 / 2.169 |

Each service denied unauthorized creation, isolated the second creator, recorded 200 and 409, and reopened 100 distinct records with the winning value. The tests recompute statistics from 1,200 samples. An exploratory run overlapped the deployment rehearsal and is excluded. The two retained runs followed stricter checks for distinct page identities and the winning request. Different SQLite builds, HTTP stacks, audit details, fixed service order and a shared workstation limit comparison. No throughput ranking, equivalence beyond these operations or byte-for-byte portable environment is claimed.

## Rehearse an upgrade, crash and rollback

Install matching PostgreSQL server and dump tools as in the [runtime guide](RUNTIME-ROADMAP.md#local-verification), plus OpenSSL with req -addext. Use disposable storage. The [runner](../scripts/qualify-deployment.cjs) starts local processes and a private PostgreSQL cluster. It accepts only a new output path.

```sh
node scripts/qualify-deployment.cjs /tmp/rehearsal.json
node -e 'require("./scripts/qualify-deployment.cjs").verify(require("/tmp/rehearsal.json"))'
```

The verified rehearsal covered both runtimes on SQLite and PostgreSQL 16.16. The runner compiled the Go binary and started the generated Node.js createApp on loopback. It used a local HTTPS proxy, temporary certificate and synthetic JWT identities. The operator entry point and external identity provider are outside this exercise.

1. Write 40 creator-owned claims. Verify the additional route returns 404. Stop the previous service and take an online SQLite backup of the closed service database or a PostgreSQL custom dump.
2. Add the facility module, regenerate, migrate and verify. Check that the new route returns 200, the old signing key fails and the original data and access restrictions remain intact.
3. Perform 120 authenticated list requests per profile with four clients. Require 25 distinct authorized IDs on each page. Race four version-one updates. One succeeds and three return 409.
4. Kill only the service with SIGKILL after acknowledgement. Restart PostgreSQL cleanly where applicable. Verify all 40 claims, including the committed value at version two.
5. Restore the backup into a fresh destination, start the matching previous build and verify all 40 original values, version one and the missing route. This isolates the pre-change state. Reconcile later writes before a real cutover.

Early runs exposed a reused socket, a non-JSON missing-route response and an incomplete startup attempt. The final run used fresh connections, checked the three route states and validated latency summaries against 480 raw samples. The optional KP_REHEARSAL=1 test invokes the same runner.

## Verify a local application failover

Run this opt-in test on the approved local workstation. It creates two application processes per candidate, each with the same generated code and one service-owned database. Only the primary serves normal traffic. The test uses synthetic principals and ephemeral ports bound to 127.0.0.1. It accepts no site address, production credential or existing database. Allow several minutes and use a new output file in a private folder.

```sh
node scripts/qualify-deployment.cjs --failover /tmp/kimepop-failover.json
node -e 'require("./scripts/qualification-probe.cjs").verifyFailover(require("/tmp/kimepop-failover.json"))'
node --test tests/failover-qualification.cjs
```

The runner repeats the previous build, migration, key rotation, permission checks, competing edits and recovery exercise described above. It hashes the backup immediately after capture and again before restore. It starts and checks a second application after one of the concurrent edits commits. The [independent probe](../scripts/qualification-probe.cjs) runs as a separate Node.js process without the application environment or database connection. Through private process communication it receives the local HTTPS port, public certificate, short-lived grants and the expected synthetic records. It makes its own HTTP requests and reads responses without importing application or database code. A separate review of the evidence is still required for operational sign-off.

The four profiles run concurrently in isolated workers so a synchronous build or database restart cannot block another profile’s proxy. Each worker creates its own application processes, database and HTTPS listener. Local resource contention can still affect the observations.

The local pass criteria were set before the run. They are specific to this fixture and carry no production service guarantee.

| Check | Requirement for each profile |
| --- | --- |
| TLS | Reject an empty trust store and a mismatched hostname. Authenticate the temporary certificate on every successful request using TLS 1.2 or later. |
| Identity | Both processes must deny a read-only principal's create, return zero records to another owner and reject the retired signing key. |
| Sustained load | Four concurrent reads every 500 ms for 120 batches. Complete all 480 reads in 60–65 seconds. Return all 40 distinct IDs with the expected quantities and versions each time. |
| Latency | Nearest-rank p95 at most 500 ms and no individual read over 3 seconds. Each read opens a fresh TLS connection. |
| Failover | Kill the primary after the 60th batch. Observe the primary's SIGKILL exit, one routing change and 60 complete batches from the standby. The recovery estimate must be at most 2 seconds. |
| Recovery and rollback | Recheck the winning edit at version two on the standby. Stop it and reopen the candidate after a clean database restart where applicable. Restore to a fresh destination, reopen the previous build, compare the original 40 records and verify version one and the missing route. |

The test proxy switches to the standby on a refused upstream connection. Only a GET with no response is retried. A failed write has no automatic retry. There is deliberately no in-flight mutation at the time of the crash. The probe records each batch as an elapsed start time in milliseconds, a replica number and four elapsed request durations in milliseconds. The recovery estimate uses the start of the first standby batch plus the longest of its four durations, less the fault notification time. It includes the wait for the next scheduled batch and omits the small launch skew between parallel requests.

The load and recovery report records the development base and modified-worktree flag. For each service, compare the candidate digest to the standby and the previous digest to the rollback. Those digests cover generated source, manifests and the Go application executable when present. The report also records SHA-256 for the observer, runner, temporary Go CLI, Node.js executable, OpenSSL, PostgreSQL server and dump and restore tools. Its fixture digest hashes the JSON array of lowercase SHA-256 strings for `tests/fixtures/private-postgres.cjs`, `tests/fixtures/workflow-service.cjs`, `scripts/qualify-services.cjs` and `scripts/verify-gui.cjs`, in that order. The runner verifies these inputs again before writing evidence. A digest permits comparison with a separately held copy. It cannot authenticate a self-reported result by itself.

### Local failover results

On 27 December 2026 the modified checkout at `768c9690a8487a82fa3ae4458f508e50da8c8d47` ran the four profiles in parallel on macOS arm64 using Node.js 25.9.0, Go 1.26.12, OpenSSL 3.6.3 and PostgreSQL client tools 16.16. The raw measurements cover 2026-12-27T11:24:41.044Z through 2026-12-27T11:28:22.657Z. The 1,920 sustained reads are separate from the 480 shorter page measurements. Each profile completed one cutover. Both local certificate rejection checks and both sets of access checks passed.

| Runtime | Database | Protocol | Sustained reads | p95 ms | Maximum ms | Estimated recovery ms | Reopened / rolled back |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| Go | SQLite 3.54.1 | TLSv1.3 | 480 | 11.452 | 17.33 | 502.403 | 40 / 40 |
| Node.js | SQLite 3.53.2 | TLSv1.3 | 480 | 10.662 | 20.058 | 505.973 | 40 / 40 |
| Go | PostgreSQL 16.16 | TLSv1.3 | 480 | 239.215 | 716.946 | 303.713 | 40 / 40 |
| Node.js | PostgreSQL 16.16 | TLSv1.3 | 480 | 15.052 | 125.079 | 616.588 | 40 / 40 |

The first [test](../tests/failover-qualification.cjs) failed because the probe did not exist. The retained-evidence test then failed without a report. An initial sequential attempt reached the final Node.js PostgreSQL restart after load and exceeded the harness’s 120 readiness polls. The runner discarded this incomplete attempt. The rerun used separate profile workers and up to 600 readiness polls at 100 ms intervals for process startup. Latency, throughput and cutover limits were unchanged. All four tests passed with the captured measurements. They reject incomplete profiles, failed trust checks, missed budgets, substituted batches and inconsistent backup or standby digests.

**Operational limits.** This is a single-machine application failover. The proxy, certificate and shared database are deliberately local. The test does not exercise host loss, database leader failover, real identity infrastructure or production certificates. Deployment to another environment requires approval for its exact revision, access boundaries, load objectives, backup and recovery procedure. No release or deployment approval follows from this rehearsal.
