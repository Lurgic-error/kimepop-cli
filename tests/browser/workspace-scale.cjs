const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const workspace = require("../../gui/service-workspace");
const host = require("../../gui/server");
async function fixture(runtime, count) {
  const { starter, moduleSpec, field } = await import("../../gui/web/design.mjs");
  const d = {
    ...starter(),
    name: "catalog",
    runtime,
    iam: "standalone",
    database: "sqlite",
    nodeDatabase: "sqlite",
  };
  d.modules = Array.from({ length: 122 }, (_, i) => ({
    ...moduleSpec("item" + i),
    fields: [field("label")],
    ...(i % count ? { service: "domain-" + (i % count) } : {}),
  }));
  d.serviceProfiles = Array.from({ length: count - 1 }, (_, i) => ({
    name: "domain-" + (i + 1),
    runtime,
    database: "sqlite",
  }));
  return d;
}
test("large designs round-trip with all owners, service profiles and a separate issuer", async () => {
  const { readDesign, plan, servicePlans } = await import("../../gui/web/design.mjs");
  for (const runtime of ["node", "go"])
    for (const count of [11, 37, 48]) {
      const d = await fixture(runtime, count);
      const reloaded = readDesign(JSON.stringify(d));
      assert.deepEqual(reloaded, d);
      const services = servicePlans(plan(reloaded));
      assert.equal(services.length, count + 1);
      assert.equal(services.at(-1).name, "identity");
      assert.deepEqual(
        services.flatMap((s) => s.modules.map((m) => m.name)).sort(),
        d.modules.map((m) => m.name).sort(),
      );
      d.serviceProfiles.at(-1).name = "unowned";
      assert.throws(() => readDesign(JSON.stringify(d)));
    }
});
test("existing workspace authorizes the right member after 37 services and rejects duplicate ports", (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "kp-scale-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const services = Array.from({ length: 48 }, (_, i) => ({
    name: "domain-" + i,
    database: "sqlite",
    port: 3100 + i,
    runtime: "go",
    identity: i === 37,
    owns: [],
  }));
  const name = "domain-47",
    dir = path.join(parent, "services", name);
  fs.mkdirSync(dir, { recursive: true });
  const write = () =>
    fs.writeFileSync(path.join(parent, "services.json"), JSON.stringify({ services }) + " ".repeat(300000));
  const read = () =>
    workspace.membership(dir, { name, runtime: "go", database: "sqlite", modules: [] }, true);
  write();
  assert.deepEqual(read(), { owner: "domain-37" });
  services[47].port = 3100;
  write();
  assert.deepEqual(read(), { invalid: true });
});
test("large generation payload reaches service validation without bypassing its guards", async (t) => {
  const app = await host({ port: "0", chooseFolder: null });
  t.after(() => app.close());
  const origin = "http://127.0.0.1:" + app.address().port;
  const input = await fixture("go", 48);
  input.modules = input.modules.map((m) => ({ ...m, fields: "label:string", statuses: "" }));
  // A nonexistent profile must stop the request before a CLI can run.
  input.serviceProfiles.at(-1).name = "unowned";
  const res = await fetch(origin + "/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify(input) + " ".repeat(300000),
  });
  assert.equal(res.status, 422);
  assert.match(await res.text(), /service/i);
});
test("a large browser draft keeps both schema and full-page creation available after reload", async (t) => {
  const app = await host({ port: "0", chooseFolder: null });
  t.after(() => app.close());
  const { browserType } = require("./fixture-engine.cjs");
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(10000);
  const origin = "http://127.0.0.1:" + app.address().port;
  await page.goto(origin);
  await page.locator("#editor h1").waitFor();
  const imported = JSON.stringify(await fixture("node", 48)) + " ".repeat(1 << 20);
  await page.locator("#upload").setInputFiles({
    name: "scale.kimepop.json",
    mimeType: "application/json",
    buffer: Buffer.from(imported),
  });
  await page.getByRole("dialog").getByRole("button", { name: "Open design", exact: true }).click();
  await page.goto(origin + "/?view=schema");
  const add = page.locator(".diagram-tools").getByRole("button", { name: "Add module", exact: true });
  await add.waitFor();
  assert.ok(await add.isEnabled());
  await add.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Module name", { exact: true }).fill("shipment");
  await dialog.getByRole("button", { name: "Create module", exact: true }).click();
  await page.waitForFunction(
    () => JSON.parse(localStorage.getItem("kimepop.design.1")).modules.length === 123,
  );
  await page.goto(origin + "/?view=create-service");
  const editor = page.locator("#editor");
  await editor.getByLabel("Service name", { exact: true }).fill("transport");
  await editor.getByLabel("First module", { exact: true }).fill("consignment");
  for (const name of ["Continue", "Review service", "Create service"])
    await editor.getByRole("button", { name, exact: true }).click();
  await page.waitForFunction(
    () => JSON.parse(localStorage.getItem("kimepop.design.1")).modules.length === 124,
  );
  await page.reload();
  await page.locator("#editor h1").waitFor();
  const d = await page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
  assert.equal(d.modules.find((m) => m.name === "consignment").service, "transport");
  assert.ok(d.modules.some((m) => m.name === "shipment"));
  const saved = page.waitForEvent("download");
  await page.locator("#top").getByRole("button", { name: "Save design", exact: true }).click();
  const raw = fs.readFileSync(await (await saved).path(), "utf8");
  assert.deepEqual(JSON.parse(raw), d);
  const { readDesign, plan } = await import("../../gui/web/design.mjs");
  assert.equal(plan(readDesign(raw)).modules.length, 124);
});
test("source snapshots handle many small files and reject links and oversized individual files", (t) => {
  const { sourceFiles } = require("../../gui/project");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-snapshot-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (let i = 0; i < 8112; i++) fs.writeFileSync(path.join(root, "f" + i), "");
  assert.equal(sourceFiles(root).size, 8112);
  const risk = path.join(root, "extra");
  fs.symlinkSync("f0", risk);
  assert.throws(() => sourceFiles(root), /symbolic links/);
  fs.unlinkSync(risk);
  fs.writeFileSync(risk, "");
  fs.truncateSync(risk, (16 << 20) + 1);
  assert.throws(() => sourceFiles(root), /large data files/);
});
test("an existing workspace can stage, apply, reopen and visit service 39 without changing unrelated owners", async (t) => {
  const { root, origin, read, review, apply, pick, request } = await require("../workspace-fixture.cjs")(
    t,
    "node",
  );
  const manifest = path.join(root, "services.json");
  const { services } = JSON.parse(fs.readFileSync(manifest));
  // Existing empty generated members only need their published metadata to open.
  for (let i = 2; i < 38; i++) {
    const name = "domain-" + i,
      dir = path.join(root, "services", name);
    fs.mkdirSync(path.join(dir, ".kimepop"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".kimepop", "state.json"), "{}");
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name, kimepop: { database: "sqlite" } }),
    );
    services.push({ name, runtime: "node", database: "sqlite", port: 3100 + i, identity: false, owns: [] });
  }
  fs.writeFileSync(manifest, JSON.stringify({ services }));
  const before = await read();
  assert.equal(before.services.length, 38);
  const input = {
    operation: "service",
    name: "shipping",
    module: "shipment",
    runtime: "node",
    database: "sqlite",
    port: 3138,
  };
  await review(before, { ...input, port: 3137 }, 422);
  const preview = await review(before, input);
  assert.equal(preview.services.length, 39);
  const saved = await apply(preview);
  assert.equal(saved.state, "saved");
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(root, saved.backup, "services.json"))).services,
    services,
  );
  const id = await pick();
  const fresh = await request("/project", {}, 200, id);
  assert.deepEqual(fresh.services.slice(0, -1), services);
  assert.deepEqual(fresh.services.at(-1).owns, ["shipment"]);
  const { session } = await request("/service", { revision: fresh.revision, name: "shipping" }, 200, id);
  assert.equal((await request("/project", {}, 200, session)).design.name, "shipping");
  const { browserType } = require("./fixture-engine.cjs");
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 768, height: 900 }, reducedMotion: "reduce" });
  await page.goto(origin + "/#project=" + id);
  const add = page.locator("#heading").getByRole("button", { name: "Create service" });
  await add.waitFor();
  assert.equal(await add.isEnabled(), true);
  await add.press("Enter");
  await page.getByLabel("Service name", { exact: true }).waitFor();
});
test("ZIP and source budgets scale with bytes including metadata instead of backend file counts", () => {
  const sourceBudget = require("../../gui/source-budget");
  const archive = sourceBudget();
  for (let i = 0; i < 65536; i++) archive(1, "item" + i);
  assert.throws(() => archive((16 << 20) + 1, "large"), /16 MiB/);
  const source = sourceBudget();
  for (let i = 0; i < 15; i++) source(16 << 20, "small");
  assert.throws(() => source(16 << 20, "overflow"), /256 MiB/);
});
test("the CLI design reader accepts JSON beyond 1 MiB and rejects oversized UTF-8", async (t) => {
  const { readDesign, designBytes } = await import("../../gui/web/design.mjs");
  const draft = await fixture("go", 48);
  const src = JSON.stringify(draft) + " ".repeat((1 << 20) + 100);
  assert.equal(readDesign(src).modules.length, 122);
  assert.throws(() => readDesign(JSON.stringify({ ...draft, notes: "é".repeat(designBytes / 2) })), /16 MiB/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-large-design-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, "draft.json"),
    output = path.join(dir, "existing.zip");
  fs.writeFileSync(input, src);
  fs.writeFileSync(output, "unchanged");
  await assert.rejects(host.workspace(input, { output }), /already exists/);
  assert.equal(fs.readFileSync(output, "utf8"), "unchanged");
});

