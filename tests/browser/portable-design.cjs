const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const host = require("../../gui/server");
const evidence = process.env.KP_EVIDENCE;

const file = (d) => ({
  name: d.name + ".kimepop.json",
  mimeType: "application/json",
  buffer: Buffer.from(JSON.stringify(d)),
});
const upload = async (page, button, files) => {
  const pending = page.waitForEvent("filechooser");
  await button.press("Enter");
  await (await pending).setFiles(files);
};
const btn = (root, name) => root.getByRole("button", { name, exact: true }).first();
async function fixture(t, view = "projects", embedded = false) {
  const { starter, field, moduleSpec, projectModel } = await import("../../gui/web/design.mjs");
  const orders = { ...starter(), name: "orders", database: "sqlite", nodeDatabase: "sqlite" };
  const billing = {
    ...starter(),
    name: "billing",
    runtime: "node",
    database: "sqlite",
    nodeDatabase: "sqlite",
    modules: [{ ...moduleSpec("invoice"), fields: [field("code")] }],
  };
  billing.architecture = projectModel.architectureFor(billing);
  billing.architecture.services[0].setup = projectModel.serviceSetup(projectModel.ownersOf(billing)[0], [
    { name: "testing", settings: ["PORT"], checks: ["tests"] },
  ]);
  let url;
  if (embedded) {
    const child = require("node:child_process").spawn(
      process.env.KIMEPOP_GUI_TEST_GO,
      ["gui", "--designer", "--port", "0"],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    t.after(() => child.kill());
    url = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", () => reject(Error("The offline designer did not start.")));
      let out = "";
      child.stdout.on("data", (chunk) => {
        out += chunk;
        const found = out.match(/http:\/\/127\.0\.0\.1:\d+/);
        if (found) resolve(found[0]);
      });
    });
  } else {
    const server = await host({ port: 0, chooseFolder: null });
    t.after(() => server.close());
    url = "http://127.0.0.1:" + server.address().port;
  }
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, reducedMotion: "reduce" });
  const errors = [],
    posts = [];
  page.on("pageerror", (e) => errors.push(e.name));
  page.on("request", (r) => {
    if (r.method() === "POST") posts.push(new URL(r.url()).pathname);
  });
  t.after(() => assert.deepEqual(errors, []));
  page.setDefaultTimeout(8500);
  if (process.env.KP_AXE) await page.addInitScript({ path: process.env.KP_AXE });
  await page.goto(url + "/?view=" + view);
  const b = (name, root = page) => btn(root, name);
  const wizard = page.getByRole("dialog", { name: "Combine designs" });
  const begin = async () => {
    await b("Combine designs").click();
    await upload(page, b("Choose designs", wizard), [file(orders), file(billing)]);
    await b("Remove billing.kimepop.json", wizard).waitFor();
  };
  const finish = async () => {
    await b("Continue", wizard).press("Enter");
    await b("Review import", wizard).press("Enter");
    await b("Create draft", wizard).waitFor();
  };
  const pick = async (name, value, root = page) => {
    await root
      .getByRole("button", { name: new RegExp("^" + name + " · ") })
      .first()
      .press("Enter");
    await page.getByRole("option", { name: value, exact: true }).first().press("Enter");
  };
  return { url, browser, page, b, pick, orders, billing, begin, finish, wizard, posts };
}

for (const embedded of [false, true])
  test(
    (embedded ? "Go embedded" : "Node.js") +
      " designer generates reviewed setup metadata for both runtimes and upgrades a version 1 file",
    { skip: !process.env.KIMEPOP_GUI_TEST_GO, timeout: 150000 },
    async (t) => {
      const { b, page, orders, billing, wizard, begin, finish } = await fixture(t, "projects", embedded);
      delete orders.nodeDatabase;
      await begin();
      await finish();
      await wizard.getByText("Portable setup for billing").click();
      assert.match(await wizard.innerText(), /Testing.*PORT.*Run tests/);
      await b("Create draft", wizard).press("Enter");
      await page.waitForURL(
        (u) => u.searchParams.has("service") && u.searchParams.get("view") === "overview",
      );
      // Observe the response separately. A refused generation must fail here
      // instead of looking like a browser download timeout.
      const download = page.waitForEvent("download", { timeout: 100000 }).catch(() => null);
      const response = page.waitForResponse((r) => new URL(r.url()).pathname === "/generate", {
        timeout: 100000,
      });
      await b("Generate project").click();
      const generated = await response;
      const changed = !generated.ok() && (await generated.text()).includes("CLI or templates changed");
      assert.equal(generated.status(), 200, changed ? "The generator changed during the test" : "Generate project");
      const archive = await download;
      assert.ok(archive, "The browser should receive the generated archive");
      const files = require("fflate").unzipSync(fs.readFileSync(await archive.path()));
      const architecture = JSON.parse(Buffer.from(files["orders/project.kimepop.json"]));
      const manifest = JSON.parse(Buffer.from(files["orders/services.json"]));
      assert.deepEqual(
        manifest.services.map((s) => [s.name, s.runtime, s.database]),
        [
          ["orders", "go", "sqlite"],
          ["billing", "node", "sqlite"],
        ],
      );
      const saved = billing.architecture.services[0];
      assert.deepEqual(architecture.services[1].setup, saved.setup);
      assert.equal(architecture.services[1].id, saved.id);
      assert.equal(Object.hasOwn(architecture.services[0], "setup"), false);
      assert.ok(files["orders/services/orders/kimepop.json"]);
      assert.ok(files["orders/services/billing/src/modules/invoice/invoice.spec.js"]);
    },
  );

