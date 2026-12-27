const { test } = require("node:test");
const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const database = require("../gui/database");

const hash = (raw) => createHash("sha256").update(raw).digest("hex");
const privateMarker = "unpublished_column";

test("copy checks stop before reading PostgreSQL history on a restricted or different database", async () => {
  const calls = [];
  let destination = "other";
  const db = {
    query: async (query) => {
      calls.push(query);
      if (query.includes("current_database()")) return { rows: [{ namespace: "public", database: destination }] };
      if (query.includes("FROM pg_class"))
        return { rows: [{ name: "kp_documents", relkind: "r", reader: true, relrowsecurity: true }] };
      if (query.includes("has_schema_privilege")) return { rows: [{ reader: true }] };
      if (/^SELECT/.test(query)) throw Error("A restricted storage layout was queried");
      return { rows: [] };
    },
  };
  const check = () =>
    require("../gui/restore-ledger")(db, {
      driver: "postgres",
      database: "recovery",
      design: { runtime: "node", name: "demo" },
      maxEvents: 1024,
      maxRevisions: 512,
      stop: (reason) => {
        throw Error(reason);
      },
    });
  await assert.rejects(check(), /unavailable/);
  assert.equal(calls[0], "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  assert.equal(calls.at(-1), "ROLLBACK");
  destination = "recovery";
  await assert.rejects(check(), /denied/);
  assert.ok(!calls.some((query) => query.includes("FROM public.kp_documents")));
  assert.equal(calls.at(-1), "ROLLBACK");
});

function fixture(t, runtime) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-version-check-")));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const go = runtime === "go";
  const root = path.join(dir, "demo");
  const stateDir = path.join(dir, "state");
  const folder = path.join(root, "migrations", go ? "" : "kimepop");
  fs.mkdirSync(folder, { recursive: true });
  fs.mkdirSync(stateDir, { mode: 0o700 });
  const file = path.join(root, "app.db");
  const design = { name: "demo", runtime, database: "sqlite", nodeDatabase: "sqlite", modules: [] };
  const env = { DATABASE_URL: file };
  let source = hash("initial");
  const ctx = { root, stateDir, read: () => ({ design, revision: source }), busy: () => false };
  const settings = require("../gui/settings")(ctx);
  const db = database({ ...ctx, settings, env: () => ({ ...settings.env(), ...env }) });
  const send = (action, extra = {}) => db.handle({ action, revision: settings.snapshot().revision, ...extra });
  const commit = (plan) => send("commit", { id: plan.id, confirmed: true });
  const backup = async () => commit(await send("prepare", { operation: "backup" }));
  const review = (saved, target = "recovery") =>
    send("prepare", { operation: "restore", target, backup: saved.id });
  const connection = new DatabaseSync(file);
  t.after(() => connection.close());
  connection.exec(
    go
      ? "CREATE TABLE kp_migrations(version INTEGER PRIMARY KEY,project TEXT,tenant TEXT,service TEXT,checksum TEXT,fingerprint TEXT,applied TEXT)"
      : "CREATE TABLE kp_documents(collection TEXT,record TEXT,payload TEXT,PRIMARY KEY(collection,record))",
  );
  function revision(version, prior, alternate = false) {
    const name = alternate ? "alternate" : "base";
    const filename = path.join(folder, String(version).padStart(6, "0") + "-" + name + ".json");
    const meta = { version, name, parent: prior?.checksum || "" };
    const fields = { [privateMarker]: hash("demo") };
    const contract = hash("contract" + version);
    const profile = { project: design.name, driver: "sqlite" };
    const declaration = go
      ? { ...meta, schema: { ...profile, enterprise: false, fields, statements: [] } }
      : { ...meta, ...profile, fields: { [privateMarker]: { hash: contract, base: contract } }, contract };
    const raw = JSON.stringify(declaration, null, 2) + "\n";
    fs.writeFileSync(filename, raw);
    const checksum = hash(raw);
    source = checksum;
    return { filename, version, checksum, contract };
  }
  function apply(record, index = record.version, operation = "apply") {
    const now = new Date().toISOString();
    if (go) {
      if (operation === "rollback")
        connection.prepare("DELETE FROM kp_migrations WHERE version=?").run(record.version);
      else
        connection
          .prepare("INSERT INTO kp_migrations VALUES(?,?,?,?,?,?,?)")
          .run(record.version, design.name, "", "", record.checksum, hash("fingerprint"), now);
    } else {
      const _id = String(index).padStart(12, "0");
      connection.prepare("INSERT INTO kp_documents VALUES('_schema_revisions',?,?)").run(
        _id,
        JSON.stringify({
          _id,
          operation,
          project: design.name,
          driver: "sqlite",
          version: record.version,
          checksum: record.checksum,
          contract: record.contract,
          at: now,
        }),
      );
    }
  }
  const first = revision(1);
  apply(first);
  return { root, stateDir, connection, folder, file, env, backup, review, commit, send, revision, apply, first };
}

