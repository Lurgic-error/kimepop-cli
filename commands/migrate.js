// Reviewed, additive revisions for the document models shared by Node drivers.
// Migration files contain identifiers and digests, never field values or code.
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const {
  resolveProject,
  resolveModule,
  loadModuleSpec,
  discoverSpecModules,
  UserError,
} = require("../utils/project");
const { generateSchema } = require("../generators/schema");
const { generateFieldRules } = require("../generators/fieldRules");
const ledger = require("../templates/core/db/revisions");
const { digest } = ledger;
const fail = (message) => {
  throw new UserError(message);
};
function reviewedRevision(actual) {
  const expected = process.env.KIMEPOP_REVIEWED_REVISION;
  if (expected && expected !== actual) fail("Reviewed migration changed before writing.");
}
const slug = /^[a-z][a-z0-9-]{0,63}$/;
const hex = /^[a-f0-9]{64}$/;
const fileName = (v) => String(v.version).padStart(6, "0") + "-" + v.name + ".json";
const canonical = (v) => JSON.stringify(v, null, 2) + "\n";
const text = (file) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
function signature(value) {
  return digest(
    JSON.stringify(value, (_, v) =>
      v instanceof RegExp
        ? v.toString()
        : v && typeof v === "object" && !Array.isArray(v)
          ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
          : v,
    ),
  );
}
function fieldInfo(field) {
  const { description, example, index, searchable, filterable, inList, ...storage } = field;
  // Permit changes to creation defaults, scalar bounds and required flags only.
  // A change to visibility, representation, encryption or a relation needs its own migration.
  const base = { ...storage };
  if (
    ["string", "text", "number", "integer", "boolean", "enum"].includes(field.type) &&
    !field.internal &&
    !field.immutable &&
    !field.parent &&
    !field.copyOf &&
    !field.computed &&
    !field.array
  )
    for (const k of ["min", "max", "minLength", "maxLength", "required", "default", "pattern"])
      delete base[k];
  // A reviewed default or exact bound does not alter the representation.
  // Keep the precision, scale, units, currency rules and storage options.
  if (
    ["decimal", "percentage", "money", "quantity", "country", "currency", "bigInteger", "duration",
      "timeOnly", "dateOnly", "timestamp", "uuid", "ulid", "phone", "url", "date"].includes(field.type) &&
    !field.internal && !field.inputOnly && !field.immutable && !field.parent && !field.copyOf &&
    !field.computed && !field.array && !field.classification && !field.readPermission &&
    !field.writePermission && !field.mask && !field.validator && !field.visibleWhen &&
    !field.requiredWhen && !field.mutableWhen
  )
    for (const k of ["default", "dynamicDefault", "minExact", "maxExact"]) delete base[k];
  // Never match a regular or differently represented field. Only the
  // declarative operator, operands, rounding and version may change.
  if (require("./fieldFormulas").publicOutput(field)) base.computed = {};
  if (field.type === "sequence" && base.numbering) {
    base.numbering = { ...base.numbering };
    for (const k of ["gapless", "reserveUntil", "voidOn"]) delete base.numbering[k];
  }
  return { type: field.type, hash: signature(storage), base: signature(base) };
}

function current(project) {
  const local = createRequire(path.join(project.root, "package.json"));
  const pkg = local("./package.json");
  const driver = pkg.kimepop?.database || "mongodb";
  if (!["mongodb", "sqlite", "postgres", "mysql"].includes(driver) || !pkg.name)
    fail("Unsupported project database.");
  const modules = [];
  const fields = Object.create(null);
  for (const name of discoverSpecModules(project.modulesDir).sort()) {
    const { moduleDir } = resolveModule(name, project);
    const spec = loadModuleSpec(project, moduleDir);
    const generated = path.join(moduleDir, "_generated");
    if (
      spec.modulePath !== name ||
      !text(path.join(generated, "schema.js")).trim().endsWith(generateSchema(spec).trim()) ||
      !text(path.join(generated, "fieldRules.js")).trim().endsWith(generateFieldRules(spec).trim())
    )
      fail("Regenerate " + name + " before reviewing the schema.");
    const { camelSingular, idField, modelName } = spec.naming;
    const model = require(path.join(moduleDir, "models", modelName))[modelName];
    const rules = require(path.join(generated, "fieldRules"))[camelSingular + "FieldRules"];
    const collection = driver === "mongodb" ? model.collection.name : model.modelName;
    if (modules.some((m) => m.collection === collection) || collection.startsWith("_"))
      fail("Use distinct module collections.");
    const native = spec.storage && require("../utils/relational").layout(spec);
    const identity = signature([idField, collection]);
    fields["module:" + name] = {
      type: "module",
      hash: signature([idField, collection, spec.statuses, ...(native ? [native] : [])]),
      ...(native && { native: digest(JSON.stringify(native)) }),
      base: identity,
    };
    for (const f of spec.persistedFields) fields[name + "." + f.name] = fieldInfo(f);
    modules.push({ name, spec, collection, rules, native });
  }
  if (!modules.length) fail("Create at least one module before reviewing a revision.");
  return {
    local,
    modules,
    layout: { project: pkg.name, driver, fields, contract: ledger.signature(project.modulesDir) },
  };
}

