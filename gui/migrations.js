// A capability belongs to a single local project session. Neither the database
// URL nor a CLI approval token is returned to the browser.
const { randomUUID } = require("node:crypto");
const execute = require("node:util").promisify(require("node:child_process").execFile);
const care = require("./database-care");
const { parseReport } = require("./migration-report");
const { UserError } = require("../utils/project");

// A recovery hint may mention history even when nothing established a
// conflict. Only explicit compiler diagnoses can classify the result.
const finding = (reason, text) => Object.assign(new UserError(text), { finding: reason });
const incompatible = (reason) => ["history", "drift", "index-drift"].includes(reason);

function supportsReceipts(design) {
  // A connection profile can predate the module catalogue. Leave its
  // connection and backups visible, without offering unscoped maintenance.
  if (!Array.isArray(design?.modules) || !design.modules.every(m =>
    typeof m?.name === "string" && m.name.trim())) return false;
  const driver = design.runtime === "go" ? design.database : design.nodeDatabase;
  return ["sqlite", "postgres", "mysql", "mongodb"].includes(driver) && design.modules.some(m =>
    !m.iam && m.domain !== "iam" && (m.behavior?.idempotencySeconds > 0 ||
      (design.runtime === "go" && Object.values(m.behavior?.customActions || {}).some(a => a?.replaySeconds > 0))));
}

