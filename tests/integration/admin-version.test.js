const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const available = [
  "knex",
  "mongoose",
  "supertest",
  "mingo",
  "better-sqlite3",
  "swagger-jsdoc",
  "helmet",
].every((name) => {
  try {
    require.resolve(name);
    return true;
  } catch {
    return false;
  }
});
test(
  "generated Node API refuses stale single-record edits, archives, restores and deletes",
  { skip: !available && "Install generated SQLite dependencies" },
  async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-console-version-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const root = path.join(dir, "catalog");
    const run = (cwd, ...args) =>
      execFileSync(process.execPath, [require.resolve("../../bin/cli"), ...args], { cwd, stdio: "pipe" });
    run(dir, "new", "catalog", "--db", "sqlite");
    run(root, "m", "product", "-f", "name:string!");
    Object.assign(process.env, {
      KIMEPOP_CONSOLE_AUDIT: "1",
      NODE_ENV: "test",
      AUTH_MODE: "dev",
      DATABASE_URL: path.join(root, "fixture.db"),
      LOG_LEVEL: "silent",
    });
    execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, stdio: "pipe" });
    const db = require(path.join(root, "src/db"));
    await db.connectDatabase();
    t.after(() => db.disconnectDatabase());
    const api = require("supertest")(require(path.join(root, "src/app")).createApp());
    const route = "/api/v1/products";
    const made = await api.post(route).send({ name: "Bolt" }).expect(201);
    const url = route + "/" + made.body.data.productId;
    await api.patch(url).send({ name: "Washer", version: 1 }).expect(200);
    await api.patch(url).send({ name: "Old", version: 1 }).expect(409);
    await api
      .patch(url + "/archive")
      .send({ reason: "Inactive", version: 1 })
      .expect(409);
    await api
      .patch(url + "/archive")
      .send({ reason: "Inactive", version: 2 })
      .expect(200);
    await api
      .patch(url + "/restore")
      .send({ version: 2 })
      .expect(409);
    await api
      .patch(url + "/restore")
      .send({ version: 3 })
      .expect(200);
    await api.delete(url).send({ reason: "Inactive", version: 2 }).expect(409);
    const saved = await api.get(url).expect(200);
    assert.equal(saved.body.data.name, "Washer");
    const history = await api.get(url + "/audit").expect(200);
    assert.ok(history.body.data.length >= 2);
    assert.equal(JSON.stringify(history.body.data).includes("Washer"), false);
    assert.ok(
      history.body.data.every((e) =>
        Object.keys(e).every((k) => ["auditId", "action", "occurredAt", "correlationId"].includes(k)),
      ),
    );
    await api.get(route + "/absent/audit").expect(404);
  },
);
