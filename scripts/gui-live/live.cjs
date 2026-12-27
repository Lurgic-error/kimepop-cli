const { db, sql, port } = require("./env.cjs"),
  ready = require("./ready.cjs"),
  fs = require("fs"),
  cp = require("child_process"),
  path = require("path"),
  { chromium } = require("playwright");
const { R, E, KIMEPOP_GO } = process.env,
  [runtime, engine] = process.argv.slice(2),
  go = runtime === "go",
  name = "kp" + Date.now().toString(36) + runtime + engine,
  tag = runtime + "-" + engine;
if (!["go", "node"].includes(runtime) || !["mysql", "postgres", "mongodb"].includes(engine))
  throw Error("Use scripts/verify-gui-live.sh");
const dir = path.join(__dirname, name),
  root = dir + "/catalog",
  ev = E + "/" + tag;
const checks = [];
let api,
  server,
  browser,
  page,
  stage = "init",
  origin,
  category,
  supplierId,
  id;
const check = (ok, test, observed) => {
  checks.push({ stage, test, ok, observed });
  if (!ok) throw Error(test + " " + JSON.stringify(observed));
};
function exec(cwd, cmd, ...args) {
  const r = cp.spawnSync(cmd, args, { cwd, encoding: "utf8", timeout: 120000 });
  if (r.status !== 0) throw Error(cmd + " " + args[0] + " " + "failed");
  return r.stdout;
}
const cli = (...a) =>
  go ? exec(root, KIMEPOP_GO, ...a) : exec(root, process.execPath, R + "/bin/cli.js", ...a);
const click = (n) => page.getByRole("button", { name: n, exact: true }).first().click(),
  fill = (n, v) => page.getByLabel(n, { exact: true }).fill(String(v));
