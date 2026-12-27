const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { execFileSync, spawn } = require("node:child_process");
const { once } = require("node:events");
const { chromium } = require("playwright");
test("versioned rates survive a GUI policy change, rebuild and restart", { timeout: 360000 }, async (t) => {
  const host = await require("../../gui/server")({ port: "0", chooseFolder: null });
  t.after(() => host.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1120, height: 780 } });
  page.setDefaultTimeout(15000);
  const { field, moduleSpec, blank } = await import("../../gui/web/design.mjs");
  const design = {
    ...blank(),
    name: "rates",
    runtime: "go",
    database: "sqlite",
    modules: [
      {
        ...moduleSpec("invoice"),
        fields: [
          { ...field("amount", "decimal", true), arg: "12,2" },
          { ...field("declared", "decimal", true), arg: "12,2" },
          field("currency", "string", true),
          field("unit", "string", true),
          field("workers", "integer", true),
          field("total", "integer", true),
          field("note", "string"),
        ],
      },
    ],
  };
  const base = "http://127.0.0.1:" + host.address().port;
  const b = (name) => page.getByRole("button", { name, exact: typeof name === "string" });
  const f = (name) => page.getByLabel(name, { exact: true });
  const choose = async (trigger, name) => {
    await b(trigger).click();
    await page.getByRole("option", { name, exact: true }).click();
  };
  await page.goto(base + "/?view=schema");
  await b("Save design").waitFor();
  await page.locator("#upload").setInputFiles({
    name: "rates.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(design)),
  });
  await page.getByRole("dialog").getByRole("button", { name: "Open design", exact: true }).click();
  await page.waitForFunction(() => localStorage.getItem("kimepop.design.1")?.includes("invoice"));
  await page.goto(base + "/?view=formulas&module=invoice");
  await b("Add formula").click();
  await choose(/^Operation ·/, "Count share in basis points");
  await f("New field name").fill("share");
  await b("Save formula").click();
  await b("Add formula").click();
  await choose(/^Operation ·/, "Tiered charge");
  await f("New field name").fill("charge");
  await choose(/^Schedule source ·/, "Fictional");
  await choose(/^Currency code ·/, "USD");
  await choose(/^Billing unit ·/, "item");
  await f("Effective from in UTC").fill("2025-01-01");
  await f("Rate 1 in basis points").fill("750");
  await choose(/^Declared charge ·/, "declared");
  await f("Allowed difference").fill("-0.01");
  await b("Save formula").click();
  await page
    .getByRole("alert")
    .filter({ hasText: /difference/ })
    .waitFor();
  await f("Allowed difference").fill("0.01");
  await b("Add tier").click();
  await f("Minimum 2").fill("0.00");
  await f("Rate 2 in basis points").fill("500");
  await choose(/^Rounding ·/, "Half up");
  await b("Save formula").click();
  await page
    .getByRole("alert")
    .filter({ hasText: /increasing/ })
    .waitFor();
  await f("Minimum 2").fill("20");
  await f("Example amount").fill("19.99");
  await page.getByText("1.49925 → 1.50 USD", { exact: true }).waitFor();
  assert.match(await page.locator("dialog[open]").last().innerText(), /750 basis points/);
  await b("Save formula").click();
  await b("Edit formula charge").waitFor();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-rates-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const socket = require("node:net").createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  socket.close();
  const env = { HOME: os.homedir(), PATH: process.env.PATH, GOWORK: "off" };
  const request = async (method, id, body, code) => {
    const res = await fetch("http://127.0.0.1:" + port + "/api/v1/invoices" + id, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json();
    assert.equal(res.status, code, method + " " + JSON.stringify(json.error));
    if (code === 400) {
      assert.equal(json.error.code, "VALIDATION_ERROR");
      assert.deepEqual(json.error.details, [body.total === 0 || body.workers === 41 ? "share" : "charge"]);
    }
    return json.data;
  };
  let row;
  for (const version of [1, 2]) {
    if (version === 2) {
      await b("Edit formula charge").click();
      await f("Rate 1 in basis points").fill("1000");
      await b("Save formula").click();
    }
    await page.reload();
    await b("Edit formula charge").waitFor();
    const dest = path.join(dir, String(version));
    fs.mkdirSync(dest);
    const file = page.waitForEvent("download");
    await b("Save design").click();
    const input = path.join(dest, "rates.json");
    await (await file).saveAs(input);
    const values = JSON.parse(fs.readFileSync(input));
    const formula = values.modules[0].behavior.computed.charge;
    assert.equal(formula.version, version);
    assert.equal(formula.rate.origin, "fictional");
    assert.doesNotMatch(JSON.stringify(formula), /19.99/);
    assert.equal(formula.rate.tolerance, "0.01");
    assert.equal(formula.args[3], "declared");
    assert.equal(formula.rate.bands[0].bps, version === 1 ? 750 : 1000);
    if (process.env.KP_EVIDENCE)
      fs.copyFileSync(input, path.join(process.env.KP_EVIDENCE, "rates-" + version + ".json"));
    const run = (cwd, cmd, ...args) =>
      execFileSync(cmd, args, {
        cwd,
        env: {
          ...env,
          ...(cmd === process.env.KIMEPOP_GO ? { KIMEPOP_NODE_CLI: process.env.KIMEPOP_NODE_CLI } : {}),
        },
        stdio: "pipe",
        timeout: 120000,
      });
    run(dest, process.env.KIMEPOP_GO, "build-design", input, "-o", "app.zip");
    run(dest, "unzip", "-q", "app.zip");
    const root = path.join(dest, "rates");
    run(root, "go", "build", "-o", "app", ".");
    const child = spawn("./app", [], {
      cwd: root,
      stdio: "ignore",
      env: {
        ...env,
        DB_DRIVER: "sqlite",
        DATABASE_URL: path.join(dir, "fees.db"),
        HOST: "127.0.0.1",
        PORT: String(port),
        AUTH_MODE: "dev",
        APP_ENV: "development",
      },
    });
    try {
      for (let i = 0; i < 150; i++) {
        assert.equal(child.exitCode, null);
        try {
          if ((await fetch("http://127.0.0.1:" + port + "/health")).ok) break;
        } catch {}
        await new Promise((r) => setTimeout(r, 80));
      }
      const payload = {
        amount: "19.99",
        declared: version === 1 ? "1.51" : "1.99",
        currency: "USD",
        unit: "item",
        workers: 17,
        total: 40,
      };
      const created = await request("POST", "", payload, 201);
      assert.equal(created.charge, version === 1 ? "1.50" : "2.00");
      assert.equal(created.share, "4250.00");
      if (version === 1) {
        row = created.invoiceId;
        assert.ok(row);
        assert.equal(
          (await request("POST", "", { ...payload, amount: "20.00", declared: "1.00" }, 201)).charge,
          "1.00",
        );
        for (const extra of [
          { declared: "1.52" },
          { declared: "1.48" },
          { currency: "EUR" },
          { unit: "kg" },
          { workers: 41 },
          { total: 0 },
          { amount: "-1.00" },
        ])
          await request("POST", "", { ...payload, ...extra }, 400);
        assert.equal((await request("GET", "", undefined, 200)).length, 2);
      } else {
        assert.equal((await request("GET", "/" + row, undefined, 200)).charge, "1.50");
        assert.equal((await request("PATCH", "/" + row, { note: "reviewed" }, 200)).charge, "1.50");
      }
      console.log("Rate", version, "new", created.charge, "count share", created.share);
    } finally {
      if (child.exitCode === null) {
        const closed = once(child, "exit");
        child.kill();
        await closed;
      }
    }
    run(root, "go", "mod", "verify");
    run(root, "go", "vet", "./...");
    run(root, "go", "test", "-race", "-count=1", "./...");
  }
});