function compare(before, after) {
  const old = before?.fields || {};
  const changes = [];
  if (before && (before.driver !== after.driver || before.project !== after.project))
    fail("Migration profile mismatch.");
  for (const [key, f] of Object.entries(old)) {
    const next = after.fields[key];
    if (f.native && next?.native !== f.native)
      fail("Changing an installed relational layout requires a reviewed data migration.");
    // Earlier revisions used the complete hash for advanced field bases.
    // Accept those unchanged only with the same full hash and type.
    if (!next || next.type !== f.type || (next.base !== f.base && next.hash !== f.hash))
      fail(
        "Removing a field or making an incompatible change to " +
          key +
          " requires a reviewed data migration.",
      );
    if (next.hash !== f.hash) changes.push("require " + key);
  }
  for (const key of Object.keys(after.fields)) if (!Object.hasOwn(old, key)) changes.push("add " + key);
  if (before && after.contract !== before.contract && !changes.length)
    changes.push("Refresh generated schema checks");
  return changes.sort();
}

// Attribute the exact diff already returned by the CLI. Keep the versioned
// file format separate from display metadata and do not serialize model code,
// examples, default values or stored records into the report.
function describeDiff(state, last, changes) {
  const { project: service, driver } = state.layout;
  const owners = new Map(state.modules.map(({ name, collection, spec, native }) => [
    name,
    { collection, native, fields: new Map(spec.persistedFields.map((f) => [f.name, f])) },
  ]));
  const operations = changes.map((sql) => {
    if (sql === "Refresh generated schema checks")
      return { sql, operation: sql, origin: "generated" };
    const [verb, key] = sql.split(" ");
    const [module, field] = key.replace(/^module:/, "").split(".");
    const owner = owners.get(module);
    const definition = owner?.fields.get(field);
    if (!owner || (field && !definition)) fail("Regenerate the project before reviewing this operation.");
    const operation = verb === "add" ? (field ? "Add field" : "Add module")
      : field ? "Update constraint" : "Update module";
    return {
      sql,
      operation,
      origin: "declared",
      module,
      table: driver === "mongodb" ? owner.collection
        : owner.native && (!field || owner.native.columns.some(c => c.name === field))
          ? owner.native.table : "kp_documents",
      ...(field && { fields: [{ name: field }] }),
      ...(definition?.type === "ref" && definition.target && { dependsOn: [definition.target] }),
    };
  });
  return { service, driver, sourceOnly: true, ...(last && { baseline: fileName(last) }), operations };
}

