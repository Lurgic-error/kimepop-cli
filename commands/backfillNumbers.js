// Administrative command. The browser can select only a field from a trusted
// project. Credentials, model code and database connections stay in this process.
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const { isDeepStrictEqual } = require("node:util");
const { resolveProject, resolveModule, loadModuleSpec, UserError } = require("../utils/project");
const { numberKey, series, tracked } = require("../templates/core/utils/numbering");

const table = "kp_documents";
const limit = 10000;
const fail = (message) => {
  throw new UserError(message);
};
const object = (value) => value && typeof value === "object" && !Array.isArray(value);
const safeText = (value) =>
  typeof value === "string" && value.length > 0 && value.length <= 512 && !/[\x00-\x1f\x7f]/.test(value);

function decide(row, n, initial) {
  if (n.voidOn && row.status === n.voidOn) return "void";
  if (row.status === "archived" && (n.reserveUntil || n.voidOn)) return null;
  if (!n.reserveUntil || row.status === n.reserveUntil) return "issued";
  return row.status === initial ? "reserved" : null;
}

async function review(store, context, approve, actor) {
  const { target, driver, spec, field, identity } = context;
  const { name, numbering: n } = field;
  const first = n.start || 1;
  const plan = {
    target,
    driver,
    database: context.database,
    changes: 0,
    skipped: 0,
    applied: 0,
    rows: [],
    counters: [],
    issues: [],
    approval: "",
  };
  const records = await store.records();
  if (records.length > limit) fail("More than 10,000 records. Use a reviewed offline migration.");
  const entries = await store.entries();
  const byId = new Map(),
    refs = new Set(),
    groups = new Map(),
    pending = [];
  const snapshot = [identity, target, n, spec.statuses, spec.initialStatus, records, entries];
  for (const entry of entries) {
    const { kind, recordId, reference, version, _id } = entry;
    const key = { allocation: reference, owner: recordId, transition: [recordId, version] }[kind];
    if (!key || _id !== numberKey([spec.modulePath, name, kind, key])) plan.issues.push("Invalid register entry.");
    if (!byId.has(recordId)) byId.set(recordId, []);
    byId.get(recordId).push(entry);
  }
  const seen = new Set();
  for (const { row, key } of records) {
    const id = row[spec.naming.idField],
      reference = row[name];
    const item = {
      status: spec.statuses?.includes(row.status) ? row.status : "",
      id: safeText(id) ? id : "—",
      reference: safeText(reference) ? reference : "—",
      state: "—",
      action: "Blocked",
    };
    plan.rows.push(item);
    const block = (msg) => plan.issues.push(item.id + " · " + msg);
    if (
      !safeText(id) ||
      seen.has(id) ||
      !Number.isSafeInteger(row.version) ||
      row.version < 1 ||
      row.version >= Number.MAX_SAFE_INTEGER ||
      (row.metadata != null && !object(row.metadata)) ||
      (row.metadata?.numberStates != null && !object(row.metadata.numberStates))
    ) {
      block("Invalid identity, revision or metadata.");
      continue;
    }
    seen.add(id);
    if (!safeText(reference) || refs.has(reference)) {
      block("Missing or duplicate number.");
      continue;
    }
    refs.add(reference);
    let pattern, counter;
    try {
      if (!row.createdAt && /\{(month|year|fiscalYear)\}/.test(n.format)) throw Error();
      const date = /\{(month|year|fiscalYear)\}/.test(n.format) ? new Date(row.createdAt).toISOString() : "";
      ({ pattern, key: counter } = series(spec.modulePath, field, row, date));
    } catch {
      block("Invalid scope or creation date.");
      continue;
    }
    const [before, after] = pattern.split("{number}");
    const value = Number(reference.slice(before.length, reference.length - after.length));
    if (
      !Number.isSafeInteger(value) ||
      value < first ||
      value >= Number.MAX_SAFE_INTEGER ||
      reference !== before + String(value).padStart(n.width || 0, "0") + after
    ) {
      block("Number does not match the configured series.");
      continue;
    }
    if (!groups.has(counter)) groups.set(counter, { pattern, max: 0, count: 0 });
    const group = groups.get(counter);
    group.max = Math.max(group.max, value);
    group.count++;
    const history = byId.get(id) || [];
    byId.delete(id);
    const prior = row.metadata?.numberStates?.[name];
    if (prior !== undefined || history.length) {
      const events = history.filter((e) => e.kind !== "owner").sort((a, b) => a.version - b.version);
      if (
        !["issued", "reserved", "void"].includes(prior) ||
        history.some((e) => e.reference !== reference) ||
        history.filter((e) => e.kind === "owner").length !== 1 ||
        events[0]?.kind !== "allocation" ||
        events.some(
          (e, i) =>
            !Number.isSafeInteger(e.version) ||
            e.version < 1 ||
            !["reserved", "issued", "void"].includes(e.state) ||
            (i &&
              (e.version <= events[i - 1].version ||
                events[i - 1].state === "void" ||
                e.state === "reserved" ||
                e.state === events[i - 1].state)),
        ) ||
        events.at(-1).state !== prior ||
        events.at(-1).version > row.version
      ) {
        block("State and register disagree.");
        continue;
      }
      item.state = prior;
      item.action = "Skip";
      plan.skipped++;
      continue;
    }
    const state = decide(row, n, spec.initialStatus);
    if (!state || (spec.statuses?.length && !spec.statuses.includes(row.status))) {
      block("Review ambiguous status before backfilling.");
      continue;
    }
    item.state = state;
    item.action = "Register";
    pending.push({ key, row, id, reference, state });
  }
  if (byId.size) plan.issues.push("Register contains unmatched owners.");
  const advances = [];
  for (const [key, { pattern, max, count }] of groups) {
    const old = await store.counter(key);
    snapshot.push([key, old]);
    const high = max - first + 1;
    if (
      (old && (!Number.isSafeInteger(old.value) || old.value < 0 || (old.start != null && old.start !== first))) ||
      (n.gapless && (high !== count || old?.value > high))
    ) {
      plan.issues.push("Check gaps, counter or start for " + pattern + ".");
      continue;
    }
    const value = Math.max(high, old?.value || 0);
    if (value + first > Number.MAX_SAFE_INTEGER) {
      plan.issues.push("Sequence limit exceeded.");
      continue;
    }
    if (value !== old?.value || old.start == null) {
      plan.counters.push({ pattern, next: String(value + first) });
      advances.push({ key, value, start: first });
    }
  }
  plan.changes = pending.length;
  if (!pending.length && advances.length) plan.issues.push("Review counter drift on registered records.");
  if (!plan.issues.length && pending.length) plan.approval = numberKey([...snapshot, plan]);
  if (!approve) return plan;
  if (!plan.approval || plan.approval !== approve) fail("Blocked or changed since review. Preview again.");
  const now = new Date();
  for (const update of advances) await store.advance(update);
  for (const { key, row, id, reference, state } of pending) {
    const version = row.version + 1;
    const entry = {
      recordId: id,
      reference,
      state,
      version,
      status: row.status,
      actorId: actor,
      reason: "Number backfill",
      occurredAt: now.toISOString(),
      approval: approve,
    };
    await store.append("allocation", reference, entry);
    await store.append("owner", id, { recordId: id, reference });
    await store.save(key, row, {
      version,
      lastModifiedAt: now,
      lastModifiedBy: { userId: actor },
      metadata: { ...row.metadata, numberStates: { ...row.metadata?.numberStates, [name]: state } },
    });
  }
  plan.applied = pending.length;
  plan.approval = "";
  return plan;
}

