// Source-only evidence for the inspector. Native indexes belong to a schema
// revision. Document indexes have an independent, reviewed installation.
const fs = require("node:fs");
const path = require("node:path");
const execute = require("node:util").promisify(require("node:child_process").execFile);
const { parseReport } = require("./migration-report");
const { normalizeEntityName } = require("../templates/core/utils/inflection");
const { indexable, managedIndexes } = require("./web/domain.mjs");
const ownership = require("./source-ownership");
const compiler = require("./index-preview");
const { safeText } = require("./source-inspector");

function modelName(source) {
  return normalizeEntityName(source.spec.name || source.mod.name.split("/").at(-1), source.spec);
}

// Node's diff loads factories, generated rule files and their core imports.
// Implicit inspection may only run the shipped templates. Ownership hashes
// alone cannot establish provenance for an edited file or its dependencies.
function trackedModels({ files, sources }) {
  const hashes = ownership.ownedFiles(files);
  const templates = path.join(__dirname, "../templates");
  const { renderString, generatedBanner } = require("../utils/fs");
  const modelTemplate = fs.readFileSync(path.join(templates, "module/models/__camelSingular__Model.js.ejs"), "utf8");
  const text = (rel) => files.get(rel)?.data.toString("utf8").replace(/\r\n/g, "\n");
  if (sources.size && JSON.parse(text("package.json")).exports !== undefined) return false;
  for (const rel of files.keys()) {
    if (rel.startsWith("src/") && rel.endsWith("/package.json")) return false;
    if (rel.startsWith("src/core/") &&
      text(rel) !== fs.readFileSync(path.join(templates, rel.slice(4)), "utf8").replace(/\r\n/g, "\n"))
      return false;
  }
  for (const [modulePath, source] of sources) {
    const naming = modelName(source);
    const name = naming.modelName;
    if (!/^[A-Za-z]\w*Model$/.test(name)) return false;
    const base = path.posix.dirname(source.rel);
    const model = path.posix.join(base, "models", name + ".js");
    if (!files.has(model) || !ownership.unchanged(hashes, model, files.get(model))) return false;
    if (files.has(model.slice(0, -3)) ||
      text(model) !== renderString(modelTemplate, { camelSingular: naming.camelSingular, Singular: naming.singular }))
      return false;
    const raw = require("../utils/spec").normalizeSpec(source.spec, { modulePath });
    const spec = {
      ...require("../utils/modulePaths").withPaths(raw, modulePath.split("/").length - 1), modulePath,
    };
    const header = generatedBanner("js", path.posix.basename(source.rel));
    for (const [file, generate] of [
      ["schema", require("../generators/schema").generateSchema],
      ["fieldRules", require("../generators/fieldRules").generateFieldRules],
    ]) {
      const target = path.posix.join(base, "_generated", file);
      if (files.has(target) || text(target + ".js") !== header + generate(spec)) return false;
    }
  }
  return true;
}

async function report(cli, stage, design, snapshot) {
  try {
    const env = require("./operation-runtime").toolEnvironment(process.env);
    if (design.runtime === "node") {
      if (!trackedModels(snapshot)) return;
      // Never resolve app dependencies for an automatic, read-only preview.
      // A host without the compiler dependency can still show declared keys.
      env.NODE_PATH = path.dirname(path.dirname(require.resolve("mongoose/package.json")));
    }
    const { stdout } = await execute(cli[0], [...cli.slice(1), "migrate", "diff", "--json"], {
      cwd: stage, env, timeout: 15000, maxBuffer: 4 << 20,
    });
    return parseReport(stdout, design).operations;
  } catch {
    // A legacy plain-text response, a missing dependency, a changed model
    // and malformed output cannot prove a scoped operation or an empty plan.
    return;
  }
}

function visible(source, field) {
  if (!source || source.spec.iam || source.mod.domain === "iam" || source.spec.contextPolicy || source.spec.accessRules?.length ||
    source.mod.lockedViews?.includes("indexes") ||
    /^(?:users?|roles?|permissions?|sessions?|accounts?|credentials?|auth)$/i.test(source.mod.name)) return false;
  if (!field) return true;
  const name = field.split(".")[0];
  const definition = source.spec.fields?.[name];
  const type = typeof definition === "string" ? definition : definition?.type;
  return !source.mod.lockedIndexes?.includes(name) && !definition?.sensitive &&
    !!safeText({ data: Buffer.from(field + " " + (type || "")) });
}

