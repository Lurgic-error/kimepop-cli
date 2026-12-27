# Generation and source performance

These are measurements of synthetic Kimepop projects taken on 23 December 2026. The working tree was under active development. The base commit was `768c9690a8487a82fa3ae4458f508e50da8c8d47`. The frozen baseline tree fingerprint was `478d8e4a0f8f391e173d897dcfd817f097b80a99d500e40dd8397a058ed740a5`. The generation snapshot was `acf90f5296a5819fc04db5888848cc3dd8d0404abad081216aeb6a1b5793755e`. The later session cache and database changes postdate that snapshot. Archive runs use the frozen copy. Source-reader reruns include the later read-cache work. No production source entered these tests.

The local evidence directory `platform/performance` contains `source-fingerprints.json`, runner copies in `tools`, raw timestamped JSON lines and nearest-rank summaries. The machine was an Apple M4 Max, 14 cores, 36 GiB, arm64, macOS 27.3 build 26C62, Go 1.26.12 and Node.js 25.9.0. `GOMAXPROCS=2`, local dependencies, isolated output, offline module cache, low-priority serial trials and at most three service workers. Other verification ran concurrently. One-minute load during the baseline ranged from 16.59 to 64.26 and after from 22.45 to 91.11. Cache pressure, OS file cache and load are uncontrolled. This is capacity evidence, not a latency guarantee or an estimate of developer productivity.

## What changed

The previous path launched a new CLI and re-scanned an increasingly large project for every module. A single service now compiles its ordered definitions through one bounded input, with one owner and one output tree. Go can run in-process on its native host. Server generation reuses compressed outputs only when generator version, service inputs, ownership and grants match. A changed upstream grant invalidates the affected consumer. Existing project regeneration compares authored fingerprints, retains unchanged files and includes dependent modules. Reuse is session-local. Downloads use stable entry ordering and dates, with ZIP64 where necessary. A generation ID binds progress and duplicate handling. Cancellation stops pending generation and removes temporary output.

The limits account for paths, metadata, per-file and per-service output, temporary storage and available memory. Individual output files remain limited to 16 MiB and owners to 256 MiB. Aggregate generation reserves scratch space and headroom. Cached compressed data is capped at 192 MiB and can be smaller. Cross-service grant syntax, access limits and per-request size checks remain independent. Insufficient resources can still reject a design before generation completes.

A repeated source listing checks filesystem identity, modification and change time at nanosecond precision and size before reusing a summary. A new session, changed content or privileged source review must still verify the relevant files. These reads deliberately have different costs.

## Results

The benchmark generator writes eight equivalent design inputs for two runtimes. The large fixture splits uneven service groups. `p50 / p95` in the next table is seconds, with three fresh processes per cell, no warmup, includes writing the ZIP and excludes archive inspection. Here p99 equals p95 (the observed maximum). A dash means all three baseline attempts hit the 60 s safety deadline. The post-change deadline was 900 s. The differing deadlines prevent calculating a speedup for those censored cells. The final 24 runs all completed. Throughput is observed module count divided by median seconds.

| Services / modules / fields / relationships | Runtime | Baseline p50 / p95 | After p50 / p95 | Modules/s after |
|---|---|---:|---:|---:|
| 1 / 10 / 1,000 / 50 | Go | 2.562 / 2.870 | 3.354 / 4.145 | 2.98 |
| 1 / 10 / 1,000 / 50 | Node.js | 9.256 / 10.294 | 7.178 / 7.741 | 1.39 |
| 10 / 100 / 10,000 / 500 | Go | 32.821 / 43.124 | 11.063 / 12.600 | 9.04 |
| 10 / 100 / 10,000 / 500 | Node.js | — | 28.114 / 33.451 | 3.56 |
| 37 / 300 / 30,000 / 1,253 | Go | — | 34.865 / 45.382 | 8.60 |
| 37 / 300 / 30,000 / 1,253 | Node.js | — | 102.790 / 120.858 | 2.92 |
| 100 / 1,000 / 100,000 / 5,000 | Go | — | 123.321 / 152.475 | 8.11 |
| 100 / 1,000 / 100,000 / 5,000 | Node.js | — | 273.705 / 467.882 | 3.65 |

Enterprise Go produced 30,202 files, 318,152,562 raw bytes, 66,910,245 ZIP bytes and a largest observed process RSS of 362,250,240 bytes. Enterprise Node.js produced 70,202 files, 273,480,946 raw bytes, 84,785,047 ZIP64 bytes and 521,469,952 bytes of maximum observed process RSS. RSS is the operating system's reported process metric, not a sum over concurrent processes. The archive runner verifies unique entries, owners, fields and references. The extraction runner checks paths and ownership and stores the digest of each ZIP.

### Interactive and existing projects

