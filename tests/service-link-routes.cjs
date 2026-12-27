// Exercise real Express mounting and the generated link middleware in a private
// scaffold. Only the database worker is replaced, to observe staging boundaries.
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const express = require("express");
const request = require("supertest");
const jwt = require("jsonwebtoken");
const { integrations } = require("./fixtures/service-links.json");
const { principal } = require("../templates/core/service-links/contract");

function fixture(t, source) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-link-routes-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const core = path.join(dir, "src/core");
  fs.cpSync(path.resolve(__dirname, "../templates/core"), core, { recursive: true });
  fs.symlinkSync(path.resolve(__dirname, "../node_modules"), path.join(dir, "node_modules"), "junction");
  fs.mkdirSync(path.join(dir, "integrations"));
  const [link] = integrations;
  const service = source ? link.source : link.target;
  fs.writeFileSync(path.join(dir, "integrations/contracts.json"), JSON.stringify({ service, version: 1, integrations }));
  const calls = [];
  t.mock.method(require(path.join(core, "service-links/worker")), "createWorker", () => ({
    start() {},
    monitor() {},
    redrive() {},
    async stage(_tx, contract) { calls.push(contract.id); return "out"; },
    incoming(contract) { calls.push(contract.id); return { link: contract }; },
  }));
  const app = express();
  const auth = { mode: "jwt", jwtSecret: randomBytes(48).toString("hex") };
  const actor = source
    ? { userId: "author", permissions: ["order:create"] }
    : { userId: principal(link), permissions: [link.permission], principalType: "service", purpose: process.env.SERVICE_PURPOSE || "" };
  const moduleName = source ? link.sourceModule : link.targetModule;
  const basePath = source ? "orderItems" : "invoices";
  const modules = { [moduleName]: { basePath, repository: {}, permissions: { create: actor.permissions[0] } } };
  require(path.join(core, "service-links")).mount(app, { app: { apiPrefix: "/api/v1" }, auth }, modules);
  app.use(express.json());
  const router = express.Router();
  router.post("/", async (req, res) => {
    req.user = actor;
    try {
      const exchange = app.locals.serviceLinks.begin(req);
      if (!exchange) return res.sendStatus(204);
      if (source) {
        const model = { schema: { $kimepopIntegration: { module: moduleName, read: ["code", "count"] } } };
        await exchange.stage({}, model, "CREATED", [req.body], [{ auditId: "order" }]);
      }
      res.sendStatus(201);
    } catch (err) {
      res.sendStatus(err.name === "AuthorizationError" ? 403 : 500);
    }
  });
  const api = express.Router();
  api.use("/" + basePath, router);
  app.use("/api/v1", api);
  const post = (url) => {
    const token = jwt.sign(actor, auth.jwtSecret, { expiresIn: 120 });
    const req = request(app).post(url).set("Authorization", "Bearer " + token);
    return source ? req.send({ code: "item" }) : req.set({
      "X-Kimepop-Integration": link.id,
      "X-Kimepop-Version": String(link.version),
      "X-Kimepop-Source": link.source,
      "X-Kimepop-Tenant": link.tenant,
      "X-Kimepop-Topic": link.topic,
      "Idempotency-Key": "receipt-123456789",
    }).send({ reference: "ITEM" });
  };
  return { calls, post, link };
}

test("human writes stage the same outgoing link on canonical and mixed-case Express mounts", async (t) => {
  const { calls, post, link } = fixture(t, true);
  await post("/api/v1/orderItems").expect(201);
  await post("/API/v1/orderitems").expect(201);
  await post("/api/V1/ORDERITEMS/").expect(201);
  await post("/api/v1/orderItems-alias").expect(404);
  assert.deepEqual(calls, [link.id, link.id, link.id]);
});

test("signed incoming links still require the exact canonical path", async (t) => {
  const { calls, post, link } = fixture(t, false);
  await post(link.path).expect(201);
  await post(link.path.toUpperCase()).expect(403);
  await post(link.path + "/").expect(403);
  await post(link.path + "?extra=true").expect(403);
  assert.deepEqual(calls, [link.id]);
});