function directory(root, create = false) {
  let dir = root;
  for (const name of ["migrations", "kimepop"]) {
    dir = path.join(dir, name);
    if (create && !fs.existsSync(dir)) fs.mkdirSync(dir);
    if (fs.existsSync(dir) && !fs.lstatSync(dir).isDirectory())
      fail("Use a local migration directory without links.");
  }
  return dir;
}
function revisions(root) {
  const dir = directory(root);
  if (!fs.existsSync(dir)) return [];
  const versions = [];
  for (const name of fs
    .readdirSync(dir)
    .filter((n) => n.endsWith(".json"))
    .sort()) {
    const file = path.join(dir, name);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) fail("Invalid migration file.");
    const raw = fs.readFileSync(file, "utf8");
    let v;
    try {
      v = JSON.parse(raw);
    } catch {
      fail("Invalid migration chain.");
    }
    const previous = versions.at(-1);
    if (
      !v ||
      canonical(v) !== raw ||
      v.version !== versions.length + 1 ||
      v.parent !== (previous?.hash || "") ||
      !slug.test(v.name) ||
      fileName(v) !== name ||
      !hex.test(v.contract) ||
      !v.fields ||
      !Object.entries(v.fields).every(
        ([key, f]) => /^(?:module:)?[a-z0-9_.\/]+$/i.test(key) && f && hex.test(f.hash) && hex.test(f.base) && (!Object.hasOwn(f, "native") || hex.test(f.native)),
      ) ||
      Object.hasOwn(v, "hash")
    )
      fail("Invalid or noncanonical migration chain.");
    if (!compare(previous, v).length) fail("Empty revision in migration chain.");
    versions.push({ ...v, hash: digest(raw) });
  }
  return versions;
}
function create(root, versions, layout, name, dry) {
  if (!slug.test(name) || !compare(versions.at(-1), layout).length)
    fail("Choose a new change and a lowercase revision name.");
  const next = { version: versions.length + 1, name, parent: versions.at(-1)?.hash || "", ...layout };
  const content = canonical(next);
  reviewedRevision(digest(content));
  if (Buffer.byteLength(content) > 4 * 1024 * 1024) fail("Revision is larger than 4 MiB.");
  const filename = fileName(next);
  if (!dry) {
    const dir = directory(root, true);
    const lock = path.join(dir, ".creating");
    fs.writeFileSync(lock, content, { flag: "wx", mode: 0o600, flush: true });
    try {
      const now = revisions(root);
      if (now.length !== versions.length || (now.at(-1)?.hash !== next.parent && now.length))
        fail("Migration changed since review.");
      fs.linkSync(lock, path.join(dir, filename));
    } finally {
      fs.unlinkSync(lock);
    }
  }
  return "migrations/kimepop/" + filename + " " + digest(content);
}
function undo(versions) {
  if (versions.length < 2) fail("Baseline cannot be rolled back.");
  const changes = compare(versions.at(-2), versions.at(-1));
  if (changes.some(c => versions.at(-1).fields[c.split(" ")[1]]?.native))
    fail("Restore the matching backup to roll back a native table.");
  if (!changes.length || !changes.every((s) => s.startsWith("add ")))
    fail("Use a reviewed restore for incompatible changes.");
  return new Set(changes.map((s) => s.slice(4)));
}

function check(module, row, added) {
  const { spec, rules, name } = module;
  if (!row || typeof row !== "object") fail("Invalid record in " + name + ".");
  if (added.has("module:" + name) || Object.keys(row).some((key) => added.has(name + "." + key)))
    fail("The new fields contain data. Use a reviewed restore instead.");
  try {
    if (spec.statuses?.length && !spec.statuses.includes(row.status)) throw Error();
    for (const f of spec.persistedFields) {
      const value = row[f.name];
      if (value == null) {
        if (f.required || f.type === "sequence") throw Error();
        continue;
      }
      if (f.type === "secret" && !/^scrypt\$/.test(value)) throw Error();
      if (f.type === "encrypted" && !/^aes-gcm:1:/.test(value)) throw Error();
      if (
        f.numbering &&
        (f.numbering.gapless || f.numbering.reserveUntil || f.numbering.voidOn) &&
        !["reserved", "issued", "void"].includes(row.metadata?.numberStates?.[f.name])
      )
        throw Error();
    }
    const reviewed = { ...row };
    rules(reviewed);
    for (const f of spec.persistedFields)
      if (
        f.computed &&
        !f.computed.virtual &&
        (!require("node:util").isDeepStrictEqual(reviewed[f.name], row[f.name]) ||
          !require("node:util").isDeepStrictEqual(reviewed.metadata?.calculations?.[f.name],row.metadata?.calculations?.[f.name]) ||
          reviewed.metadata?.formulaVersions?.[f.name] !== row.metadata?.formulaVersions?.[f.name])
      )
        throw Error();
  } catch {
    fail("A backfill is required for " + name + ". Check stored values and constraints.");
  }
}

