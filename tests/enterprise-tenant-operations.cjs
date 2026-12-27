const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const fixture = require("./fixtures/tenant-operation.cjs");
const options = { skip: !process.env.KIMEPOP_GUI_TEST_GO, timeout: 90000 };

test(
  "Go enterprise export preview reports counts without creating a file or writing an event",
  options,
  async (t) => {
    const { profile, archive, run, transfers, publicOnly } = await fixture(t);
    const env = { KIMEPOP_TRANSFER_PATH: archive, KIMEPOP_TRANSFER_KEY: profile.key };
    const args = ["migrate", "tenant-export"];
    for (const extra of [
      ["--preview", "--preview"],
      ["--preview", "--dry-run"],
      ["--preview", "--approve", "f".repeat(64)],
      ["--preview=false"],
    ])
      run([...args, ...extra], env, undefined, false);
    run([...args, "--preview"], { ...env, SERVICE_PURPOSE: "" }, undefined, false);
    const plan = JSON.parse(run([...args, "--preview"], env));
    publicOnly(plan);
    assert.equal(plan.status, "preview");
    assert.equal(plan.records, 1);
    assert.equal(plan.version, 1);
    assert.equal(transfers(), 0);
    assert.ok(!fs.existsSync(archive));
    run([...args, "--approve", plan.approval], { ...env, SERVICE_PURPOSE: "other" }, undefined, false);
    assert.equal(transfers(), 0);
    const receipt = JSON.parse(run([...args, "--approve", plan.approval], env));
    publicOnly(receipt);
    assert.equal(receipt.status, "complete");
    assert.equal(transfers(), 1);
    assert.ok(!fs.readFileSync(archive).includes("hidden-example"));
  },
);

test(
  "Enterprise tenant host reviews the named export, binds scope and rejects uncertain repeats",
  options,
  async (t) => {
    const { profile, env, call, setProfile, archive, transfers, publicOnly, source, db, digest } =
      await fixture(t);
    const descriptor = await call("read");
    publicOnly(descriptor);
    assert.equal(descriptor.action, "tenant-export");
    assert.equal(descriptor.state, "available");
    const review = () => call("review", { revision: descriptor.revision });
    const save = (id, body = {}) => call("commit", { id, confirmed: true, ...body });
    const plan = await review();
    publicOnly(plan);
    assert.equal(plan.records, 1);
    assert.equal(plan.archive, "offline.kpt");
    assert.equal(plan.database, "records.db");
    assert.equal(plan.tenant, "north");
    assert.equal(plan.approval, undefined);
    assert.ok(!fs.existsSync(archive));
    assert.equal(transfers(), 0);
    await assert.rejects(save(plan.id, { confirmed: false }));
    await assert.rejects(save(plan.id, { archive: "other.kpt" }));
    await assert.rejects(save("../bad"));
    db((conn) =>
      conn
        .prepare("UPDATE kp_records SET data=? WHERE id='t1'")
        .run(JSON.stringify({ ticketId: "t1", name: "edited", version: 1 })),
    );
    await assert.rejects(save(plan.id), /changed|review/i);
    assert.equal(transfers(), 0);
    assert.ok(!fs.existsSync(archive));
    const changed = await review();
    setProfile({ ...profile, purpose: "other" });
    await assert.rejects(save(changed.id));
    assert.equal(transfers(), 0);
    assert.ok(!fs.existsSync(archive));
    setProfile(profile);
    const fresh = await review();
    const both = await Promise.allSettled([save(fresh.id), save(fresh.id)]);
    assert.equal(both.filter((r) => r.status === "fulfilled").length, 1);
    const receipt = await call("status", { id: fresh.id });
    publicOnly(receipt);
    assert.equal(receipt.status, "complete");
    assert.equal(receipt.id, fresh.id);
    assert.equal(receipt.records, 1);
    assert.equal(receipt.sha256, digest(archive));
    assert.equal(transfers(), 1);
    assert.equal(fs.statSync(archive).mode & 0o777, 0o600);
    await assert.rejects(save(fresh.id));
    assert.equal(transfers(), 1);
    assert.ok(fs.existsSync(source));
    assert.equal(env.DATABASE_URL, source);
    assert.equal(path.basename(archive), "offline.kpt");
  },
);

