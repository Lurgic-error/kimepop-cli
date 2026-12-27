const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { randomUUID, randomBytes } = require("node:crypto");
const fixture = require("./fixtures/node-tenant-operation.cjs");
const { readJSON, writeJSON } = require("../gui/settings");

const setup = { timeout: 150000 };
const key = () => randomBytes(32).toString("base64");

test(
  "Node transfer binds one isolated deployment and refuses unrelated operator and client choices",
  setup,
  async (t) => {
    const { source, archive, config, setProfile, env, publicOnly, count } = await fixture(t);
    const { profile, workspace, call, dir, info } = source;
    delete env.KIMEPOP_GUI_TENANT_OPERATIONS;
    assert.equal((await call("read")).state, "disabled");
    env.KIMEPOP_GUI_TENANT_OPERATIONS = config;
    const descriptor = await call("read");
    publicOnly(descriptor);
    const tenantSettings = readJSON(path.join(dir, "settings.json"));
    for (const changes of [
      { activation: "yes" },
      { root: path.dirname(source.root) },
      { service: "another" },
      { operation: "tenant-provision" },
      { driver: "mysql" },
      { driver: "mongodb" },
      { source: source.db },
      { purpose: "sales" },
      { tenant: "south" },
      { audience: "urn:kimepop:north:service:other" },
      { deployment: randomUUID() },
      { deployment: "../../other" },
      { archive: path.join(source.root, "sensitive.kpt") },
      { archive: path.join(dir, "sensitive.kpt") },
      { key: tenantSettings.values.ENCRYPTION_KEY },
      { key: "" },
      { stagingFieldKey: key() },
    ]) {
      setProfile({ ...profile, ...changes });
      await assert.rejects(call("read"), /private tenant operation/);
    }
    setProfile(profile);
    fs.chmodSync(config, 0o644);
    await assert.rejects(call("read"));
    fs.chmodSync(config, 0o600);
    fs.writeFileSync(config, '{"tenant":"other",' + JSON.stringify(profile).slice(1));
    await assert.rejects(call("read"));
    setProfile(profile);
    const child = workspace.child(info);
    t.after(() => child.console.close());
    await assert.rejects(
      child.console.handle("database", { action: "tenant-operations", operation: "read" }),
    );
    for (const choice of [{ source: source.db }, { deployment: info.id }, { key: key() }, { archive }])
      await assert.rejects(call("review", { revision: descriptor.revision, ...choice }));
    const deploymentFile = path.join(dir, "deployment.json");
    writeJSON(deploymentFile, { ...info, status: "unconfirmed" });
    await assert.rejects(source.review());
    writeJSON(deploymentFile, info);
    const plan = await source.review();
    await assert.rejects(call("commit", { id: plan.id }));
    await assert.rejects(call("commit", { id: plan.id, confirmed: true, target: "other" }));
    assert.equal((await call("status", { id: plan.id })).status, "awaiting");
    setProfile({ ...profile, key: key() });
    await assert.rejects(call("status", { id: plan.id }));
    await assert.rejects(call("cancel", { id: plan.id }));
    setProfile(profile);
    const withdrawals = path.join(workspace.console.directory(), "tenant-operation.withdrawals");
    writeJSON(withdrawals, [{ id: "invalid" }]);
    await assert.rejects(call("cancel", { id: plan.id }));
    assert.equal((await call("status", { id: plan.id })).status, "awaiting");
    writeJSON(
      withdrawals,
      Array.from({ length: 64 }, () => ({ id: randomUUID(), profile: "a".repeat(64) })),
    );
    assert.equal((await call("cancel", { id: plan.id })).status, "cancelled");
    assert.equal(readJSON(withdrawals).length, 64);
    publicOnly(readJSON(withdrawals));
    assert.equal(fs.statSync(withdrawals).mode & 0o077, 0);
    assert.deepEqual(await call("status", { id: plan.id }), { id: plan.id, status: "cancelled" });
    const reopened = require("../gui/project")(source.root, [
      process.execPath,
      require.resolve("../bin/cli"),
    ]);
    t.after(() => reopened.console.close());
    const status = () =>
      reopened.console.handle("database", {
        action: "tenant-operations",
        operation: "status",
        id: plan.id,
      });
    assert.deepEqual(await status(), { id: plan.id, status: "cancelled" });
    setProfile({ ...profile, key: key() });
    await assert.rejects(status());
    setProfile(profile);
    await assert.rejects(call("status", { id: randomUUID() }));
    await assert.rejects(call("cancel", { id: plan.id }));
    assert.equal((await call("read")).receipt, undefined);
    await assert.rejects(source.commit(plan.id));
    assert.ok(!fs.existsSync(archive));
    assert.equal(await count(source.db), 0);
  },
);

