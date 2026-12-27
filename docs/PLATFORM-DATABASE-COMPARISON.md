# Compare schema versions and check saved relationships

Use this review when the local design, source files and database may have changed independently. Open a trusted single-service Go or Node.js project with a configured PostgreSQL, MySQL, MongoDB or SQLite profile. The host runs the project's migration tooling. Choose a read-only account for inspection.

## Check a version before proposing changes

Open **Migrations & backfills** and select **Compare versions** under **Database changes**. Opening the page alone does not start a live comparison. The drawer reports the selected service, profile, database and time of the check.

| Layer | What the drawer checks | What to do with a discrepancy |
| --- | --- | --- |
| Draft | Public field paths, types, relationships and visible field details from the dictionary. Unsaved edits stay in the browser. | Use **Open schema**. A change to one known module opens that module. Review the full source change separately, including private rules and formulas. |
| Saved source | The compiler compares the saved definitions with the latest local revision file. With no revision files it reports a baseline. | Use **Review schema** for saved changes. **Prepare revision** creates a source file in a separate reviewed step. |
| Revision history | How many local files the target has applied and how many remain pending. | For a conflict, check the profile and restore the original revision files. Apply pending versions in order with the matching source. Preserve the existing ledger. |
| Observed database | The migration preflight checks managed records and the supported runtime contract. The drawer reports a count only when available. | Use **Review fields** for a required backfill or **Backfill numbers** for the number register. |
| Storage layout and physical indexes | Each driver checks the supported objects described below. The check uses the saved project and the active connection. | If one visible module is affected and the editor has no pending changes, **Review indexes** opens its declarations. Inspect differences and existing records before proposing changes. |
| Apply permission | PostgreSQL has a separate privilege check. Other profiles show **Not verified**. | Verify the intended account before opening a separate migration review. A successful comparison never grants write access. |

**Not verified** means the check did not establish a result. A connection error, missing privilege or unreadable report cannot establish drift. A catalog warning calls for checking access and comparing the managed objects with the applied revision. Compare again after resolving an issue. The read-only comparison never returns an approval, executes a repair or changes a saved revision. Both the source version and active settings are checked again before the host returns its answer.

The record count describes the saved preflight at the time of the check. It does not estimate the rows a future change would update. The compiler may scan all managed rows. This check does not inspect every catalog object or predict lock duration. For a write, verify a recent backup and practice restoring it to a separate target. Review the change list, affected rows, dependencies and reversibility. Use a separately reviewed forward repair for changes the rollback tool cannot reverse.

## Check physical indexes

| Profile | Coverage |
| --- | --- |
| PostgreSQL | The previous comparison and permission checks still apply. Use **PostgreSQL inspection** for physical index details and **Database indexes** for Node.js document indexes. |
| MySQL | Go and Node.js check the generated document table, its required columns, engine and primary key. Go also requires the bucket index. Managed public index declarations are compared against the installation registry and the observed definition. Use MySQL 8 with expression and visibility metadata. |
| MongoDB | Go checks the managed collection and bucket index, then compares managed public indexes against their installation records. Node.js checks generated model indexes in a collection whose identity matches the stored revision. The comparison includes key order, direction and uniqueness. Hidden indexes or unexpected filters can change the result. |
| SQLite | Go uses the migration compiler's digest of managed schema objects. Node.js checks the document table and the saved physical definitions of supported public indexes. Select an existing file. |

**Indexes awaiting installation** means the host found neither a physical object nor an installation receipt for a saved declaration. Verify the installation history before creating anything. A managed receipt with a missing index, a modified definition or a missing generated MongoDB model index produces **Physical indexes differ**. An object with no ownership receipt cannot establish a managed match. Follow **Index check incomplete** or **Partial coverage** by reviewing the original installation and catalog with the database administrator.

These additional checks cover single-service projects without tenant, identity-provider or deployment bindings. They exclude protected modules and scoped records. They check the supported saved keys, leaving extra database objects, custom storage, nested MongoDB indexes, text search, arbitrary partial predicates and application query behavior outside the result. The host checks at most 64 modules, 256 declarations, 1,024 SQL key parts and 128 physical indexes per MongoDB collection. Network history checks use at most 512 revisions and 1,024 journal events. Operations can stop earlier on missing permissions, unsupported metadata, size limits or timeouts. Metadata and record checks have separate read-only snapshots. Pause other writers and repeat the review after an external schema change.

## Find references whose targets no longer exist

The console operator must first enable the existing PostgreSQL inspector with `KIMEPOP_INSPECT_POSTGRES=1`. In **Database connections**, test the selected profile. Open **Review migrations**, choose **Inspect module** under **PostgreSQL inspection**, then select **Review references**.

