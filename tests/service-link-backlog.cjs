const assert = require("node:assert/strict");
const test = require("node:test");
const { createHash, randomBytes, randomUUID } = require("node:crypto");
const express = require("express");
const request = require("supertest");
const { integrations } = require("./fixtures/service-links.json");
const { contracts } = require("../templates/core/service-links/contract");
const sql = require("../templates/core/db/sql");
const { createWorker } = require("../templates/core/service-links/worker");

const available = ["knex", "better-sqlite3"].every((name) => {
  try {
    require.resolve(name);
    return true;
  } catch {
    return false;
  }
});
const taskId = (n) => n.toString(16).padStart(64, "0");
const digest = (v) => createHash("sha256").update(v).digest("hex");

function setup(t) {
  const cfg = contracts({ service: "orders", version: 1, integrations });
  const [link] = cfg.integrations;
  const worker = createWorker(cfg);
  const app = express();
  app.use(express.json());
  app.get("/monitor", worker.monitor);
  app.post("/redrive", worker.redrive);
  const credential = (key) => {
    const original = process.env[key];
    const value = randomBytes(32).toString("hex");
    process.env[key] = value;
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
    return "Bearer " + value;
  };
  const monitor = credential("KIMEPOP_INTEGRATION_MONITOR_TOKEN");
  const operator = credential("KIMEPOP_INTEGRATION_OPERATOR_TOKEN");
  const tasks = Array.from({ length: 132 }, (_, i) => ({
    id: taskId(i),
    link: i < 32 ? "retired" : link.id,
    binding: digest(JSON.stringify(i < 66 ? { ...link, version: 99 } : link)),
    attempts: 3,
    lastStatus: 503,
    failedAt: "2026-01-02T03:04:05Z",
    payload: { reference: "private-value" },
  }));
  return { app, monitor, operator, link, tasks };
}

test("per-link queues page beyond the summary without leaking, replaying or crossing bindings",
  { skip: !available && "Set NODE_PATH to an installed SQLite scaffold's node_modules" }, async (t) => {
    const { app, monitor, operator, link, tasks } = setup(t);
    await sql.connect({ driver: "sqlite", uri: ":memory:" }, true);
    t.after(() => sql.disconnect());
    const pending = ["queued", "leased", "retry", "replay"].map((state, i) => ({
      ...tasks[66], id: taskId(201+i), attempts: i, traceId: "a".repeat(32), failedAt: undefined,
      cycleStart: i === 3 ? 3 : 0, lease: i === 1 ? "private-lease" : "", next: i === 1 || i === 2 ? 1900000000000 : 0,
    }));
    const rows = (collection, list) => list.map((data) => ({ collection, record: data.id, payload: JSON.stringify(data) }));
    await sql.transaction((tx) => tx("kp_documents").insert([
      ...rows("_kp_link_dead", tasks), ...rows("_kp_link_outbox", pending),
    ]));
    const before = () => sql.transaction((tx) => tx("kp_documents").whereIn("collection", ["_kp_link_dead", "_kp_link_outbox"]).orderBy("record"));
    const saved = await before();
    const base = "/monitor?link=" + link.id + "&version=1&queue=";
    const get = (suffix, credential = monitor) => request(app).get(base + suffix).set("Authorization", credential);
    await get("failed", operator).expect(401);
    const first = await get("failed").expect(200);
    assert.equal(first.body.rows?.length, 32);
    assert.equal(first.body.after, "");
    assert.equal(first.body.next, taskId(97));
    const second = await get("failed&after=" + first.body.next).expect(200);
    assert.equal(second.body.after, first.body.next);
    assert.equal(second.body.next, taskId(129));
    const third = await get("failed&after=" + second.body.next).expect(200);
    assert.equal(third.body.next, "");
    const pages = [first, second, third];
    assert.deepEqual(pages.flatMap((r) => r.body.rows.map((row) => row.deliveryId)), tasks.slice(66).map((task) => task.id));
    const waiting = await get("pending").expect(200);
    assert.deepEqual(waiting.body.rows.map((r) => r.state), ["queued", "leased", "retry", "replay"]);
    assert.deepEqual(waiting.body.rows.map((r) => r.status), [null, null, 503, null]);
    for (const page of [...pages, waiting]) {
      assert.equal(page.headers["cache-control"], "no-store");
      assert.doesNotMatch(page.text, /private-value|private-lease|payload|binding/);
    }
    for (const suffix of ["failed&queue=pending", "dead", "failed&after=", "failed&link=other", "failed&body=1"]) {
      await get(suffix).expect(400);
    }
    await get("failed&after=" + taskId(33)).expect(409);
    await get("pending&after=" + first.body.next).expect(409);
    await request(app).get((base + "failed").replace("version=1","version=2")).set("Authorization", monitor).expect(409);
    assert.deepEqual(await before(), saved);
  });

