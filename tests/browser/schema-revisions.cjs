// Uses real local CLI, host receipts and SQLite databases. Set KIMEPOP_GO to the freshly built binary.
const test = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");
const gui = require("../../gui/server");
const { execFileSync } = require("node:child_process");
for (const runtime of ["node", "go"])
  test(
    runtime + " reviews project changes, reconciles a lost response and rolls back unused additions",
    async (t) => {
      const go = runtime === "go";
      const tmp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-schema-review-"));
      t.after(() => fs.rmSync(tmp, { force: true, recursive: true }));
      const root = path.join(tmp, "ledger");
      process.env.KIMEPOP_GUI_HOME = tmp + "/private";
      const dbfile = path.join(root, "test.db");
      process.env.DATABASE_URL = dbfile;
      const cli = go
        ? [process.env.KIMEPOP_GO || "kimepop-go"]
        : [process.execPath, require.resolve("../../bin/cli")];
      const run = (cwd, ...args) =>
        execFileSync(cli[0], [...cli.slice(1), ...args], {
          cwd,
          stdio: "pipe",
          encoding: "utf8",
          timeout: 60000,
        });
      const migrate = (...args) => run(root, "migrate", ...args);
      run(tmp, "new", "ledger", "--db", "sqlite");
      run(root, "m", "ticket", "-f", "name:string!");
      migrate("create", "initial");
      migrate("apply");
      const file = path.join(
        root,
        go ? "internal/modules/ticket/ticket.spec.json" : "src/modules/ticket/ticket.spec.js",
      );
      const spec = go ? JSON.parse(fs.readFileSync(file, "utf8")) : require(file);
      spec.fields.label = { type: "string" };
      fs.writeFileSync(file, (go ? "" : "module.exports = ") + JSON.stringify(spec));
      run(root, "generate");
      const db = require("better-sqlite3")(dbfile);
      t.after(() => db.close());
      const put = (id, fields) =>
        db
          .prepare(
            go
              ? "INSERT INTO kp_records VALUES ('ticket',?,1,?)"
              : "INSERT INTO kp_documents VALUES ('ticket',?,?)",
          )
          .run(id, JSON.stringify({ ticketId: id, version: 1, ...fields }));
      put("one", { name: "sensitive-name" });
      const server = await gui({ port: "0", chooseFolder: async () => root });
      t.after(() => server.close());
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.setDefaultTimeout(16000);
      const base = "http://127.0.0.1:" + server.address().port;
      await page.goto(base + "/");
      const button = (name) => page.getByRole("button", { name, exact: true }).first();
      const click = (name) => button(name).click();
      const dialog = page.locator("dialog[open]").last();
      async function capture(label, width, dark = false) {
        await page.emulateMedia({
          colorScheme: dark ? "dark" : "light",
          reducedMotion: dark ? "reduce" : "no-preference",
        });
        await page.setViewportSize({ width, height: width === 320 ? 700 : 920 });
        await page.evaluate(
          (w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""),
          width,
        );
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, runtime + "-revisions-" + label + "-" + width + ".png"),
          });
        assert.ok(
          await page.evaluate(
            () =>
              document.documentElement.scrollWidth <= innerWidth &&
              [...document.querySelectorAll("dialog[open]")].every((d) => d.scrollWidth <= d.clientWidth),
          ),
        );
      }
      await click("Open project");
      await click("Choose folder…");
      await click("Console");
      await click("Migrations & backfills");
      assert.equal(new URL(page.url()).searchParams.get("view"), "migrations");
      await button("Review fields").waitFor();
      await capture("manager", 1440);
      await click("Review schema");
      await button("Apply revision").waitFor();
      assert.ok(await button("Apply revision").isDisabled());
      assert.match(await dialog.innerText(), /ticket\.label/);
      assert.match(await dialog.innerText(), /1 record checked/);
      assert.doesNotMatch(await dialog.innerText(), /sensitive-name/);
      await click("Rename revision");
      await page.getByLabel("Revision name").fill("bad name!");
      await click("Update preview");
      await dialog.getByRole("alert").waitFor();
      await page.getByLabel("Revision name").fill("ticket-label");
      await click("Update preview");
      await dialog
        .getByText(/000002-ticket-label/)
        .first()
        .waitFor();
      for (const width of [1440, 768, 320]) await capture("preview", width, width !== 1440);
      let sent = 0;
      await page.route(
        "**/fields/apply",
        async (route) => {
          sent++;
          const response = await route.fetch({ timeout: 35000 });
          assert.equal(response.status(), 200);
          await route.abort("failed");
        },
        { times: 1 },
      );
      await page.getByRole("checkbox", { name: /backup/ }).check({ force: true });
      await click("Apply revision");
      // Wait for the real 35-second migration request above to settle before
      // timing out the recovery control. Only the response is discarded.
      await button("Check status").waitFor({ timeout: 40000 });
      await capture("unknown", 768, true);
      await click("Check status");
      await page.getByText(/Revision verified/).waitFor({timeout:60000});
      assert.equal(sent, 1);
      assert.match(migrate("verify"), /000002-ticket-label/);
      await click("Done");
      await click("Plan rollback");
      await button("Review rollback").waitFor();
      await capture("rollback", 1440);
      await click("Review rollback");
      assert.match(await dialog.innerText(), /ticket\.label/);
      assert.ok(await button("Roll back revision").isDisabled());
      await page.keyboard.press("Escape");
      await button("Review rollback").waitFor();
      assert.match(migrate("verify"), /verified/);

      // Cancelling an acknowledged rollback must neither write nor carry
      // the acknowledgement into a later review of the same revision.
      const rollbackRequests = [];
      page.on("request", (request) => {
        if (request.method() === "POST" && request.url() === base + "/fields/apply")
          rollbackRequests.push(request);
      });
      await click("Review rollback");
      const confirm = page.getByRole("dialog", { name: "Roll back this revision?", exact: true });
      await confirm.getByRole("checkbox", { name: /backup/ }).check();
      assert.ok(await button("Roll back revision").isEnabled());
      await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
      await confirm.waitFor({ state: "hidden" });
      assert.ok(await button("Review rollback").evaluate((element) => document.activeElement === element));
      assert.match(migrate("verify"), /000002-ticket-label/);
      assert.equal(rollbackRequests.length, 0);
      await click("Review rollback");
      assert.ok(await button("Roll back revision").isDisabled());
      await page.getByRole("checkbox", { name: /backup/ }).check();
      await click("Roll back revision");
      await page.getByText(/Rollback verified/).waitFor({timeout:60000});
      assert.equal(rollbackRequests.length, 1);
      assert.match(migrate("status"), /pending 000002-ticket-label/);
      await click("Done");
      await page.reload();
      await page
        .getByText(/Schema rollback · ledger/)
        .first()
        .waitFor();
      await click("Review schema");
      await page.getByRole("checkbox", { name: /backup/ }).check();
      await click("Apply revision");
      await page.getByText(/Revision verified/).waitFor({timeout:60000});
      await click("Done");
      assert.match(migrate("verify"), /000002-ticket-label/);
      put("two", { name: "other", label: "protected-label" });
      await click("Plan rollback");
      await dialog
        .getByText(/contain data/)
        .first()
        .waitFor();
      assert.doesNotMatch(await dialog.innerText(), /protected-label|sensitive-name/);
      assert.equal(await button("Review rollback").count(), 0);
      await page.keyboard.press("Escape");
      await click("Review schema");
      await page.getByText(/Revision verified/).waitFor({timeout:60000});
      await click("Done");
      assert.deepEqual(errors, []);
    },
  );
