const test = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { runtimeEnvironment } = require("../gui/operation-runtime");
const { create, sanitize } = require("../gui/integration-proxy");
const { contracts } = require("../templates/core/service-links/contract");
const { integrations } = require("./fixtures/service-links.json");

test("managed services and unrelated tools never inherit another service's integration credentials", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-scope-"));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const cfg = contracts({ service: "orders", version: 1, integrations });
  fs.mkdirSync(path.join(dir, "integrations"));
  fs.writeFileSync(path.join(dir, "integrations/contracts.json"), JSON.stringify(cfg));
  const credentials = {
    KIMEPOP_LINK_RECORD_INVOICE_TOKEN: randomBytes(36).toString("hex"),
    KIMEPOP_LINK_RECORD_INVOICE_ORIGIN: "http://127.0.0.1:9100",
    KIMEPOP_LINK_OTHER_TOKEN_URL: "https://issuer.invalid/token",
    KIMEPOP_LINK_OTHER_CLIENT_ID: randomBytes(12).toString("hex"),
    KIMEPOP_LINK_OTHER_CLIENT_SECRET: randomBytes(36).toString("hex"),
    KIMEPOP_LINK_OTHER_TOKEN_CA_FILE: "/tmp/test-only",
    KIMEPOP_EXTERNAL_RECORD_INVOICE_TOKEN: randomBytes(36).toString("hex"),
    KIMEPOP_EXTERNAL_RECORD_INVOICE_ORIGIN: "http://127.0.0.1:9200",
    KIMEPOP_EXTERNAL_OTHER_CLIENT_SECRET: randomBytes(36).toString("hex"),
    KIMEPOP_LINK_OTHER_TOKEN: randomBytes(36).toString("hex"),
    KIMEPOP_LINK_OTHER_ORIGIN: "http://127.0.0.1:9200",
  };
  const clean = runtimeEnvironment(credentials);
  assert.equal(Object.keys(clean).length, 0);
  const access = create(dir, { name: "orders" }, credentials);
  assert.ok(
    access.environment.KIMEPOP_LINK_RECORD_INVOICE_TOKEN === credentials.KIMEPOP_LINK_RECORD_INVOICE_TOKEN,
  );
  assert.ok(!access.environment.KIMEPOP_LINK_OTHER_TOKEN);
  assert.ok(!access.environment.KIMEPOP_LINK_OTHER_ORIGIN);
  assert.ok(!access.environment.KIMEPOP_EXTERNAL_RECORD_INVOICE_TOKEN);
  const link = {...integrations[0],protocol:"webhook",topic:"",externalWebhook:true};
  const install = l => {
    const data = contracts({service:"orders",version:1,integrations:[l]});
    fs.writeFileSync(path.join(dir,"integrations/contracts.json"), JSON.stringify(data));
    return create(dir,{name:"orders"},credentials).environment;
  };
  const sent = install(link);
  assert.ok(sent.KIMEPOP_EXTERNAL_RECORD_INVOICE_TOKEN === credentials.KIMEPOP_EXTERNAL_RECORD_INVOICE_TOKEN);
  assert.ok(!sent.KIMEPOP_LINK_RECORD_INVOICE_TOKEN);
  const key = "KIMEPOP_EXTERNAL_RECORD_INVOICE_CLIENT_SECRET";
  credentials[key]=randomBytes(36).toString("hex");
  const scoped = install({...link,clientCredentials:true});
  assert.ok(scoped[key]===credentials[key]);
  assert.ok(!scoped.KIMEPOP_EXTERNAL_RECORD_INVOICE_TOKEN && !scoped.KIMEPOP_EXTERNAL_OTHER_CLIENT_SECRET);
  assert.ok(!install({...link,enabled:false}).KIMEPOP_EXTERNAL_RECORD_INVOICE_TOKEN);
});