1. Search by field or target module. Only checked, public, single-value references in the saved service qualify. Listing them does not scan business rows.
2. Select **Check** for one relationship. Neither a record ID nor a query is needed. The result counts source rows that match a target, point to a missing target, have no value or contain an invalid value. Missing optional values are separate from missing targets.
3. For an issue, ask an authorized record administrator to review that field in the owning module. Restore missing targets or correct the references through the normal application rules. **Check again** reads a fresh snapshot. **Back to references** restores the search and focus.

The check compares Go record IDs and Node.js application IDs, even when a Node.js document has a different physical storage key. It uses the saved definitions at the time of the check. Run **Compare versions** separately to verify migration history. A matching row can be archived. The owning application must still authorize access and validate each transition.

### Limits and isolation

- Both the source and target must fit within **5,000 records each**. The inspector requests one extra row per side to identify an incomplete check. It displays the first 128 eligible fields. IDs must be nonempty strings of up to 256 bytes. Duplicate or invalid target IDs, missing scope evidence, revoked access and timeouts cannot yield a successful conclusion. An inconclusive check returns no partial counts.
- Only the saved service and selected, recently tested profile qualify. Changes to source or settings require retesting. The host derives the target from disk and rejects supplied SQL, predicates, target names, lookup values and transfers across services. It verifies migration ownership and database access in a read-only, repeatable-read transaction with statement and lock timeouts.
- The inspector excludes tenant bindings, isolated deployments, protected or scoped modules, IAM records, relational projections, nested and array references, and advanced hierarchy, status and matching-field conditions. A different schema, row-level security or an unverified role prevents inspection. Use the owning application's authorized workflow for those cases.
- Only counts and approved field and module names reach the console. Record IDs and values stay in PostgreSQL. The local inspection receipt records scope, operation and outcome separately from the application's business audit. The check issues no migration approval.

See Database review for the larger migration, inspection and recovery workflow.

## Verify with isolated fixtures

Use a local PostgreSQL bin directory for `KP_PRIVATE_PG_BIN`, a matching Go CLI for `KIMEPOP_GO` and `KIMEPOP_GUI_TEST_GO`, and the local generated-service dependencies on `NODE_PATH`. The tests create their own projects, loopback clusters and test roles. They do not accept a database URL.

```sh
node --test --test-concurrency=1 tests/postgres-comparison.cjs tests/postgres-references.cjs
node --test --test-concurrency=1 tests/browser/postgres-comparison.cjs tests/browser/postgres-references.cjs
node --test --test-concurrency=1 tests/browser/postgres-recovery.cjs
node --test --test-concurrency=1 scripts/gui-live/comparison.cjs tests/browser/storage-comparison.cjs
sh scripts/verify-gui-live.sh --comparison
```

The storage tests create temporary SQLite projects locally. The opt-in `--comparison` runner uses disposable MySQL and MongoDB fixtures to change index definitions and remove indexes, then checks whether inspection altered the database. The recovery test starts one generated service and a private PostgreSQL cluster at a time. Install the local Playwright browser and make the matching Go build dependencies available first. Set `KP_EVIDENCE` to a private output folder for screenshots.

Each run writes two records through the authenticated API, stops the writer and verifies a separate copy of the database. It checks read-only and denied accounts, forces a PostgreSQL rejection during a reviewed migration, then restarts the database and reopens the GUI. The operator reviews the pending file again. The test discards the successful browser response and uses **Check status** to verify the result without a second submission. It checks a cancelled fill preview, index drift and duplicate keys before restarting the service and comparing every record and business audit with its original.

The cluster restarts are clean shutdowns. The copy stays inside that cluster. Test external backups, restore procedures and crash recovery separately before deployment.

## Check a restored copy before switching connections

In **Console → Backups & restore**, find the original snapshot, choose **Restore copy**, enter an unused destination name and choose **Review restore**. Check the snapshot ID, capture time, checksum and destination before confirming. Restoring creates a separate copy and keeps the current connection active. If the response is lost, use **Check status** for that attempt.

The review can compare a small SQLite snapshot directly with the saved project’s migration files. A native PostgreSQL, MySQL or MongoDB dump needs a restored database first. **Details** preserves the comparison made at review time.

Once the restore is complete, keep the original profile selected. Choose **Check copy** on the restore row. This reads the inactive copy’s migration history and compares it with the current files. **Check again** reads fresh results. Closing the dialog discards the live result. Neither action switches connections, changes a migration, grants approval or starts a service.