const shot = (s) => page.screenshot({ path: ev + "-" + s + ".png" });
// A migration command has a 125s execution budget. Wait for its actual
// outcome, even if the browser is slow to receive it. Never repeat a write.
async function waitForMigration(expected) {
  const dialog = page.locator("dialog[open]");
  const success = typeof expected === "string"
    ? dialog.getByRole("button", { name: expected, exact: true })
    : dialog.getByText(expected);
  const failure = dialog.getByText(/^(Checks failed|Outcome unknown|Review required|Read-only review\.)/);
  await success.or(failure).first().waitFor({ timeout: 130000 });
  if (!(await success.isVisible())) throw Error("The migration did not return a confirmed result.");
}
const json = async (url, data, method = data ? "POST" : "GET") => {
  const r = await fetch(origin + "/api/v1/" + url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: data ? JSON.stringify(data) : undefined,
  });
  return [r.status, await r.json()];
};
const item = (sku, patch) => ({ sku, name: "Bolt", category, lines: [{ qty: 2 }], ...patch });
async function start() {
  if (go) exec(root, "go", "build", "-o", dir + "/api", ".");
  const p = go ? await port() : 0;
  api = cp.spawn(
    go ? dir + "/api" : process.execPath,
    go
      ? []
      : [
          "-e",
          `(async()=>{
            const db=require('./src/db');
            await db.connectDatabase();
            const app=require('./src/app').createApp();
            if(db.mongoose?.connection?.readyState===1)
              await Promise.all(Object.values(db.mongoose.models).map(m=>m.init()));
            const service=app.listen(0,'127.0.0.1',()=>process.send({port:service.address().port}));
          })()`,
        ],
    { cwd: root, env: { ...process.env, HOST:"127.0.0.1", PORT: String(p) },
      stdio: go ? "ignore" : ["ignore", "ignore", "ignore", "ipc"] },
  );
  origin = await ready(api, p);
}
async function stop() {
  if (api && api.exitCode === null && api.signalCode === null) {
    const exited = new Promise((ok) => api.once("exit", ok));
    api.kill();
    await exited;
  }
}
async function physical() {
  let records;
  if (engine === "mongodb") {
    const client = await require("mongoose").createConnection(process.env.MONGO_URI).asPromise();
    try {
      records = await client.db
        .collection(go ? "kp_documents" : "products")
        .find()
        .toArray();
      if (go) records = records.filter((r) => r.data).map((r) => JSON.parse(r.data.payload));
    } finally {
      await client.close();
    }
  } else {
    const query =
      go && engine === "postgres"
        ? "select data from kp_records where module='product'"
        : "select payload from kp_documents" + (go ? "" : " where collection='product'");
    records = sql(engine, name, query)
      .split("\n")
      .filter(Boolean)
      .map((x) => JSON.parse(x));
    if (go && engine === "mysql") records = records.map((x) => JSON.parse(x.Payload));
  }
  return records.filter((r) => r.productId && r.sku);
}
async function requests(existing) {
  stage = existing ? "existing" : "new";
  console.log(stage);
  const max = existing ? 10 : 20,
    sku = existing ? "FRESH" : "ABC";
  for (const [label, patch, code] of [
    ["short", { sku: existing ? "tiny" : "xy" }, 400],
    ["long", { sku: "abcdefghijk" }, 400],
    ["min", { stock: -1 }, 400],
    ["max", { stock: max + 1 }, 400],
    ["nested min", { lines: [{ qty: 0 }] }, 400],
    ["nested max", { lines: [{ qty: 10 }] }, 400],
    ["required", { category: undefined }, 400],
    ["bad ref", { category: "MISSING" }, 422],
  ]) {
    const [status] = await json("products", item(sku, patch));
    check(status === code, label, status);
  }
  const [status, res] = await json("products", item(sku, existing ? { storageZone: "west" } : {})),
    product = res.data;
  check(status === 201 && product.stock === (existing ? 2 : 0) && product.enabled === false, "defaults", [
    status,
    product?.stock,
    product?.enabled,
  ]);
  if (!existing) id = product.productId;
  check((await json("products", item(sku)))[0] === 409, "duplicate");
  const path = "products/" + product.productId;
  check((await json(path, { sku: "OTHER" }, "PATCH"))[0] === 400, "create only");
  const [ok] = await json(path, { stock: max }, "PATCH");
  check(ok === 200, "inclusive bound", ok);
  for (let i = 0; i < (existing ? 20 : 1); i++) {
    const values = await Promise.all(
      [0, 1].map(() => json("products", item((existing ? "EXIST" : "FIRST") + i))),
    );
    const statuses = values.map((v) => v[0]).sort();
    check(String(statuses) === "201,409", "concurrent duplicate " + i, statuses);
  }
  const zone = existing ? "east" : "west";
  const supplier = { name: "Bolt", zone };
  const race = await Promise.all([json("suppliers", supplier), json("suppliers", supplier)]);
  const statuses = race.map(([status]) => status).sort();
  check(String(statuses) === "201,409", "concurrent composite key", statuses);
  const [created, second] = await json("suppliers", { ...supplier, zone: zone + "2" });
  check(created === 201, "distinct composite key", created);
  if (!existing) supplierId = second.data.supplierId;
  const [conflict] = await json("suppliers/" + second.data.supplierId, { zone }, "PATCH");
  check(conflict === 409, "composite key on update", conflict);
  const records = await physical();
  check(records.length === (existing ? 23 : 2), "physical count", records.length);
  const original = records.find((r) => r.productId === id);
  check(original.sku === (existing ? "FIXED" : "ABC") && original.stock === max, "record verified");
  check(
    original.lines?.[0]?.qty === 2 && String(original.category) === category,
    "diagram array and link stored",
  );
  if (existing)
    check(
      records.find((r) => r.productId === product.productId)?.storageZone === "west" &&
        original.storageZone == null,
      "diagram field persisted without rewriting historical values",
    );
}
(async () => {
  Object.assign(process.env, db(runtime, engine, name, true));
  fs.mkdirSync(dir);
  const { field: f, moduleSpec: m, blank } = await import(R + "/gui/web/design.mjs");
  const option = (name, type, options, required = false) => ({ ...f(name, type, required), options });
  const product = m("product"),
    cat = m("category"),
    sup = m("supplier");
  cat.fields = [f("name", "string", true)];
  sup.fields = [f("name", "string", true), f("zone", "string", true), f("label", "string")];
  sup.behavior = { indexes: [{ fields: { name: 1, zone: -1 }, options: { unique: true } }] };
  product.fields = [
    option("name", "string", { index: true }, true),
    option("sku", "string", { minLength: 3, maxLength: 10, updatable: false, unique: true }, true),
    option("stock", "integer", { default: 0, min: 0, max: 20 }),
    option("enabled", "boolean", { default: false }),
    {
      ...f("lines", "object"),
      properties: [option("qty", "integer", { min: 1, max: 9 }, true)],
    },
  ];
  const design = {
    ...blank(),
    name: "catalog",
    runtime,
    database: engine,
    nodeDatabase: engine,
    modules: [product, cat, sup],
  };
  server = await require(R + "/gui/server")({ port: "0", chooseFolder: async () => root });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("http://127.0.0.1:" + server.address().port + "/");
  stage = "design";
  // The hidden input exists before the draft has mounted. Opening the
  // chooser from the toolbar also waits for the current draft's handlers.
  const picker = page.waitForEvent("filechooser");
  await click("Open design");
  await (await picker).setFiles({
    name: "catalog.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(design)),
  });
  const importReview = page.getByRole("dialog", { name: "Open design?", exact: true });
  await importReview.getByText("catalog.json", { exact: true }).waitFor();
  await importReview.getByRole("button", { name: "Open design", exact: true }).click();
  await importReview.waitFor({ state: "hidden" });
  await click("Schema");
  await click("Edit product.lines");
  const inline = page.locator(".schema-inline");
  await inline
    .locator(":scope > .schema-inputs > .schema-edit-field > .schema-flags .box")
    .filter({ hasText: "Array" })
    .click();
  await shot("inline-array");
  await click("Done");
  check(
    (await page.locator("#preview").innerText()).includes("lines:object(qty:integer!)[]"),
    "live array preview",
  );
  await click("Connect from product");
  await page.getByRole("article", { name: "category", exact: true }).locator(".entity-head").click();
  const relationship = page.getByRole("dialog", { name: "Add relationship" });
  await relationship.getByLabel("Field name", { exact: true }).fill("category");
  await relationship.locator("label.box").filter({ hasText: "Required" }).click();
  await relationship.getByRole("button", { name: "Add relationship", exact: true }).click();
  await page.locator(".connections path").first().waitFor({ state: "attached" });
  check(
    (await page.locator("#preview").innerText()).includes("category:ref(category)!"),
    "live link preview",
  );
  await click("Configure product.sku");
  await click("Apply settings");
  await shot("new");
  const download = page.waitForEvent("download");
  await click("Generate project");
  const zip = await download;
  for (const [key, data] of Object.entries(require("fflate").unzipSync(fs.readFileSync(await zip.path())))) {
    const file = dir + "/" + key;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  }
  await click("Close");
  stage = "startup";
  console.log(stage);
  cli("migrate", "create", "baseline");
  cli("migrate", "apply");
  check(cli("migrate", "verify").includes("verified"), "managed baseline");
  await start();
  const [ok, res] = await json("categories", { name: "Parts" });
  check(ok === 201, "category", ok);
  category = res.data.categoryId;
  await requests(false);
  await stop();
  stage = "compound migration";
  const fillFile = path.join(dir, "supplier.json");
  fs.writeFileSync(fillFile, JSON.stringify([{ field: "label", from: "zone" }]));
  const migrateSupplier = (...args) =>
    JSON.parse(cli("migrate-fields", "supplier", "--values", fillFile, "--json", ...args));
  const copy = migrateSupplier();
  check(copy.changes === 2 && copy.approval?.length === 64, "compound fill preview", copy.changes);
  const saved = migrateSupplier("--approve", copy.approval);
  check(saved.applied === 2, "compound fill committed", saved.applied);
  const repeat = migrateSupplier();
  check(!repeat.changes && !repeat.approval, "compound fill not repeated");
  fs.writeFileSync(fillFile, JSON.stringify([{ field: "label", match: "west2", value: "Western" }]));
  const change = migrateSupplier();
  check(
    change.changes === 1 && change.skipped === 1 && change.approval?.length === 64,
    "replace one matching value",
    change.changes,
  );
  const changed = migrateSupplier("--approve", change.approval);
  check(changed.applied === 1, "replace one matching record", changed.applied);
  const verify = migrateSupplier();
  check(!verify.approval && !verify.changes && verify.skipped === 2, "no matches after replacement");
  stage = "schema";
  console.log(stage);
  const file =
    root + (go ? "/internal/modules/product/product.spec.json" : "/src/modules/product/product.spec.js");
  const initial = fs.readFileSync(file, "utf8");
  await click("Open project");
  await click("Choose folder…");
  await page.getByRole("button", { name: "Review changes" }).waitFor();
  await click("Schema");
  await click("Add field to product");
  await inline.getByLabel("Field name", { exact: true }).fill("storageZone");
  await shot("inline-existing");
  await click("Done");
  await click("Configure product.sku");
  await fill("Minimum length", 5);
  await click("Apply settings");
  await click("Configure product.stock");
  await fill("Maximum", 10);
  await fill("Default value", 2);
  await click("Apply settings");
  await shot("existing");
  await click("Review changes");
  await page.getByRole("button", { name: "Apply changes" }).waitFor();
  check(fs.readFileSync(file, "utf8") === initial, "source preview");
  await click("Apply changes");
  await click("Done");
  check(fs.readFileSync(file, "utf8") !== initial, "source applied");
  check(
    !initial.includes("storageZone") && fs.readFileSync(file, "utf8").includes("storageZone"),
    "inline field applied",
  );
  stage = "migration";
  console.log(stage);
  const review = (...args) => JSON.parse(cli("migrate-fields", "product", "--json", ...args));
  const before = review();
  check(before.issues.length === 2 && !before.approval, "blocked preview", before.issues);
  const vals = [
    { id, field: "sku", value: "FIXED" },
    { id, field: "stock", value: 10 },
  ];
  fs.writeFileSync(dir + "/values.json", JSON.stringify(vals));
  const dry = review("--values", dir + "/values.json");
  check(dry.approval?.length === 64 && dry.changes === 1, "CLI approval");
  await click("Project tools");
  await click("Schema migration");
  const module = page.locator("dialog .picker").first();
  if (!(await module.innerText()).includes("product")) {
    await module.click();
    await page.getByRole("option", { name: "product", exact: true }).click();
  }
  await click("Preview migration");
  for (const f of vals) await fill(id + " · " + f.field, f.value);
  await click("Review corrections");
  await fill("Operator ID", "operator");
  await page.getByRole("checkbox", { name: /backup/ }).check({ force: true });
  await shot("apply");
  check(
    (await physical()).some((x) => x.sku === "ABC" && x.stock === 20),
    "no preview writes",
  );
  await click("Apply backfill");
  await waitForMigration(/1 record updated/);
  {
    const start = performance.now();
    await click("Review revision");
    await waitForMigration("Apply revision");
    console.log("Revision review ready", Math.round(performance.now() - start), "ms");
    await shot("schema-revision");
    await page.getByRole("checkbox", { name: /backup/ }).check({ force: true });
    await click("Apply revision");
    await waitForMigration(/Revision verified/);
  }
  await click("Done");
  const after = review();
  check(!after.changes && !after.issues.length, "no replay");
  let refused = false;
  try {
    review("--values", dir + "/values.json", "--approve", dry.approval);
  } catch {
    refused = true;
  }
  check(refused, "stale CLI rejected");
  check(cli("migrate", "verify").includes("applied 000002-guided-fields"), "verified managed revision");
  await start();
  const [status, read] = await json("products/" + id);
  check(status === 200 && read.data.stock === 10 && read.data.sku === "FIXED", "modified API read", status);
  const [found, vendor] = await json("suppliers/" + supplierId);
  check(
    found === 200 && vendor.data.label === "Western" && vendor.data.zone === "west2",
    "transformed field and source survived regeneration",
    found,
  );
  await requests(true);
  check(!errors.length, "browser", errors);
  console.log("PASS", checks.length);
})()
  .catch(async (e) => {
    console.error("Failed", tag, stage, e.name, e.stack?.match(/live\.cjs:(\d+)/)?.[1] || "startup");
    process.exitCode = 1;
  })
  .finally(async () => {
    fs.writeFileSync(
      ev + ".json",
      JSON.stringify({ runtime, engine, name, checks, ok: !process.exitCode }, null, 2),
    );
    await stop();
    await browser?.close();
    server?.close();
  });
