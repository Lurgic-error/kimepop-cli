#!/usr/bin/env node
const { Command } = require("commander");

const { version } = require("../package.json");
const { UserError } = require("../utils/project");
const { SpecError } = require("../utils/spec");
const { red, dim } = require("../utils/report");

const createProject = require("../commands/createProject");
const addModule = require("../commands/addModule");
const addSubModule = require("../commands/addSubModule");
const addIam = require("../commands/addIam");
const generateCommand = require("../commands/generateCommand");
const doctor = require("../commands/doctor");
const upgrade = require("../commands/upgrade");

/**
 * Wraps an async action so a failure prints one clean line and sets a
 * non-zero exit code. Without this, Commander leaves rejected promises
 * unhandled and the process exits 0 on error — invisible to CI.
 */
function run(action) {
  return async (...args) => {
    try {
      await action(...args);
    } catch (error) {
      if (!error?.silent) {
        const expected = error instanceof UserError || error instanceof SpecError;
        console.error(`\n${red("Error")}  ${error.message}`);
        if (!expected && process.env.KIMEPOP_DEBUG) {
          console.error(dim(error.stack));
        } else if (!expected) {
          console.error(dim("Set KIMEPOP_DEBUG=1 for a stack trace."));
        }
        console.error("");
      }
      process.exitCode = 1;
    }
  };
}

const program = new Command();

program
  .name("kimepop")
  .description(
    "Scaffold clean, modular, enterprise Node.js APIs from a single module spec."
  )
  .version(version);

// Internal stdin worker. build-design owns service placement and IAM.
program.command("build-service", { hidden: true })
  .action(run(require("../commands/buildService")));

program.command("preview-index", { hidden: true })
  .action(run(require("../gui/index-preview").worker));

program.command("build-admin <design> <directory>")
  .description("Generate a standalone administration app for a Go or Node.js service")
  .option("--profile <file>", "Choose registers, fields and administration actions")
  .action(run((design, directory, options) => require("../commands/adminApp").generateAdmin(design, directory, options.profile)));

program.command("build-design <design>")
  .description("Build a saved project or multi-service design into a new ZIP")
  .option("-o, --output <file>","destination ZIP filename")
  .action(run(require("../gui/server").workspace));

const localTools = {
  serve: "Run this trusted Node.js service with its configured database and authentication",
  dev: "Watch src and restart the local development service on JavaScript changes",
  test: "Run the generated service's local Jest suite and service link tests",
};
for (const [name, description] of Object.entries(localTools)) {
  program.command(name)
    .description(description)
    .option("--dry-run", "show the fixed Node commands without starting them")
    .action(run(options => require("../commands/localTools")(name, options)));
}

const inspect = (...args) => require("../commands/inspect")(...args);
program.command("inspect")
  .description("Show the project, database, IAM and modules from static Node.js specs")
  .action(run(() => inspect("inspect")));
program.command("validate")
  .description("Validate static specs, references, parents and route mounts without writing")
  .option("--json", "print JSON (default)")
  .action(run(() => inspect("validate")));
program.command("graph")
  .description("List modules and their field relationships as JSON")
  .option("--dot", "print a Graphviz DOT diagram")
  .action(run(options => inspect("graph", options)));
program.command("routes")
  .description("List generated module routes, actions and permissions from static specs")
  .action(run(() => inspect("routes")));
const permissions = program.command("permissions")
  .description("Inspect static route grants without querying live roles or records");
// Defer duplicate option errors so Commander never prints a fact payload.
// A null marker would become an empty string for required option values.
const duplicate = Symbol("duplicate");
const once = (value, previous) => previous === undefined ? value : duplicate;
function distinctOptions(options) {
  if (Object.values(options).includes(duplicate)) throw new UserError("Supply each option only once.");
  return options;
}
permissions.command("matrix")
  .description("Print declared module routes and seed role grants, one row per route and role")
  .action(run(() => inspect("permissions", "matrix")));