test(
  "An edited row, suspended tenant, busy writer and wrong scope invalidate the Node review",
  setup,
  async (t) => {
    const { source, sql, archive, ticket, count, setProfile } = await fixture(t);
    const { db, dir, profile } = source;
    const edit = (data) =>
      sql(db, "UPDATE kp_documents SET payload=$1 WHERE collection='ticket'", [JSON.stringify(data)]);
    const assertStale = async (changed, reset) => {
      const { id } = await source.review();
      await changed();
      await assert.rejects(source.commit(id));
      await reset();
      assert.equal((await source.call("status", { id })).status, "rejected");
      await assert.rejects(source.commit(id));
      assert.ok(!fs.existsSync(archive));
      assert.equal(await count(db), 0);
    };
    await assertStale(
      () => edit({ ...ticket, name: "hidden-change" }),
      () => edit(ticket),
    );
    await assertStale(
      () => setProfile({ ...profile, key: key() }),
      () => setProfile(profile),
    );
    await edit({ ...ticket, tenantId: "south" });
    await assert.rejects(source.review());
    await edit({ ...ticket, actor: { servicePurpose: "other" } });
    await assert.rejects(source.review());
    await edit(ticket);
    for (const file of ["operations.lock", "worker.lock"]) {
      const lease = path.join(dir, file);
      await assertStale(
        () => writeJSON(lease, { pid: process.pid, token: randomUUID() }),
        () => fs.unlinkSync(lease),
      );
    }
    await sql(db, "INSERT INTO kp_documents VALUES ('unknown','u','{}')");
    await assert.rejects(source.review());
    await sql(db, "DELETE FROM kp_documents WHERE collection='unknown'");
    await sql(db, "CREATE TRIGGER changed AFTER INSERT ON kp_documents BEGIN SELECT 1; END");
    await assert.rejects(source.review());
    await sql(db, "DROP TRIGGER changed");
    const plan = await source.review();
    const held = randomBytes(16);
    fs.writeFileSync(archive, held, { mode: 0o600 });
    await assert.rejects(source.commit(plan.id));
    assert.ok(fs.readFileSync(archive).equals(held));
    assert.equal(await count(db), 0);
  },
);

