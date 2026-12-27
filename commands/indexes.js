// The Go companion and the Node CLI share one review contract. Source and
// database state are re-read for each call. No SQL or column name is supplied
// by the browser. Approval binds the exact module, destination and records.
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { details } = require("../gui/database");
const { describeSource } = require("../gui/project");
const { managedIndexes, indexable } = require("../gui/web/domain.mjs");
const { normalizeEntityName } = require("../templates/core/utils/inflection");
const { UserError } = require("../utils/project");
const digest = (data) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const fail = (message) => {
  throw new UserError(message);
};

function checkGenerated(root, source, go) {
  const { spec, rel, mod } = source;
  const directory = path.dirname(path.join(root, rel));
  try {
    if (go) {
      const code = fs.readFileSync(path.join(directory, "module_gen.go"), "utf8");
      const raw = code.match(/schema\.Decode\((`[^`]+`|"(?:[^"\\]|\\.)+")\)/)?.[1];
      const actual = JSON.parse(raw.startsWith("`") ? raw.slice(1, -1) : JSON.parse(raw));
      const summarize = (m) =>
        JSON.stringify([
          (m.indexes || []).map((i) => [i.fields, !!i.options?.unique]),
          Object.keys(m.fields)
            .filter((k) => m.fields[k].index || m.fields[k].unique)
            .sort()
            .map((k) => [k, !!m.fields[k].unique]),
        ]);
      if (actual.Key === mod.name && summarize(actual) === summarize(spec)) return;
    } else {
      const code = fs.readFileSync(path.join(directory, "_generated/schema.js"), "utf8");
      const normalized = require("../utils/spec").normalizeSpec(spec);
      const expected = require("../generators/schema").generateSchema(normalized);
      // Module depth changes the import path. Compare the generated body.
      const start = expected.indexOf("const " + normalized.naming.camelSingular + "Fields");
      if (start >= 0 && code.trim().endsWith(expected.slice(start).trim())) return;
    }
  } catch {}
  fail("Regenerate the module before migrating its physical indexes.");
}
function indexIdentity(runtime, name, target, collection) {
  const bucket = runtime === "go" ? digest(["record", name, target]) : collection;
  if (!/^[a-zA-Z0-9_]{1,128}$/.test(bucket)) fail("Check the module name.");
  const prefix = "kp_ix_" + digest([runtime, name, target]).slice(0, 12) + "_";
  const declaration = (fields, unique) => ({
    name: prefix + digest([bucket, fields, unique]).slice(0, 20), fields, unique,
  });
  return { bucket, prefix, declaration };
}

function context(root, target, env, apply) {
  const { design, go, sources } = describeSource(root);
  const source = sources.get(target);
  const driver = go ? design.database : design.nodeDatabase;
  if (!source || !managedIndexes(design.runtime + ":" + driver))
    fail("Choose a document adapter module. Use the regular schema migration on native relational projects.");
  const { spec, mod } = source;
  if (
    design.enterprise ||
    spec.domain === "iam" ||
    mod.lockedViews?.includes("indexes") ||
    /^(users?|roles?|permissions?|sessions?|accounts?|credentials?|auth)$/i.test(target)
  )
    fail("Protected or extended declarations require a custom index migration.");
  checkGenerated(root, source, go);
  if (env.DB_DRIVER && env.DB_DRIVER !== driver) fail("The database driver changed. Check the project.");
  const config = details(driver, env.DATABASE_URL, root, design.runtime);
  const { bucket, prefix, declaration } = indexIdentity(design.runtime, design.name, target,
    go ? undefined : normalizeEntityName(spec.name, { singular: spec.singular, plural: spec.plural }).camelSingular);
  const wanted = new Map();
  function add(fields, unique) {
    for (const key of Object.keys(fields)) {
      if (
        !/^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(key) ||
        !indexable(
          mod.fields.find((f) => f.name === key),
          mod,
        )
      )
        fail("Choose public scalar index fields.");
    }
    const id = JSON.stringify(fields);
    if (wanted.has(id) && wanted.get(id).unique !== unique)
      fail("Use one index declaration per ordered key.");
    wanted.set(id, declaration(fields, unique));
  }
  for (const index of mod.behavior?.indexes || []) add(index.fields, index.options?.unique === true);
  for (const f of mod.fields)
    if (f.options?.index || f.options?.unique) add({ [f.name]: 1 }, !!f.options.unique);
  const desired = [...wanted.values()];
  if (desired.length > 32) fail("Use at most 32 managed indexes per module.");
  if (desired.length) {
    const support = path.join(root, go ? "internal/documentdb/managed.go" : "src/core/db/indexKey.js");
    if (!fs.existsSync(support) || (go && !fs.readFileSync(support, "utf8").includes("documentIndexFields(")))
      fail("Upgrade the framework in Project tools before managing physical indexes.");
  }
  return { target, driver, go, bucket, config, apply, prefix, env, digest, desired, source: digest(spec) };
}

async function review(ctx, store) {
  const { target, driver, go, config, desired, prefix } = ctx;
  const physical = await store.physical();
  const registry = await store.registry();
  const rows = await store.rows();
  if (rows.length > 10000) fail("This module exceeds 10,000 rows. Use a dedicated index migration.");
  const active = [],
    create = [],
    drop = [],
    issues = [];
  const expected = new Map(desired.map((item) => [item.name, item]));
  const known = new Set();
  for (const { name, fields, unique, fingerprint } of registry) {
    // A registry row alone never authorizes dropping an unrelated object.
    if (name !== prefix + digest([ctx.bucket, fields, unique]).slice(0, 20))
      fail("The index registry has an invalid entry.");
    known.add(name);
    if (!physical.has(name)) {
      if (!expected.has(name)) issues.push(name + " is missing. Repair the managed catalog before removal.");
      continue;
    }
    if (digest(physical.get(name)) !== fingerprint) {
      issues.push(name + " changed outside Kimepop. Inspect its definition before continuing.");
      continue;
    }
    const item = { name, fields, unique };
    active.push(item);
    if (!expected.has(name)) drop.push(item);
  }
  for (const name of physical.keys())
    if (!known.has(name)) issues.push(name + " has no ownership record. Kimepop will leave it untouched.");
  for (const item of desired) {
    if (!physical.has(item.name)) create.push(item);
    const fields = Object.keys(item.fields);
    const seen = new Set();
    for (const row of rows) {
      const parts = fields.map((k) => row.value[k] ?? null);
      if (parts.some((v) => v !== null && !["string", "boolean", "number"].includes(typeof v))) {
        issues.push("Correct non-scalar values in " + fields.join(", ") + ".");
        break;
      }
      if (!item.unique || (go && parts.includes(null))) continue;
      const signature = JSON.stringify(parts);
      if (seen.has(signature)) {
        issues.push("Duplicate values in " + fields.join(", ") + ". Correct them before applying.");
        break;
      }
      seen.add(signature);
    }
  }
  const refresh = store.projection ? rows.filter((r) => store.projection(r)).length : 0;
  const result = {
    target,
    driver,
    database: config.database,
    records: rows.length,
    active,
    create,
    drop,
    refresh,
    issues,
  };
  if (!issues.length && (create.length || drop.length || refresh))
    result.approval = digest([
      ctx.source,
      config.uri,
      ctx.bucket,
      result,
      registry,
      rows.map((r) => digest([r.id, r.version])),
    ]);
  return result;
}

async function execute(root, env, action, target, approve) {
  const apply = action === "apply";
  if (!["status", "plan", "apply"].includes(action) || !target || (!apply && approve !== undefined))
    fail("Choose indexes status, plan, or apply MODULE --approve DIGEST.");
  if (
    apply &&
    (!/^[a-f0-9]{64}$/.test(approve || "") ||
      !/^[a-zA-Z0-9_.@-]{1,128}$/.test(env.KIMEPOP_MIGRATION_ACTOR || ""))
  )
    fail("Set KIMEPOP_MIGRATION_ACTOR and approve a current review.");
  try {
    const ctx = context(root, target, env, apply);
    const open =
      ctx.driver === "mongodb"
        ? require("../utils/documentIndexMongo")
        : require("../utils/documentIndexSQL");
    return await open(ctx, async (store) => {
      const plan = await review(ctx, store);
      if (!apply) return plan;
      if (plan.approval !== approve || context(root, target, env, apply).source !== ctx.source)
        fail("The index plan changed since review. Inspect the database again.");
      await store.install(plan);
      const result = await review(ctx, store);
      if (result.issues.length || result.create.length || result.drop.length || result.refresh)
        fail("The catalog changed during installation. Check status before continuing.");
      return { ...result, applied: true };
    });
  } catch (error) {
    if (error instanceof UserError) throw error;
    fail(
      apply
        ? "Index installation could not be verified. Check status and inspect the database before retrying."
        : "Cannot inspect indexes. Check the database connection, migration grants and base schema.",
    );
  }
}
module.exports = async function indexes(action, target, options) {
  const result = await execute(process.cwd(), process.env, action, target, options.approve);
  if (options.json) return console.log(JSON.stringify(result));
  console.log(result.driver, result.database, result.target, result.records, "records");
  for (const op of ["active", "create", "drop"])
    for (const item of result[op])
      console.log(op, item.name, item.unique ? "unique" : "index", JSON.stringify(item.fields));
  if (result.refresh) console.log("Refresh projected keys on", result.refresh, "records.");
  if (result.issues.length) fail(result.issues.join(" "));
  if (result.approval)
    console.log(
      "Back up, pause writes and set KIMEPOP_MIGRATION_ACTOR. Run indexes apply",
      target,
      "--approve",
      result.approval,
    );
  else console.log("Managed indexes verified.");
};
module.exports.execute = execute;
module.exports.indexIdentity = indexIdentity;

module.exports.checkGenerated = checkGenerated;