permissions.command("explain")
  .description("Check synthetic route grants and declared record scope offline. Stored roles and workflow guards are excluded.")
  .requiredOption("--actor <name>", "seed role name or synthetic actor", once)
  .requiredOption("--module <module>", "module key including any parent", once)
  .requiredOption("--action <action>", "action listed by kimepop routes", once)
  .option("--grants <list>", "comma-separated synthetic grants in place of the seed role", once)
  .option("--claims <json>", "synthetic actor facts, including principalType for assigned records", once)
  .option("--record <json>", "synthetic record with createdBy.userId and the module ID", once)
  .action(run(options => inspect("permissions", "explain", distinctOptions(options))));
require("../commands/marketplace")(program,run);
program.command("handbook <term>")
  .description("Search bundled Go and Node.js documentation offline")
  .allowExcessArguments(false)
  .action(run(term => console.log(JSON.stringify(require("../commands/handbook")(term), null, 2))));
program.command("extension")
  .description("Discover signed Node.js extension bundles")
  .command("search <directory> [term]")
  .description("Verify a local catalogue and find compatible versions")
  .allowExcessArguments(false)
  .action(run((directory,term) => console.log(JSON.stringify(require("../gui/operation-node-extensions").search(directory,term), null, 2))));
program.command("docs")
  .description("Export this service's OpenAPI and declared route permissions to docs/_generated")
  .option("--dry-run", "check the source and preview files without running dependencies or writing", once)
  .addHelpText("after", "\nRun in a trusted generated service with local dependencies. See docs/NODE-DOCS.md in the Kimepop package.")
  .action(run(options => require("../commands/docs")(distinctOptions(options))));
program.command("api-diff <baseline.json>")
  .description("Compare a local OpenAPI 3 baseline with this trusted service without exporting files")
  .addHelpText("after", "\nRemoved and changed entries require compatibility review and exit with status 1. See docs/NODE-DOCS.md.")
  .action(run(file => require("../commands/apiDiff")(file)));
program.command("spec-diff <module> <baseline.json>")
  .description("Compare a saved module with a project-local JSON baseline without running project code")
  .allowExcessArguments(false)
  .addHelpText("after", "\nUse a project-relative file up to 1 MiB. Review changes reported with exit status 1. See docs/NODE-SPEC-DIFF.md.")
  .action(run((module, file) => require("../commands/specDiff")(module, file)));
const privacy = program.command("privacy")
  .description("Review field classifications and create synthetic examples without reading records");
privacy.command("inventory")
  .description("Print a JSON inventory of static field declarations, including nested properties")
  .allowExcessArguments(false)
  .action(run(() => require("../commands/privacy").run("inventory")));
for (const parent of [privacy, program]) {
  parent.command("fixtures <module>")
    .description("Print synthetic samples for an existing business module without writing records")
    .allowExcessArguments(false)
    .option("--count <N>", "1 to 10,000 samples, up to 100,000 fields in total (default 1)", once)
    .addHelpText("after", "\nSamples can omit fields and are for local testing only. See docs/NODE-PRIVACY.md.")
    .action(run((module, options) => require("../commands/privacy").run("fixtures", module, distinctOptions(options))));
}
const contract = program.command("contract")
  .description("Compile public OpenAPI or AsyncAPI documents with the local Go CLI");
for (const [syntax, kind, description] of [
  ["generate <file> <new-zip>", "generate", "Create a new ZIP of typed Go contracts in the service root"],
  ["merge <left> <right>", "merge", "Print the merged OpenAPI document"],
  ["diff <previous> <candidate>", "diff", "Check compatibility of paths or channels"],
]) {
  contract.command(syntax)
    .description(description)
    .allowExcessArguments(false)
    .action(run((...args) => require("../commands/contractFiles")(kind, args.at(-1).args)));
}
const workflow = program.command("workflow")
  .description("Inspect or edit declared transitions without changing records");