The Node GUI host received real loopback POSTs to `/generate` and progress reads. Each size had one cold request, three one-field edits and one unchanged retry. Enterprise cold times were 135.701 s for Go and 313.514 s for Node.js. Each edit reused 99 of 100 service outputs. Edit p50 / p95 / p99 was 3.977 / 4.124 / 4.124 s and 5.210 / 7.005 / 7.005 s respectively. Unchanged output hashes matched in 177 and 320 ms. The initial Node enterprise fetch reached the client's 300 s headers timeout. That failed observation remains in `after-http.jsonl`. The rerun used the same host and an HTTP client with a 900 s deadline. No browser paint time is included.

A separate model probe ran one warmup and eleven timing samples per runtime and size. At enterprise scale the current Go/Node medians in milliseconds were 2.33/2.52 for synthetic model creation, 10.92/10.65 for JSON serialization, 28.62/30.17 for import, 88.02/90.26 for validation and 1.81/2.16 for ownership grouping. `baseline-summary.json` and `after-summary.json` contain all sizes, tails, process memory and throughput inputs. Import and serialization do not include a filesystem picker or screen rendering.

Both source readers opened the **same extracted generated trees**. Each cell below has one warmup and three measured samples. Times are seconds, p50 / p95, with p99 equal to p95. The representative single-project session uses the later isolated rerun in `after-session-summary.json`.

| Enterprise operation | Before Go | After Go | Before Node.js | After Node.js |
|---|---:|---:|---:|---:|
| First source read | 99.037 / 122.781 | 40.561 / 103.308 | 51.679 / 240.828 | 42.263 / 46.826 |
| Repeat listing | 125.567 / 213.708 | 0.976 / 1.123 | 79.511 / 93.993 | 1.992 / 2.916 |
| Freshly verified member selection | 85.614 / 193.819 | 27.421 / 50.506 | 77.163 / 181.652 | 41.980 / 49.112 |

Single-project repeat reads were 16.1 / 17.3 ms for Go and 22.9 / 29.6 ms for Node.js in the later cache rerun. Some fresh reads, especially medium Node.js and large Go, were slower than the baseline. Fresh verification of 70,000 files can still take tens of seconds. The summary cache is no substitute for a source revision check before a write.

### Service creation, regeneration and runtime

One warmup and three trials on a representative 10-module service. All times in ms, p50 / p95 and p99 equal to p95. Go used `go build` and `go test -count=1 ./...`. Node.js parsed the source tree, loaded the app and ran the generated Jest suites with installed fixture dependencies. The local Node.js run recorded 70 suites, 926 passing tests and 10 declared todo cases. Startup measured a loopback SQLite health response. The first Node harness used the Go health predicate and failed. The Node-specific health assertion passed on rerun. Both artifacts are retained.

| Task | Before Go | After Go | Before Node.js | After Node.js |
|---|---:|---:|---:|---:|
| Empty project creation | 199 / 212 | 222 / 277 | 371 / 382 | 474 / 523 |
| One changed module | 257 / 262 | 252 / 270 | 1,137 / 1,309 | 641 / 712 |
| Unchanged regeneration | 249 / 266 | 289 / 306 | 1,354 / 1,424 | 695 / 727 |
| Build / source load | 1,263 / 1,919 | 1,141 / 3,998 | 1,522 / 1,689 | 1,154 / 1,408 |
| Automated tests | 9,953 / 10,594 | 9,588 / 11,856 | 21,123 / 28,612 | 21,675 / 22,601 |
| Startup through health | 382 / 429 | 430 / 441 | 2,626 / 3,006 | 5,819 / 8,884 |

One upgrade from each baseline service preserved an inserted business marker, then passed the same build, tests and loopback checks. Upgrade itself took 1,467 ms Go and 3,999 ms Node.js, one observation each. See `owner-runtime-summary.json`. These are representative builds, not a full build and test of all 100 generated services. The generation benchmark does not measure architecture paint, restoring unsaved browser work, operator approval latency or time spent writing equivalent code by hand.

## Reproduction

Start in a clean private location with the evidence runners copied from `tools`, private dependency and Go caches, installed browser dependencies, and two frozen checkouts. `BASE` and `SOURCE` are absolute checkout paths, `BASE_GO` and `GO_BINARY` the corresponding built CLIs, `BENCH_DEPS` the generated fixture's dependency directory and `OUT` an empty private results directory. Use new locations for each run. The source and ZIP checks intentionally keep fixtures for both readers.