test("Only authenticated rows enter a separate empty, matching Node destination", setup, async (t) => {
  const { source, archive, sql, setProfile, receiver, count, rows, digest } = await fixture(t);
  assert.equal((await source.commit((await source.review()).id)).status, "complete");
  const data = fs.readFileSync(archive);
  const incoming = await receiver();
  const { db, destination, profile, review } = incoming;
  const activeHash = digest(db);
  const alias = path.join(path.dirname(destination), "alias.db");
  fs.symlinkSync(destination, alias);
  for (const changes of [
    { destination: db },
    { destination: source.db },
    { destination: alias },
    { destination: archive },
    { destination: path.join(path.dirname(destination), "missing.db") },
    { key: key() },
    { deployment: source.info.id },
  ]) {
    setProfile({ ...profile, ...changes });
    await assert.rejects(review());
  }
  setProfile(profile);
  for (const position of [0, 9, 44, data.length - 1]) {
    const changed = Buffer.from(data);
    changed[position] ^= 1;
    fs.writeFileSync(archive, changed);
    await assert.rejects(review());
  }
  fs.writeFileSync(archive, data);
  const { id } = await review();
  fs.truncateSync(archive, data.length - 5);
  await assert.rejects(incoming.commit(id));
  assert.equal((await incoming.call("status", { id })).status, "rejected");
  fs.writeFileSync(archive, data);
  const plan = await review();
  await sql(destination, "INSERT INTO kp_documents VALUES ('ticket','owned','{}')");
  await assert.rejects(incoming.commit(plan.id));
  await assert.rejects(review());
  assert.equal((await rows(destination)).length, 1);
  await sql(destination, "DELETE FROM kp_documents WHERE collection='ticket'");
  await sql(destination, "UPDATE kp_documents SET payload='{}' WHERE collection='_schema_revisions'");
  await assert.rejects(review());
  assert.equal(digest(db), activeHash);
  assert.equal(await count(destination), 0);
});

test(
  "Check status reconciles only the original interrupted export or import, never an unrelated history item",
  setup,
  async (t) => {
    const f = await fixture(t);
    async function interruptedCopy(site) {
      const { id } = await site.review();
      const dir = site.workspace.console.directory();
      const history = path.join(dir, "migrations", id + ".json");
      const pending = path.join(dir, "tenant-operation.pending");
      const latest = path.join(dir, "tenant-operation.latest");
      // Fault injection at the private result write, after the SQL transaction
      // commits. No mock SQL, encryption, data, journal, status or approvals.
      const rename = fs.renameSync;
      let failed = false;
      fs.renameSync = function (from, to) {
        if (to === latest && !failed) {
          failed = true;
          throw Error("Simulate interrupted receipt publication");
        }
        return rename.call(this, from, to);
      };
      try {
        assert.equal((await site.commit(id)).status, "unconfirmed");
      } finally {
        fs.renameSync = rename;
      }
      assert.ok(failed);
      const copy = site.destination || site.db;
      assert.equal(await f.count(copy), 1);
      const dbHash = f.digest(copy);
      const restarted = require("../gui/project")(site.root, [
        process.execPath,
        require.resolve("../bin/cli"),
      ]);
      t.after(() => restarted.console.close());
      const handle = (operation, body) =>
        restarted.console.handle("database", { action: "tenant-operations", operation, ...body });
      const status = () => handle("status", { id });
      const receipt = readJSON(history);
      const start = readJSON(pending);
      assert.equal(receipt.status, "unconfirmed");
      await assert.rejects(handle("status", { id: randomUUID() }));
      await assert.rejects(handle("commit", { id, confirmed: true }));
      await assert.rejects(handle("review", { revision: (await handle("read")).revision }));
      for (const changes of [
        { revision: "f".repeat(64) },
        { target: "other" },
        { kind: "revision" },
        { checksum: "e".repeat(64) },
        { status: "rejected" },
      ]) {
        writeJSON(history, { ...receipt, ...changes });
        assert.equal((await status()).status, "unconfirmed");
        assert.ok(fs.existsSync(pending));
      }
      writeJSON(history, receipt);
      writeJSON(pending, { ...start, revision: "f".repeat(64) });
      assert.equal((await status()).status, "unconfirmed");
      writeJSON(pending, start);
      const made = fs.readFileSync(f.archive);
      fs.writeFileSync(f.archive, made.subarray(0, made.length - 2));
      assert.equal((await status()).status, "unconfirmed");
      fs.writeFileSync(f.archive, made);
      const recovered = await status();
      f.publicOnly(recovered);
      assert.equal(recovered.status, "complete");
      assert.equal(recovered.sha256, f.digest(f.archive));
      assert.deepEqual(await status(), recovered);
      assert.equal(readJSON(history).status, "complete");
      assert.equal(readJSON(latest).id, id);
      assert.ok(!fs.existsSync(pending));
      assert.equal(await f.count(copy), 1);
      assert.equal(f.digest(copy), dbHash);
    }
    await interruptedCopy(f.source);
    await interruptedCopy(await f.receiver());
  },
);