for (const [syntax, kind, description] of [
  ["validate <plan>", "validate", "Check a standalone approval plan with the local Go CLI"],
  ["simulate <plan> <facts>", "simulate", "Print selected approval groups for example facts"],
  ["export-bpmn <plan>", "export", "Print a sequential approval plan as BPMN"],
  ["import-bpmn <file>", "import", "Print an approval plan from Kimepop BPMN"],
  ["design <new-file>", "editor", "Save the offline editor to a new HTML file in the service root"],
]) {
  workflow.command(syntax)
    .description(description)
    .allowExcessArguments(false)
    .action(run((...args) => require("../commands/workflowFiles")(kind, args.at(-1).args)));
}
workflow.command("show <module>")
  .description("Print statuses, transitions and managed states")
  .allowExcessArguments(false)
  .option("--managed", "include action ownership and the editable workflow policy", once)
  .action(run((module, options) => distinctOptions(options).managed
    ? require("../commands/workflowSet").describe(module)
    : inspect("workflow", module)));
workflow.command("check <module> <from> <to>")
  .description("Check a graph transition only. Runtime authorization and guards still apply.")
  .allowExcessArguments(false)
  .option("--managed", "show the declared guard and owning actions for this transition", once)
  .action(run((module, from, to, options) => distinctOptions(options).managed
    ? require("../commands/workflowSet").describe(module, from, to)
    : inspect("workflow", module, from, to)));
workflow.command("set <module> <graph>")
  .description("Narrow a plain graph or review and apply a managed workflow document.")
  .allowExcessArguments(false)
  .option("--managed", "use a document from workflow show --managed", once)
  .option("--dry-run", "review the resulting transitions without writing", once)
  .option("--approve <digest>", "apply this managed workflow review only", once)
  .action(run((module, graph, options) => require("../commands/workflowSet")(module, graph, distinctOptions(options))));

program.command("references <operation> <module>")
  .description("Plan, check status or apply SQLite foreign keys for saved Node.js references")
  .option("--approve <digest>", "approve the reviewed plan with KIMEPOP_MIGRATION_ACTOR set")
  .action(run((...args) => require("../commands/references")(...args)));

program.command("indexes <operation> <module>")
  .description("Inspect document indexes with plan or status. Use apply --approve DIGEST after review.")
  .option("--approve <digest>", "approve this exact index plan with KIMEPOP_MIGRATION_ACTOR set")
  .option("--json", "print the index review as JSON")
  .action(run((...args) => require("../commands/indexes")(...args)));

function localHistory(input, destination) {
  try {
    const history = require("../gui/source-history")(process.cwd());
    const result = destination === undefined ? history.read(input) : history.recover(input.id, destination);
    console.log(JSON.stringify(result));
  } catch (error) {
    if (error instanceof UserError) throw error;
    throw new UserError("Check the original project folder, private console storage and recovery destination.");
  }
}
program.command("source-history")
  .description("Inspect the local GUI save history of this service or workspace folder")
  .option("--before <save-id>", "list older saves", once)
  .option("--id <save-id>", "compare a reviewed save with current files", once)
  .action(run(options => localHistory(distinctOptions(options))));
program.command("recover-source <save-id> <new-directory>")
  .description("Recover an interrupted GUI save in a new private folder outside the project")
  .action(run((id, destination) => localHistory({ id }, destination)));
program.command("tenant-operation <operation> [id]")
  .description("Review a Go enterprise or isolated Node.js transfer, apply with confirmation or check status ID")
  .action(run((operation, id) => require("../commands/tenantOperation")(operation, id)));
program.command("workspace-status")
  .description("Compare services.json with the local workspace and show module ownership changes")
  .option("--contracts", "verify both service copies and list the saved architecture links", once)
  .option("--implementations", "compare linked source files with the versions recorded in the project", once)
  .option("--json", "print a machine-readable service inventory", once)
  .action(run(options => require("../commands/workspaceStatus")(distinctOptions(options))));

