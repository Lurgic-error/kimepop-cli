const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const http = require("node:http");
const test = require("node:test");
const { integrations } = require("./fixtures/service-links.json");
const { env } = require("../templates/core/service-links/contract");
const { mapFields, invoke, traceId, traceContext } = require("../templates/core/service-links/transport");

test("trace context keeps the exact parent only for a valid trace", () => {
  const id = "a".repeat(32), parent = "b".repeat(16), header = "00-" + id + "-" + parent + "-01";
  assert.deepEqual(traceContext(header), { traceId: id, parentSpanId: parent });
  assert.equal(traceId(header), id);
  for (const input of [undefined, [header], header + "\n", "invalid", header.replace(parent, "0".repeat(16)), header.replace(id, "0".repeat(32))]) {
    const context = traceContext(input);
    assert.match(context.traceId, /^[a-f0-9]{32}$/);
    assert.notEqual(context.traceId, id);
    assert.equal(context.parentSpanId, "");
  }
});

test("typed mappings and dispatch fail closed across invalid values, untrusted destinations and wrong responses", async (t) => {
  const link = integrations[0],
    id = randomBytes(16).toString("hex");
  const secret = randomBytes(36).toString("hex");
  const payload = mapFields(link, { code: "test", count: 0, private: secret });
  assert.deepEqual({ ...payload }, { reference: "TEST", quantity: 0 });
  assert.throws(() => mapFields(link, { count: 1 }));
  assert.throws(() => mapFields(link, { code: "x", count: "bad" }));
  let calls = 0,
    status = 201;
  const server = http.createServer((req, res) => {
    calls++;
    assert.equal(req.url, link.path);
    assert.equal(req.method, "POST");
    assert.ok(req.headers.authorization === "Bearer " + secret);
    assert.equal(req.headers["idempotency-key"], id);
    assert.equal(req.headers["x-kimepop-source"], link.source);
    assert.equal(req.headers.traceparent.length, 55);
    if (status === 201) res.setHeader("X-Kimepop-Receipt", id);
    if (status === 302) res.setHeader("Location", "/other");
    if (status === 504) return;
    res.writeHead(status);
    res.end('{"success":true}');
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  const base = env(link);
  process.env.NODE_ENV = "test";
  process.env[base + "_ORIGIN"] = origin;
  process.env[base + "_TOKEN"] = secret;
  const result = await invoke(link, id, payload);
  assert.equal(result.status, 201);
  assert.equal(result.traceId.length, 32);
  await assert.rejects(invoke(link, "", payload));
  await assert.rejects(invoke(link, id, { ...payload, unexpected: secret }));
  await assert.rejects(invoke({ ...link, enabled: false }, id, payload));
  for (const bad of [
    "",
    origin + "/extra",
    origin + "?x",
    origin.replace("//", "//name:pw@"),
    "http://example.invalid",
  ]) {
    process.env[base + "_ORIGIN"] = bad;
    await assert.rejects(
      invoke(link, id, payload),
      (e) => !e.message.includes(secret) && !e.message.includes("name:pw"),
    );
  }
  process.env[base + "_ORIGIN"] = origin;
  process.env.NODE_ENV = "production";
  await assert.rejects(invoke(link, id, payload));
  process.env.NODE_ENV = "test";
  assert.equal(calls, 1);
  for (status of [200, 302, 401, 503, 504]) {
    await assert.rejects(
      invoke({ ...link, timeoutMs: 80 }, id, payload),
      (e) => e.retryable === status >= 500,
    );
  }
  assert.equal(calls, 6);
});

test("a rejected grant never falls back to a bearer or follows a redirect", async (t) => {
  const fs = require("node:fs");
  const dir = fs.mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "link-issuer-"));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const issuer = await require("./fixtures/link-oauth.cjs")(t,dir);
  const link = {...integrations[0],clientCredentials:true};
  const prefix = env(link);
  const secret = randomBytes(36).toString("hex");
  const settings = {[prefix+"_TOKEN"]:secret};
  issuer.register(settings, prefix, link.permission);
  let calls = 0;
  const server = http.createServer((req,res)=>{calls++;res.writeHead(400).end()});
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>server.close());
  const origin = "http://127.0.0.1:"+server.address().port;
  const base = new URL(settings[prefix+"_TOKEN_URL"]).origin;
  const bindings = {...settings,NODE_ENV:"test",[prefix+"_TOKEN"]:secret,[prefix+"_ORIGIN"]:origin};
  for (const key of Object.keys(bindings)) {
    const prior = process.env[key];
    t.after(()=>{if(prior===undefined) delete process.env[key]; else process.env[key]=prior});
  }
  Object.assign(process.env, bindings);
  for (const url of [origin, base+"/redirect", base+"/bad", base+"/reject", base+"/token?query", base+"/busy"]) {
    process.env[prefix+"_TOKEN_URL"]=url;
    await assert.rejects(invoke(link,randomBytes(16).toString("hex"),{reference:"TEST"}),
      e => e.retryable === (url===base+"/busy") && !e.message.includes(secret));
    assert.equal(calls,0);
    assert.equal(issuer.issued(prefix),false);
  }
});
