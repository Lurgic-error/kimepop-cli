const test = require("node:test"),
  assert = require("node:assert/strict");
const { browserType } = require("./fixture-engine.cjs");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { execFileSync } = require("node:child_process");
const gui = require("../../gui/server");
test("existing SQLite index review handles a lost response, verifies status and preserves manual indexes", async (t) => {
  const { DatabaseSync } = require("node:sqlite");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-ui-indexes-")),
    root = dir + "/catalog",
    clone = dir + "/copy/catalog";
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  delete process.env.DATABASE_URL;
  Object.assign(process.env, { DB_DRIVER: "sqlite", KIMEPOP_GUI_HOME: dir + "/private" });
  const run = (cwd, ...args) =>
    execFileSync(process.execPath, [require.resolve("../../bin/cli"), ...args], { cwd, stdio: "pipe" });
  run(dir, "new", "catalog", "--db", "sqlite");
  run(
    root,
    "m",
    "product",
    "-f",
    "name:string!,sku:string!",
    "--module-options",
    JSON.stringify({ indexes: [{ fields: { name: 1, sku: -1 }, options: { unique: true } }] }),
  );
  // Source snapshots deliberately exclude the database and the private .env.
  // These folders therefore have matching revisions but separate databases.
  fs.cpSync(root, clone, { recursive: true });
  function database(folder) {
    const file = path.join(folder, "sample.db");
    fs.writeFileSync(path.join(folder, ".env"), "DATABASE_URL=" + file + "\n");
    const db = new DatabaseSync(file);
    t.after(() => db.close());
    db.exec(
      "CREATE TABLE kp_documents(collection TEXT,record TEXT,payload TEXT); CREATE INDEX manual ON kp_documents(record)",
    );
    return db;
  }
  const db = database(root);
  const other = database(clone);
  let selected = root;
  const host = await gui({ port: "0", chooseFolder: async () => selected });
  t.after(() => host.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  const url = "http://127.0.0.1:" + host.address().port;
  const btn = (name) => page.getByRole("button", { name, exact: true }).last();
  await page.goto(url);
  async function choose(folder) {
    selected = folder;
    return page.evaluate(async () => {
      const response = await fetch("/choose", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const { session } = await response.json();
      const { revision, projectScope } = await (
        await fetch("/project", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Kimepop-Session": session },
          body: "{}",
        })
      ).json();
      return { session, revision, projectScope };
    });
  }
  const open = async ({ session }) => {
    await page.goto("about:blank");
    await page.goto(url + "/?view=indexes&module=product#project=" + session);
    await btn("Add index").waitFor();
  };
  const original = await choose(root);
  const copy = await choose(clone);
  assert.ok(original.revision && original.revision === copy.revision);
  assert.ok(original.session !== copy.session);
  await open(original);
  await btn("Inspect database").click();
  await btn("Review migration").waitFor();
  for (const [width, theme, text] of [
    [1440, "light", 100],
    [768, "dark", 100],
    [320, "dark", 200],
  ]) {
    await page.setViewportSize({ width, height: 940 });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.evaluate((n) => (document.documentElement.style.fontSize = n + "%"), text);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(
      await page
        .locator(".domain-workbench section header")
        .evaluateAll((xs) => xs.every((x) => x.scrollWidth <= x.clientWidth + 1)),
    );
    if (process.env.KP_DOMAIN_EVIDENCE)
      await page.screenshot({
        path: process.env.KP_DOMAIN_EVIDENCE + "/indexes-" + width + ".png",
        fullPage: true,
      });
    await btn("Review migration").click();
    const modal = page.locator("dialog:visible");
    assert.match(await modal.innerText(), /1 to create.+0 to drop/);
    assert.ok(await modal.evaluate((m) => m.scrollWidth <= m.clientWidth + 1));
    await page.keyboard.press("Escape");
  }
  let operations = 0,
    lookups = 0,
    receipt;
  await page.route("**/indexes", async (route) => {
    const body = route.request().postDataJSON();
    if (body.action === "status") {
      assert.equal(body.id, receipt);
      lookups++;
    }
    if (body.action !== "apply") return route.continue();
    receipt = body.id;
    operations++;
    const res = await route.fetch();
    assert.ok(res.ok());
    return route.abort("failed");
  });
  await btn("Review migration").click();
  await btn("Apply index migration").click();
  await btn("Check status").waitFor();
  await open(copy);
  assert.equal(await btn("Check status").count(), 0, "A clone must not inherit another folder's receipt");
  await btn("Inspect database").click();
  await btn("Review migration").waitFor();
  assert.equal(other.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='index'").get().n, 1);
  await open(original);
  await btn("Check status").waitFor();
  const reopened = await choose(root);
  assert.ok(reopened.session !== original.session);
  assert.match(original.projectScope, /^[a-f0-9]{24}$/);
  assert.notEqual(original.projectScope, copy.projectScope);
  assert.equal(reopened.projectScope, original.projectScope);
  await open(reopened);
  await btn("Check status").waitFor();
  await page.reload();
  await btn("Check status").click();
  await page.getByText(/Migration verified/).waitFor();
  assert.equal(lookups, 1);
  await btn("Inspect database").click();
  await page.getByText("Database verified").waitFor();
  assert.equal(operations, 1);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='index' AND tbl_name='kp_documents'").get()
      .n,
    2,
  );
  assert.equal(db.prepare("SELECT count(*) as n FROM kp_index_registry").get().n, 1);

  // An older tab saved only the revision and module. Look up the original
  // receipt in each folder's private journal without ever replaying the write.
  const previousKey = "kimepop.indexes." + original.revision + ".product";
  await page.evaluate(([key, id]) => sessionStorage.setItem(key, id), [previousKey, receipt]);
  await open(copy);
  await btn("Inspect database").waitFor();
  assert.equal(await page.evaluate((key) => sessionStorage.getItem(key), previousKey), receipt);
  await open(original);
  await page.getByText(/Migration verified/).waitFor();
  assert.equal(await page.evaluate((key) => sessionStorage.getItem(key), previousKey), null);
  assert.equal(lookups, 3);
  assert.equal(operations, 1);
  assert.equal(other.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='index'").get().n, 1);

  // The clone can independently approve its own plan on the normal response
  // path. Neither a prior lookup nor the other folder's approval authorizes it.
  await page.unroute("**/indexes");
  await open(copy);
  await btn("Inspect database").click();
  await btn("Review migration").click();
  const applies = [];
  page.on("request", r => {
    if (r.url() === url + "/indexes" && r.postDataJSON().action === "apply") applies.push(r);
  });
  const [response] = await Promise.all([
    page.waitForResponse(r => applies.includes(r.request())),
    btn("Apply index migration").press("Enter"),
  ]);
  assert.equal(response.status(), 200);
  assert.equal((await response.json()).applied, true);
  await page.getByText("Migration verified", { exact: true }).waitFor();
  await page.reload();
  await btn("Inspect database").click();
  await page.getByText("Database verified", { exact: true }).waitFor();
  assert.equal(applies.length, 1);
  assert.equal(applies[0].postDataJSON().confirmed, true);
  for (const target of [db, other]) {
    const registry = target.prepare("SELECT name FROM kp_index_registry").all();
    assert.equal(registry.length, 1);
    const index = registry[0].name;
    const keys = target
      .prepare('SELECT "desc" AS descending FROM pragma_index_xinfo(?) WHERE "key" = 1 ORDER BY seqno')
      .all(index);
    assert.deepEqual(
      keys.map((key) => key.descending),
      [0, 1],
    );
    const ddl = target
      .prepare("SELECT sql FROM sqlite_schema WHERE type='index' AND name=? AND tbl_name='kp_documents'")
      .get(index);
    assert.match(ddl.sql, /'\$\.name'.*'\$\.sku'/i);
    // Check the database's own uniqueness rule after both the lost and
    // ordinary replies. Leave each project at its original row count.
    const insert = target.prepare("INSERT INTO kp_documents(collection,record,payload) VALUES (?,?,?)");
    const product = JSON.stringify({ name: "Bolt", sku: "A" });
    target.exec("SAVEPOINT verify_index");
    try {
      insert.run("product", "1", product);
      insert.run("product", "2", JSON.stringify({ name: "Bolt", sku: "B" }));
      insert.run("product", "3", JSON.stringify({ name: "Nut", sku: "A" }));
      insert.run("other", "4", product);
      assert.throws(() => insert.run("product", "5", product), /UNIQUE constraint failed/);
    } finally {
      target.exec("ROLLBACK TO verify_index; RELEASE verify_index");
    }
    assert.equal(target.prepare("SELECT count(*) AS n FROM kp_documents").get().n, 0);
    assert.equal(target.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='index' AND name='manual'").get().n, 1);
  }
});
