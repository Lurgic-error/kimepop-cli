const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { unzipSync } = require("fflate");
const gui = require("../gui/server");

// The client and server share a test event loop. Synchronous ZIP extraction
// or CLI setup can delay idle timers past expiry. Use a fresh connection for
// each fixture request so even a write is sent only once.
module.exports = async function setup(t, runtime = "go", iam, { productFields = "name:string!", iamDatabase, closeConnections = true, chooseCopyParent = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-workspace-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "catalog");
  const server = await gui({ port: "0", chooseFolder: async () => root, chooseCopyParent });
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  function post(route, data = {}, token = "") {
    return fetch(origin + route, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin, "X-Kimepop-Session": token,
        ...(closeConnections && { Connection: "close" }) },
      body: JSON.stringify(data),
    });
  }
  const pkg = await post("/generate", {
    name: "catalog",
    runtime,
    database: "sqlite",
    enterprise: false,
    iam,
    iamDatabase,
    modules: [
      { name: "product", domain: "", fields: productFields, statuses: "" },
      { name: "supplier", domain: "", fields: "name:string!", statuses: "", service: "vendors" },
    ],
  });
  assert.equal(pkg.status, 200);
  for (const [rel, bytes] of Object.entries(unzipSync(new Uint8Array(await pkg.arrayBuffer())))) {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
  }
  const pick = async () => {
    const response = await post("/choose");
    assert.equal(response.status, 200);
    return (await response.json()).session;
  };
  const token = await pick();
  const request = async (route, body, expected = 200, session = token) => {
    const response = await post(route, body, session);
    assert.equal(response.status, expected, route);
    return expected === 200 ? response.json() : response.text();
  };
  const read = () => request("/project");
  const review = (snapshot, design, code) =>
    request("/review", { revision: snapshot.revision, task: "workspace", design }, code);
  const apply = (plan, code) => request("/apply", { id: plan.id }, code);
  return { root, origin, post, pick, request, read, review, apply };
};
