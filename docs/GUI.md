# Kimepop project builder

See the [designer walkthrough](DESIGNER.md) for Architecture, Service, Schema, Impact and recovery.

From the generator checkout, install dependencies with `npm ci` and run
`npm run gui`. Open the loopback address printed in the terminal. The launcher
builds the local Go CLI when Go is installed. Use Ctrl+C to stop it.

With an installed CLI, run `kimepop gui` or `kimepop-go gui`. Use `--port 0` to choose a free port.
The Go launcher opens the full local console when it finds the matching Node package and a Node installation on the operator’s PATH. To choose a checkout explicitly, set `KIMEPOP_NODE_CLI` to the absolute path of its `bin/cli.js`. The Go launcher supplies its own executable for generation. With the Node launcher, set `KIMEPOP_GO` to the Go executable or install it on PATH.

Without a matching package, the Go launcher serves the embedded offline designer. Select this mode explicitly with `kimepop-go gui --designer`. It generates Go projects without Node.js. Editing an existing project, generating Node.js code and using local console TLS require the Node package. Use a trusted installation, keep the launch PATH free of project-local executables and run in a private user account.

## Start here

Use the joined buttons to switch views or choose one option. At 480 CSS px or narrower, or when the labels need more room, the same options appear in one labelled dropdown. Open it with Enter, use the arrow keys to move, then press Enter to choose or Escape to cancel. Resizing keeps your selection and unsaved edits. See examples across the console and generated apps.

**Overview** shows the selected project, runtime, database, services and
modules. The initial `inventory-api` example is editable. A module groups
fields and behavior inside a service. A service runs independently with its
own database, port and configuration.

| I want to… | First steps | Where changes go |
| --- | --- | --- |
| Start a project | **New project → Details → Identity → Review**. Choose Go or Node.js, a database and who will handle sign-in. | A separate browser draft. Generate the ZIP when the design is ready. |
| Switch projects | Select the project name in the header, then the project. Choose **All projects** to search or **Import design** for a separate copy of a JSON design up to 16 MiB. | Drafts belong to this browser and builder address. Open folders are remembered in this tab for the local session. |
| Change an API | **Modules → select a module → Edit fields**. Use **Configure** on that module or **Configure module** in its field editor for indexes, workflows, rules, permissions and endpoints. | Draft edits save locally. In an open project use **Review changes** to inspect the staged files before applying. |
| Add a resource | **Add module** or **Create service**. Choose ownership, enter starter fields, then review. | A draft updates at confirmation. In a saved application a new sibling starts as a separate draft. A service workspace supports reviewed source creation. |
| Open existing code | **Open project → Choose folder…**. Choose the service folder or a root containing `services.json`. If the folder picker is unavailable, expand **Open from a terminal**. | Kimepop checks the trusted folder. Opening it does not regenerate anything. |
| Set up the application | In a service folder choose **Check setup**. In a workspace, first open the identity owner or the main service. | **Set up project** reads the current state. Follow each proposed step and confirm the individual changes. |

The header and navigation stay in place while the main page scrolls. On
short or narrow screens, open **Project navigation** in the header. Press
⌘K or Ctrl+K to find a module, service or tool by name. **?** lists shortcuts
outside text inputs. Escape closes the current picker or dialog. Use Back to
return to filtered lists. Choose **Keep editing** to preserve a pending form.

**Guide** opens beside the current task and changes with the kind of project
you have open. Each task opens the corresponding screen. Try searching for
“start server”, “create administrator” or “configuration product”.
Use **Details** and **Configure** to change module views, or press the left
and right arrows while the view switch has focus. You can bookmark a module's
configuration with a link like `?view=module-config&module=product`. Keep any
private folder link on the machine where you started the builder.

Inside a member opened from a workspace, choose **Services** to search all
services by name, runtime, database or module. Select another service to see
its modules and setup steps. **Create service** adds a sibling to the selected
workspace after review. **New service draft** starts an independent design
without changing the workspace. A folder opened on its own can only start
a separate draft. To manage the entire system, select the folder containing
`services.json`.

For a module in a separate service, check its service name and database in
the heading. Select that label to configure the service. The domain tools
remember the module in the URL. **Field settings** and **Numbering** also
support a view across all services. Module references and route conflicts
are checked within the service that owns the module.

Use **Save design** to keep an independent JSON copy. **Open design** asks
before replacing the current draft. **All projects → Import design** keeps both.
For an inactive additional draft, **Manage** lets you download the design or
review its modules before deleting the browser copy. Source folders and
databases remain unchanged. Keep generated code under version control.

### First administrator

1. For a single application with built-in accounts choose **Embedded** on
   the Identity step. For a separate issuer choose **Standalone** and open
   its `identity` service first. With **External** your identity provider
   manages users. You can review these choices in **IAM → Service architecture**.
2. Choose **Generate project**, extract the ZIP and choose **Open extracted
   project**. Open the service that owns your accounts. A workspace member
   with an assigned issuer shows the owner's name. Use **View IAM service**
   from the workspace to manage that directory.