test("the monitor projects approved metadata and rejects a conflicting service binding", () => {
  const cfg = contracts({ service: "orders", version: 1, integrations });
  const item = {
    id: integrations[0].id,
    version: 1,
    enabled: true,
    sent: 1,
    succeeded: 1,
    received: 0,
    failed: 0,
    retried: 0,
    pending: 0,
    dead: 0,
    latencyMs: 25,
    lastStatus: 201,
    breaker: "closed",
  };
  const body = {
    service: "orders",
    integrations: [{ ...item, payload: "private" }],
    traces: [],
    deadLetters: [],
    private: "not allowed",
  };
  assert.deepEqual(sanitize(cfg, body), {
    service: "orders",
    integrations: [item],
    traces: [],
    deadLetters: [],
  });
  assert.throws(() => sanitize(cfg, { ...body, service: "other" }));
  assert.throws(() => sanitize(cfg, { ...body, integrations: [{ ...item, id: "unknown" }] }));
  assert.throws(() => sanitize(cfg, { ...body, traces: [{ id: item.id, traceId: "not an identifier" }] }));

  const receiver = contracts({ service: "invoicing", version: 1, integrations });
  const legacy = {
    id: item.id, traceId: "a".repeat(32), spanId: "b".repeat(16),
    operation: "receive", status: 201, durationMs: 0, attempt: 1, at: new Date().toISOString(),
  };
  const receipt = { ...legacy, parentSpanId: "c".repeat(16) };
  const project = (row) => sanitize(receiver, { ...body, service: receiver.service, traces: [row] }).traces;
  assert.deepEqual(project({ ...receipt, private: "excluded" }), [receipt]);
  assert.deepEqual(project(legacy), [legacy]);
  const emitted = { ...legacy, operation: integrations[0].protocol, eventGroup: "d".repeat(32) };
  const outgoing = row => sanitize(cfg, { ...body, traces: [row] }).traces;
  assert.deepEqual(outgoing({ ...emitted, auditId: "private" }), [emitted]);
  assert.throws(() => project({ ...receipt, eventGroup: emitted.eventGroup }));
  for (const eventGroup of [null, "", "0".repeat(32), "d".repeat(33), [emitted.eventGroup]])
    assert.throws(() => outgoing({ ...emitted, eventGroup }));
  for (const parentSpanId of ["", "not-an-id", null, "0".repeat(16), legacy.spanId, [receipt.parentSpanId]]) {
    assert.throws(() => project({ ...receipt, parentSpanId }));
  }
  assert.throws(() => sanitize(cfg, { ...body, traces: [{ ...receipt, operation: integrations[0].protocol }] }));
  assert.throws(() => project({ ...receipt, spanId: "0".repeat(16) }));
  assert.throws(() => project({ ...receipt, traceId: "0".repeat(32) }));
});

test("managed queue pages verify capability, source, binding, cursor and scalar diagnostics", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-queue-"));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const cfg = contracts({ service: "orders", version: 1, integrations });
  fs.mkdirSync(path.join(dir, "integrations"));
  fs.writeFileSync(path.join(dir, "integrations/contracts.json"), JSON.stringify(cfg));
  const access = create(dir, { name: "orders" });
  const operation = { action:"integrationDeliveries", revision:"r", linkId:cfg.integrations[0].id, version:1, queue:"pending", after:"" };
  const row = { deliveryId:"a".repeat(64), traceId:"b".repeat(32), attempts:1, status:503, at:new Date().toISOString(), state:"retry" };
  const page = { service:"orders", link:operation.linkId, queue:"pending", version:1, after:"", next:"", observedAt:new Date().toISOString(), rows:[row] };
  let body = { ...page, payload:"private", rows:[{...row,lease:"private",payload:"private"}] };
  let calls=0;
  t.mock.method(require("../gui/admin"),"localApi", async (_origin,_env,description,data,auth) => {
    calls++;
    assert.deepEqual(description,{method:"GET",path:"/_kimepop/integrations?link="+operation.linkId+"&version=1&queue=pending"});
    assert.equal(data,undefined);
    assert.ok(auth===access.environment.KIMEPOP_INTEGRATION_MONITOR_TOKEN);
    return {status:200,body};
  });
  for (const fields of [{version:2},{queue:"other"},{linkId:"unknown"},{after:"../x"},{origin:"extra"},{after:[]}]) {
    await assert.rejects(access.call({...operation,...fields}));
  }
  assert.equal(calls,0);
  assert.deepEqual(await access.call(operation),page);
  for (const fields of [
    {service:"other"},{link:"other"},{version:2},{queue:"failed"},{after:row.deliveryId},
    {next:row.deliveryId},{observedAt:"bad"},{rows:[row,row]},{rows:Array(33).fill(row)},
    {rows:[{...row,state:"failed"}]},{rows:[{...row,traceId:"private"}]},
    {rows:[{...row,attempts:0}]},{rows:[{...row,status:"private"}]},
    {rows:[{...row,deliveryId:"private"}]},
  ]) {
    body={...page,...fields};
    await assert.rejects(access.call(operation));
  }
});