async function verifyMonitor({ app, monitor, operator, link, tasks }) {
  await request(app).get("/monitor").set("Authorization", operator).expect(401);
  const res = await request(app).get("/monitor").set("Authorization", monitor).expect(200);
  assert.equal(res.headers["cache-control"], "no-store");
  assert.equal(res.body.deadLetters.length, 64);
  assert.deepEqual(res.body.deadLetters.map((r) => r.deliveryId), tasks.slice(66, 130).map((r) => r.id));
  assert.equal(res.text.includes("private-value"), false);
  assert.deepEqual(res.body.deadLetters[0], {
    deliveryId: taskId(66),
    id: link.id,
    attempts: 3,
    status: 503,
    at: tasks[66].failedAt,
  });
}

test("link monitor applies its limit after filtering retired SQL deliveries",
  { skip: !available && "Set NODE_PATH to an installed SQLite scaffold's node_modules" }, async (t) => {
    const fixture = setup(t);
    const { app, monitor, operator, link, tasks } = fixture;
    await sql.connect({ driver: "sqlite", uri: ":memory:" }, true);
    t.after(() => sql.disconnect());
    await sql.transaction((tx) => tx("kp_documents").insert(tasks.map((task) => ({
      collection: "_kp_link_dead", record: task.id, payload: JSON.stringify(task),
    }))));
    await verifyMonitor(fixture);
    const command = { requestId: randomUUID(), id: link.id, deliveryId: taskId(48), attempts: 3 };
    await request(app).post("/redrive").set("Authorization", monitor).send(command).expect(401);
    await request(app).post("/redrive").set("Authorization", operator).send(command).expect(409);
    const count = await sql.transaction((tx) => tx("kp_documents").where({ collection: "_kp_link_dead" }).count({ n: "*" }).first());
    assert.equal(Number(count.n), tasks.length);
  });

test("link monitor skips retired rows in a Mongo cursor and closes it after 64 active failures", async (t) => {
  const mongoose = require("mongoose");
  const fixture = setup(t);
  const previous = mongoose.connection.db;
  t.after(() => { mongoose.connection.db = previous; });
  let closed = false;
  let read = 0;
  const cursor = {
    sort() { return this; },
    limit(n) { this.cap = n; return this; },
    batchSize() { return this; },
    async toArray() { return fixture.tasks.slice(0, this.cap).map((data) => ({ data })); },
    async *[Symbol.asyncIterator]() {
      for (const data of fixture.tasks.slice(0, this.cap)) {
        read++;
        yield { data };
      }
    },
    async close() { closed = true; },
  };
  mongoose.connection.db = {
    admin: () => ({ command: async () => ({ setName: "synthetic" }) }),
    collection: () => ({ findOne: async () => null, find: () => cursor }),
  };
  t.mock.method(mongoose, "startSession", async () => ({
    withTransaction: async (run) => run(), endSession: async () => {},
  }));
  await verifyMonitor(fixture);
  assert.equal(closed, true);
  assert.equal(read, 130);
});