```sh
umask 077
export GOMAXPROCS=2
node "$SOURCE/scripts/benchmark-generation.cjs" inputs
cp inputs/*.json .
mkdir -p tmp
export KIMEPOP_GO="$BASE_GO" KIMEPOP_NODE_CLI="$BASE/bin/cli.js"
BENCH_REPORT="$OUT/baseline-design.jsonl" node probe.cjs "$BASE"
BENCH_REPORT="$OUT/baseline-generation.jsonl" BENCH_TIMEOUT=60 BENCH_KEEP=1 nice -n 18 python3 scale.py
cp small-go.zip go.zip
cp small-node.zip node.zip
BENCH_REPORT="$OUT/baseline-owner.jsonl" nice -n 18 python3 single.py
export KIMEPOP_GO="$GO_BINARY" KIMEPOP_NODE_CLI="$SOURCE/bin/cli.js"
BENCH_REPORT="$OUT/after-design.jsonl" node probe.cjs "$SOURCE"
BENCH_REPORT="$OUT/after-generation.jsonl" BENCH_TIMEOUT=900 BENCH_KEEP=1 nice -n 18 python3 scale.py
node gui-bench.cjs "$SOURCE"
python3 extract.py small medium large enterprise
node sourcestats.cjs "$BASE" baseline small medium large enterprise
node sourcestats.cjs "$SOURCE" after small medium large enterprise
node sourcestats.cjs "$SOURCE" after-session small
mkdir -p owner-post/tmp
cp small-go.zip owner-post/go.zip
cp small-node.zip owner-post/node.zip
(cd owner-post && BENCH_REPORT="$OUT/after-owner.jsonl" nice -n 18 python3 ../single.py)
export BENCH_TIMEOUT=390
for label in after before upgrade
do
  BENCH_LABEL="$label" BENCH_REPORT="$OUT/$label-owners-check.jsonl" nice -n 19 python3 owner-check.py
done
python3 stats.py "$OUT"/after-{generation,http,design,owner,source}.jsonl >"$OUT/after-summary.json"
python3 stats.py "$OUT"/after-session-source.jsonl >"$OUT/after-session-summary.json"
```

The complete verification gate is separate. These focused commands were run from the working repository with the development Go CLI, test paths and private cache configured.

```sh
KIMEPOP_PREVIOUS_GO="$BASE_GO" nice -n 18 node --test --test-concurrency=1 tests/browser/generation-scale.cjs tests/generation-fixture.cjs
nice -n 18 go test -count=1 ./internal/migration ./gui
nice -n 18 go vet ./gui ./cmd/kimepop-go ./internal/migration
nice -n 18 go test -race -count=1 ./gui -run 'TestDesignerGenerationStatus|TestWorkspaceRequestBudget'
```

All 14 scale checks passed. The Go package, vet and focused race checks also passed. A separate earlier verification attempt failed closed when another edit changed a generator fingerprint during generation. The isolated run passed without relaxing the guard.

## Browser and recovery benchmarks on December 24

The isolated runners and raw results are in `platform/performance/k20`. The browser study used Playwright 1.63.0 and Chromium 153.0.8010.12 at 1440 × 900 with reduced motion. Each trial used a fresh browser context, a loopback GUI host and generated data. Each cell had one warmup and three measured trials. A single worker drove the browser. Other local checks ran on the same machine, so compare trends cautiously.

Times are milliseconds, shown as **p50 / p95**. With three trials the nearest-rank p99 is the same maximum as p95. Exact samples, process or JS heap measurements, task counts and throughputs are in `browser.jsonl` and `browser-summary.json`. Heap reports Chromium's used JavaScript memory at the measured step. The study excludes browser-process RSS and graphics memory.

**Create a project.** The real three-step wizard created a separate blank draft for each runtime and verified the new project's stored name and runtime. The baseline median and p95 were 359 / 366 ms for Go and 371 / 431 ms for Node.js. The current wizard took 481 / 525 ms for Go and 431 / 475 ms for Node.js. Creation got slower. A clean context also spent a median of about 130 ms opening the current starter screen.

**Save and reopen a project.** The first loopback runs supplied a JSON buffer through Playwright's file chooser. Later runs used files on disk. Each run used Open design, confirmed replacement, checked browser persistence and downloaded the result through Save design. Every module, owner, field name, field type, array flag, required flag, reference and relationship identity had to match. A reload then had to produce a byte-identical download. The import interval includes file selection through two browser frames after confirmation. Persistence was also timed separately. Recovery spans reload through two frames with the editor heading rendered. The download comparison followed that timer.

| Services / modules | Runtime | Import | Export | Reload | Heap after import, MiB |
|---|---|---:|---:|---:|---:|
| 1 / 10 | Go | 215 / 250 | 38 / 52 | 127 / 156 | 5.1 / 5.1 |
| 1 / 10 | Node.js | 232 / 248 | 46 / 53 | 112 / 175 | 5.0 / 5.1 |
| 10 / 100 | Go | 232 / 249 | 122 / 416 | 126 / 148 | 20.8 / 20.9 |
| 10 / 100 | Node.js | 248 / 298 | 65 / 196 | 150 / 164 | 20.8 / 20.8 |
| 37 / 300 | Go | 483 / 498 | 62 / 79 | 209 / 223 | 20.2 / 20.2 |
| 37 / 300 | Node.js | 446 / 482 | 108 / 145 | 220 / 237 | 20.1 / 20.2 |
| 100 / 1,000 | Go | 1,149 / 1,150 | 120 / 150 | 383 / 384 | 58.2 / 58.3 |
| 100 / 1,000 | Node.js | 1,066 / 1,115 | 117 / 117 | 363 / 368 | 58.4 / 65.4 |

The frozen baseline displayed the largest fixture in 799 / 949 ms for Go and 949 / 966 ms for Node.js, but could not persist it. Reload discarded all six measured enterprise imports. Its corresponding heap medians were 121.3 and 96.9 MiB. The current runs retained every measured draft. Peak observed main-thread tasks during current enterprise imports still reached 464 ms for Go and 453 ms for Node.js. Importing may therefore pause input even though reload succeeded. The separate warmed browser views do not measure opening or validating an extracted source checkout.

