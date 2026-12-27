// Real SQLite transactions and worker entry points. A controlled transport
// lets other workers finish in a different order without a network service.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const test = require("node:test");
const { createHash, randomBytes } = require("node:crypto");
const express = require("express");
const request = require("supertest");
const { integrations } = require("./fixtures/service-links.json");
const { contracts } = require("../templates/core/service-links/contract");
const sql = require("../templates/core/db/sql");
const transport = require("../templates/core/service-links/transport");
const stats = "_kp_link_metrics";
const here = require.resolve("../templates/core/service-links/worker");
const available = ["knex", "better-sqlite3"].every((name) => {
  try {
    require.resolve(name);
    return true;
  } catch {
    return false;
  }
});
const options = {
  skip: !available && "Set NODE_PATH to an installed SQLite project's node_modules",
  timeout: 12000,
};

function signal() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

async function setup(t, persisted = false) {
  const folder = persisted && fs.mkdtempSync(path.join(os.tmpdir(), "kp-breaker-"));
  const database = { driver: "sqlite", uri: folder ? path.join(folder, "worker.db") : ":memory:" };
  await sql.connect(database, true);
  const original = process.env.KIMEPOP_INTEGRATION_MONITOR_TOKEN;
  const token = randomBytes(32).toString("hex");
  process.env.KIMEPOP_INTEGRATION_MONITOR_TOKEN = token;
  const holds = new Map();
  t.after(async () => {
    if (original === undefined) delete process.env.KIMEPOP_INTEGRATION_MONITOR_TOKEN;
    else process.env.KIMEPOP_INTEGRATION_MONITOR_TOKEN = original;
    delete require.cache[here];
    for (const item of holds.values()) item.release.resolve();
    await sql.disconnect();
    if (folder) fs.rmSync(folder, { recursive: true, force: true });
  });
  const delay = (id) => {
    const gate = { entered: signal(), release: signal() };
    holds.set(id, gate);
    return gate;
  };
  t.mock.method(transport, "invoke", async (link, id, payload) => {
    if (holds.has(id)) {
      holds.get(id).entered.resolve(id);
      await holds.get(id).release.promise;
    }
    if (payload.reference === "FAIL") throw { status: 503, retryable: false, spanId: transport.randomHex(8) };
    return { status: 201, spanId: transport.randomHex(8) };
  });
  delete require.cache[here];
  const { createWorker } = require(here);
  function worker(patch = {}, service = "orders") {
    const cfg = contracts({
      service,
      version: 1,
      integrations: [{ ...integrations[0], retries: 0, breakerThreshold: 1, cooldownMs: 60000, ...patch }],
    });
    const [link] = cfg.integrations;
    const engine = createWorker(cfg);
    const monitor = express().get("/monitor", engine.monitor);
    return {
      link,
      stage: (event, code = "ok") =>
        sql.transaction((tx) => engine.stage(tx, link, { code }, event, transport.randomHex(16))),
      send: engine.immediate,
      wake: engine.wake,
      receive: (id) =>
        sql.transaction(async (tx) => {
          const item = engine.incoming(link, id, { reference: "test" });
          if (await engine.check(tx, item)) return false;
          await engine.receive(tx, item, transport.randomHex(16));
          return true;
        }),
      status: async () => {
        const res = await request(monitor)
          .get("/monitor")
          .set("Authorization", "Bearer " + token)
          .expect(200);
        assert.equal(res.headers["cache-control"], "no-store");
        return { ...res.body.integrations[0], traces: res.body.traces, deadLetters: res.body.deadLetters };
      },
    };
  }
  const expire = () =>
    sql.transaction(async (tx) => {
      const rows = tx("kp_documents").where({ collection: stats });
      const { payload } = await rows.clone().first();
      await rows.update({ payload: JSON.stringify({ ...JSON.parse(payload), openUntil: 1 }) });
    });
  return { worker, delay, expire, database };
}

