const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const request = require("supertest");
const driver = process.env.KP_NUMBER_DB || "sqlite";
const mongo = driver === "mongodb";
const ready = [
  "helmet",
  "swagger-jsdoc",
  ...(mongo ? [] : ["knex", "mingo", { sqlite: "better-sqlite3", postgres: "pg", mysql: "mysql2" }[driver]]),
].every((name) => {
  try {
    require.resolve(name);
    return true;
  } catch {
    return false;
  }
});

test(
  "upgrade plain sequence, review and backfill without renumbering on " + driver,
  { skip: !ready && "Install generated dependencies and set NODE_PATH" },
  async (t) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "kp-backfill-test-"));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const root = path.join(cwd, "ledger");
    const run = (dir, ...args) =>
      execFileSync(process.execPath, [require.resolve("../../bin/cli"), ...args], {
        cwd: dir,
        stdio: "pipe",
        encoding: "utf8",
      });
    run(cwd, "new", "ledger", "--db", driver);
    run(
      root,
      "m",
      "ticket",
      "-f",
      "name:string!,serial:sequence",
      "--statuses",
      "draft,approved,cancelled,archived",
    );
    const file = path.join(root, "src/modules/ticket/ticket.spec.js");
    const spec = require(file);
    const regen = () => {
      fs.writeFileSync(file, "module.exports = " + JSON.stringify(spec, null, 2) + ";\n");
      run(root, "generate");
    };
    Object.assign(spec.fields.serial.numbering, { format: "T-{number}", width: 4, start: 50 });
    regen();
    const custom = path.join(root, "src/modules/ticket/policies/ticket.policy.js");
    fs.appendFileSync(custom, "\n// authored\n");
    process.env.NODE_ENV = "test";
    process.env.AUTH_MODE = "dev";
    process.env.LOG_LEVEL = "silent";
    const load = (file) => require(path.join(root, "src", file));
    // The host and generated app can resolve the same Mongoose singleton.
    // A global disconnect would close the test owner's cleanup connection too.
    const disconnect = () => mongo ? load("db").mongoose.connection.close() : load("db").disconnectDatabase();
    t.after(disconnect);
    if (mongo) {
      const conn = await require("./mongo").connect(t, { replicaSet: true });
      const url = new URL(conn.client.s.url);
      url.pathname = "/" + conn.name;
      process.env.MONGO_URI = url.href;
    } else {
      process.env.DATABASE_URL =
        driver === "sqlite" ? path.join(root, "data.sqlite") : process.env["KP_" + driver.toUpperCase()];
      if (driver === "mysql") process.env.MYSQL_SERVER_PUBLIC_KEY_FILE = process.env.KP_MYSQL_PUBLIC_KEY;
    }
    const connect = async () => {
      const db = load("db");
      if (mongo) await db.mongoose.connect(process.env.MONGO_URI);
      else await load("core/db/sql").connect(load("config").config.database, true);
      return load("app").createApp();
    };
    let app = await connect();
    const route = "/api/v1/tickets";
    const create = async (name) => {
      const res = await request(app).post(route).send({ name });
      assert.equal(res.status, 201);
      return res.body.data;
    };
    const first = await create("private-only");
    const second = await create("second");
    const move = (r, status) =>
      request(app)
        .patch(route + "/" + r.ticketId + "/status")
        .send({ status, reason: "approved by operator" });
    assert.equal((await move(second, "approved")).status, 200);
    assert.equal((await move(await create("third"), "cancelled")).status, 200);
    await disconnect();
    Object.assign(spec.fields.serial.numbering, { gapless: true, reserveUntil: "approved", voidOn: "cancelled" });
    regen();
    run(root, "upgrade", "--allow-dirty");
    assert.match(fs.readFileSync(custom, "utf8"), /authored/);
    const backfill = (...args) => JSON.parse(run(root, "backfill-numbers", "ticket.serial", "--json", ...args));
    delete process.env.KIMEPOP_MIGRATION_ACTOR;
    const plan = backfill();
    assert.deepEqual(plan.issues, []);
    assert.deepEqual(plan.rows.map((r) => r.state).sort(), ["issued", "reserved", "void"]);
    assert.equal(plan.changes, 3);
    assert.ok(!JSON.stringify(plan).includes("private-only"));
    assert.match(plan.approval, /^[0-9a-f]{64}$/);
    assert.throws(() => backfill("--approve", plan.approval));
    process.env.KIMEPOP_MIGRATION_ACTOR = "tester";
    assert.throws(() => backfill("--approve", "0".repeat(64)));
    assert.equal(backfill().approval, plan.approval);
    if (driver === "sqlite") {
      const db = require("better-sqlite3")(process.env.DATABASE_URL);
      t.after(() => db.close());
      const { record, payload } = db
        .prepare(
          "SELECT * FROM kp_documents WHERE collection='ticket' AND json_extract(payload,'$.serial')='T-0051'",
        )
        .get();
      const put = (value) =>
        db.prepare("UPDATE kp_documents SET payload=? WHERE collection='ticket' AND record=?").run(value, record);
      for (const patch of [
        { serial: null },
        { serial: "T-0050" },
        { serial: "T-0055" },
        { serial: "T-51" },
        { status: "archived" },
        { metadata: { numberStates: { serial: "issued" } } },
      ]) {
        put(JSON.stringify({ ...JSON.parse(payload), ...patch }));
        const blocked = backfill();
        assert.ok(blocked.issues.length);
        assert.equal(blocked.approval, "");
      }
      put(JSON.stringify({ ...JSON.parse(payload), version: 3 }));
      assert.throws(() => backfill("--approve", plan.approval));
      put(payload);
      db.exec(
        "CREATE TRIGGER reject_last BEFORE UPDATE ON kp_documents WHEN OLD.collection='ticket' AND json_extract(OLD.payload,'$.serial')='T-0052' BEGIN SELECT RAISE(ABORT,'reject'); END",
      );
      assert.throws(() => backfill("--approve", plan.approval));
      assert.equal(backfill().approval, plan.approval);
      assert.equal(
        db
          .prepare(
            "SELECT count(*) n FROM kp_documents WHERE collection IN ('_number_register','_sequence_start')",
          )
          .get().n,
        0,
      );
      db.exec("DROP TRIGGER reject_last");
    }
    const apply = () =>
      require("node:util").promisify(require("node:child_process").execFile)(
        process.execPath,
        [
          require.resolve("../../bin/cli"),
          "backfill-numbers",
          "ticket.serial",
          "--json",
          "--approve",
          plan.approval,
        ],
        { cwd: root },
      );
    const attempts = await Promise.allSettled([apply(), apply()]);
    const successes = attempts.filter((r) => r.status === "fulfilled");
    assert.equal(successes.length, 1);
    assert.equal(JSON.parse(successes[0].value.stdout).applied, 3);
    assert.throws(() => backfill("--approve", plan.approval));
    assert.equal(backfill().changes, 0);
    for (const key of Object.keys(require.cache))
      if (key.startsWith(fs.realpathSync(root) + path.sep)) delete require.cache[key];
    load("db").mongoose.deleteModel(/.*/);
    app = await connect();
    const result = await move(first, "approved");
    assert.equal(result.status, 200);
    assert.equal(result.body.data.serial, "T-0050");
    assert.equal(result.body.data.metadata.numberStates.serial, "issued");
    assert.equal((await create("next")).serial, "T-0053");
    assert.equal(backfill().skipped, 4);
  },
);
