const { chromium } = require("playwright");
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs");
const { unzipSync, strFromU8 } = require("fflate");
const gui = require("../../gui/server");

test("choose a standalone issuer, split a service, configure fiscal numbering and export an independent workspace", async (t) => {
  const server = await gui({ port: "0", chooseFolder: null });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
  page.setDefaultTimeout(20000);
  const click = (name) => page.getByRole("button", { name, exact: true }).first().click();
  const pick = async (label, choice) => {
    await page
      .getByRole("dialog")
      .last()
      .getByRole("button", { name: new RegExp("^" + label) })
      .click();
    await page.getByRole("option", { name: choice, exact: true }).click();
  };
  const shot = async (label) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: process.env.KP_EVIDENCE + "/" + label + ".png" });
  };
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("http://127.0.0.1:" + server.address().port + "/");
  await click("Project settings");
  await click("Database · PostgreSQL");
  await page.getByRole("option",{name:"SQLite",exact:true}).click();
  await click("Standalone");
  await shot("standalone-iam");
  await click("Apply changes");
  await click("supplier");
  await click("Edit module");
  await pick("Placement", "Independent service");
  await page.getByLabel("Service name").fill("vendors");
  await click("Apply changes");
  await click("Add field");
  const row = page.locator("tbody tr").last();
  await row.locator("input[type=text]").first().fill("serial");
  await row.locator(".picker").first().click();
  await page.getByRole("option", { name: "sequence", exact: true }).click();
  await row.locator(".number-settings").click();
  await page.getByLabel("Number format").fill("INV-{fiscalYear}-{number}");
  await page.getByLabel("First number").fill("9");
  await page.getByLabel("Digits").fill("6");
  await pick("Fiscal year starts", "July");
  await shot("series");
  await click("Apply numbering");
  await page.reload();
  await click("Steps");
  await page.locator("#preview").getByText(/INV-/).first().waitFor();
  const waiting = page.waitForEvent("download");
  await click("Generate project");
  const archive = await waiting;
  const files = unzipSync(fs.readFileSync(await archive.path()));
  const spec = JSON.parse(
    strFromU8(files["inventory-api/services/vendors/internal/modules/supplier/supplier.spec.json"]),
  );
  assert.equal(spec.fields.serial.numbering.fiscalMonth, 7);
  assert.equal(spec.fields.serial.numbering.width, 6);
  assert.equal(spec.fields.serial.numbering.start, 9);
  assert(Object.keys(files).some((file) => file.includes("/identity/internal/modules/users/")));
  assert.deepEqual(errors, []);
});
test("service architecture shows ownership and handles IAM placement with the keyboard", async (t) => {
  const server = await gui({ port: "0", chooseFolder: null });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
  page.setDefaultTimeout(6000);
  await page.goto("http://127.0.0.1:" + server.address().port + "/?view=services");
  const placement = page.getByRole("group", { name: "Identity placement" });
  await placement.getByRole("button", { name: "Standalone" }).click();
  await page.locator(".service-list").getByText("identity", { exact: true }).waitFor();
  await page.reload();
  const standalone = placement.getByRole("button", { name: "Standalone" });
  assert.equal(await standalone.getAttribute("aria-pressed"), "true");
  await standalone.press("ArrowLeft");
  assert.equal(
    await placement.getByRole("button", { name: "Embedded" }).getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(await page.locator(".service-list strong").count(), 1);
  await page.getByText("Users, roles & sessions", { exact: true }).waitFor();
});
test("keyboard selects embedded IAM on MySQL and skips unsupported Oracle storage", async (t) => {
  const server = await gui({ port: "0", chooseFolder: null });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.goto("http://127.0.0.1:" + server.address().port + "/?view=services");
  const choices = page.getByRole("group", { name: "Identity placement" });
  await choices.waitFor();
  for (const [runtime, database, expected] of [
    ["go", "mysql", "Embedded"],
    ["node","mysql","Embedded"],
    ["node","postgres","Embedded"],
    ["go","mongodb","Embedded"],
    ["go","oracle","Standalone"],
  ]) {
    await page.evaluate(({ runtime,database })=>{
      const draft=JSON.parse(localStorage.getItem("kimepop.design.1"));
      delete draft.iam;
      draft.runtime=runtime;
      if(runtime==="go")draft.database=database;
      else draft.nodeDatabase=database;
      localStorage.setItem("kimepop.design.1", JSON.stringify(draft));
    },{runtime,database});
    await page.reload();
    await choices.getByRole("button",{name:"External"}).press("ArrowRight");
    assert.equal(await choices.getByRole("button",{name:expected}).getAttribute("aria-pressed"),"true");
    assert.equal(await choices.getByRole("button",{name:"Embedded"}).isDisabled(),database==="oracle");
    if(database==="oracle")assert.match(await page.locator(".identity-mode").innerText(),/PostgreSQL, SQLite, MongoDB or MySQL/);
  }
});

test("schema ownership and relationship choices respect service boundaries", async (t) => {
  const server = await gui({ port: "0", chooseFolder: null });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto("http://127.0.0.1:" + server.address().port + "/?view=schema");
  await page.locator(".diagram article").first().waitFor();
  await page.evaluate(() => {
    const draft = JSON.parse(localStorage.getItem("kimepop.design.1"));
    draft.modules[2].service = "vendors";
    localStorage.setItem("kimepop.design.1", JSON.stringify(draft));
  });
  await page.reload();
  const button = (name) => page.getByRole("button", { name, exact: true });
  assert.match(await page.getByRole("article", { name: "supplier" }).innerText(), /vendors/);
  await button("Add relationship").click();
  await page.getByRole("button", { name: /^To module/ }).click();
  assert.deepEqual(await page.getByRole("option").allTextContents(), ["category", "product · This module"]);
  await page.keyboard.press("Escape");
  await page.getByLabel("Field name", { exact: true }).fill("category");
  await page.getByRole("dialog").getByRole("button", { name: "Add relationship" }).click();
  await button("Open product fields").click();
  await button("Edit module").click();
  await page.getByRole("button", { name: /^Placement/ }).click();
  await page.getByRole("option", { name: "Module in vendors", exact:true }).click();
  await button("Apply changes").click();
  assert.match(await page.locator("dialog [role=alert]").innerText(), /product.category/);
  await page.keyboard.press("Escape");
  await button("Discard changes").click();
  await button("Steps").click();
  assert.match(await page.locator("#preview").innerText(), /category:ref/);
});

test("the final workflow status cannot be removed under a published query", async (t) => {
  const host = await gui({ port: "0", chooseFolder: null });
  t.after(() => host.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  await page.goto("http://127.0.0.1:" + host.address().port + "/?view=fields");
  await page.locator("#preview code").first().waitFor();
  await page.evaluate(() => {
    const draft = JSON.parse(localStorage.getItem("kimepop.design.1"));
    const m = draft.modules[0];
    m.statuses = ["pending"];
    m.behavior = {
      customActions: {
        stages: {
          builtin: "workflow",
          method: "GET",
          target: "query",
          from: [],
          to: [],
          permission: "product:read",
          path: "stages",
        },
      },
    };
    localStorage.setItem("kimepop.design.1", JSON.stringify(draft));
  });
  await page.reload();
  const remove = page.getByRole("button", { name: "Remove status pending", exact: true });
  await remove.click();
  assert.equal(await remove.count(), 1);
  assert.match(await page.locator("#notice").innerText(), /business action/);
});

for (const runtime of ["node", ...(process.env.KIMEPOP_GUI_TEST_GO ? ["go"] : [])])
  test(
    runtime + " embedded IAM can export a sibling issuer without transferring account state",
    async (t) => {
      const dir = fs.mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "kp-export-"));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      const root = dir + "/inventory",
        go = runtime === "go";
      const run = (cwd, ...args) =>
        require("node:child_process").execFileSync(
          go ? process.env.KIMEPOP_GUI_TEST_GO : process.execPath,
          [...(go ? [] : [require.resolve("../../bin/cli")]), ...args],
          { cwd, stdio: "pipe" },
        );
      run(dir, "new", "inventory", "--db", go ? "sqlite" : "mongodb");
      run(root, "m", "product", "-f", "name:string!");
      run(root, "add-iam");
      const sentinel = require("node:crypto").randomUUID();
      fs.appendFileSync(root + "/.env", "\nPRIVATE_SENTINEL=" + sentinel + "\n");
      const server = await gui({ port: "0", chooseFolder: async () => root });
      t.after(() => server.close());
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 768, height: 900 }, colorScheme: "dark" });
      page.setDefaultTimeout(12000);
      const click = (name) => page.getByRole("button", { name, exact: true }).first().click();
      await page.goto("http://127.0.0.1:" + server.address().port + "/");
      await click("Project navigation");
      await page.getByRole("dialog", { name: "Project builder" })
        .getByRole("button", { name: "Open project", exact: true }).click();
      await click("Choose folder…");
      if (!(await page.getByRole("button", { name: "Console", exact: true }).count()))
        await click("Project navigation");
      await click("Console");
      await click("Service architecture");
      await page.getByRole("button", { name: "Manage roles", exact: true }).waitFor();
      assert.equal(await page.getByRole("button", { name: "Export standalone IAM", exact: true }).count(), 1);
      await page.getByRole("button",{name:/^IAM database/}).click();
      await page.getByRole("option",{name:go?"PostgreSQL":"SQLite",exact:true}).click();
      const exportIssuer = async () => {
        // The host builds a project before offering the ZIP. Keep the short
        // interaction timeout for controls and wait separately for this job.
        const start = performance.now();
        const [file] = await Promise.all([
          page.waitForEvent("download", { timeout: 65000 }),
          page.waitForResponse(r => new URL(r.url()).pathname === "/identity" &&
            r.request().method() === "POST", { timeout: 60000 }).then(response => {
              assert.equal(response.status(), 200, "the issuer build must complete");
              assert.equal(response.headers()["content-type"], "application/zip");
            }),
          click("Export standalone IAM"),
        ]);
        assert.equal(file.suggestedFilename(), "identity.zip");
        const archive = unzipSync(fs.readFileSync(await file.path()));
        t.diagnostic("Issuer ZIP received in " + Math.round(performance.now() - start) + " ms");
        return archive;
      };
      const zip = await exportIssuer();
      const config=JSON.parse(strFromU8(zip[go?"identity/kimepop.json":"identity/package.json"]));
      assert.equal(go ? config.database : config.kimepop.database,go?"postgres":"sqlite");
      if(!go)assert.equal(config.kimepop.iam,"local");
      const names = JSON.parse(strFromU8(zip["identity/.kimepop/consumer-permissions.json"]));
      assert.ok(names.includes("product:read"));
      assert.equal(
        Object.values(zip).some((bytes) => Buffer.from(bytes).includes(sentinel)),
        false,
      );
      assert.ok(fs.readFileSync(root + "/.env", "utf8").includes(sentinel));
      await page.keyboard.press("Escape");
      if (runtime === "node") {
        await page.getByRole("button", { name: /^IAM runtime/ }).click();
        await page.getByRole("option", { name: "Go", exact: true }).click();
        const issuer = await exportIssuer();
        assert.ok(issuer["identity/go.mod"]);
        assert.equal(JSON.parse(strFromU8(issuer["identity/kimepop.json"])).database,"sqlite");
        assert.ok(
          JSON.parse(strFromU8(issuer["identity/.kimepop/consumer-permissions.json"])).includes(
            "product:read",
          ),
        );
        assert.ok(!Object.values(issuer).some((b) => Buffer.from(b).includes(sentinel)));
        await page.keyboard.press("Escape");
      }
      assert.ok(await page.getByRole("button", { name: "Manage roles", exact: true }).isVisible());
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    },
  );