**Architecture and search.** A second cohort attached a directed service graph to each standard data set. The 100-service case has 5,000 cross-service contracts in addition to the original 5,000 within-service field relationships. A measurement runs from the Architecture button through the expected count of rendered service nodes and two browser frames. Search narrows the view to the final contract and verifies the displayed count. It includes rendering and two browser frames. The earlier checkout lacks this designer. There is no matched baseline for the graph.

| Services / contracts | Go open | Node.js open | Go search | Node.js search |
|---|---:|---:|---:|---:|
| 1 / 0 | 96 / 104 | 97 / 98 | — | — |
| 10 / 50 | 110 / 113 | 110 / 118 | 32 / 33 | 32 / 33 |
| 37 / 703 | 158 / 166 | 170 / 178 | 49 / 49 | 48 / 48 |
| 100 / 5,000 | 331 / 353 | 304 / 313 | 115 / 132 | 98 / 116 |

There were 112 browser contexts including 28 warmups. All 54 measured current cases passed. Of 30 measured baseline cases, 24 passed and six failed persistence. There was no search target on the single-service graph. The largest graph used a median of about 115 MiB of JS heap in each runtime. These figures do not measure user productivity against any other framework.

### Restoring an isolated database

The physical recovery benchmark used 10,000 selected module rows, a distinct sibling row and the project migration history on a disposable PostgreSQL 16.16 server. Both consoles used equivalent freshly generated source and data. This isolates changes to the console. All 16 attempts, including four warmups, passed. The backup column includes review and pg_dump. Restore starts at a fresh target review and includes pg_restore. The additional readback time covers the full restore interval and independent verification of the original and recovered copies. Status is a separate receipt read after completion.

| Console / runtime | Backup | Restore | Restore with readback | Status |
|---|---:|---:|---:|---:|
| Baseline / Go | 2,074 / 3,043 | 4,224 / 6,547 | 4,723 / 7,912 | 554 / 1,182 |
| Current / Go | 614 / 806 | 1,855 / 2,489 | 2,447 / 3,603 | 29 / 56 |
| Baseline / Node.js | 1,084 / 1,197 | 2,738 / 4,814 | 2,930 / 5,079 | 362 / 797 |
| Current / Node.js | 1,392 / 1,930 | 6,880 / 7,899 | 7,262 / 8,484 | 102 / 107 |

The Go archive was 3,716,455 bytes and the Node.js archive was 3,690,443 bytes on both consoles. The Node.js restore took longer during the current run. Each host's relative result varied with local load, startup and disk pressure. No causal performance improvement is claimed. These local trials do not establish a production recovery time objective. Physical row, ledger and index comparisons and the private PostgreSQL setup are in `k20/recovery.cjs`, `tests/fixtures/postgres-index-review.cjs` and the database checks. Raw durations and rows per second are in `recovery.jsonl` and `recovery-summary.json`.

### Reproducing the browser and restore study

Set up the private test environment in the database checks. Use a private staging directory for the evidence runners and a new empty results directory. The browser import runner defaults to a buffer upload through Playwright's file chooser. Its separate path variant uses a real private file on disk. Other than the delivery method and recording current system load, the same input and assertions apply. Only the built-in fixtures are used. The restore setup initializes a private loopback PostgreSQL cluster, creates a temporary test-only role and discards the entire cluster on exit.

```sh
umask 077
export B="$BASE" KPSRC="$SOURCE" KIMEPOP_GO="$GO_BINARY"
cd "$STAGE/k20"
export KP_REPORT="$RESULTS/browser.jsonl"
nice -n 18 node browser.cjs baseline blank go,node small 3
nice -n 18 node browser.cjs current blank go,node small 3
nice -n 18 node browser.cjs baseline standard go,node small,medium,large,enterprise 3
nice -n 18 node browser.cjs current standard go,node small,medium,large,enterprise 3
nice -n 18 node browser.cjs current graph go,node small,medium,large,enterprise 3
export KP_REPORT="$RESULTS/recovery.jsonl"
nice -n 18 node recovery.cjs current go,node 3
nice -n 18 node recovery.cjs baseline go,node 3
export KP_REPORT="$RESULTS/profile.jsonl"
nice -n 18 node profile.cjs current standard go enterprise 1
nice -n 18 node profile.cjs current graph node enterprise 1
export KP_REPORT="$RESULTS/browser-path.jsonl"
nice -n 18 node browser-path.cjs baseline standard go,node small,medium,large,enterprise 3
nice -n 18 node browser-path.cjs current standard go,node small,medium,large,enterprise 3
nice -n 18 node browser-path.cjs current graph go,node small,medium,large,enterprise 3
export KP_REPORT="$RESULTS/profile-path.jsonl"
nice -n 18 node profile-path.cjs current standard go enterprise 1
nice -n 18 node profile-path.cjs current graph node enterprise 1
python3 summarize.py "$RESULTS"
```