test("only the current half-open worker can settle a trial", options, async (t) => {
  const { worker, delay, expire } = await setup(t);
  const a = worker(),
    b = worker();
  const slow = await a.stage("slow"),
    stale = await a.stage("late-failure", "fail");
  const priorSuccess = delay(slow),
    priorFailure = delay(stale);
  const old = a.send(slow),
    failure = a.send(stale);
  await Promise.all([priorSuccess.entered.promise, priorFailure.entered.promise]);
  assert.equal(await b.send(await b.stage("failure", "fail")), "failed");
  const first = await a.stage("first"),
    second = await b.stage("second");
  assert.equal(await a.send(first), "queued");
  await expire();
  const c = delay(first),
    d = delay(second);
  const attempts = [a.send(first), b.send(second)];
  const chosen = await Promise.race([c.entered.promise, d.entered.promise]);
  assert.equal(await Promise.race(attempts), "queued");
  const waiting = chosen === first ? second : first;
  // A wrongly admitted extra call must fail the test promptly.
  (waiting === first ? c : d).release.resolve();
  priorSuccess.release.resolve();
  assert.equal(await old, "confirmed");
  assert.equal(await b.send(waiting), "queued", "late success released another worker's trial");
  assert.equal((await a.status()).breaker, "half-open");
  (chosen === first ? c : d).release.resolve();
  assert.deepEqual((await Promise.all(attempts)).sort(), ["confirmed", "queued"]);
  priorFailure.release.resolve();
  assert.equal(await failure, "failed");
  assert.equal((await a.status()).breaker, "closed");
  assert.equal(await b.send(waiting), "confirmed");
  const m = await a.status();
  assert.deepEqual([m.sent, m.succeeded, m.failed, m.dead, m.pending], [5, 3, 2, 2, 0]);
  for (const key of ["generation", "trial", "openUntil", "lease", "binding"])
    assert.ok(!Object.hasOwn(m, key));
});

test("an expired probe cannot unlock the next worker's trial", options, async (t) => {
  const { worker, delay, expire } = await setup(t);
  const a = worker(),
    b = worker();
  assert.equal(await a.send(await a.stage("failure", "fail")), "failed");
  await expire();
  const one = await a.stage("old"),
    two = await b.stage("new", "fail");
  const c = delay(one),
    d = delay(two);
  const first = a.send(one);
  await c.entered.promise;
  await expire();
  const second = b.send(two);
  await d.entered.promise;
  c.release.resolve();
  assert.equal(await first, "confirmed");
  assert.equal(await a.send(await a.stage("waiting")), "queued", "expired probe unlocked the next trial");
  d.release.resolve();
  assert.equal(await second, "failed");
  assert.equal((await b.status()).breaker, "open");
});

test("a reopened worker reclaims the same delivery and ignores its obsolete lease", options, async (t) => {
  const { worker, delay, expire, database } = await setup(t, true);
  const a = worker();
  assert.equal(await a.send(await a.stage("failure", "fail")), "failed");
  await expire();
  const id = await a.stage("trial"),
    first = delay(id);
  const late = a.send(id);
  await first.entered.promise;
  await sql.disconnect();
  await sql.connect(database, false);
  const b = worker();
  assert.equal((await b.status()).breaker, "half-open");
  assert.equal(await b.send(id), "queued");
  // Expire the persisted task and breaker clocks, preserving the delivery ID.
  const task = () =>
    sql.transaction((tx) => tx("kp_documents").where({ collection: "_kp_link_outbox", record: id }).first());
  const held = JSON.parse((await task()).payload);
  await sql.transaction((tx) =>
    tx("kp_documents")
      .where({ collection: "_kp_link_outbox", record: id })
      .update({ payload: JSON.stringify({ ...held, next: 1 }) }),
  );
  await expire();
  const next = delay(id);
  b.wake();
  await next.entered.promise;
  const retried = JSON.parse((await task()).payload);
  assert.equal(retried.attempts, 2);
  assert.ok(held.lease !== retried.lease);
  first.release.resolve();
  assert.equal(await late, "queued");
  assert.equal((await b.status()).breaker, "half-open");
  next.release.resolve();
  let m;
  for (let attempt = 0; attempt < 10; attempt++) {
    m = await b.status();
    if (!m.pending) break;
  }
  assert.deepEqual([m.sent, m.retried, m.succeeded, m.dead, m.pending, m.breaker], [3, 1, 1, 1, 0, "closed"]);
});

