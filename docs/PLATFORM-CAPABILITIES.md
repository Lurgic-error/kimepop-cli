# Kimepop console and CLI guide

Use the [command index](CLI-SURFACES.md) to find the corresponding GUI task for a Go or Node.js command. It includes reviewed alternatives for operations that can overwrite work.

For a project with multiple services, open the [Architecture walkthrough](DESIGNER.md) or [trace the impact of a proposed edit](PLATFORM-IMPACT.md).

Use this guide to choose a screen or command for a Go or Node.js service. See each feature guide for setup and limitations.

[Start a project](#start-a-project) · [Data](#data-and-schema) · [Logic and access](#business-logic-and-access) · [APIs and records](#apis-records-and-events) · [Operations](#reports-and-operations) · [Upgrade](#upgrade-a-trusted-project) · [Recovery](#recover-the-right-layer)

## Start a project

1. In a trusted generator checkout with dependencies installed, run `npm run gui -- --port 0`. From installed packages use `kimepop gui --port 0` or `kimepop-go gui --port 0`. Open the printed loopback address. The default port without that option is 4317. A different port has a different browser storage area. Download a design before changing addresses.
2. Choose **New project → Details → Identity → Review**. Select a runtime and database. SQLite is convenient for an isolated first run. Select **Embedded** for accounts in the application, **Standalone** for a separate issuer, or **External** to rely on another provider. **Create project** creates a browser draft.
3. Use **Overview → Add module** for a resource owned by a service. Use **Create service** for a separately running application. Select a module under **Modules** to open **Details**, **Edit fields** or **Configure**. **Save design** downloads JSON. **Generate project** builds a ZIP. Neither starts the service.
4. Extract the ZIP into a fresh directory. Choose **Open project → Choose folder…** and open that directory. A workspace root contains `services.json`. A service opened by itself has no access to its siblings. As an alternative, run `kimepop gui --project . --port 0` from the trusted project or workspace root. Keep the printed private link local.
5. In the selected service choose **Check setup** or **Set up project**. Review dependencies, configure authentication and test **Database connections**. Initialize only an empty target. On populated databases review [the migration steps](#review-a-schema-or-data-change) first. An eligible empty IAM directory offers **Users & authentication → Set up administrator**. Then use **Server → Start server**, check health, sign in and open **Records**. An application account and a database login have separate permissions.

**For a workspace with standalone IAM**, configure the identity owner and its database first. For a trusted local workspace using **Local sign-in**, review the issuer and each consumer separately before starting them. Start the issuer first. A consumer uses **Users & authentication → Connect IAM**. Keep service data and authorization boundaries separate. Moving the issuer does not copy accounts, credentials or permissions automatically. See [service setup](../gui/web/SERVICES.md) and access checks.

**To resume work**, select the project name in the header. **All projects → Import design** creates a separate copy. **Open design** reviews a replacement of the active draft. In a source folder, **Review changes** previews files before committing changes. Only trusted projects should be opened because generation, tests and startup can execute project code.

**To check ownership from a terminal**, run `kimepop workspace-status` or `kimepop-go workspace-status` in the folder that contains `services.json`. Add `--json` for a machine-readable comparison. Add `--contracts` to check both owners’ contract files and distinguish configured deliveries from documented dependencies. Both use the [same service checks](GUI.md#compare-ownership-from-a-terminal) as **Review ownership**. They leave the project unchanged.

### Which installation do I need?

| Goal | Requirement |
| --- | --- |
| Full console for either runtime | Use the matching Node.js package. The Node launcher finds `kimepop-go` on PATH or via `KIMEPOP_GO`. The Go launcher accepts `KIMEPOP_NODE_CLI` pointing to the matching absolute `bin/cli.js`. |
| Offline Go generation | `kimepop-go gui --designer` selects the embedded Go designer. Opening trusted folders, generating Node.js and using the full operations console require the Node.js host. |
| Go database choices | Standard and enterprise Go support PostgreSQL (default) and SQLite. Standard Go also offers [MySQL and MongoDB](GO.md#mysql-and-mongodb-document-services) with local IAM, managed files, tracked numbers and reviewed physical indexes. Its [SQL Server and Oracle](GO.md#sql-server-and-oracle-document-services) profiles exclude those features. |
| Node.js database choices | Interactive `kimepop new NAME` asks for a database. Select MongoDB, PostgreSQL, MySQL or SQLite. Noninteractive creation defaults to MongoDB. Pass `--db` in scripts. Node SQL services use a document table. |
| Live data and identity | Use a dedicated target per service. Node.js MongoDB reads `MONGO_URI`. Go and the Node SQL adapters read `DATABASE_URL` in their driver-specific formats. Use a replica set for transactional MongoDB tests. Keep credentials in protected settings. Changing database engines requires a separate data transfer. |

### Check your CLI version and download reference files

Open a design or service and choose **Guide → CLI reference and downloads**. The version and list of field types come from the selected runtime. For Go you can download the module schema and shell completions for Bash, Zsh and Fish. The console saves completions as text for review. It does not install them. See the command comparisons.

### Reproduce a small design

Choose one block from a fresh parent directory. Each creates a service folder with one module and the IAM preset. These are source generation commands. They leave dependency setup, database initialization, administrator creation and startup to the setup flow above.

```sh
kimepop-go new supply-go --db sqlite
cd supply-go
kimepop-go m item --fields 'name:string!,sku:string!,stock:integer'
kimepop-go add-iam
kimepop-go gui --project . --port 0
```

```sh
kimepop new supply-node --db sqlite
cd supply-node
kimepop m item --fields 'name:string!,sku:string!,stock:integer'
kimepop add-iam
kimepop gui --project . --port 0
```

For a mixed workspace, design ownership and IAM in the console. Download the JSON and run either `kimepop build-design supply.kimepop.json -o supply.zip` or `kimepop-go build-design supply.kimepop.json -o supply.zip` with the actual filenames. Choose an unused ZIP path. The design determines each service's runtime. Both commands use the Node.js host and need the Go executable for Go services. The separate [Go workspace manifest](GO-WORKSPACES.md) uses `kimepop-go workspace` and has its own format.

## Find a feature

Open **Console** or press **⌘K** or **Ctrl+K** and search for the tool name. The text in parentheses below is the `view` parameter. For example, `?view=module-config&module=product` opens configuration for the starter product. Pick the owning service first when names repeat. Use the app's links to retain the current project, workspace or tenant session. A view name never grants access.

The CLI columns show commands and their relevant flags after `kimepop-go` or `kimepop`. `M` is a module name, `F` a field and `JSON` a quoted options object. `m` means `add-module`. Combine `--fields SPEC` with `--field-options JSON` or `--module-options JSON` when the settings refer to new fields. The options shown on `m` also apply to `add-sub-module PARENT CHILD` unless noted. For existing modules edit the service's own spec and preview `generate M --dry-run`. Use the GUI for a reviewed source change. A cell saying **No command** means the public generator CLI has no direct command for that operation. A generated application's npm script is labeled separately.

Implementation paths in the tables are relative to [`gui/`](../gui/). `web/` is the browser code. Parent-directory paths point to generator or runtime code. See [the tool directory](../gui/web/console.js), [Go command dispatch](../cmd/kimepop-go/main.go), [Go command options](../internal/scaffold/cli.go) and [Node command dispatch](../bin/cli.js).

## Data and schema

| # | Console tool and view | Go CLI | Node.js CLI | Scope and source |
| --- | --- | --- | --- | --- |
| 1 | **Schema designer** (`schema`), **Fields** (`fields`) | `graph --dot`, `inspect`, `spec-diff M PREVIOUS.json`, `m M --fields SPEC` | `graph --dot`, `inspect`, `spec-diff M PREVIOUS.json`, `m M --fields SPEC` | Edit modules and links in the diagram. [Compare a previous specification](PLATFORM-SOURCE-INSPECTOR.md#compare-a-previous-module-specification) under Inspect selection → Changes. `architecture` maps service boundaries. `web/schema.js`, `web/design.mjs`, `web/architecture.js`. |
| 2 | **Database connections** (`connections`) | `new NAME --db DRIVER`, no profile manager | `new NAME --db DRIVER`, no profile manager | Add, test and select a saved connection. Selection and connectivity do not imply migration authority. `web/data.js`, `database.js`, `connection-evidence.js`. |
| 3 | **Migrations & backfills** (`migrations`) → **Prepare revision** or **Review schema** | `migrate diff --json`, `migrate create NAME`, `migrate plan` | `migrate diff`, `migrate create NAME`, `migrate plan` | Offline revision creation writes source only. Live comparison, approval and reversal depend on the engine and current state. `web/migrations.js`, `migrations.js`, `../internal/migration/plan.go`, `../commands/migrate.js`. |
| 4 | **Migrations & backfills** → **Review fields** | `migrate-fields M --json` | `migrate-fields M --json` | Both accept `--values FILE`, `--csv-template`, `--csv FILE` and `--recalculate` for separate review modes. Eligible fields and version checks limit corrections. `web/migrations.js`, `../internal/migration/fields.go`, `../commands/migrateFields.js`. |
| 5 | **Backups & restore** (`backups`) | `backup`, `restore NEW_TARGET TRUSTED_SHA256 [--dry-run]` on SQLite and PostgreSQL, with a [matching companion](GO-DOCUMENT-BACKUP.md) for supported MySQL and MongoDB projects | `backup`, `restore NEW_TARGET TRUSTED_SHA256 [--dry-run]` on managed SQLite, PostgreSQL, MySQL and MongoDB | Each restore uses a separate destination. Native tools and permissions depend on the database. `database.js`, `operation-backups.js`, `../commands/backupNetwork.js`, `../internal/migration/restore.go`. |
| 6 | **Field settings** (`field-rules`) or a field in **Schema designer** | `field-types`, `m M --field-options JSON` | `field-types`, `m M --field-options JSON` | Both catalogs list 42 types. Choose declarations with `--fields` and apply settings by field path. Arrays, nesting and validation depend on type and storage. `web/field-catalog.js`, `web/field-options.mjs`, `../internal/scaffold/field_options.go`. |
| 7 | **Indexes** (`indexes`), **Review indexes** in `migrations` where available | `m M --module-options JSON`, `indexes plan M` via Node | `m M --module-options JSON`, `indexes plan M` | Review direction, leading columns, overlaps and uniqueness. Physical commands cover the [specific adapters below](#choose-the-index-path). `web/domain.js`, `indexes.js`, `index-preview.js`, `../commands/indexes.js`. |
| 8 | **Field settings** (`field-rules`) → select a field | `m M --field-options JSON` | `m M --field-options JSON` | Type-checked creation defaults include supported dynamic values. Use Review fields to address old records. `web/field-options.mjs`, `../internal/scaffold/field_options.go`, `../commands/moduleDeclaration.js`. |
| 9 | **Numbering** (`numbering`), **Backfill numbers** in `migrations` | `m M --fields SPEC --field-options JSON`, `backfill-numbers M.F --json` | `m M --fields SPEC --field-options JSON`, `backfill-numbers M.F --json` | Formats, fiscal resets, scopes, gapless allocation and reservations require compatible fields and storage. Voids remain accounted for. `web/field-catalog.js`, `web/app.js`, `../internal/migration/numbers.go`, `../commands/backfillNumbers.js`. |
| 10 | **Schema → Add relationship** or **Add module → Link module** | `m M --fields SPEC --field-options JSON`, `m M --junction LEFT,RIGHT` | `m M --fields SPEC --field-options JSON`, `m M --junction LEFT,RIGHT` | [Link modules](PLATFORM-RELATIONSHIPS.md#link-two-modules-with-a-unique-pair) require read access to both records, fix both references on creation and protect the pair with a unique index. References stay local to a service. Use contracts between services. |

The GUI accepts a design file up to 16 MiB. The module budget is 256 fields including nested properties. An individual nested object accepts up to 64 direct properties. A separate 8,192-character declaration limit can apply earlier. See [validation](../gui/web/design.mjs) and [the scale study](PLATFORM-PERFORMANCE.md).

### Choose the index path

| Target | Physical lifecycle |
| --- | --- |
| Go PostgreSQL or SQLite | Review and apply the generated schema revision through `migrate`. |
| Go MongoDB or MySQL | Use `indexes plan M`, `indexes status M` and the reviewed `indexes apply M --approve DIGEST`. The Go launcher delegates these commands to the matching Node package. |
| Node.js PostgreSQL, MySQL or SQLite | Use the same `indexes` commands after preparing the base document storage. |
| Node.js MongoDB | Follow the generated native schema and index path. The separate managed `indexes` command rejects this target. |
| Go SQL Server or Oracle | These choices appear in creation. The shared index designer marks them unsupported. Use the appropriate reviewed database tooling. |

For the managed index paths, set `KIMEPOP_MIGRATION_ACTOR` to the responsible operator ID for an approved write. The command rechecks source, data and the plan digest. Protected or extended declarations may require a custom migration. See [adapter selection](../gui/web/domain.mjs) and [index checks](../commands/indexes.js).

PostgreSQL inspection excludes enterprise services, deployed projects and tenant-bound sessions. For an eligible saved service, the operator can enable `KIMEPOP_INSPECT_POSTGRES=1` on the trusted builder host. Test a restricted read profile, then open **Migrations & backfills → PostgreSQL inspection**. Choose a module before inspecting masked rows or saved indexes. The UI reviews at most 128 eligible saved declarations and duplicate checks sample at most 10,000 rows. Planner estimates use fixed nonexecuting EXPLAIN queries. A sample cannot prove global uniqueness. Low scan counts alone cannot establish redundancy. See database checks and [the catalog reader](../gui/postgres-catalog.js).

### Preview a Node.js backup

From a standard generated service, set `KIMEPOP_BACKUP_PATH` in the command environment to an unused absolute filename. Choose an existing, writable private directory outside the service and source control. Run `kimepop backup --dry-run` before taking a snapshot.

- **SQLite** uses a `.db` or `.sqlite` filename. Stop writers and close connections first. The preview checks the source in read-only mode, including database integrity, foreign keys and applied revisions. If SQLite journal, WAL or SHM files remain, use the database owner's checkpoint or recovery procedure. Never delete these files to force a preview.
- **PostgreSQL, MySQL and MongoDB** require a reachable source and permission to read its migration history. The preview checks that history against the service. It leaves the native export and publication pending.

The JSON result includes `operation: "backup-preview"`, the driver, revision, `dryRun` and pending steps. The preview creates no staging directory, export, snapshot or checksum. It does not reserve the destination, verify free space or test native tools. To create the backup, follow the applicable procedure below and keep the SHA-256 receipt from the completed command. Use the dedicated recovery workflow for tenant, enterprise, purpose-bound, OIDC and encrypted configurations.

### Restore a separate Node.js SQLite copy

Use a private local directory outside source control, with Node.js supporting `node:sqlite` backup. Confirm the intended service, SQLite path and applied revisions with `kimepop migrate verify`. Pause writers. Set `KIMEPOP_BACKUP_PATH` to an unused absolute .sqlite or .db path in protected storage. Run `kimepop backup` from the generated service. Keep the printed SHA-256 receipt separately from the file. The snapshot is a raw database and may include sensitive records. The command refuses tenant mode or an encryption key. Use the dedicated recovery workflow in those cases.

With the same source and revision files, set `KIMEPOP_BACKUP_PATH` to that snapshot and run `kimepop restore NEW_COPY.db TRUSTED_SHA256 --dry-run` using the separately retained value. The CLI verifies an isolated temporary file and removes it after the check. It refuses an occupied name or SQLite sidecar. On a successful preview, omit `--dry-run` to repeat the checks and publish the copy. To test the copy, point an isolated process at the new file, run `kimepop migrate verify` and check records and access before considering a switch. Keep outbound delivery disabled and reconcile any later changes first. The command leaves running connections and the original file alone.

### Restore a separate Node.js network database

Use this workflow for a standard generated service with its complete migration history and an accessible original database. Use the dedicated recovery procedure for enterprise, tenant, purpose-bound, OIDC and encrypted-backup configurations. For a lost server or a different host, use an independently tested disaster recovery procedure.

| Driver | Service setting | Matching native tools on the operator's trusted PATH |
| --- | --- | --- |
| PostgreSQL | `DATABASE_URL` | `pg_dump`, `pg_restore` |
| MySQL | `DATABASE_URL` | `mysqldump`, `mysql` |
| MongoDB | `MONGO_URI` | `mongodump`, `mongorestore` |

1. From the service directory, verify the profile and run `kimepop migrate verify`. Pause writers, scheduled jobs and outgoing delivery. Provide credentials privately. Use a login that can read the complete service database.
2. Set `KIMEPOP_BACKUP_PATH` in the command environment to an unused path outside source control, such as a file ending in `.kpbackup` in protected local storage. Run `kimepop backup`. Keep the printed SHA-256 digest independently. The archive contains sensitive data in a Kimepop envelope around the native dump. It is unencrypted. Protect the storage and allow room for temporary copies.
3. Keep the same service folder, generated model, revisions, database and server. A recovery login may differ. It must be able to read the source history, create a fresh target and load and verify the copy. For MongoDB, grant access to the intended destination and specify the login's authentication database. The CLI inspects the target and temporarily reserves the new namespace. Use an unused name containing only letters, digits and underscores, starting with a letter, up to 46 characters.
4. With `KIMEPOP_BACKUP_PATH` pointing to the trusted snapshot, run `kimepop restore NEW_DATABASE TRUSTED_SHA256 --dry-run`. A native database dump can contain executable instructions. Only restore an archive produced from a trusted source and checked against the separately retained digest. Raw native dumps and GUI snapshots use different formats.
5. The preview checks the checksum, source binding, applied revisions and visible destination names. It also checks PostgreSQL database creation permission. Its `pending` list identifies work that still needs to run. A preview cannot prove native tool compatibility or all destination privileges. Omit `--dry-run` to repeat the checks, create the database, restore the archive and inspect its applied revisions.
6. A successful restore receipt confirms the restored migration history. Inspect data, indexes, authorization, file storage and queued work separately with an isolated service before any cutover. The command leaves the active connection alone. To abandon the rehearsal, keep the original in use and retain or retire the copy according to your data policy.

If a restore is unconfirmed, inspect the named destination before taking further action. An incomplete database may remain. The CLI never drops it or automatically retries the write. Choose a fresh destination for another approved attempt. Keep temporary files and any incomplete database private until reviewed.

### Review database maintenance

For a saved Go service on a dedicated SQLite or PostgreSQL connection, open **Migrations & backfills → Inspect database**. Check physical lookup strategies, review statistics, rebuild a hybrid projection or process a single eligible default or unlink batch. Use the operator guide for the matching `migrate inspect --preview`, `maintain`, `repair` and `backfill` steps. The operator must confirm the target and current counts before the local console writes.

## Business logic and access

In saved Go and Node.js services, check standalone approval documents with **Workflows → [Workflow files](GUI-WORKFLOW-FILES.md)**. The console validates plans, simulates reviewer selection, converts BPMN and prepares a downloadable editor. Use **Status transitions** to edit the selected module.

| # | Console tool and view | Go CLI | Node.js CLI | Scope and source |
| --- | --- | --- | --- | --- |
| 11 | **Workflows** (`workflow`), **Business rules** (`rules`) | `m M --statuses LIST --module-options JSON`, `workflow show M`, `workflow check M FROM TO`, `workflow set M GRAPH.json --dry-run` | `m M --statuses LIST --module-options JSON`, `workflow show M`, `workflow check M FROM TO`, `workflow set M GRAPH.json --dry-run` | [Preview a graph](GUI.md#review-a-status-graph-from-the-terminal), apply it, regenerate the module and restart. Node.js accepts a narrower graph for plain workflows. Reopening restricted transitions and changing managed workflows require review. A preview changes no records. `web/workflow-editor.js`, `web/domain.js`, `web/rule-library.mjs`. |
| 12 | **Computed fields** (`formulas`), **Recalculate formulas** in `migrations` | `m M --module-options JSON`, `migrate-fields M --recalculate` | `m M --module-options JSON`, `migrate-fields M --recalculate` | `computed` defines typed formulas and dependencies. Recalculating stored results needs separate review. `web/domain.mjs`, `../utils/formulas.js`, `../internal/migration/field_formulas.go`. |
| 13 | **Business actions** (`actions`) | `m M --module-options JSON` | `m M --module-options JSON` | `customActions` configures supported inputs, assignments, projections, events and transitions. Keep arbitrary code in authored hooks. `web/domain.js`, `domain-project.js`, `../internal/scaffold/module_options.go`. |
| 14 | **Module permissions** (`permissions`), **Roles & permissions** (`roles`) | `m M --module-options JSON`, `permissions matrix`, `permissions explain` | `m M --module-options JSON`, `permissions matrix`, `permissions explain` | Both CLIs check saved route grants and synthetic record facts. Inspect the selected issuer's live role assignments in the console. `web/grant-inspector.js`, `grant-inspector.js`, `admin.js`, `../commands/inspectPermissions.js`, `../commands/permissionFacts.js`. |
| 15 | **Service architecture** (`services`), **Users & authentication** (`users`), **Account policy** (`account-policy`), **API keys** (`api-keys`, standard Go) | `add-iam`, `seed`, `oidc-profile --check`, `api-key list/issue/revoke` | `add-iam`, `seed-iam`, `upgrade-iam --dry-run`, `oidc-profile --check` | Add IAM in one service or generate an independent issuer via `build-design`. Eligible dedicated consumers can [set up OpenID Connect](CONSOLE-OIDC.md). A local profile check grants no access. Account setup, policy, authentication factors, sessions and temporary grants require the correct issuer. A local API key revision takes effect after each instance loads its registry on restart. `api-key-operator.js`, `web/console.js`, `workspace-access.js`, `iam-bootstrap.js`, `web/admin.js`, `temporary-access.js`. |
| 16 | **Tenants** (`tenants`) | `migrate tenant-provision`, `migrate tenant-export`, `migrate tenant-import` for supported deployments | [`tenant-operation review`, `apply` and `status ID`](CONSOLE-TENANT-OPERATIONS.md#use-the-same-review-from-either-launcher) for an offline Go enterprise project with the matching Go CLI | Manage separate deployments. For compatible Go enterprise projects, [offline tenant operations](CONSOLE-TENANT-OPERATIONS.md) support encrypted transfer on local SQLite and PostgreSQL and provisioning an inactive PostgreSQL schema. Activation stays separate. |

For roles, inspect the matrix with an authorized issuer account. A role that covers the declared route grants can still fail a tenant, assignment, record or purpose check. Delegated approvals require a separate approver. See [grant inspection](PLATFORM-GRANT-INSPECTOR.md), [temporary access](PLATFORM-TEMPORARY-ACCESS.md) and [workflow policies](PLATFORM-WORKFLOWS.md).

For CLI administrator bootstrap, configure the empty issuer's protected environment and `IAM_ADMIN_EMAIL` first. Supply the password on standard input to `kimepop-go seed` or `kimepop seed-iam`. Keep it out of command arguments, scripts and screenshots. Use an authorized account if the directory already has users.

## APIs, records and events

| # | Console tool and view | Go CLI | Node.js CLI | Scope and source |
| --- | --- | --- | --- | --- |
| 17 | **API endpoints** (`endpoints`) | `m M --module-options JSON`, `--files`, `--publication`, `--unarchive`, `--export FIELDS`, `routes`, `api-diff BASELINE.json` | `m M --module-options JSON`, `--files`, `--publication`, `--unarchive`, `--export FIELDS`, `routes`, `api-diff BASELINE.json` | Configure `basePath`, standard `actions` and supported custom operations. Both have [document routes](#configure-document-routes-in-go). Record queries require 1–4 filters and 1–8 projected fields, with at most 50 results. `web/domain.js`, `web/domain.mjs`, `domain-project.js`. |
| 18 | **API testing** (`api`) | No standalone API Studio command | No standalone API Studio command | Use the chosen service's running API. Test requests or collections, inspect responses and reconcile ambiguous writes. Generated checks do not exercise write effects automatically. `web/api-studio.js`, `api-studio.js`, `admin.js`. |
| 19 | **API documentation** (`docs`), **Compare OpenAPI**, **Swagger UI** from **Server** | `docs`, `routes`, `api-diff`, `sdk`, `testkit`, `contract generate FILE NEW_DIR`, `contract diff OLD NEW`, `contract merge LEFT RIGHT` | [`docs [--dry-run]`](NODE-DOCS.md), `routes`, `api-diff` | [Compare generated contracts](#compare-api-versions) and check route grants. Standalone Go services can [process local contract files](CONSOLE-GO-CONTRACTS.md) and, with the standard prefix, [export client packages](CONSOLE-CLIENT-EXPORTS.md). Node.js exports OpenAPI and Markdown with the installed parser. Swagger opens the running service's documentation. Its authorization state is separate. |
| 20 | **Records** (`records`) | No general record editor | No general record editor | Reads and writes use enabled application routes, credentials and record policies. Archiving and restoring follow the module's actions. The PostgreSQL inspector only exposes masked observations. `web/admin.js`, `admin.js`, `record-files.js`. |
| 21 | **Audit log** (`audit`) → service history, console activity or **File archive** (direct Go) | `archive put` and `archive verify` for one file and digest | No audit viewer | Local checks are tamper-evident. Retention outside the host requires a separately enforced destination. `activity.js`, `receipt-archive.js`, `service-archive.js`. |
| 22 | **Jobs & schedules** (`jobs`) | No scheduler command | No scheduler command | Schedule supported checks or backups. The trusted host runs project jobs. A detached worker handles eligible integrity checks only. `operations.js`, `operation-worker.js`, `operation-backups.js`. |
| 23 | **Events & notifications** (`events`) | No subscription manager | No subscription manager | Configure module subscriptions, filters and a local inbox. Live delivery is best effort. Browser notifications require opt-in. `web/operations.js`, `operation-notices.js`. |
| 24 | **File storage** (`files`), attachments in **Records** | `m M --files` enables module attachments, no provider manager | `m M --files` enables inline attachments, no provider manager | Configure private versions and authorized access. Optional S3-compatible mirroring needs an operator-configured provider. `operation-storage.js`, `record-files.js`, `operation-node.js`. |

For a first API check, start a service on a disposable database, verify health and choose **API documentation**. Find a generated GET operation and open it in **API testing**. Supply the declared inputs and use the correct test account. Compare the actual response and the documented contract. Review write effects separately. See [API testing and recovery](PLATFORM-API-STUDIO.md). For service-to-service contracts use the [integration designer](PLATFORM-INTEGRATIONS.md).

### Compare API versions

1. Save the previous OpenAPI JSON before regenerating the service. Go writes `internal/modules/openapi.json`. In a trusted Node.js service, [export the current reference](NODE-DOCS.md) to `docs/_generated/openapi.json`.
2. In the selected service, open **Console → API documentation → Compare OpenAPI**. Choose the previous file. Choose a current file or select **Use running service** to read the verified service's public `/docs.json`. Both files can be compared with the server stopped. Each must be a UTF-8 OpenAPI 3 JSON file of at most 8 MiB.
3. Review removals and changes first. Search for the method, path or schema name, or sort by change. Check grants separately in the **Permission** column or with `permissions matrix`. Some Node.js permissions appear only in descriptive text.
4. Close with **Done** or Escape to return to the filtered route list. The browser discards both inputs. The comparison never uploads the selected files, follows external references or calls a documented operation.

Both CLI commands accept `api-diff BASELINE.json` in the service directory. Additions alone pass. Changed or removed entries require review. The comparison inspects the generated wire contract. Matching documentation does not prove that an implementation, business rule or live permission stayed the same.

### Check access and contract changes

Choose **API documentation → Permission matrix** to compare the [saved seed roles](CONSOLE-PERMISSION-MATRIX.md) with the grants required by each route. The matrix works with the server stopped. Use **Users & authentication** to check the assignments an account has today.

Open a saved service in **API documentation**. Choose a route, then **Inspect → Explain access**. Change the example actor’s grants and choose **Check example**. The [permission example](CONSOLE-PERMISSION-EXAMPLES.md) evaluates a fictional request and explains which checks still require live context. It does not grant access or send a request. Use the request tester with an authorized account to verify the actual service.

In a saved standalone project, choose **Export client** for Go or **Export docs** for Node.js, then **Go contract tools**. Use [Generate, Compare or Merge](CONSOLE-GO-CONTRACTS.md) for local contract files. Check the file names and versions before comparing. Review the result before downloading. These actions work with the selected files independently of the route search.

## Reports and operations

| # | Console tool and view | Go CLI | Node.js CLI | Scope and source |
| --- | --- | --- | --- | --- |
| 25 | **Reports** (`reports`) | `m M --export FIELDS` adds a record export, no dashboard command | `m M --export FIELDS` adds a record export, no dashboard command | Save grouped views and export aggregates. The report refuses scopes over 500 accessible records before filtering and results over 60 groups. `web/report-designer.js`, `reports.js`. |
| 26 | **Extensions** (`plugins`) | `add BUNDLE.json`, `remove NAME`, `extension test`, `extension docs`, `extension install NAME`, `extension bind`, `extension run`, `extension upgrade`, `extension enable`, `extension disable` | No Kimepop extension command | Test and [extension documentation](../tests/browser/extension-docs.cjs) cover the catalogue. Check publisher trust, dependencies and changed files. Bundled Go adapters require source-level removal. `operation-extensions.js`, `operation-node-extensions.js`. |
| 27 | **Environment** (`environment`), **Account policy** (`account-policy`) | No console settings command | No console settings command | Service overrides, [API request limits](PLATFORM-API-STUDIO.md#check-api-request-limits) and private credentials are scoped to the selected project. Restart affected services after reviewing changes. `web/data.js`, `settings.js`, `configuration-changes.js`. |
| 28 | **Server** (`server`), **Workspace** (`workspace`) | `serve`, `dev`, `workspace up DEST --env-dir DIR` for the Go manifest | `serve`, `dev` for standard generated services, both support `--dry-run` | Start, stop, restart and inspect managed processes. Node.js dev mode watches local service sources and requires development authentication. The console manages only its own processes. `commands/localTools.js`, `operation-runtime.js`, `workspace-operations.js`. |
| 29 | **Automated tests** (`tests`) → **Additional checks** · Workspace operations | `test`, `doctor --strict`, `verify`, `benchmark` | `test [--dry-run]`, `doctor --strict` | Inspect Go or Jest runs, skips and TODOs. On a saved, trusted project run strict diagnostics on either runtime. Go also supports verification with race detection and benchmarks. Both Go tools need cached dependencies and have a five-minute limit per invocation. Reopen **Test runs** for the saved result and up to 30 standard measurements. Extra checks run on request. `commands/localTools.js`, `web/operations.js`, `operation-tests.js`, `operation-checks.js`. |
| 30 | **Releases & deployment** (`releases`) | `build`, `package`, `release build VERSION NEW_DIR`, `release verify DIR`, `release preflight DIR`, `release smoke`, `release post-deploy`, `release post-rollback`, `deploy`, `rollback` | No `kimepop release`, `deploy` or `rollback` command | [Builds and checks](CONSOLE-RELEASE-CHECKS.md) are available for direct Go services. Console releases require reviewed source, signing and independent approval. The Node artifact is a source ZIP. Execution needs a configured trusted runner. `operation-release.js`, `operation-authorities.js`. |

The managed server checks `/ready` before reporting a new service ready. For an older Node.js project, only an initial HTTP 404 on `/ready` selects the legacy `/health` check. An unreadable response, a disconnected database or a later failure cannot downgrade a readiness check to a liveness check. Resolve the reported problem before sending API requests.

Use [workspace operations](WORKSPACE-OPERATIONS.md) for selected services in an existing workspace. Review the names and order first. Canceling remaining steps leaves completed work in place and the current step may finish. Inspect the result for each service. The console's Node build check parses project sources. A release package and a passing test suite require separate checks.

### Reload a local Node.js service

1. Open one trusted generated Node.js project with local dependencies and disposable development data. Choose **Server**. **Start server** keeps manual restart as the default.
2. To restart after edits, choose **Start with reload** and review the service name and port warning. This option requires development settings and dev authentication. It is unavailable for shared workspaces, deployments, tenant services, IAM and enterprise projects. Keep the authentication required by your project.
3. Save JavaScript under `src`. Kimepop groups nearby saves, waits for the current operation, then checks the selected project and settings again. Each successful restart has a **Reload server** entry and a new loopback address. Use the current **Swagger UI** link to test it. Requests to the previous port may be interrupted.
4. Choose **Reopen project** to pick up the new saved revision in the editor. If the source cannot be read or the operator or launch profile changes, reload pauses. Check the status of the previous process, correct the source or settings, and review the saved project before enabling reload again.

**Stop server** and a normal **Restart server** both end the watch. A new session needs its own confirmation. The CLI equivalent for a trusted development project is `kimepop dev`.

### Review a private file

**Privacy inventory → Review a file** runs discovery, register review, category release, anonymization and pseudonymization on a supported saved Go project. See privacy tools for limits and handling. Inventory and sample generation are available on both runtimes.

### Inspect saved fields and make test data

Open a saved Go or Node.js service. In **Console**, search for **Privacy inventory** (`?view=privacy`). This page reads the saved field declarations. Save source edits first if you want them included. It works with the database and server stopped.

1. Select **Needs review** to find fields whose name or type may indicate personal information. **Unclassified** means no rule matched. Check how the application uses the field before sharing it. Hidden fields contribute to the count without exposing their names.
2. Search by path or type. Sort by field, type or privacy. Copy one path beside its name or select several and check the count on other pages. Changing the filter clears the selection.
3. Choose **Generate test data** and a saved module. Select a count from 1 to [the module’s limit](CONSOLE-PRIVACY.md), up to 10,000 rows and 100,000 top-level fields across all rows, including omitted fields. Choose **Download JSON**. The selection in the table affects copying only. Generation uses eligible public scalar fields in the chosen module. It skips complex fields and unsuitable values. A sample may need additional required fields before it can be submitted.

For a module named `claim`, run `kimepop-go privacy inventory` or `kimepop privacy inventory` in the service folder. Use `kimepop-go privacy fixtures claim --count 3` or `kimepop privacy fixtures claim --count 3` for three rows. The console applies its source visibility rules to the output. See [the declaration and sample rules](NODE-PRIVACY.md). No application records are read or created.

## Configure document routes in Go

The same controls and flags are available on Node.js services. Check the service's storage and field permissions before enabling the routes.

Open **API endpoints**, select your module and choose **Configure document routes**. Select the operations, then review the exact paths, grants and column order. Applying the review updates the design. Use **Generate project** for a new service or **Review changes** for an existing one. Review any new statuses against stored records before deployment.

| Choice | Required settings | What changes |
|---|---|---|
| Publish and unpublish | The first status is `draft`. Both transitions between `draft` and `published` must be allowed. | A module without statuses gains `draft`, `published` and `archived`. The two PATCH routes use separate grants. Publishing blocks ordinary updates and file changes until unpublishing. |
| Record files | Find, read access and each operation's grant | Upload, list, download and delete attachments for an accessible record. File fields enable these routes automatically. |
| Unarchive alias | Restore | A second PATCH route reuses the existing Restore authorization. |
| CSV export | List, read and export grants | Select public scalar fields in output order. The record ID always comes first. Filtering the choices keeps the selection. Clear and reselect a column to move it to the end. |

The designer does not grant permissions. Check roles and test with an authorized account. Installed record files and publication locks stay enabled to protect existing records. Review any retirement in source with the service owner first. For authored actions, extended controls and older frameworks, retain the original project and review the required source change or upgrade.

For example, run this command in a new Go service. The GUI sends the same options through `--module-options`.

```sh
kimepop-go m asset --fields 'label:string!,entered:timestamp' --files --publication --unarchive --export entered,label
```

## Inspect a generated service

In **Project tools**, choose **[Validate & export graph](GUI-SOURCE-GRAPH.md)** to check saved declarations and download the public relationships. For one module, [review regeneration and any shared files](GUI-MODULE-REGENERATION.md) before applying a change.

Open a saved Go service directly to use **Project tools → [Saved Go specifications](GUI.md#review-saved-go-specifications)**. **Format specifications** previews `kimepop-go fmt --dry-run`. **Add specification versions** previews `kimepop-go spec-migrate --dry-run` for module JSON files without a version. The host checks the CLI output on a staged copy. Review the affected files before confirming. These actions only maintain saved Go declarations. Database migrations, generated source updates and Node.js module declarations have separate workflows.

Open **Guide → Inspect a generated service** for commands that match the selected
module’s runtime. From the corresponding service folder, set `cli=kimepop-go`
for Go or `cli=kimepop` for Node.js. This example uses a product with a
transition from draft to active.

```sh
cli=kimepop
"$cli" inspect
"$cli" validate --json
"$cli" graph
"$cli" graph --dot
"$cli" routes
"$cli" permissions matrix
"$cli" permissions explain --actor reviewer --module product --action find --grants product:read
"$cli" workflow show product
"$cli" workflow check product draft active
```

Use the module path for a nested resource, such as `product/line`. These
commands read saved definitions without connecting to the database. They do
not include edits that still exist only in a browser draft. Most commands print
JSON. DOT, permission checks and the transition check use text. Failures exit
nonzero. Node.js uses static `module.exports` JSON specs and recognized IAM
presets. If a project contains executable specs, inspection stops before
running any project code.

`permissions matrix` prints tab-separated rows for each declared route and
seed role. A service without local IAM shows `unassigned`. For a single
check, choose a module and action from `routes`. Omit `--grants` to use the
seed role named by `--actor`. Supplying `--grants` replaces that role’s grants
for the check. Empty entries are rejected. Both CLIs reject repeated
explanation options before opening the service.
Quote wildcards such as `'product:*'` in the shell. An
`allow` or `deny` result is a completed check. Neither result modifies access.

For a module with creator or assigned access, supply synthetic facts. This
example checks one row of a `claim` module with assigned access.

```sh
"$cli" permissions explain --actor reviewer --module claim --action find \
  --grants claim:read,workflow:human,claim:assigned:case17 \
  --claims '{"principalType":"human"}' \
  --record '{"claimId":"case17","createdBy":{"userId":"maker"}}'
```

Both CLIs accept one JSON object each for `--claims` and `--record`, up to
64 KiB apiece. Use `--actor` for the synthetic subject and `--grants` for
permissions. A creator can access their own row when the route grant is
present. An assigned workflow also requires `workflow:human`. Someone other
than the creator needs the exact record assignment shown above. Removing
that assignment or changing the ID denies this check. A wildcard cannot
replace an assignment. A list check evaluates one candidate row.

Node.js reads `principalType` for assigned access and uses the declared ID
and `createdBy.userId` for record checks. On an unscoped module it reports
route grants only. Both runtimes support context policies. Go additionally supports shared registers, access rules and query policies. Node.js permission inspection rejects unsupported declarations.
A `+` between two grants means that a projected record query requires both.
The simulation excludes stored assignments, field restrictions, workflow
guards, external identity checks and authored runtime hooks.
Use **Roles & permissions** for current assignments and **API testing** for
a live authorization check. Keep credentials and real records out of CLI arguments.

`routes` lists declared module routes under the generated API prefix.
Custom middleware, hand-written routes and deployment changes may differ.
For a live request, choose the service in **API testing** and use an
authorized test account. A workflow check examines the state graph only.
The service still checks permissions, assignments and business rules on
every decision. An empty transition table leaves movement unrestricted by
the graph. In a declared table a state with no destinations is terminal.

## Upgrade a trusted project

1. Identify the service and its database. Preserve the exact source revision, dependency locks, local extensions and private configuration separately. Stop writers before data changes. Capture a database backup and rehearse restoring a separate copy. Use a clean working tree so you can distinguish generated updates from authored code.
2. Choose **Project tools → Upgrade framework**. Check the changed paths, ownership and warnings in the staged review. On older Node IAM installations, use **Review IAM upgrade** when offered. Modified presets need an explicit merge. **Add IAM** installs a new eligible preset. It is a different task from upgrading an installed issuer.
3. For CLI work, run the matching preview in the existing service folder. Go offers `kimepop-go upgrade --report` and `kimepop-go upgrade --dry-run`. Node offers `kimepop upgrade --dry-run` and, for eligible older IAM sources, `kimepop upgrade-iam --dry-run`. Execute only the reviewed command without `--dry-run` after inspecting the result. Avoid `--force` on generators because it can replace authored work.
4. For module edits, maintain the Go declaration under `internal/modules/` or the Node declaration under `src/modules/`. Preview `generate M --dry-run`, inspect the affected files, then run `generate M` with the matching CLI. An unqualified `generate` covers all modules. Refresh dependencies according to the service's own manifest and lockfile. Existing installs and custom manifests use the project's package manager.
5. Run `kimepop-go doctor` and `kimepop-go test`, or `kimepop doctor` and the generated project's `npm test`, against isolated settings. Review skipped and TODO results. Verify the service's generated routes and the authenticated actions relied on by consumers. For a workspace, review ownership and grants before restarting related services.

See [the upgrade notes](UPGRADING.md), [generated and authored files](generated-vs-authored.md), [source inspection](PLATFORM-SOURCE-INSPECTOR.md) and [ownership](PLATFORM-OWNERSHIP.md).

## Review a schema or data change

Use **Migrations & backfills → Prepare revision** to author a shared file offline. Switch to the intended connection or deployment and use **Review schema** to compare it with the live target. Resolve incompatible history, unexpected changes or backfill requirements before approving. **Apply revision** is separate from saving source. Use **Migration history** and the underlying database to confirm the outcome.

Both CLIs expose the following revision workflow. In this shell example set `cli=kimepop` for Node.js instead. Run it from the selected service. If the diff shows no new schema change, skip revision creation.

```sh
cli=kimepop-go
"$cli" migrate diff
"$cli" migrate create stock-review --dry-run
```

Once the proposed new file has been reviewed, create it and inspect its effects. The live check requires an initialized target and the appropriate privileges. For a new Node SQL project, the generated `npm run migrate` prepares adapter storage. The versioned `kimepop migrate` workflow manages the service's schema revisions.

```sh
"$cli" migrate create stock-review
"$cli" migrate plan
"$cli" migrate check
"$cli" migrate apply --dry-run
```

After independent backup, conflict resolution and authorization, run `"$cli" migrate apply`. Check `"$cli" migrate status` and `"$cli" migrate verify` before resuming writes. Keep the matching source and revision files together. Never feed the displayed plan directly to a database shell.

### Existing fields and tracked numbers

For a **new** module, use an equivalent declaration with either generator. This example creates a draft reservation, issues it on approval and records a void on cancellation. July starts the fiscal year.

```sh
"$cli" m ticket --statuses draft,approved,cancelled \
  --fields 'name:string!,serial:sequence(gapless,reserveUntil:approved,voidOn:cancelled)' \
  --field-options '{"serial":{"format":"T-{fiscalYear}-{number}","width":6,"fiscalMonth":7}}' \
  --dry-run
```

To enable tracking for an **existing** series, use **Numbering** on the existing field. Preserve its established format and scope. Review the status mapping, source changes and required schema revisions. Pause writers and use **Migrations & backfills → Backfill numbers**. Check existing values, gaps, duplicate numbers, reservations and voids. A blocked preview needs investigation before resuming.

From the correct service folder, choose the relevant preview. Each command produces a separate result. The examples assume the named fields and a reviewed corrections file exist.

```sh
"$cli" backfill-numbers ticket.serial --json
"$cli" migrate-fields item --json
"$cli" migrate-fields item --values corrections.json --json
```

For an eligible write, identify the operator using `KIMEPOP_MIGRATION_ACTOR` and repeat that exact preview command with `--approve` and its returned approval digest. Keep its target and input unchanged. Recreate the preview if anything changes. Verify counts and receipt history afterward. See [fiscal numbering](GUI.md#gapless-numbers-and-reservations), [number reconciliation](GUI.md#backfill-existing-numbers) and [guided data changes](GUI.md#guided-field-migrations).

## Recover the right layer

| What changed | First check | Recovery |
| --- | --- | --- |
| Browser design | Check the project name, origin and local save status. | Keep a JSON export. **All projects → Import design** opens a separate draft. Undo handles eligible editor changes. |
| Separate source copy | In **Review changes**, choose [Publish a separate copy](PLATFORM-OWNERSHIP.md#publish-a-separate-copy) and select a private local parent folder. | If the response is lost, use **Check status**. If the host closed, inspect `Kimepop-<review ID>/source` under the chosen parent. Leave `.incomplete` alone. The original project and database stay in place. |
| Source files | If a response was lost, use **Check source status** or `source-history --id SAVE_ID` from either CLI in the original folder. Both launchers use the local console. | Preserve current work first. For the latest unconfirmed save, open **Project tools → Source history → Review recovery** or use [`recover-source SAVE_ID NEW_DIRECTORY`](PLATFORM-OWNERSHIP.md#recover-reviewed-files-into-a-separate-folder). Check the separate copy against the reviewed changes and version control. Restore private settings and dependencies separately. |
| Latest schema revision | Choose **Migrations & backfills → Plan rollback** or use `migrate rollback-plan` and `migrate rollback-check` with the same CLI. | Only reverse an eligible latest revision after verifying the backup, matching source and target. Use **Review rollback** or the approved `migrate rollback`. Switch to the matching prior source and verify before resuming. Populated additions and lossy changes can block reversal. |
| Records, numbers or an irreversible migration | Stop writes and inspect migration receipts. Check when the backup was captured. | Choose **Backups & restore → Restore copy**, specify a new destination and compare rows, versions, indexes and history. Reconcile work after the snapshot. Review cutover separately. Reversing source does not recover data. |
| Server, scheduled task or release | Check the operation receipt and current state for each affected service. | Use **Check status** after an interrupted reply. Verify the last known good artifact and obtain the required rollback approval before invoking a trusted runner. A release rollback cannot independently restore database contents. |

For direct Go backups configure `KIMEPOP_BACKUP_PATH` with an unused file in protected storage and run `kimepop-go backup` on a supported service. Keep its independently trusted checksum. For restoration point the same setting at the trusted snapshot and preview `kimepop-go restore NEW_TARGET TRUSTED_SHA256 --dry-run`. Use a new destination and check the [Go recovery guide](GO.md) or [MySQL and MongoDB companion guide](GO-DOCUMENT-BACKUP.md). For Node.js, use the console or your database's approved recovery procedure. Never resend a write solely because a reply was lost.

