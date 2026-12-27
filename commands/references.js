// Optional SQLite migration for public, scalar references within one Node
// service. Project IDs are stored inside the document, separately from _id.
// Virtual columns expose only those keys and require no payload rewrite.
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const { UserError } = require("../utils/project");
const { normalizeEntityName } = require("../templates/core/utils/inflection");
const { details } = require("../gui/database");
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const fail = (message) => {
  throw new UserError(message);
};
const identifier = (name) => typeof name === "string" && /^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(name);

const privateName =
  /password|passphrase|credential|token|secret|authorization|encrypted|sensitive|recoverycode|^otp$|cookie|verifier/i;
function definitions(root, target) {
  const { design, sources, go } = require("../gui/project").describeSource(root);
  if (go || design.enterprise || design.nodeDatabase !== "sqlite")
    fail("Choose a Node.js service with a dedicated SQLite database.");
  function owner(key) {
    const entry = sources.get(key);
    if (
      !entry ||
      !identifier(key) ||
      entry.spec.domain === "iam" ||
      entry.spec.recordScope ||
      entry.spec.iam ||
      entry.spec.contextPolicy ||
      entry.spec.accessRules?.length ||
      privateName.test(key) ||
      Object.keys(entry.spec.fields).some((k) => /^(tenant_?id|tenant|kpTenant)$/i.test(k)) ||
      entry.mod.lockedViews?.includes("permissions") ||
      (entry.mod.service && entry.mod.service !== design.name) ||
      /^(users?|roles?|permissions?|sessions?|accounts?|credentials?|auth)$/i.test(key)
    )
      fail("Choose a public business module in this service.");
    require("./indexes").checkGenerated(root, entry, false);
    const { name, singular, plural } = entry.spec;
    const { camelSingular: bucket, idField } = normalizeEntityName(name, { singular, plural });
    if (
      !identifier(bucket) ||
      !identifier(idField) ||
      privateName.test(bucket) ||
      Object.hasOwn(entry.spec.fields, idField)
    )
      fail("Check the module identifier.");
    return { bucket, idField, entry };
  }
  const from = owner(target);
  const prefix = "kp_fk_" + digest([design.name, target]).slice(0, 16) + "_";
  const fields = [];
  for (const field of from.entry.mod.fields) {
    if (field.type !== "ref" || field.array || !identifier(field.name) || !identifier(field.arg)) continue;
    const raw = from.entry.spec.fields[field.name];
    if (
      !raw ||
      raw.internal ||
      raw.sensitive ||
      raw.inList === false ||
      privateName.test(field.name) ||
      raw.inputOnly ||
      raw.classification ||
      raw.readPermission ||
      raw.writePermission ||
      raw.mask ||
      raw.check === false ||
      raw.onDelete === "allow" ||
      raw.parent
    )
      continue;
    const to = owner(field.arg);
    const pk = "kp_pk_" + digest([design.name, to.bucket, to.idField]).slice(0, 20);
    const fk = prefix + digest(field.name).slice(0, 16);
    const column = (name, bucket, key) =>
      name +
      " TEXT GENERATED ALWAYS AS (CASE WHEN collection='" +
      bucket +
      "' THEN json_extract(payload,'$." +
      key +
      "') END) VIRTUAL";
    fields.push({
      name: fk,
      field: field.name,
      to: field.arg,
      bucket: to.bucket,
      key: to.idField,
      pk,
      parent: column(pk, to.bucket, to.idField),
      unique: "CREATE UNIQUE INDEX " + pk + "_idx ON kp_documents(" + pk + ")",
      child:
        column(fk, from.bucket, field.name) +
        " REFERENCES kp_documents(" +
        pk +
        ") ON DELETE RESTRICT ON UPDATE RESTRICT",
    });
  }
  return { bucket: from.bucket, prefix, fields, source: digest([from.entry.spec, fields]) };
}