// Never derive names by splitting SQL or relay a free-form CLI message as a
// document operation. Keep each dependency on a visible, local reference.
function logical(operations, state, inspect) {
  const source = state.sources.get(inspect.module);
  const result = [];
  for (const row of operations) {
    if (row.module !== inspect.module) continue;
    const field = row.fields?.[0]?.name;
    if ((inspect.field && inspect.field !== field) || !visible(source, field)) continue;
    const definition = field && source.mod.fields.find((f) => f.name === field);
    if (field && !definition) continue;
    const add = row.operation === (field ? "Add field" : "Add module");
    if (!add && row.operation !== (field ? "Update constraint" : "Update module")) return;
    const target = field ? row.module + "." + field : "module:" + row.module;
    if (row.sql !== (add ? "add " : "require ") + target || row.fields?.length > 1) return;
    const item = { operation: row.operation, module: row.module, ...(field && { field }) };
    if (row.dependsOn?.length) {
      if (definition?.type !== "ref" || row.dependsOn.length !== 1 || row.dependsOn[0] !== definition.arg)
        return;
      if (visible(state.sources.get(definition.arg))) item.dependsOn = [definition.arg];
    }
    result.push(item);
  }
  return result;
}

function publicOperations(operations, state) {
  return operations?.filter((row) => {
    if (/-----BEGIN|:\/\/|bearer\s|password\s*[:=]|[\r\n\0]/i.test(row.sql)) return false;
    if (!row.module) return row.origin === "generated";
    const source = state.sources.get(row.module);
    return visible(source) && (!row.fields || row.fields.every((field) => visible(source, field.name)));
  });
}

function indexes(source, inspect, design, driver, operations) {
  if (!source) return [];
  const { mod } = source;
  const active = new Map(mod.fields.filter((field) => visible(source, field.name) && indexable(field, mod))
    .map((field) => [field.name, field]));
  const declared = [
    ...mod.fields.filter((f) => f.options?.index || f.options?.unique)
      .map((f) => ({ fields: { [f.name]: 1 }, unique: !!f.options.unique })),
    ...(mod.behavior?.indexes || []).map((i) => ({ fields: i.fields, unique: !!i.options?.unique })),
  ];
  const output = [];
  for (const { fields, unique } of declared) {
    if (inspect.field && !Object.hasOwn(fields, inspect.field)) continue;
    const columns = Object.entries(fields).map(([field, direction]) => ({ field, direction }));
    if (!columns.length || columns.some((c) => !active.has(c.field))) continue;
    const row = { fields, unique };
    output.push(row);
    if (driver === "mongodb") continue;
    const query = { name: design.name, runtime: design.runtime, database: driver, module: mod.name, unique, columns };
    if (!compiler.valid(query)) continue;
    if (managedIndexes(design.runtime + ":" + driver)) {
      const collection = design.runtime === "node" ? modelName(source).camelSingular : undefined;
      row.sql = compiler.managed(query, collection).sql;
      continue;
    }
    // A native single-field index is not equivalent to a one-column composite.
    // Only a matching statement in the compiler's actual diff is evidence.
    const matches = operations?.filter((op) =>
      op.module === mod.name && op.operation === "Create index" && op.origin === "declared" &&
      op.unique === unique && op.fields?.length === columns.length &&
      op.fields.every((f, i) => f.name === columns[i].field && f.direction === (columns[i].direction === -1 ? "DESC" : "ASC")) &&
      /^CREATE (?:UNIQUE )?INDEX IF NOT EXISTS kp_[a-f0-9]+ ON kp_records [^;]+;?$/.test(op.sql));
    if (matches?.length === 1) row.sql = matches[0].sql;
  }
  return output;
}

function projection(design, inspect, before, after) {
  const prior = before.sources.get(inspect.module);
  const staged = after.sources.get(inspect.module);
  if (design.enterprise || !visible(staged, inspect.field) || (prior && !visible(prior, inspect.field))) return {};
  const driver = design.runtime === "go" ? design.database : design.nodeDatabase;
  const saved = publicOperations(before.operations, before);
  const proposed = publicOperations(after.operations, after);
  const result = {
    indexPlan: {
      driver, sourceOnly: true,
      saved: indexes(prior, inspect, design, driver, saved),
      proposed: indexes(staged, inspect, design, driver, proposed),
    },
  };
  if (saved && proposed) {
    if (design.runtime === "go" && !["mysql", "mongodb"].includes(driver)) {
      result.delta = require("./change-review").delta(saved.map((op) => op.sql), proposed.map((op) => op.sql));
    } else {
      const old = logical(saved, before, inspect);
      const next = logical(proposed, after, inspect);
      if (old && next) result.logical = { saved: old, proposed: next };
    }
  }
  return result;
}

module.exports = { projection, report };