program.command("backup")
  .description("Save a managed SQLite, PostgreSQL, MySQL or MongoDB snapshot to a new KIMEPOP_BACKUP_PATH and report SHA-256")
  .option("--dry-run", "Check the source revisions and backup destination without creating a snapshot", once)
  .action(run(options => require("../commands/backup")(undefined, undefined, distinctOptions(options))));
program.command("restore <new-file-or-database> <trusted-sha256>")
  .description("Verify KIMEPOP_BACKUP_PATH and restore a new SQLite file or separate database without switching connections")
  .option("--dry-run", "Check the archive, revision history and target without publishing a copy")
  .action(run((target, digest, options) => require("../commands/backup")(target, digest, options)));

program.command("migrate <action> [name]")
  .description("Manage schema revisions with diff, check, create NAME, plan, status, apply, verify, rollback-plan, rollback-check or rollback. Inspect receipts or preview prune-receipts.")
  .option("--preview", "preview expired receipts for prune-receipts without deleting them")
  .option("--approve <digest>", "remove exactly the expired receipts in the prune-receipts preview")
  .option("--json", "report the source-only diff with ownership and dependency details")
  .option("--dry-run", "preview migration files or actions without writes")
  .action(run(require("../commands/migrate")));

program.command("migrate-fields <module>")
  .description("Preview field constraints and backfill missing defaults or reviewed corrections")
  .option("--recalculate", "review only stored formula results and formula versions")
  .option("--csv-template", "export eligible record IDs and blank correction cells to stdout")
  .option("--csv <file>", "preview a completed versioned CSV template or - for stdin")
  .option("--values <file>", "JSON array of corrections, fills, {field,match,value} replacements or {field,transform:\"trim\"} rules, or - for stdin")
  .option("--approve <digest>", "apply this preview with KIMEPOP_MIGRATION_ACTOR set")
  .option("--json", "print a machine-readable review")
  .option("--dry-run", "preview without writing (default)")
  .action(run(require("../commands/migrateFields")));

program.command("backfill-numbers <module.field>")
  .description("Preview existing sequence numbers. Apply only a reviewed digest with KIMEPOP_MIGRATION_ACTOR set.")
  .option("--approve <digest>", "apply this exact preview")
  .option("--json", "print the review as JSON")
  .option("--dry-run", "preview without writing (default)")
  .action(run(require("../commands/backfillNumbers")));

program.command("field-types")
  .description("List available field types and declaration examples")
  .action(() => process.stdout.write(require("../commands/fieldTypes")()));

const withCommon = (cmd) =>
  cmd
    .option("--dry-run", "show what would be written without writing it")
    .option("--force", "overwrite authored files as well as generated ones");

const documentFlag = (_, previous) => once(true, previous);
const withSpecOptions = (cmd) =>
  withCommon(cmd)
    .option("--module-options <json>", "workflow, endpoints, permissions, indexes and formulas")
    .option("--field-options <json>", "validation and storage settings by field path")
    .option("--files", "attach private files to individual records", documentFlag)
    .option("--export <fields>", "CSV export columns in order, separated by commas", once)
    .option("--publication", "publish drafts, lock ordinary edits and unpublish to draft", documentFlag)
    .option("--unarchive", "add an unarchive alias with the Restore permission", documentFlag)
    .option(
      "-f, --fields <spec>",
      'domain fields, e.g. "name:string!,category:enum(ICT,Furniture)!,acquiredOn:date"'
    )
    .option("-d, --domain <domain>", "business domain, used for event names")
    .option("-s, --statuses <list>", "comma-separated status lifecycle")
    .option("--singular <word>", "override the derived singular form")
    .option("--plural <word>", "override the derived plural form");

withCommon(
  program
    .command("create-project <name>")
    .alias("new")
    .option("--db <engine>", "mongodb (default), postgres, mysql or sqlite")
    .description("Create a runnable project: config, database, auth, docs, module registry")
).action(run(createProject));