module.exports = function migrations(root, cli, read, env, scope, history, observed = () => {}) {
  const attempts = new Map();
  let lastReview = 0;
  let pending;
  const databaseKey = design => require("./database").localDatabaseKey(root, design, env);
  function checkedScope(attempt) {
    const current = scope(attempt);
    if (current === null) throw new UserError("Stop the local service and jobs before applying a migration.");
    return current;
  }
  async function run(args, values, actor, review = {}) {
    const task = execute(cli[0], [...cli.slice(1), ...args], {
      cwd: root,
      timeout: 125000,
      maxBuffer: 24 << 20,
      env: {
        ...(review.environment || env()),
        KIMEPOP_MIGRATION_ACTOR: actor || "",
        KIMEPOP_REVIEWED_REVISION: review.checksum || "",
        KIMEPOP_REVIEWED_DATA: review.fingerprint || "",
      },
    });
    task.child.stdin.on("error", () => {}).end(typeof values === "string" ? values : values ? JSON.stringify(values) : "");
    try {
      return (await task).stdout.trim();
    } catch (err) {
      if (/maintenance target changed/.test(err.stderr))
        throw Object.assign(new UserError("The selected data changed. Review the current batch."), { reviewRejected:true });
      if (args.includes("--preview") && (care.writable.has(args[1]) || args[1]==="inspect") &&
          /flag provided but not defined|use migrate prune-receipts|unknown option/i.test(err.stderr))
        throw new UserError("Update the Go CLI to review database maintenance.");
      if (args[1] === "prune-receipts") {
        if (/expired receipts changed/i.test(err.stderr))
          throw Object.assign(new UserError("Expired receipts changed. Review the current counts."), { reviewRejected: true });
        if (/flag provided but not defined|unknown option|unknown migration command/i.test(err.stderr))
          throw new UserError("Update the project CLI to a version that supports reviewed receipt cleanup.");
      }
      if (args[1] === "diff" && args[2] === "--json" &&
          /flag provided but not defined: -json|^error: unknown option '--json'\s*$/.test(err.stderr))
        return null; // An older CLI explicitly rejected the structured diff option.
      if (args[0] === "migrate" && /reviewed migration changed before writing/i.test(err.stderr))
        throw Object.assign(changed(), { reviewRejected: true });
      if (args[0] === "migrate-fields" && /blocked or changed since review/i.test(err.stderr))
        throw Object.assign(new UserError(args.includes("--recalculate")
          ? "The records or formula settings changed. Preview again."
          : "The records changed. Preview again."), { reviewRejected: true });
      if (args.includes("--csv") || args.includes("--csv-template")) {
        // Only deterministic pre-write validation can be treated as rejected.
        // Never forward stderr, which may include values or credentials.
        const row = /CSV row (\d{1,4}) (is duplicated, protected or stale|must contain seven valid cells|has an invalid (?:number|integer|boolean|enum|string|text) value)/.exec(err.stderr);
        const reason = row
          ? "CSV row " + row[1] + " " + row[2] + ". Check the file or download a fresh template."
          : /CSV needs at least/.test(err.stderr)
            ? "Enter at least one correction in the value column."
            : /CSV template exceeds/.test(err.stderr)
              ? "Template exceeds 1,000 cells or 256 KiB. Use a reviewed offline migration."
              : /CSV requires unique public/.test(err.stderr)
                ? "Records need unique public IDs and versions before you can use CSV corrections."
                : /CSV (?:must|header|has|contains|input)/.test(err.stderr)
                  ? "Check CSV formatting. Use the original seven columns and UTF-8 encoding."
                  : "";
        if (reason) throw Object.assign(new UserError(reason), { csvRejected: true });
      }
      if (args.includes("--recalculate") && /changed since review/i.test(err.stderr))
        throw Object.assign(new UserError("The records or formula settings changed. Preview again."), { formulaRejected: true });
      if (/migrate-fields .*--recalculate/i.test(err.stderr))
        throw finding("backfill", "Review fields and recalculate saved formulas before this revision. A formula backfill is required.");
      if (/upgrade the formula runtime/i.test(err.stderr))
        throw new UserError("Upgrade the project before recalculating saved formulas.");
      if (/changed since review/i.test(err.stderr))
        throw new UserError("The records changed. Preview again.");
      if (/regenerate/i.test(err.stderr))
        throw new UserError("Regenerate this module before reviewing records.");
      if (/custom migration|standard document/i.test(err.stderr))
        throw new UserError(
          "This module needs a custom migration to preserve dependent or protected fields.",
        );
      if (/contain data/i.test(err.stderr))
        throw new UserError(
          "The added fields or modules contain data. Restore the earlier snapshot to a separate database and reconcile later writes.",
        );
      if (
        /baseline cannot be rolled back|restore the earlier source|reviewed restore|no reversible/i.test(
          err.stderr,
        )
      )
        throw new UserError(
          "This revision needs a snapshot. Restore a separate copy, verify the previous source and reconcile later writes.",
        );
      if (/backfill[- ]numbers/i.test(err.stderr))
        throw finding("numbering",
          "Check the number register and backfill the saved numbers before applying this revision.",
        );
      if (/backfill/i.test(err.stderr))
        throw finding("backfill",
          "Some stored values do not meet the saved constraints. Review fields and complete the backfill before applying a revision.",
        );
      if (/duplicate.*unique|unique.*duplicate/i.test(err.stderr))
        throw finding("duplicates", "Duplicate values block a unique index. Resolve duplicates and preview again.");
      if (/pending (?:revisions?|migrations?) in (?:revision )?order/i.test(err.stderr))
        throw finding("pending-changes", "Apply each pending revision in order using its matching source. Reopen this version and compare again.");
      if (/pending migrations|pending revisions|untracked changes/i.test(err.stderr))
        throw new UserError("Review pending changes against the matching source before continuing.");
      if (/schema drift|catalog drift/i.test(err.stderr))
        throw finding("drift", "Schema drift detected. Compare the database objects with the last applied revision and repair the mismatch before retrying.");
      if (/migration checksum(?:, scope)? or version mismatch|scope mismatch|missing migration source|noncanonical migration|migration profile mismatch|invalid migration chain/i.test(err.stderr))
        throw finding("history",
          "The database history or scope does not match the source. Verify the connection and restore the original revision files.",
        );
      if (/incompatible (?:field|change)|removing a database object/i.test(err.stderr))
        throw finding("source",
          "Incompatible changes need a separate reviewed migration. Check the previous spec and field types.",
        );
      throw new UserError(
        "Check the connection, project dependencies, migration history and record constraints.",
      );
    }
  }
  async function fields(target, values, approve, actor) {
    const template = values.format === "csv-template";
    const csv = values.format === "csv";
    const formulas = values.format === "formulas";
    const args = ["migrate-fields", target, "--json"];
    if (formulas) args.push("--recalculate");
    else if (template) args.push("--csv-template");
    else args.push(csv ? "--csv" : "--values", "-");
    if (approve) args.push("--approve", approve);
    const result = JSON.parse(await run(args, template || formulas ? null : csv ? values.text : values, actor));
    if (result.target !== target || !Array.isArray(result.rows) || !Array.isArray(result.issues) ||
      (template && (typeof result.template !== "string" || result.approval)) ||
      (formulas && result.format !== "formulas") ||
      (csv && result.format !== "csv"))
      throw new UserError("Invalid migration response.");
    return result;
  }
  function project({ revision, target, wholeProject = false }) {
    const current = read();
    if (
      current.revision !== revision ||
      (wholeProject
        ? !current.design.modules.length || (target !== undefined && target !== current.design.name)
        : !current.design.modules.some((m) => m.name === target))
    )
      throw new UserError("The project changed. Reopen it before migrating.");
    return current.design;
  }
  async function preview({ revision, target, values, format, csv }) {
    pending = null;
    const design = project({ revision, target });
    if ((format === "csv-template" || format === "formulas") && values === undefined && csv === undefined) {
      values = { format };
    } else if (format === "csv" && values === undefined && typeof csv === "string" &&
               csv && !csv.includes("\0") && Buffer.byteLength(csv) <= 256 * 1024) {
      values = { format, text: csv };
    } else if (format === undefined && csv === undefined && (values === undefined || Array.isArray(values))) {
      values ??= [];
    } else throw new UserError("Invalid corrections. Choose a single input format.");
    const settings = scope();
    const database = databaseKey(design);
    const { approval, ...plan } = await fields(target, values);
    if (scope() !== settings || read().revision !== revision || database !== databaseKey(design)) throw changed();
    if (approval && !plan.issues.length) {
      plan.id = randomUUID();
      pending = { settings, databaseKey: database, id: plan.id, revision, target, values, approval, kind: "fields" };
    }
    return plan;
  }
  const namedVersion = "(\\d{6}-[a-z][a-z0-9-]{0,63}\\.json) ([a-f0-9]{64})";
  const versionLine = new RegExp("^(applied|pending) " + namedVersion + "(?: [^\\n ]+)?$", "gm");
  const newFile = new RegExp("^migrations/(?:kimepop/)?" + namedVersion + "$");
  const changed = () =>
    new UserError("The project, database or record checks changed. Review the schema again.");

  async function difference(design) {
    const raw = await run(["migrate", "diff", "--json"]);
    if (raw === null) {
      const plain = await run(["migrate", "diff"]);
      return { changes: plain ? plain.split("\n") : [] };
    }
    return parseReport(raw, design);
  }

  // Compare the compiler's actual source and generated plan with the live
  // contract. The browser receives identifiers, never connection strings.
  async function inspect(design, rollback, name, fileOnly = false, comparison) {
    const driver = design.runtime === "go" ? design.database : design.nodeDatabase;
    const storageComparison = !!comparison && driver !== "postgres";
    const values = env(storageComparison);
    const uri = driver === "mongodb" && design.runtime === "node" ? values.MONGO_URI : values.DATABASE_URL;
    const isolated = values.KIMEPOP_TENANT_MODE === "isolated";
    if (comparison && !storageComparison && (isolated || design.enterprise ||
        !/^postgres(?:ql)?:\/\//.test(uri)))
      throw finding("connection", "Select an eligible PostgreSQL connection for this project.");
    if (fileOnly && isolated)
      throw new UserError("Use the main project to prepare a shared revision file.");
    const items = await difference(design);
    const diff = items.changes.length > 0;
    if (comparison) {
      if (!items.operations) throw new UserError("Use a CLI with structured revision reports.");
      comparison.sourceChanges = items.changes.length;
      comparison.sourceRevisions = items.baseline ? Number(items.baseline.slice(0, 6)) : 0;
    }
    if (fileOnly) {
      // One shared, immutable revision. This operation never opens a database.
      if (!diff) return { verified: true };
      const proposed = await run(["migrate", "create", name, "--dry-run"]);
      const match = proposed.match(newFile);
      if (!match) throw new UserError("Cannot verify the new revision file.");
      const [, file, checksum] = match;
      return { file, checksum, proposed, ...items, versions: [] };
    }
    if (!uri && driver !== "sqlite")
      throw new UserError("Configure a connection before comparing the database, or prepare an offline revision.");
    let permission, storage;
    if (storageComparison) {
      if (!uri || (values.DB_DRIVER && values.DB_DRIVER !== driver))
        throw finding("connection", "Check the selected database connection.");
      const saved = read({recordAccess:true, inspectionAccess:true});
      storage = await require("./storage-comparison").inspect(root, saved.design, driver, uri, values);
      if (storage.finding) throw finding(storage.finding, "Check the selected profile and managed schema.");
      comparison.database = storage.database;
      if (storage.physical.layout === "different") {
        comparison.physical = storage.physical;
        throw finding("drift", "The managed storage layout has changed.");
      }
    }
    // This is an explicit live review. Reading or editing the design never
    // connects. Recheck privilege immediately before an approved write too.
    if (driver === "postgres" && /^postgres(?:ql)?:\/\//.test(uri) && !isolated && !design.enterprise) {
      const { details, connect } = require("./database");
      try {
        const profile = details(driver, uri, root, design.runtime);
        const rights = await connect(driver, profile, values, (db) =>
          require("./postgres-catalog").privileges(db, design.runtime));
        if (comparison) {
          comparison.database = profile.database;
          comparison.applyPermission = rights.apply;
          if (rights.read === "uninitialized")
            throw finding("uninitialized", "The managed schema is unavailable.");
        }
        if (rights.read === "restricted")
          throw finding("restricted", "Insufficient read permission. Check the selected profile and project schema.");
        permission = rights.apply;
      } catch (error) {
        if (error instanceof UserError) throw error;
        throw finding("connection", require("./connection-evidence").failure(error)[1]);
      }
    }
    if (diff && isolated)
      throw new UserError("Prepare a revision file in the main project's Migrations page first. Then review it here against this tenant.");
    if (rollback && diff)
      throw new UserError("Restore the source that matches the applied revision before planning a rollback.");
    const state = await run(["migrate", rollback ? "rollback-check" : "check"], null, null, {
      fingerprint: "preview", ...(comparison && { environment: values }),
    });
    const fingerprint = /^review ([a-f0-9]{64})$/m.exec(state)?.[1];
    const versions = [...state.matchAll(versionLine)].map(([, phase, file, checksum]) => ({
      phase,
      file,
      checksum,
    }));
    const records = /^checked (\d+) records$/m.exec(state);
    const database =
      /^database ([^\r\n]+)$/m.exec(state)?.[1] ||
      require("./database").details(driver, uri, root, design.runtime).database;
    if (!records || !database || !fingerprint)
      throw new UserError("The CLI did not return database checks. Upgrade the project tools and try again.");
    const count = Number(records[1]);
    const waiting = versions.filter((v) => v.phase === "pending");
    if (comparison) {
      // An examination stops at check. Never create a file (even a dry run),
      // build a pending approval, expose the review fingerprint or send SQL.
      const applied = versions.length - waiting.length;
      // Go's SQLite check prints the base name of its internal DSN. Accept
      // only the literal pragmas appended by the generated migration driver.
      const databaseName = driver === "sqlite"
        ? database.replace(/\?_pragma=busy_timeout\(5000\)&_pragma=foreign_keys\(1\)$/, "")
        : database;
      if (!Number.isSafeInteger(count) ||
          versions.length !== comparison.sourceRevisions ||
          versions.at(-1)?.file !== items.baseline ||
          versions.some((v, i) =>
            Number(v.file.slice(0, 6)) !== i + 1 || v.phase !== (i < applied ? "applied" : "pending")) ||
          (storage?.applied != null && storage.applied !== applied) ||
          (design.runtime === "go" && databaseName !== comparison.database + (driver === "postgres" ? "/public" : "")))
        throw new UserError("Check the selected source and connection again.");
      comparison.records = count;
      comparison.pending = waiting.length;
      comparison.applied = applied;
      comparison.finding = waiting.length ? (diff ? "pending-changes" : "pending")
        : diff ? "changes" : applied ? "matched" : "uninitialized";
      if (storage && applied) {
        const physical = storage.physical;
        comparison.physical = physical.layout === "native" ? {layout:"matched"} : physical;
        if (physical.missing || physical.different) comparison.finding = "index-drift";
        else if (comparison.finding === "matched" && physical.partial) comparison.finding = "incomplete";
        else if (comparison.finding === "matched" && physical.pending) comparison.finding = "indexes-pending";
      }
      return;
    }
    if (diff && waiting.length)
      throw new UserError(
        "Use the source for the pending revision first. Apply it before creating another revision.",
      );
    let proposed = "",
      changes = [],
      file,
      checksum;
    if (rollback) {
      if (versions.length < 2 || waiting.length)
        throw new UserError("Only the latest applied revision after the baseline can be reversed.");
      ({ file, checksum } = versions.at(-1));
      changes = (await run(["migrate", "rollback", "--dry-run"]))
        .split("\n")
        .filter((s) => /^(Retire unused |DROP INDEX )/.test(s));
      if (!changes.length)
        throw new UserError("No reversible changes. Restore a snapshot into a separate database.");
    } else if (diff) {
      proposed = await run(["migrate", "create", name, "--dry-run"]);
      const match = proposed.match(newFile);
      if (!match) throw new UserError("Cannot verify the new revision file.");
      [, file, checksum] = match;
      changes = items.changes;
    } else if (waiting.length) {
      // A previous apply may have left the reviewed files in the source tree.
      // Show the actual fields and SQL for the pending revisions, even on retry.
      ({ file, checksum } = waiting.at(-1));
      let include = false;
      for (const line of (await run(["migrate", "plan"])).split("\n")) {
        if (new RegExp("^" + namedVersion + "$").test(line)) {
          include = waiting.some((v) => line === v.file + " " + v.checksum);
          if (include) changes.push("Apply " + line.split(" ")[0]);
        } else if (include && line.trim()) changes.push(line);
      }
      if (!changes.length) throw new UserError("Pending revision does not match the compiler plan.");
    } else {
      const verified = await run(["migrate", "verify"]);
      if (!versions.length || !verified.includes("verified " + versions.at(-1).checksum)) throw changed();
      return { verified: true, database, count, versions, applyPermission: permission };
    }
    return { database, count, versions, changes, proposed, file, checksum, fingerprint, applyPermission: permission,
      ...(diff && { operations: items.operations, baseline: items.baseline }) };
  }
  async function compare(request, sequence) {
    const { revision, settings } = request;
    if (request.compareOnly !== true || request.wholeProject !== true ||
        !settings || Object.keys(request).some((k) => !["compareOnly", "wholeProject", "settings", "revision"].includes(k)))
      throw new UserError("Choose a read-only comparison for the current project and connection.");
    const design = project({ revision, wholeProject:true });
    const driver = design.runtime === "go" ? design.database : design.nodeDatabase;
    if (read().deployment || design.enterprise || !["postgres","mysql","mongodb","sqlite"].includes(driver))
      throw new UserError("Choose an eligible project for comparison.");
    if (checkedScope() !== settings) throw changed();
    const database = databaseKey(design);
    const summary = { kind:"comparison" };
    try {
      await inspect(design, false, undefined, false, summary);
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      summary.finding = error.finding || "unknown";
    }
    if (lastReview !== sequence || checkedScope() !== settings || read().revision !== revision ||
        database !== databaseKey(design)) throw changed();
    summary.reviewedAt = new Date().toISOString();
    const state = incompatible(summary.finding) ? "incompatible" :
      Number.isSafeInteger(summary.records) && !summary.physical?.partial ? "compared" : "failed";
    observed({ revision, settings, state, at:summary.reviewedAt, permission:summary.applyPermission,
      pending: summary.pending, databaseKey: database });
    return summary;
  }
  async function receiptPlan(request, sequence) {
    pending = null;
    const { revision, settings } = request;
    if (request.receiptCleanup !== true || request.wholeProject !== true || !settings ||
        Object.keys(request).some(k => !["revision", "wholeProject", "settings", "receiptCleanup"].includes(k)))
      throw new UserError("Review retry receipts separately from schema changes.");
    const design = project({ revision, wholeProject: true });
    if (!supportsReceipts(design) || design.enterprise || read().deployment)
      throw new UserError("Choose a standalone project with request replay enabled.");
    if (checkedScope() !== settings) throw changed();
    const database = databaseKey(design);
    const plan = await inspectReceipts(design);
    if (lastReview !== sequence || checkedScope() !== settings || read().revision !== revision ||
        database !== databaseKey(design)) throw changed();
    const { approval, ...report } = plan;
    const kind = "receipts";
    if (!approval || plan.restricted) return { kind, ...report };
    const id = randomUUID();
    pending = { id, kind, revision, settings, databaseKey: database, wholeProject: true, target: design.name, plan };
    return { id, kind, ...report };
  }
  async function maintenancePlan(request, sequence) {
    pending = null;
    const {revision,settings,maintenance:kind} = request;
    const design = project({revision,wholeProject:true});
    care.validate(design,request);
    if (checkedScope() !== settings || read().deployment) throw changed();
    const database = databaseKey(design);
    const target = request.target || design.name;
    const plan = await care.execute(design, run, await maintenanceConnection(design), kind, target);
    if (lastReview !== sequence || checkedScope() !== settings || read().revision !== revision ||
        database !== databaseKey(design)) throw changed();
    const {approval,...report} = plan;
    if (!approval || plan.restricted) return {kind, target, ...report};
    const id = randomUUID();
    pending = {id, kind, target, revision, settings, databaseKey:database, plan};
    return {id, kind, target, ...report};
  }
  async function maintenanceConnection(design) {
    // Use the same dedicated, unbound connection as storage comparison.
    const values = env(true);
    const driver = design.runtime === "go" ? design.database : design.nodeDatabase;
    const uri = driver === "mongodb" && design.runtime === "node" ? values.MONGO_URI : values.DATABASE_URL;
    if (!uri || (values.DB_DRIVER && values.DB_DRIVER !== driver) ||
        values.TENANT_ID || values.KIMEPOP_TENANT_MODE || values.SERVICE_PURPOSE)
      throw new UserError("Choose a dedicated project connection before reviewing receipts.");
    const { details, connect } = require("./database");
    let profile, restricted;
    try {
      profile = details(driver, uri, root, design.runtime);
      if (driver === "postgres") {
        const rights = await connect(driver, profile, values, db =>
          require("./postgres-catalog").privileges(db, design.runtime));
        if (rights.read !== "available") throw new UserError("Read access to the managed database is required.");
        restricted = rights.apply === "restricted";
      }
    } catch (error) {
      if (error instanceof UserError) throw error;
      throw new UserError("Check the selected database and access permissions.");
    }
    return {values, profile, restricted:!!restricted};
  }
  async function inspectReceipts(design) {
    const {values, profile, restricted} = await maintenanceConnection(design);
    const output = await run(["migrate", "prune-receipts", "--preview"], null, null, { environment: values });
    const totals = [...output.matchAll(/^active (\d+) expired (\d+)$/gm)];
    const codes = [...output.matchAll(/^review ([a-f0-9]{64})$/gm)];
    const active = Number(totals[0]?.[1]), count = Number(totals[0]?.[2]);
    if (totals.length !== 1 || !Number.isSafeInteger(active) || !Number.isSafeInteger(count) ||
        codes.length !== (count > 0 ? 1 : 0))
      throw new UserError("No verified receipt counts. Update the project CLI and preview again.");
    return { database: profile.database, active, count, restricted, approval: codes[0]?.[1] };
  }
  // Separate from both the live rollback and the forward file review.
  // This mode has no database claim, pending approval, or write capability.
  async function offlineRollback(request, sequence) {
    pending = null;
    if (Object.keys(request).sort().join() !== "offlineRollback,revision,wholeProject" ||
        request.wholeProject !== true || request.offlineRollback !== true)
      throw new UserError("Choose the saved project to review its offline rollback plan.");
    const { revision } = request;
    const design = project({ revision, wholeProject: true });
    const settings = checkedScope();
    const values = env();
    if (read().deployment || values.KIMEPOP_TENANT_MODE === "isolated")
      throw new UserError("Open the main project to review shared rollback files.");
    const options = { environment: require("./operation-runtime").toolEnvironment(values) };
    const check = () => {
      if (lastReview !== sequence || checkedScope() !== settings || read().revision !== revision)
        throw changed();
    };
    const raw = await run(["migrate", "diff", "--json"], null, null, options);
    check();
    const { baseline, changes } = parseReport(raw, design);
    if (!baseline) throw new UserError("No saved revision yet. Prepare an initial revision under Migrations.");
    if (changes.length)
      throw new UserError("Saved changes are missing from the latest revision. Prepare a revision first.");
    const output = await run(["migrate", "rollback-plan"], null, null, options);
    check();
    const plan = require("./rollback-report")(output, design, baseline);
    return { kind: "offline-rollback", evidence: "source", reviewedAt: new Date().toISOString(), ...plan };
  }
  async function revisionPlan(request) {
    const sequence = ++lastReview;
    if (Object.hasOwn(request, "offlineRollback")) return offlineRollback(request, sequence);
    if (Object.hasOwn(request, "maintenance")) return maintenancePlan(request, sequence);
    if (Object.hasOwn(request, "receiptCleanup")) return receiptPlan(request, sequence);
    if (Object.hasOwn(request, "compareOnly") || Object.hasOwn(request, "settings"))
      return compare(request, sequence);
    const { revision, target, wholeProject = false, rollback = false, fileOnly = false, name = "guided-fields" } = request;
    pending = null;
    if (
      typeof wholeProject !== "boolean" ||
      typeof rollback !== "boolean" ||
      typeof fileOnly !== "boolean" ||
      (fileOnly && (!wholeProject || rollback)) ||
      (wholeProject && target !== undefined) ||
      typeof name !== "string" ||
      !/^[a-z][a-z0-9-]{0,63}$/.test(name)
    )
      throw new UserError("Choose a project and a lowercase revision name of up to 64 characters.");
    const design = project({ revision, target, wholeProject });
    const settings = checkedScope();
    const database = fileOnly ? undefined : databaseKey(design);
    let plan;
    try {
      plan = await inspect(design, rollback, name, fileOnly);
    } catch (error) {
      if (!fileOnly && checkedScope() === settings && read().revision === revision && !/Configure a connection/.test(error.message))
        observed({ revision, settings, databaseKey: database, state: incompatible(error.finding) ? "incompatible" : "failed",
          at: new Date().toISOString() });
      throw error;
    }
    if (lastReview !== sequence || checkedScope() !== settings || read().revision !== revision ||
        (!fileOnly && database !== databaseKey(design))) throw changed();
    const kind = fileOnly ? "source" : rollback ? "rollback" : "revision";
    const provenance = { evidence: fileOnly ? "source" : "compared", reviewedAt: new Date().toISOString() };
    if (!fileOnly)
      observed({ revision, settings, databaseKey: database, state: "compared", at: provenance.reviewedAt, permission: plan.applyPermission,
        pending: plan.versions.filter(v => v.phase === "pending").length });
    if (plan.verified) return { kind, ...plan, ...provenance };
    const { proposed, fingerprint, ...publicPlan } = plan;
    if (plan.applyPermission === "restricted") return { kind, ...publicPlan, ...provenance };
    const id = randomUUID();
    pending = {
      settings,
      databaseKey: database,
      id,
      kind,
      revision,
      target: wholeProject ? design.name : target,
      wholeProject,
      plan,
      name,
    };
    return { id, kind, ...publicPlan, ...provenance, name: proposed ? name : undefined };
  }
  async function apply(request) {
    const { id, actor, confirmed, kind } = request;
    const maintenance = care.writable.has(kind);
    if (maintenance) care.confirm(request,pending);
    if (kind === "receipts" && (pending?.kind !== kind || request.count !== pending.plan.count ||
        Object.keys(request).some(k => !["id", "kind", "confirmed", "count"].includes(k))))
      throw new UserError("Confirm the exact number of expired receipts in the current preview.");
    if (
      !id ||
      pending?.id !== id ||
      pending.kind !== kind ||
      confirmed !== true ||
      (kind === "fields" && (typeof actor !== "string" || !/^[a-z0-9_.@-]{1,128}$/i.test(actor)))
    )
      throw new UserError("Confirm this preview with your operator ID.");
    const review = pending;
    pending = null;
    const design = project(maintenance ? {revision:review.revision,wholeProject:true} : review);
    if (checkedScope() !== review.settings || (kind !== "source" && databaseKey(design) !== review.databaseKey))
      throw new UserError("Connection or settings changed. Preview again.");
    const receipt = { id, kind, status: "pending", target: review.target };
    const journal = history();
    journal.begin(review);
    attempts.set(id, receipt);
    if (attempts.size > 32) attempts.delete(attempts.keys().next().value);
    // Record the in-flight operation before the first asynchronous check so
    // a newly opened tab can reconcile without submitting a second write.
    let readOnly = kind !== "fields";
    let created = false;
    try {
      if (maintenance) {
        const conn = await maintenanceConnection(design);
        const fresh = await care.execute(design,run,conn,kind,review.target);
        if (fresh.restricted || JSON.stringify(fresh) !== JSON.stringify(review.plan) ||
            checkedScope(id) !== review.settings || databaseKey(design) !== review.databaseKey ||
            read().revision !== review.revision) throw changed();
        readOnly = false;
        const result = await care.execute(design,run,conn,kind,review.target,fresh.approval,actor);
        if (result.count!==fresh.count || result.existing!==fresh.existing) throw changed();
        receipt.applied = result.count;
      } else if (kind === "receipts") {
        const fresh = await inspectReceipts(design);
        if (!fresh.approval || fresh.restricted || fresh.approval !== review.plan.approval ||
            fresh.count !== review.plan.count || fresh.database !== review.plan.database ||
            checkedScope(id) !== review.settings || databaseKey(design) !== review.databaseKey ||
            read().revision !== review.revision)
          throw new UserError("The expired receipts, project or connection changed. Review the current counts.");
        readOnly = false;
        const result = await run(["migrate", "prune-receipts", "--approve", fresh.approval], null, null,
          { environment: env(true) });
        if (!result.split("\n").includes("pruned " + fresh.count)) throw new UserError("Cleanup could not be confirmed.");
        receipt.applied = fresh.count;
      } else if (kind === "fields") {
        const { applied, skipped, managed, database } = await fields(
          review.target,
          review.values,
          review.approval,
          actor,
        );
        Object.assign(receipt, { applied, skipped, managed, database });
      } else {
        const fresh = await inspect(design, kind === "rollback", review.name, kind === "source");
        if (
          JSON.stringify(fresh) !== JSON.stringify(review.plan) ||
          checkedScope(id) !== review.settings ||
          (kind !== "source" && databaseKey(design) !== review.databaseKey) ||
          read().revision !== review.revision
        )
          throw changed();
        const { proposed, file, checksum, database, count } = review.plan;
        Object.assign(receipt, { file, database, count });
        readOnly = false;
        if (proposed) {
          if (proposed !== (await run(["migrate", "create", review.name], null, null, { checksum }))) throw changed();
          created = true;
        }
        if (kind === "source") {
          if (await run(["migrate", "diff"])) throw changed();
        } else if (kind === "rollback") {
          await run(["migrate", "rollback"], null, null, review.plan);
          const status = await run(["migrate", "status"]);
          if (!status.split("\n").includes("pending " + file + " " + checksum)) throw changed();
        } else {
          await run(["migrate", "apply"], null, null, review.plan);
          const verified = await run(["migrate", "verify"]);
          if (!verified.includes("verified " + checksum)) throw changed();
        }
        receipt.project = read();
      }
      receipt.status = "complete";
      receipt.completedAt = new Date().toISOString();
    } catch (error) {
      receipt.status = readOnly || (!created && error.reviewRejected) || (kind === "fields" && (
        (review.values?.format === "csv" && error.csvRejected) ||
        (review.values?.format === "formulas" && error.formulaRejected)))
        ? "rejected" : "unconfirmed";
      receipt.message =
        created && error.reviewRejected
          ? "The revision file was created. The records or source then changed, so the database revision was not applied."
          : error instanceof UserError ? error.message : "Check the saved records and revision before retrying.";
    }
    try {
      const driver = design.runtime === "go" ? design.database : design.nodeDatabase;
      journal.finish({ ...receipt, database: driver === "postgres" ? receipt.database : undefined });
      if (receipt.status === "complete" && (kind === "revision" || kind === "rollback"))
        observed({revision:receipt.project.revision, settings:review.settings, databaseKey:review.databaseKey,
          state:kind === "revision" ? "applied" : "rolled-back", at:receipt.completedAt});
    } catch {
      // A committed update can outlive the final receipt write. Keep the
      // in-memory result available and never advertise a safe retry.
      receipt.status = "unconfirmed";
      receipt.message = "Could not save the receipt. Check the database and audit history.";
    }
    return receipt;
  }
  function status({ id }) {
    if (attempts.has(id)) {
      const receipt = attempts.get(id);
      // A delayed response must not hydrate yesterday's design over newer source.
      if (receipt.project && receipt.project.revision !== read().revision)
        return { ...receipt, project: undefined };
      return receipt;
    }
    const saved = history().lookup(id);
    if (!care.writable.has(saved.kind) && !["fields", "revision", "rollback", "source", "receipts"].includes(saved.kind))
      throw new UserError("Choose a matching field migration.");
    const message =
      saved.status === "rejected"
        ? "The preflight checks failed before a write. Review the current schema."
        : "Check the saved records and revision before retrying.";
    return { message, ...saved };
  }
  return { preview, revisionPlan, apply, status };
};
module.exports.supportsReceipts = supportsReceipts;