| Result | Next step |
|---|---|
| Revision files match | Check the physical schema, business data and writes made since capture. Matching migration history alone cannot certify the application or its data. |
| Copy is behind | Recover the source version for each missing revision. Start at the suggested number and review each step in order in an isolated workspace. |
| Copy is ahead | Open the matching project version. Avoid downgrading the restored database. |
| A revision differs | Keep the copy offline and recover the exact migration files from the service that wrote it. |
| Missing files, unavailable history, denied access or a review limit | Resolve the specific issue shown. An inconclusive comparison establishes neither compatibility nor drift. |

**Check copy** uses the saved destination and original service identity. It requires a completed restore and the matching connection profiles. Bound deployments, tenant or service-purpose restrictions, enterprise profiles and external OIDC access require their own authorized recovery procedure. The comparison returns counts and the first conflicting revision number where available. No row values, private field names or connection strings are returned.

SQLite also compares file bytes with the backup checksum. A planned migration or edit can change the bytes. Close active writers before checking. Native database dumps do not provide a byte comparison to a running database. The check reads up to 512 revision files (4 MiB each, 16 MiB total), 1,024 journal events and a 64 MiB SQLite file. It does not run project code.

For an independent rehearsal, use an isolated trusted project with its matching source and a connection pointing only to the copy. Run `kimepop-go migrate verify` or `kimepop migrate verify` there. Reconcile later writes, check business records and review changes separately before any switch.

### Reproduce the restore checks

Set `KIMEPOP_GO` and `KIMEPOP_GUI_TEST_GO` to a trusted local Go CLI and use the prerequisites in [GUI verification](GUI.md). Use a private console home and evidence directory. The optional two-compiler test needs `KP_PRIOR_GO_CLI` and `KP_PRIOR_NODE_CLI` pointing to a reviewed prior Go binary and Node.js CLI script. Without those paths the same compiler generates all three service versions.

```sh
node --test --test-concurrency=1 tests/restore-versions.cjs tests/backup-recovery.cjs tests/migration-review.cjs
node --test --test-concurrency=1 tests/browser/backup-recovery.cjs
KP_RESTORE_HISTORY=1 node --test --test-concurrency=1 tests/browser/backup-recovery.cjs
node --test --test-concurrency=1 tests/sqlite-migration-compatibility.cjs
KP_BACKUP_PROFILES=both sh scripts/verify-gui-live.sh --backup
```

The last command creates isolated local PostgreSQL, MySQL and MongoDB fixtures for both runtimes. It requires Docker, local MongoDB tools and cached build dependencies. It verifies generated migration history on the restored databases and independently checks that later primary writes stayed on the primary.

### Rehearse a compiler change

Choose two trusted local builds with migration support for all three databases. The current build comes from this checkout. Point the two variables below at absolute paths in an earlier build. The runner executes these tools, so review their source first. It refuses the same Go executable bytes or the same Node.js generator inputs even when the path differs.

```sh
KP_BACKUP_PROFILES=history \
  KP_PRIOR_GO_CLI=/path/to/earlier/kimepop-go \
  KP_PRIOR_NODE_CLI=/path/to/earlier/bin/cli.js \
  sh scripts/verify-gui-live.sh --backup
```

For each service the earlier compiler creates and applies the first revision. The console backs up the database, reviews the framework upgrade in a copy and verifies that an authored change survives. The runner then restores a separate database and checks its revision before and after the primary advances. It also checks that restricted SQL history does not reveal a revision count. Use `KP_BACKUP_PROFILES=both` for a single build. Omitting the variable keeps the ordinary Node.js backup checks.

### Check archived Node.js projects

The Node.js releases `v3.3.1` and `v3.3.2` used MongoDB without revision files. **No migration files** in **Check copy** leaves compatibility unverified. Use the original service in an isolated environment pointed only at the restored copy. Check data and associated audit records before considering any switch.

Run the following checks from a local checkout with both pinned Git tags, matching generator dependencies, the generated service dependencies on `NODE_PATH`, Playwright Chromium, `mongod`, `mongodump` and `mongorestore`. Use a private temporary directory and a private console home.

```sh
KP_PRIVATE_MONGOD="$(command -v mongod)" node --test --test-concurrency=1 \
  tests/integration/backup-compilers.cjs \
  tests/integration/release-upgrade.cjs \
  tests/integration/release-browser.cjs
```

These checks generate disposable projects from the tagged source, edit a use case, then review and apply **Project tools → Upgrade framework** in a separate working copy. They also run the original and upgraded services against a private MongoDB replica and read the restored record with the recovered service. They establish no released Go or historical SQL compatibility.

Framework upgrade recovery is manual. Keep the original source and dependency versions. If you need to reconstruct an earlier checkout, work in a separate copy. Verify the reviewed files and the saved originals in `.kimepop/.gui-backups/<review-id>/`. Restore the originals to their relative paths. Remove only additions listed in `added.json` after checking for later edits. Compare the result against the original checkout before starting it. Recover the database separately through **Restore copy**.