test(
  "Node PostgreSQL refuses a login with access outside its isolated schema",
  {
    ...setup,
    skip: !process.env.KP_PRIVATE_PG_BIN,
  },
  async (t) => {
    const { source, pg, archive, count } = await fixture(t, { postgres: true });
    const { id } = await source.review();
    await pg.sql("CREATE SCHEMA extra", [], "kp_source");
    await pg.sql("GRANT USAGE ON SCHEMA extra TO kp_reader", [], "kp_source");
    await assert.rejects(source.commit(id));
    await assert.rejects(source.review());
    assert.equal(await count(source.db), 0);
    assert.ok(!fs.existsSync(archive));
  },
);

test(
  "Node never exposes a protected field or moves its key when staging a live tenant",
  {
    skip: !process.env.KP_OPERATIONS_LIVE,
    timeout: 300000,
  },
  async (t) => {
    const { createHash } = require("node:crypto");
    const jwt = require("jsonwebtoken");
    const managed = require("./fixtures/managed-service.cjs");
    const f = await fixture(t, { fields: "name:string!,memo:encrypted", seed: false });
    const { source } = f;
    const secret = randomBytes(24).toString("hex");
    const child = source.workspace.child(source.info);
    t.after(() => child.console.close());
    const credentials = readJSON(path.join(source.dir, "settings.json")).values;
    const operation = (route, action, fields) =>
      child.console.handle(route, {
        action,
        ...fields,
        revision: child.read().revision,
        confirmed: true,
      });
    const origin = await managed(operation, "start");
    const create = async (tenant) => {
      const token = jwt.sign(
        {
          tenant,
          purpose: "orders",
          userId: "synthetic",
          permissions: ["ticket:read", "ticket:create"],
        },
        credentials.JWT_SECRET,
        { issuer: source.info.issuer, audience: source.info.audience, expiresIn: 90 },
      );
      const reply = await fetch(origin + "/api/v1/tickets", {
        method: "POST",
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify({ name: "hidden-title", memo: secret }),
        signal: AbortSignal.timeout(15000),
      });
      assert.ok(!(await reply.text()).includes(secret));
      return reply.status;
    };
    try {
      await assert.rejects(source.review());
      assert.equal(await create("south"), 401);
      assert.equal(await create("north"), 201);
    } finally {
      await managed(operation, "stop");
    }
    const original = await f.rows(source.db);
    assert.ok(!JSON.stringify(original).includes(secret));
    const record = JSON.parse(original.find((row) => row.collection === "ticket").payload);
    assert.ok(record.memo.startsWith("aes-gcm:1:"));
    const plan = await source.review();
    assert.equal(plan.records, 1);
    const complete = await source.commit(plan.id);
    assert.equal(complete.status, "complete");
    const copy = await f.receiver();
    const receiverSettings = path.join(copy.dir, "settings.json");
    const before = f.digest(receiverSettings);
    const sourceKey = credentials.KIMEPOP_FIELD_KEY;
    const fingerprint = createHash("sha256").update(Buffer.from(sourceKey, "base64")).digest("hex");
    await assert.rejects(copy.review());
    f.setProfile({ ...copy.profile, stagingFieldFingerprint: "0".repeat(64) });
    await assert.rejects(copy.review());
    assert.deepEqual(await f.rows(copy.destination), []);
    f.setProfile({ ...copy.profile, stagingFieldFingerprint: fingerprint });
    const review = await copy.review();
    const result = await copy.commit(review.id);
    assert.equal(result.status, "complete");
    assert.equal(f.digest(receiverSettings), before);
    const restored = await f.rows(copy.destination);
    assert.ok(JSON.stringify(original) === JSON.stringify(restored), "Protected record and audit preserved");
    const restoredRow = JSON.parse(restored.find((row) => row.collection === "ticket").payload);
    // Verify the staged ciphertext through the generated field reader with
    // the independently retained synthetic source key. No key was rotated.
    const field = require(path.join(copy.root, "src/core/db/fieldPersistence.js"));
    process.env.KIMEPOP_FIELD_KEY = sourceKey;
    try {
      assert.ok(field.decryptField(restoredRow.memo, "ticket", restoredRow.ticketId, "memo") === secret);
    } finally {
      delete process.env.KIMEPOP_FIELD_KEY;
    }
    const publicEvidence = JSON.stringify([
      plan,
      complete,
      review,
      result,
      readJSON(path.join(copy.workspace.console.directory(), "tenant-operation.latest")),
    ]);
    for (const item of [sourceKey, secret, credentials.JWT_SECRET, fingerprint, record.memo]) {
      assert.ok(!publicEvidence.includes(item));
      assert.ok(!fs.readFileSync(f.archive).includes(item));
    }
  },
);