### Independent service samples

One complete generated service from the end of each multi-service ZIP was built and tested in isolation. This exercises the same owner boundary at increasing project sizes. It does not compile all 147 multi-service owners. Each source was verified byte for byte against the original ZIP before the temporary full archive was removed. The existing 1-service benchmark above used the same 10-module generation workload. Both suites used one warmup and three timed builds and test invocations. All 24 additional builds and 24 additional test invocations passed.

| Workspace / owner | Owner modules | Go build | Go tests | Node.js source load | Node.js tests |
|---|---:|---:|---:|---:|---:|
| 10 / domain-9 | 10 | 965 / 1,841 | 6,327 / 8,828 | 1,116 / 1,364 | 20,130 / 20,909 |
| 37 / domain-36 | 8 | 1,547 / 1,954 | 10,485 / 10,546 | 3,325 / 3,778 | 11,562 / 16,925 |
| 100 / domain-99 | 10 | 1,823 / 2,261 | 11,930 / 12,401 | 1,445 / 1,471 | 21,522 / 21,958 |

Go used a private build cache, `go build -o <temporary binary> .` and `go test -count=1 ./...`. Each Node.js sample migrated a private SQLite database, parsed every generated JavaScript source file, loaded the app factory and ran Jest in-band. The two 10-module Node.js owners each ran 70 suites with 926 passing tests and 10 declared todo cases. The 8-module owner ran 56 suites with 726 passing tests and eight declared todo cases. No todo was counted as passing. Process RSS, system load, task duration and suite counts are recorded in `k20/owner.jsonl`. The sampled archives' content digests are in `sampled-archives.jsonl`.

To reproduce the scoped runs, copy the k20 scripts to the directory with the synthetic ZIPs from the earlier generation check. Use fresh output and private dependency locations.

```sh
nice -n 18 python3 k20/sample_archives.py "$PWD" "$PWD/k20/selected" > "$RESULTS/sampled-archives.jsonl"
export BENCH_REPORT="$RESULTS/owner.jsonl" BENCH_SIZES='medium large enterprise'
export BENCH_RUNTIMES='go node' BENCH_SAMPLES=3 BENCH_TIMEOUT=390
export PYTHONDONTWRITEBYTECODE=1 PYTHONPATH="$PWD"
cd k20/selected
nice -n 19 python3 ../owner.py
python3 ../summarize.py "$RESULTS"
```

### Every service in four workspace sizes

On 24 December, a separate run checked all services in each archive. It covered 148 Go and 148 Node.js services. All 888 commands exited successfully. The Go test runner reported 7,494 top-level passes. Jest reported 138,504 passes. Both reported zero skipped tests. The same generated tests run in multiple services, so the totals measure executions. They cannot be read as distinct requirements or as end-to-end traffic across a live fleet.

| Services | Modules | Target | Setup, builds, suites | Passed | Skipped | Median per service (s) | P95 (s) | Generation (s) |
|---:|---:|---|---:|---:|---:|---:|---:|---:|
| 1 | 10 | Go | 1 / 1 / 1 | 53 | 0 | 118.02 | 118.02 | 3.55 |
| 1 | 10 | Node.js | 1 / 1 / 1 | 986 | 0 | 72.94 | 72.94 | 7.69 |
| 10 | 100 | Go | 10 / 10 / 10 | 530 | 0 | 108.29 | 138.31 | 16.28 |
| 10 | 100 | Node.js | 10 / 10 / 10 | 9,860 | 0 | 45.26 | 50.83 | 43.48 |
| 37 | 300 | Go | 37 / 37 / 37 | 1,611 | 0 | 37.65 | 79.48 | 62.70 |
| 37 | 300 | Node.js | 37 / 37 / 37 | 29,058 | 0 | 25.80 | 35.06 | 170.74 |
| 100 | 1000 | Go | 100 / 100 / 100 | 5,300 | 0 | 63.95 | 81.57 | 283.96 |
| 100 | 1000 | Node.js | 100 / 100 / 100 | 98,600 | 0 | 46.03 | 50.94 | 643.52 |

Each row represents one generated ZIP. The largest design has 100 services, 1,000 modules, 100,000 fields and 5,000 references. For each service the runner verified the owner name, module count, archive digest and safe archive paths before extracting that service to a fresh directory.

Go setup ran `go build ./...` under `protocols`, then the runner built the service with `go build -o <temporary binary> .` and ran `go test -json -count=1 ./...`. Node.js setup ran `node src/db.js migrate` on a private SQLite file. Its build check parsed the source with `vm.Script` and constructed the app. Tests used Jest with `--runInBand --silent --json` and a private cache and results file.

Times include setup, build and test in seconds per service. P95 is the nearest rank across services. Generation is the time for one separate `build-design` invocation for the entire archive. The host ran other suites concurrently and its one-minute load ranged from 21.7 to 151.19. Use this evidence for coverage. The measurements are unsuitable for estimating production latency or comparing runtimes.

### File chooser and bulk validation follow-up

