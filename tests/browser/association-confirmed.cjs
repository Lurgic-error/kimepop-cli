const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { browserType } = require("./fixture-engine.cjs");
const workspace = require("../workspace-fixture.cjs");

function sourceFiles(root) {
  const services = path.join(root, "services");
  return fs
    .readdirSync(services, { recursive: true })
    .sort()
    .flatMap((name) => {
      const file = path.join(services, name);
      if (!fs.lstatSync(file).isFile()) return [];
      return [[name, createHash("sha256").update(fs.readFileSync(file)).digest("hex")]];
    });
}

test("A confirmed association opens exactly the reviewed services without a status lookup", async (t) => {
  const ws = await workspace(t, "node");
  const file = path.join(ws.root, "services.json");
  const sort = (services) => [...services].sort((a, b) => a.name.localeCompare(b.name));
  const expected = sort(JSON.parse(fs.readFileSync(file)).services).map((service, i) => ({
    ...service,
    port: 3611 + i,
  }));
  assert.equal(expected.length, 2);
  const original = sourceFiles(ws.root);
  assert.ok(original.length);
  fs.unlinkSync(file);

  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const reply = (action) =>
    page.waitForResponse(
      (response) =>
        response.url().endsWith("/associate") && response.request().postDataJSON().action === action,
    );
  const button = (name) => page.getByRole("button", { name, exact: true });
  const actions = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/associate")) actions.push(req.postDataJSON().action);
  });
  await page.goto(ws.origin);
  await button("Open project").click();
  await button("Associate services…").press("Enter");
  for (const { name, port } of expected) {
    await page.getByRole("checkbox", { name: "Include " + name, exact: true }).check();
    await page.getByLabel("Port for " + name, { exact: true }).fill(String(port));
  }
  const review = reply("preview");
  await button("Review association").click();
  const plan = await (await review).json();
  assert.deepEqual(sort(plan.services), expected);
  assert.ok(!fs.existsSync(file));
  const result = reply("apply");
  await button("Create workspace").press("Enter");
  const response = await result;
  assert.equal(response.status(), 200);
  const receipt = await response.json();
  assert.ok(receipt.revision === plan.revision && receipt.session);
  await page.getByText("Workspace created", { exact: true }).waitFor();
  assert.ok(await page.evaluate(() => sessionStorage.getItem("kimepop.association") === null));
  assert.deepEqual(sort(JSON.parse(fs.readFileSync(file)).services), expected);
  assert.deepEqual(sourceFiles(ws.root), original);

  await button("Open workspace").click();
  await page.getByRole("heading", { name: "Service workspace", exact: true }).waitFor();
  assert.ok(new URL(page.url()).hash === "#project=" + receipt.session);
  for (const { name } of expected) await button("Open " + name).waitFor();
  const project = await ws.request("/project", {}, 200, receipt.session);
  const owners = ({ name, port, owns }) => ({ name, port, owns });
  assert.deepEqual(sort(project.services).map(owners), expected.map(owners));
  assert.deepEqual(actions, ["select", "preview", "apply"]);
});