test("Node refuses unsupported SQLite constraints before publishing an archive", setup, async (t) => {
  const f = await fixture(t);
  const sql = (query) => f.sql(f.source.db, query);
  await sql("ALTER TABLE kp_documents RENAME TO previous");
  await sql(
    "CREATE TABLE kp_documents(collection varchar(128) NOT NULL CHECK(collection<>'_tenant_operations'), record varchar(64) NOT NULL,payload text NOT NULL,PRIMARY KEY(collection,record))",
  );
  await sql("INSERT INTO kp_documents SELECT * FROM previous");
  await sql("DROP TABLE previous");
  await assert.rejects(f.source.review());
  assert.equal(await f.count(f.source.db), 0);
  assert.equal(fs.existsSync(f.archive), false);
});

test(
  "Node verifies complete generated schema and field rule files without executing a prefix",
  setup,
  async (t) => {
    const f = await fixture(t);
    const { root } = f.source;
    const marker = path.join(root, "unexpected-execution");
    for (const name of ["schema.js", "fieldRules.js"]) {
      const file = path.join(root, "src/modules/ticket/_generated", name);
      const original = fs.readFileSync(file);
      fs.writeFileSync(
        file,
        "require('node:fs').writeFileSync('unexpected-execution', 'sample');\n" + original,
      );
      await assert.rejects(f.source.review());
      assert.equal(fs.existsSync(marker), false);
      assert.equal(await f.count(f.source.db), 0);
      assert.equal(fs.existsSync(f.archive), false);
      fs.writeFileSync(file, original);
    }
    assert.equal((await f.source.review()).records, 1);
  },
);

test(
  "Node project sessions reject untrusted fields and serialize competing operator approvals",
  setup,
  async (t) => {
    const f = await fixture(t);
    const { source, publicOnly, count } = f;
    const web = await require("./fixtures/source-history.cjs").host(source.root);
    t.after(async () => web.close());
    const body = { action: "tenant-operations", operation: "read" };
    const descriptor = await web.request("/database", body);
    publicOnly(descriptor);
    await web.request("/database", { ...body, source: "unexpected" }, 422);
    const response = await fetch(web.origin + "/database", {
      method: "POST",
      headers: { origin: web.origin, "content-type": "application/json", connection: "close" },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 403);
    const child = await web.request("/tenants", { action: "open", id: source.info.id });
    await web.request("/database", body, 422, child.session);
    const direct = await source.review();
    const other = await web.request("/database", {
      ...body,
      operation: "review",
      revision: descriptor.revision,
    });
    const first = await source.commit(direct.id);
    assert.equal(first.status, "complete");
    await web.request("/database", { ...body, operation: "commit", id: other.id, confirmed: true }, 422);
    const winner = await web.request("/database", { ...body, operation: "status", id: direct.id });
    const loser = await web.request("/database", { ...body, operation: "status", id: other.id });
    assert.deepEqual(winner, first);
    assert.equal(loser.status, "rejected");
    assert.equal(await count(source.db), 1);
  },
);