The first CPU profile showed substantial time spent delivering a buffer through browser automation. The second study selected a private JSON file on disk through the native file chooser. It kept the same project data, browser, loopback host, download assertions and three samples per cell. In the first on-disk study, 48 current cases passed and the frozen checkout lost all six measured 100-service drafts on reload. The other 18 baseline measurements passed.

One regular 100-service Go profile attributed 29.7 ms of CPU time to checking module names and 19.8 ms to resolving field types. The old validator scanned the full module list once per name or related field. Resolving runtime-specific fields could also scan all service profiles. The new validator creates one temporary directory per validation pass. It resolves the owner, local module names, generated model names, profiles and parent modules through that directory. Legacy names remain unique across the workspace. Explicit architecture documents use service-local names. No lookup survives a rename or ownership change.

The browser also prepares compressed data before asking the operator to replace a draft. Confirmation checks for changes in this tab and the stored copy before saving. A denied save now leaves the original visible and available to download. This changes what the preview and confirmation timings include.

**Measured work.** The regression counted indexed reads of the module array over the same 1,000 modules and 5,000 references. Both runtimes fell from 3,495,000 reads to 4,000 per plan. The bulk name check made 2,000 reads. Profile-name reads over 99 mixed profiles fell from 49,797 to 297. These are access counts for the specified fixtures. They exclude the separate work of reading, packing, validating fields and rendering. The follow-up CPU profiles no longer showed module-name checking or field-type resolution in the leading samples. Compressing the data, validating graph relationships and tracking editor history still use the main thread.

**End-to-end browser observations.** The same file-path runner passed 48 of 48 current measurements again after the change. Each cell shows p50 / p95 milliseconds, except the heap column in MiB. With three samples p99 equals p95. The longest task is Chromium's observed maximum through the post-import snapshot. It includes startup. For the graph cohort, the last two actions are opening Architecture and filtering 5,000 contracts to one matching result.

| 100-service cohort | Import | Download | Reload | Longest task | JS heap | Architecture | Search |
|---|---:|---:|---:|---:|---:|---:|---:|
| Go, before | 748 / 1,165 | 121 / 138 | 327 / 344 | 229 / 245 | 39.1 / 39.1 | — | — |
| Go, after | 982 / 1,015 | 96 / 132 | 274 / 294 | 117 / 137 | 46.5 / 46.5 | — | — |
| Node.js, before | 665 / 715 | 147 / 206 | 309 / 326 | 220 / 234 | 39.1 / 39.2 | — | — |
| Node.js, after | 534 / 1,031 | 106 / 183 | 239 / 272 | 103 / 105 | 46.3 / 46.3 | — | — |
| Go graph, before | 765 / 767 | 559 / 607 | 408 / 493 | 285 / 303 | 59.9 / 70.0 | 263 / 327 | 83 / 113 |
| Go graph, after | 1,281 / 1,283 | 637 / 715 | 381 / 395 | 247 / 292 | 78.3 / 78.3 | 318 / 351 | 115 / 116 |
| Node.js graph, before | 1,182 / 1,248 | 893 / 1,021 | 376 / 511 | 318 / 372 | 59.8 / 59.8 | 261 / 319 | 83 / 99 |
| Node.js graph, after | 1,232 / 1,265 | 449 / 555 | 323 / 427 | 245 / 276 | 71.0 / 78.3 | 319 / 351 | 82 / 114 |

The standard drafts had shorter median main-thread pauses and reload times. Go's median end-to-end import took longer. Both graph imports took longer and heap snapshots increased across all four cohorts. The first on-disk enterprise runs recorded one-minute machine load averages of 51–65. The second recorded 23–26. Other console edits were in progress. These measurements alone cannot establish causality or predict production timings. Reproduce the follow-up using the same private staging environment as above.

```sh
export KP_REPORT="$RESULTS/browser-directory.jsonl"
nice -n 18 node browser-path.cjs current standard go,node small,medium,large,enterprise 3
nice -n 18 node browser-path.cjs current graph go,node small,medium,large,enterprise 3
export KP_REPORT="$RESULTS/profile-directory.jsonl"
nice -n 18 node profile-path.cjs current standard go enterprise 1
nice -n 18 node profile-path.cjs current graph node enterprise 1
python3 summarize.py "$RESULTS"
```

### Timing visible changes and checking save integrity

One last case showed that an older architecture document could cause two browser writes. Its optional properties had a different order from the editor's normal layout. The importer now prepares the same layout the editor will display. The regression observes one successful storage call, checks every architecture ID, and compares the saved copy after reload.

This last measurement also separates browser events from automation waits. The browser records the upload field's change event, observes review insertion and waits two animation frames. It then records the confirmation click, observes the editor with the dialog closed and waits two frames. The sum excludes the operator's reading time. Timings are browser observations of those events. They do not measure a physical display. The file chooser, buttons, persistence, download comparison and reopening checks stayed in place. Intervals from this runner should be compared within this table.

