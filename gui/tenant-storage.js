// A tenant identity selects a single, previously reviewed database login.
// There is no request-level search_path switching, shared pool or fallback.
const path = require("node:path");
const fs = require("node:fs");
const { UserError } = require("../utils/project");
const { digest } = require("./settings");
const { details, connect } = require("./database");
const fail = (message) => {
  throw new UserError(message);
};
const sqlName = (name) => typeof name === "string" && /^[a-z][a-z0-9_]{0,62}$/.test(name);
function profile(record, uri) {
  const { runtime, driver } = record;
  const c = details(driver, uri, ".", runtime);
  if (!c.user || !c.password) fail("Provide an authenticated login dedicated to the deployment.");
  const params = {};
  for (const [key, value] of c.params || []) {
    if (Object.hasOwn(params, key.toLowerCase())) fail("Use each database option only once.");
    params[key.toLowerCase()] = value;
  }
  if (!["127.0.0.1", "[::1]"].includes(c.host)) {
    const secure =
      (driver === "postgres" && params.sslmode === "verify-full" && !params.ssl) ||
      (driver === "mongodb" && params.tls === "true");
    if (!secure)
      fail("Use a loopback address or verified TLS. Use a local private tunnel for a remote MySQL service.");
  }
  if (driver === "postgres" && (!sqlName(c.user) || !sqlName(c.database) || c.user.startsWith("pg_")))
    fail("Use lowercase PostgreSQL login and database names with letters, digits and underscores.");
  return c;
}
async function guarded(action) {
  try {
    return await action();
  } catch (e) {
    if (e instanceof UserError) throw e;
    fail("Could not verify the tenant database. Check the connection, role and service availability.");
  }
}
function schemaName(record) {
  return "kt_" + digest([record.service, record.tenant.toLowerCase()]).slice(0, 26);
}
// The GUI never stores the provisioning login. A server-side role setting
// applies to every connection made by either generated service or its CLI.
async function checkPostgres(db, c, schema, active) {
  const {
    rows: [r],
  } = await db.query(
    `
    SELECT current_user AS login, current_database() AS db, current_schema() AS scope,
      current_setting('server_version_num')::int >= 150000 AS supported,
      r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR
        r.rolbypassrls OR r.rolreplication) AND session_user=current_user
        AND NOT has_database_privilege(current_database(),'CREATE')
        AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid)
        AND NOT EXISTS(SELECT 1 FROM pg_namespace n WHERE n.nspname NOT LIKE 'pg\\_%'
          AND n.nspname<>'information_schema' AND n.nspname<>$1
          AND (has_schema_privilege(n.oid,'CREATE') OR
            n.nspname<>'public' AND has_schema_privilege(n.oid,'USAGE')))
        AND NOT EXISTS(SELECT 1 FROM pg_class p
          JOIN pg_namespace n ON p.relnamespace=n.oid
          WHERE n.nspname='public' AND p.relkind IN ('r','v','m','f','p')
          AND has_table_privilege(p.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
        AS limited,
      EXISTS(SELECT 1 FROM pg_namespace n WHERE n.nspname=$1) AS present,
      EXISTS(SELECT 1 FROM pg_namespace n WHERE n.nspname=$1 AND n.nspowner<>r.oid
        AND has_schema_privilege(n.oid,'USAGE') AND has_schema_privilege(n.oid,'CREATE')
        AND current_schemas(false)=ARRAY[$1::name]) AS scoped
      FROM pg_roles r WHERE r.rolname=current_user`,
    [schema],
  );
  if (!r?.supported || r.login !== c.user || r.db !== c.database || !r.limited)
    fail(
      "Use PostgreSQL 15 or newer with a dedicated unprivileged login without role memberships or access to other application schemas.",
    );
  if (!active && r.present) fail("The tenant schema already exists. Check the original deployment.");
  if (active && (!r.scoped || r.scope !== schema))
    fail(
      "The assigned PostgreSQL schema or login changed. Restore the original database grants before continuing.",
    );
}
async function pgPlan(record, c, owner, env, create) {
  const schema = schemaName(record),
    admin = profile(record, owner);
  if (
    c.host !== admin.host ||
    c.port !== admin.port ||
    c.database !== admin.database ||
    c.user === admin.user
  )
    fail("Provide two different PostgreSQL logins on the same server and database.");
  await connect("postgres", admin, env, async (db) => {
    await db.query("BEGIN");
    try {
      await db.query("SET LOCAL search_path=pg_catalog");
      const {
        rows: [role],
      } = await db.query(`SELECT current_database() AS db, current_user AS login,
        has_database_privilege(current_database(),'CREATE') AND (rolsuper OR rolcreaterole) AS can_provision
        FROM pg_roles WHERE rolname=current_user`);
      if (!role?.can_provision || role.db !== c.database || role.login !== admin.user)
        fail("Use a separate provisioning login allowed to create schemas and configure the tenant role.");
      if (create) await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [c.user]);
      await connect("postgres", c, env, (db) => checkPostgres(db, c, schema, false));
      if (create) {
        // All identifiers are validated lowercase names. The schema is
        // generated locally. Neither password is interpolated in SQL.
        await db.query('CREATE SCHEMA "' + schema + '"');
        await db.query('REVOKE ALL ON SCHEMA "' + schema + '" FROM PUBLIC');
        await db.query('GRANT USAGE, CREATE ON SCHEMA "' + schema + '" TO "' + c.user + '"');
        await db.query(
          'ALTER ROLE "' + c.user + '" IN DATABASE "' + c.database + '" SET search_path TO "' + schema + '"',
        );
      }
      await db.query("COMMIT");
    } catch (e) {
      await db.query("ROLLBACK").catch(() => {});
      throw e;
    }
  });
  if (create) await connect("postgres", c, env, (db) => checkPostgres(db, c, schema, true));
  return { database: c.database, schema, isolation: "Private PostgreSQL schema" };
}
async function checkMySQL(db, c, empty) {
  // Do not accept wildcard database grants, roles or global privileges.
  const [grants] = await db.query("SHOW GRANTS");
  const [[row]] = await db.query(
    "SELECT CURRENT_USER() AS principal, DATABASE() AS db, CURRENT_ROLE() AS roles",
  );
  const bad = () =>
    fail(
      "Use a dedicated MySQL 8 account with privileges on this database alone, without roles or grant options.",
    );
  if (
    row.db !== c.database ||
    row.roles !== "NONE" ||
    !row.principal.startsWith(c.user + "@") ||
    !/^[a-zA-Z0-9]+$/.test(c.database)
  )
    bad();
  const allowed = new Set();
  for (const grant of grants) {
    const statement = Object.values(grant)[0];
    if (/^GRANT USAGE ON \*\.\* TO /.test(statement) && !statement.includes("WITH GRANT OPTION")) continue;
    const match = statement.match(/^GRANT ([A-Z, ]+) ON `([a-zA-Z0-9]+)`\.\* TO /);
    if (!match || match[2] !== c.database || statement.includes("WITH GRANT OPTION")) bad();
    for (const p of match[1].split(", ")) allowed.add(p);
  }
  if (
    !allowed.has("ALL PRIVILEGES") &&
    ["SELECT", "INSERT", "UPDATE", "DELETE", "CREATE", "ALTER", "INDEX", "DROP"].some((p) => !allowed.has(p))
  )
    bad();
  if (empty && (await db.query("SHOW TABLES"))[0].length) fail("Select an empty MySQL database.");
}
async function checkMongo(db, c, empty) {
  const { authInfo: info } = await db.command({ connectionStatus: 1 });
  const users = info?.authenticatedUsers,
    roles = info?.authenticatedUserRoles;
  if (
    db.databaseName !== c.database ||
    users?.length !== 1 ||
    users[0].user !== c.user ||
    roles?.length !== 1 ||
    roles[0].role !== "readWrite" ||
    roles[0].db !== c.database
  )
    fail("Use an authenticated MongoDB account with only readWrite on this database.");
  if (empty && (await db.listCollections({}, { nameOnly: true }).hasNext()))
    fail("Select an empty MongoDB database.");
}
async function checkMongoAuth(c, env) {
  const uri = new URL(c.uri);
  uri.username = "";
  uri.password = "";
  for (const k of [...uri.searchParams.keys()])
    if (k.toLowerCase() === "authsource") uri.searchParams.delete(k);
  const anonymous = { ...c, uri: uri.href };
  let rejected = false;
  await connect("mongodb", anonymous, env, async (db) => {
    try {
      await db.command({ listCollections: 1, nameOnly: true });
    } catch (e) {
      if (e.code !== 13) throw e;
      rejected = true;
    }
  });
  if (!rejected) fail("Enable MongoDB access control before using tenant databases.");
}
async function inspect(record, input, env, create = false) {
  const { driver } = record;
  if (driver === "sqlite") return { database: "service.db", isolation: "Private SQLite file" };
  const c = profile(record, input.connection);
  if (driver === "postgres") return pgPlan(record, c, input.owner, env, create);
  if (input.owner) fail("Only PostgreSQL uses a separate provisioning connection.");
  if (driver === "mongodb") await checkMongoAuth(c, env);
  await connect(driver, c, env, (db) =>
    driver === "mysql" ? checkMySQL(db, c, true) : checkMongo(db, c, true),
  );
  return {
    database: c.database,
    isolation: driver === "mysql" ? "Dedicated MySQL database" : "Dedicated MongoDB database",
  };
}
function preview(record, input, env) {
  return guarded(() => inspect(record, input, env));
}
function provision(plan, input, dir, env) {
  return guarded(async () => {
    if (plan.driver === "sqlite") {
      const file = path.join(dir, "service.db");
      fs.closeSync(fs.openSync(file, "wx", 0o600));
      return file;
    }
    const reviewed = await inspect(plan, input, env, true);
    if (reviewed.database !== plan.database || reviewed.schema !== plan.schema)
      fail("The reviewed tenant storage changed.");
    return input.connection;
  });
}
function verify(record, env, dir) {
  return guarded(async () => {
    const { driver } = record;
    if (driver === "sqlite") {
      const file = path.join(dir, "service.db");
      const s = fs.lstatSync(file);
      if (!s.isFile() || s.nlink !== 1 || env.DATABASE_URL !== file)
        fail("Restore this tenant’s original private database file.");
      return;
    }
    const c = profile(record, env.DATABASE_URL);
    if (c.database !== record.database) fail("Restore this tenant’s database profile.");
    if (driver === "mongodb") await checkMongoAuth(c, env);
    await connect(driver, c, env, async (db) => {
      if (driver === "mysql") return checkMySQL(db, c, false);
      if (driver === "mongodb") return checkMongo(db, c, false);
      if (record.schema !== schemaName(record)) fail("Invalid deployment schema.");
      await checkPostgres(db, c, record.schema, true);
    });
  });
}
// Recovery logins are supplied for this one reviewed operation only. They
// must target a separate empty database on the same server. The original
// service never receives that credential or an option to switch databases.
function recovery(record, env, target, uri, empty = true) {
  return guarded(async () => {
    const { driver } = record;
    const source = profile(record, env.DATABASE_URL);
    const copy = profile(record, uri);
    if (
      source.host !== copy.host ||
      source.port !== copy.port ||
      copy.database !== target ||
      source.user === copy.user ||
      copy.database.toLowerCase() === source.database.toLowerCase()
    )
      fail("Choose a different login and an empty recovery database on this server.");
    if (driver === "mongodb") await checkMongoAuth(copy, env);
    await connect(driver, copy, env, async (db) => {
      if (driver === "mysql") {
        await checkMySQL(db, copy, empty);
        if (!empty && !(await db.query("SHOW TABLES"))[0].length) fail("No restored MySQL tables found.");
      } else if (driver === "mongodb") {
        await checkMongo(db, copy, empty);
        if (!empty && !(await db.listCollections().hasNext())) fail("No restored MongoDB collections found.");
      } else {
        const {
          rows: [result],
        } = await db.query(
          `
          SELECT current_database() AS db, current_user AS login,
            rolcanlogin AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication)
            AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid)
            AND has_database_privilege(current_database(),'CREATE') AS allowed,
            NOT EXISTS(SELECT 1 FROM pg_namespace n WHERE left(nspname,3)<>'pg_'
                AND n.nspname NOT IN ('public','information_schema'))
            AND NOT EXISTS(SELECT 1 FROM pg_class t JOIN pg_namespace n ON n.oid=t.relnamespace
                WHERE n.nspname='public') AS clean,
            EXISTS(SELECT 1 FROM pg_tables WHERE schemaname=$1) AS restored
            FROM pg_roles r WHERE rolname=current_user`,
          [record.schema],
        );
        if (
          result?.db !== target ||
          result?.login !== copy.user ||
          !result?.allowed ||
          (empty ? !result.clean : !result.restored)
        )
          fail("Use an empty PostgreSQL database and a dedicated login with CREATE on that database only.");
      }
    });
    return copy;
  });
}
module.exports = { preview, provision, verify, recovery, checkPostgres, schemaName };
