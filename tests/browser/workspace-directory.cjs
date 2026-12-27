const test = require("node:test");
const assert = require("node:assert/strict");
const fixture = require("../workspace-fixture.cjs");
const { browserType } = require("./fixture-engine.cjs");
const path = require("node:path");

async function start(t) {
  const { origin, pick, read } = await fixture(t, "go", "standalone");
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 930 }, reducedMotion: "reduce" });
  if (process.env.KP_MEMBER_AXE) await page.addInitScript({ path: require.resolve("axe-core/axe.min.js") });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.name));
  const editor = page.locator("#editor");
  const button = (name, scope = editor) => scope.getByRole("button", { name, exact: true });
  const heading = (name) => editor.getByRole("heading", { name, level: 1, exact: true });
  const shot = async (name) => {
    if (process.env.KP_MEMBER_AXE) {
      const audit = await editor.evaluate(async (el) => {
        const run = await window.axe.run(el, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
        });
        return {
          passes: run.passes.length,
          issues: run.violations.map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target) })),
          incomplete: run.incomplete.map((v) => v.id),
        };
      });
      if (process.env.KP_EVIDENCE)
        require("node:fs").writeFileSync(
          path.join(process.env.KP_EVIDENCE, "directory-" + name + ".json"),
          JSON.stringify(audit),
        );
      assert.deepEqual(audit.issues, []);
    }
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "directory-" + name + ".png") });
    assert.deepEqual(
      await page.evaluate(() =>
        [
          document.documentElement,
          ...document.querySelectorAll("#editor,#module,.wb-actions,.wb-row,section header button"),
        ]
          .filter((n) => n.clientWidth && n.scrollWidth > n.clientWidth + 1)
          .map((n) => n.id || n.className),
      ),
      [],
    );
  };
  const parent = await pick();
  await page.goto(origin + "/?view=workspace#project=" + parent);
  await button("Open catalog").waitFor();
  await page.keyboard.press("?");
  const guide = page.getByRole("dialog", { name: "Workspace guide" });
  await guide.waitFor();
  assert.match(
    await guide.innerText(),
    /Local sign-in.*identity/,
    "Name the first setup action and issuer in the workspace guide",
  );
  await page.keyboard.press("Escape");
  await button("Open catalog").click();
  await heading("catalog").waitFor();
  const root = page.url();
  await button("Services", page.locator("#rail")).click();
  await heading("Services").waitFor();
  return { page, editor, origin, read, button, heading, shot, errors, parent, root };
}

test(
  "Services shows all authorized workspace members and preserves the standalone draft choice",
  { timeout: 150000 },
  async (t) => {
    const { page, editor, read, button, heading, shot, errors, parent } = await start(t);
    const search = editor.getByLabel("Search services");
    await search.waitFor();
    const current = button("View service catalog");
    const supplier = button("View service vendors");
    assert.equal(
      await supplier.count(),
      1,
      "Opening a service from a workspace keeps its siblings discoverable",
    );
    assert.equal(await button("View service identity").count(), 1);
    assert.match(await editor.getByRole("heading", { level: 2 }).first().innerText(), /Workspace services/);
    await shot("members");
    await current.click();
    await heading("catalog").waitFor();
    await page.goBack();
    await search.waitFor();
    await search.fill("supplier");
    assert.equal(await current.count(), 0);
    await supplier.press("Enter");
    await heading("Set up vendors").waitFor();
    await page.goBack();
    await supplier.waitFor();
    assert.equal(await search.inputValue(), "supplier");
    await supplier.and(page.locator(":focus")).waitFor();
    await search.fill("");
    await page.setViewportSize({ width: 320, height: 546 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await supplier.scrollIntoViewIfNeeded();
    await shot("narrow");
    await button("New service draft").click();
    await editor.getByLabel("Service name").waitFor();
    assert.equal(new URL(page.url()).searchParams.get("view"), "new-sibling");
    await page.goBack();
    await search.waitFor();
    await page.evaluate(() => (document.documentElement.style.fontSize = ""));
    await page.setViewportSize({ width: 768, height: 960 });
    await shot("tablet");
    await button("Create service").click();
    await editor.getByLabel("Service name").waitFor();
    const destination = new URL(page.url());
    assert.equal(destination.searchParams.get("task"), "create-service");
    assert.ok(destination.hash === "#project=" + parent);
    await editor.getByLabel("Service name").fill("shipping");
    await editor.getByLabel("First module").fill("shipment");
    await button("Continue").click();
    await editor.getByLabel("Local port").fill("4821");
    await button("Review service").click();
    await button("Create shipping").waitFor({ timeout: 50000 });
    assert.equal((await read()).services.length, 3);
    await button("Create shipping").click();
    await button("Done", page.getByRole("dialog", { name: "Workspace change" })).click({ timeout: 30000 });
    await button("Open shipping").waitFor({ timeout: 30000 });
    const saved = (await read()).services;
    assert.deepEqual(saved.find((s) => s.name === "shipping").owns, ["shipment"]);
    await button("Open catalog").click();
    await heading("catalog").waitFor();
    await button("Project navigation", page).click();
    await button("Services", page.getByRole("dialog")).click();
    await button("View service shipping").waitFor();
    await shot("after");
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "Go to" });
    await palette.getByLabel("Search tools").fill("Create service");
    await button("Create service", palette).click();
    await editor.getByLabel("Service name").waitFor();
    assert.equal(new URL(page.url()).searchParams.get("task"), "create-service");
    assert.deepEqual(errors, []);
  },
);

test("A workspace directory read failure preserves the selected service and can be retried", async (t) => {
  const { page, editor, button, errors } = await start(t);
  await editor.getByLabel("Search services").waitFor();
  let reads = 0;
  await page.route("**/service", (r) => {
    if (r.request().postDataJSON().action === "directory" && !reads++) return r.abort();
    return r.continue();
  });
  await page.reload();
  await editor
    .getByRole("alert")
    .filter({ hasText: /services/ })
    .waitFor();
  assert.equal(await button("Create service").count(), 0);
  await button("Retry").click();
  await button("View service vendors").waitFor();
  assert.equal(reads, 2);
  assert.deepEqual(errors, []);
});
