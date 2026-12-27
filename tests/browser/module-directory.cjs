const { test } = require("node:test");
const assert = require("node:assert/strict");
const { fixture } = require("../../scripts/benchmark-generation.cjs");
const { chromium } = require("playwright");
const host = require("../../gui/server");

// Detect repeated full module scans rather than asserting elapsed time.
// The shared indexed owner lookup must not turn 5,000 links into millions of reads.
function track(modules) {
  let reads = 0;
  return {
    modules: new Proxy(modules, {
      get(list, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) reads++;
        return Reflect.get(list, key, receiver);
      },
    }),
    count: () => reads,
  };
}
for (const runtime of ["go", "node"])
  test(runtime + " planning and upload resolve names in a bounded number of module passes", async (t) => {
    const api = await import("../../gui/web/design.mjs");
    const draft = fixture("enterprise", runtime);
    const items = track(draft.modules);
    const d = { ...draft, modules: items.modules };
    const result = api.plan(d);
    assert.equal(result.modules.length, 1000);
    assert.equal(result.modules[0].name, "record0");
    assert.ok(
      items.count() <= 20000,
      "Expected at most 20 passes over the design, saw " + items.count() + " module reads",
    );
    const upload = track(draft.modules);
    api.checkDesignModules({ ...draft, modules: upload.modules });
    assert.ok(upload.count() <= 4000, "Upload validation must avoid per-module list scans");
    t.diagnostic(
      "Module array reads for " + runtime + " · plan " + items.count() + " · import " + upload.count(),
    );
  });
test("all managed fields resolve their own mixed service profiles without rescanning unrelated profiles", async (t) => {
  const { plan } = await import("../../gui/web/design.mjs");
  const d = fixture("enterprise", "go");
  let reads = 0;
  d.serviceProfiles = Array.from({ length: 99 }, (_, i) => ({
    get name() {
      reads++;
      return "domain-" + (i + 1);
    },
    runtime: i % 2 ? "go" : "node",
    database: "postgres",
  }));
  for (const m of d.modules) m.fields[98].type = "file";
  const compiled = plan(d);
  assert.equal(compiled.modules.length, 1000);
  for (const [i, m] of compiled.modules.entries()) assert.equal(m.files, Math.floor(i / 10) % 2 === 0);
  assert.ok(
    reads < d.serviceProfiles.length * 20,
    "Expected per-service resolution. Observed " + reads + " profile reads.",
  );
  t.diagnostic("Profile name reads for 99 mixed service profiles · " + reads);
});
test("bulk names preserve driver rules, case, duplicate scopes, child ownership and current draft references", async () => {
  const { blank, moduleSpec, checkModule, checkDesignModules, plan, field } =
    await import("../../gui/web/design.mjs");
  const { architectureFor } = await import("../../gui/web/project-model.mjs");
  const mod = (name, service, ref) => ({
    ...moduleSpec(name),
    ...(service && { service }),
    fields: [ref ? { ...field("parentId", "ref"), arg: ref } : field("label", "string")],
  });
  const d = { ...blank(), name: "catalog", runtime: "node", modules: [mod("item"), mod("ITEM", "billing")] };
  assert.throws(() => checkDesignModules(d), /already in use/);
  d.architecture = architectureFor(d);
  assert.doesNotThrow(() => checkDesignModules(d));
  assert.equal(plan(d).modules.length, 2);
  d.modules.push(mod("item", "billing"));
  assert.throws(() => checkDesignModules(d), /already in use/);
  d.modules.pop();
  delete d.architecture;
  d.modules = [mod("bill/line", "billing"), mod("bill", "billing"), mod("customer")];
  assert.deepEqual(
    plan(d).modules.map((m) => m.name),
    ["bill", "bill/line", "customer"],
  );
  d.modules[1] = mod("bill");
  assert.throws(() => checkDesignModules(d), /same service/);
  assert.throws(() => plan(d), /same service/);
  d.modules[0].name = "vendor";
  assert.doesNotThrow(() => checkDesignModules(d));
  d.serviceProfiles = [{ name: "billing", runtime: "go", database: "postgres" }];
  assert.throws(() => checkDesignModules(d), /reserved by Go/);
  d.modules[0].name = "sale";
  d.modules[0].plural = "sale";
  assert.throws(() => checkDesignModules(d), /singular|different/i);
  delete d.modules[0].plural;
  d.modules[0] = mod("sale", "billing", "customer");
  assert.throws(() => plan(d), /same service/);
  d.modules[2].service = "billing";
  assert.deepEqual(
    plan(d).modules.map((m) => m.name),
    ["customer", "sale", "bill"],
  );
  assert.throws(() => checkModule(d, mod("sale", "billing")), /already in use/);
  d.modules[2] = mod("customer", "billing", "sale");
  assert.throws(() => plan(d), /Circular reference/);
  d.modules = [mod("entry"), mod("owner/buyer", "billing"), mod("owner", "billing")];
  delete d.serviceProfiles;
  d.modules[0].fields = [{ ...field("buyerId", "objectId"), arg: "buyer" }];
  assert.doesNotThrow(() => plan(d));
  d.modules[0].service = "billing";
  assert.throws(() => plan(d), /Use ref for a Kimepop module/);
});
test("an invalid import never replaces a good draft and a valid unfinished design still opens", async (t) => {
  const { blank, moduleSpec, field } = await import("../../gui/web/design.mjs");
  const server = await host({ port: "0", chooseFolder: null });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  await page.goto("http://127.0.0.1:" + server.address().port + "/");
  await page.locator("#editor h1").first().waitFor();
  const read = () =>
    page.evaluate(() => [location.href, localStorage.getItem("kimepop.design.1"), document.title]);
  const before = await read();
  const submit = async (d) => {
    const ready = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Open design", exact: true }).first().click();
    await (
      await ready
    ).setFiles({
      name: "proposal.kimepop.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(d)),
    });
    const dialog = page.getByRole("dialog").last();
    await dialog.waitFor();
    return dialog;
  };
  for (const runtime of ["go", "node"]) {
    const base = { ...blank(), runtime, name: "billing" };
    for (const [modules, expected] of [
      [[moduleSpec("entry"), moduleSpec("ENTRY")], /already in use/],
      [[moduleSpec("entry"), { ...moduleSpec("entry/line"), service: "sales" }], /same service/],
      [[moduleSpec("item"), { ...moduleSpec("thing"), plural: "items" }], /both use/],
    ]) {
      const dialog = await submit({ ...base, modules });
      assert.match(await dialog.innerText(), expected);
      assert.equal(await dialog.getByRole("button", { name: "Open design" }).count(), 0);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.deepEqual(await read(), before);
    }
  }
  const valid = {
    ...blank(),
    name: "in-progress",
    modules: [{ ...moduleSpec("entry"), fields: [field("", "string")] }],
  };
  const dialog = await submit(valid);
  await dialog.getByRole("button", { name: "Open design", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(JSON.parse((await read())[1]).modules[0].fields[0].name, "");
  assert.deepEqual(errors, []);
});
