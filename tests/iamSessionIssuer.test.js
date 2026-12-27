const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const { randomBytes } = require("node:crypto");

test("Node session introspection checks origin, scope and identity, narrows grants and fails closed on redirects and outages", async (t) => {
  const { verifySession } = require("../templates/core/iam/sessionIssuer");
  const token = randomBytes(48).toString("hex");
  const claims = {
    kpSession: true,
    userId: "reader",
    sid: "id",
    kpTenant: "east",
    kpPurpose: "inventory",
    permissions: ["product:read", "product:update"],
  };
  const auth = { jwtIssuer: "issuer", jwtAudience: "catalog" };
  const env = { SERVICE_PURPOSE: "inventory", TENANT_ID: "east" };
  let count = 0,
    mode = "ok";
  const server = http.createServer((req, res) => {
    count++;
    assert.equal(req.url, "/api/v1/auth/me");
    assert.ok(req.headers.authorization === "Bearer " + token);
    if (mode === "redirect") return res.writeHead(302, { Location: "/redirect" }).end();
    if (mode === "revoked") return res.writeHead(401).end();
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        success: true,
        data: { user: { userId: mode === "ok" ? "reader" : "foreign" }, permissions: ["*", "product:read"] },
      }),
    );
  });
  server.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const check = (uri, extra = {}) =>
    verifySession(token, claims, auth, { ...env, KIMEPOP_IAM_ORIGIN: uri, ...extra });
  for (const uri of [
    undefined,
    "http://example.test",
    "https://user@example.test",
    origin + "/path",
    origin + "/",
    origin + "?x",
    origin + "#x",
    "http://127.1:4000",
  ])
    await assert.rejects(check(uri));
  for (const extra of [{ TENANT_ID: "foreign" }, { SERVICE_PURPOSE: "other" }])
    await assert.rejects(check(origin, extra));
  // Conflicting trust settings must fail before sending any bearer material.
  for (const socket of ["/private/iam/socket", "relative-socket"])
    await assert.rejects(check(origin, { KIMEPOP_CONSOLE_IAM: socket }));
  assert.equal(count, 0);
  const current = await check(origin);
  assert.deepEqual(current.permissions, ["product:read"]);
  for (mode of ["redirect", "revoked", "agency"]) await assert.rejects(check(origin));
  assert.equal(count, 4);
  server.close();
  await once(server, "close");
  await assert.rejects(check(origin));
});

test("managed verification accepts a no-link sentinel only on 204, never malformed success data", async (t) => {
  if (process.platform === "win32") return t.skip("Unix private socket");
  const { verifySession } = require("../templates/core/iam/sessionIssuer");
  const fs = require("node:fs"),
    os = require("node:os"),
    path = require("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-verify-"));
  const socket = path.join(dir, "me");
  let status = 200;
  const server = http.createServer((req, res) => res.writeHead(status).end("null"));
  t.after(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  server.listen(socket);
  await once(server, "listening");
  const claims = { userId: "reader", permissions: ["product:read"] };
  const check = () =>
    verifySession(
      randomBytes(48).toString("hex"),
      claims,
      { jwtIssuer: "iam", jwtAudience: "consumer" },
      { KIMEPOP_CONSOLE_IAM: socket },
    );
  await assert.rejects(check());
  status = 204;
  assert.deepEqual(await check(), claims);
});
