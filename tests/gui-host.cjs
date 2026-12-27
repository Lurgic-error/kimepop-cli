// Integration contract for the CLI launchers. Never display the private project link.
const { spawn, execFileSync } = require("node:child_process");
const { once } = require("node:events");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const test = require("node:test");

const cli = require.resolve("../bin/cli");
const go = process.env.KIMEPOP_GUI_TEST_GO || "kimepop-go";
async function launch(t, cmd, args = [], extra = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "kp-host-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env, KIMEPOP_NODE_CLI: cli, KIMEPOP_GUI_HOME: path.join(cwd, "home"), ...extra };
  const child = spawn(cmd, [...(cmd === process.execPath ? [cli] : []), "gui", "--port", "0", ...args], {
    cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const done = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await done;
  });
  const address = await new Promise((resolve, reject) => {
    let text = "";
    child.stdout.on("data", (s) => {
      text += s;
      const match = text.match(/http:\/\/127\.0\.0\.1:\d+\S*(?=\s)/);
      if (match) resolve(new URL(match[0]));
    });
    child.once("error", reject);
    child.once("exit", () => reject(Error("Builder exited before serving.")));
  });
  const { origin, hash } = address;
  function post(route, details = {}, from = origin, session = "") {
    return fetch(origin + route, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: from, "X-Kimepop-Session": session },
      body: JSON.stringify(details),
    });
  }
  return {
    origin,
    post,
    session: hash.slice("#project=".length),
    async stop() {
      child.kill("SIGTERM");
      await done;
      await assert.rejects(fetch(origin, { signal: AbortSignal.timeout(2000) }), /fetch failed/);
    },
  };
}

test("the Node host accepts legacy collection names but never treats a plural as CLI options", async (t) => {
  const { origin, post } = await launch(t, process.execPath, [], { KIMEPOP_GO: go });
  const helper = await fetch(origin + "/templates/core/utils/inflection.js");
  assert.equal(helper.status, 200);
  assert.match(await helper.text(), /normalizeEntityName/);
  assert.equal((await fetch(origin + "/templates/core/utils/fieldPersistence.js")).status, 404);
  const mod = { name: "crmFeedback", domain: "", fields: "rating:integer!", statuses: "" };
  const design = { name: "desk", database: "postgres", runtime: "go", enterprise: false, modules: [mod] };
  for (const plural of [null, false, {}, ["clientResponses"], "name\n", "9", "crmfeedback", "", "--files", "name/name"]) {
    const invalid = { ...design, modules: [{ ...mod, plural }] };
    assert.equal((await post("/generate", invalid)).status, 400);
  }
  for (const runtime of ["go", "node"]) {
    const response = await post("/generate", { ...design, runtime });
    assert.equal(response.status, 200);
    const files = require("fflate").unzipSync(new Uint8Array(await response.arrayBuffer()));
    const spec = Object.keys(files).find((name) => /\/crmFeedback\.spec\.(json|js)$/.test(name));
    assert.ok(spec);
    assert.match(Buffer.from(files[spec]).toString(), /"plural":\s*"crmFeedbackEntries"/);
  }
});

for (const [name, executable] of [["Go", go], ["Node", process.execPath]]) {
  test(name + " opens the full console when installed and shuts down its listener", {timeout: 20000}, async (t) => {
    const { origin, post, stop } = await launch(t, executable);
    const page = await fetch(origin);
    assert.equal(page.status, 200);
    assert.ok(page.headers.get("content-security-policy"));
    assert.equal(page.headers.get("x-kimepop-host"), "console");
    assert.equal((await post("/project")).status, 403);
    assert.equal((await post("/choose", {}, "https://other.invalid")).status, 403);
    if (page.headers.has("x-kimepop-folder")) {
      assert.equal((await post("/choose", { directory: "." })).status, 400);
    }
    assert.equal((await fetch(origin + "/admin.mjs")).status, 404);
    await stop();
  });
}
test("the Go designer remains usable without a companion and will not serve a trusted folder", { timeout: 20000 }, async (t) => {
  for (const [args, env] of [[["--designer"], {}], [[], { KIMEPOP_NODE_CLI: "", PATH: "" }]]) {
    const { origin, post, stop } = await launch(t, go, args, env);
    const page = await fetch(origin);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("x-kimepop-host"), "designer");
    assert.ok(!page.headers.has("x-kimepop-folder"));
    assert.equal((await post("/project")).status, 404);
    assert.equal((await post("/choose")).status, 404);
    await stop();
  }
  assert.throws(() => execFileSync(go, ["gui","--designer","--project",".","--port","0"], {stdio:"ignore", timeout:2000}), e => e.status === 1);
});

test("only the launcher's private session opens the selected Go project", { timeout: 30000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-trusted-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync(go, ["new", "store", "--db", "sqlite"], { cwd: root, stdio: "ignore" });
  const { session, origin, post, stop } = await launch(t, go, ["--project", path.join(root, "store")]);
  assert.ok(session);
  assert.equal((await post("/project")).status, 403);
  assert.equal((await post("/project", {}, "https://other.invalid", session)).status, 403);
  assert.equal((await post("/choose", {}, origin, session)).status, 403);
  const response = await post("/project", {}, origin, session);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).design.name, "store");
  await stop();
});