async function inspect(page, root, state) {
  for (const [width, scale, theme, forced] of [
    [1440, 100, "light"],
    [768, 100, "dark"],
    [320, 200, "dark"],
    [768, 100, "light", "active"],
  ]) {
    await page.setViewportSize({ width, height: 880 });
    await page.emulateMedia({ colorScheme: theme, forcedColors: forced || "none", reducedMotion: "reduce" });
    await page.evaluate((n) => (document.documentElement.style.fontSize = n + "%"), scale);
    await page.waitForTimeout(135);
    const outcome = await root.evaluate(async (d) => {
      const overflow = [
        d,
        ...d.querySelectorAll("button,header,footer,summary,.body,label,.link-row,.link-group,.wf-block"),
      ]
        .filter((n) => n.clientWidth && n.scrollWidth > n.clientWidth + 2)
        .map((n) => [n.className, n.scrollWidth - n.clientWidth]);
      const mismatch = [];
      for (const section of d.querySelectorAll("footer,.link-row,.ws-buttons")) {
        const heights = new Map();
        for (const item of section.querySelectorAll("button,.box")) {
          const { height, top } = item.getBoundingClientRect();
          if (heights.has(top) && heights.get(top) !== height) mismatch.push(item.className);
          heights.set(top, height);
        }
      }
      const violations = window.axe
        ? (
            await window.axe.run(d, {
              runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
            })
          ).violations.map((v) => v.id)
        : [];
      return { overflow, mismatch, violations };
    });
    if (evidence)
      await page.screenshot({
        path: path.join(evidence, state + "-" + width + "-" + (forced ? "forced" : theme) + ".png"),
      });
    assert.deepEqual(outcome, { overflow: [], mismatch: [], violations: [] }, state + " " + width);
    if (forced && (await root.evaluate(() => matchMedia("(forced-colors: active)").matches))) {
      const divider = await root.locator(":scope > header").evaluate((header) => {
        const separator = getComputedStyle(header, "::after");
        return separator.height === "1px" && Math.abs(parseFloat(separator.width) - header.clientWidth) < 1;
      });
      assert.equal(divider, true, "The forced-colors header needs one full-width divider");
    }
  }
  await page.setViewportSize({ width: 1440, height: 940 });
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.emulateMedia({ colorScheme: "light", forcedColors: "none", reducedMotion: "reduce" });
}

test("Open design and Combine designs disclose inherited databases before changing a draft", async (t) => {
  const { page, b, orders, wizard, begin, finish, posts, url } = await fixture(t, "fields");
  const inherited = "Default · Node.js database · MongoDB";
  orders.runtime = "node";
  delete orders.nodeDatabase;
  const original = () => page.evaluate(() => localStorage.getItem("kimepop.design.1"));
  await b("Open design").waitFor();
  const before = await original();
  await upload(page, b("Open design"), file(orders));
  const review = page.getByRole("dialog", { name: "Open design?" });
  await review.waitFor();
  assert.ok((await review.innerText()).includes(inherited));
  await b("Cancel", review).click();
  await page.goto(url + "/?view=projects");
  await upload(page, b("Import design"), file(orders));
  const separate = page.getByRole("dialog", { name: "Import design" });
  await separate.waitFor();
  assert.ok((await separate.innerText()).includes(inherited));
  await b("Cancel", separate).click();
  await begin();
  assert.ok((await wizard.innerText()).includes(inherited));
  await finish();
  assert.ok((await wizard.innerText()).includes(inherited));
  await wizard.getByText("Portable setup for billing").press("Enter");
  assert.ok((await wizard.innerText()).includes("Testing"));
  await b("Cancel", wizard).click();
  await b("Discard changes").click();
  assert.equal(await original(), before);
  await page.evaluate(() => localStorage.setItem("kimepop.design.1", "unreadable"));
  await page.goto(url + "/?view=fields");
  await upload(page, b("Choose saved design"), file(orders));
  const damaged = page.getByRole("dialog", { name: "Replace saved design?" });
  await damaged.waitFor();
  assert.ok((await damaged.innerText()).includes(inherited), "Recovery must show fallback choices");
  await b("Cancel", damaged).click();
  assert.equal(await original(), "unreadable");
  assert.ok(!posts.includes("/generate"));
});