function adapter(ctx, tx, db, session) {
  const { spec, field, model } = ctx;
  const module = spec.modulePath;
  const collection = model.modelName;
  const bucket = model.collection.name;
  const where = { module, field: field.name };
  const query = (collection, record) => tx(table).where({ collection, record });
  return {
    async formulaScope() {
      const ledger = require("../templates/core/db/revisions");
      const events = tx ? await ledger.historySQL(tx) : await ledger.historyMongo(db, session);
      return require("./migrate").formulaScope(resolveProject(), events);
    },
    async records() {
      if (tx)
        return (
          await tx(table)
            .where({ collection })
            .orderBy("record")
            .limit(limit + 1)
        ).map(({ record, payload }) => ({ key: record, row: JSON.parse(payload) }));
      return (
        await db
          .collection(bucket)
          .find({}, { session })
          .sort({ _id: 1 })
          .limit(limit + 1)
          .toArray()
      ).map((row) => ({ key: row._id, row }));
    },
    async entries() {
      if (!tx) return db.collection("_kp_number_register").find(where, { session }).sort({ _id: 1 }).toArray();
      return (await tx(table).where({ collection: "_number_register" }).orderBy("record"))
        .map(({ record, payload }) => ({ ...JSON.parse(payload), _id: record }))
        .filter((e) => e.module === module && e.field === field.name);
    },
    async counter(key) {
      if (!tx) return db.collection("_kp_sequences").findOne({ _id: key }, { session });
      const value = await query("_sequences", key).first();
      const start = await query("_sequence_start", key).first();
      return value || start ? { value: Number(value?.payload), start: start && Number(start.payload) } : null;
    },
    async advance({ key, value, start }) {
      if (!tx)
        return db
          .collection("_kp_sequences")
          .updateOne({ _id: key }, { $set: { value, start } }, { upsert: true, session });
      for (const [collection, next] of [
        ["_sequences", value],
        ["_sequence_start", start],
      ]) {
        await tx(table)
          .insert({ collection, record: key, payload: String(next) })
          .onConflict(["collection", "record"])
          .merge(["payload"]);
      }
    },
    async append(kind, key, entry) {
      const record = numberKey([module, field.name, kind, key]);
      const data = { kind, ...where, ...entry };
      if (tx) return tx(table).insert({ collection: "_number_register", record, payload: JSON.stringify(data) });
      return db.collection("_kp_number_register").insertOne({ _id: record, ...data }, { session });
    },
    async audit(entry) {
      if (tx) return tx(table).insert({ collection: "auditLog", record: entry.auditId, payload: JSON.stringify({...entry,_id:entry.auditId}) });
      return db.collection("auditlogs").insertOne(entry, { session });
    },
    async save(key, row, set) {
      const changed = tx
        ? await query(collection, key).update({ payload: JSON.stringify({ ...row, ...set }) })
        : (await db.collection(bucket).updateOne({ _id: key, version: row.version }, { $set: set }, { session }))
            .matchedCount;
      if (changed !== 1) fail("Record changed. Preview again.");
    },
  };
}

