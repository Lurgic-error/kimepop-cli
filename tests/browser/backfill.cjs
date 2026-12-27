// Run with Playwright, generated SQLite dependencies and KIMEPOP_GO on PATH.
const test = require("node:test");
const assert = require("node:assert/strict");
const { browserType, fullTab } = require("./fixture-engine.cjs");
const fs = require("node:fs");
const path = require("node:path");
const gui = require("../../gui/server");
const { execFileSync } = require("node:child_process");

for (const go of [false, true])
  test(
    "existing " + (go ? "Go" : "Node") + " project previews, confirms and recovers a single number backfill",
    async (t) => {
      const tmp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-review-"));
      let server, browser, db;
      const previousDatabase = process.env.DATABASE_URL;
      t.after(async () => {
        // Let an in-flight CLI preview finish before removing its database.
        try {
          if (server) await new Promise((resolve) => server.close(resolve));
        } finally {
          try {
            await browser?.close();
          } finally {
            if (previousDatabase === undefined) delete process.env.DATABASE_URL;
            else process.env.DATABASE_URL = previousDatabase;
            db?.close();
            fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
          }
        }
      });
      const root = path.join(tmp, "ledger");
      const cli = go
        ? [process.env.KIMEPOP_GO || "kimepop-go"]
        : [process.execPath, require.resolve("../../bin/cli")];
      const run = (cwd, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe" });
      run(tmp, "new", "ledger", "--db", "sqlite");
      run(
        root,
        "m",
        "ticket",
        "-f",
        "name:string!,serial:sequence",
        "--statuses",
        "draft,approved,cancelled",
      );
      run(root, "m", "voucher", "-f", "name:string!,serial:sequence(gapless)");
      const dbFile = path.join(root, "test.db");
      process.env.DATABASE_URL = dbFile;
      if (go) {
        run(root, "migrate", "create", "baseline");
        run(root, "migrate", "apply");
      } else {
        execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, stdio: "pipe" });
      }
      db = require("better-sqlite3")(dbFile);
      const seed = (i, status) => {
        const id = "TKT-" + String(i + 1).padStart(4, "0");
        const row = JSON.stringify({
          _id: id,
          ticketId: id,
          version: 1,
          name: "hidden",
          status,
          serial: String(i + 1),
          metadata: { keep: 1 },
        });
        if (go) db.prepare("INSERT INTO kp_records VALUES ('ticket',?,1,?)").run(id, row);
        else db.prepare("INSERT INTO kp_documents VALUES ('ticket',?,?)").run(id, row);
      };
      ["draft", "approved", "cancelled"].forEach((status, i) => seed(i, status));
      const count = () =>
        db
          .prepare(
            go
              ? "SELECT count(*) AS n FROM kp_audit"
              : "SELECT count(*) AS n FROM kp_documents WHERE collection='_number_register' AND json_extract(payload,'$.kind')='allocation'",
          )
          .get().n;
      server = await gui({ port: "0", chooseFolder: async () => root });
      browser = await browserType.launch();
      const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const base = "http://127.0.0.1:" + server.address().port;
      const canReadClipboard = browserType.name() === "chromium";
      if (canReadClipboard)
        await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
      else {
        // WebKit and Firefox do not allow this Playwright permission grant.
        // Observe the value after the native write succeeds, without reading
        // an operator's system clipboard or faking a successful transfer.
        await page.addInitScript(() => {
          const write = navigator.clipboard.writeText.bind(navigator.clipboard);
          navigator.clipboard.writeText = async (text) => {
            await write(text);
            window.completedClipboardWrite = text;
          };
        });
      }
      await page.goto(base + "/");
      const button = (name) => page.getByRole("button", { name, exact: true }).first();
      const click = (name) => button(name).click();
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
      await page.locator(".number-settings").click();
      await page.getByLabel("Gapless numbering").check({ force: true });
      const discard = page.getByRole("dialog", { name: "Discard changes?" });
      await page.keyboard.press("Escape");
      await discard.waitFor();
      await button("Keep editing").press("Enter");
      assert.ok(await page.getByLabel("Gapless numbering").isChecked());
      for (const [name, status] of [
        ["Issue number", "approved"],
        ["Void number", "cancelled"],
      ]) {
        await page.getByRole("button", { name: new RegExp(name) }).click();
        await page.getByRole("option", { name: status, exact: true }).click();
      }
      await click("Cancel");
      await discard.waitFor();
      await click("Keep editing");
      assert.ok(await button("Issue number · approved").isVisible());
      await click("Apply numbering");
      // These actions run real generators or database commands. Give each
      // request one bounded window and check its result before inspecting UI.
      const operation = { timeout: 35000 };
      const runStep = async (label, route, { keyboard = false, status = 200 } = {}) => {
        const [response] = await Promise.all([
          page.waitForResponse(
            (r) => r.url() === base + route && r.request().method() === "POST",
            operation,
          ),
          keyboard ? button(label).press("Enter", operation) : button(label).click(operation),
        ]);
        assert.equal(response.status(), status, route);
        if (status === 200) return { request: response.request().postDataJSON(), result: await response.json() };
      };
      const preview = async (options) => {
        const { request, result } = await runStep("Preview backfill", "/numbers/preview", options);
        assert.equal(result.target, request.target);
        return result;
      };
      const review = await runStep("Review changes", "/review");
      assert.ok(review.result.id && review.result.files.length > 0);
      assert.equal(count(), 0);
      const saved = await runStep("Apply changes", "/apply");
      assert.ok(saved.request.id === review.result.id, "Saved the reviewed change");
      assert.equal(saved.result.state, "saved");
      assert.ok(saved.result.revision && saved.result.revision !== review.request.revision);
      const ticket = saved.result.design.modules.find((m) => m.name === "ticket");
      const numbering = ticket.fields.find((f) => f.name === "serial").numbering;
      assert.equal(numbering.gapless, true);
      assert.equal(numbering.reserveUntil, "approved");
      assert.equal(numbering.voidOn, "cancelled");
      assert.equal(count(), 0);
      await click("Done");
      await click("Project tools");
      await capture("tools");
      await click("Backfill numbers");
      const field = button("Sequence field · ticket.serial");
      const other = button("Sequence field · voucher.serial");
      const option = (name) => page.getByRole("option", { name, exact: true });
      const focused = (control) => control.evaluate((el) => el === document.activeElement);
      const press = (key) => page.keyboard.press(key);
      const reachable = async (control) => {
        await control.scrollIntoViewIfNeeded();
        assert.ok(
          await control.evaluate((el) => {
            const { x, y, width, height } = el.getBoundingClientRect();
            return (
              el.scrollWidth <= el.clientWidth + 1 &&
              x >= 0 &&
              y >= 0 &&
              x + width <= innerWidth + 1 &&
              y + height <= innerHeight + 1 &&
              el.contains(document.elementFromPoint(x + width / 2, y + height / 2))
            );
          }),
          (await control.getAttribute("aria-label")) || (await control.innerText()),
        );
      };
      await page.setViewportSize({ width: 320, height: 400 });
      await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await reachable(field);
      await field.press("Enter");
      assert.ok(await focused(option("ticket.serial")));
      await press("ArrowDown");
      assert.ok(await focused(option("voucher.serial")));
      assert.equal(await option("ticket.serial").getAttribute("aria-selected"), "true");
      assert.equal(await option("voucher.serial").getAttribute("aria-selected"), "false");
      await capture("short-picker");
      await reachable(option("voucher.serial"));
      await press("Escape");
      assert.ok(await focused(field));
      assert.equal(await field.getAttribute("aria-expanded"), "false");
      await press("ArrowDown");
      await press("End");
      await press("Enter");
      assert.ok(await focused(other));
      await preview({ keyboard: true });
      await page.getByText("No records in this series.").waitFor();
      assert.equal(await page.locator(".backfill h3").innerText(), "voucher.serial");
      assert.equal(await button("Apply backfill").count(), 0);
      await button("Back").press("Enter");
      await reachable(other);
      await other.click();
      assert.equal(await option("voucher.serial").getAttribute("aria-selected"), "true");
      await option("ticket.serial").click();
      assert.ok(await focused(field));
      await page.setViewportSize({ width: 1440, height: 920 });
      await page.emulateMedia({ colorScheme: "light" });
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      const noSession = await page.request.post(base + "/numbers/preview", {
        headers: { Origin: base },
        data: { target: "ticket.serial" },
      });
      assert.equal(noSession.status(), 403);
      await preview();
      await button("Apply backfill").waitFor();
      assert.equal(count(), 0);
      assert.equal(await button("Apply backfill").isDisabled(), true);
      assert.doesNotMatch(await page.locator("dialog").last().innerText(), /hidden/);
      const table = page.getByRole("table", { name: "Number register" });
      const rows = table.locator("tbody tr");
      const titles = ["Number", "Record ID", "Status", "State", "Action"];
      const headers = table.locator("th[scope=col]");
      const sort = (name) => table.getByRole("button", { name, exact: true });
      const ids = () => rows.locator(".record-id").allTextContents();
      const expected = ["TKT-0001", "TKT-0002", "TKT-0003"];
      assert.equal(await table.evaluate((el) => el.tagName), "TABLE");
      assert.equal(await headers.count(), titles.length);
      assert.equal(await table.evaluate((el) => getComputedStyle(el).fontVariantNumeric), "tabular-nums");
      assert.equal(await rows.count(), 3);
      assert.match(await table.innerText(), /3 records/);
      for (const [i, title] of titles.entries()) {
        const payload = await rows.locator("td:nth-child(" + (i + 1) + ")").allTextContents();
        const current = await ids();
        const values = expected.map((id) => payload[current.indexOf(id)]);
        for (const order of ["ascending", "descending"]) {
          await sort(title).press("Enter");
          assert.equal(await headers.nth(i).getAttribute("aria-sort"), order);
          assert.equal(await headers.locator(":scope > button:focus").count(), 1);
          const indexes = [0, 1, 2].sort(
            (a, b) =>
              values[a].localeCompare(values[b], "en", { numeric: true }) * (order === "ascending" ? 1 : -1),
          );
          assert.deepEqual(
            await ids(),
            indexes.map((index) => expected[index]),
          );
        }
      }
      const copy = table.getByRole("button", { name: "Copy record ID TKT-0002" });
      await copy.click();
      await page.getByText(/Copied TKT-0002/).waitFor();
      const copied = canReadClipboard
        ? await page.evaluate(() => navigator.clipboard.readText())
        : await page.evaluate(() => window.completedClipboardWrite);
      assert.equal(copied, "TKT-0002");
      await capture("preview");
      for (const width of [768, 560, 320]) {
        await page.setViewportSize({ width, height: width === 320 ? 640 : 840 });
        await page.emulateMedia({
          colorScheme: "dark",
          reducedMotion: "reduce",
          forcedColors: width === 560 ? "active" : "none",
        });
        if (width === 320) await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
        await sort("Number").press("Enter");
        assert.equal(await sort("Number").isVisible(), true);
        const widths = await table.evaluate((el) => {
          const heading = [...el.querySelectorAll("th button")];
          return {
            caption: el.caption.offsetHeight,
            overflow: [el, el.parentElement, ...el.querySelectorAll("th,td,button")]
              .filter((c) => c.scrollWidth > c.clientWidth + 1)
              .map((c) => [c.tagName, c.className, c.clientWidth, c.scrollWidth]),
            heights: [...new Set(heading.map((c) => c.offsetHeight))],
          };
        });
        await capture("preview-" + width);
        assert.deepEqual(widths.overflow, []);
        assert.ok(widths.caption < 70);
        assert.equal(widths.heights.length, 1);
        assert.ok(await page.locator(".backfill").evaluate((el) => el.scrollWidth <= el.clientWidth));
        await copy.press("Enter");
        await page.getByText(/Copied TKT-0002/).waitFor();
        await capture("copy-" + width);
        await button("Apply backfill").scrollIntoViewIfNeeded();
        await capture("footer-" + width);
      }
      await page.keyboard.press("Escape");
      await page.setViewportSize({ width: 1440, height: 920 });
      await page.emulateMedia({ colorScheme: "light" });
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      assert.equal(count(), 0);
      await click("Project tools");
      await click("Backfill numbers");
      await preview();
      const actor = page.getByLabel("Operator ID", { exact: true });
      const backup = page.getByRole("checkbox", { name: /backup/ });
      const apply = button("Apply backfill");
      assert.equal(await actor.inputValue(), "");
      await page.setViewportSize({ width: 320, height: 400 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await actor.fill("bad id");
      const hint = page.getByText(/Use letters, digits/);
      await reachable(actor);
      await reachable(hint);
      assert.equal(await actor.getAttribute("aria-describedby"), await hint.getAttribute("id"));
      assert.equal(await page.locator("#actor-hint").count(), 1);
      await capture("short-error");
      await press(fullTab);
      assert.ok(await focused(backup));
      await press("Space");
      assert.ok(await apply.isDisabled());
      await press("Shift+" + fullTab);
      assert.ok(await focused(actor));
      await actor.fill("fixture");
      assert.ok(await apply.isEnabled());
      await press("Enter");
      assert.equal(await actor.inputValue(), "fixture");
      assert.equal(count(), 0);
      await press("Escape");
      await discard.waitFor();
      await reachable(button("Keep editing"));
      await capture("short-discard");
      await button("Keep editing").press("Enter");
      assert.equal(await actor.inputValue(), "fixture");
      assert.ok(await backup.isChecked());
      await button("Back").press("Enter");
      await reachable(field);
      await field.press("Enter");
      await press("End");
      await press("Escape");
      assert.ok(await focused(field));
      assert.equal(await discard.count(), 0);
      await button("Cancel").press("Enter");
      await discard.waitFor();
      await press("Escape");
      assert.ok(await field.isVisible());
      await preview({ keyboard: true });
      assert.equal(await actor.inputValue(), "fixture");
      assert.ok(!(await backup.isChecked()));
      assert.ok(await apply.isDisabled());
      await backup.press("Space");
      await reachable(apply);
      await page.locator(".backfill header button").click();
      await discard.waitFor();
      await click("Keep editing");
      assert.equal(await actor.inputValue(), "fixture");
      assert.ok(await backup.isChecked());
      await reachable(apply);
      await capture("short-apply");
      const footerHeights = await page
        .locator(".backfill footer button")
        .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().height));
      assert.deepEqual(footerHeights, [footerHeights[0], footerHeights[0]]);
      assert.equal(count(), 0);
      await page.setViewportSize({ width: 1440, height: 920 });
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      const change = (serial) =>
        db
          .prepare(
            go
              ? "UPDATE kp_records SET data=json_set(data,'$.serial',?) WHERE id='TKT-0003'"
              : "UPDATE kp_documents SET payload=json_set(payload,'$.serial',?) WHERE collection='ticket' AND record='TKT-0003'",
          )
          .run(serial);
      change("2");
      await runStep("Apply backfill", "/numbers/apply", { status: 422 });
      await button("New preview").waitFor();
      assert.equal(count(), 0);
      await click("New preview");
      await preview();
      await page.getByText(/Resolve conflicts before applying/).waitFor();
      assert.equal(await button("Apply backfill").count(), 0);
      await capture("blocked");
      assert.equal(await rows.filter({ hasText: "Register" }).count(), 0);
      assert.equal(await rows.filter({ hasText: "On hold" }).count(), 2);
      change("3");
      await click("Back");
      const approved = await preview();
      assert.ok(approved.id);
      await button("Apply backfill").waitFor();
      assert.equal(await page.getByLabel("Operator ID").inputValue(), "fixture");
      await page.getByRole("checkbox", { name: /backup/ }).check({ force: true });
      let sends = 0;
      let release;
      const pending = new Promise((resolve) => (release = resolve));
      await page.route("**/numbers/apply", async (route) => {
        sends++;
        await pending;
        const result = await route.fetch(operation);
        assert.equal(result.status(), 200);
        await route.abort("failed");
      });
      // Wait for the injected network loss, not just the click. The real
      // server still has to commit the approved mutation before the abort.
      const [lost] = await Promise.all([
        page.waitForEvent("requestfailed", {
          ...operation,
          predicate: (r) => r.url() === base + "/numbers/apply" && r.method() === "POST",
        }),
        (async () => {
          try {
            await button("Apply backfill").press("Enter");
            await page.getByRole("heading", { name: "Applying backfill" }).waitFor();
            await press("Escape");
            assert.equal(await discard.count(), 0);
            assert.ok(await page.locator(".backfill header button").isDisabled());
            assert.equal(count(), 0);
          } finally {
            release();
          }
        })(),
      ]);
      assert.ok(lost.postDataJSON().id === approved.id, "Committed the exact approved preview");
      await button("Check status").waitFor();
      await page.reload();
      await page.getByText(/3 records updated/).waitFor();
      await capture("receipt");
      assert.equal(count(), 3);
      assert.equal(sends, 1);
      await click("Done");
      await click("Project tools");
      await click("Backfill numbers");
      await preview();
      await page.getByText(/Already up to date/).waitFor();
      assert.equal(count(), 3);
      await click("Done");
      seed(3, "approved");
      await click("Project tools");
      await click("Backfill numbers");
      await preview();
      await page.getByText("1 to register · 3 unchanged").waitFor();
      await actor.fill("unused-actor");
      await press("Escape");
      await button("Discard changes").press("Enter");
      assert.equal(count(), 3);
      await click("Project tools");
      await click("Backfill numbers");
      await preview();
      assert.equal(await actor.inputValue(), "");
      await sort("Action").click();
      assert.deepEqual(await ids(), ["TKT-0004", ...expected]);
      await sort("Action").press("Enter");
      assert.deepEqual(await ids(), [...expected, "TKT-0004"]);
      await capture("mixed");
      await page.getByLabel("Operator ID").fill("fixture-second");
      await page.getByRole("checkbox", { name: /backup/ }).check({ force: true });
      await page.unroute("**/numbers/apply");
      await runStep("Apply backfill", "/numbers/apply");
      await page.getByText("1 record updated · 3 unchanged").waitFor();
      assert.equal(await rows.filter({ hasText: "Unchanged" }).count(), 3);
      assert.match(await rows.filter({ hasText: "TKT-0004" }).innerText(), /Registered/);
      assert.equal(count(), 4);
      const audit = db
        .prepare(
          go
            ? "SELECT id,json_extract(event,'$.actor.userId') actor, json_extract(event,'$.reason') reason FROM kp_audit ORDER BY id"
            : "SELECT json_extract(payload,'$.recordId') id, json_extract(payload,'$.actorId') actor, json_extract(payload,'$.reason') reason FROM kp_documents WHERE collection='_number_register' AND json_extract(payload,'$.kind')='allocation' ORDER BY id",
        )
        .all();
      assert.deepEqual(
        audit,
        [...expected, "TKT-0004"].map((id, i) => ({
          id,
          actor: i === 3 ? "fixture-second" : "fixture",
          reason: "Number backfill",
        })),
      );
      await click("Done");
      assert.deepEqual(errors, []);
      if (go) {
        run(root, "migrate", "create", "tracking");
        run(root, "migrate", "apply");
        run(root, "migrate", "verify");
        // Opening a fresh session after the CLI writes the tracking migration
        // keeps the project revision check active in the last preview.
        await page.reload();
      }
      seed(9, undefined);
      db.exec(
        go
          ? "UPDATE kp_records SET data=json_remove(data,'$.status') WHERE module='ticket'"
          : "UPDATE kp_documents SET payload=json_remove(payload,'$.status') WHERE collection='ticket'",
      );
      change("0");
      db.exec(
        go
          ? "UPDATE kp_records SET data=json_remove(data,'$.serial') WHERE module='ticket' AND id='TKT-0001'"
          : "UPDATE kp_documents SET payload=json_remove(payload,'$.serial') WHERE collection='ticket' AND record='TKT-0001'",
      );
      await click("Project tools");
      await click("Backfill numbers");
      await preview();
      await page.getByText(/Resolve conflicts before applying/).waitFor();
      assert.equal(await headers.count(), 4);
      assert.equal(await sort("Status").count(), 0);
      await sort("Number").press("Enter");
      assert.deepEqual(await rows.locator("strong").allTextContents(), ["0", "2", "4", "10", "—"]);
      await sort("Number").press("Enter");
      assert.deepEqual(await rows.locator("strong").allTextContents(), ["10", "4", "2", "0", "—"]);
      assert.equal(await button("Apply backfill").count(), 0);
      await capture("missing");
      assert.equal(count(), 4);
      assert.deepEqual(errors, []);
    },
  );
