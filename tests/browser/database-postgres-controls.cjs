const { test } = require("node:test");
const assert = require("node:assert/strict");
const { databaseControls, button } = require("../fixtures/database-controls.cjs");
const postgres = require("../fixtures/private-postgres.cjs");

const selected = { skip: !process.env.KP_PRIVATE_PG_BIN || !process.env.KIMEPOP_GO, timeout: 210000 };

test(
  "PostgreSQL inspector returns to the tested reader and filters only the actual managed indexes",
  selected,
  async (t) => {
    const pg = await postgres(t);
    const db = "kp_control_inventory";
    await pg.sql("CREATE DATABASE kp_control_inventory");
    const scope = await databaseControls(t, "go", {
      database: "postgres",
      cohort: "baseline",
      target: pg.uri(db, "kp_reader"),
      async prepare({ run }) {
        const env = { DATABASE_URL: pg.uri(db) };
        run(["migrate", "create", "baseline"], { env });
        run(["migrate", "apply"], { env });
        await pg.sql("GRANT SELECT ON ALL TABLES IN SCHEMA public TO kp_reader", [], db);
        process.env.KIMEPOP_INSPECT_POSTGRES = "1";
      },
    });
    const { page, open, enter, press, observe, errors, shot, waitFor, seen } = scope;
    await open("migrations", "Check connection");
    await enter("Check connection", "connections");
    await observe("test", () => press("Test connection"), "/database");
    await waitFor("Reachable");
    await enter("Back to migrations", "migrations");
    await observe("catalog", () => press("Inspect schema"), "/database");
    const indexList = page.locator(".inspection-indexes");
    const first = indexList.locator("p");
    const query = page.getByRole("searchbox", { name: "Search indexes" });
    await query.waitFor();
    const items = await first.allTextContents();
    assert.ok(items.length > 1);
    const registered = await pg.sql(
      "SELECT indexname FROM pg_indexes WHERE schemaname='public' AND tablename='kp_records' ORDER BY indexname",
      [],
      db,
    );
    assert.ok(registered.length > 0);
    assert.ok(registered.every(({ indexname }) => items.some((text) => text.includes(indexname))));
    await query.fill(registered[0].indexname);
    assert.ok((await first.allTextContents()).every((text) => text.includes(registered[0].indexname)));
    await query.fill("missing-synthetic-index");
    await waitFor("No matching indexes.", indexList);
    await query.clear();
    assert.deepEqual(await first.allTextContents(), items);
    assert.equal(seen.filter((r) => r.action === "catalog").length, 1);
    assert.equal(seen.filter((r) => r.action === "commit").length, 0);
    assert.equal(/postgres:\/\/|kp_reader/.test(await page.locator("main").innerText()), false);
    await query.scrollIntoViewIfNeeded();
    await shot("search-indexes");
    assert.deepEqual(errors, []);
  },
);