test("module and service search labels fit at 320px with doubled text and clear remains reachable", async (t) => {
  const app = await host({ port: "0", chooseFolder: null });
  t.after(() => app.close());
  const { browserType } = require("./fixture-engine.cjs");
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 740 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(7000);
  const base = "http://127.0.0.1:" + app.address().port;
  const clipped = [];
  for (const [view, subject] of [
    ["modules", "modules"],
    ["service-list", "services"],
  ]) {
    await page.goto(base + "/?view=" + view);
    const field = page.getByLabel("Search " + subject, { exact: true });
    await field.waitFor();
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    const sizes = await field.evaluate(async (el) => {
      await document.fonts.ready;
      const style = getComputedStyle(el),
        placeholder = getComputedStyle(el, "::placeholder");
      const label = document.createElement("span");
      label.style.cssText = "position:fixed;white-space:pre;width:max-content;visibility:hidden";
      for (const prop of [
        "fontFamily",
        "fontSize",
        "fontWeight",
        "fontStyle",
        "letterSpacing",
        "wordSpacing",
      ])
        label.style[prop] = placeholder[prop];
      label.textContent = el.placeholder;
      document.body.append(label);
      const width = label.getBoundingClientRect().width;
      label.remove();
      return {
        placeholder: el.placeholder,
        width,
        available: el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      };
    });
    if (sizes.width > sizes.available) clipped.push(sizes);
    await field.fill("missing");
    const clear = page.locator(".wb-filter").getByRole("button", { name: "Clear search" });
    await clear.click();
    assert.equal(await field.inputValue(), "");
    assert.ok(await field.evaluate((el) => el === document.activeElement));
  }
  assert.deepEqual(clipped, []);
});
