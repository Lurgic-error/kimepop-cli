const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const setup = require("../workspace-fixture.cjs");

test("architecture on a source workspace uses review, confirmation and the same project on reload", async (t) => {
  const { origin, root, pick } = await setup(t);
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1120, height: 780 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(30000);
  const b = (name) => page.getByRole("button", { name, exact: true }).first();
  await page.goto(origin + "/#project=" + (await pick()));
  await b("Architecture").press("Enter", { timeout: 15000 });
  await b("Project details").click();
  await page.getByLabel("Project name", { exact: true }).fill("Local architecture");
  await b("Save details").click();
  const file = path.join(root, "project.kimepop.json");
  assert.equal(fs.existsSync(file), false);
  const checkMapIdentity = async () => {
    const title = page.locator(".architecture-stage .graph-title > strong");
    await title.getByText("Local architecture", { exact: true }).waitFor();
    await title.getByText("2 services · 2 modules", { exact: true }).waitFor();
  };
  await page.reload();
  await checkMapIdentity();
  await b("Review architecture").click();
  await page.locator(".files li").filter({ hasText: "project.kimepop.json" }).waitFor();
  await b("Cancel").click();
  assert.equal(fs.existsSync(file), false);
  await b("Review architecture").click();
  await b("Save architecture").click();
  await b("Done").click();
  const result = JSON.parse(fs.readFileSync(file));
  assert.equal(result.project.name, "Local architecture");
  await page.reload();
  await checkMapIdentity();
  assert.equal(await page.locator(".arch-node").count(), result.services.length);
  assert.deepEqual(errors, []);
});

test(
  "generated multi-service root resolves the exact same-name field on restart",
  { timeout: 200000 },
  async (t) => {
    const { unzipSync } = require("fflate");
    const { scenario } = await import("../../examples/designer/scenario.mjs");
    const { plan } = await import("../../gui/web/design.mjs");
    const host = require("../../gui/server");
    const temp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-collaboration-"));
    const root = path.join(temp, "alpha");
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    const d = scenario();
    const launch = async () => {
      const server = await host({ port: "0", chooseFolder: async () => root });
      t.after(() => server.close());
      const origin = "http://127.0.0.1:" + server.address().port;
      const post = (url, data = {}, session = "") =>
        fetch(origin + url, {
          method: "POST",
          headers: { origin, "Content-Type": "application/json", "X-Kimepop-Session": session },
          body: JSON.stringify(data),
        });
      return { server, origin, post };
    };
    const first = await launch();
    const archive = await first.post("/generate", plan(d));
    assert.equal(archive.status, 200);
    const files = unzipSync(new Uint8Array(await archive.arrayBuffer()));
    for (const [key, bytes] of Object.entries(files)) {
      const file = path.resolve(temp, key);
      assert.ok(file.startsWith(root + path.sep));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, bytes);
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "services.json")));
    assert.equal(manifest.services.length, 13);
    assert.equal(manifest.services.flatMap((s) => s.owns).length, 37);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, "project.kimepop.json"))), d.architecture);
    first.server.close();
    const { post, origin } = await launch();
    const { session } = await (await post("/choose")).json();
    assert.equal((await post("/architecture", {})).status, 403);
    const view = await (await post("/project", {}, session)).json();
    assert.equal((await post("/architecture", { revision: "stale" }, session)).status, 422);
    const graph = await (await post("/architecture", { revision: view.revision }, session)).json();
    assert.equal(graph.drift, false);
    assert.deepEqual(graph.architecture, d.architecture);
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1807, height: 1315 } });
    page.setDefaultTimeout(45000);
    const b = (name) => page.getByRole("button", { name, exact: true }).first();
    await page.goto(origin + "/?view=workspace&map=architecture#project=" + session);
    await page
      .getByRole("complementary", { name: "Architecture inspector" })
      .getByRole("button", { name: /HTTP · place/ })
      .press("Enter");
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: process.env.KP_EVIDENCE + "/source-contract.png" });
    await b("Schema · entry.rating").click();
    await b("Edit entry.rating").waitFor();
    assert.equal(await page.locator(".diagram article").count(), 1);
    await b("Edit entry.rating").and(page.locator(":focus")).waitFor();
    assert.ok((await page.locator("#heading").innerText()).includes("beta"));
    await page.goBack();
    await b("Schema · entry.rating").waitFor();
    assert.equal((await (await post("/project", {}, session)).json()).revision, view.revision);
  },
);

test("a failed map read offers a safe retry and application announces the real saved receipt", async (t) => {
  const { origin, pick, root } = await setup(t);
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1120, height: 780 }, colorScheme: "dark" });
  const b = (name) => page.getByRole("button", { name, exact: true }).first();
  let reads = 0,
    writes = 0;
  await page.route("**/architecture", (r) => (++reads === 1 ? r.abort() : r.continue()));
  await page.route("**/apply", (r) => {
    writes++;
    return r.continue();
  });
  await page.goto(origin + "/?view=workspace&map=architecture#project=" + (await pick()));
  await page.getByRole("heading", { name: "Architecture unavailable" }).waitFor();
  await b("Retry map").press("Enter");
  await b("Review architecture").click();
  assert.equal(writes, 0);
  await b("Save architecture").click();
  await b("Done").waitFor();
  assert.equal(writes, 1);
  await page.locator(".arch-node").first().waitFor();
  assert.equal(reads, 3); // Retry plus a fresh read after a confirmed commit.
  assert.ok(fs.existsSync(path.join(root, "project.kimepop.json")));
  assert.equal(await page.locator("dialog .state-success").count(), 1);
});