for (const runtime of ["go", "node"]) {
  test(runtime + " checks only the named restored copy, before switching profiles", async (t) => {
    const f = fixture(t, runtime);
    const backup = await f.backup();
    const second = f.revision(2, f.first);
    f.apply(second);
    const restored = await f.commit(await f.review(backup));
    const checked = { id: restored.id, source: second.checksum };
    const before = await f.send("read");
    assert.ok(before.history.find((job) => job.id === restored.id)?.verifiable);
    const current = path.join(f.stateDir, restored.id + ".db");
    const snapshot = () =>
      [f.file, current, "settings.json", "backups.json"].map((file) =>
        hash(fs.readFileSync(path.resolve(f.stateDir, file))),
      );
    const original = snapshot();
    const check = (extra) => f.send("verify-copy", { ...checked, ...extra });
    const status = await check();
    assert.deepEqual(status, {
      id: restored.id,
      target: "recovery",
      bytes: "match",
      versionCheck: { state: "behind", source: "changed", snapshot: 1, project: 2 },
    });
    assert.doesNotMatch(JSON.stringify(status), new RegExp(privateMarker));
    for (const bad of [
      { id: backup.id },
      { id: [restored.id] },
      { source: f.first.checksum },
      { revision: "stale" },
      { confirmed: true },
      { target: "app" },
      { uri: f.file },
      { sql: "select 1" },
    ])
      await assert.rejects(check(bad), /review|copy|changed/i);
    assert.deepEqual(snapshot(), original);
    assert.deepEqual(await f.send("read"), before);
    // The journal receipt stays historical. A new inspection reads this copy.
    const copy = new DatabaseSync(current);
    try {
      copy.exec(runtime === "go" ? "DELETE FROM kp_migrations" : "DELETE FROM kp_documents");
    } finally {
      copy.close();
    }
    assert.deepEqual(await check(), {
      id: restored.id,
      target: "recovery",
      bytes: "changed",
      versionCheck: { state: "no-history", source: "changed" },
    });
    assert.equal((await f.send("status", { id: restored.id })).versionCheck.state, "behind");
    assert.equal(snapshot()[0], original[0]);
    assert.equal((await f.send("read")).active, before.active);
    fs.writeFileSync(current + "-wal", "busy", { flag: "wx" });
    assert.equal((await check()).versionCheck.state, "in-use");
    fs.unlinkSync(current + "-wal");
    fs.unlinkSync(current);
    fs.symlinkSync(f.file, current);
    assert.equal((await check()).versionCheck.state, "unavailable");
    fs.unlinkSync(current);
    assert.equal((await check()).versionCheck.state, "unavailable");
    assert.equal(fs.existsSync(current), false);
  });

  test(runtime + " fresh checks distinguish source, access and history limits", async (t) => {
    const f = fixture(t, runtime);
    const restored = await f.commit(await f.review(await f.backup()));
    const check = () => f.send("verify-copy", { id: restored.id, source: f.first.checksum });
    assert.equal((await check()).versionCheck.state, "match");
    f.env.SERVICE_PURPOSE = "limited";
    await assert.rejects(check(), /unavailable|scope|connection/i);
    assert.ok(!(await f.send("read")).history[0].verifiable);
    delete f.env.SERVICE_PURPOSE;
    const current = path.join(f.stateDir, restored.id + ".db");
    const copy = new DatabaseSync(current);
    try {
      copy.exec(
        runtime === "go" ? "UPDATE kp_migrations SET tenant='other'" : "UPDATE kp_documents SET payload='{}'",
      );
    } finally {
      copy.close();
    }
    const invalid = await check();
    assert.deepEqual(invalid.versionCheck, { state: "invalid-history", source: "same" });
    fs.writeFileSync(f.first.filename, "{}");
    assert.equal((await check()).versionCheck.state, "invalid-source");
    fs.truncateSync(f.first.filename, 4 * 1024 * 1024 + 1);
    assert.equal((await check()).versionCheck.state, "limit");
    fs.unlinkSync(f.first.filename);
    assert.equal((await check()).versionCheck.state, "no-source");
    const configFile = path.join(f.stateDir, "settings.json");
    const config = JSON.parse(fs.readFileSync(configFile, "utf8"));
    config.profiles[0].uri = f.file;
    fs.writeFileSync(configFile, JSON.stringify(config));
    await assert.rejects(check(), /original|restored copy|profile/i);
    assert.ok(!(await f.send("read")).history[0].verifiable);
  });

  test(
    runtime + " reopening the original revision checks its current identity, not the historical warning",
    async (t) => {
      const f = fixture(t, runtime);
      const original = await f.backup();
      const second = f.revision(2, f.first);
      const restored = await f.commit(await f.review(original));
      assert.equal(restored.versionCheck.source, "changed");
      fs.unlinkSync(second.filename);
      const reopened = f.revision(1);
      const fresh = await f.send("verify-copy", { id: restored.id, source: reopened.checksum });
      assert.deepEqual(fresh.versionCheck, { state: "match", project: 1, snapshot: 1, source: "same" });
      assert.equal((await f.send("status", { id: restored.id })).versionCheck.source, "changed");
    },
  );

  test(runtime + " restore compares the selected snapshot only and preserves the original database", async (t) => {
    const f = fixture(t, runtime);
    const initial = await f.backup();
    const ready = await f.review(initial);
    assert.deepEqual(ready.versionCheck, { state: "match", source: "same", snapshot: 1, project: 1 });
    const second = f.revision(2, f.first);
    await assert.rejects(f.commit(ready), /changed|review/i);
    f.apply(second);
    const populated = await f.backup();
    const original = hash(fs.readFileSync(f.file));
    const before = fs.readdirSync(f.stateDir);
    const stale = await f.review(initial);
    assert.deepEqual(stale.versionCheck, { state: "behind", source: "changed", snapshot: 1, project: 2 });
    assert.doesNotMatch(JSON.stringify(stale), new RegExp(privateMarker));
    assert.deepEqual(fs.readdirSync(f.stateDir), before);
    assert.equal(hash(fs.readFileSync(f.file)), original);
    const restored = await f.commit(stale);
    assert.equal(restored.status, "complete");
    assert.deepEqual((await f.send("status", { id: restored.id })).versionCheck, stale.versionCheck);
    assert.equal(hash(fs.readFileSync(f.file)), original);
    assert.equal(hash(fs.readFileSync(path.join(f.stateDir, restored.id + ".db"))), initial.sha256);
    fs.unlinkSync(second.filename);
    assert.equal((await f.review(populated, "copy2")).versionCheck.state, "ahead");
    f.revision(2, f.first, true);
    const conflict = (await f.review(populated, "copy3")).versionCheck;
    assert.deepEqual(conflict, { state: "diverged", source: "changed", snapshot: 2, project: 2, first: 2 });
  });

  test(runtime + " restore handles rollback history and never treats unknown revisions as current", async (t) => {
    const f = fixture(t, runtime);
    const second = f.revision(2, f.first);
    f.apply(second);
    f.apply(second, 3, "rollback");
    const rolled = await f.backup();
    assert.deepEqual((await f.review(rolled)).versionCheck, {
      state: "behind",
      source: "same",
      snapshot: 1,
      project: 2,
    });
    f.apply(second, 4);
    const latest = await f.backup();
    assert.equal((await f.review(latest)).versionCheck.state, "match");
    f.connection.exec(
      runtime === "go"
        ? "UPDATE kp_migrations SET tenant='different' WHERE version=1"
        : "UPDATE kp_documents SET payload='{}' WHERE record='000000000001'",
    );
    const damaged = await f.backup();
    assert.deepEqual((await f.review(damaged)).versionCheck, { state: "unknown", source: "same" });
    fs.writeFileSync(second.filename, "{}");
    assert.equal((await f.review(latest)).versionCheck.state, "unknown");
    fs.unlinkSync(second.filename);
    fs.symlinkSync(f.first.filename, second.filename);
    assert.equal((await f.review(latest)).versionCheck.state, "unknown");
  });

  test(runtime + " scopes and inspection limits preserve an explicit unknown status", async (t) => {
    const f = fixture(t, runtime);
    const saved = await f.backup();
    f.env.KIMEPOP_TENANT_MODE = "isolated";
    assert.deepEqual((await f.review(saved)).versionCheck, { state: "unknown", source: "same" });
    delete f.env.KIMEPOP_TENANT_MODE;
    f.env.SERVICE_PURPOSE = "limited";
    assert.deepEqual((await f.review(saved)).versionCheck, { state: "unknown", source: "same" });
    delete f.env.SERVICE_PURPOSE;
    assert.equal((await f.review(saved)).versionCheck.state, "match");
    fs.truncateSync(f.first.filename, 4 * 1024 * 1024 + 1);
    assert.deepEqual((await f.review(saved)).versionCheck, { state: "unknown", source: "same" });
  });
}
