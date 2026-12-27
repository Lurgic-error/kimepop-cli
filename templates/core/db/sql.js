// SQL document adapter for bounded collections. The generated schema still
// owns casting and validation. No MongoDB connection or driver query is used.
const { AsyncLocalStorage } = require("node:async_hooks");
const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { narrow } = require("./indexKey");
const current = new AsyncLocalStorage();
const rollbackOnly = new WeakSet();
const table = "kp_documents";
const lock = { collection: "_control", record: "write" };
let pool, engine, sqliteFile;

async function connect({ driver, uri, mysqlPublicKey }, migrate = false) {
  const client = { postgres: "pg", mysql: "mysql2", sqlite: "better-sqlite3" }[driver];
  if (!client || !uri) throw Error("Set DATABASE_URL for " + driver);
  let connection = driver === "sqlite" ? { filename: uri } : uri;
  if (driver === "mysql" && mysqlPublicKey) {
    connection = { uri, serverPublicKey: require("node:fs").readFileSync(mysqlPublicKey, "utf8") };
  }
  const db = require("knex")({
    client, connection,
    useNullAsDefault: driver === "sqlite", pool: {
      min: 0, max: driver === "sqlite" ? 1 : 10,
      ...(driver === "sqlite" && { afterCreate(conn, done) {
        conn.pragma("foreign_keys=ON");
        done(null,conn);
      } }),
    },
  });
  try {
    if (migrate && !(await db.schema.hasTable(table))) {
      await db.schema.createTable(table, t => {
        if (driver === "mysql") t.engine("InnoDB");
        t.string("collection", 128).notNullable();
        t.string("record", 64).notNullable();
        t.text("payload", "longtext").notNullable();
        t.primary(["collection", "record"]);
      });
      await db(table).insert({ ...lock, payload: "1" });
    }
    if ((await db(table).where(lock).first())?.payload !== "1") throw Error("Missing write guard");
    pool = db;
    engine = driver;
    sqliteFile = driver === "sqlite" && uri !== ":memory:" ? require("node:path").resolve(uri) : null;
  } catch {
    await db.destroy();
    throw Error("Check DATABASE_URL and run npm run migrate before startup.");
  }
}
async function disconnect() {
  const db = pool;
  pool = null;
  await db?.destroy();
}

async function checkReady() {
  const db = pool;
  if (!db) return false;
  if (sqliteFile) {
    // better-sqlite3 waits synchronously for locks. Fail fast on a read-only
    // connection without changing the application's own busy timeout.
    const reader = require("better-sqlite3")(sqliteFile, { readonly: true, fileMustExist: true, timeout: 0 });
    try {
      const row = reader.prepare("SELECT payload FROM kp_documents WHERE collection=? AND record=?")
        .get(lock.collection, lock.record);
      return row?.payload === "1";
    } finally {
      reader.close();
    }
  }
  const row = await db(table).select("payload").where(lock).first().timeout(1500);
  return db === pool && row?.payload === "1";
}

// Every writer takes this lock before reading. This protects version checks,
// unique fields and cross-module operations across processes, including SQLite.
async function transaction(work) {
  const outer = current.getStore();
  if (outer) {
    try { return await work(outer); }
    catch (error) {
      // A caller that catches a nested write failure cannot commit half a journal entry.
      rollbackOnly.add(outer);
      throw error;
    }
  }
  return pool.transaction(async tx => {
    const count = await tx(table).where({ ...lock, payload: "1" }).update({ payload: "1" });
    if (count !== 1) throw Error("Missing write guard");
    const value = await current.run(tx, () => work(tx));
    if (rollbackOnly.has(tx)) throw Error("An inner write failed. Rolling back this transaction.");
    return value;
  });
}

async function nextNumber(record, start) {
  return transaction(async tx => {
    const key = { collection: "_sequences", record };
    const row = await tx(table).where(key).first();
    const next = row ? Number(row.payload) + 1 : 1;
    if (!Number.isSafeInteger(next) || next < 1) throw Error("Invalid sequence state");
    if (row) await tx(table).where(key).update({ payload:String(next) });
    else await tx(table).insert({ ...key, payload:String(next) });
    if (!start) return next;
    // Pin the first configured start without changing older counter payloads.
    const base = { collection:"_sequence_start", record };
    const initial = await tx(table).where(base).first();
    if (!initial) await tx(table).insert({ ...base, payload:String(start) });
    return next - 1 + (initial ? Number(initial.payload) : start);
  });
}

async function appendNumber(record, entry, tx) {
  if (!tx || tx !== current.getStore()) throw Error("Number register requires the current transaction");
  try {
    await tx(table).insert({collection:"_number_register", record, payload:JSON.stringify(entry)});
  } catch (error) {
    if (["23505", "ER_DUP_ENTRY", "SQLITE_CONSTRAINT_PRIMARYKEY"].includes(error.code))
      throw new (require("../builders/errors/types").ConflictError)("Number already registered.");
    throw error;
  }
}

