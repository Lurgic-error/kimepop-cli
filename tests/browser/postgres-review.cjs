// Optional end-to-end check. A reader role uses only a disposable private cluster.
const { chromium } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");
const postgres = require("../fixtures/private-postgres.cjs");
const { fixture } = require("../fixtures/database-review.cjs");
const gui = require("../../gui/server");

test("masked paging, schema statistics, estimated read plan and permission revocation", {
  skip: !process.env.KP_PRIVATE_PG_BIN || !process.env.KIMEPOP_GO,
}, async (t) => {
  const pg = await postgres(t);
  const { root, run } = fixture(t);
  const db = "kp_review_ui";
  await pg.sql("CREATE DATABASE kp_review_ui");
  const sql = (text) => pg.sql(text, [], db);
  const cli = (...args) => run(args, { env: { DATABASE_URL: pg.uri(db) } });
  cli("migrate", "create", "baseline");
  cli("migrate", "apply");
  await sql("INSERT INTO kp_records(module,id,version,data) SELECT 'crmSurvey','hidden-'||i,1," +
    "jsonb_build_object('label','secret-row','rating',2,'crmSurveyId','hidden-'||i,'version',1) FROM generate_series(1,26) i");
  await sql("GRANT SELECT ON ALL TABLES IN SCHEMA public TO kp_reader");
  fs.writeFileSync(path.join(root, ".env"), "DATABASE_URL=" + pg.uri(db, "kp_reader") + "\n", {mode:0o600});
  for (const [key, value] of Object.entries({
    KIMEPOP_GUI_HOME: path.join(path.dirname(root), "private"),
    KIMEPOP_INSPECT_POSTGRES: "1",
  })) {
    const before = process.env[key];
    t.after(() => { if (before === undefined) delete process.env[key]; else process.env[key] = before; });
    process.env[key] = value;
  }
  const server = await gui({ port: "0", chooseFolder: async () => root });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width:1120, height:760 }, colorScheme:"light" });
  page.setDefaultTimeout(25000);
  const errors = [], checks = [];
  page.on("pageerror", (e) => errors.push(e.name));
  page.on("response", async (r) => {
    if (r.url().endsWith("/database")) checks.push(r.text().then((text) => {
      assert.doesNotMatch(text, /secret-row|hidden-|kp_reader|postgres:\/\//i);
    }));
  });
  const shot = async (name) => {
    if (process.env.KP_EVIDENCE) await page.screenshot({path: path.join(process.env.KP_EVIDENCE, "postgres-" + name + ".png")});
  };
  const button = (name) => page.getByRole("button", { name, exact: true }).first();
  const click = (name) => button(name).click();
  const main = page.locator("main");
  await page.goto("http://127.0.0.1:" + server.address().port + "/");
  await click("Open project");
  await click("Choose folder…");
  await click("Console");
  await click("Database connections");
  await click("Test connection");
  await main.getByText("Reachable", { exact:true }).waitFor();
  assert.match(await main.innerText(), /Apply permission\s+Insufficient permission/i);
  await shot("tested");
  await click("Review migrations");
  await main.getByText("PostgreSQL inspection", {exact:true}).waitFor();
  assert.ok(await button("Inspect masked rows").isDisabled());
  const dictionary = page.getByRole("searchbox", {name:"Search dictionary"});
  const fields = main.locator("section").filter({has:dictionary});
  assert.equal(await fields.locator(".data-row").count(), 25);
  await dictionary.fill("crmSurvey.rating");
  assert.equal(await fields.locator(".data-row").count(), 1);
  await dictionary.fill("no-result");
  assert.match(await fields.innerText(), /No matching fields/);
  await dictionary.clear();
  assert.equal(await fields.locator(".data-row").count(), 25);
  await click("Inspect schema");
  await main.getByText(/Low scans do not establish redundancy/).waitFor();
  assert.match(await main.innerText(), /kp_records/);
  await shot("schema");
  await page.getByRole("button", {name:/^Inspect module/}).click();
  await page.getByRole("option", {name:"crmSurvey", exact:true}).click();
  await button("Explain read query").focus();
  await page.keyboard.press("Enter");
  await main.getByText(/Query not executed/).waitFor();
  await shot("plan");
  await click("Inspect masked rows");
  await main.getByText(/Values masked/).waitFor();
  assert.match(await main.innerText(), /25\. v1 .*rating/);
  await click("Next page");
  await main.getByText(/26\. v1 .*rating/).waitFor();
  assert.ok(await button("Next page").isDisabled());
  await shot("page-two");
  await sql("REVOKE SELECT ON kp_records FROM kp_reader");
  await click("Previous page");
  await main.getByText("Inspection unavailable", {exact:true}).waitFor();
  assert.doesNotMatch(await main.innerText(), /26\. v1/);
  await shot("denied");
  assert.equal((await sql("SELECT count(*) AS n FROM kp_records"))[0].n,"26");
  await Promise.all(checks);
  assert.deepEqual(errors, []);
});