test("portable settings keep service identity, guard edits, and survive a real download and separate import", async (t) => {
  const { page, b, pick, begin, finish, wizard, posts, billing, browser, url } = await fixture(t);
  await begin();
  await finish();
  await b("Create draft", wizard).click();
  await page.waitForURL((u) => u.searchParams.has("service") && u.searchParams.get("view") === "overview");
  await b("Architecture").press("Enter");
  await b("Project catalogue").click();
  const filter = page.getByRole("searchbox", { name: "Find services and modules" });
  await filter.fill("orders");
  await b("Inspect orders").click();
  const details = page.getByRole("dialog", { name: "orders", exact: true });
  await details.waitFor();
  assert.equal(await b("Edit setup", details).count(), 1, "The selected service needs a setup control");
  await b("Edit setup", details).press("Enter");
  const editor = page.getByRole("dialog", { name: "Portable setup" });
  const box = (name) => editor.getByRole("checkbox", { name, exact: true });
  await box("Include Development").press("Space");
  await box("Database connection").press("Space");
  await box("Run integration tests").press("Space");
  await pick("Environment", "Staging", editor);
  await box("Include Staging").press("Space");
  await box("API prefix").press("Space");
  assert.equal(await box("Run tests").count(), 0);
  const original = page.url();
  // The guard cancels traversal. A load event would indicate the wrong outcome.
  await page.evaluate(() => history.back());
  await b("Keep editing").click();
  assert.equal(page.url(), original);
  assert.ok(await box("API prefix").isChecked());
  await pick("Environment", "Development", editor);
  await page.keyboard.press("Escape");
  await b("Keep editing").click();
  assert.equal(await box("Run integration tests").isChecked(), true);
  await inspect(page, editor, "portable-setup");
  await b("Save setup", editor).click();
  await editor.waitFor({ state: "hidden" });
  await b("Inspect orders").waitFor();
  assert.equal(await filter.inputValue(), "orders");
  assert.ok(
    await b("Inspect orders").evaluate((b) => document.activeElement === b),
    "The editor should return to the selected service",
  );
  await b("Inspect orders").click();
  assert.match(await details.innerText(), /Development.*Run integration tests/s);
  assert.match(await details.innerText(), /Staging.*API_PREFIX/s);
  await page.keyboard.press("Escape");
  await page.reload();
  await b("Inspect orders").click();
  await b("Edit setup", details).click();
  await box("Include Development").press("Space");
  await b("Save setup", editor).click();
  const confirm = page.getByRole("dialog", { name: "Remove 1 environment?" });
  await confirm.waitFor();
  assert.match(await confirm.innerText(), /orders.*Development/s);
  await b("Cancel", confirm).click();
  await b("Cancel", editor).click();
  await b("Discard changes").click();
  await page.keyboard.press("Escape");
  const pending = page.waitForEvent("download");
  await b("Save design").click();
  const saved = JSON.parse(fs.readFileSync(await (await pending).path(), "utf8"));
  const services = saved.architecture.services;
  const first = billing.architecture.services[0];
  const imported = services.find((s) => s.name === "billing");
  assert.ok(imported.y > first.y, "Secondary workspace stacks beneath the original");
  assert.deepEqual(imported, { ...first, y: imported.y });
  assert.deepEqual(services.find((s) => s.name === "orders").setup, {
    version: 1,
    generator: "kimepop-go",
    database: "sqlite",
    environments: [
      { name: "development", settings: ["DATABASE_URL"], checks: ["integration"] },
      { name: "staging", settings: ["API_PREFIX"], checks: [] },
    ],
  });
  assert.ok(!posts.includes("/generate") && !posts.includes("/operations"));
  const fresh = await browser.newPage();
  fresh.setDefaultTimeout(8000);
  await fresh.goto(url + "/?view=fields");
  await upload(fresh, btn(fresh, "Open design"), file(saved));
  const review = fresh.getByRole("dialog", { name: "Open design?" });
  await btn(review, "Open design").click();
  await review.waitFor({ state: "hidden" });
  assert.deepEqual(
    await fresh.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")).architecture),
    saved.architecture,
  );
});