function modelFor(model) {
  if (!require("../../../package.json").kimepop?.database || !model.schema) return model;
  const { Query } = require("mingo");
  const collection = model.modelName;
  const indexes = model.schema.indexes().filter(([, options]) => options.unique);
  const hidden = Object.keys(model.schema.paths).filter(k => model.schema.paths[k].options.select === false);
  const visible = row => {
    const result = { ...row };
    for (const key of hidden) delete result[key];
    return result;
  };
  const queryKeys = model.schema.indexes().map(([index]) => {
    const keys = [];
    for (const field of Object.keys(index)) {
      if (!/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(field) ||
          model.schema.paths[field]?.instance !== "String") break;
      keys.push(field);
    }
    return keys;
  });
  const rows = async (db, filter) => {
    if (model.schema.$kimepopRelational) return require("./relational").rows(db, model.schema.$kimepopRelational, filter);
    const query = db(table).where({ collection }).select("payload");
    const keys = queryKeys.find(k => k.length && typeof filter?.[k[0]] === "string");
    if (keys) narrow(query, engine, collection, keys, filter);
    return (await query).map(({ payload }) => JSON.parse(payload));
  };
  const query = filter => new Query(filter, { scriptEnabled: false });
  const scope = (db, record) => db(table).where({ collection, record });

  function unique(list, value) {
    for (const [keys, options] of indexes) {
      const names = Object.keys(keys);
      if (names.some(name => name.includes(".") || Array.isArray(value[name]))) throw Error("Unsupported multikey index");
      const match = options.partialFilterExpression ? query(options.partialFilterExpression) : null;
      if (match && !match.test(value)) continue;
      if (options.sparse && names.every(name => value[name] === undefined)) continue;
      if (list.some(row => row._id !== value._id && (!match || match.test(row))
          && names.every(key => isDeepStrictEqual(row[key] ?? null, value[key] ?? null)))) {
        throw Object.assign(Error("Unique constraint"), { code: 11000, keyPattern: keys });
      }
    }
  }

  async function validate(data, original) {
    const doc = new model(original || data);
    if (original) doc.set(data);
    const now = new Date();
    if (model.schema.options.timestamps) {
      if (!original) {
        // A tiered charge was evaluated against the entity's server clock.
        // Do not move that instant during insertion, especially at midnight.
        const at = doc.get("createdAt");
        const preserveRateInstant = at instanceof Date && Number.isFinite(at.valueOf()) &&
          Object.values(data.metadata?.calculations || {}).some(detail =>
            detail?.op === "tierCharge" && detail.ratePolicy?.op === "tierCharge" &&
            detail.pricedAt === at.toISOString());
        if (!preserveRateInstant) doc.set("createdAt", now);
      }
      doc.set("lastModifiedAt", now);
    }
    await doc.validate();
    return JSON.parse(JSON.stringify(doc.toObject()));
  }

  async function insert(items) {
    return transaction(async tx => {
      const list = await rows(tx);
      const result = [];
      for (const item of items) {
        const value = await validate(item);
        unique(list, value);
        await tx(table).insert({ collection, record: value._id || randomUUID(), payload: JSON.stringify(value) });
        list.push(value);
        result.push({ toObject: () => visible(value) });
      }
      return result;
    });
  }

  // The repository consumes only this small query interface. User filters have
  // already been restricted by the repository and are never interpolated in SQL.
  function operation(run) {
    const options = {};
    const result = {
      exec: () => run(options), lean: () => result, maxTimeMS: () => result,
      session(session) {
        if (session && session !== current.getStore()) throw Error("Unbound SQL transaction");
        return result;
      },
      cursor() {
        return { async *[Symbol.asyncIterator]() { yield* await result.exec(); }, async close() {} };
      }
    };
    for (const key of ["sort", "skip", "limit"]) result[key] = v => { options[key] = v; return result; };
    return result;
  }

  function read(filter, projection, mode) {
    const queryFilter = query(filter);
    return operation(async ({ sort, skip, limit }) => {
      const records = (await rows(current.getStore() || pool, filter)).filter(row => queryFilter.test(row));
      if (mode === "count") return records.length;
      const cursor = query({}).find(records.map(visible), projection || {});
      if (sort) cursor.sort(sort);
      if (skip) cursor.skip(skip);
      if (limit) cursor.limit(limit);
      return mode === "one" ? cursor.next() || null : cursor.all();
    });
  }

  function modify(filter, changes, one, projection) {
    return operation(() => transaction(async tx => {
      const list = await rows(tx);
      const match = query(filter);
      let count = 0;
      for (const row of list) {
        if (!match.test(row)) continue;
        if (changes) {
          const updated = await validate(changes.$set, row);
          unique(list, updated);
          await scope(tx, row._id).update({ payload: JSON.stringify(updated) });
          if (one) return query({}).find([visible(updated)], projection || {}).next();
          Object.assign(row, updated);
        } else await scope(tx, row._id).del();
        count++;
        if (one) break;
      }
      return !changes ? { deletedCount: count } : one ? null : { modifiedCount: count };
    }));
  }

  return {
    modelName: collection, insertMany: insert,
    create: async value => Array.isArray(value) ? insert(value) : (await insert([value]))[0],
    find: (filter, projection) => read(filter, projection),
    findOne: (filter, projection) => read(filter, projection, "one"),
    exists: filter => read(filter, null, "one"),
    countDocuments: filter => read(filter, null, "count"),
    findOneAndUpdate: (filter, changes, options) => modify(filter, changes, true, options.projection),
    updateMany: (filter, changes) => modify(filter, changes, false),
    deleteOne: filter => modify(filter, null, true),
    deleteMany: filter => modify(filter, null, false)
  };
}

async function verifySchema() {
  await require("./revisions").verify(pool, engine);
}

module.exports = { inTransaction: () => !!current.getStore(), connect, disconnect, verifySchema, ready: () => !!pool, checkReady, transaction, modelFor, nextNumber, appendNumber };