// Approve only the exact expired set in this database, project and revision.
// Two passes in one snapshot avoid retaining an unbounded list of receipts.
async function maintainReceipts(db, layout, events, action, approved) {
  const now = Math.floor(Date.now() / 1000);
  const { KIMEPOP_TENANT_MODE: mode, TENANT_ID: tenant, SERVICE_PURPOSE: purpose, JWT_AUDIENCE: audience, JWT_ISSUER: issuer } = process.env;
  if (mode !== undefined && (mode !== "isolated" || !tenant?.trim() || !purpose?.trim()))
    fail("Configure the isolated tenant and service purpose before reviewing receipts.");
  const scope = signature(["request-receipts-v1", layout, db.receiptScope(), { mode, tenant, purpose, audience, issuer }, events]);
  const changed = () => fail("Expired receipts changed. Run migrate prune-receipts for a fresh preview.");
  async function scan(remove) {
    let active = 0, expired = 0;
    const hash = require("node:crypto").createHash("sha256").update(scope);
    await db.receipts(async (key, data) => {
      if (!data || Object.keys(data).length !== 5 ||
          ![key, data.request, data.result, data.access].every(value => typeof value === "string" && hex.test(value)) ||
          !Number.isSafeInteger(data.expires) || data.expires < 1 || typeof data.id !== "string" || !data.id.trim())
        fail("An invalid receipt prevented maintenance. Check the generated service and database version.");
      if (data.expires > now) return active++;
      expired++;
      hash.update(signature([key, data]));
      if (remove && !(await db.removeReceipt(key, data))) changed();
    });
    return { active, expired, review: hash.digest("hex") };
  }
  const { active, expired, review } = await scan(false);
  const lines = ["active " + active + " expired " + expired];
  if (action === "receipts") return lines;
  if (approved) {
    if (!expired || approved !== review || (await scan(true)).review !== review) changed();
    return ["pruned " + expired, "active " + active + " expired 0"];
  }
  if (!expired) return [...lines, "Nothing to prune."];
  return [
    ...lines,
    "Preview only. Remove " + expired + " expired request receipts for " + layout.project + " (" + layout.driver + ").",
    "Active receipts, records and audits stay unchanged.",
    "review " + review,
    "To confirm, run kimepop migrate prune-receipts --approve " + review,
  ];
}

async function execute({ layout, modules }, versions, action, db, approved) {
  const events = await db.history();
  const applied = ledger.read(events, layout.project, layout.driver);
  const lines = [];
  if (applied.length > versions.length) fail("Missing migration source files.");
  for (const [i, v] of versions.entries()) {
    const at = applied[i];
    if (at && (at.checksum !== v.hash || at.contract !== v.contract))
      fail("Migration checksum or version mismatch.");
    lines.push((at ? "applied " : "pending ") + fileName(v) + " " + v.hash + (at ? " " + at.at : ""));
  }
  if (action === "status") return lines;
  if (action !== "apply" && action !== "check" && versions.length !== applied.length)
    fail("Pending migrations.");
  if (action === "receipts" || action === "prune-receipts")
    return maintainReceipts(db, layout, events, action, approved);
  if (applied.length && versions.length > applied.length + 1)
    fail("Apply each pending revision in order with matching source.");
  const added = ["rollback", "rollback-check"].includes(action) ? undo(versions) : new Set();
  // Private host-to-CLI check. Include the applied ledger and each stored
  // record in key order, so equal counts cannot hide an intervening edit.
  const expected = process.env.KIMEPOP_REVIEWED_DATA;
  const review = expected ? require("node:crypto").createHash("sha256") : null;
  review?.update(JSON.stringify(events));
  let count = 0;
  for (const m of modules) {
    review?.update(JSON.stringify(m.collection));
    await db.visit(m.collection, (row) => {
      check(m, row, added);
      count++;
    }, review);
  }
  if (review) {
    const actual = review.digest("hex");
    if (expected === "preview" && (action === "check" || action === "rollback-check"))
      lines.push("review " + actual);
    else if (actual !== expected) fail("Reviewed migration changed before writing.");
  }
  if (action === "check" || action === "rollback-check") return [...lines, "checked " + count + " records"];
  if (["sqlite", "postgres"].includes(layout.driver)) {
    const native = modules.filter(m => m.native);
    const installed = versions[applied.length - 1]?.fields;
    const addedTables = new Set();
    if (action === "apply" && versions.length > applied.length)
      for (const m of native)
        if (!installed?.["module:" + m.name]?.native) addedTables.add(m.native.table);
    try { await db.relational(native.map(m => m.native), addedTables); }
    catch { fail("Cannot verify relational tables. Check native keys, constraints and the matching backup."); }
  }
  if (action === "verify" || (action === "apply" && versions.length === applied.length))
    return [...lines, "verified " + versions.at(-1).hash];
  let sequence = events.length;
  for (const v of versions.slice(action === "rollback" ? -1 : applied.length)) {
    await db.record(ledger.revision(++sequence, action, v));
    lines.push(action + " " + fileName(v));
  }
  return lines;
}

