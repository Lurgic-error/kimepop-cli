const path = require("node:path");
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const test = require("node:test");
const setup = require("../fixtures/postgres-index-review.cjs");
const gui = require("../../gui/server");

// pg_dump and pg_restore run only against a freshly initialized private cluster.
// The initial backup actor may read source rows but cannot yet create a database.
for (const runtime of ["go", "node"])
  test(
    runtime +
      " PostgreSQL rehearsal rejects insufficient permission and restores once despite a lost receipt",
    {
      skip: !process.env.KP_PRIVATE_PG_BIN || !process.env.KIMEPOP_GO,
      timeout: 300000,
    },
    async (t) => {
      const { root, db, table, sql, clusterSql } = await setup(t, runtime);
      const before = process.env.PATH;
      process.env.PATH = process.env.KP_PRIVATE_PG_BIN + path.delimiter + before;
      t.after(() => {
        process.env.PATH = before;
      });
      const restored = "kp_rehearsal_" + runtime;
      const exists = async () =>
        !!(await clusterSql("SELECT 1 FROM pg_database WHERE datname=$1", [restored])).length;
      const statement =
        runtime === "go"
          ? "SELECT module,id,data,version FROM kp_records ORDER BY module,id"
          : "SELECT collection,record,payload FROM kp_documents ORDER BY collection,record";
      const snapshot = async (target) =>
        JSON.stringify([
          await clusterSql(statement, [], target),
          runtime === "go" ? await clusterSql("SELECT * FROM kp_migrations ORDER BY 1", [], target) : [],
          await clusterSql(
            "SELECT indexdef FROM pg_indexes WHERE schemaname='public' AND tablename=$1 ORDER BY indexname",
            [table],
            target,
          ),
        ]);
      const original = await snapshot(db);
      await sql("GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO kp_reader");
      const host = await gui({ port: "0", chooseFolder: async () => root });
      t.after(() => host.close());
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
        colorScheme: "light",
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(25000);
      const errors = [],
        posts = [],
        lookups = [],
        checked = [];
      page.on("pageerror", (e) => errors.push(e.name));
      page.on("response", (r) => {
        if (r.url().endsWith("/database"))
          checked.push(
            r
              .text()
              .then((text) =>
                /kp_reader|kp_owner|postgres(ql)?:|private-id|hidden-code|isolation-marker/i.test(text),
              ),
          );
      });
      const button = (name) => page.getByRole("button", { name, exact: true }).first();
      const click = (name) => button(name).click();
      const see = (name) => page.getByText(name).first().waitFor();
      const shot = async (name) => {
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, "pg-restore-" + runtime + "-" + name + ".png"),
          });
      };
      let lost = false,
        allow = false;
      await page.route("**/database", async (route) => {
        const body = route.request().postDataJSON();
        if (body.action === "commit") {
          posts.push(body.id);
          if (lost) {
            await route.fetch();
            return route.abort();
          }
        }
        if (body.action === "status") {
          lookups.push(body.id);
          if (lost && !allow) return route.abort();
        }
        return route.continue();
      });
      await page.goto("http://127.0.0.1:" + host.address().port + "/");
      for (const name of [
        "Open project",
        "Choose folder…",
        "Console",
        "Backups & restore",
        "Create backup",
        "Back up " + db,
      ])
        await click(name);
      await see("Backup verified");
      assert.equal(posts.length, 1);
      await click("Restore copy");
      const field = page.getByLabel("New database name", { exact: true });
      await field.fill(db);
      await click("Review restore");
      await see(/new, unused database name/);
      await field.fill(restored);
      await click("Review restore");
      const error = page.getByRole("alert").filter({ hasText: /permission to create a PostgreSQL database/ });
      await error.waitFor({ timeout: 4500 });
      assert.equal(await button("Restore " + restored).count(), 0);
      assert.equal(await field.inputValue(), restored);
      assert.equal(await exists(), false);
      assert.equal(posts.length, 1);
      await shot("restricted");
      // The fixture owner authorizes this disposable login for a separate copy.
      await clusterSql("ALTER ROLE kp_reader CREATEDB");
      await click("Review restore");
      await button("Restore " + restored).waitFor();
      assert.match(await page.locator("dialog[open]").last().innerText(), /SHA-256/);
      await shot("review");
      await clusterSql("ALTER ROLE kp_reader NOCREATEDB");
      await click("Restore " + restored);
      await error.waitFor();
      assert.equal(await field.inputValue(), restored);
      assert.equal(await exists(), false);
      assert.equal(posts.length, 2);
      await clusterSql("ALTER ROLE kp_reader CREATEDB");
      if (runtime === "go") await sql("UPDATE kp_records SET version=2 WHERE module='crmSurvey'");
      else
        await sql(
          "UPDATE kp_documents SET payload=(payload::jsonb||jsonb_build_object('changed',true))::text WHERE collection='crmSurvey'",
        );
      const changed = await snapshot(db);
      assert.equal(changed === original, false);
      await click("Review restore");
      await button("Restore " + restored).waitFor();
      lost = true;
      await click("Restore " + restored);
      await button("Check status").waitFor();
      await page.reload();
      await button("Check status").waitFor();
      await page.emulateMedia({ colorScheme: "dark" });
      await page.setViewportSize({ width: 768, height: 850 });
      assert.equal(await button("Create backup").isDisabled(), true);
      assert.equal(await button("Restore copy").isDisabled(), true);
      await shot("lookup");
      assert.equal(
        await button("Check status").evaluate((check) => {
          const controls = [...check.parentElement.children].map((c) => c.getBoundingClientRect());
          return (
            controls.length === 2 &&
            controls.every((c) => c.height === 44 && Math.abs(c.width - controls[0].width) < 1)
          );
        }),
        true,
        "Status and ID controls should share the row equally",
      );
      const entry = page.locator(".data-row").filter({ hasText: restored });
      assert.match(await entry.innerText(), /Restore · Receipt pending/);
      assert.doesNotMatch(await entry.innerText(), /Restore · Complete/);
      await entry.getByRole("button", { name: "Details" }).click();
      await page
        .getByRole("dialog")
        .getByText(/Use Check status/)
        .waitFor();
      await click("Done");
      allow = true;
      await click("Check status");
      await see(new RegExp("Restored " + restored));
      assert.match(await entry.innerText(), /Restore · Complete/);
      assert.doesNotMatch(await entry.innerText(), /Receipt pending/);
      await shot("verified");
      assert.equal(posts.length, 3);
      assert.equal(new Set(posts).size, 3);
      assert.equal(lookups.length >= 3 && lookups.every((id) => id === posts[2]), true);
      assert.equal(await exists(), true);
      assert.equal((await snapshot(db)) === changed, true, "the original source must be unchanged");
      assert.equal(
        (await snapshot(restored)) === original,
        true,
        "all data, migration history and indexes must match the captured point",
      );
      await clusterSql("ALTER ROLE kp_reader NOCREATEDB");
      assert.equal((await Promise.all(checked)).some(Boolean), false);
      assert.deepEqual(errors, []);
    },
  );