test("receiver receipt replays leave independent version counts and traces", options, async (t) => {
  const { worker } = await setup(t);
  const a = worker({}, integrations[0].target),
    b = worker({ version: 2 }, integrations[0].target);
  const id = transport.randomHex(32);
  assert.equal(await a.receive(id), true);
  assert.equal(await b.receive(id), true);
  assert.equal(await a.receive(id), false);
  assert.equal(await b.receive(id), false);
  assert.equal(await a.receive(transport.randomHex(32)), true);
  const m = await b.status();
  assert.equal(m.received, 1);
  assert.equal(m.traces.length, 1);
  assert.equal(m.traces[0].operation, "receive");
  assert.equal((await a.status()).received, 2);
});

test(
  "worker metrics and traces follow the exact active binding across versions and restarts",
  options,
  async (t) => {
    const { worker, delay } = await setup(t);
    const a = worker();
    const old = await a.stage("old", "fail");
    const c = delay(old),
      late = a.send(old);
    await c.entered.promise;
    assert.equal(await a.send(await a.stage("failure", "fail")), "failed");
    for (const patch of [{ timeoutMs: a.link.timeoutMs + 1 }, { version: 2 }]) {
      const m = await worker(patch).status();
      assert.deepEqual(
        [m.sent, m.dead, m.pending, m.traces.length, m.deadLetters.length, m.breaker],
        [0, 0, 0, 0, 0, "closed"],
      );
    }
    const b = worker({ version: 2 });
    assert.equal(await b.send(await b.stage("new")), "confirmed");
    c.release.resolve();
    assert.equal(await late, "failed");
    const m = await worker({ version: 2 }).status();
    assert.deepEqual([m.sent, m.succeeded, m.dead, m.pending, m.traces.length], [1, 1, 0, 0, 1]);
    assert.equal((await worker().status()).dead, 2);
  },
);

test(
  "legacy link counters recover only attributable pending and dead deliveries without double counting",
  options,
  async (t) => {
    const { worker, delay } = await setup(t);
    const a = worker();
    const old = await a.stage("old"),
      gate = delay(old),
      late = a.send(old);
    await gate.entered.promise;
    assert.equal(await a.send(await a.stage("failure", "fail")), "failed");
    await a.stage("pending");
    const record = createHash("sha256").update(a.link.id).digest("hex");
    const payload = JSON.stringify({ sent: 99, pending: 87, dead: 12, history: [{ status: 404 }] });
    await sql.transaction(async (tx) => {
      await tx("kp_documents").where({ collection: stats }).del();
      await tx("kp_documents").insert({ collection: stats, record, payload });
    });
    const initial = await a.status();
    assert.deepEqual([initial.pending, initial.dead, initial.sent, initial.traces.length], [2, 1, 0, 0]);
    const changed = await worker({ version: 2 }).status();
    assert.deepEqual([changed.pending, changed.dead], [0, 0]);
    gate.release.resolve();
    assert.equal(await late, "confirmed");
    const m = await a.status();
    assert.deepEqual([m.pending, m.dead, m.succeeded], [1, 1, 1]);
    const legacy = await sql.transaction((tx) =>
      tx("kp_documents").where({ collection: stats, record }).first(),
    );
    assert.equal(legacy.payload, payload);
  },
);
