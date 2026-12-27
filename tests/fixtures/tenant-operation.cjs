// Disposable service and operator directory. There is no fallback to a
// developer's database, project settings, profile or transfer key.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomBytes, createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const assert = require("node:assert/strict");

module.exports = async function tenantOperation(t, { postgres = false } = {}) {
  const original = process.env;
  const cli = original.KIMEPOP_GUI_TEST_GO;
  assert.ok(cli && path.isAbsolute(cli));
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-offline-operator-")));
  const root = path.join(home, "registry");
  const pg = postgres ? await require("./private-postgres.cjs")(t) : null;
  const driver = pg ? "postgres" : "sqlite";
  const endpoint = (name) => pg.uri(name) + "?sslmode=disable&search_path=public";
  const source = pg ? endpoint("kp_active") : path.join(home, "records.db");
  if (pg) {
    await pg.sql("CREATE DATABASE kp_active");
    await pg.sql("CREATE DATABASE kp_destination");
  }
  const vault = path.join(home, "operator");
  const archives = path.join(home, "archives");
  for (const dir of [vault, archives]) fs.mkdirSync(dir, { mode: 0o700 });
  const config = path.join(vault, "operation.json");
  const archive = path.join(archives, "offline.kpt");
  const profile = {
    root,
    service: "registry",
    driver,
    tenant: "north",
    audience: "registry",
    purpose: "inventory",
    operation: "tenant-export",
    source,
    archive,
    key: randomBytes(32).toString("base64"),
  };
  const setProfile = (data) => fs.writeFileSync(config, JSON.stringify(data), { mode: 0o600 });
  setProfile(profile);
  const env = require("../../scripts/verify-gui.cjs").testEnvironment(original, home);
  Object.assign(env, {
    KIMEPOP_GUI_TEST_GO: cli,
    KIMEPOP_GO: cli,
    DATABASE_URL: source,
    DB_DRIVER: driver,
    TENANT_ID: profile.tenant,
    JWT_AUDIENCE: profile.audience,
    SERVICE_PURPOSE: profile.purpose,
    JWT_ISSUER: "operator-fixture",
    AUTH_MODE: "jwt",
    KIMEPOP_GUI_TENANT_OPERATIONS: config,
  });
  process.env = env;
  t.after(() => {
    process.env = original;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const run = (args, vars = {}, cwd = root, ok = true) => {
    const result = spawnSync(cli, args, {
      cwd,
      env: { ...env, ...vars },
      stdio: "pipe",
      encoding: "utf8",
      timeout: 45000,
    });
    assert.equal(result.status === 0, ok, "Unexpected command result for " + args[0] + " " + (args[1] || ""));
    return result.stdout;
  };
  run(["new", "registry", "--enterprise", "--db", driver], {}, home);
  run(["m", "ticket", "-f", "name:string!"]);
  run(["migrate", "create", "initial"]);
  run(["migrate", "apply"]);
  const db = (fn, file = source) => {
    assert.ok(fs.statSync(file).isFile());
    const connection = new DatabaseSync(file);
    try {
      return fn(connection);
    } finally {
      connection.close();
    }
  };
  if (pg)
    await pg.sql(
      "INSERT INTO kp_records(module,id,version,data) VALUES ('ticket','t1',1,$1)",
      [JSON.stringify({ ticketId: "t1", name: "hidden-example", version: 1 })],
      "kp_active",
    );
  else
    db((conn) =>
      conn
        .prepare("INSERT INTO kp_records(module,id,version,data) VALUES ('ticket',?,1,?)")
        .run("t1", JSON.stringify({ ticketId: "t1", name: "hidden-example", version: 1 })),
    );
  const transfers = (file = source, op = "tenant-export") =>
    db(
      (conn) => conn.prepare("SELECT count(*) AS n FROM kp_migration_events WHERE operation=?").get(op).n,
      file,
    );
  const digest = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  const workspace = require("../../gui/project")(root, [cli]);
  t.after(() => workspace.console.close());
  async function call(operation, body = {}) {
    return workspace.console.handle("database", { action: "tenant-operations", operation, ...body });
  }
  const destination = pg ? endpoint("kp_destination") : path.join(home, "restored.db");
  const privateValues = [home, root, source, archive, profile.key, config, "hidden-example", destination];
  if (pg) privateValues.push(new URL(source).password, "postgres://");
  function prepareImport() {
    run(["migrate", "tenant-export"], { KIMEPOP_TRANSFER_PATH: archive, KIMEPOP_TRANSFER_KEY: profile.key });
    run(["migrate", "apply"], { DATABASE_URL: destination });
    fs.chmodSync(destination, 0o600);
    const current = { ...profile, operation: "tenant-import", destination };
    setProfile(current);
    return current;
  }
  const imported = () => transfers(destination, "tenant-import");
  function verifyCopy() {
    const query = (conn) => conn.prepare("SELECT id,data FROM kp_records ORDER BY id").all();
    assert.deepEqual(db(query, destination), db(query));
    assert.equal(imported(), 1);
    assert.equal(transfers(source, "tenant-import"), 0);
    assert.equal(env.DATABASE_URL, source);
  }
  async function prepareProvision() {
    const { key, archive, ...base } = profile;
    const current = {
      ...base,
      operation: "tenant-provision",
      owner: source,
      schema: "offline_north",
      role: "offline_service",
    };
    await pg.sql("CREATE ROLE offline_service NOLOGIN");
    setProfile(current);
    return current;
  }
  const provisioned = async () =>
    Number(
      (
        await pg.sql("SELECT count(*) AS n FROM pg_namespace WHERE nspname='offline_north'", [], "kp_active")
      )[0].n,
    );
  async function verifyProvision() {
    const sql = (q) => pg.sql(q, [], "kp_active");
    assert.equal(await provisioned(), 1);
    assert.equal(
      (
        await sql(
          "SELECT count(*)::int AS n FROM offline_north.kp_migration_events WHERE operation='tenant-provision'",
        )
      )[0].n,
      1,
    );
    assert.equal((await sql("SELECT count(*)::int AS n FROM offline_north.kp_records"))[0].n, 0);
    assert.equal((await sql("SELECT count(*)::int AS n FROM public.kp_records"))[0].n, 1);
    assert.ok(
      (
        await sql(`SELECT NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls
      AND has_schema_privilege('offline_service','offline_north','USAGE')
      AND NOT has_schema_privilege('kp_reader','offline_north','USAGE')
      AND NOT has_schema_privilege('offline_service','offline_north','CREATE')
      AND has_table_privilege('offline_service','offline_north.kp_records','INSERT')
      AND NOT has_table_privilege('offline_service','offline_north.kp_scope','UPDATE')
      AND NOT has_table_privilege('offline_service','offline_north.kp_audit','DELETE')
      AND NOT has_table_privilege('offline_service','public.kp_records','SELECT')
      AND (SELECT count(*) FROM pg_policies WHERE schemaname='offline_north' AND policyname='kp_tenant_access' AND 'offline_service'=ANY(roles))>1
      AND EXISTS(SELECT FROM offline_north.kp_scope WHERE tenant='north' AND service='registry')
      AS secured FROM pg_roles WHERE rolname='offline_service'`)
      )[0].secured,
    );
    assert.ok(env.DATABASE_URL === source);
  }
  function publicOnly(value) {
    const serialized = typeof value === "string" ? value : JSON.stringify(value);
    for (const item of privateValues)
      assert.ok(!serialized.includes(item), "Only public review metadata should be returned");
  }
  return {
    root,
    source,
    archive,
    config,
    profile,
    env,
    original,
    setProfile,
    db,
    transfers,
    digest,
    workspace,
    call,
    publicOnly,
    run,
    home,
    destination,
    prepareImport,
    imported,
    verifyCopy,
    pg,
    prepareProvision,
    provisioned,
    verifyProvision,
  };
};