test("workspace CLI preview copies the complete build by default and keeps per-service steps available", async (t) => {
  const host = await gui({ port: "0", chooseFolder: null });
  t.after(() => host.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (s) => {
          window.copied = s;
        },
      },
    });
  });
  await page.goto("http://127.0.0.1:" + host.address().port + "/?view=schema");
  const preview = page.locator("#preview");
  await preview.locator("code").first().waitFor();
  for (const runtime of ["go", "node"]) {
    await page.evaluate((runtime) => {
      const draft = JSON.parse(localStorage.getItem("kimepop.design.1"));
      draft.runtime = runtime;
      draft.iam = "standalone";
      localStorage.setItem("kimepop.design.1", JSON.stringify(draft));
    }, runtime);
    await page.reload();
    await page.locator("#copy").click();
    const cmd =
      (runtime === "go" ? "kimepop-go" : "kimepop") +
      " build-design inventory-api.kimepop.json -o inventory-api.zip";
    assert.equal(await page.evaluate(() => window.copied), cmd);
    assert.equal(await preview.locator("code").textContent(), cmd);
    const build = preview.getByRole("button", { name: "Build ZIP" });
    const steps = preview.getByRole("button", { name: "Steps", exact: true });
    assert.equal((await build.boundingBox()).height, (await steps.boundingBox()).height);
    await build.press("ArrowRight");
    assert.equal(await steps.getAttribute("aria-pressed"), "true");
    assert.ok(await steps.evaluate((b) => document.activeElement === b));
    await page.locator("#copy").click();
    assert.match(await page.evaluate(() => window.copied), /cd identity\n.*add-iam/);
    await build.click();
    assert.equal(await preview.locator("code").textContent(), cmd);
    await page.setViewportSize({ width: 320, height: 700 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    const menu = preview.getByRole("button", { name: "CLI output · Build ZIP", exact: true });
    await menu.waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    assert.equal(await preview.getByRole("button").count(), 1);
    await menu.press("Enter");
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await preview.getByRole("button", { name: "CLI output · Steps" }).waitFor();
    await page.locator("#copy").click();
    assert.match(await page.evaluate(() => window.copied), /cd identity\n.*add-iam/);
    await page.evaluate(() => (document.documentElement.style.fontSize = ""));
    await page.setViewportSize({ width: 1280, height: 800 });
    await steps.waitFor();
    assert.equal(await steps.getAttribute("aria-pressed"), "true");
  }
});
test("Node designs can run IAM in a separate Go service and keep the choice through save and reopen", async (t) => {
  const host = await gui({ port: "0", chooseFolder: null });
  t.after(() => host.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
  page.setDefaultTimeout(4500);
  const click = (name) => page.getByRole("button", { name, exact: true }).first().click();
  const pick = async (name, value) => {
    await page.getByRole("button", { name: new RegExp("^" + name) }).click();
    await page.getByRole("option", { name: value, exact: true }).click();
  };
  await page.goto("http://127.0.0.1:" + host.address().port + "/?view=services");
  await click("Configure IAM");
  await page.getByRole("dialog").getByRole("button", { name: "Node.js", exact: true }).click();
  await pick("Identity and access management", "Standalone IAM service");
  await pick("IAM runtime", "Go");
  await click("Apply changes");
  await page.reload();
  const identity = page.locator(".service-row").filter({ hasText: "identity" });
  await identity.waitFor();
  assert.match(await identity.innerText(), /Go · PostgreSQL/);
  const waiting = page.waitForEvent("download");
  await click("Save design");
  const design = JSON.parse(require("node:fs").readFileSync(await (await waiting).path()));
  assert.equal(design.iamRuntime, "go");
  for (const [width, theme] of [
    [1440, "light"],
    [768, "dark"],
    [320, "dark"],
  ]) {
    await page.setViewportSize({ width, height: 960 });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.evaluate(
      (width) => (document.documentElement.style.fontSize = width === 320 ? "200%" : ""),
      width,
    );
    if (width === 768) {
      const owner = page.locator(".service-row").first();
      await owner.getByRole("button", { name: "3 modules in inventory-api", exact: true }).waitFor();
      assert.equal(await owner.locator("button").count(), 1, "one count should replace all module names");
    }
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: process.env.KP_EVIDENCE + "/mixed-" + width + ".png", fullPage: true });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.goto("http://127.0.0.1:" + host.address().port + "/?view=schema");
  await click("Steps");
  assert.match(await page.locator("#preview").innerText(), /kimepop-go new identity --db postgres/);
  const ready = page.waitForEvent("download", { timeout: 60000 });
  await click("Generate project");
  const zip = unzipSync(fs.readFileSync(await (await ready).path()));
  assert.ok(zip["inventory-api/services/identity/go.mod"]);
  assert.ok(zip["inventory-api/services/inventory-api/package.json"]);
  assert.ok(
    JSON.parse(strFromU8(zip["inventory-api/services/identity/.kimepop/consumer-permissions.json"])).includes(
      "product:read",
    ),
  );
  await page.keyboard.press("Escape");
  await click("Go");
  assert.equal(
    await page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")).iamRuntime),
    undefined,
  );
});
