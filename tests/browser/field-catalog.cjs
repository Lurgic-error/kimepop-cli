const test = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const gui = require("../../gui/server");

async function start(t, runtime, existing = false) {
  const prev = process.env;
  const tmp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-catalog-"));
  const root = path.join(tmp, "ledger");
  process.env = {
    ...prev,
    KIMEPOP_GUI_HOME: path.join(tmp, "state"),
    DATABASE_URL: path.join(tmp, "synthetic.db"),
    DB_DRIVER: "sqlite",
  };
  t.after(() => {
    process.env = prev;
    fs.rmSync(tmp, { force: true, recursive: true });
  });
  const go = runtime === "go";
  let db;
  if (existing) {
    const run = (cwd, ...args) =>
      execFileSync(
        go ? process.env.KIMEPOP_GO || "kimepop-go" : process.execPath,
        go ? args : [require.resolve("../../bin/cli"), ...args],
        { cwd, stdio: "pipe" },
      );
    run(tmp, "new", "ledger", "--db", "sqlite");
    for (const mod of ["order", "ticket"])
      run(
        root,
        "m",
        mod,
        "-f",
        "name:string!,stock:integer,serial:sequence",
        "--statuses",
        "draft,approved,cancelled",
      );
    run(root, "add-iam");
    if (!go) run(root, "generate");
    if (go) {
      run(root, "migrate", "create", "baseline");
      run(root, "migrate", "apply");
    } else execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, stdio: "pipe" });
    db = require("better-sqlite3")(process.env.DATABASE_URL);
    t.after(() => db.close());
    for (const mod of ["order", "ticket"]) {
      const id = mod + "-001";
      const row = JSON.stringify({
        _id: id,
        [mod + "Id"]: id,
        name: "fixture",
        version: 1,
        serial: "1",
        status: "draft",
        stock: 0,
      });
      db.prepare(
        go ? "INSERT INTO kp_records VALUES (?,?,1,?)" : "INSERT INTO kp_documents VALUES (?,?,?)",
      ).run(mod, id, row);
    }
  }
  const server = await gui({ port: "0", chooseFolder: async () => root });
  const browser = await chromium.launch();
  t.after(async () => {
    await browser.close();
    server.close();
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 980 },
    colorScheme: go ? "light" : "dark",
    reducedMotion: "reduce",
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(10000);
  const btn = (name) => page.getByRole("button", { name, exact: true }).last();
  const click = (name) => btn(name).click();
  const control = (name) => page.getByLabel(name, { exact: true });
  const pick = async (name, value) => {
    await page.getByRole("button", { name: new RegExp("^" + name + " ·") }).press("Enter");
    await page.getByRole("option", { name: value, exact: true }).press("Enter");
  };
  const capture = async (label, width = 1440) => {
    await page.setViewportSize({ width, height: 920 });
    await page.evaluate(() => document.querySelector("#editor").scrollTo(0, 0));
    await page.evaluate((w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""), width);
    if (process.env.KP_EVIDENCE)
      await page.screenshot({
        path: path.join(process.env.KP_EVIDENCE, runtime + "-" + label + "-" + width + ".png"),
      });
    const overflow = await page.evaluate(() =>
      [
        document.documentElement,
        ...document.querySelectorAll(".field-catalog :is(section,.adm-table,td,button,input)"),
      ]
        .filter((e) => e.scrollWidth > e.clientWidth + 1)
        .map((e) => [e.tagName, e.getAttribute("aria-label"), e.clientWidth, e.scrollWidth]),
    );
    assert.deepEqual(overflow, [], label + " at " + width);
    const breaks = await page
      .locator(".field-catalog th button span")
      .evaluateAll((labels) =>
        labels
          .filter((e) => e.offsetHeight > parseFloat(getComputedStyle(e).lineHeight) * 1.5)
          .map((e) => e.textContent),
      );
    assert.deepEqual(breaks, [], "sort labels wrap at " + width);
    assert.equal(
      await page.locator(".field-catalog thead").evaluate((el) => getComputedStyle(el).clipPath),
      "none",
    );
    const wraps = await page
      .locator(".field-catalog td button span")
      .evaluateAll(
        (els) =>
          els.filter((el) => el.offsetHeight > parseFloat(getComputedStyle(el).lineHeight) * 1.5).length,
      );
    assert.equal(wraps, 0, "row labels wrap at " + width);
  };
  const base = "http://127.0.0.1:" + server.address().port + "/";
  await page.goto(base);
  if (existing) {
    await click("Open project");
    await click("Choose folder…");
    await btn("Review changes").waitFor();
  } else {
    await page.waitForFunction(() => localStorage.getItem("kimepop.design.1"));
    await page.evaluate((runtime) => {
      const d = JSON.parse(localStorage.getItem("kimepop.design.1"));
      d.runtime = runtime;
      d.database = d.nodeDatabase = "sqlite";
      const text = { type: "string", name: "code", arg: "", required: false, array: false };
      d.modules[0].fields.push({
        ...text,
        name: "warehouse",
        type: "object",
        array: true,
        properties: [text],
      });
      localStorage.setItem("kimepop.design.1", JSON.stringify(d));
    }, runtime);
    await page.reload();
  }
  const shortcut = async (term, view) => {
    await page.keyboard.press("Control+k");
    await control("Search tools").fill(term);
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: view, exact: true }).waitFor();
  };
  return { page, btn, click, control, pick, capture, errors, base, shortcut, db };
}