| 100 services | Choose to review | Confirm to editor | Both browser intervals | Including automation | Longest browser task | Heap, MiB |
|---|---:|---:|---:|---:|---:|---:|
| Frozen checkout, Go | 272 / 517 | 145 / 146 | 416 / 660 | 479 / 728 | 136 / 137 | 25.3 / 25.5 |
| Frozen checkout, Node.js | 397 / 480 | 138 / 142 | 535 / 618 | 606 / 688 | 129 / 133 | 25.1 / 25.1 |
| Current Go | 333 / 392 | 123 / 123 | 455 / 515 | 526 / 593 | 107 / 107 | 45.8 / 45.8 |
| Current Node.js | 328 / 351 | 120 / 120 | 446 / 471 | 521 / 540 | 103 / 104 | 45.8 / 45.8 |
| Current Go with graph | 410 / 482 | 192 / 194 | 602 / 671 | 679 / 745 | 177 / 179 | 58.8 / 58.8 |
| Current Node.js with graph | 395 / 460 | 196 / 197 | 592 / 654 | 670 / 734 | 182 / 182 | 58.8 / 58.8 |

Values are p50 / p95. Each column uses raw samples from that interval, so sums of displayed medians can differ from the median of sums. The frozen checkout **lost all six measured enterprise drafts**. Its timings describe display only. All 48 current measurements passed persistence, identity and round-trip checks across all four sizes. A separate model probe, one warmup plus eleven samples per cell, measured 100-service validation at 24.17 / 33.91 ms Go and 22.50 / 31.60 ms Node.js. Grouping took 1.06 / 1.14 ms and 1.14 / 1.47 ms. The remaining long tasks suggest further work on the graph and serialization. The measurements support neither a blanket speed claim nor a comparison with another framework.

```sh
export KP_REPORT="$RESULTS/browser-visible.jsonl"
nice -n 18 node browser-visible.cjs baseline standard go,node small,medium,large,enterprise 3
nice -n 18 node browser-visible.cjs current standard go,node small,medium,large,enterprise 3
nice -n 18 node browser-visible.cjs current graph go,node small,medium,large,enterprise 3
python3 summarize.py "$RESULTS"
cd "$STAGE"
BENCH_REPORT="$RESULTS/directory-design.jsonl" nice -n 18 node probe.cjs "$SOURCE"
python3 stats.py "$RESULTS/directory-design.jsonl" > "$RESULTS/directory-design-summary.json"
```

### Import acceptance

The private artifact folder `platform/performance/k20/checks` retains the failed assertions, screenshots before and after, source fingerprints and passing outputs. Tests used disposable loopback hosts, Chromium, reduced motion and synthetic projects. Storage denial and the delayed first file read were injected in the browser. Conflict checks used two real tabs against the same origin. Local storage has no cross-tab transaction primitive. These checks cover an intervening edit detected at confirmation and a delayed file completion. They do not prove atomic exclusion between simultaneous processes.

| Check | Verdict | Method and observation |
|---|---|---|
| B1 | Met | Light 1440 px, dark 768 px and forced colors 320 px. The dialog uses the shared full outline and joined sections. See `import-quota.png`, `import-conflict.png` and `import-large-cancel.png`. |
| B2 | Not applicable | The operating system file chooser handles file selection. This change adds no custom picker or disclosure. |
| B3 | Not applicable | No joined choices on the file review. |
| B4 | Met | All three controls measured equal in width and height. At 320 CSS px with 200% text they stacked without horizontal overflow. See `widths-before` and the three current captures. |
| B5 | Met | The file, size, named replacement and feedback stay inside the shared dialog. The header keeps its close control. |
| W1 | Met | Escape kept the current URL, title and field on conflict. Neighbor tests covered return to the project directory and keyboard focus in the long project list. |
| W2 | Met | An older file arrived after a second file opened. Only the latest review remained. Invalid names, crossed owner boundaries and route conflicts left the URL and stored draft intact. |
| W3 | Met | An intentionally unfinished field survived import. Canceling the 1,000-module review preserved the original. The denied-save message received focus while file and choices stayed available. |
| W4 | Met | The UI displayed filename, format and size. The original download matched during denial. Current large-file imports exported every scoped field and relationship and reopened byte-identically. |
| W5 | Met | The quota case retried with one confirmed write. A second tab prevented replacement. The architecture regression observed one write and unchanged data on reload. |
| W6 | Not applicable | Replacement is a synchronous local commit after preparation. The browser reports storage failure directly. Database receipts are covered separately. |
| W7 | Not applicable | One named draft is replaced. There is no bulk decision queue. |
| W8 | Not applicable | Saving a design downloads the complete draft. This action has no filtered selection or background export job. |

Run the checks from the source checkout using the isolated environment above. The sets overlap.

