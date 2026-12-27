// Run with Playwright, generated SQLite dependencies and KIMEPOP_GO on PATH.
const test = require("node:test");
const assert = require("node:assert/strict");
const { browserType } = require("./fixture-engine.cjs");
const fs = require("node:fs");
const path = require("node:path");
const gui = require("../../gui/server");
const { execFileSync } = require("node:child_process");

// A whole row can fit in the drawer while the ID's last character wraps
// onto the line for the field name. Measure the actual rendered text.
async function checkRecordId(page, id, width) {
  const lengths = await page.locator(".repair-list strong").first().evaluate((title, id) => {
    const text = title.firstChild;
    if (!text?.data?.startsWith(id)) return [];
    const range = document.createRange();
    const lines = new Map();
    for (let i = 0; i < id.length; i++) {
      range.setStart(text, i);
      range.setEnd(text, i + 1);
      const y = Math.round(range.getBoundingClientRect().top);
      lines.set(y, (lines.get(y) || 0) + 1);
    }
    return [...lines.values()];
  }, id);
  assert.equal(lengths.reduce((n, size) => n + size, 0), id.length, "The full ID must remain selectable");
  if (width >= 768) assert.deepEqual(lengths, [id.length], "Keep the record ID together at " + width);
  else assert.ok(Math.min(...lengths) >= 4, "Avoid isolated ID fragments at " + width + " · " + lengths);
  assert.equal(await page.locator(".repair-list strong").first().textContent(), id);
}