withSpecOptions(
  program
    .command("add-module <moduleName>")
    .alias("m")
    .description("Add a module and generate every layer from its spec")
    .option("--junction <left,right>", "Link two local modules with immutable references and a unique pair index", once)
).action(run(addModule));

withSpecOptions(
  program
    .command("add-sub-module <moduleName> <subModuleName>")
    .description("Add a sub-module inside an existing module (§4.2)")
).action(run(addSubModule));

withCommon(
  program
    .command("add-iam")
    .description("Install users, roles, sessions and the auth flow (§15)")
).action(run(addIam));

program.command("seed-iam")
  .description("Bootstrap an empty IAM database. Set IAM_ADMIN_EMAIL and provide a password on standard input")
  .action(run(async () => {
    if(process.stdin.isTTY)throw new (require("../utils/project").UserError)("Pipe the private administrator password on standard input.");
    try { await require("../gui/iam-bootstrap")(); }
    catch { throw new (require("../utils/project").UserError)("Could not seed IAM. Check the empty database, JWT policy, IAM_ADMIN_EMAIL and password."); }
    console.log("Initial IAM administrator created.");
  }));

program.command("upgrade-iam")
  .description("Upgrade unmodified Node IAM sources for session policy, MFA and passkeys")
  .option("--dry-run", "preview files without writing them")
  .action(run(require("../commands/upgradeIam").upgradeIam));

withCommon(
  program
    .command("generate [moduleName]")
    .alias("g")
    .description("Re-apply module specs — all modules when no name is given")
).action(run(generateCommand));

program
  .command("doctor")
  .description("Run the enterprise acceptance checklist (§23) against this project")
  .option("--strict", "exit 1 on unfinished authored work too")
  .option("--no-exit-code", "always exit 0, even when checks fail")
  .action(run(doctor));

program
  .command("upgrade")
  .description("Bring this project to the installed kimepop version: refresh core, regenerate, patch authored files")
  .option("--dry-run", "show what would change without writing anything")
  .option("--allow-dirty", "run on a working tree with uncommitted changes")
  .action(run(upgrade));

program
  .command("oidc-profile")
  .description("Provision a private OpenID Connect profile for this Go enterprise or Node.js consumer")
  .option("--template", "print the required input fields without credentials")
  .option("--install", "create a new private profile from JSON on standard input")
  .option("--check", "validate this service’s installed profile without contacting the provider")
  .action(run(options => require("../commands/oidcProfile")(options)));

program
  .command("gui")
  .description("Start the local Go and Node.js project builder")
  .option("--project <path>", "edit one trusted local project with review and backups")
  .option("--port <number>", "loopback port (0 picks an available port)", "4317")
  .action(run(options => require("../gui/server").launch(options)));

// Reject extra arguments before Commander can include a private value in
// diagnostic output. Profile installation reads only from standard input.
if (process.argv[2] === "tenant-operation" && !(
  (process.argv.length === 4 && ["review", "apply", "--help", "-h"].includes(process.argv[3])) ||
  (process.argv.length === 5 && process.argv[3] === "status" && /^[0-9a-f-]{36}$/.test(process.argv[4]))
)) {
  console.error("Use tenant-operation review, apply or status ID.");
  process.exitCode = 1;
} else if (
  process.argv[2] === "oidc-profile" &&
  (process.argv.length !== 4 || !["--template", "--install", "--check", "--help", "-h"].includes(process.argv[3]))
) {
  console.error("Choose one of --template, --install or --check. Pipe private JSON to --install on standard input.");
  process.exitCode = 1;
} else if (
  Object.hasOwn(localTools, process.argv[2]) &&
  (process.argv.length > 4 || (process.argv.length === 4 && !["--dry-run", "--help", "-h"].includes(process.argv[3])))
) {
  console.error("Usage: kimepop " + process.argv[2] + " [--dry-run]");
  process.exitCode = 1;
} else {
  program.parse(process.argv);
}