for (const runtime of ["go", "node"]) {
  test(
    runtime + " catalog edits nested fields with retained filters and saves a fiscal sequence",
    async (t) => {
      const { page, btn, click, control, pick, capture, errors, base, shortcut } = await start(t, runtime);
      await page.goto(base + "?view=console");
      await control("Find a tool").fill("validators");
      assert.equal(await page.locator('[data-view="field-rules"]').count(), 1);
      await btn("Field settings").press("Enter");
      const search = control("Search Fields and properties");
      await search.fill("warehouse");
      await btn("Field").press("Enter");
      const nested = btn("Configure product.warehouse.code");
      await nested.press("Enter");
      assert.equal(await control("Default value").count(), 0);
      await control("Minimum length").fill("0");
      await page.keyboard.press("Escape");
      await click("Keep editing");
      assert.equal(await control("Minimum length").inputValue(), "0");
      await click("Apply settings");
      await nested.waitFor();
      await page.waitForFunction(
        () => document.activeElement?.getAttribute("aria-label") === "Configure product.warehouse.code",
      );
      assert.equal(await search.inputValue(), "warehouse");
      await page.getByText(/Min length 0/).waitFor();
      await nested.press("Enter");
      await click("Edit field");
      assert.equal(await control("Field name 1").inputValue(), "code");
      await page.goBack();
      await nested.waitFor();
      assert.equal(await search.inputValue(), "warehouse");
      await page.waitForFunction(
        () => document.activeElement?.getAttribute("aria-label") === "Configure product.warehouse.code",
      );
      await search.fill("no-such-entry");
      await page.getByText(/No matching results/).waitFor();
      await search.press("Escape");
      assert.equal(await search.inputValue(), "");
      await click("Configure product.stock");
      await control("Default value").fill("0");
      await click("Apply settings");
      await click("Configure category.visible");
      await pick("Default value", "false");
      await click("Apply settings");
      await page
        .locator("tr")
        .filter({ hasText: "category.visible" })
        .getByText("false", { exact: true })
        .waitFor();
      await page.locator("tr").filter({ hasText: "product.stock" }).getByText("0", { exact: true }).waitFor();
      for (const width of [320, 768, 1440]) await capture("fields", width);
      await search.fill("warehouse");
      await click("Numbering");
      await page.getByText(/No sequences yet/).waitFor();
      await page.goBack();
      assert.equal(await search.inputValue(), "warehouse");
      assert.equal(await page.locator("th[aria-sort]").getAttribute("aria-sort"), "ascending");
      await shortcut("gapless", "Numbering");
      await click("Add sequence");
      await click("Choose product");
      await control("Sequence name").fill("discardMe");
      await page.keyboard.press("Escape");
      await click("Discard changes");
      assert.equal(await btn("Numbering for product.discardMe").count(), 0);
      await click("Add sequence");
      await click("Choose product");
      await control("Sequence name").fill("stock");
      await click("Apply numbering");
      await page.getByText(/Duplicate field name/).waitFor();
      await control("Sequence name").fill("serial");
      await control("Number format").fill("FY-{fiscalYear}-{number}");
      await pick("Fiscal year starts", "July");
      await page.getByLabel("Gapless numbering").check({ force: true });
      await pick("Issue number", "active");
      await click("Apply numbering");
      await btn("Numbering for product.serial").waitFor();
      assert.equal(await btn("Backfill product.serial").count(), 0);
      const [saved] = await Promise.all([page.waitForEvent("download"), click("Save design")]);
      assert.ok(saved);
      const design = JSON.parse(fs.readFileSync(await saved.path()));
      const product = design.modules[0];
      assert.equal(product.fields.find((f) => f.name === "warehouse").properties[0].options.minLength, 0);
      assert.equal(product.fields.find((f) => f.name === "serial").options.fiscalMonth, 7);
      await page.reload();
      await btn("Numbering for product.serial").waitFor();
      for (const width of [320, 768, 1440]) await capture("numbering", width);
      await click("Numbering for product.serial");
      await btn("Issue number · active").waitFor();
      await btn("Fiscal year starts · July").waitFor();
      await click("Cancel");
      await page.goto(base + "?view=field-rules&module=category");
      await btn("Configure category.visible").waitFor();
      assert.equal(await btn("Configure product.stock").count(), 0);
      await click("All modules");
      await btn("Configure product.stock").waitFor();
      await page.goto(base + "?view=field-rules&module=product&module=category");
      await page.getByText("Unknown or ambiguous module.").waitFor();
      await page.evaluate(() => {
        const d = JSON.parse(localStorage.getItem("kimepop.design.1"));
        d.modules = [];
        localStorage.setItem("kimepop.design.1", JSON.stringify(d));
      });
      await page.goto(base + "?view=numbering");
      await page.reload();
      await page.getByText("Add a module to begin.").waitFor();
      await click("Add module");
      await control("Module name").fill("invoices");
      await click("Continue");
      await click("Review module");
      await click("Add module");
      await click("Add sequence");
      await control("Sequence name").fill("serial");
      await click("Apply numbering");
      await btn("Numbering for invoices.serial").waitFor();
      const chooser = page.waitForEvent("filechooser");
      await click("Open design");
      await (
        await chooser
      ).setFiles({
        name: saved.suggestedFilename(),
        mimeType: "application/json",
        buffer: fs.readFileSync(await saved.path()),
      });
      await page
        .getByRole("dialog", { name: "Open design?" })
        .getByRole("button", { name: "Open design", exact: true })
        .click();
      await shortcut("fiscal", "Numbering");
      await btn("Numbering for product.serial").waitFor();
      assert.equal(await btn("Numbering for invoices.serial").count(), 0);
      await click("Field settings");
      await click("Configure product.warehouse.code");
      assert.equal(await control("Minimum length").inputValue(), "0");
      await click("Cancel");
      if (runtime === "go") {
        await page.evaluate(() => {
          const d = JSON.parse(localStorage.getItem("kimepop.design.1"));
          d.database = "sqlserver";
          d.modules[0].fields = d.modules[0].fields.filter((f) => f.type !== "sequence");
          localStorage.setItem("kimepop.design.1", JSON.stringify(d));
        });
        await page.goto(base + "?view=numbering");
        await page.getByText(/Use PostgreSQL, MySQL/).waitFor();
        assert.equal(await btn("Add sequence").count(), 0);
        assert.equal(await page.getByText(/Add a sequence to generate/).count(), 0);
      }
      assert.deepEqual(errors, []);
    },
  );
  test(
    runtime + " catalog reopens reviewed SQLite source and backfills only the named sequence",
    async (t) => {
      const { page, btn, click, control, pick, capture, errors, shortcut, db } = await start(
        t,
        runtime,
        true,
      );
      await shortcut("validators", "Field settings");
      await page.getByText(/IAM modules are managed separately/).waitFor();
      assert.equal(
        await page.getByRole("button", { name: /^Configure (?:users|roles|sessions)\./ }).count(),
        0,
      );
      await click("Configure ticket.stock");
      await control("Minimum").fill("0");
      await click("Apply settings");
      await click("Numbering");
      for (const mod of ["order", "ticket"]) {
        await click("Numbering for " + mod + ".serial");
        await page.getByLabel("Gapless numbering").check({ force: true });
        await pick("Issue number", "approved");
        await pick("Void number", "cancelled");
        await click("Apply numbering");
      }
      await page.getByText(/Apply source changes/).waitFor();
      assert.equal(await btn("Backfill ticket.serial").count(), 0);
      const reviewStarted = performance.now();
      await click("Review changes");
      // Regenerating two modules plus IAM stages and verifies a real source tree.
      await btn("Apply changes").waitFor({timeout: 60000});
      t.diagnostic("Reviewed source in " + Math.round(performance.now() - reviewStarted) + " ms");
      await click("Apply changes");
      await btn("Done").click({timeout:60000});
      await page.reload();
      await btn("Backfill ticket.serial").waitFor();
      for (const width of [320, 560, 768, 1440]) await capture("backfill", width);
      await click("Backfill ticket.serial");
      await btn("Sequence field · ticket.serial").waitFor();
      await click("Preview backfill");
      await btn("Apply backfill").waitFor();
      const register = page.getByRole("table", { name: "Number register" });
      assert.match(await register.innerText(), /ticket-001/);
      assert.doesNotMatch(await register.innerText(), /order-001/);
      const count = () =>
        db
          .prepare(
            runtime === "go"
              ? "SELECT count(*) AS n FROM kp_audit"
              : "SELECT count(*) AS n FROM kp_documents WHERE collection='_number_register' AND json_extract(payload,'$.kind')='allocation'",
          )
          .get().n;
      assert.equal(count(), 0);
      await control("Operator ID").fill("fixture");
      await page.getByRole("checkbox", { name: /backup/ }).check({ force: true });
      let commits = 0;
      await page.route("**/numbers/apply", async (route) => {
        commits++;
        await route.fetch();
        await route.abort("failed");
      });
      await click("Apply backfill");
      await btn("Check status").waitFor();
      await page.reload();
      await page.getByText(/1 record updated/).waitFor();
      assert.equal(commits, 1);
      assert.equal(count(), 1);
      await click("Done");
      await click("Field settings");
      await click("Configure ticket.stock");
      assert.equal(await control("Minimum").inputValue(), "0");
      assert.deepEqual(errors, []);
    },
  );
}

