// Two real, disposable service owners. A local contract check needs no broker,
// destination credentials, database server or running application listener.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { unzipSync } = require("fflate");
const generate = require("../gui/generate");
const host = require("../gui/server");
const { integrations } = require("./fixtures/service-links.json");

module.exports = async function linked(t, receiver = "go") {
  const { plan } = await import("../gui/web/design.mjs");
  const { architectureFor } = await import("../gui/web/project-model.mjs");
  const field = (name, type, required = false) => ({ name, type, required, array: false, arg: "" });
  const design = {
    version: 1,
    name: "orders",
    runtime: "node",
    nodeDatabase: "sqlite",
    database: "sqlite",
    enterprise: false,
    serviceProfiles: [{ name: "invoicing", runtime: receiver, database: "sqlite" }],
    modules: [
      {
        name: "order",
        domain: "",
        statuses: [],
        fields: [field("code", "string", true), field("count", "integer")],
      },
      {
        name: "invoice",
        service: "invoicing",
        domain: "",
        statuses: [],
        fields: [field("reference", "string", true), field("quantity", "integer")],
      },
    ],
  };
  design.architecture = { ...architectureFor(design), integrations };
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-local-links-")));
  const root = path.join(dir, "orders");
  const original = process.env;
  const safe = Object.fromEntries(
    Object.entries(original).filter(([k]) =>
      /^(HOME|PATH|USER|TMPDIR|GOMAXPROCS|GOCACHE|GOMODCACHE|GOPROXY|NODE_PATH|KIMEPOP_GO|KIMEPOP_NODE_CLI|GOFLAGS)$/.test(
        k,
      ),
    ),
  );
  process.env = {
    ...safe,
    KIMEPOP_GUI_HOME: path.join(dir, "private"),
    DB_DRIVER: "sqlite",
    NODE_ENV: "test",
    APP_ENV: "test",
    LOG_LEVEL: "silent",
  };
  let server;
  t.after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    process.env = original;
    fs.rmSync(dir, { force: true, recursive: true });
  });
  const files = unzipSync(await generate(plan(design), AbortSignal.timeout(60000)));
  for (const [name, contents] of Object.entries(files)) {
    const target = path.join(dir, name);
    assert.ok(target.startsWith(root + path.sep));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
  }
  server = await host({ port: 0, chooseFolder: async () => root });
  const origin = "http://127.0.0.1:" + server.address().port;
  let token = "";
  async function request(route, data = {}, status = 200, session = token) {
    const response = await fetch(origin + route, {
      method: "POST",
      headers: {
        origin,
        connection: "close",
        "content-type": "application/json",
        "x-kimepop-session": session,
      },
      body: JSON.stringify(data),
    });
    assert.equal(response.status, status, route);
    return status === 200 ? response.json() : response.text();
  }
  token = (await request("/choose")).session;
  const call = (verb, args = {}, status) =>
    request("/service", { action: "operations", verb, ...args }, status);
  async function run(task, environment, selection) {
    const { revision, selectionScope } = await call("read");
    const review = await call("plan", { task, environment, selection, revision, selectionScope });
    const commit = await call("commit", { id: review.id, revision, confirmed: true, selection });
    assert.equal(commit.id, review.id);
    const deadline = Date.now() + 150000;
    while (Date.now() < deadline) {
      const receipt = await call("status", { id: review.id });
      if (receipt.state !== "Running") return receipt;
      await delay(200);
    }
    assert.fail("Missing service test receipt.");
  }
  const moduleFile = (service, file) => path.join(root, "services", service, "integrations", file);
  return { root, token, origin, call, run, request, moduleFile };
};