test(
  "Tenant receipts survive a fresh host and an interrupted claim cannot be resubmitted",
  options,
  async (t) => {
    const { root, env, workspace, call, publicOnly, transfers } = await fixture(t);
    const descriptor = await call("read");
    const plan = await call("review", { revision: descriptor.revision });
    const receipt = await call("commit", { id: plan.id, confirmed: true });
    await workspace.console.close();
    const restarted = require("../gui/project")(root, [env.KIMEPOP_GO]);
    t.after(() => restarted.console.close());
    const request = (operation, body = {}) =>
      restarted.console.handle("database", { action: "tenant-operations", operation, ...body });
    assert.deepEqual(await request("status", { id: plan.id }), receipt);
    const directory = restarted.console.directory();
    const saved = JSON.parse(fs.readFileSync(path.join(directory, "tenant-operation.latest"), "utf8"));
    publicOnly(saved);
    const journal = restarted.console.migrationHistory();
    publicOnly(journal.lookup(plan.id));
    assert.equal(journal.lookup(plan.id).status, "complete");
    const id = require("node:crypto").randomUUID();
    fs.writeFileSync(
      path.join(directory, "tenant-operation.pending"),
      JSON.stringify({ id, status: "pending", profile: saved.profile }),
      { flag: "wx", mode: 0o600 },
    );
    const uncertain = await request("status", { id });
    assert.equal(uncertain.status, "unconfirmed");
    assert.equal((await request("read")).receipt.id, id);
    await assert.rejects(request("review", { revision: descriptor.revision }));
    await assert.rejects(request("commit", { id, confirmed: true }));
    assert.equal(transfers(), 1);
  },
);

test(
  "Local enterprise export rejects an untrusted profile, unrelated application and active maintenance",
  options,
  async (t) => {
    const { profile, env, root, call, setProfile, config, archive, workspace, home, transfers } =
      await fixture(t);
    delete env.KIMEPOP_GUI_TENANT_OPERATIONS;
    assert.equal((await call("read")).state, "disabled");
    env.KIMEPOP_GUI_TENANT_OPERATIONS = config;
    const descriptor = await call("read");
    assert.ok(!Object.hasOwn(workspace.console.env(), "KIMEPOP_GUI_TENANT_OPERATIONS"));
    for (const overrides of [
      { service: "wrong" },
      { root: home },
      { action: "other" },
      { tenant: "south" },
      { purpose: "unrelated" },
      { source: "other" },
      { archive: path.join(root, "unknown.kpt") },
      { key: " " },
      { archive: path.join(home, "operator", "archive.kpt") },
      { operation: "tenant-forget" },
    ]) {
      setProfile({ ...profile, ...overrides });
      await assert.rejects(call("read"), /private tenant operation/);
    }
    setProfile(profile);
    fs.writeFileSync(config, '{"tenant":"south",' + JSON.stringify(profile).slice(1));
    await assert.rejects(call("read"), /private tenant operation/);
    setProfile(profile);
    fs.chmodSync(config, 0o644);
    await assert.rejects(call("read"));
    fs.chmodSync(config, 0o600);
    fs.renameSync(config, config + ".hold");
    fs.symlinkSync(config + ".hold", config);
    await assert.rejects(call("read"));
    fs.unlinkSync(config);
    fs.renameSync(config + ".hold", config);
    const id = require("node:crypto").randomUUID();
    const journal = workspace.console.migrationHistory();
    journal.begin({ id, kind: "revision", target: "registry", revision: "pending" });
    try {
      await assert.rejects(call("review", { revision: descriptor.revision }), /Stop this service/);
    } finally {
      journal.finish({ id, status: "rejected" });
    }
    const plan = await call("review", { revision: descriptor.revision });
    assert.equal((await call("status", { id: plan.id })).status, "awaiting");
    const other = require("node:crypto").randomUUID();
    journal.begin({ id: other, kind: "revision", target: "registry", revision: "pending" });
    try {
      await assert.rejects(call("commit", { id: plan.id, confirmed: true }), /Stop this service/);
      assert.equal((await call("status", { id: plan.id })).status, "rejected");
    } finally {
      journal.finish({ id: other, status: "rejected" });
    }
    await assert.rejects(call("commit", { id: plan.id, confirmed: true }));
    const next = await call("review", { revision: descriptor.revision });
    assert.equal((await call("cancel", { id: next.id })).status, "cancelled");
    assert.deepEqual(await call("status", { id: next.id }), { id: next.id, status: "cancelled" });
    await assert.rejects(call("commit", { id: next.id, confirmed: true }));
    await assert.rejects(call("status", { id }));
    assert.equal(transfers(), 0);
    assert.ok(!fs.existsSync(archive));
  },
);