test("embedded Go designer serves both field catalogs without a companion", { timeout: 25000 }, async (t) => {
  const child = require("node:child_process").spawn(
    process.env.KIMEPOP_GO || "kimepop-go",
    ["gui", "--designer", "--port", "0"],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  t.after(() => child.kill());
  const base = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", () => reject(Error("Embedded designer unavailable.")));
    let output = "";
    child.stdout.on("data", (part) => {
      output += part.toString("utf8");
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) resolve(match[0]);
    });
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 320, height: 840 },
    forcedColors: "active",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(6000);
  await page.goto(base + "/?view=field-rules");
  const search = page.getByRole("textbox", { name: "Search Fields and properties" });
  await search.fill("product.stock");
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  const header = page.getByRole("button", { name: "Type", exact: true });
  await header.press("Enter");
  const row = page.getByRole("button", { name: "Configure product.stock" });
  await row.focus();
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "embedded-forced-fields.png") });
  assert.ok(
    await row.evaluate(
      (r) => r.scrollWidth <= r.clientWidth && document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await row.press("Enter");
  await page.getByLabel("Default value", { exact: true }).fill("5");
  await page.getByRole("button", { name: "Apply settings", exact: true }).press("Enter");
  await page.getByText("5", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Numbering", exact: true }).click();
  await page.getByRole("button", { name: "Add sequence", exact: true }).click();
  await page.getByRole("button", { name: "Choose product", exact: true }).press("Enter");
  const name = page.getByLabel("Sequence name", { exact: true });
  await name.fill("serial");
  await name.press("Enter");
  await page.getByRole("button", { name: "Numbering for product.serial", exact: true }).waitFor();
  await page.reload();
  await page.getByRole("button", { name: "Numbering for product.serial", exact: true }).waitFor();
});