```sh
nice -n 18 node --test --test-concurrency=1 tests/gui-module-names.test.js tests/gui-schema.test.js tests/gui-project-naming.test.js tests/browser/module-directory.cjs
nice -n 18 node --test --test-concurrency=1 tests/browser/module-directory.cjs tests/browser/domain-ownership.cjs tests/browser/domain.cjs tests/browser/fields-scope.cjs tests/browser/workspace-scale.cjs tests/browser/architecture-layout.cjs
nice -n 18 node --test --test-concurrency=1 tests/browser/import-review.cjs tests/browser/draft-recovery.cjs tests/browser/module-directory.cjs tests/browser/architecture-layout.cjs tests/browser/workspace-scale.cjs
nice -n 18 node --test --test-concurrency=1 --test-name-pattern='Projects imports|Opening a saved|architecture is independent|a design larger|large unique schemas|an earlier checkout|late compressed|Only main scrolls|A long project' tests/browser/workbench.cjs tests/browser/project-canvas.cjs tests/browser/project-navigation.cjs
```

In order, 17, 47, 26 and 9 checks passed with no skips. The 47-case suite initially passed 45. Two mixed-runtime archive downloads timed out. A separate diagnostic replay observed HTTP 200 on both. Both downloads also passed in the unchanged suite on rerun. The original timeout cause remains unconfirmed. The final two suites followed the single-write architecture refinement.

### Service map interactions with the same project files

We ran Chromium 153.0.8010.12 locally on three source snapshots. Each opened the same eight synthetic files in separate browser contexts. We excluded one warm-up per file on each build from the medians below. All 96 runs, including warm-ups, matched the input bytes after reload and retained the checked module, field and dependency data after layout, undo and export. `platform/performance/k20/compare.py` checks the eight file digests, trial counts, warm-ups and outcomes before producing `comparisons.csv`. The three sets of raw measurements are `pair-*.jsonl`.

Time is in milliseconds. Open runs from the Architecture click through rendering every service card and a frame. Filter finds one exact operation in the relationship list. Find searches for the last service's module. Select measures Enter through the selected card, URL and a frame. Layout includes preview and apply as separate actions. Pan uses a minimap arrow and verifies viewport displacement.

| Services / modules / fields / contracts | Design | Open | Filter | Find | Select | Preview | Apply | Pan |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| 1 / 10 / 1,000 / 0 | Go | 108 | — | 32 | 66 | 67 | 65 | — |
| 1 / 10 / 1,000 / 0 | Node.js | 103 | — | 32 | 66 | 66 | 66 | — |
| 10 / 100 / 10,000 / 50 | Go | 145 | 47 | 33 | 66 | 83 | 82 | 32 |
| 10 / 100 / 10,000 / 50 | Node.js | 131 | 48 | 33 | 66 | 83 | 83 | 32 |
| 37 / 300 / 30,000 / 703 | Go | 167 | 47 | 49 | 116 | 83 | 82 | 33 |
| 37 / 300 / 30,000 / 703 | Node.js | 161 | 47 | 49 | 116 | 82 | 99 | 32 |
| 100 / 1,000 / 100,000 / 5,000 | Go | 304 | 130 | 115 | 316 | 116 | 133 | 33 |
| 100 / 1,000 / 100,000 / 5,000 | Node.js | 314 | 131 | 115 | 332 | 116 | 133 | 33 |

The single card fit inside the viewport and had no relationships. Filter and pan were inapplicable. These are wall times including browser automation, layout and frame scheduling. The runtime labels identify the design format. The checks did not start 100 live services.

| Source snapshot, 100 services | Go open / select | Node.js open / select | Longest selection task, Go / Node.js |
|---|---:|---:|---:|
| Dune, `13813c54c74f` | 475 / 583 | 501 / 599 | 272 / 284 |
| Fern, `871a4dcdf6b5` | 339 / 449 | 333 / 433 | 244 / 244 |
| Glade, `6283fccb388c` | 304 / 316 | 314 / 332 | 98 / 100 |

The last column uses the longest task observed in the three measured trials for each runtime. The new map performs one initial relationship draw. Selecting a contract while staying on that map reuses the validated revision and serializes the entire draft zero times. Changes to the document and project still take the full validation and persistence path. Search positions the destination once, saving the old camera for Back. Regression checks in `tests/browser/architecture-layout.cjs` and `tests/browser/architecture-views.cjs` exercise these behaviors independently of the timings.

At the largest size the last snapshot used a median 92.5 MB of JavaScript heap on the open map and showed 7,024 DOM nodes on both runtimes. Memory samples depend on garbage collection. Glade still recorded tasks of up to 327 ms during import and 236 ms on reload, outside the map interaction. A complete selection can also take more than 300 ms. The trials ran serially by build in the order Glade, Fern, Dune alongside local verification. One-minute load was 19.0–21.8. Other source changes and concurrent load make this observational evidence. Attribution to a single optimization would require another controlled study.

To repeat on a checkout with the GUI browser dependencies installed, set `K20` to the local evidence folder `platform/performance/k20` and run from the checkout. Use a different output filename for each build.

```sh
out="$(mktemp -d)"
export NODE_PATH="$PWD/node_modules${NODE_PATH:+:$NODE_PATH}"
export KPSRC="$PWD" KP_REPORT="$out/pair-current.jsonl" KP_PROFILING=0
nice -n 14 node "$K20/graph-interaction.cjs" current graph go,node small,medium,large,enterprise 3
cp "$K20/compare.py" "$out/"
python3 "$out/compare.py" current
```
