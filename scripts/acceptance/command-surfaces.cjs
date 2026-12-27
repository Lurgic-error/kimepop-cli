// Every entry records one user task and one browser journey. Keep the Go option
// index unique by purpose. Node options are scoped to their actual owner.
const rows = [];
const split = (list) => (list ? list.split(",") : []);
const switches = (names) => (names ? names.split(" ").map((name) => "--" + name) : []);
function task(location, go, node, sources, boundary, goFlags = "", options = {}) {
  const [view, host, test] = sources.split(" ");
  const nodeOptions = Object.entries(options).flatMap(([command, names]) =>
    switches(names).map((flag) => [command, flag].filter(Boolean).join(" ")),
  );
  rows.push({
    location,
    go: split(go),
    node: split(node),
    view,
    host,
    test,
    boundary,
    goOptions: switches(goFlags),
    nodeOptions,
  });
}
const moduleOptions =
  "dry-run force module-options field-options files export publication unarchive fields domain statuses singular plural";
task(
  "Guide → CLI reference and downloads",
  "version,completion,spec-schema,field-types,help",
  "field-types",
  "workbench cli-reference cli-reference",
  "Read local tool versions and save the runtime’s reference files. Go includes Bash, Zsh, Fish and the module schema. Help is contextual in the console.",
  "help version",
  { "": "version" },
);
task(
  "Open project → Trusted folder",
  "gui",
  "gui",
  "app server gui",
  "Choose the listener and initial trusted root when launching the GUI. The embedded Go designer has a smaller toolset. Process startup and Go dependency download policy stay with the operator.",
  "port project designer offline",
  { gui: "project port" },
);
task(
  "Open project → Initialize Go folder…",
  "init",
  "",
  "go-tools go-init go-tools",
  "Choose an empty local directory with the native picker. Review the exact files, confirm, then open the initialized project. The host never replaces existing files.",
);
task(
  "New project → Project settings",
  "new,create-project",
  "create-project,new",
  "app generate first-project",
  "Choose runtime and database before generation. Start from a new folder or open existing source for review. Enterprise Go projects require a supported relational profile.",
  "db database enterprise interactive",
  { "create-project": "db dry-run force" },
);
task(
  "Modules → Create module or submodule",
  "add-module,m,add-sub-module",
  "add-module,m,add-sub-module",
  "app project junction-designer",
  "Select the owner and parent, then configure fields, policies, endpoints and document features. A junction connects two local modules. Review changes before saving.",
  "junction module-options field-options fields domain statuses singular plural files export publication unarchive",
  { "add-module": moduleOptions + " junction", "add-sub-module": moduleOptions },
);
task(
  "Identity & access → Install IAM",
  "add-iam",
  "add-iam",
  "console project admin-placement",
  "Choose an installed module, independent service or external provider where available. Existing IAM edits require a review.",
  "",
  { "add-iam": "dry-run force" },
);
task(
  "Identity & access → First administrator",
  "seed",
  "seed-iam",
  "admin iam-bootstrap admin",
  "Use the empty-store bootstrap for the selected service. Never put initial passwords in a design, URL or reusable command.",
);
task(
  "Users & authentication → Set up OpenID Connect",
  "oidc-profile",
  "oidc-profile",
  "oidc-access oidc-provision oidc-provision",
  "Download a blank template, inspect or install a host-staged profile, then separately review the permissions in Environment. Private input stays on the host.",
  "template install check",
  { "oidc-profile": "template install check" },
);
task(
  "Identity & access → API keys",
  "api-key,api-key issue,api-key list,api-key revoke",
  "",
  "api-key-operator api-key-operator api-key-operator",
  "Review a direct Go service’s private registry. Confirm the permissions, signature mode and expiry. Apply the reviewed registry to the running service separately.",
  "ttl signed permissions",
);
task(
  "Design → Generate project",
  "build-design",
  "build-design",
  "archive-job server archive-progress",
  "Generate from the reviewed design and download the new ZIP. The browser chooses the destination.",
  "output",
  { "build-design": "output" },
);
task(
  "Modules → Regenerate",
  "generate,g",
  "generate,g",
  "app module-regeneration module-regeneration",
  "Regenerate one module or review the service as a whole. The GUI protects authored hooks. It does not silently apply a CLI overwrite.",
  "force dry-run",
  { generate: "dry-run force" },
);
task(
  "Project tools → Upgrade framework",
  "upgrade",
  "upgrade,upgrade-iam",
  "app project upgrade-framework",
  "Inspect staged changes. Go maintenance → Upgrade report previews the proposed state. Node.js has a separate IAM review. Preserve authored files and local edits before updating.",
  "allow-dirty report",
  { upgrade: "allow-dirty dry-run", "upgrade-iam": "dry-run" },
);
task(
  "Project tools → Format or update specifications",
  "fmt,spec-migrate",
  "",
  "app project specification-review",
  "Inspect a staged version or formatting change before saving it to the Go service.",
);
task(
  "Project tools → Import Node.js",
  "import-node",
  "",
  "app node-import node-import",
  "Review a copy in the target Go project. The source Node.js service remains separate.",
);
task(
  "Project tools → Saved changes",
  "source-history,recover-source",
  "source-history,recover-source",
  "source-history source-history source-recovery-copy",
  "Browse older saves, inspect one save ID and recover into a fresh directory. Preserve the original folder.",
  "id before",
  { "source-history": "before id" },
);
task(
  "Workspace → Go manifest",
  "workspace,workspace sync,workspace up,workspace build,workspace verify",
  "",
  "go-workspace go-workspace go-workspace",
  "Use host-owned manifest and environment files for trusted Go services. Review ownership moves, renames and the selected services before launch.",
  "rename move services env-dir",
);
task(
  "Architecture → Project catalogue",
  "workspace-status",
  "workspace-status",
  "project-catalogue service-workspace implementation-map",
  "Compare owners, contract revisions and verified source links. A proposed link does not count as a confirmed dependency.",
  "implementations contracts",
  { "workspace-status": "json implementations contracts" },
);
task(
  "Project tools → Source inspection",
  "inspect,plan,diff,validate",
  "inspect,validate",
  "inspector source-inspector source-inspector",
  "Review saved modules, validation and staged differences in the selected service. Command output is rendered as structured detail.",
  "json",
  { validate: "json" },
);
task(
  "Schema → Dependencies",
  "graph",
  "graph",
  "source-graph source-graph source-graph",
  "Inspect the saved relationship graph and export Graphviz DOT. The draft view may contain newer edits.",
  "dot",
  { graph: "dot" },
);
task(
  "Inspector → Specification comparison",
  "spec-diff",
  "spec-diff",
  "inspector module-compare module-compare",
  "Choose the saved module and compare a baseline file. The comparison makes no source changes.",
);
task(
  "Identity & access → Permissions",
  "permissions,permissions matrix,permissions explain",
  "permissions,permissions matrix,permissions explain",
  "permission-example permission-example permission-examples",
  "Inspect the role matrix or explain a request using synthetic claims, grants and record values. A preview grants no runtime access.",
  "actor module action grants claims record",
  { "permissions explain": "actor module action grants claims record" },
);
task(
  "Workflows → Policy and transitions",
  "workflow,workflow show,workflow check,workflow set",
  "workflow,workflow show,workflow check,workflow set",
  "workflow-editor project workflow-policy",
  "Inspect saved rules, check a transition and review a managed change before saving. Keep action-owned transitions in their policy.",
  "managed",
  { "workflow show": "managed", "workflow check": "managed", "workflow set": "managed dry-run approve" },
);
task(
  "Workflows → Workflow files",
  "workflow design,workflow validate,workflow simulate,workflow import-bpmn,workflow export-bpmn",
  "workflow design,workflow validate,workflow simulate,workflow import-bpmn,workflow export-bpmn",
  "contract-tools workflow-files workflow-files",
  "Open the visual editor, validate files, run synthetic facts and exchange the supported BPMN subset.",
);
task(
  "Privacy → Inventory and fixtures",
  "privacy,privacy inventory,privacy fixtures,fixtures",
  "privacy,privacy inventory,privacy fixtures,fixtures",
  "privacy privacy-inventory privacy-inventory",
  "Check saved fields and generate bounded synthetic records. A download never inserts records.",
  "count",
  { "privacy fixtures": "count", fixtures: "count" },
);
task(
  "Privacy → Review private file",
  "privacy release,privacy anonymize,privacy pseudonymize",
  "",
  "privacy privacy-inventory privacy-input",
  "The Go operator reads authorized local input, checks grouping rules and produces a controlled result. Keep private input out of drafts.",
  "input subject group minimum",
);