test(
  "isolated PostgreSQL tenant preserves a bound connection through review, recovery and signing settings",
  selected,
  async (t) => {
    const { randomBytes } = require("node:crypto");
    const pg = await postgres(t);
    const db = "kp_tenant_controls";
    const recovery = "kp_recovery_controls";
    await pg.sql("CREATE DATABASE kp_tenant_controls");
    await pg.sql("CREATE DATABASE kp_recovery_controls");
    await pg.sql("GRANT CREATE ON DATABASE kp_recovery_controls TO kp_denied");
    const { page, dialog, app, waitFor, open, press, errors, reply, shot, seen } = await databaseControls(
      t,
      "go",
      {
        database: "postgres",
        prepare() {
          process.env.PATH =
            process.env.KP_PRIVATE_PG_BIN + require("node:path").delimiter + process.env.PATH;
        },
      },
    );
    const key = randomBytes(38).toString("base64url");
    const field = (name) => dialog.getByLabel(name, { exact: true });
    const secret = async (name, value) => {
      const input = field(name);
      assert.equal(await input.getAttribute("type"), "password");
      // Keep the generated credential out of locator diagnostics. Correct
      // the final character with the keyboard before submitting the form.
      await input.click();
      await input.evaluate((node, v) => {
        node.value = v;
        node.setSelectionRange(v.length, v.length);
      }, value);
      await page.keyboard.insertText(".");
      await page.keyboard.press("Backspace");
      assert.ok((await input.inputValue()) === value);
    };
    await open("tenants", "New tenant");
    await press("New tenant");
    await field("Tenant ID").fill("east");
    await field("Service purpose").fill("orders");
    await secret("Tenant signing key", key);
    await secret("Tenant connection", pg.uri(db, "kp_reader"));
    await secret("One-time provisioning connection", pg.uri(db));
    await reply(
      "/tenants",
      () => press("Review tenant"),
      200,
      (p) => p.action === "review",
    );
    await reply(
      "/tenants",
      () => press("Create tenant"),
      200,
      (p) => p.action === "commit",
    );
    await press("Open east");
    await waitFor("Tenant · east");
    const token = new URLSearchParams(new URL(page.url()).hash.slice(1)).get("project");
    assert.ok(token && token !== app.session);
    const visit = async (view) => page.goto(app.origin + "/?view=" + view + "#project=" + token);
    const settings = () => app.request("/settings", { action: "read" }, 200, token);
    const before = await settings();
    const baseline = await app.request("/database", { action: "read" }, 200, token);
    assert.deepEqual(
      baseline.history.map((r) => [r.operation, r.status]),
      [["initialize", "complete"]],
    );
    assert.equal(before.binding.tenant, "east");
    assert.equal(before.binding.purpose, "orders");
    await visit("environment");
    const fixed = page.getByLabel("Tenant ID", { exact: true });
    await fixed.click();
    await fixed.press("ControlOrMeta+a");
    assert.ok(await fixed.evaluate((el) => el.selectionStart === 0 && el.selectionEnd === el.value.length));
    assert.equal(await fixed.isEditable(), false);
    assert.equal(await fixed.inputValue(), "east");
    await press("Manage signing key");
    await page.waitForURL((u) => u.searchParams.get("view") === "tenants");
    await waitFor(/Tenant settings|Signing key/i, page.locator("main"));
    assert.ok(new URLSearchParams(new URL(page.url()).hash.slice(1)).get("project") === token);
    await visit("connections");
    await button(page, "Review schema").waitFor();
    assert.equal(await button(page, "Add connection").count(), 0);
    await reply("/fields/revision", () => press("Review schema"));
    await dialog.waitFor();
    assert.equal(await button(dialog, "Prepare offline revision").count(), 0);
    await page.keyboard.press("Escape");
    await visit("backups");
    const plan = await reply(
      "/database",
      () => press("Create backup"),
      200,
      (p) => p.action === "prepare",
    );
    await reply(
      "/database",
      () => press("Back up " + plan.database, dialog),
      200,
      (p) => p.action === "commit",
    );
    await button(page, "Restore copy").waitFor();
    await press("Restore copy");
    await field("New database name").fill(recovery);
    await secret("Recovery connection", pg.uri(recovery, "kp_reader"));
    await reply(
      "/database",
      () => press("Review restore", dialog),
      422,
      (p) => p.action === "prepare",
    );
    await waitFor(/different login/i, dialog);
    assert.equal(await field("New database name").inputValue(), recovery);
    const uri = pg.uri(recovery, "kp_denied");
    await secret("Recovery connection", uri);
    await reply(
      "/database",
      () => press("Review restore", dialog),
      200,
      (p) => p.action === "prepare",
    );
    await button(dialog, "Restore " + recovery).waitFor();
    await shot("tenant-recovery");
    await page.keyboard.press("Escape");
    await field("Recovery connection").waitFor();
    await press("Cancel", dialog);
    await press("Discard changes", dialog);
    await dialog.waitFor({ state: "hidden" });
    assert.equal(seen.filter((r) => r.action === "commit").length, 1);
    const saved = await settings();
    assert.equal(saved.revision, before.revision);
    assert.equal(saved.binding.tenant, "east");
    const stored = await page.evaluate(() =>
      JSON.stringify([sessionStorage, localStorage, history.state, document.body.textContent]),
    );
    for (const value of [key, uri, new URL(uri).password])
      assert.equal((stored + JSON.stringify(saved)).includes(value), false);
    const source = await app.request("/database", { action: "read" }, 200, token);
    assert.deepEqual(
      source.history.map((r) => [r.id, r.operation, r.status]),
      [
        [plan.id, "backup", "complete"],
        [baseline.history[0].id, "initialize", "complete"],
      ],
    );
    assert.equal(
      (
        await pg.sql(
          "SELECT nspname FROM pg_namespace WHERE left(nspname,3)<>'pg_' AND nspname NOT IN ('public','information_schema')",
          [],
          recovery,
        )
      ).length,
      0,
    );
    assert.deepEqual(errors, []);
  },
);

for (const runtime of ["go", "node"])
  test(
    runtime +
      " saved comparison routes restricted readers to connection settings and missing values to field repair",
    selected,
    async (t) => {
      const prepare = require("../fixtures/postgres-comparison.cjs");
      const { host } = require("../fixtures/source-history.cjs");
      const { controls } = require("../fixtures/operation-controls.cjs");
      const { root, edit, snapshot, unchanged } = await prepare(t, runtime);
      await edit((fields) => {
        fields.find((f) => f.name === "rating").options.index = true;
      });
      const app = await host(root);
      t.after(() => app.close());
      const { page, dialog, errors, open, press, enter, shot } = await controls(t, app);
      const calls = [];
      page.on("request", (r) => {
        const route = new URL(r.url()).pathname;
        if (r.method() === "POST" && route.startsWith("/fields/")) calls.push(route);
      });
      const original = await snapshot();
      await open("migrations", "Compare versions");
      await press("Compare versions");
      await press("Review schema", dialog);
      await dialog.getByText(/Read-only review/).waitFor();
      assert.equal(await button(dialog, "Apply revision").count(), 0);
      const history = dialog.locator("summary").filter({ hasText: /Revision history/ });
      await history.press("Enter");
      assert.match(await history.locator("..").innerText(), /baseline/);
      await shot("restricted-comparison-" + runtime);
      await enter("Configure connection", "connections", dialog);
      assert.equal(await dialog.count(), 0);
      await unchanged(original);
      await edit((fields) => {
        fields.find((f) => f.name === "notes").required = true;
      });
      const updated = await snapshot();
      const again = await host(root);
      t.after(() => again.close());
      await page.goto(again.origin + "/?view=migrations#project=" + again.session);
      await press("Review schema", page.locator("main"));
      await dialog.getByText(/complete the backfill/).waitFor();
      await press("Review fields", dialog);
      await button(dialog, "Preview migration").waitFor();
      await press("Cancel", dialog);
      await dialog.waitFor({ state: "hidden" });
      await unchanged(updated);
      assert.deepEqual(calls, Array(3).fill("/fields/revision"));
      assert.deepEqual(errors, []);
    },
  );