3. Open **Set up project**. Its checklist is based on the saved service,
   database and server. Follow **Next step** and refresh after changing
   external settings. For a new Node.js service, [review dependencies](#nodejs-dependencies)
   when prompted. For an embedded local issuer, set authentication to
   JWT, generate a signing key and enable the required account policy.
   Standalone issuers and trusted consumers need matching credentials.
   Keep shared or mounted signing keys under operator control.
4. Check the connection. Initialize an empty database or review migrations
   for an existing one. **Users & authentication → Set up administrator**
   is available for an eligible empty account directory. If accounts exist,
   use an authorized account. A partial directory requires review.
5. Start the server, sign in and open **Records**. Grant only the permissions
   the user needs under **Roles & permissions**. An application administrator
   signs in to the service. Database credentials are configured separately.

### Node.js dependencies

Choose **Review dependencies → Review install** for a fresh service.
Check the project name, package list and any native build before choosing
**Install dependencies**. This uses npm and the public npm registry with an
isolated configuration. Allow network access and time for downloads.
SQLite requires a native driver and may need local build tools.

You can leave the page during installation. Return to **Server** to see the
run. If the response was interrupted, use **Check status** before taking
another action. Choose **Continue setup** to reopen the service with its
new lock file. Check the generated lock file into source control after review.

The install option applies to the current generator's unchanged package
manifest and a folder without an existing install or lock file. For a
custom service, a private registry, an existing dependency tree or a
service on another volume, use its normal package manager in the trusted
service folder. Reopen the project after a lock-file change. Existing
dependencies are never replaced by this setup action.

**Records** follows the operations enabled for each module. A module can
allow listing records, creating them, or both, without enabling individual
record editing. Secret and encrypted inputs stay masked. Leave existing
values unchanged or explicitly choose to replace them. The browser receives
no saved private values. In **Roles & permissions**, filter the visible roles
and permissions, open a role from its column heading, and review the grant
changes before saving. Only authorized operators can edit eligible roles.

**Project settings** configures a draft's runtime, database and identity.
On a saved service it opens the setup, identity and data pages. Use **Project
tools** there to review source upgrades, migrations and number backfills.
Only open trusted projects. Generating, building or starting one can run its code.

## Review saved Go specifications

Open the saved Go service folder directly. From **Overview**, choose **Manage
project → Project tools**. On a wide screen, the terminal button beside
**Project settings** also opens these tools. Finish or undo pending edits and
resolve any outstanding source change before continuing.

Under **Saved Go specifications**, choose a task.

| Tool | What the staged review changes | Confirm with |
| --- | --- | --- |
| **Format specifications** | Normalizes whitespace in the service's module JSON files, preserving field values and key order. | **Format files** |
| **Add specification versions** | Adds `"specVersion": 1` only where the property is missing and formats each affected file. Files with an existing version stay unchanged. | **Add versions** |

Check the service name, saved revision, file count and paths. Expand each
file to inspect its diff. Review protected or large files locally when a
preview is unavailable. **Escape** returns to the selected tool without
changing the source. A clean review needs no confirmation. Neither task
regenerates service code or changes database records.

Applying in place backs up the original files under `.kimepop/.gui-backups`.
After a confirmed save, use **Review source restore** while the source,
backup and session still match. When offered, **Publish a separate copy**
writes the reviewed project to a new folder and leaves the original alone.
If a response is lost, choose **Check status** or reload the same tab to
look up the original attempt. Check **Source history** for the saved action.
If the files changed during review, reopen the service and compare again.

## Project console

Open **Console** or use `?view=console`. Press Ctrl+K or ⌘K to search tools and Escape to close the current overlay. Press `?`, Ctrl+/ or ⌘/ to show help outside text fields. Turn off **Use ? for help** in **Guide → Keyboard shortcuts** or **Workspace guide** to keep only the modifier shortcuts. This preference applies to projects and workspaces at the same browser address. If browser storage is unavailable, it lasts for this page only.

Open a trusted service folder or the [root of a service workspace](#edit-a-service-workspace). The matching Node host provides project administration in either language. With either CLI, pass `--project` and the trusted path to start directly in that folder. The private session link expires when the host stops. Keep it out of tickets, documentation and logs.

The **IAM** menu shows the current identity mode. With focus on **IAM**, press Down or Up to open the first or last available destination. Move with the arrows, Home or End. Enter opens the selected page. Escape returns focus to **IAM**. In the schema of a saved project, open managed directory modules through **Users & authentication**. Create business fields and relationships in application modules.

| Goal | Where to start |
| --- | --- |
| Choose service boundaries and an issuer | [Service architecture](#choose-service-boundaries) |
| Design schema, indexes and rules | **Data & schema** and **Business logic**. See domain editors. |
| Manage roles, sessions, tenants and history | **Identity & access**. See access and isolation. |
| Inspect routes, test authorized requests, edit records and export counts | **API & records** |
| Start a server, schedule checks or manage notifications and files | **Service operations** |
| Set the environment, verify extensions and run tests or release checks | **Development**. See operation requirements. |

**Trust and storage.** Local generation can load project code. Use the least privilege needed for the selected development project. The API client calls generated routes with your current session. Database administration uses the configured database operator account. Keep it separate from application users. The host stores configuration, connection profiles and artifacts under `HOME/.kimepop/console` or `KIMEPOP_GUI_HOME`, separated by canonical project path. Connection strings and secrets stay out of downloaded designs. Use a private encrypted filesystem for local settings. Moving a project changes its configuration scope.

### Test an API route

Open the generated project folder and choose a service. A design or a ZIP
alone has no running API. Follow **Check setup** to configure the database,
apply reviewed migrations and set up identity for the test environment.

**Stopping and restarting.** Current generated services wait up to ten seconds
for active requests to finish. If shutdown fails, the console records the
failure and stops the restart. Check the affected record and its audit history
before retrying a write. Check database availability before starting again.
Review the upgrade preview on older projects. Keep the same shutdown behavior
when maintaining your own server entry point.

1. Open **Console → Server → Start server**. Wait for **Running** and use
   **Check health**. The **Local address** can change at each start.
2. Choose **Swagger UI** to open that service's interactive reference. The
   link also appears in **Console → API & records → API documentation**.
   Expand a GET route, choose **Try it out**, fill in the required parameters
   and select **Execute**. Read the status, response body and headers.
3. For a protected route, choose **Authorize** and enter the test user's
   access token. For a bearer field, enter only the token. Keep it out of
   screenshots, copied requests and reports. The console sign-in stays in
   the console. Close the Swagger tab or log out when you finish.
4. To stay in Kimepop, open **API documentation**, filter by module, method
   or route, and select **Inspect → Test request**. Review the permission,
   route parameters and request body. Select **Send request**. Writes affect
   the running service. Use test records and verify changes with a GET before
   retrying any request whose outcome is unclear.

For a standalone Go service, choose **Export client** in **Generated routes**
to [download a client SDK or a portable contract test kit](CONSOLE-CLIENT-EXPORTS.md).
The service can stay stopped. The download covers all saved modules, even
when the route list is filtered.

| What you see | What to check |
| --- | --- |
| Connection refused | Return to **Server** and check the listener. A directly launched app may use port 3000. The console assigns an available port. |
| No Swagger link | Check the current service's `/docs` and `/docs.json`. The console checks both at startup. You can still inspect generated routes while offline. |
| A different host in Swagger | Stop before authorizing. Use `/` for the OpenAPI server and review custom path or operation overrides. On older generated Node.js projects, review `kimepop upgrade --dry-run`. The upgrade only rewrites the original matching docs templates. Restart after applying the reviewed change. |
| 401 or 403 | Check the current session, the user's module permissions and tenant scope. Keep authorization enabled. |
| 404 | Check the running service, the HTTP method, `API_PREFIX` and any record ID. An independently written service must mount its own documentation. |

Both generators serve **Swagger UI** at `/docs` and OpenAPI JSON at
`/docs.json`. Go also exposes `/openapi.json`. The API prefix applies to
business routes. A custom service or gateway may expose different paths.

### Choose service boundaries

**Try the same inventory project seven ways.** Open **IAM → Service architecture → Examples** in a new design, or **Guide → Service examples** from an existing project. Choose a layout, review which service owns each module and select **Open copy**. This creates an independent draft in browser storage. If your browser blocks the new tab, follow the link in the dialog. **Save design** downloads a portable copy. The offline Go designer offers the two Go-only layouts.

You can also download a design below and choose **All projects → Import design**. Each example uses SQLite, the project name `stock-api` and three inventory modules. Extract each generated archive into its own folder.

| Design | Application and modules | Where accounts live |
| --- | --- | --- |
| [Go with embedded IAM](designs/go-embedded.kimepop.json) | Go owns product, category and supplier | In the Go application |
| [Node.js with embedded IAM](designs/node-embedded.kimepop.json) | Node.js owns all three modules | In the Node.js application |
| [Go with standalone IAM](designs/go-standalone.kimepop.json) | Go catalog and a Go `vendors` service | Independent Go `identity` service |
| [Node.js with standalone IAM](designs/node-standalone.kimepop.json) | Node.js catalog and Node.js `vendors` | Independent Node.js `identity` service |
| [Node.js with Go IAM](designs/node-with-go-iam.kimepop.json) | Node.js catalog and Node.js `vendors` | Independent Go `identity` service |
| [Go with Node.js IAM](designs/go-with-node-iam.kimepop.json) | Go catalog and Go `vendors` | Independent Node.js `identity` service |
| [Mixed services](designs/mixed-services.kimepop.json) | Go catalog and Node.js `vendors` | Independent Go `identity` service |

For the standalone examples, use a separate database file for each service. Start the issuer first. The examples contain no account credentials or assigned roles. To try access across both services, create a test role with only `product:read` and `supplier:create`. A member should be able to read products and create a supplier. Listing categories or suppliers should return HTTP 403.

#### Configure your own project

**Service runtime** defaults to **Project default**. Select Go or Node.js to pin a different service runtime and choose **Service database**. In **Module ownership**, use **Configure** on an existing secondary service to review the affected modules. Choosing **Project default** again removes the override. The main application uses **Project settings**. Each child module follows its owner. Changing these design choices affects the next export. It never moves data or overwrites a running service.

1. Choose **IAM → Service architecture**. **External** leaves identity with your own provider. **Embedded** adds users, roles and sessions to the application's runtime and database. **Standalone** creates a separate `identity` service. Choose **IAM runtime** and **IAM database**. Either runtime can issue tokens for either application. Both support PostgreSQL, MySQL, MongoDB and SQLite. Go Enterprise requires external identity.
2. In a new design, **Create service** asks for the service and its first module. To add another, choose **Add module → Placement** and select its owner. Select an existing module to edit its placement. Child modules inherit their parent’s owner. Stored references stay within a service. Use an explicit API contract between services. Each service gets its own port, including a standalone identity provider.
3. Choose **Generate project**. Extract the ZIP, then choose **Open extracted project**. A multi-service ZIP contains one folder per service, a `services.json` manifest of owners and suggested ports, and setup instructions. Give each service its own database, credentials and port. IAM reserves its account, session, role and administrative namespaces. The issuer’s registry lists available permission names. Assign actual roles separately.
4. For a fresh local system with two or more trusted services, choose **Local sign-in** before you start any server. Review the issuer, then each service that should share its signing key. Use **Continue setup** on the issuer and enable **Account policy**. If you manage credentials yourself, configure JWT authentication in **Environment** first. Node.js SQL issuers require this before setup. A Go consumer also needs the policy on a Node.js issuer. Migrate the database, then choose **Users & authentication → Set up administrator** and **Server → Start server**. Use the **Local address** shown on that page. The console assigns temporary ports. The manifest suggests ports for separate launches. For standalone IAM, use **All services** to open a consumer in the same workspace, or open a trusted consumer folder in another tab on this host. Start the consumer and choose **Users & authentication → Connect IAM**. Choose the running issuer, then sign in.
5. The trusted pair needs matching issuer, audience, tenant, purpose and signing credentials. **Local sign-in** sets the issuer, audience and key on each approved service. Tenant deployments require their own configuration. A holder of a symmetric key can sign tokens. Keep this setup inside one trust boundary. For separate trust domains, use a provider with independently verified keys, per-service audiences, TLS and rotation. See the [workspace setup guide](../gui/web/SERVICES.md) for session checks and CLI configuration.
6. In an existing service, **Add IAM module** opens a review of eligible changes. **Export standalone IAM** exports a fresh project with permission names from saved routes. Choose the runtime and database before exporting. It defaults to the current runtime when reopened. Existing accounts, grants, configuration and sign-ins remain in place. Moving them requires a separate cutover. Refresh the permission catalog after changing routes.
7. In an existing project **Add module** stages a local change. Choose **Create service** in a workspace to add a service after review. Opening one folder separately gives **Create service** its own independent browser draft. Export the design to keep it. Moving a populated module, its records or its client traffic needs a coordinated migration.

For [temporary access](PLATFORM-TEMPORARY-ACCESS.md), open **Account policy** on a local issuer and add a temporary role. Save the policy and restart the issuer. In **Users & authentication**, choose **View user → Temporary access**. A second person reviews the request before the recipient can use the grant.

For a multi-service design, **CLI preview → Build ZIP** gives the command for the whole workspace. Use **Save design** and run it alongside the downloaded JSON file. Choose **Steps** to inspect and copy the scaffolding commands for each separate service. Only the full workspace build produces the manifest and issuer permission catalog.

Build the same saved design in a terminal with one of the commands below. Both refuse to overwrite an archive. For `kimepop-go build-design`, install the matching Node CLI or set `KIMEPOP_NODE_CLI` to its entry point. The [Go enterprise workspace](GO-WORKSPACES.md) commands use their own manifest format.

```sh
kimepop build-design inventory-api.kimepop.json -o inventory.zip
kimepop-go build-design inventory-api.kimepop.json -o inventory-go.zip
```

### Large designs and workspaces

You can group modules in a single service, split them across several services or give each domain its own service. Go and Node.js share the same design format. The editor, service planner and project reader do not impose module or service quotas. Generated workspaces suggest distinct local ports starting at 3100. Each service needs a valid available port.

- **Save design** downloads the current draft. Keep a copy if browser storage fills up. **Open design**, **Import design**, both build commands and source review accept up to 16 MiB of JSON per request or file. A workspace manifest also needs to fit within 16 MiB.
- **Generate project** builds services locally in bounded batches. Each service snapshot has a 256 MiB input budget covering file contents, relative paths and 1 KiB of bookkeeping per file. Each file must fit within 16 MiB. The workspace ZIP budget depends on available memory and temporary storage. Keep build outputs and large datasets outside the source tree.
- Repeated downloads from the same builder can reuse unchanged services. Updating the permission catalogue also rebuilds its IAM owner. The catalogue contains explicit permission names and must fit within 1 MiB. Importing it grants no privileges to users or roles.
- **Review changes** checks the current service and module ownership before applying a workspace change. Duplicate ports, conflicting names and unknown service profiles still block a change.

### Edit a service workspace

Extract a generated multi-service archive. Choose **Open project → Choose folder…** and select the directory containing `services.json`. The full console opens **Service workspace** at `?view=workspace`. The private fragment identifies this selection. A single-service session cannot browse the parent directory.

- Press ⌘K or Ctrl+K and type a service, module, database or runtime. Enter opens the first match. **All services** returns to the same search. Reopening a service from this workspace returns to its console, including its current server and sign-in. A separate folder selection has its own session.
- Choose **Set up** on a service for links to its connection, environment, migrations, identity settings, server and API client. Start the identity owner first. **All services** returns to the same step. The guide never creates accounts, starts servers or changes authentication by itself.
- **Local sign-in** opens `?view=workspace&task=local-sign-in`. On a fresh workspace, stop the issuer and target services and their jobs before setup. Choose **Set up** for the issuer, check the trust statement and save to generate a local key. Repeat for each trusted service. Each approval updates only that service’s private settings. Keep this key inside one group of trusted local services. Every holder can issue tokens. The signing key stays out of the browser, your source and the ZIP. If a save is interrupted, choose **Check status**. Verify the current settings before making further changes.
- **Continue setup** takes you to the selected service’s checklist. Signing settings are separate from account rules, administrator creation and **Connect IAM**. The wizard leaves manual credentials, tenant deployments and enterprise identity under your control. If you move the workspace or rotate a signing key, provision fresh credentials for all affected services. See the [workspace guide](../gui/web/SERVICES.md).
- **Refresh workspace** reads managed server status for members opened in this workspace session. A running service shows its actual loopback port. The suggested port belongs to `services.json`. A process started outside the console is outside this check. When source changes, review the new revision and migrations before restarting. If a folder was replaced, select the workspace again.
- **Create service** asks for a name, first module, runtime, database and suggested port. The first module starts with a required string field named `name`. Open the service to edit fields or add more modules. Choose a distinct port and a dedicated database per service.
- If there is no identity owner, **Set up IAM → Embedded** adds accounts, roles and sessions in the selected service. **Standalone** creates `services/identity` with an independent runtime and database. Existing identity data stays in its original location. A workspace with an issuer cannot silently install a second one.
- After changing a service's modules or routes, choose **Refresh workspace → Review ownership**. Inspect the saved and proposed module lists, files and additional permission names. Updates extend the issuer catalog. They preserve previous names and role assignments. Reconcile removed routes and broad grants with your access policy before rolling out changes.
- Apply only the reviewed batch. Concurrent source changes invalidate the review. Replaced files and the list of additions are stored under `.kimepop/.gui-backups` in the workspace root. If the response is lost, use **Check status** in the same tab. Cancel only a request the host confirms has yet to arrive.

For recovery, stop writers and preserve the current source. Compare the backup with the affected files before restoring originals. Check `added.json` for additions and preserve any later changes. Reopen the workspace and repeat the ownership review. Source recovery is independent of database recovery. Review and migrate each affected service separately.

For all-at-once publication on a desktop, select [**Publish a separate copy**](PLATFORM-OWNERSHIP.md#publish-a-separate-copy) in the workspace review. Open the finished `source` folder to work with the new services. The original stays unchanged.

#### Compare ownership from a terminal

Run either command from the extracted workspace folder containing `services.json`. Both accept `--json`.

```sh
kimepop workspace-status
kimepop-go workspace-status --json
kimepop workspace-status --contracts
kimepop-go workspace-status --contracts --json
```

The Go command needs the matching Node.js CLI on PATH or an absolute `KIMEPOP_NODE_CLI` path. Use the separate Go `workspace` command for a native Go workspace manifest.

The report compares the listed services with their static module definitions. It shows each runtime, database, suggested port, IAM owner and module paths. It leaves files unchanged, skips unlisted directories and never starts a service or connects to a database.

- In JSON, `drift` flags differences from `services.json`. Each service’s `changes` lists `added`, `removed` and `identityChanged`. Open **Refresh workspace → Review ownership** to review the files before applying an update.
- `architecture` compares the current service and module owners with the saved project map. It can be `current`, `review-required` or `not-saved`. Open **Architecture** to review a stale map.
- A successful comparison exits with code 0 even when ownership differs. An unreadable workspace, inconsistent service identity or invalid record exits with a nonzero code. Fix the workspace or reopen the correct root before comparing again.

Add **`--contracts`** to check a saved project before starting its services. The command checks the declared owners, field mappings and each member's `integrations/contracts.json` against the project record. Missing architecture, ownership drift or an unexpected, changed or missing contract document stops the check without a partial report. Review **Architecture** and the affected files before regenerating. Preserve any local edits.

In the resulting `contracts` list, **Proposed**, **Declared** and **Unresolved** describe documented relationships. **Source definition** and **Disabled** identify configured deliveries by ID, version and owning modules. The check reads source only. Use **Service activity** to confirm delivery. Free-form notes, field values, mapping details and tenant settings stay out of the inventory. Omit the flag to retain the original ownership report.

### Tenant deployments

For a Go enterprise project, open **Tenants → Offline tenant operations**. With an approved private operator profile, review one encrypted SQLite or loopback PostgreSQL export, restore into a separate empty database or prepare a new PostgreSQL schema for a restricted offline role. [Set up the profile and recover an interrupted operation](CONSOLE-TENANT-OPERATIONS.md). These operations leave credentials and service routing unchanged.

Use **Tenants → New tenant** to run several isolated deployments of a standard Go or Node.js service from the same source. Use a unique tenant ID, service purpose and private signing key. Each deployment has its own database scope, settings, history and server process. All deployments use the source project's runtime and driver.

- SQLite creates a private database outside the source tree.
- PostgreSQL uses a private schema and restricted login. Provide the tenant URL and a separate one-time provisioning URL on the same database. Only the tenant URL is retained.
- MySQL and MongoDB require an empty, dedicated database and a login scoped to that database. Enable authentication and replica-set transactions on MongoDB.

Choose **Review tenant**, verify the exact tenant, purpose and destination, then **Create tenant**. If the response is lost use **Check status**. Open the named deployment before applying migrations, inspecting indexes or starting a server. Shared schema edits belong in the parent project. Prepare one source revision there, then review and apply it separately to each tenant. Avoid running old source against a newer database or starting a service with pending migrations.

For a separate issuer, start its consumer deployment first. In the issuer’s **New tenant** form supply that consumer service name and the same tenant, purpose and private key. The console verifies the running consumer, signed scope and permission catalog. Use an unrelated key for every other tenant.

For an existing single-deployment installation, **Bind tenant** permanently binds the chosen profile and scope. **Rotate signing key** invalidates prior access tokens. Coordinate with the issuer and revoke refresh sessions separately. Standard profiles isolate stores. Go Enterprise uses its own signed policy. See deployment decisions and recovery.

### Account policy and receipt retention

For a standard Go or Node.js issuer with JWT authentication, open **Account policy**. Set session and idle limits, minimum password length and the number of prior passwords blocked. Enabling authenticator enrollment creates a private encryption key. Back up the console directory securely before enrolling users. An operator-supplied `KIMEPOP_ACCOUNT_POLICY` remains authoritative. Restart the managed server after changing settings. In **Users & authentication**, enroll the current user, store recovery codes separately, inspect sign-ins and revoke sessions. See IAM verification for the supported account flows.

For passkeys on either runtime, start a trusted HTTPS console on localhost. Open **Account policy → Enable passkeys**, confirm the exact origin, restart the managed service and enroll in **Users & authentication**. Keep the origin and port stable. The default HTTP console can still manage projects. Passkey actions require the HTTPS listener and an eligible issuer.

**Audit log** shows project receipts and authorized service history. **Save checkpoint** downloads a digest of the verified prefix. Keep this file independently. **Verify checkpoint** checks the same prefix even after more operations. The console shows up to 1,000 recent receipts. The local journal is limited to 16 MiB. It rejects new receipt writes at the limit. Preserve the original files for recovery. Protect the private host from unauthorized modification. The journal and its local head alone cannot prevent a host owner replacing both.

To retain a copy of the complete console journal, provision one dedicated S3 Object Lock destination per snapshot. This works for both runtimes through the Go CLI. Follow the [archive signing requirements](GO.md#keep-audit-artifacts-in-locked-storage). Use `archive.json` in the project's private console directory alongside `settings.json`, owned by the operator with mode `0600`. The directory name is the lowercase SHA-256 of the canonical project path. Keep this file out of the repository and project folder. Supply five JSON strings.

| Key | Operator value |
| --- | --- |
| `origin` | Approved HTTPS origin without a trailing slash |
| `put` | Temporary signed upload URL |
| `head` | Temporary signed metadata URL for the same object |
| `kms` | Approved KMS key ARN |
| `until` | Future UTC deadline in YYYY-MM-DDTHH:mm:ssZ format |

Reload **Audit log**. Review the exact object path, receipt count, digest and deadline. Compliance retention can prevent deletion until the deadline. Confirm only for an approved destination. The console reserves the destination before calling `kimepop-go archive put`. If the outcome is unknown, **Check status** uses `archive verify` to inspect metadata without another PUT. Refresh expiring URLs for the same object, key and deadline if needed. Keep independent evidence of the returned version. Reconcile failures with the storage operator before choosing a new destination. This archive covers console receipts. To retain authorized generated service events, configure a separate `service-archive.json` and use **Audit log → Service history**. Review the exact service, module, record ID, range and retention deadline before uploading. See service history retention. Keep regular database backups separately.

### Run and cancel tests

Choose **Console → Automated tests → Run tests** and check the project name before confirming. Go runs the saved packages and Node.js runs the saved Jest suites. Open **View details** to inspect totals by package or test file. The dashboard keeps counts and hides private test output.

**Additional checks** uses the saved service. Select a row in **Test runs** to inspect the result. These checks require an explicit confirmation on each run and do not change schedules or replace the last ordinary test result.

- **Run strict check** runs `doctor --strict` on Go or Node.js. Unfinished work fails this check even when **Diagnostics** passes. Run the same command locally to locate unfinished files.
- **Verify project** follows `kimepop-go verify` through diagnostics, dependency integrity, static analysis, race tests and build. A failed step stops the remaining checks. Use a local Go toolchain with race support and cached dependencies.
- **Run benchmarks** runs `kimepop-go benchmark`. Add a Go benchmark function before measuring. Open the result for the first 30 standard measurements, in output order, with iterations, nanoseconds, bytes and allocations per operation. Private names and custom metrics stay out of history. A run without standard measurements reports why there is no result.

Verification and benchmarks run trusted Go code locally with module downloads disabled and a five-minute limit per invocation. They use the current host and do not provide a sandbox. Use disposable data.

To interrupt an active run, choose **Cancel task** and check its start time. This targets the local test process group on macOS and Linux, or the local process tree on Windows. A cancelled run stays in **Test runs**. Cancellation cannot reverse earlier writes or stop independent services that the tests started outside the group. Use disposable test data. If the outcome is unknown, check the saved status and inspect local processes before starting another run.

#### Run a Node.js service from a terminal

In a trusted generated service folder, use `kimepop serve` to start the API
with its configured database and authentication. Use `kimepop dev` for local
development with dev authentication. It watches JavaScript files under
`src` and restarts the service after changes. Check the startup log for the
actual address. Press Ctrl+C to stop.

Run `kimepop test` with a disposable test database to run the project's
Jest suite serially, followed by its generated service link tests when
present. These commands run trusted project code. They use the generated
entry points directly, bypassing npm hooks and nodemon configuration.
Append `--dry-run` to preview the commands. Install dependencies and review
migrations separately. For older services, review `kimepop upgrade --dry-run`.
Keep using your own launch commands for customized entry points.

### Background checks

Under **Jobs & schedules**, create an interval and select **Use background worker** for file, backup or release digest checks. Explicitly start the worker. It can continue after closing the browser and GUI host. Stop it before moving the console directory. Checks that run project code require a trusted project host. Configure the local inbox under **Events**. See operations verification for the execution and release boundaries.

For recurring snapshots choose **Jobs & schedules → Schedule backup**. Verify the active connection and retention count. The trusted project host must stay open and the managed service must be stopped when a capture starts. The schedule checks source and connection identity before writing. A changed target needs a fresh review. See the backup and notification runbook.

### Notifications and extensions

In **Events & notifications → Event settings**, choose the events you want to receive and filter domain events by module. Open **Enable notifications** to allow desktop alerts on this project and browser. Keep a project tab open. Alerts summarize recent unread counts and exclude payloads. A private host receipt prevents duplicate delivery across tabs. Review the inbox for the full history available to the console. Delivery limits and recovery cover browser throttling and missed alerts.

In **Extensions**, review the publisher, signature, dependencies, expiry and proposed effects before confirming installation or removal. Go uses the CLI trust policy. For Node.js, use a signed declarative bundle. Restart the managed service after changing a response policy. Review copied fields separately before applying source changes.

For an existing Go project, choose **Install adapters** to include all bundled database adapters and their tests. If the sources are already present, use **Check adapters** to review a repair. The preview lists missing source files and any changes to `go.mod` and `go.sum`. Installing adapters keeps the active database unchanged. A conflicting checksum or a modified bundled file stops the operation. Review the local changes and reopen the project before trying again.

The CLI offers the same preview with `kimepop-go extension install adapters --dry-run`. Apply it with `kimepop-go extension install adapters`, then run `go test ./internal/addons/adapters`. Bundled Go packages are editable source. To remove one, check its imports first and revert the reviewed source and dependency changes together.

### Connections and recovery

Use **Environment** for local overrides and **Database connections** to test and activate a profile. Stop managed processes before switching. The project driver stays fixed. Profiles apply to operations through this host. A separate shell needs its own environment. Use a current Node version with `node:sqlite` for SQLite management. The current MongoDB client requires Node 20.19 or later.

**Add connection** tests the destination and activates it on success. **Rename → Save name** changes only the display name. For a different endpoint or credentials, create and verify a new profile before removing the old one. A saved profile with a missing or ambiguous ID blocks access until its configuration is repaired. A tenant-bound project stays on its assigned database. Review pending migrations and create a new backup schedule after changing project settings, including a profile rename.

Private fields never display saved values. Leaving a private input blank keeps its current value. To remove a saved refresh secret override on an unbound project, choose **Remove refresh secret override → Review settings → Remove override**. The host inherits its launch value if present. This does not end user sessions. Use **My account → Manage sessions** for that.

**Save settings and recover a connection change.** The console records each change under an attempt ID. A rejected change keeps the form open for corrections. If you see **Outcome unknown**, choose **Check status** in the same tab. This also works after a reload. A running attempt needs another check. If the host never received the change, **Cancel unsent change** closes that attempt before you edit again. A later edit may have superseded a saved change. Verify the current values before starting a new one. Keep credentials out of the browser history and saved designs.

Use **Migrations & backfills → Initialize database** only for an empty database. For existing data stop all writers. In **Backups & restore**, take a snapshot, inspect the checksum and rehearse **Restore copy**. For PostgreSQL install matching `pg_dump` and `pg_restore`, for MySQL install `mysqldump` and `mysql`, and for MongoDB install `mongodump` and `mongorestore` on the builder's PATH. A restore requires permission to create a separate database. The original connection stays active. A failed restore may leave a partial copy. Inspect it before retrying. Reconcile later writes and verify restored data with matching source before switching traffic.

**File storage → Storage settings** selects local storage or a preconfigured S3 mirror. Use a dedicated HTTPS destination with credentials provisioned outside the project. See file providers and record attachments.

### Guided field migrations

1. With writers stopped, preserve the source and rehearse a database restore. Apply reviewed source changes. A review lists affected files and creates a private backup. It leaves database records unchanged.
2. In **Migrations & backfills** choose **Review fields**. Select a module and preview invalid rows and omitted defaults. **Fill missing values** can copy a compatible public field or supply a constant. A fill retains present values and explicit nulls. Review invalid values by record ID. Copy previews withhold the source values.
3. Check affected records and counts. Provide an operator ID and confirm the recovery point. Changed source, connections or records require a fresh review. The CLI rechecks the digest in the write transaction. If the response is lost, choose **Check status**. After a host restart inspect the saved revision, database and audit trail before taking further action.
4. Use **Review schema** to compare the current revision, preview changes and check eligibility. Review and create a revision if needed, apply it, then verify before resuming writes. The four principal drivers support versioned changes on both runtimes. Document stores record and validate the schema contract. In a parent with isolated tenants, **Prepare revision** writes the reviewed source file without changing any database.
5. To undo an eligible latest revision, review the reverse plan before committing. Changed data, a mismatched revision or a lossy reversal blocks this path. Rehearse a restore into a separate destination and reconcile writes before a cutover. Restoring a database leaves source files unchanged.

For several corrections at once, choose **Review fields → CSV corrections**. Download a versioned template and edit the value column only. Blank cells leave existing data unchanged. Review the IDs, fields and counts before applying. The cap is 1,000 cells and 256 KiB. The CSV guide explains supported public scalar fields, rejected values and the CLI equivalents.

Use `migrate-fields` from the service root for the same preview and write. This example assumes an existing `item` module with `name`, `label` and `enabled` fields. Substitute your actual operator identity and preview digest. Use `kimepop-go` for Go.

```sh
printf '%s\n' '[{"field":"label","from":"name"},{"field":"enabled","value":false}]' > fills.json
kimepop migrate-fields item --values fills.json --json
KIMEPOP_MIGRATION_ACTOR="$OPERATOR_ID" kimepop migrate-fields item --values fills.json --approve "$PREVIEW_DIGEST"
kimepop migrate-fields item --json
```

For a per-record correction use an object such as `{"id":"ITEM-001","field":"label","value":"Part"}`. Keep correction files private. Reviews are bounded to 10,000 records, 1 MiB of input and ordinary public top-level string, text, integer, number, boolean and enum values. Protected data, dependent computations, archives, incompatible storage changes and complex rules can require a custom reviewed migration.

To update existing values, choose **Review fields → Transform values**. **Replace exact matches** compares typed values. For example, a numeric zero differs from a string containing "0". **Trim spaces and line breaks** removes outer spaces, tabs, carriage returns and line feeds. The field's normal validation and normalization rules still apply. Missing and null values stay untouched, and transformation previews suppress unrelated implicit defaults. Check IDs and counts before approving. A conflict with a unique combination blocks the write.

For the CLI, put one of these rules in the JSON array supplied to `--values`. Preview again after any change. Use an editable public field and a value allowed by its schema.

```json
[{"field":"label","match":"Discontinued","value":"Retired"}]
```

```json
[{"field":"label","transform":"trim"}]
```

### Review migration history and rehearse recovery

Open **Migrations & backfills → Migration history → View receipt**. The console keeps private receipts and displays the latest 100. Copy the operation ID to reconcile it with the database audit. For an interrupted request use **Check status**. If a restart left the result unconfirmed, inspect the database, source revision and audit before attempting another write.

A receipt links to the latest earlier completed console backup matching the connection settings when available. **Restore copy** asks for a new destination and leaves the active database unchanged. Check the restored records with the matching source revision, reconcile later writes and plan the cutover separately. A matching backup may predate intervening changes. Without a matching snapshot, use the independent backup taken before migration.

### Repeat the local GUI checks

From a development checkout use a current Node.js with `node:sqlite`, npm, Go, Git, OpenSSL, Chromium for Playwright and a local `mongod`. Use a private machine. Some fixtures start unauthenticated temporary MongoDB instances on loopback. The following setup keeps browser tools, generated runtime dependencies and the optional storage emulator outside the checkout.

```sh
npm ci
root="$PWD"
kit=$(mktemp -d)
(
  set -e
  cd "$kit"
  node "$root/bin/cli.js" new sample --db sqlite
  cd sample
  node "$root/bin/cli.js" add-iam
  npm install --save-dev --save-exact playwright@1.63.0 axe-core@4.10.3
  ./node_modules/.bin/playwright install chromium
  npm audit --omit=dev
)
npm install --prefix "$kit/mirror" --ignore-scripts --no-audit --no-fund s3rver@3.7.1
export NODE_PATH="$root/node_modules:$kit/sample/node_modules:$kit/mirror/node_modules"
export KP_EVIDENCE="$kit/evidence"
npm run test:gui
```

The runner builds the Go CLI and runs the host, Chromium, example project and accessibility checks serially. Select one or more groups with `npm run test:gui -- host browser examples accessibility`. The examples include all seven designs through the browser and both CLIs and four existing-workspace scenarios with synthetic users. The storage emulator runs locally and exercises protocol behavior. Verification of cloud-side policies requires a separate approved environment. Keep the private fixture and evidence directories until you have reviewed the results.

To repeat the compatible keyboard, layout, project and recovery tests in all three Playwright engines, use the same isolated dependencies. Each run gets its own evidence folder.

```sh
"$kit/sample/node_modules/.bin/playwright" install chromium firefox webkit
go build -o "$kit/kimepop-go" ./cmd/kimepop-go
export KIMEPOP_GO="$kit/kimepop-go" KIMEPOP_GUI_TEST_GO="$kit/kimepop-go"
for engine in chromium firefox webkit
do
  mkdir -p "$kit/checks-$engine"
  KIMEPOP_GUI_ENGINE="$engine" KP_EVIDENCE="$kit/checks-$engine" KP_OPERATIONS_LIVE=1 \
    node --test --test-concurrency=1 \
      tests/browser/iam-navigation.cjs tests/browser/issuer-choice.cjs \
      tests/browser/configuration-recovery.cjs tests/browser/workspace-startup.cjs \
      tests/browser/backfill.cjs tests/browser/gui.cjs tests/browser/draft-recovery.cjs \
      tests/browser/console.cjs tests/browser/console-layout.cjs tests/browser/field-order.cjs \
      tests/browser/schema-iam.cjs tests/browser/environment-overrides.cjs \
      tests/browser/admin-account-reads.cjs tests/browser/service-examples.cjs \
      tests/browser/workbench.cjs tests/browser/first-project.cjs tests/browser/project-layout.cjs \
      tests/browser/project-navigation.cjs tests/browser/admin-collections.cjs \
      tests/browser/project-identity.cjs tests/browser/project-packages.cjs \
      tests/browser/database-return.cjs tests/browser/domain-ownership.cjs \
      tests/browser/operations-entry.cjs tests/browser/operations-restart.cjs tests/browser/workspace-identity.cjs \
      tests/browser/tenant-iam-actions.cjs tests/browser/project-directory-return.cjs \
      tests/browser/workspace-directory.cjs tests/browser/workspace-sign-in.cjs \
      tests/browser/workspace-flow.cjs tests/browser/setup-guide.cjs || exit 1
done
```

To exercise package installation over the public npm registry, run the
following separate check. It starts a host without inherited service
dependencies or credentials, installs the generated service, initializes
SQLite, creates an administrator, signs in, saves a record, verifies it
after reload and stops the server. The ordinary browser gate checks the
review and rejection paths without downloading packages.

```sh
KP_INSTALL_TEST=1 node --test --test-concurrency=1 \
  tests/browser/project-packages.cjs tests/operations-packages.cjs
```

### Repeat the live GUI checks

Install dependencies from a fresh Node project with SQLite support, both SQL drivers, Playwright Chromium, Go, Docker, MongoDB server and MongoDB Database Tools. Set `NODE_PATH` to the dependency directories. Run `scripts/verify-gui-live.sh` from the checkout. It starts disposable loopback PostgreSQL, MySQL and MongoDB services. Use an isolated machine because the temporary MongoDB replica set uses no authentication. The script builds both runtimes through the browser, tests generated APIs, reviews changes to existing projects, checks physical rows and verifies restoration into separate targets. It includes composite key races and field-copy backfills. The same run tests number reservations, concurrent backfill and MongoDB identity with a separate consumer. Run `scripts/verify-gui-live.sh --go-numbers` for the focused allocation checks. Set `KP_EVIDENCE` to a private output directory for screenshots and JSON summaries.

Use the local fixture setup above for the remaining profiles. Save each run separately.
To repeat only the four Node.js SQL numbering and backfill checks and the
two MongoDB IAM browser checks, run `scripts/verify-gui-live.sh --contracts`.
It writes `contracts.json` under `KP_EVIDENCE` and returns a failure if
any check fails, times out or is skipped. A failed check includes the
test location when available. Request bodies and driver output stay private.

Run `scripts/verify-gui-live.sh --readiness` on the same isolated machine to
check database outages. The runner pauses only its own temporary PostgreSQL,
MySQL and MongoDB fixtures. For each Go and Node.js service it checks that
`/health` stays available, two concurrent `/ready` probes return 503 without
caching, and the console rejects the unavailable database. It then resumes
the fixture, verifies a fresh 200 response and reads protected records again
on the original listener. The summary goes to `KP_EVIDENCE/readiness.log`.

The `--workspace-iam` profile tests the workspace sign-in page and generated
services on PostgreSQL, MySQL and MongoDB. It repeats both issuer and consumer
runtime combinations. Only the native folder selection is automated. Each
generated service uses a separate database and a dedicated login. The test
uses the console to activate the connections, initialize the databases,
bootstrap the administrator, connect IAM and exercise permission changes.
It checks temporary delegation between both runtime pairs. The consumer
must deny access before approval and after withdrawal, including when a
signed token still carries an old permission.

The `--sql-iam` profile runs account, authenticator, passkey and temporary
delegation checks on PostgreSQL and MySQL. The service users have data
permissions only. The delegation tests check competing approvals, a rolled
back revocation, expiry and loss of authority. See the
[temporary access checks](PLATFORM-TEMPORARY-ACCESS.md#local-checks) for
SQLite, MongoDB, browser and upgrade coverage.

```sh
npm run test:gui:live
for profile in csv formulas tenants tenant-iam sql-iam workspace-iam go-doc-iam
do
  KP_EVIDENCE="$kit/$profile" scripts/verify-gui-live.sh "--$profile" || exit 1
done
KP_GO_DOC_MFA=1 KP_EVIDENCE="$kit/go-mfa" scripts/verify-gui-live.sh --go-doc-iam
```


## Design an API

1. Edit the inventory example or start a **New project**. Choose the runtime and
   database in **Project settings**. Switching runtimes retains both database
   selections. Incompatible fields remain visible until you change them.
2. Choose **Add module** and select a parent for a submodule. The generator
   owns the parent field. After reviewing starter fields, open **Edit fields**
   for the full type catalog. Use **Edit module** for its domain or removal. Remove references and child modules before removing the parent.
3. Add fields and statuses. To filter types, open a type and start typing.
   Arrow keys move the selection, Enter accepts and Escape closes. The grip
   button moves a field to a chosen position.
4. **Save design** downloads the editable JSON. **Open design** reads it locally.
   Use **All projects** to switch drafts. A design covers the editor's
   settings only. Always keep the generated source in version control.
5. Use **Copy** for terminal commands or **Generate project** for a ZIP. Extract
   into a fresh folder. Follow the generated setup instructions before startup.

### Moving and resizing cards

In **Architecture**, **Impact**, **Schema** and **Workflow**, drag a card
by its title and resize it from the bottom right corner. Click the corner
to type a size. Clear the height to let the card grow with its contents.
**Layout tools → Cards → Position and size** also lets you enter X and Y.
Shift-click several titles or hold each title on a touch screen. Hold
Shift while dragging a corner to resize them together. To give the cards
the same width or height, use **Layout tools → Cards → Resize selection**.
Expand the count to review the names. Hidden and pinned cards keep their size.
Use **Fit all** to recover a distant card. To clear a collision, open
**Layout tools → Layout → Separate overlaps** and review the highlighted
cards before you apply the change. Pins stay in place. You can undo the
whole adjustment in one step. The relationship list stays available even
when a service card covers a connector.

Choose **Enter full screen** on the toolbar for more room. Press Escape
or choose **Exit full screen** to return to the editor.
For a large diagram, turn on **Layout tools → View → Minimap**. Drag
the outlined viewport to pan across the diagram or click a destination.
Focus the minimap and use the arrow keys to pan without a pointer.
Escape cancels a drag. Panning keeps the next card edit available to undo.

When two tabs change the same layout, choose **Compare layouts** to see
the affected cards before keeping either arrangement. **Use saved layout**
loads the saved positions and clears this tab’s layout history.
**Replace saved layout** keeps the positions you have on screen.
Leave this tab open until you resolve a conflict or choose **Retry layout save**.
If session storage is available, a pending arrangement can survive a reload
of the same diagram without overwriting a newer version.

To draw a service connection, use the link icon or Alt-drag the title.
Dragging a title on its own only changes your layout. See
[Arrange a diagram](DESIGNER.md#arrange-a-diagram) for group moves, keyboard
controls, full screen, saved module graphs and sharing service positions.

### Visual schema and field settings

Open **Schema** in a design or an existing project. Each card represents a
module. Its header contains the title, a pencil to edit the module, a link
to connect records, and a plus to add a field. **Add module** creates a
card in the selected service. Choose a parent to create a child module.

- **Edit a field.** Click the field name or type. Change the name, type,
  required flag, array flag or nested properties in place. Use the arrows
  to move a field. Valid changes update the diagram and CLI preview as you
  work. **Done** closes the editor. **Cancel** restores the original field. Escape on a dirty draft offers
  **Keep editing** and **Discard changes**. The sliders open advanced settings and constraints.
- **Connect records.** Drag from a field or the link icon to a target card.
  You can also hold Alt and drag the title, or click the link icon and then
  the target card. With the keyboard, press Enter on the link
  icon, use the arrows to select a target and press Enter to review. Choose
  a field name on the source module, review the deletion and archive rules,
  then select **Add relationship**. **Array** stores several IDs.
  Connections must stay inside one service. A managed IAM card can be a
  target. Its fields remain protected.
- **Change a link.** Click a reference line or its field and choose a new
  target. **Trace relationship** highlights a path and provides buttons
  to reach either end. The parent link of a child module follows the
  module hierarchy.
- **Finish a draft.** A **Name needed** row can wait while you connect
  other fields. Give each unfinished row a name or remove it before
  generating the app or applying changes. The CLI preview points to the
  first unresolved issue.
- **Arrange cards.** Drag a header, its grip, or a zoomed-out card to place it.
  Hold near an edge to keep moving beyond the current view. Click the title
  to open its fields or IAM page. At overview scale, click a card to focus it.
  Press Escape during a drag to restore the selection, view and positions.
  **Undo** and **Redo** include layout changes while this canvas is open.
  Positions stay in this browser and never change the generated project.
- **Pan without editing.** Drag empty space. Over a card, hold Space while
  dragging, use the middle mouse button, or turn on **Pan canvas**. Press
  Escape or tap the hand again to leave pan mode. Hold Alt and scroll to
  zoom at the pointer. **Fit all** finds the cards.
- **Move a group.** Shift-click each card or Shift-drag a rectangle. On a
  touchscreen, hold a title or a zoomed-out card to add or remove it from the
  selection. Drag any selected header to move the group. From a focused title
  use Shift+Space to select, Shift+arrows for a 16-pixel move,
  and Alt+Shift+arrows for a single pixel. **Layout tools** provides pinning
  and optional grid snapping. Pinned cards stay still when the group moves.
  Click empty space or press Escape with the group focused to clear it.
  If browser storage is full, free space and choose **Retry layout save**
  before leaving. The project save indicator tracks your design separately.
- **Reorder columns.** In the automatic layout, turn on **Reorder with grip**
  under **Layout tools** or use Alt+arrows on a title. **Reset layout**
  returns free cards to their columns, leaving pins in place. In column mode
  it clears custom ordering. Use **?** on the canvas to see the shortcuts.

**Undo** and **Redo** retain up to 40 design changes during a visit to
the current design session. Outside text inputs, use Ctrl+Z and Ctrl+Shift+Z or their Command
equivalents. Reloading or replacing the design starts
a new history. Press **?** for shortcuts. **Find module** filters the
sidebar and leaves the diagram and saved design intact.

New designs autosave locally when browser storage is available. **Save
design** downloads a portable copy. In an existing project, use **Review
changes** to inspect the source diff and **Apply changes** to write it.
Database revisions and backfills require a separate review under
**Migrations**.

| Rule | Available in the editor |
| --- | --- |
| Description | All fields and nested properties |
| Minimum and maximum length | String and text, including items in arrays |
| Minimum and maximum | Integer and number, including nested properties |
| Default value | Literal defaults for supported scalars and create-time generation for UUID, UTC date and timestamp fields |
| Validation pattern | Predefined text patterns |
| Reference protection | Restrict or allow archive and deletion of the target |
| Unique and indexed | Supported single top-level scalar fields and references |
| Create only | Supported top-level scalars and references. Prevents updates after creation |

Defaults and descriptions appear in saved designs and CLI commands. Keep
credentials out of these settings. In **Indexes**, select up to eight public
scalar columns and set their order, direction and uniqueness. Both runtimes
support physical indexes on PostgreSQL, MySQL, SQLite and MongoDB. For Go
MySQL and MongoDB and for Node.js SQL, first publish the design and create
the base schema. Then select **Inspect database** and **Review migration**.
Back up the store and stop writers before confirming additions or removals.
See the adapter checks and rollback steps.
Use all required
columns for consistent semantics. Go document writes skip incomplete keys.
Node non-sparse indexes treat absent values as null. Review existing
duplicates before enabling a constraint. Guided backfill checks the proposed
combinations against unchanged records and withholds approval on conflicts.

Both generators accept a JSON object in `--field-options` for new modules
and submodules. Use dotted paths for properties inside objects.

```sh
kimepop-go add-module item --fields 'sku:string!,details:object(stock:integer)' --field-options '{"sku":{"unique":true,"maxLength":24},"details.stock":{"min":0}}'
kimepop add-module item --fields 'sku:string!,details:object(stock:integer)' --field-options '{"sku":{"unique":true,"maxLength":24},"details.stock":{"min":0}}'
```

For existing modules use **Review changes** or edit the source spec and
run `generate`. Verify existing values before tightening rules or adding
uniqueness. Source changes leave existing database records untouched.

### Review a status graph from the terminal

For a plain workflow with `draft`, `review` and `approved` statuses, save
`{"draft":["review"],"review":["approved"],"approved":[]}` as `edges.json`.
From the service root, use `kimepop` for Node.js or `kimepop-go` for Go.

```sh
kimepop workflow show ticket
kimepop workflow set ticket edges.json --dry-run
kimepop workflow set ticket edges.json
kimepop workflow check ticket draft review
kimepop generate ticket
```

Review the entire graph first. Omitted statuses become terminal. The set
command changes source only. Regenerate, restart, and reopen **Workflows**
to verify the result. The graph check leaves live authorization and guards
to the service.

Both commands accept a regular JSON file up to 1 MiB. A successful change
prints a private backup folder containing the original spec. Repeating the
same graph leaves the file and backup count unchanged. To undo, compare the
current spec with that backup, preserve later edits, restore the prior graph
and regenerate. The CLI backup is separate from console save history.

For a policy or action-owned workflow, export a [managed workflow
document](MANAGED-WORKFLOWS.md). Both CLIs support this review.

```sh
kimepop workflow show ticket --managed > ../ticket.workflow.json
kimepop workflow check ticket draft review --managed
# Edit only transitions and workflowPolicy, then review the complete proposal.
kimepop workflow set ticket ../ticket.workflow.json --managed --dry-run
kimepop workflow set ticket ../ticket.workflow.json --managed --approve "$REVIEWED_DIGEST"
kimepop generate ticket
```

Use the digest from the reviewed preview. A graph check identifies the
guard and action owners. The service still enforces authorization on every
request. Use the original source for changes that reopen paths or remove
requirements. Update affected delivery triggers in **Architecture** first.

### Database support

| Runtime | Database choices | Notes |
| --- | --- | --- |
| Go | PostgreSQL (default), SQLite, MongoDB, MySQL, SQL Server, Oracle | Enterprise and advanced storage features require PostgreSQL or SQLite. |
| Node.js | MongoDB (default), PostgreSQL, MySQL, SQLite | Interactive creation offers a choice. Scripts can pass `--db`. Without a TTY or a flag, new projects use MongoDB. |

Use `postgres`, `sqlite`, `mongodb`, `mysql`, `sqlserver` or `oracle` for the CLI.
Specify a dedicated database per service. Go MongoDB needs a replica set or
mongos and a database in the URI. Go MySQL uses a Go driver DSN. Configure
`DATABASE_URL` and run `kimepop-go migrate apply` and `kimepop-go migrate verify`
for these two engines. Keep credentials in local environment settings.

Node SQL profiles use a JSON document table and the Mongoose schema for
validation. Set `DATABASE_URL` to the driver URL or SQLite file path. Run
`npm run migrate` before startup. For MySQL authentication that needs a pinned
server key, set `MYSQL_SERVER_PUBLIC_KEY_FILE` to a trusted key file.
The adapter loads a collection for filtering and uses a shared write lock.
Use it for bounded datasets. Plan capacity tests before adoption. Direct
Mongoose queries and arbitrary middleware are outside the SQL adapter's
contract. Use the index designer for supported expression indexes. Node.js
SQL IAM requires account policy and a migrated schema. Changing an existing database requires
a separate migration and verification of the data.

### Fields

Both CLIs and the editor support the same **42 field types**. Type a name
or a purpose in the picker. For example, “amount” finds `money`. Run
`kimepop field-types` or `kimepop-go field-types` for the catalog and declaration examples. For sequences, generated OpenAPI describes the server-owned numbering states as read-only.

The basic types are `string`, `text`, `email`, `number`, `integer`, `boolean`,
`date`, `enum`, `object`, `json`, `ref`, `objectId`, `attachment` and `actor`.
Use `ref` for a Kimepop module. The model name is optional for an external
identifier such as `owner:objectId` or `owner:objectId(ExternalUser)`.

Both runtimes also support the following types.

| Purpose | Types |
| --- | --- |
| Exact values | decimal, money, quantity, percentage, currency, bigInteger |
| Identity and relationships | uuid, ulid, sequence, polymorphicRef |
| Time | dateOnly, timeOnly, timestamp, duration, dateRange |
| Contact and location | phone, url, country, address, coordinates, geometry |
| Content | localizedText, richText, file, image, document |
| Protected values | secret, encrypted |

For an existing Node.js service, review `kimepop upgrade --dry-run` on a
clean source tree and run `kimepop upgrade` before adding these types.
In the GUI choose **Project tools → Upgrade framework**, review the staged
changes and apply them. Regeneration updates code. Plan data migrations
separately, especially before changing the type of an existing column,
renaming a protected field or introducing a required field.

#### Exact numbers, links and protected data

```sh
kimepop add-module invoice --fields 'serial:sequence,total:money(30,2)!,tax:percentage(5,2),items:object(sku:string!,mass:quantity(12,3))[]'
```

Send exact values as strings with the specified decimal places. Precision
is 1–38 and scale is 0 to precision minus one. Send `bigInteger` as a
string too. Omit server-assigned serials.

```json
{"total":{"amount":"9007199254740993.00","currency":"TZS"},"tax":"18.00","items":[{"sku":"A1","mass":{"value":"0.750","unit":"kg"}}]}
```

- `polymorphicRef(product,supplier)` accepts an object containing `module`
  and `id`. Create both modules first. The requester needs access to the
  target. Keep the read policy in the target module.
- Node.js generates `sequence` values starting at 1. A spec can set
  `numbering.format` with `{number}`, `{year}`, `{month}`, `{fiscalYear}` and
  `{scope}`, plus `start`, `width`, `fiscalMonth` and `scope`. Use an immutable,
  required string or enum for scope. Use the numbering settings below to
  keep a permanent register.
- Both runtimes store `secret` as a one-way scrypt hash. For an `encrypted`
  field open **Check setup → Field encryption key** on the saved service.
  Use the original key for existing data. For a new database, generate a key
  or supply 32 random bytes encoded in standard Base64. Choose **Review settings**
  and **Save settings** before starting the service or applying migrations.
  Back up the private console settings securely. The form never reads a saved key
  back into the browser. Key replacement requires a separate migration.
- For an independent server or CLI, configure `KIMEPOP_FIELD_KEY` in its
  secret manager. Keep this value separate from application and signing keys.
  Kimepop omits it from project exports and ordinary settings responses.
  A managed Go keyring stays under the launch configuration. See
  [Go document field protection](PLATFORM-DOCUMENT-PROTECTION.md) for rotation
  and profile limits. Both protected types are write-only on the generated API.
- In Node.js, link `file`, `image` or `document` to a saved record on update.
  Register `require("./src/core").configureFileResolver(async context => …)`
  at startup. Authorize the actor for the requested module, record and file
  using trusted storage. Return `null` to deny or return trusted metadata
  with `fileId`, `mimeType` for images and `sha256` for documents. The client
  supplies an ID for files and images or a pair of `fileId` and `sha256` for
  documents. The resolver links existing files. Uploads require storage
  integration. Access is denied until the resolver is configured.

#### Gapless numbers and reservations

In either runtime, add statuses such as `draft`, `approved` and `cancelled`.
Select **sequence** as the field type and open **Numbering**. Enable
**Gapless numbering**, choose `approved` for **Issue number** and
`cancelled` for **Void number**. Choose **Apply numbering**. Switching
runtimes keeps the choices. Use **Generate project** for a new service or
**Review changes** for an existing one.

Both CLIs accept the same declaration. Run the command for your project.

```sh
kimepop add-module ticket --statuses draft,approved,cancelled --fields 'name:string!,serial:sequence(gapless,reserveUntil:approved,voidOn:cancelled)'
kimepop-go add-module ticket --statuses draft,approved,cancelled --fields 'name:string!,serial:sequence(gapless,reserveUntil:approved,voidOn:cancelled)'
```

All three options are independent. Use `serial:sequence(gapless)` to issue
on creation. Reserve and void statuses must be distinct and cannot be the
initial status or `archived`. In the source spec the same options are
`numbering.gapless`, `numbering.reserveUntil` and `numbering.voidOn`.
Set a prefix, first number, padding width and reset period under **Numbering**. Use `{number}` exactly once. For a July reset, use `INV-{fiscalYear}-{number}` and choose July. Other reset tokens include `{year}` and `{month}`. Existing custom scopes stay in the source spec.

| Event | Result |
| --- | --- |
| Create | The counter and record commit together. Read the assigned value from `serial` and the state from `metadata.numberStates.serial`. |
| Failed write | Neither the allocation nor the business record commits. |
| Approval | The reserved number becomes issued and keeps the same value. |
| Cancellation | Send a nonblank `reason` with the status change. Reserved and issued numbers can become void. A void number cannot be reissued. |
| Retention | Any of the three options enables tracking. Archive tracked records. Permanent deletion is blocked. |

A gapless series accounts for every committed number, including voids.
Reservations have no automatic expiry. Ordinary untracked `sequence`
fields keep their previous behavior. Both runtimes support tracking with
PostgreSQL, MySQL, SQLite and a MongoDB replica set or mongos.
Upgrade the framework in older Go document projects before enabling tracking.
See live Go numbering checks.

#### Backfill existing numbers

In **Numbering**, choose **Backfill** for a saved, tracked sequence.
**Project tools → Backfill numbers** lists all eligible fields. The local
`backfill-numbers` command accepts the same field path. Preview reads
the database. Applying a review preserves each number, adds missing tracking
and advances counters only when needed. It never invents a missing number,
closes a historical gap or reuses a void.

1. Stop writers, take a restorable database backup and retain the matching
   source revision. Include the register, counters, records, audit and outbox.
   The editor's file backup covers source files only.
2. Use a trusted checkout with the current generated core and dependencies.
   Upgrade older projects first. In the existing module, keep the field name,
   format, start, width and scope. Open **Numbering**, enable the desired
   options and use **Review changes → Apply changes**. With the CLI, edit
   `fields.serial.numbering` in the spec and run `generate`. For example, add
   `"gapless": true, "reserveUntil": "approved", "voidOn": "cancelled"`
   to the existing numbering object. Regeneration alone never writes records.
3. Supply the project's existing database connection to the CLI or GUI host.
   Use `DATABASE_URL` for SQL and `MONGO_URI` for Node.js MongoDB. Standard
   SQLite projects default to an existing `app.db` in the project. Node.js
   also reads the project's local `.env`. Go enterprise projects require the
   matching `TENANT_ID` and `JWT_AUDIENCE`. Run as the authorized database
   operator. Never paste credentials into the browser or enter a connection
   string as the operator ID.
4. Select **Backfill numbers**, choose the field, then **Preview backfill**.
   Verify the database, IDs, original numbers, proposed states and proposed
   counter changes. The scope includes archived records. Review the state
   mapping against history before committing, especially for records that
   returned to their initial status. Enter the operator ID, confirm the
   backup and pause, then select **Apply backfill**. The ID labels the audit.
   The local session and database permissions control access.
5. Preview again to check that all records are unchanged. If the response
   was lost, **Check status** retrieves the last attempt in the same private
   project session. Reloading the tab also checks it. If the host restarted,
   open a new session and preview the database before taking further action.

For a terminal preview, use the command for the project's runtime. Add
`--json` for a machine-readable plan with `rows`, `issues`, `counters` and
`approval`. Protect this output as it contains record identifiers and numbers.

```sh
kimepop backfill-numbers ticket.serial
kimepop-go backfill-numbers ticket.serial
```

When the check is clear, use the exact digest printed by the preview. For
example, for a Node.js project with the reviewed digest in `REVIEWED_DIGEST`
and the authorized operator ID in `OPERATOR_ID`, run

```sh
export KIMEPOP_MIGRATION_ACTOR="$OPERATOR_ID"
kimepop backfill-numbers ticket.serial --approve "$REVIEWED_DIGEST"
```

Go uses the same switches with `kimepop-go`. For a Go service with versioned
migrations, run `kimepop-go migrate diff` and `kimepop-go migrate create tracking`
for the plain-to-tracked change. After backfilling each affected field, run
`kimepop-go migrate apply` and `kimepop-go migrate verify` before restarting.
The migration planner accepts the identical plain sequence with tracking
added. Changing an existing series definition requires a separate migration.

| Existing record | Proposed outcome |
| --- | --- |
| Valid tracked state and matching register | Skip without rewriting history |
| Configured void status | Permanently void, with the migration recorded as the reason |
| Configured issue status, or no reservation rule | Issued |
| Initial status with a reservation rule | Reserved |
| Ambiguous status or an archive that hides the required status | Block the whole field for review |

Conflicting owners, duplicate or malformed values, missing numbers, inconsistent
tracking and gaps in a gapless series also block approval. Check source records
and history, reconcile the conflict and preview again. The interactive operation
is limited to 10,000 records per module to bound the transaction. Use a reviewed
offline migration for larger datasets or cases that need individual decisions.
Time-based series use the original UTC creation date and configured scope.
Node.js can inspect counters for patterns present in the records. An entirely
deleted historical series needs independent reconciliation against backups.

Approval rechecks the data in the write transaction. A changed review needs
a fresh preview. Each changed record gets a new revision and an actor-stamped
entry in the Go audit or Node.js number register. On failure, the transaction
rolls back. For recovery after a committed migration, restore the complete
snapshot into an isolated database with matching source, reconcile any later
writes and verify before switching traffic. Never roll back a counter alone.

#### Objects and arrays

Select **object** and open **Properties** for a closed, typed shape. Check
**Array** for a list. Use the path above Properties to return to a parent.
Use **json** for flexible content. These two commands define the same fields
inside their respective project directories.

```sh
kimepop-go add-module shipment --fields 'lines:object(sku:string!,tags:string[],details:object(count:integer!,size:enum(S,M))!)[]!'
kimepop add-module shipment --fields 'lines:object(sku:string!,tags:string[],details:object(count:integer!,size:enum(S,M))!)[]!'
```

`!` marks a required field. `[]` marks an array. An example request body follows.

```json
{"lines":[{"sku":"A1","tags":["blue"],"details":{"count":2,"size":"M"}}]}
```

The editor supports eight object levels and up to 64 fields per nested object.
Each module can contain 256 fields in total, including nested fields, and
8,192 characters of field declarations. Some types
are restricted to the top level, a single value or particular storage profiles.
Configure storage, key management and authorization for files and protected
values before using them. Review the source spec for advanced validation,
indexes, permissions, custom sequence formats and lifecycle policies.

## Edit a trusted project

On macOS with the Node host, use **Open project** and **Choose folder**.
Select the generated service folder in the system dialog. The browser cannot
supply a path. **Return to draft** opens the original design when it is still
available. Otherwise choose **Project directory** or use the project switcher.

Alternatively, run one command in the generated project's root and open the private link
printed by the CLI. Keep this link private. The Node.js host is required for
existing-project sessions. Go projects also need the Go CLI.

```sh
kimepop gui --project . --port 0
kimepop-go gui --project . --port 0
```

From the generator checkout, use
`npm run gui -- --project /absolute/path/to/service --port 0`.

The host pins a single local directory. Open only trusted code. As with
the CLI, a generator may execute the project's JavaScript configuration.
The editor reads generated Go JSON and static Node.js `module.exports` JSON
specs. Keep dynamic or YAML specs, custom workflows, deep module hierarchies
and projects with symlinks in the CLI. Staging omits dependencies, environment
files, version control metadata and local data files. Configuration that needs
those files may require the CLI.

Edit fields, statuses and modules, then select **Review changes**. Project
tools also support regeneration, doctor, upgrade and compatible IAM presets.
The host stages a copy, runs the generator and lists file additions, updates
and removals. **Apply changes** rechecks the source revision and backs up
affected files in `.kimepop/.gui-backups/<review-id>/`. Removing a module also
removes its authored files. Renaming a field creates a new spec key. Review
custom metadata and plan any data backfill separately. Existing module names,
project identity, runtime and database are fixed in a project session.

To leave the original untouched, select [**Publish a separate copy**](PLATFORM-OWNERSHIP.md#publish-a-separate-copy) in the review and choose a private parent folder. After a lost response use **Check status** for that review before making another change.

To recover, stop editing, preserve any subsequent edits separately, inspect
`added.json` in the backup and remove only unchanged files added by that
review. Restore the other backed-up files to the same paths under the project
root, then inspect the diff and run the project tests. Only the separate **Apply backfill** action writes number tracking to the database.
Use **Console** for guided migrations, issuer administration and signed local release checks. External deployment needs a separately authorized runner.