async function migrate(action, name, options = {}) {
  if (options.json && action !== "diff") fail("Use --json only with migrate diff.");
  const project = resolveProject();
  const valid = [
    "check",
    "rollback-check",
    "create",
    "diff",
    "apply",
    "verify",
    "status",
    "plan",
    "rollback-plan",
    "rollback",
    "receipts",
    "prune-receipts",
  ];
  if ((options.preview || options.approve !== undefined) && action !== "prune-receipts")
    fail("Use --preview or --approve only with migrate prune-receipts.");
  if (action === "prune-receipts" && (name !== undefined || (options.approve !== undefined &&
      (options.preview || options.dryRun || !hex.test(options.approve)))))
    fail("Use migrate prune-receipts --preview, then --approve with that exact review code.");
  if (!valid.includes(action) || (action === "create") !== (name !== undefined))
    fail(
      "Use migrate diff, check, create NAME, plan, status, apply, verify, rollback-plan, rollback-check, rollback, receipts or prune-receipts.",
    );
  const state = current(project);
  const versions = revisions(project.root);
  if (action === "apply" || action === "rollback") reviewedRevision(versions.at(-1)?.hash);
  const changes = compare(versions.at(-1), state.layout);
  if (action === "diff")
    return options.json ? [JSON.stringify(describeDiff(state, versions.at(-1), changes))] : changes;
  if (action === "create") return [create(project.root, versions, state.layout, name, options.dryRun)];
  if (action === "check")
    return require("./migrationStore")(state, action, (db) => execute(state, versions, action, db));
  if (action === "receipts" || action === "prune-receipts") {
    if (versions.length && changes.length) fail("Untracked changes. Run migrate diff and create first.");
    const approved = options.approve;
    return require("./migrationStore")(state, approved ? "prune-receipts" : "receipts",
      (db) => execute(state, versions, action, db, approved));
  }
  if (!versions.length || changes.length) fail("Untracked changes. Run migrate diff and create first.");
  if (action === "rollback-plan" || (action === "rollback" && options.dryRun)) {
    const current = fileName(versions.at(-1));
    const plan = ["Pause writes and back up the database before changing " + current + "."];
    try {
      for (const key of undo(versions)) plan.push("Retire unused " + key);
    } catch (e) {
      if (action === "rollback") throw e;
      return [...plan, "Restore a separate copy using the previous source and its reviewed snapshot."];
    }
    return [...plan, "Populated additions block rollback. Verify the matching source before restarting."];
  }
  if (action === "plan" || options.dryRun)
    return versions.flatMap((v, i) => [fileName(v) + " " + v.hash, ...compare(versions[i - 1], v)]);
  return require("./migrationStore")(state, action, (db) => execute(state, versions, action, db));
}
module.exports = async (action, name, options) => {
  try {
    for (const line of await migrate(action, name, options)) console.log(line);
  } catch (e) {
    if (e instanceof UserError) throw e;
    fail("Cannot verify the migration. Check the connection, project dependencies and revision chain.");
  }
};

// Demand an intact, compatible local revision chain and bind the review
// token to the database history read in this same transaction.
module.exports.formulaScope = function formulaScope(project, events) {
  const { layout } = current(project);
  if (process.env.DB_DRIVER && process.env.DB_DRIVER !== layout.driver)
    fail("DB_DRIVER differs from project database.");
  const versions = revisions(project.root);
  compare(versions.at(-1), layout);
  const applied = ledger.read(events, layout.project, layout.driver);
  if (applied.some((v,i) => v.checksum !== versions[i]?.hash || v.contract !== versions[i]?.contract))
    fail("Migration checksum or version mismatch.");
  return signature([layout, versions.map(v=>v.hash),events]);
};

module.exports.revisions = revisions;
