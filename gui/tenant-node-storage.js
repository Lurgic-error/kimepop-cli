// Bound the SQL document store before loading it. No project SQL, model
// factories, migration scripts or DDL from an archive are ever executed.
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual: same } = require("node:util");
const { digest } = require("./settings");
const worker = require("./operation-worker");
const { regular } = require("./enterprise-tenant-profile");
const { checkPostgres } = require("./tenant-storage");
const { UserError } = require("../utils/project");

const maxRows = 50000;
const maxBytes = 16 * 1024 * 1024;
function invalid() {
  throw Error("Unrecognized document store.");
}

async function withLease(dir, write, fn) {
  const lock = path.join(dir, "operations.lock");
  const jobs = path.join(dir, "worker.lock");
  const token = randomUUID();
  const owns = () => worker.ownerOf(lock)?.token === token;
  const check = () => {
    if (
      require("./migration-history")(dir).busy() ||
      worker.alive(worker.ownerOf(jobs)) ||
      (write ? !owns() : worker.alive(worker.ownerOf(lock)))
    )
      throw new UserError("Stop the tenant server and jobs and finish any migrations before transferring.");
  };
  if (write) worker.takeLock(lock, token);
  try {
    check();
    return await fn(check);
  } finally {
    if (write && owns()) fs.unlinkSync(lock);
  }
}

