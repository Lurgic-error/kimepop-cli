// Real generated sources and reviewed plans. No process or database is launched
// for a generated service. The local GUI listener uses an ephemeral port.
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

test(
  "122 generated Go modules remain searchable across bounded comparison pages",
  {
    skip: process.env.KP_OPERATIONS_LIVE !== "1" || !process.env.KIMEPOP_GO,
    timeout: 390000,
  },
  async (t) => {
    const browser = await browserType.launch();
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-preview-scale-")));
    const root = path.join(dir, "purchasing");
    const original = process.env;
    const evidence = original.KP_EVIDENCE;
    const axe = original.KP_AXE;
    process.env = {
      ...require("../../gui/operation-runtime").toolEnvironment(original),
      KIMEPOP_GO: original.KIMEPOP_GO,
      KIMEPOP_GUI_HOME: path.join(dir, "private"),
      GOPROXY: "off",
    };
    let server;
    t.after(async () => {
      await browser.close();
      if (server) await new Promise((resolve) => server.close(resolve));
      process.env = original;
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const cwd = path.join(root, "services");
    fs.mkdirSync(cwd, { recursive: true });
    const services = ["purchasing", "shipping"].map((name, i) => ({
      name,
      runtime: "go",
      database: "sqlite",
      port: 3300 + i,
      identity: false,
      owns: Array.from({ length: 61 }, (_, n) => "record" + String(n + i * 61).padStart(3, "0")),
    }));
    for (const { name, owns, database } of services) {
      const modules = owns.map((name) => ({
        name,
        fields: "label:string!,code:string",
        domain: "",
        statuses: "",
      }));
      execFileSync(process.env.KIMEPOP_GO, ["build-service"], {
        cwd,
        stdio: "pipe",
        timeout: 120000,
        input: JSON.stringify({ name, runtime: "go", database, enterprise: false, modules }),
      });
      for (const module of owns) {
        const file = path.join(cwd, name, "internal/modules", module, module + ".spec.json");
        const definition = JSON.parse(fs.readFileSync(file));
        definition.fields.remarks = { type: "string" };
        fs.writeFileSync(file, JSON.stringify(definition, null, 2) + "\n");
      }
    }
    fs.writeFileSync(path.join(root, "services.json"), JSON.stringify({ services }));
    function snapshot() {
      const hash = createHash("sha256");
      for (const rel of fs.readdirSync(root, { recursive: true }).sort()) {
        const file = path.join(root, rel);
        const info = fs.lstatSync(file);
        hash.update(rel).update(String(info.mode));
        if (info.isFile()) hash.update(fs.readFileSync(file));
      }
      return hash.digest("hex");
    }
    const before = snapshot();
    server = await gui({ port: 0, chooseFolder: async () => root });
    const origin = "http://127.0.0.1:" + server.address().port;
    const page = await browser.newPage({ viewport: { width: 1440, height: 860 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(30000);
    if (axe) await page.addInitScript({ path: axe });
    const writes = [];
    page.on("request", (req) => {
      if (req.url() === origin + "/apply") writes.push(true);
    });
    const choice = await page.request.post(origin + "/choose", {
      data: {},
      headers: { origin },
      timeout: 90000,
    });
    assert.equal(choice.status(), 200);
    const { session } = await choice.json();
    const by = (role, name, parent = page) => parent.getByRole(role, { name, exact: true }).first();
    const button = (name) => by("button", name);
    await page.goto(origin + "/?view=workspace&task=operations#project=" + session, { timeout: 90000 });
    await button("Select visible").click();
    await button("Task · Validate").click();
    await by("option", "Generate source").click();
    const pending = page.waitForResponse((r) => r.url() === origin + "/review", { timeout: 180000 });
    await button("Preview source changes").click();
    const response = await pending;
    assert.equal(response.status(), 200);
    const plan = await response.json();
    const rows = plan.files.filter((f) => f.path.endsWith("/module_gen.go"));
    assert.equal(rows.length, 122);
    assert.ok(rows.every((row) => row.diff.includes("remarks")));
    assert.ok(plan.files.every((file) => file.preview));
    assert.equal(plan.files.length, new Set(plan.files.map((file) => file.path)).size);
    const review = by("dialog", "Review generated source");
    await review.waitFor();
    const list = review.locator(".ws-source-review .ws-steps");
    const read = async () =>
      list
        .locator(":scope > *")
        .evaluateAll((items) => items.map((el) => el.querySelector(".ws-file-heading small")?.textContent));
    const seen = [];
    for (;;) {
      const pageFiles = await read();
      assert.ok(pageFiles.length > 0 && pageFiles.length <= 24);
      seen.push(...pageFiles);
      const next = by("button", "Next file page", review);
      if (await next.isDisabled()) break;
      await next.press("Enter");
    }
    assert.deepEqual(
      seen,
      plan.files.map((f) => f.path),
    );
    t.diagnostic(
      "Every one of " +
        seen.length +
        " changed paths reviewed across " +
        Math.ceil(seen.length / 24) +
        " pages.",
    );
    const controls = review.getByRole("button", { name: /^Apply \d+ files$/ });
    const filter = by("searchbox", "Find a changed file", review);
    await filter.fill("record121/module_gen.go");
    assert.deepEqual(await read(), ["services/shipping/internal/modules/record121/module_gen.go"]);
    assert.ok(await controls.isDisabled());
    await list.locator("summary").press("Enter");
    assert.match(await list.locator("pre").textContent(), /remarks/);
    if (evidence) await page.screenshot({ path: path.join(evidence, "generated-122.png") });
    if (axe) {
      const scan = await review.evaluate(async (dialog) =>
        (
          await window.axe.run(dialog, {
            runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          })
        ).violations.map((v) => v.id),
      );
      assert.deepEqual(scan, []);
    }
    await filter.fill("");
    assert.ok(await controls.isEnabled());
    assert.deepEqual(await read(), seen.slice(0, 24));
    await by("button", "Cancel", review).click();
    assert.deepEqual(writes, []);
    assert.equal(snapshot(), before);
  },
);