function execute(root, env, action, target, approval) {
  const apply = action === "apply";
  if (!["plan", "status", "apply"].includes(action) || (!apply && approval !== undefined))
    fail("Choose references plan, status or apply.");
  if (
    apply &&
    (!/^[a-zA-Z0-9_.@-]{1,128}$/.test(env.KIMEPOP_MIGRATION_ACTOR || "") ||
      !/^[a-f0-9]{64}$/.test(approval || ""))
  )
    fail("Set KIMEPOP_MIGRATION_ACTOR and approve the current plan.");
  if (env.KIMEPOP_TENANT_MODE !== undefined || env.TENANT_ID || (env.DB_DRIVER && env.DB_DRIVER !== "sqlite"))
    fail("Use a dedicated SQLite database outside tenant mode.");
  const config = details("sqlite", env.DATABASE_URL, root);
  const decl = definitions(root, target);
  const info = fs.lstatSync(config.file, { bigint: true, throwIfNoEntry: false });
  if (!info?.isFile()) fail("Choose an existing SQLite file.");
  let db;
  try {
    db = new (require("node:sqlite").DatabaseSync)(config.file, {
      readOnly: !apply,
      enableForeignKeyConstraints: true,
    });
    db.exec(apply ? "BEGIN IMMEDIATE" : "BEGIN");
    if (
      db.prepare("PRAGMA foreign_keys").get().foreign_keys !== 1 ||
      db.prepare("SELECT payload FROM kp_documents WHERE collection='_control' AND record='write'").get()
        ?.payload !== "1"
    )
      fail("Initialize the managed database before reviewing references.");
    function inspect() {
      const catalog = db
        .prepare("SELECT name,sql FROM sqlite_schema WHERE tbl_name='kp_documents' ORDER BY name")
        .all();
      const table = catalog.find((e) => e.name === "kp_documents").sql;
      const columns = new Set(
        db
          .prepare("PRAGMA table_xinfo(kp_documents)")
          .all()
          .map((c) => c.name),
      );
      const keys = db.prepare("PRAGMA foreign_key_list(kp_documents)").all();
      const create = [],
        active = [],
        issues = [],
        statements = new Set();
      if ([...columns].some((c) => c.startsWith(decl.prefix) && !decl.fields.some((f) => f.name === c)))
        issues.push("A previously installed reference changed. Review its removal with the database owner.");
      let records = 0;
      const hash = createHash("sha256");
      for (const bucket of new Set([decl.bucket, ...decl.fields.map((f) => f.bucket)])) {
        for (const row of db
          .prepare("SELECT record,payload FROM kp_documents WHERE collection=? ORDER BY record")
          .iterate(bucket)) {
          hash.update(JSON.stringify([bucket, row.record, row.payload]));
          if (bucket === decl.bucket) records++;
        }
      }
      const targets = new Map();
      for (const f of decl.fields) {
        const item = { name: f.name, field: f.field, to: f.to };
        const idx = catalog.find((c) => c.name === f.pk + "_idx");
        const parent = columns.has(f.pk);
        const installed = keys.filter((k) => k.from === f.name);
        if (parent ? !table.includes(f.parent) || idx?.sql !== f.unique : !!idx)
          issues.push("The installed target key differs from the saved declaration.");
        if (columns.has(f.name)) {
          const key = installed[0];
          if (
            !parent ||
            installed.length !== 1 ||
            key.table !== "kp_documents" ||
            key.to !== f.pk ||
            key.on_delete !== "RESTRICT" ||
            key.on_update !== "RESTRICT" ||
            !table.includes(f.child)
          )
            issues.push("Check the installed foreign key for " + f.field + ".");
          else active.push(item);
        } else {
          if (!parent) {
            statements.add("ALTER TABLE kp_documents ADD COLUMN " + f.parent);
            statements.add(f.unique);
          }
          statements.add("ALTER TABLE kp_documents ADD COLUMN " + f.child);
          create.push(item);
        }
        // Do not send row data or identifiers to the browser or command output.
        if (!targets.has(f.pk)) {
          const ids = new Set();
          for (const row of db
            .prepare("SELECT payload FROM kp_documents WHERE collection=?")
            .iterate(f.bucket)) {
            const id = JSON.parse(row.payload)[f.key];
            if (typeof id !== "string" || !id || ids.has(id)) {
              issues.push("Check missing or duplicate target IDs in " + f.to + ".");
              break;
            }
            ids.add(id);
          }
          targets.set(f.pk, ids);
        }
        const ids = targets.get(f.pk);
        for (const row of db
          .prepare("SELECT payload FROM kp_documents WHERE collection=?")
          .iterate(decl.bucket)) {
          const value = JSON.parse(row.payload)[f.field];
          if (value != null && !ids.has(value)) {
            issues.push("Resolve orphaned references in " + f.field + " before applying.");
            break;
          }
        }
      }
      if (db.prepare("PRAGMA foreign_key_check(kp_documents)").get())
        issues.push("Resolve existing foreign key violations.");
      const token = digest([
        config.file,
        String(info.dev),
        String(info.ino),
        String(info.birthtimeNs),
        decl.source,
        hash.digest("hex"),
        catalog,
      ]);
      return {
        statements,
        result: {
          driver: "sqlite",
          database: config.database,
          target,
          records,
          create,
          active,
          drop: [],
          issues,
          ...(create.length && !issues.length ? { approval: token } : {}),
        },
      };
    }
    let { result, statements } = inspect();
    if (apply) {
      if (result.approval !== approval || definitions(root, target).source !== decl.source)
        fail("The foreign key plan changed since review. Inspect the database again.");
      for (const sql of statements) db.exec(sql);
      result = inspect().result;
      if (result.issues.length || result.create.length)
        fail("Could not verify every foreign key. No changes were committed.");
      result.applied = true;
    }
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (error instanceof UserError) throw error;
    fail("Cannot verify SQLite foreign keys. Check the database and the saved service declarations.");
  } finally {
    db?.close();
  }
}

module.exports = (action, target, options) =>
  console.log(JSON.stringify(execute(process.cwd(), process.env, action, target, options.approve)));
module.exports.execute = execute;