test(
  "existing services can apply portable task choices only to their reviewed local selection",
  { timeout: 180000 },
  async (t) => {
    const { KP_AXE: axe } = process.env;
    const { serviceSetup } = await import("../../gui/web/project-model.mjs");
    const app = await require("../workspace-links-fixture.cjs")(t, process.env.KIMEPOP_GO ? "go" : "node");
    const before = await app.request("/project");
    const architecture = structuredClone(before.architecture);
    const record = path.join(app.root, "project.kimepop.json");
    const original = fs.readFileSync(record);
    const role = (name, settings, checks) => ({ name, settings, checks });
    for (const service of architecture.services) {
      const owner = before.services.find((s) => s.name === service.name);
      service.setup = serviceSetup(
        owner,
        service.name === "orders"
          ? [role("development", ["LOG_LEVEL"], ["tests"]), role("production", ["API_PREFIX"], [])]
          : [role("development", ["PORT"], ["integration"]), role("testing", ["AUTH_MODE"], ["tests"])],
      );
    }
    const stage = await app.request("/review", {
      task: "workspace",
      revision: before.revision,
      design: { operation: "architecture", architecture },
    });
    assert.deepEqual(fs.readFileSync(record), original);
    await app.request("/apply", { id: stage.id });
    assert.deepEqual(JSON.parse(fs.readFileSync(record)), architecture);
    const { session } = await app.request("/choose", {}, 200, "");
    const reopened = await app.request("/project", {}, 200, session);
    assert.deepEqual(reopened.architecture, architecture);
    const saved = (await app.call("read")).profiles;
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    if (axe) await page.addInitScript({ path: axe });
    page.setDefaultTimeout(9000);
    const errors = [],
      verbs = [];
    page.on("pageerror", (e) => errors.push(e.name));
    page.on("request", (r) => {
      if (r.url() === app.origin + "/service" && r.method() === "POST") verbs.push(r.postDataJSON().verb);
    });
    await page.goto(app.origin + "/?view=workspace&task=operations#project=" + session);
    const find = page.getByRole("searchbox", { name: "Find a service" });
    const b = (name, root = page) => btn(root, name);
    const review = page.getByRole("dialog", { name: "Portable setup" });
    const selection = () => page.evaluate(() => history.state.operationView.selection);
    const pick = async (name, choice, root = page) => {
      await root
        .getByRole("button", { name: new RegExp("^" + name + " · ") })
        .first()
        .press("Enter");
      await page.getByRole("option", { name: choice, exact: true }).first().press("Enter");
    };
    await find.fill("orders");
    await b("Select visible").click();
    assert.equal(
      await b("Portable setup").count(),
      1,
      "A reviewed setup should be usable without running a task",
    );
    await b("Portable setup").press("Enter");
    await pick("Task", "Run integration tests", review);
    assert.match(await review.innerText(), /invoicing.*PORT/s);
    assert.match(await review.innerText(), /1 outside the current filter/);
    const excluded = review.getByText("1 excluded service", { exact: true });
    assert.equal(await excluded.count(), 1, "The selection review must explain every excluded service");
    await excluded.press("Enter");
    assert.match(await review.innerText(), /orders · Run integration tests is not listed/);
    await page.keyboard.press("Escape");
    assert.deepEqual(await selection(), ["orders"]);
    assert.ok(await b("Portable setup").evaluate((b) => document.activeElement === b));
    await b("Portable setup").press("Enter");
    await pick("Task", "Run integration tests", review);
    await inspect(page, review, "setup-selection");
    await page.route(app.origin + "/service", (route) => route.abort(), { times: 1 });
    await b("Use selection", review).click();
    await review.getByText(/Could not confirm/).waitFor();
    assert.deepEqual(await selection(), ["orders"]);
    assert.equal(await b("Task · Run integration tests", review).count(), 1);
    await b("Use selection", review).click();
    await b("Review integration tests").waitFor();
    assert.deepEqual(await selection(), ["invoicing"]);
    assert.equal(await find.inputValue(), "orders");
    await pick("Environment", "Testing");
    await b("Portable setup").click();
    await pick("Task", "Run tests", review);
    await excluded.click();
    assert.match(await review.innerText(), /orders · No Testing setup/);
    await b("Use selection", review).click();
    await b("Review test run").waitFor();
    assert.deepEqual(await selection(), ["invoicing"]);
    await pick("Environment", "Production");
    assert.equal(await b("Portable setup").count(), 0);
    await pick("Environment", "Staging");
    assert.equal(await b("Portable setup").count(), 0);
    await pick("Environment", "Development");
    await b("Portable setup").click();
    await pick("Task", "Run tests", review);
    const previous = await selection();
    const replacement = structuredClone(architecture);
    replacement.project.description = "Another local edit";
    fs.writeFileSync(record, JSON.stringify(replacement));
    await b("Use selection", review).click();
    await b("Reload workspace").waitFor();
    assert.deepEqual(await selection(), previous);
    assert.deepEqual((await app.call("read")).profiles, saved);
    assert.deepEqual([...new Set(verbs)], ["read"]);
    assert.deepEqual(errors, []);
  },
);
