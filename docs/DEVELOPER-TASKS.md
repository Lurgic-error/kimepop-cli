# Developer task walkthroughs

Use disposable projects and synthetic records for these exercises. The heading gives the console path or terminal task. Choose the appropriate runtime and review [the command reference](CLI-SURFACES.md) before running a command. Each procedure links to the corresponding automated check. Run the checks with the dependencies and environment in [the runtime guide](RUNTIME-ROADMAP.md#local-verification). Deployment steps require an independently approved environment.

Verification outcomes cover the 47 console tasks. The roadmap checks cover the four terminal tasks. The API comparison and server reload exercises require the generated service dependencies, including jose, oauth4webapi and openid-client. Use the matching pinned versions. Keep generator files stable while testing ZIP downloads.

## Guide → CLI reference and downloads

1. Choose a runtime and open its field list.
2. Read local tool versions and save the runtime’s reference files. Go includes Bash, Zsh, Fish and the module schema. Help is contextual in the console.
3. Compare a generated field name and example with the service specification.

Go · `version`, `completion`, `spec-schema`, `field-types`, `help`  
Node.js · `field-types`  
[Check the outcome](../tests/browser/cli-reference.cjs)

## Open project → Trusted folder

1. Choose a disposable service folder containing one project.
2. Choose the listener and initial trusted root when launching the GUI. The embedded Go designer has a smaller toolset. Process startup and Go dependency download policy stay with the operator.
3. Check the project name and owning folder before opening a module.

Go · `gui`  
Node.js · `gui`  
[Check the outcome](../tests/browser/gui.cjs)

## Open project → Initialize Go folder…

1. Select an empty folder and choose SQLite.
2. Choose an empty local directory with the native picker. Review the exact files, confirm, then open the initialized project. The host never replaces existing files.
3. Review the proposed files and confirm that the generated configuration names this folder.

Go · `init`  
Node.js · —  
[Check the outcome](../tests/browser/go-tools.cjs)

## New project → Project settings

1. Choose a project name, a runtime and a supported database.
2. Choose runtime and database before generation. Start from a new folder or open existing source for review. Enterprise Go projects require a supported relational profile.
3. Reopen settings and confirm the saved runtime and database before generation.

Go · `new`, `create-project`  
Node.js · `create-project`, `new`  
[Check the outcome](../tests/browser/first-project.cjs)

## Modules → Create module or submodule

1. Create a warehouse with a required title and an item with a warehouse reference.
2. Select the owner and parent, then configure fields, policies, endpoints and document features. A junction connects two local modules. Review changes before saving.
3. Check the relationship and owner in Schema. Generate and inspect the ID fields.

Go · `add-module`, `m`, `add-sub-module`  
Node.js · `add-module`, `m`, `add-sub-module`  
[Check the outcome](../tests/browser/junction-designer.cjs)

## Identity & access → Install IAM

1. Select the service responsible for accounts and choose the identity model.
2. Choose an installed module, independent service or external provider where available. Existing IAM edits require a review.
3. Review account ownership and check that no second local issuer appeared.

Go · `add-iam`  
Node.js · `add-iam`  
[Check the outcome](../tests/browser/admin-placement.cjs)

## Identity & access → First administrator

1. Open a new empty account store and choose the first administrator.
2. Use the empty-store bootstrap for the selected service. Never put initial passwords in a design, URL or reusable command.
3. Confirm sign-in on the correct service and verify a second bootstrap is refused.

Go · `seed`  
Node.js · `seed-iam`  
[Check the outcome](../tests/browser/admin.cjs)

## Users & authentication → Set up OpenID Connect

1. Prepare a profile for the intended issuer, audience and service.
2. Download a blank template, inspect or install a host-staged profile, then separately review the permissions in Environment. Private input stays on the host.
3. Validate the reviewed settings and check an approved login and a denied principal.

Go · `oidc-profile`  
Node.js · `oidc-profile`  
[Check the outcome](../tests/browser/oidc-provision.cjs)

## Identity & access → API keys

1. Select the read permission, short lifetime and a new private key directory.
2. Review a direct Go service’s private registry. Confirm the permissions, signature mode and expiry. Apply the reviewed registry to the running service separately.
3. Verify the approved operation before revocation and confirm access stops afterward.

Go · `api-key`, `api-key issue`, `api-key list`, `api-key revoke`  
Node.js · —  
[Check the outcome](../tests/browser/api-key-operator.cjs)

## Design → Generate project

1. Review the design and choose a fresh output path.
2. Generate from the reviewed design and download the new ZIP. The browser chooses the destination.
3. Open the generated archive separately and compare its owners and modules to the design.

Go · `build-design`  
Node.js · `build-design`  
[Check the outcome](../tests/browser/archive-progress.cjs)

## Modules → Regenerate

1. Edit a field in a disposable service and preview regeneration.
2. Regenerate one module or review the service as a whole. The GUI protects authored hooks. It does not silently apply a CLI overwrite.
3. Compare the generated schema and confirm the authored policy remains unchanged.

Go · `generate`, `g`  
Node.js · `generate`, `g`  
[Check the outcome](../tests/browser/module-regeneration.cjs)

## Project tools → Upgrade framework

1. Keep a copy of the current service and review the dry run.
2. Inspect staged changes. Go maintenance → Upgrade report previews the proposed state. Node.js has a separate IAM review. Preserve authored files and local edits before updating.
3. Apply to a working copy. Run the project checks and compare policies before promotion.

Go · `upgrade`  
Node.js · `upgrade`, `upgrade-iam`  
[Check the outcome](../tests/browser/upgrade-framework.cjs)

## Project tools → Format or update specifications

1. Select the saved Go specifications and inspect the changes.
2. Inspect a staged version or formatting change before saving it to the Go service.
3. Repeat the preview after saving and confirm that no additional formatting change appears.

Go · `fmt`, `spec-migrate`  
Node.js · —  
[Check the outcome](../tests/browser/specification-review.cjs)

## Project tools → Import Node.js

1. Select a static Node.js specification and an empty target service.
2. Review a copy in the target Go project. The source Node.js service remains separate.
3. Verify the resulting Go fields and confirm the original source is unchanged.

Go · `import-node`  
Node.js · —  
[Check the outcome](../tests/browser/node-import.cjs)

## Project tools → Saved changes

1. Choose one dated save for the active service and a new recovery folder.
2. Browse older saves, inspect one save ID and recover into a fresh directory. Preserve the original folder.
3. Compare the recovered source to the selected save before merging any later edits.

Go · `source-history`, `recover-source`  
Node.js · `source-history`, `recover-source`  
[Check the outcome](../tests/browser/source-recovery-copy.cjs)

## Workspace → Go manifest

1. Create a workspace with one account owner and one consumer.
2. Use host-owned manifest and environment files for trusted Go services. Review ownership moves, renames and the selected services before launch.
3. Check dependency order and confirm the consumer uses the intended owner.

Go · `workspace`, `workspace sync`, `workspace up`, `workspace build`, `workspace verify`  
Node.js · —  
[Check the outcome](../tests/browser/go-workspace.cjs)

## Architecture → Project catalogue

1. Select the project root and inspect a module with a published contract.
2. Compare owners, contract revisions and verified source links. A proposed link does not count as a confirmed dependency.
3. Verify its owner and contract revision against the source folder.

Go · `workspace-status`  
Node.js · `workspace-status`  
[Check the outcome](../tests/browser/implementation-map.cjs)

## Project tools → Source inspection

1. Select a module and run validation on the saved source.
2. Review saved modules, validation and staged differences in the selected service. Command output is rendered as structured detail.
3. Open each reported location. Validate again after correcting the source.

Go · `inspect`, `plan`, `diff`, `validate`  
Node.js · `inspect`, `validate`  
[Check the outcome](../tests/browser/source-inspector.cjs)

## Schema → Dependencies

1. Select a source module with a reference and follow the target.
2. Inspect the saved relationship graph and export Graphviz DOT. The draft view may contain newer edits.
3. Check that the diagram ends on the expected owner and field.

Go · `graph`  
Node.js · `graph`  
[Check the outcome](../tests/browser/source-graph.cjs)

## Inspector → Specification comparison

1. Select a baseline file and the current saved module.
2. Choose the saved module and compare a baseline file. The comparison makes no source changes.
3. Identify removals separately from additions and keep the baseline intact.

Go · `spec-diff`  
Node.js · `spec-diff`  
[Check the outcome](../tests/browser/module-compare.cjs)

## Identity & access → Permissions

1. Select an action and a synthetic caller with only the required grant.
2. Inspect the role matrix or explain a request using synthetic claims, grants and record values. A preview grants no runtime access.
3. Repeat without the grant and compare the denied result with a live service test.

Go · `permissions`, `permissions matrix`, `permissions explain`  
Node.js · `permissions`, `permissions matrix`, `permissions explain`  
[Check the outcome](../tests/browser/permission-examples.cjs)

## Workflows → Policy and transitions

1. Choose a source state and an allowed transition. Try a prohibited destination.
2. Inspect saved rules, check a transition and review a managed change before saving. Keep action-owned transitions in their policy.
3. Check the review lists the affected action and confirm the saved policy denies that destination.

Go · `workflow`, `workflow show`, `workflow check`, `workflow set`  
Node.js · `workflow`, `workflow show`, `workflow check`, `workflow set`  
[Check the outcome](../tests/browser/workflow-policy.cjs)

## Workflows → Workflow files

1. Open a draft workflow and simulate the same facts on both sides of a condition.
2. Open the visual editor, validate files, run synthetic facts and exchange the supported BPMN subset.
3. Validate every route after exchange and keep a copy of the authored graph.

Go · `workflow design`, `workflow validate`, `workflow simulate`, `workflow import-bpmn`, `workflow export-bpmn`  
Node.js · `workflow design`, `workflow validate`, `workflow simulate`, `workflow import-bpmn`, `workflow export-bpmn`  
[Check the outcome](../tests/browser/workflow-files.cjs)

## Privacy → Inventory and fixtures

1. Inspect a module with a classified field and prepare synthetic data.
2. Check saved fields and generate bounded synthetic records. A download never inserts records.
3. Check the exported fixture lacks original identifiers and protected values.

Go · `privacy`, `privacy inventory`, `privacy fixtures`, `fixtures`  
Node.js · `privacy`, `privacy inventory`, `privacy fixtures`, `fixtures`  
[Check the outcome](../tests/browser/privacy-inventory.cjs)

## Privacy → Review private file

1. Select a synthetic file and an approved release rule.
2. The Go operator reads authorized local input, checks grouping rules and produces a controlled result. Keep private input out of drafts.
3. Check group sizes and the output fields before accepting the separate release copy.

Go · `privacy release`, `privacy anonymize`, `privacy pseudonymize`  
Node.js · —  
[Check the outcome](../tests/browser/privacy-input.cjs)

## Migrations & backfills → Offline rollback plan

1. Pick the revision being considered for reversal.
2. Inspect the saved revision without a database connection. Use the live rollback check to verify eligibility before any write.
3. Compare the offline impact with the live eligibility check before changing any data.

Go · `migrate rollback-plan`  
Node.js · `migrate rollback-plan`  
[Check the outcome](../tests/browser/offline-rollback.cjs)

## Migrations & backfills → Review schema

1. Compare the saved schema to a disposable database and create a reviewed revision.
2. Compare saved source, prepare a revision and check the live database before applying or reversing changes. Rollback checks distinguish reversible steps from a required restore.
3. Apply once, verify the journal and confirm a second apply has no pending change.

Go · `migrate`, `migrate diff`, `migrate create`, `migrate plan`, `migrate check`, `migrate apply`, `migrate status`, `migrate verify`, `migrate rollback-check`, `migrate rollback`  
Node.js · `migrate`, `migrate diff`, `migrate create`, `migrate plan`, `migrate check`, `migrate apply`, `migrate status`, `migrate verify`, `migrate rollback-check`, `migrate rollback`  
[Check the outcome](../tests/browser/migrations.cjs)

## Migrations & backfills → Receipt maintenance

1. Choose the relevant database and review eligible receipt records.
2. Both CLIs use migrate for receipts and prune-receipts. Review eligibility before pruning. Node.js implements these as positional actions of migrate.
3. Compare the maintenance result to the reviewed count and keep recent receipts.

Go · `migrate receipts`, `migrate prune-receipts`  
Node.js · `migrate receipts`, `migrate prune-receipts`  
[Check the outcome](../tests/browser/receipt-maintenance.cjs)

## Migrations & backfills → Inspect database

1. Inspect a disposable database with known tables and indexes.
2. For supported Go connections, inspect health and review eligible maintenance, broken links and missing values. Read-only sessions receive no approval token.
3. Compare the observed columns and constraints with the migration plan.

Go · `migrate inspect`, `migrate maintain`, `migrate repair`, `migrate backfill`  
Node.js · —  
[Check the outcome](../tests/browser/database-care.cjs)

## Migrations & backfills → Review fields

1. Choose a source column and inspect a sample conversion.
2. Review field corrections, default fills, stored formulas and numbering against a versioned snapshot. Apply only the approved changes.
3. Review rejected rows and compare accepted counts before applying to a copy.

Go · `migrate-fields`, `backfill-numbers`  
Node.js · `migrate-fields`, `backfill-numbers`  
[Check the outcome](../tests/browser/field-csv.cjs)

## Database → Indexes

1. Choose a module and add an index with a specified column order.
2. Plan, inspect and approve managed indexes for supported adapters. Go relational changes follow the schema revision path.
3. Check the live index state after migration and confirm duplicates fail for a unique key.

Go · `indexes`, `indexes plan`, `indexes status`, `indexes apply`  
Node.js · `indexes`, `indexes plan`, `indexes status`, `indexes apply`  
[Check the outcome](../tests/browser/indexes.cjs)

## Database → References

1. Link an item to a warehouse and restrict parent removal.
2. Review, inspect and apply SQLite foreign keys for saved Node.js references.
3. Confirm that a missing target fails and an existing target resolves.

Go · —  
Node.js · `references`, `references plan`, `references status`, `references apply`  
[Check the outcome](../tests/browser/sqlite-references.cjs)

## Backups & restore

1. Save a backup to a private location and choose a separate restore target.
2. Check the trusted digest and choose an unused target. Restoring creates a separate copy without switching the selected connection.
3. Verify the digest and compare record identities and permissions on the restored service.

Go · `backup`, `migrate backup`, `restore`  
Node.js · `backup`, `restore`  
[Check the outcome](../tests/browser/backup-recovery.cjs)

## Tenants → Data transfer

1. Check the source and destination tenant IDs and review the transfer plan.
2. Use a protected enterprise or isolated transfer profile. Review the target, confirm the operation and recover its status by ID. Provisioning, export and import depend on the runtime.
3. Verify totals and isolation independently from both tenant contexts.

Go · `tenant-operation`, `tenant-operation review`, `tenant-operation apply`, `tenant-operation status`, `migrate tenant-provision`, `migrate tenant-export`, `migrate tenant-import`  
Node.js · `tenant-operation`, `tenant-operation review`, `tenant-operation apply`, `tenant-operation status`  
[Check the outcome](../tests/browser/enterprise-tenant-operations.cjs)

## Audit → File archive

1. Use a synthetic file and independently calculated digest.
2. Use a direct Go service and private retention destination. Confirm a local file and checksum before delivery or verification.
3. Verify the archived bytes and confirm a wrong digest fails.

Go · `archive`, `archive put`, `archive verify`  
Node.js · —  
[Check the outcome](../tests/browser/archive-operator.cjs)

## API explorer → Routes

1. Pick a module and compare list and detail methods.
2. Inspect declared routes. Target a running service to send a real request with the appropriate access.
3. Check each path against its owning service and required permission.

Go · `routes`  
Node.js · `routes`  
[Check the outcome](../tests/browser/inspector-api.cjs)

## Project tools → Go maintenance → Refresh documentation

1. Choose a Go project with a saved route change.
2. Preview the new files. Edited documentation and unclear ownership prevent publication. Review the retained copy to recover the previous files.
3. Open the refreshed reference and confirm the new operation and field types.

Go · `docs`  
Node.js · —  
[Check the outcome](../tests/browser/go-tools.cjs)

## API explorer → Documentation

1. Select a Node.js service and preview its saved documentation.
2. Inspect generated documentation and the supported export. A stopped service cannot execute requests.
3. Compare the generated routes and grants against the project after export.

Go · —  
Node.js · `docs`  
[Check the outcome](../tests/browser/node-docs-export.cjs)

## API explorer → Compare contract

1. Choose the approved API baseline and the current schema.
2. Compare saved endpoints with a selected baseline and inspect breaking changes.
3. Review removed paths and changed inputs before accepting a new version.

Go · `api-diff`  
Node.js · `api-diff`  
[Check the outcome](../tests/browser/api-comparison.cjs)

## Contracts → Generate and compare

1. Select a provider and export its versioned contract.
2. Upload contract files, resolve incompatibilities and download reviewed output without overwriting source files.
3. Compare the consumer contract with the provider and resolve incompatible fields.

Go · `contract`, `contract generate`, `contract merge`, `contract diff`  
Node.js · `contract`, `contract generate`, `contract merge`, `contract diff`  
[Check the outcome](../tests/browser/contract-tools.cjs)

## API explorer → Client downloads

1. Choose a generated service and export a test client to a fresh directory.
2. Export SDK or test helpers from a saved Go service and review the package before using it.
3. Build against the saved schema and check a permitted read and a denied request.

Go · `sdk`, `testkit`  
Node.js · —  
[Check the outcome](../tests/browser/client-exports.cjs)

## Extensions → Installed and available

1. Review the publisher, version and capabilities of a signed field package.
2. Inspect the signed bundle, allowed commands, dependencies and bindings. Use extension documentation for the active Go service. Node.js package management is separate.
3. Verify the installed pin and test a field in a disposable module.

Go · `add`, `remove`, `extension`, `extension install`, `extension test`, `extension run`, `extension docs`, `extension upgrade`, `extension disable`, `extension enable`, `extension bind`  
Node.js · —  
[Check the outcome](../tests/browser/operations-plugins.cjs)

## Server → Start or watch

1. Start the selected service with a private local database and test identity.
2. Run a trusted local service with reviewed database and identity settings. Check the service after restart.
3. Check a request on the displayed origin. Stop the process and verify the origin closes.

Go · `serve`, `dev`  
Node.js · `serve`, `dev`  
[Check the outcome](../tests/browser/operations-reload.cjs)

## Automated tests → Additional checks

1. Pick an integrity check and run it for the selected service.
2. Run the selected suite or diagnostics. The console shows the actual result. CLI exit-code suppression is shell behavior.
3. Open the result and confirm the project, revision and run time match your request.

Go · `test`, `verify`, `benchmark`, `doctor`, `lint`  
Node.js · `test`, `doctor`  
[Check the outcome](../tests/browser/console-checks.cjs)

## Releases & deployment → Developer builds

1. Build the checked source tree and select an output folder.
2. Build the saved Go project or package its source. Developer downloads carry no deployment approval.
3. Compare source identity and artifact contents with the reviewed build.

Go · `build`, `package`  
Node.js · —  
[Check the outcome](../tests/browser/developer-builds.cjs)

## Releases & deployment → Signed releases

1. Use a disposable signed release and independently trusted verification key.
2. Verify a signed release, check the database and run bounded health checks against its approved target. Preserve signed results separately from deployment approval.
3. Verify the artifact and confirm a changed copy fails verification.

Go · `release`, `release build`, `release verify`, `release preflight`, `release smoke`, `release post-deploy`, `release post-rollback`  
Node.js · —  
[Check the outcome](../tests/browser/release-checks.cjs)

## Releases & deployment → Delivery

1. Choose the approved artifact and review the target and rollback reference.
2. Only a separately approved artifact can be deployed or rolled back. A preview is never authorization.
3. In an authorized rehearsal check delivery receipts and confirm rollback reopens the prior build.

Go · `deploy`, `rollback`  
Node.js · —  
[Check the outcome](../tests/browser/operations-approval.cjs)

## CLI → Generate administration

1. Run kimepop build-admin review.kimepop.json review-admin on a reviewed single-service design.
2. Choose registers, fields and actions with `--profile` when restricting the bundle. Review [administration](GENERATED-ADMIN.md) and check the emitted manifest.
3. Serve the new directory on the same origin and check a scoped record and its saved form layout.

Go · —  
Node.js · `build-admin`  
[Check the outcome](../tests/browser/admin-app.cjs)

## CLI → Search developer guides

1. Run kimepop handbook "relational" or kimepop-go handbook "relational" outside a service.
2. Search bundled Markdown for both runtimes without loading a project.
3. Open the reported heading and check the line and excerpt against the packaged guide.

Go · `handbook`  
Node.js · `handbook`  
[Check the outcome](../tests/runtime-tools.cjs)

## CLI → Publish and download packages

1. Publish a signed field bundle into an operator-owned catalogue. Search the published URL.
2. The companion CLI verifies Go and Node.js bundles, publishes a static catalogue and downloads a reviewed version and digest. See [marketplace](MARKETPLACE.md).
3. Fetch the exact version with its reviewed digest and compare the downloaded bytes before installation.

Go · —  
Node.js · `marketplace`, `marketplace publish`, `marketplace search`, `marketplace fetch`  
[Check the outcome](../tests/marketplace.cjs)

## CLI → Search local extensions

1. Set trusted public keys and search a folder of signed bundles by name.
2. Verify each signed bundle before filtering. Installation is separate. See the [runtime guide](RUNTIME-ROADMAP.md).
3. Check version order and confirm an invalid bundle blocks the complete result.

Go · `extension search`  
Node.js · `extension`, `extension search`  
[Check the outcome](../tests/runtime-tools.cjs)