test("Only the trusted local project capability can operate on a tenant archive", options, async (t) => {
  const { root, transfers } = await fixture(t);
  const host = await require("../gui/server")({ port: "0", chooseFolder: async () => root });
  t.after(() => host.close());
  const origin = "http://127.0.0.1:" + host.address().port;
  const post = (route, body, token, source = origin) =>
    fetch(origin + route, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: source,
        connection: "close",
        "x-kimepop-session": token,
        authorization: "Bearer synthetic-only",
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const request = { action: "tenant-operations", operation: "read" };
  assert.equal((await post("/database", request, "")).status, 403);
  const { session } = await (await post("/choose", {}, "")).json();
  assert.equal((await post("/database", request, session, "https://invalid.test")).status, 403);
  assert.equal((await post("/database", request, session)).status, 200);
  assert.equal((await post("/database", { ...request, path: "other" }, session)).status, 422);
  const descriptor = await (await post("/database", request, session)).json();
  const plan = await (
    await post("/database", { ...request, operation: "review", revision: descriptor.revision }, session)
  ).json();
  const duplicate =
    '{"id":"invalid","action":"tenant-operations","operation":"commit","id":"' +
    plan.id +
    '","confirmed":true}';
  assert.equal((await post("/database", duplicate, session)).status, 400);
  assert.equal(
    (await post("/database", { ...request, operation: "cancel", id: plan.id }, session)).status,
    200,
  );
  assert.equal(transfers(), 0);
});

test(
  "Go enterprise import authenticates the archive and binds a distinct empty destination",
  options,
  async (t) => {
    const {
      source,
      archive,
      call,
      publicOnly,
      prepareImport,
      imported,
      verifyCopy,
      destination,
      digest,
      db,
      setProfile,
      home,
    } = await fixture(t);
    const profile = prepareImport();
    const descriptor = await call("read");
    assert.equal(descriptor.action, "tenant-import");
    assert.equal(descriptor.active, "records.db");
    assert.equal(descriptor.database, "restored.db");
    const review = async () => call("review", { revision: (await call("read")).revision });
    const commit = (id) => call("commit", { id, confirmed: true });
    const checksum = digest(archive),
      active = digest(source);
    for (const invalid of [source, archive, path.join(home, "does-not-exist.db")]) {
      setProfile({ ...profile, destination: invalid });
      await assert.rejects(call("read"));
    }
    const alias = path.join(home, "alias.db");
    fs.symlinkSync(destination, alias);
    setProfile({ ...profile, destination: alias });
    await assert.rejects(call("read"));
    setProfile({ ...profile, key: require("node:crypto").randomBytes(32).toString("base64") });
    await assert.rejects(review());
    setProfile(profile);
    const plan = await review();
    publicOnly(plan);
    assert.equal(plan.sha256, checksum);
    assert.equal(plan.bytes, fs.statSync(archive).size);
    assert.equal(plan.records, 1);
    assert.equal(imported(), 0);
    db(
      (conn) =>
        conn
          .prepare("INSERT INTO kp_records(module,id,version,data) SELECT 'ticket', 'other', 1, ?")
          .run(JSON.stringify({ ticketId: "other", version: 1, name: "test" })),
      destination,
    );
    await assert.rejects(commit(plan.id));
    await assert.rejects(review());
    assert.equal(imported(), 0);
    db((conn) => conn.exec("DELETE FROM kp_records WHERE id='other'"), destination);
    const next = await review();
    const result = await commit(next.id);
    publicOnly(result);
    assert.equal(result.status, "complete");
    assert.equal(result.sha256, checksum);
    await assert.rejects(commit(next.id));
    await assert.rejects(review());
    assert.equal(digest(source), active);
    assert.equal(digest(archive), checksum);
    verifyCopy();
  },
);

const localPostgres = { skip: options.skip || !process.env.KP_PRIVATE_PG_BIN, timeout: 150000 };
test(
  "Loopback PostgreSQL transfers bind the exact service and leave active traffic on the source",
  localPostgres,
  async (t) => {
    const { pg, profile, source, destination, archive, setProfile, run, env, call, digest, publicOnly } =
      await fixture(t, { postgres: true });
    const count = async (db, action) =>
      (await pg.sql("SELECT count(*)::int AS n FROM kp_migration_events WHERE operation=$1", [action], db))[0]
        .n;
    const preview = async () => call("review", { revision: (await call("read")).revision });
    const commit = (id) => call("commit", { id, confirmed: true });
    const first = await call("read");
    publicOnly(first);
    assert.equal(first.database, "kp_active/public");
    assert.equal(first.driver, "postgres");
    const before = await preview();
    assert.equal(before.records, 1);
    assert.equal(await count("kp_active", "tenant-export"), 0);
    assert.ok(!fs.existsSync(archive));
    const exported = await commit(before.id);
    publicOnly(exported);
    assert.equal(exported.status, "complete");
    assert.equal(exported.sha256, digest(archive));
    assert.equal(await count("kp_active", "tenant-export"), 1);
    run(["migrate", "apply"], { DATABASE_URL: destination });
    const next = { ...profile, operation: "tenant-import", destination };
    for (const invalid of [
      source,
      destination.replace("127.0.0.1", "db.invalid"),
      destination.replace("127.0.0.1", "localhost"),
      destination + "&host=other.invalid",
      destination.replace("public", "public,unsafe"),
      destination.replace("sslmode=disable", "sslmode=prefer"),
      destination + "#other",
      destination.replace("postgres:", "file:"),
      destination.replace("kp_destination", "kp_active"),
    ]) {
      setProfile({ ...next, destination: invalid });
      await assert.rejects(call("read"));
    }
    setProfile(next);
    const reviewed = await preview();
    publicOnly(reviewed);
    assert.equal(reviewed.active, "kp_active/public");
    assert.equal(reviewed.database, "kp_destination/public");
    assert.equal(reviewed.sha256, exported.sha256);
    assert.equal(reviewed.records, 1);
    assert.equal(await count("kp_destination", "tenant-import"), 0);
    const imported = await commit(reviewed.id);
    publicOnly(imported);
    assert.equal(imported.status, "complete");
    assert.equal(await count("kp_destination", "tenant-import"), 1);
    assert.equal(await count("kp_active", "tenant-import"), 0);
    for (const name of ["kp_active", "kp_destination"]) {
      const rows = await pg.sql("SELECT id,data FROM kp_records", [], name);
      assert.equal(rows.length, 1);
      assert.ok(rows[0].id === "t1" && rows[0].data.name === "hidden-example");
    }
    assert.ok(env.DATABASE_URL === source);
    await assert.rejects(commit(reviewed.id));
    await assert.rejects(preview());
    assert.equal(await count("kp_destination", "tenant-import"), 1);
    t.diagnostic(pg.version);
  },
);

test(
  "PostgreSQL provision review creates one dormant isolated schema for the exact approved role",
  localPostgres,
  async (t) => {
    const { pg, source, call, run, prepareProvision, provisioned, verifyProvision, publicOnly, setProfile } =
      await fixture(t, { postgres: true });
    const profile = await prepareProvision();
    const scope = { KIMEPOP_TENANT_SCHEMA: profile.schema, KIMEPOP_TENANT_ROLE: profile.role };
    const preview = async () => call("review", { revision: (await call("read")).revision });
    const commit = (id) => call("commit", { id, confirmed: true });
    const args = ["migrate", "tenant-provision"];
    const native = JSON.parse(run([...args, "--preview"], scope));
    publicOnly(native);
    assert.equal(native.status, "preview");
    assert.equal(native.modules, 1);
    assert.equal(native.schema, profile.schema);
    assert.equal(native.role, profile.role);
    run([...args, "--approve", native.approval], { ...scope, SERVICE_PURPOSE: "other" }, undefined, false);
    assert.equal(await provisioned(), 0);
    for (const overrides of [
      { owner: source.replace("127.0.0.1", "external.invalid") },
      { owner: source.replace("kp_active", "kp_destination") },
      { role: "kp_owner" },
      { schema: "public" },
      { schema: "other,public" },
      { role: "wrong role" },
      { key: "other" },
    ]) {
      setProfile({ ...profile, ...overrides });
      await assert.rejects(call("read"));
    }
    setProfile(profile);
    const first = await preview();
    publicOnly(first);
    assert.equal(first.database, "kp_active/offline_north");
    assert.equal(first.active, "kp_active/public");
    assert.equal(first.role, "offline_service");
    assert.equal(first.modules, 1);
    assert.equal(first.approval, undefined);
    assert.equal(first.archive, undefined);
    await assert.rejects(commit("00000000-0000-4000-8000-000000000000"));
    // A role dropped and recreated with the same name is a different principal.
    await pg.sql("DROP ROLE offline_service");
    await pg.sql("CREATE ROLE offline_service NOLOGIN");
    run([...args, "--approve", native.approval], scope, undefined, false);
    await assert.rejects(commit(first.id));
    assert.equal(await provisioned(), 0);
    for (const [conflict, reset] of [
      ["ALTER ROLE offline_service LOGIN", "ALTER ROLE offline_service NOLOGIN"],
      ["ALTER ROLE offline_service BYPASSRLS", "ALTER ROLE offline_service NOBYPASSRLS"],
      ["GRANT offline_service TO kp_reader", "REVOKE offline_service FROM kp_reader"],
      ["GRANT kp_reader TO offline_service", "REVOKE kp_reader FROM offline_service"],
      [
        "GRANT SELECT ON public.kp_records TO offline_service",
        "REVOKE SELECT ON public.kp_records FROM offline_service",
      ],
      [
        "ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO kp_reader",
        "ALTER DEFAULT PRIVILEGES REVOKE SELECT ON TABLES FROM kp_reader",
      ],
      ["CREATE SCHEMA offline_north", "DROP SCHEMA offline_north"],
    ]) {
      await pg.sql(conflict, [], "kp_active");
      await assert.rejects(preview());
      await pg.sql(reset, [], "kp_active");
      assert.equal(await provisioned(), 0);
    }
    const fresh = await preview();
    await assert.rejects(call("commit", { id: fresh.id, confirmed: true, role: "other" }));
    assert.equal(await provisioned(), 0);
    const result = await commit(fresh.id);
    publicOnly(result);
    assert.equal(result.status, "complete");
    assert.equal(result.modules, 1);
    assert.equal(result.sha256, undefined);
    assert.equal((await call("status", { id: fresh.id })).id, fresh.id);
    await verifyProvision();
    await assert.rejects(commit(fresh.id));
    await assert.rejects(preview());
    run([...args, "--preview"], scope, undefined, false);
    run(args, scope, undefined, false);
    await verifyProvision();
    t.diagnostic(pg.version);
  },
);
