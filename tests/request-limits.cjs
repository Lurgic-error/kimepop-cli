const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const express = require("express");
const request = require("supertest");
const routes = require("../templates/core/builders/buildMakeRoutes");
const { authorize } = require("../templates/core/utils/authorize");
const sql = require("../templates/core/db/sql");

const installed = ["knex", "better-sqlite3"].every((name) => {
  try {
    require.resolve(name);
    return true;
  } catch {
    return false;
  }
});
const local = { skip: !installed && "Set NODE_PATH to an installed SQLite scaffold's node_modules" };

async function database(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-limits-"));
  const cfg = { driver: "sqlite", uri: path.join(dir, "limits.sqlite") };
  t.after(async () => {
    await sql.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await sql.connect(cfg, true);
  return cfg;
}

function service(policy, tenant = "") {
  const app = express();
  const previous = process.env;
  process.env = { ...previous, TENANT_ID: tenant, KIMEPOP_TRAFFIC_POLICY: policy };
  try {
    const ok = (_req, res) => res.status(200).json({ ok: true });
    app.use(
      "/claims",
      routes({
        controllers: { listClaims: ok, findClaim: ok, submitClaim: ok },
        entityName: "Claim",
        authenticate(req, _res, next) {
          const id = req.get("test-actor");
          if (id) req.user = { userId: id, permissions: id === "blocked" ? [] : ["claim:read"] };
          next();
        },
        authorize,
        policies: { permissions: { read: "claim:read" } },
        actions: [
          {
            name: "submit",
            key: "submitClaim",
            method: "post",
            path: "submit",
            permission: "claim:read",
            scope: "collection",
          },
        ],
        makeControllerCallback: (handler) => handler,
      }),
    );
  } finally {
    process.env = previous;
  }
  return request(app);
}

test("request limits reject invalid, ambiguous or unsupported policies at startup", () => {
  for (const invalid of [
    "null",
    "false",
    "[]",
    "{",
    '{"perUser":0.6}',
    '{"perUser":"1"}',
    '{"perUser":-1}',
    '{"perUser":1073741825}',
    '{"perUser":null}',
    '{"unknown":2}',
    '{"perUser":1,"PerUser":0}',
    '{"perUser":1,"perUser":0}',
    '{"perUser":1,"per\\u0055ser":0}',
    '{"perUser":1,}',
  ])
    assert.throws(() => service(invalid), /KIMEPOP_TRAFFIC_POLICY/, invalid);
  for (const valid of ["", "{}", '{"perUser":0}', '{ "PerUser":2,"perTenant":3, "perEndpoint":4 }'])
    assert.doesNotThrow(() => service(valid));
});

test("persistent budgets isolate authorized users, expire and survive a new connection", local, async (t) => {
  const cfg = await database(t);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const api = service('{"perUser":1}');
  await api.get("/claims").expect(401);
  await api.get("/claims").set("test-actor", "blocked").expect(403);
  await api.get("/claims").set("test-actor", "first").expect(200);
  await sql.disconnect();
  await sql.connect(cfg, false);
  const restarted = service('{"perUser":1}');
  const result = await restarted.get("/claims/42").set("test-actor", "first").expect(429);
  assert.equal(result.body.error.code, "RATE_LIMITED");
  assert.equal(result.headers["retry-after"], "60");
  await restarted.get("/claims").set("test-actor", "second").expect(200);
  const rows = await sql.transaction((tx) => tx("kp_documents").select("*"));
  assert.doesNotMatch(JSON.stringify(rows), /first|second|blocked/);
  now += 60_000;
  await restarted.get("/claims").set("test-actor", "first").expect(200);
});

test("concurrent requests across two routers cannot overdraw a single user's budget", local, async (t) => {
  await database(t);
  const a = service('{"PerUser":3}');
  const b = service('{"PerUser":3}');
  const results = await Promise.all(
    Array.from({ length: 12 }, (_, i) => (i % 2 ? a : b).get("/claims/" + i).set("test-actor", "first")),
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [...Array(3).fill(200), ...Array(9).fill(429)]);
});

test("endpoint quota uses a route template and a denial leaves the other quotas intact", local, async (t) => {
  await database(t);
  const api = service('{"perUser":1,"perEndpoint":1,"perTenant":3}', "north");
  await api.get("/claims/123").set("test-actor", "one").expect(200);
  await api.get("/CLAIMS/321?expand=1").set("test-actor", "two").expect(429);
  await api.get("/claims").set("test-actor", "two").expect(200);
  await api.post("/claims/submit").set("test-actor", "three").expect(200);
  await api.post("/claims/submit").set("test-actor", "four").expect(429);
  await service('{"perTenant":3}', "north").get("/claims").set("test-actor", "five").expect(429);
  await service('{"perTenant":3}', "south").get("/claims").set("test-actor", "five").expect(200);
});

test(
  "broken counter storage fails closed without returning internal data or changing unrelated records",
  local,
  async (t) => {
    await database(t);
    const api = service('{"perUser":1}');
    await api.get("/claims").set("test-actor", "one").expect(200);
    await sql.transaction((tx) =>
      tx("kp_documents").whereNot("collection", "_control").update({ payload: "private-value" }),
    );
    const result = await api.get("/claims").set("test-actor", "one").expect(503);
    assert.doesNotMatch(result.text, /private-value|kp_documents/);
    await service("").get("/claims").set("test-actor", "one").expect(200);
  },
);