async function postgres(record, config, write, fn) {
  // Use only the explicit loopback endpoint and restricted login. Avoid
  // client environment defaults for credentials, search paths or TLS.
  const { user, password, host, port, database } = config;
  const client = new (require("pg").Client)({
    user,
    password,
    host,
    port,
    database,
    ssl: config.params.get("sslmode") === "verify-full" && { rejectUnauthorized: true },
    options: "-c lock_timeout=3000",
    statement_timeout: 12000,
    connectionTimeoutMillis: 8000,
    application_name: "kimepop-tenant-operation",
  });
  const query = async (sql, params) => (await client.query(sql, params)).rows;
  try {
    await client.connect();
    await query(write ? "BEGIN" : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await checkPostgres(client, config, record.schema, true);
    if (write) await query("LOCK TABLE kp_documents IN ACCESS EXCLUSIVE MODE NOWAIT");
    const [scope] = await query(
      `
      SELECT n.oid AS schema_id, p.oid AS table_id,
        NOT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
          AND usename=current_user AND pid<>pg_backend_pid()) AS idle,
        NOT EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname<>current_user AND NOT r.rolsuper
          AND r.rolcanlogin AND has_schema_privilege(r.oid,n.oid,'USAGE')) AS private,
        NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.relnamespace=n.oid
          AND c.relkind<>'i' AND NOT (c.relkind='r' AND c.relname IN ('kp_documents','kp_index_registry'))) AS known,
        EXISTS (SELECT 1 FROM pg_class c WHERE c.relnamespace=n.oid AND c.relname='kp_index_registry') AS registry,
        (SELECT string_agg(a.attname || ':' || format_type(a.atttypid,a.atttypmod), ',' ORDER BY a.attnum)
          FROM pg_attribute a WHERE a.attrelid=p.oid AND a.attnum>0 AND a.attnotnull AND NOT a.attisdropped) AS columns,
        (SELECT count(*) FROM pg_attribute a WHERE a.attrelid=p.oid AND a.attnum>0 AND NOT a.attisdropped) AS width,
        EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid=p.oid AND c.contype='p'
          AND pg_get_constraintdef(c.oid)='PRIMARY KEY (collection, record)') AS keyed
      FROM pg_class p JOIN pg_namespace n ON n.oid=p.relnamespace
      WHERE n.nspname=$1 AND p.relname='kp_documents' AND p.relkind='r' AND p.relowner=current_user::regrole
        AND NOT (p.relhasrules OR p.relhastriggers OR p.relrowsecurity OR p.relhassubclass OR p.relispartition)
        AND NOT EXISTS (SELECT 1 FROM pg_inherits i WHERE i.inhrelid=p.oid)
        AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid=p.oid AND c.contype<>'p')
    `,
      [record.schema],
    );
    if (
      !scope?.private ||
      !scope.idle ||
      !scope.known ||
      !scope.keyed ||
      Number(scope.width) !== 3 ||
      scope.columns !== "collection:character varying(128),record:character varying(64),payload:text"
    )
      invalid();
    if (scope.registry && write) await query("LOCK TABLE kp_index_registry IN SHARE MODE NOWAIT");
    const result = await fn(query, scope.registry, [scope.schema_id, scope.table_id]);
    await query("COMMIT");
    return result;
  } catch (error) {
    await query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

async function sqlite({ file }, write, fn) {
  const { DatabaseSync } = require("node:sqlite");
  const identity = regular(file);
  // mode=rw never creates a missing database at the restore path.
  const db = new DatabaseSync(pathToFileURL(file).href + (write ? "?mode=rw" : "?mode=ro"), {
    readOnly: !write,
    allowExtension: false,
  });
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=1000");
    db.exec(write ? "BEGIN EXCLUSIVE" : "BEGIN");
    const query = (sql, params = []) => db.prepare(sql.replace(/\$\d+/g, "?")).all(...params);
    const schema = query("SELECT name,type,sql FROM sqlite_schema WHERE type<>'index'");
    if (
      !same(identity, regular(file)) ||
      schema.some(
        ({ name, type }) =>
          type !== "table" ||
          !["kp_documents", "kp_index_registry", "sqlite_stat1", "sqlite_stat4"].includes(name),
      )
    )
      invalid();
    // Column metadata alone misses CHECK constraints, custom collations
    // and other changes that can reject rows after the file is published.
    const ddl = (table) =>
      schema
        .find((entry) => entry.name === table)
        ?.sql.toLowerCase()
        .replace(/[\s"`]/g, "");
    if (
      ddl("kp_documents") !==
        "createtablekp_documents(collectionvarchar(128)notnull,recordvarchar(64)notnull,payloadtextnotnull,primarykey(collection,record))" ||
      (ddl("kp_index_registry") &&
        ddl("kp_index_registry") !==
          "createtablekp_index_registry(namevarchar(64)primarykey,entrytextnotnull)")
    )
      invalid();
    const result = await fn(
      query,
      schema.some(({ name }) => name === "kp_index_registry"),
      identity,
    );
    if (!same(identity, regular(file))) invalid();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* No transaction started. */
    }
    throw error;
  } finally {
    db.close();
  }
}

async function structure(query, pg, registry) {
  const indexes = await query(
    pg
      ? "SELECT indexname AS name,indexdef AS ddl FROM pg_indexes WHERE schemaname=current_schema() AND tablename='kp_documents' AND indexname<>'kp_documents_pkey' ORDER BY indexname"
      : "SELECT name,sql AS ddl FROM sqlite_schema WHERE type='index' AND tbl_name='kp_documents' AND sql IS NOT NULL ORDER BY name",
  );
  if (indexes.length > 4096 || (!registry && indexes.length)) invalid();
  if (!registry) return digest([]);
  const saved = await query("SELECT name,entry FROM kp_index_registry ORDER BY name LIMIT 4097");
  if (indexes.length !== saved.length) invalid();
  const normalized = saved.map(({ name, entry }, i) => {
    const index = indexes[i];
    if (
      name !== index.name ||
      !/^kp_ix_[a-z0-9_]+$/.test(name) ||
      JSON.parse(entry).fingerprint !== digest([{ name, ddl: index.ddl }])
    )
      invalid();
    return [name, entry];
  });
  return digest(normalized);
}

async function read(query, pg) {
  const [size] = await query(
    "SELECT count(*) AS n, sum(" +
      ["collection", "record", "payload"]
        .map((field) => (pg ? "octet_length(" + field + ")" : "length(CAST(" + field + " AS blob))"))
        .join("+") +
      ") AS bytes FROM kp_documents",
  );
  if (Number(size.n) > maxRows || Number(size.bytes) > maxBytes)
    throw new UserError("Offline transfers support up to 50,000 stored rows and 16 MiB of document data.");
  const rows = await query("SELECT collection,record,payload FROM kp_documents ORDER BY collection,record");
  return rows.map(({ collection, record, payload }) => [collection, record, payload]);
}

async function connection(node, config, write, fn) {
  const pg = node.record.driver === "postgres";
  const visit = async (query, registry, identity) => {
    const indexes = await structure(query, pg, registry);
    const insert = async (rows) => {
      if (!write) invalid();
      for (let i = 0; i < rows.length; i += 128) {
        const params = [];
        const bind = (s) => "$" + params.push(s);
        const values = rows.slice(i, i + 128).map((row) => "(" + row.map(bind).join(",") + ")");
        await query("INSERT INTO kp_documents(collection,record,payload) VALUES " + values.join(","), params);
      }
    };
    return fn({ identity, indexes, insert, read: () => read(query, pg) });
  };
  return pg ? postgres(node.record, config, write, visit) : sqlite(config, write, visit);
}

module.exports = { connection, withLease, maxRows, maxBytes };