async function backfill(target, { approve, dryRun, recalculate }, inspect = review) {
  const guided = inspect !== review;
  if (guided && !/^[a-z][a-z0-9]*$/i.test(target)) fail("Choose one top-level module.");
  if (!guided)
  if (!/^[a-z][a-z0-9]*(?:\/[a-z][a-z0-9]*)?\.[a-z][a-z0-9_]*$/i.test(target)) fail("Use module.field.");
  if (approve !== undefined && (dryRun || !/^[a-f0-9]{64}$/.test(approve))) fail("Use the exact preview digest.");
  const [name, key] = target.split(".");
  const project = resolveProject();
  const { moduleDir } = resolveModule(name, project);
  const spec = loadModuleSpec(project, moduleDir);
  const field = guided ? {} : spec.fields.find((f) => f.name === key);
  if (spec.modulePath !== name || (!guided && (field?.type !== "sequence" || !tracked(field.numbering))))
    fail("Enable tracking on this sequence and regenerate first.");
  if (!fs.existsSync(path.join(project.coreDir, "db/numberRegister.js"))) fail("Upgrade the framework first.");
  const local = createRequire(path.join(project.root, "package.json"));
  if (process.env.KIMEPOP_TENANT_MODE === undefined) local("dotenv").config({ path: path.join(project.root, ".env"), quiet: true });
  const actor = process.env.KIMEPOP_MIGRATION_ACTOR?.trim();
  if (approve && !/^[a-z0-9_.@-]{1,128}$/i.test(actor || ""))
    fail("Set KIMEPOP_MIGRATION_ACTOR to the operator ID.");
  const driver = local("./package.json").kimepop?.database || "mongodb";
  const model = require(path.join(moduleDir, "models", spec.naming.modelName))[spec.naming.modelName];
  const installed = model.schema.$kimepop;
  if (guided) {
    const schema = fs.readFileSync(path.join(moduleDir, "_generated/schema.js"), "utf8");
    if (!schema.trim().endsWith(require("../generators/schema").generateSchema(spec).trim()))
      fail("Regenerate the module before migrating fields.");
  } else if (
    installed?.module !== name ||
    !isDeepStrictEqual(installed.fields.find((f) => f.name === key)?.numbering, field.numbering) ||
    !isDeepStrictEqual(model.schema.path("status")?.enumValues || [], spec.statuses || [])
  )
    fail("Regenerate the module before backfilling.");
  const uri =
    driver === "mongodb" ? process.env.MONGO_URI : process.env.DATABASE_URL || (process.env.KIMEPOP_TENANT_MODE === undefined && driver === "sqlite" && "app.db");
  if (!uri || (driver === "sqlite" && !fs.existsSync(uri))) fail("Configure an existing project database first.");
  const identity = [project.root, driver, model.collection.name];
  const ctx = { target, driver, field, spec, model, identity };
  if (guided && recalculate) {
    const name = spec.naming.camelSingular;
    const read = file => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    const { isUntouched } = require("../utils/state");
    for (const rel of ["policies/index.js", "policies/"+name+".policy.js", "entities/index.js", "entities/"+name+".js"]) {
      const file = path.join(moduleDir, rel);
      if (!isUntouched(project.root,path.relative(project.root,file),read(file)))
        fail("Edited policies or entity hooks require a custom migration.");
    }
    const generated = read(path.join(moduleDir,"_generated/fieldRules.js"));
    if (!generated.trim().endsWith(require("../generators/fieldRules").generateFieldRules(spec).trim()))
      fail("Regenerate the module before recalculating.");
    for (const file of ["formulas.js","fieldValues.js"]) {
      if (read(path.join(project.coreDir,"utils",file)).trim() !== read(path.join(__dirname,"../templates/core/utils",file)).trim())
        fail("Upgrade the formula runtime before recalculating.");
    }
    const source = require("../utils/project").findSpecFile(moduleDir);
    ctx.raw = require.cache[require.resolve(source)]?.exports;
    if(!ctx.raw) fail("Regenerate the module before recalculating.");
  }
  if (driver === "mongodb") {
    const client = new (local("mongoose").mongo.MongoClient)(uri, { serverSelectionTimeoutMS: 8000 });
    try {
      await client.connect();
      const db = client.db();
      ctx.database = db.databaseName;
      identity.push(client.options.hosts.map(String), db.databaseName);
      const hello = await db.admin().command({ hello: 1 });
      if (!hello.setName && hello.msg !== "isdbgrid") fail("MongoDB requires a replica set or mongos.");
      return await client.withSession((session) =>
        session.withTransaction(() => inspect(adapter(ctx, null, db, session), ctx, approve, actor), {
          readConcern: { level: "snapshot" },
          writeConcern: { w: "majority" },
        }),
      );
    } finally {
      await client.close();
    }
  }
  if (driver === "sqlite") {
    identity.push(fs.realpathSync(uri));
    ctx.database = path.basename(uri);
  } else {
    const location = new URL(uri);
    identity.push(location.host, location.pathname);
    ctx.database = location.host + location.pathname;
  }
  const sql = local("./src/core/db/sql");
  const config = { driver, uri, mysqlPublicKey: process.env.MYSQL_SERVER_PUBLIC_KEY_FILE };
  if (approve) {
    await sql.connect(config);
    try {
      return await sql.transaction((tx) => inspect(adapter(ctx, tx), ctx, approve, actor));
    } finally {
      await sql.disconnect();
    }
  }
  // Preview must never take the adapter's UPDATE-based write guard.
  const connection =
    driver === "sqlite"
      ? { filename: uri, readonly: true, fileMustExist: true }
      : driver === "mysql" && config.mysqlPublicKey
        ? { uri, serverPublicKey: fs.readFileSync(config.mysqlPublicKey, "utf8") }
        : uri;
  const db = local("knex")({
    client: { postgres: "pg", mysql: "mysql2", sqlite: "better-sqlite3" }[driver],
    connection,
    useNullAsDefault: driver === "sqlite",
  });
  try {
    return await db.transaction(
      (tx) => inspect(adapter(ctx, tx), ctx, null, null),
      driver === "sqlite"
        ? {}
        : driver === "mysql"
          ? { readOnly: true }
          : { isolationLevel: "repeatable read", readOnly: true },
    );
  } finally {
    await db.destroy();
  }
}

module.exports = async (target, options) => {
  let plan;
  try {
    plan = await backfill(target, options);
  } catch (error) {
    if (error instanceof UserError) throw error;
    fail("Cannot verify backfill. Check dependencies, database and permissions. Preview again before retrying.");
  }
  if (options.json) return console.log(JSON.stringify(plan));
  console.log(
    plan.driver,
    JSON.stringify(plan.database),
    plan.target,
    options.approve ? "Applied" : "Preview",
    plan.changes,
    "changes,",
    plan.skipped,
    "unchanged",
  );
  console.table(plan.rows);
  for (const counter of plan.counters) console.log("Next", JSON.stringify(counter.pattern), counter.next);
  for (const issue of plan.issues) console.log("Blocked", JSON.stringify(issue));
  if (plan.approval)
    console.log(
      "After backup and pausing writes, set KIMEPOP_MIGRATION_ACTOR and run\nkimepop backfill-numbers " +
        target +
        " --approve " +
        plan.approval,
    );
  if (plan.issues.length) process.exitCode = 1;
};

module.exports.withStore = backfill;
