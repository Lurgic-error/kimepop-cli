// Build a self-contained administration client for one service. No database
// credentials, issuer settings or private declarations belong in this bundle.
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");

const supported = new Set([
  "string",
  "text",
  "integer",
  "number",
  "email",
  "phone",
  "url",
  "boolean",
  "enum",
  "decimal",
  "percentage",
  "dateOnly",
  "timestamp",
]);
// A profile narrows the generated manifest, never the service's own policy.
// Validate against the already-public surface before creating a directory.
function profileModules(modules, profile) {
  if (profile === undefined) return modules;
  const object = (item, keys) =>
    item &&
    typeof item === "object" &&
    !Array.isArray(item) &&
    Object.keys(item).every((k) => keys.includes(k));
  const unique = (items) => Array.isArray(items) && items.length > 0 && new Set(items).size === items.length;
  if (
    !object(profile, ["version", "registers"]) ||
    profile.version !== 1 ||
    !Array.isArray(profile.registers) ||
    !profile.registers.length
  )
    throw Error("Use administration profile version 1 with at least one register.");
  const available = new Map(modules.map((m) => [m.name, m]));
  return profile.registers.map((entry) => {
    if (!object(entry, ["name", "fields", "actions", "updateFields"]) || !available.has(entry.name))
      throw Error("Choose distinct register names from the generated application.");
    const m = available.get(entry.name);
    available.delete(entry.name);
    const fieldsByName = new Map(m.fields.map((f) => [f.name, f]));
    if (!unique(entry.fields) || entry.fields.some((name) => !fieldsByName.has(name)))
      throw Error("Choose distinct public fields in each register.");
    const allowed = new Set(["list", "query", "design"]);
    for (const key of ["find", "update", "create", "batch", "uploadFile", "downloadFile"])
      if (m[key]) allowed.add(key);
    if (m.files) allowed.add("listFiles");
    if (!unique(entry.actions) || entry.actions.some((action) => !allowed.has(action)))
      throw Error("Choose only supported administration actions.");
    const has = (action) => entry.actions.includes(action);
    if (
      !has("list") ||
      ((has("update") || has("listFiles")) && !has("find")) ||
      (has("batch") && !has("update")) ||
      ((has("downloadFile") || has("uploadFile")) && !has("listFiles"))
    )
      throw Error("Check the administration action dependencies.");
    const selected = entry.fields.map((name) => fieldsByName.get(name));
    if (has("create") && m.fields.some((f) => f.required && !selected.includes(f)))
      throw Error("Include every required input to enable creation.");
    const writable = selected.filter((f) => f.writable).map((f) => f.name);
    const updates = entry.updateFields === undefined ? writable : entry.updateFields;
    if (
      has("update")
        ? !unique(updates) || updates.some((name) => !writable.includes(name))
        : entry.updateFields !== undefined
    )
      throw Error("Choose writable register fields for updates.");
    return {
      ...m,
      fields: selected.map((f) => ({ ...f, writable: has("update") && updates.includes(f.name) })),
      find: has("find"),
      create: has("create"),
      update: has("update"),
      batch: has("batch"),
      design: has("design"),
      query: has("query"),
      files: has("listFiles"),
      uploadFile: has("uploadFile"),
      downloadFile: has("downloadFile"),
    };
  });
}

async function adminManifest(raw, profile) {
  const { readDesign, plan, moduleNaming } = await import("../gui/web/design.mjs");
  const { documentColumn } = await import("../gui/web/domain.mjs");
  const { publicName } = await import("../gui/web/public-field-name.mjs");
  const design = readDesign(raw);
  plan(design);
  if (design.modules.some((m) => m.service && m.service !== design.name))
    throw Error("Generate administration from the design for a single service.");
  const modules = [];
  for (const m of design.modules) {
    const b = m.behavior || {};
    const permits = (op) => !b.actions || b.actions.includes(op);
    if (!permits("list") || !publicName(m.name) || m.domain === "iam" || m.lockedViews?.includes("endpoints"))
      continue;
    const { path: route, key, plural } = moduleNaming(m);
    const fields = [];
    let complete = true;
    for (const f of m.fields) {
      const o = f.options || {};
      if (
        !supported.has(f.type) ||
        !documentColumn(f, m) ||
        !publicName(f.name) ||
        f.sensitive ||
        o.sensitive ||
        b.computed?.[f.name] ||
        o.mutableWhen ||
        o.requiredWhen ||
        f.name === key ||
        Object.hasOwn(Object.prototype, f.name)
      ) {
        if (f.required || o.requiredWhen) complete = false;
        continue;
      }
      const { name, type, required } = f;
      const field = { name, type, required, writable: o.updatable !== false && !f.immutable };
      for (const rule of ["min", "max", "minLength", "maxLength"]) {
        if (o[rule] !== undefined) field[rule] = o[rule];
      }
      if (type === "enum") field.values = f.arg.split(",");
      fields.push(field);
    }
    if (!fields.length) continue;
    const find = permits("find");
    modules.push({
      name: plural,
      key,
      path: "/api/v1/" + (b.basePath || route),
      find,
      design: true,
      query: true,
      files: Boolean(find && b.files),
      uploadFile: Boolean(find && b.files),
      downloadFile: Boolean(find && b.files),
      batch: b.bulk !== false && find && permits("update"),
      fields,
      create: complete && permits("create"),
      update: find && permits("update") && fields.some((f) => f.writable),
      replay: Boolean(b.idempotencySeconds),
    });
  }
  if (!modules.length) throw Error("Choose a module with List enabled and public scalar fields.");
  const manifest = {
    version: 1,
    name: design.name,
    runtime: design.runtime,
    modules: profileModules(modules, profile),
  };
  manifest.revision = createHash("sha256").update(JSON.stringify(manifest)).digest("hex");
  return manifest;
}

async function generateAdmin(input, directory, profileFile) {
  if (!input || !directory) throw Error("Specify a design file and a new output directory.");
  if ((await fs.stat(input)).size > 16 * 1024 * 1024) throw Error("Choose a design up to 16 MiB.");
  let profile;
  if (profileFile !== undefined) {
    if ((await fs.stat(profileFile)).size > 16 * 1024 * 1024) throw Error("Choose a profile up to 16 MiB.");
    const raw = await fs.readFile(profileFile, "utf8");
    try {
      profile = JSON.parse(raw);
    } catch {
      throw Error("Check the administration profile JSON.");
    }
  }
  const manifest = await adminManifest(await fs.readFile(input, "utf8"), profile);
  const templates = path.join(__dirname, "..", "templates");
  const base = path.join(templates, "admin");
  const files = new Map();
  for (const file of [
    "index.html",
    "admin.mjs",
    "i18n.mjs",
    "messages.json",
    "regional.json",
    "admin.css",
    "controls.mjs",
    "layout.mjs",
    "components.mjs",
    "batch.mjs",
    "attachments.mjs",
    "query.mjs",
    "query.css",
  ])
    files.set(file, await fs.readFile(path.join(base, file)));
  files.set("queryset.mjs", await fs.readFile(path.join(templates, "core/utils/query.mjs")));
  files.set("admin.json", JSON.stringify(manifest, null, 2) + "\n");
  files.set("layout.json", "{}\n");
  await fs.mkdir(directory);
  for (const [name, content] of files)
    await fs.writeFile(path.join(directory, name), content, { flag: "wx" });
  return manifest;
}
module.exports = { generateAdmin, adminManifest };
if (require.main === module)
  generateAdmin(...process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