task(
  "Migrations & backfills → Offline rollback plan",
  "migrate rollback-plan",
  "migrate rollback-plan",
  "migrations migrations offline-rollback",
  "Inspect the saved revision without a database connection. Use the live rollback check to verify eligibility before any write.",
);
task(
  "Migrations & backfills → Review schema",
  "migrate,migrate diff,migrate create,migrate plan,migrate check,migrate apply,migrate status,migrate verify,migrate rollback-check,migrate rollback",
  "migrate,migrate diff,migrate create,migrate plan,migrate check,migrate apply,migrate status,migrate verify,migrate rollback-check,migrate rollback",
  "migrations migrations migrations",
  "Compare saved source, prepare a revision and check the live database before applying or reversing changes. Rollback checks distinguish reversible steps from a required restore.",
  "preview approve",
  { migrate: "dry-run preview approve json" },
);
task(
  "Migrations & backfills → Receipt maintenance",
  "migrate receipts,migrate prune-receipts",
  "migrate receipts,migrate prune-receipts",
  "migrations migrations receipt-maintenance",
  "Both CLIs use migrate for receipts and prune-receipts. Review eligibility before pruning. Node.js implements these as positional actions of migrate.",
);
task(
  "Migrations & backfills → Inspect database",
  "migrate inspect,migrate maintain,migrate repair,migrate backfill",
  "",
  "database-care database-care database-care",
  "For supported Go connections, inspect health and review eligible maintenance, broken links and missing values. Read-only sessions receive no approval token.",
);
task(
  "Migrations & backfills → Review fields",
  "migrate-fields,backfill-numbers",
  "migrate-fields,backfill-numbers",
  "migrations migrations field-csv",
  "Review field corrections, default fills, stored formulas and numbering against a versioned snapshot. Apply only the approved changes.",
  "csv-template csv values recalculate",
  {
    "migrate-fields": "recalculate csv-template csv values approve json dry-run",
    "backfill-numbers": "approve json dry-run",
  },
);
task(
  "Database → Indexes",
  "indexes,indexes plan,indexes status,indexes apply",
  "indexes,indexes plan,indexes status,indexes apply",
  "domain indexes indexes",
  "Plan, inspect and approve managed indexes for supported adapters. Go relational changes follow the schema revision path.",
  "",
  { indexes: "approve json" },
);
task(
  "Database → References",
  "",
  "references,references plan,references status,references apply",
  "domain database sqlite-references",
  "Review, inspect and apply SQLite foreign keys for saved Node.js references.",
  "",
  { references: "approve" },
);
task(
  "Backups & restore",
  "backup,migrate backup,restore",
  "backup,restore",
  "data operation-backups backup-recovery",
  "Check the trusted digest and choose an unused target. Restoring creates a separate copy without switching the selected connection.",
  "",
  { backup: "dry-run", restore: "dry-run" },
);
task(
  "Tenants → Data transfer",
  "tenant-operation,tenant-operation review,tenant-operation apply,tenant-operation status,migrate tenant-provision,migrate tenant-export,migrate tenant-import",
  "tenant-operation,tenant-operation review,tenant-operation apply,tenant-operation status",
  "tenant-transfer tenant-storage enterprise-tenant-operations",
  "Use a protected enterprise or isolated transfer profile. Review the target, confirm the operation and recover its status by ID. Provisioning, export and import depend on the runtime.",
);
task(
  "Audit → File archive",
  "archive,archive put,archive verify",
  "",
  "archive-operator archive-operator archive-operator",
  "Use a direct Go service and private retention destination. Confirm a local file and checksum before delivery or verification.",
);
task(
  "API explorer → Routes",
  "routes",
  "routes",
  "inspector source-inspector inspector-api",
  "Inspect declared routes. Target a running service to send a real request with the appropriate access.",
);
task(
  "Project tools → Go maintenance → Refresh documentation",
  "docs",
  "",
  "app go-tools go-tools",
  "Preview the new files. Edited documentation and unclear ownership prevent publication. Review the retained copy to recover the previous files.",
);
task(
  "API explorer → Documentation",
  "",
  "docs",
  "client-export node-docs node-docs-export",
  "Inspect generated documentation and the supported export. A stopped service cannot execute requests.",
  "",
  { docs: "dry-run" },
);
task(
  "API explorer → Compare contract",
  "api-diff",
  "api-diff",
  "api-comparison api-studio api-comparison",
  "Compare saved endpoints with a selected baseline and inspect breaking changes.",
);
task(
  "Contracts → Generate and compare",
  "contract,contract generate,contract merge,contract diff",
  "contract,contract generate,contract merge,contract diff",
  "contract-tools contract-tools contract-tools",
  "Upload contract files, resolve incompatibilities and download reviewed output without overwriting source files.",
);
task(
  "API explorer → Client downloads",
  "sdk,testkit",
  "",
  "client-export client-export client-exports",
  "Export SDK or test helpers from a saved Go service and review the package before using it.",
);
task(
  "Extensions → Installed and available",
  "add,remove,extension,extension install,extension test,extension run,extension docs,extension upgrade,extension disable,extension enable,extension bind",
  "",
  "operations operation-extensions operations-plugins",
  "Inspect the signed bundle, allowed commands, dependencies and bindings. Use extension documentation for the active Go service. Node.js package management is separate.",
);
task(
  "Server → Start or watch",
  "serve,dev",
  "serve,dev",
  "operations operation-runtime operations-reload",
  "Run a trusted local service with reviewed database and identity settings. Check the service after restart.",
  "",
  { serve: "dry-run", dev: "dry-run" },
);
task(
  "Automated tests → Additional checks",
  "test,verify,benchmark,doctor,lint",
  "test,doctor",
  "operations operation-checks console-checks",
  "Run the selected suite or diagnostics. The console shows the actual result. CLI exit-code suppression is shell behavior.",
  "strict no-exit-code",
  { test: "dry-run", doctor: "strict no-exit-code" },
);
task(
  "Releases & deployment → Developer builds",
  "build,package",
  "",
  "operations operation-builds developer-builds",
  "Build the saved Go project or package its source. Developer downloads carry no deployment approval.",
);
task(
  "Releases & deployment → Signed releases",
  "release,release build,release verify,release preflight,release smoke,release post-deploy,release post-rollback",
  "",
  "operations release-checks release-checks",
  "Verify a signed release, check the database and run bounded health checks against its approved target. Preserve signed results separately from deployment approval.",
);
task(
  "Releases & deployment → Delivery",
  "deploy,rollback",
  "",
  "operations operation-release operations-approval",
  "Only a separately approved artifact can be deployed or rolled back. A preview is never authorization.",
);
module.exports = rows;
