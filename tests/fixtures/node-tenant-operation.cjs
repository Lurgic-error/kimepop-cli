// Two disposable console roots, one shared application contract. No developer
// credentials, service directories, database overrides or network endpoints.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { randomBytes, createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const assert = require("node:assert/strict");

const cli = [process.execPath, require.resolve("../../bin/cli")];
const secret = () => randomBytes(40).toString("base64url");
const digest = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

module.exports = async function nodeTenant(
  t,
  { postgres = false, fields = "name:string!", seed = true } = {},
) {
  const original = process.env;
  const pg = postgres ? await require("./private-postgres.cjs")(t) : null;
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-node-transfer-")));
  const env = require("../../scripts/verify-gui.cjs").testEnvironment(original, base);
  const operator = path.join(base, "operator");
  const config = path.join(operator, "transfer.json");
  const archive = path.join(base, "outgoing", "north.kpt");
  const driver = pg ? "postgres" : "sqlite";
  for (const name of ["operator", "outgoing", "receiving", "staging"])
    fs.mkdirSync(path.join(base, name), { mode: 0o700 });
  env.KIMEPOP_GUI_TENANT_OPERATIONS = config;
  process.env = env;
  t.after(() => {
    process.env = original;
    fs.rmSync(base, { recursive: true, force: true });
  });

  const sourceRoot = path.join(base, "registry");
  const receiverRoot = path.join(base, "receiving", "registry");
  const run = (cwd, args, vars = {}) => {
    const child = spawnSync(cli[0], [cli[1], ...args], {
      cwd,
      env: { ...env, ...vars },
      stdio: "pipe",
      timeout: 60000,
    });
    assert.equal(child.status, 0, "Unexpected command result for " + args[0]);
  };
  run(base, ["new", "registry", "--db", driver]);
  run(sourceRoot, ["m", "ticket", "-f", fields]);
  const transferKey = randomBytes(32).toString("base64");
  const protectedValues = [base, transferKey, "hidden-title", "hidden-change", "postgres://"];
  const setProfile = (data) => fs.writeFileSync(config, JSON.stringify(data), { mode: 0o600 });
  const publicOnly = (value) => {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    for (const token of protectedValues) assert.ok(!text.includes(token), "Only return safe transfer facts");
  };
  const endpoint = (name, role) => pg.uri(name, role) + "?sslmode=disable";
  async function deploy(root, database) {
    const workspace = require("../../gui/project")(root, cli);
    t.after(() => workspace.console.close());
    const input = {
      revision: workspace.read().revision,
      tenant: "north",
      purpose: "orders",
      secret: secret(),
    };
    protectedValues.push(input.secret);
    if (pg) {
      await pg.sql("CREATE DATABASE " + database);
      input.owner = endpoint(database, "kp_owner");
      input.connection = endpoint(database, "kp_reader");
      protectedValues.push(new URL(input.owner).password, new URL(input.connection).password);
    }
    const tenants = (action, body) => workspace.tenants.handle({ action, ...body });
    const plan = await tenants("review", input);
    const info = await tenants("commit", { ...input, confirmed: true, id: plan.id });
    assert.equal(info.status, "complete");
    const dir = path.join(workspace.console.directory(), "deployments", plan.id);
    const db = pg ? input.connection : path.join(dir, "service.db");
    const profile = {
      root,
      driver,
      service: "registry",
      tenant: input.tenant,
      purpose: input.purpose,
      audience: info.audience,
      deployment: plan.id,
      operation: "tenant-export",
      archive,
      key: transferKey,
    };
    const call = (operation, body) =>
      workspace.console.handle("database", { action: "tenant-operations", operation, ...body });
    const review = async () => call("review", { revision: (await call("read")).revision });
    const commit = (id) => call("commit", { id, confirmed: true });
    return { root, workspace, db, dir, profile, info, call, review, commit };
  }
  const sql = async (uri, query, parameters = []) => {
    if (pg) {
      const client = new (require("pg").Client)({ connectionString: uri });
      try {
        await client.connect();
        return (await client.query(query, parameters)).rows;
      } catch {
        throw Error("The synthetic PostgreSQL query failed.");
      } finally {
        await client.end();
      }
    }
    assert.ok(fs.existsSync(uri));
    const db = new DatabaseSync(uri);
    try {
      return db.prepare(query.replace(/\$\d+/g, "?")).all(...parameters);
    } finally {
      db.close();
    }
  };
  const rows = (uri) =>
    sql(
      uri,
      "SELECT collection,record,payload FROM kp_documents WHERE collection NOT IN ('_control','_schema_revisions','_tenant_operations') ORDER BY collection,record",
    );
  const count = async (uri) =>
    Number(
      (await sql(uri, "SELECT count(*) AS n FROM kp_documents WHERE collection='_tenant_operations'"))[0].n,
    );
  const source = await deploy(sourceRoot, "kp_source");
  const ticket = { _id: "a".repeat(24), ticketId: "t1", name: "hidden-title" };
  const audit = {
    _id: "b".repeat(24),
    auditId: "review-01",
    action: "create",
    entityType: "ticket",
    entityId: "t1",
    occurredAt: new Date().toISOString(),
  };
  if (seed)
    for (const [collection, data] of [
      ["ticket", ticket],
      ["auditLog", audit],
    ])
      await sql(source.db, "INSERT INTO kp_documents VALUES ($1,$2,$3)", [
        collection,
        data._id,
        JSON.stringify(data),
      ]);
  setProfile(source.profile);
  async function receiver() {
    fs.cpSync(sourceRoot, receiverRoot, { recursive: true });
    const incoming = await deploy(receiverRoot, "kp_receiver");
    let destination = path.join(base, "staging", "offline.db");
    if (pg) {
      await pg.sql("CREATE DATABASE kp_staging");
      destination = endpoint("kp_staging", "kp_denied");
      protectedValues.push(new URL(destination).password);
      await require("../../gui/tenant-storage").provision(
        { ...incoming.info, database: "kp_staging" },
        { connection: destination, owner: endpoint("kp_staging", "kp_owner") },
        null,
        {},
      );
    }
    run(receiverRoot, ["migrate", "apply"], { DATABASE_URL: destination });
    if (!pg) fs.chmodSync(destination, 0o600);
    const profile = { ...incoming.profile, operation: "tenant-import", destination };
    setProfile(profile);
    return { ...incoming, profile, destination };
  }
  return {
    env,
    original,
    config,
    archive,
    source,
    receiver,
    setProfile,
    publicOnly,
    rows,
    count,
    digest,
    sql,
    run,
    pg,
    ticket,
  };
};