for (const go of [false, true])
  test(
    "existing " + (go ? "Go" : "Node") + " project reviews, repairs and verifies a schema revision",
    async (t) => {
      const tmp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-review-"));
      t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
      const root = path.join(tmp, "ledger");
      process.env.KIMEPOP_GUI_HOME = tmp + "/private";
      const cli = go
        ? [process.env.KIMEPOP_GO || "kimepop-go"]
        : [process.execPath, require.resolve("../../bin/cli")];
      const run = (cwd, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe" });
      run(tmp, "new", "ledger", "--db", "sqlite");
      run(root, "m", "ticket", "-f", "name:string!,alias:string", "--statuses", "draft,approved,cancelled");
      const dbFile = path.join(root, "test.db");
      process.env.DATABASE_URL = dbFile;
      if (go) {
        run(root, "migrate", "create", "baseline");
        run(root, "migrate", "apply");
      } else {
        execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, stdio: "pipe" });
      }
      const db = require("better-sqlite3")(dbFile);
      t.after(() => db.close());
      const recordId = go ? "UJW2X3O4RHJBJA7NU4QBOS66OG" : "937dd411-1b61-4b73-8c32-2c9e6c6f1715";
      for (const [i, status] of ["draft", "approved", "cancelled"].entries()) {
        const id = i === 0 ? recordId : "TKT-000" + (i + 1);
        const row = JSON.stringify({
          _id: id,
          ticketId: id,
          version: 1,
          name: i === 0 ? "old" : "hidden",
          status,
          serial: String(i + 1),
          metadata: { keep: 1 },
        });
        if (go) db.prepare("INSERT INTO kp_records VALUES ('ticket',?,1,?)").run(id, row);
        else db.prepare("INSERT INTO kp_documents VALUES ('ticket',?,?)").run(id, row);
      }
      const count = () =>
        db
          .prepare(
            go
              ? "SELECT count(*) AS n FROM kp_audit"
              : "SELECT count(*) AS n FROM kp_documents WHERE collection='auditLog'",
          )
          .get().n;
      const server = await gui({ port: "0", chooseFolder: async () => root });
      t.after(() => server.close());
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const base = "http://127.0.0.1:" + server.address().port;
      await page.goto(base + "/");
      const button = (name) => page.getByRole("button", { name, exact: true }).first();
      const click = (name) => button(name).click();
      // Keep the normal interaction timeout. Only the CLI-backed command
      // can take the host's 125s budget plus a small allowance for delivery.
      const commandTimeout = 130000;
      async function migration(label, action) {
        const [reply] = await Promise.all([
          page.waitForResponse(
            response => response.url() === base + "/fields/" + action && response.request().method() === "POST",
            { timeout: commandTimeout },
          ),
          click(label),
        ]);
        assert.equal(reply.status(), 200, label + " failed");
      }
      const capture = async (label) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, (go ? "go" : "node") + "-" + label + ".png"),
          });
      };
      await click("Open project");
      await click("Choose folder…");
      await click("View module ticket");
      await click("Edit fields");
      await click("Configure name");
      await page.getByLabel("Minimum length").fill("5");
      await click("Apply settings");
      await click("Review changes");
      await click("Apply changes");
      await click("Done");
      await click("Project tools");
      await click("Schema migration");
      await migration("Preview migration", "preview");
      await page.getByLabel(recordId + " · name", { exact: true }).fill("fixed");
      assert.doesNotMatch(await page.locator("dialog").last().innerText(), /hidden/);
      await checkRecordId(page, recordId, 1440);
      await capture("field-correction");
      await migration("Review corrections", "preview");
      await button("Apply backfill").waitFor();
      assert.equal(count(), 0);
      await page.emulateMedia({ colorScheme: go ? "dark" : "light", reducedMotion: "reduce" });
      for (const width of [1440, 860, 768, 480, 320]) {
        await page.setViewportSize({ width, height: width === 320 ? 640 : 920 });
        if (width < 768) await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
        assert.ok(await page.locator(".backfill").evaluate((el) => el.scrollWidth <= el.clientWidth));
        await capture("field-review-" + width);
        await checkRecordId(page, recordId, width);
      }
      await page.setViewportSize({ width: 320, height: 700 });
      await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
      await checkRecordId(page, recordId, 320);
      await capture("field-review-320-forced");
      await page.emulateMedia({ forcedColors: "none", colorScheme: "light", reducedMotion: "no-preference" });
      await page.setViewportSize({ width: 320, height: 640 });
      await page.getByLabel("Operator ID").fill("operator");
      await page.getByRole("checkbox", { name: /backup/ }).check({ force: true });
      await migration("Apply backfill", "apply");
      await page.getByText(/1 record updated/).waitFor();
      assert.equal(count(), 1);
      // Drop the response after the real commit. Recover that attempt by
      // ID with no second POST, including after a complete document reload.
      async function loseResponse(label, reload) {
        let sends = 0;
        const drop = async (route) => {
          sends++;
          const response = await route.fetch({ timeout: commandTimeout });
          assert.equal((await response.json()).status, "complete");
          await route.abort("failed");
        };
        await page.route("**/fields/apply", drop);
        await button(label).press("Enter");
        await button("Check status").waitFor({ timeout: commandTimeout });
        await capture(label === "Apply revision" ? "revision-lost" : "transform-lost");
        const panel = page.locator("dialog.field-flow");
        assert.match(await panel.innerText(), reload ? /ledger \/ ticket/ : /ledger \/ Schema revision/);
        const mismatched = async (route) => {
          const id = route.request().postDataJSON().id;
          return route.fulfill({ json: {
            id,
            kind: reload ? "revision" : "fields",
            target: reload ? "ledger" : "ticket",
            status: "complete",
            applied: 55,
          } });
        };
        await page.route("**/fields/status", mismatched);
        if (reload) await page.reload();
        else await click("Check status");
        await panel.getByText(/No matching receipt/).waitFor();
        assert.match(await panel.innerText(), reload ? /ledger \/ ticket/ : /ledger \/ Schema revision/);
        await page.unroute("**/fields/status", mismatched);
        await click("Check status");
        return async () => {
          assert.equal(sends, 1);
          await page.unroute("**/fields/apply", drop);
        };
      }
      await migration("Review revision", "revision");
      const boundaries = page.locator("dialog.field-flow details.revision-safety");
      await button("Apply revision").waitFor();
      assert.equal(await boundaries.count(), 1, "Explain transaction scope before asking for approval");
      assert.equal(await boundaries.getAttribute("open"), null);
      await boundaries.locator("summary").press("Enter");
      const guidance = await boundaries.innerText();
      assert.match(guidance, /SQLite/);
      assert.match(guidance, /one database transaction/);
      assert.match(guidance, go ? /schema changes and revision history/ : /record checks and revision history/);
      assert.match(guidance, /outside the database transaction/);
      assert.match(guidance, /Check status/);
      assert.doesNotMatch(guidance, /PostgreSQL|MongoDB|MySQL/);
      assert.ok(await boundaries.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      assert.ok(await button("Apply revision").isDisabled());
      assert.equal(count(), 1, "Opening help cannot dispatch a write");
      const lastExplanation = boundaries.locator("dd").last();
      await lastExplanation.evaluate((e) => e.scrollIntoView({ block: "end", behavior: "instant" }));
      assert.ok(await lastExplanation.evaluate((e) => {
        const box = e.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth + 1 && box.bottom <= innerHeight + 1;
      }));
      await capture("revision-safety-320");
      await boundaries.locator("summary").press("Space");
      await page.getByRole("checkbox", { name: /backup/ }).check({ force: true });
      const revisionSentOnce = await loseResponse("Apply revision", false);
      await page.getByText(/Revision verified/).waitFor();
      await revisionSentOnce();
      run(root, "migrate", "verify");
      await click("Done");
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      await page.setViewportSize({ width: 1200, height: 860 });
      await click("Project tools");
      await click("Schema migration");
      await click("Fill missing values");
      await page.getByRole("button", { name: /^Destination field/ }).click();
      await page.getByRole("option", { name: /alias/ }).click();
      await page.getByRole("button", { name: /^Fill from/ }).click();
      await page.getByRole("option", { name: /name/ }).click();
      await migration("Preview fill", "preview");
      await button("Apply backfill").waitFor();
      assert.doesNotMatch(await page.locator("dialog").last().innerText(), /hidden/);
      await page.getByLabel("Operator ID").fill("operator");
      await page.getByRole("checkbox", { name: /backup/ }).check();
      await migration("Apply backfill", "apply");
      await page.getByText(/3 records updated/).waitFor();
      assert.equal(count(), 4);
      const rows = db
        .prepare(go ? "SELECT * FROM kp_records" : "SELECT * FROM kp_documents WHERE collection='ticket'")
        .all();
      for (const row of rows) {
        const value = JSON.parse(Object.values(row).find((v) => typeof v === "string" && v.startsWith("{")));
        assert.equal(value.alias, value.name);
      }
      await click("Done");
      await click("Project tools");
      await click("Schema migration");
      await click("Cancel");
      await click("Console");
      await click("Backups & restore");
      await click("Create backup");
      await click("Back up test.db");
      await page.getByText(/Backup verified/).waitFor();
      await click("Console");
      await click("Migrations & backfills");
      await click("Review fields");
      await click("Transform values");
      await page.getByRole("button", { name: /^Change field/ }).click();
      await page.getByRole("option", { name: /alias/ }).click();
      await page.getByLabel("Match exactly", { exact: true }).fill("hidden");
      await page.getByLabel("Replace with", { exact: true }).fill("Listed");
      await page.keyboard.press("Escape");
      await click("Keep editing");
      assert.equal(await page.getByLabel("Match exactly", { exact: true }).inputValue(), "hidden");
      await migration("Preview changes", "preview");
      await button("Apply backfill").waitFor();
      assert.equal(count(), 4);
      await page.getByText(/2 to update/).waitFor();
      await click("Back");
      assert.equal(await page.getByLabel("Replace with", { exact: true }).inputValue(), "Listed");
      await page.setViewportSize({ width: 320, height: 720 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      assert.ok(await page.locator(".backfill").evaluate((el) => el.scrollWidth <= el.clientWidth));
      await capture("transform-320");
      await migration("Preview changes", "preview");
      await page.getByLabel("Operator ID").fill("operator");
      await page.getByRole("checkbox", { name: /backup/ }).check({ force: true });
      const transformSentOnce = await loseResponse("Apply backfill", true);
      await page.getByText(/2 records updated/).waitFor();
      await transformSentOnce();
      await capture("transform-recovered");
      assert.equal(count(), 6);
      const result = db
        .prepare(
          go
            ? "SELECT data AS doc FROM kp_records"
            : "SELECT payload AS doc FROM kp_documents WHERE collection='ticket'",
        )
        .all()
        .map((r) => JSON.parse(r.doc));
      assert.equal(result.filter((r) => r.alias === "Listed" && r.name === "hidden").length, 2);
      assert.equal(result.filter((r) => r.alias === "fixed").length, 1);
      await click("Done");
      await page.setViewportSize({ width: 1440, height: 920 });
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      await page.reload();
      await page.getByRole("heading", { name: /^Migration history/ }).waitFor();
      await page
        .getByText(/2 updated · 1 unchanged/)
        .first()
        .waitFor();
      await click("View receipt");
      await page.getByText("Recovery point", { exact: true }).waitFor();
      assert.doesNotMatch(await page.locator("dialog").last().innerText(), /hidden|Listed/);
      await capture("migration-receipt");
      const drawer = page.locator("dialog.migration-receipt");
      assert.equal(await drawer.evaluate((el) => Math.round(el.getBoundingClientRect().right)), 1440);
      for (const width of [768, 320]) {
        await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
        await page.setViewportSize({ width, height: 720 });
        if (width === 320) await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
        assert.ok(await drawer.evaluate((el) => el.scrollWidth <= el.clientWidth));
        await capture("migration-receipt-" + width);
      }
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      await page.setViewportSize({ width: 1440, height: 920 });
      await click("Restore copy");
      await page.getByLabel("New database name").fill("rehearsal");
      await click("Review restore");
      await click("Restore rehearsal");
      await page.getByText(/Restored rehearsal/).waitFor();
      const state = path.join(
        tmp,
        "private",
        require("node:crypto").createHash("sha256").update(fs.realpathSync(root)).digest("hex"),
      );
      const profile = JSON.parse(fs.readFileSync(path.join(state, "settings.json"))).profiles.find(
        (r) => r.name === "rehearsal",
      );
      const restored = require("better-sqlite3")(profile.uri, { readonly: true, fileMustExist: true });
      try {
        const before = restored
          .prepare(
            go
              ? "SELECT data AS doc FROM kp_records"
              : "SELECT payload AS doc FROM kp_documents WHERE collection='ticket'",
          )
          .all()
          .map((r) => JSON.parse(r.doc));
        assert.equal(before.filter((r) => r.alias === "hidden").length, 2);
        assert.equal(count(), 6);
      } finally {
        restored.close();
      }
      assert.deepEqual(errors, []);
    },
  );
