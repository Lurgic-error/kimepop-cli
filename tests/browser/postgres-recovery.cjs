// S04.15. Each scenario owns its cluster, generated service and GUI home.
// Set KP_PRIVATE_PG_BIN to the directory holding initdb, postgres and pg_ctl.
// The harness never takes an operator's database URL or application directory.
const test = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const host = require("../../gui/server");
const prepare = require("../fixtures/postgres-recovery.cjs");

for (const runtime of ["node", "go"])
  test(
    runtime + " PostgreSQL recovers an interrupted revision after restart without losing service records",
    {
      skip: !process.env.KP_PRIVATE_PG_BIN || !process.env.KIMEPOP_GO || !process.env.KIMEPOP_GUI_TEST_GO,
      timeout: 720000,
    },
    async (t) => {
      const go = runtime === "go";
      const db = await prepare(t, runtime);
      const { baseline, workspace, preserved } = db;
      const browser = await browserType.launch();
      t.diagnostic(
        browserType.name() + " " + browser.version() + " · reduced motion, light, dark and forced colors",
      );
      const requests = [],
        lookups = [],
        errors = [];
      let server, page;
      const button = (name) => page.getByRole("button", { name, exact: true }).first();
      const dialog = () => page.locator("dialog[open]").last();
      async function closeHost() {
        await page?.close();
        await server?.close();
        page = server = null;
      }
      t.after(async () => {
        await closeHost();
        await browser.close();
      });
      async function open(role, view = "migrations") {
        await page?.close();
        db.connect(role);
        server ??= await host({ port: "0", chooseFolder: async () => db.root });
        const origin = "http://127.0.0.1:" + server.address().port;
        page = await browser.newPage({
          viewport: { width: 1440, height: 920 },
          reducedMotion: "reduce",
          colorScheme: "light",
        });
        page.setDefaultTimeout(50000);
        const chosen = await page.request.post(origin + "/choose", { data: {}, headers: { Origin: origin } });
        assert.equal(chosen.status(), 200);
        const { session } = await chosen.json();
        page.on("pageerror", (e) => errors.push(e.name));
        page.on("request", (req) => {
          if (req.method() !== "POST") return;
          const route = new URL(req.url()).pathname;
          if (route === "/fields/apply") requests.push(req.postDataJSON().id);
          if (route === "/fields/status") lookups.push(req.postDataJSON().id);
          if (route === "/indexes" && req.postDataJSON().action === "apply") errors.push("unexpected index write");
        });
        const route = view === "indexes" ? "indexes&module=claim" : "migrations";
        await page.goto(origin + "/?view=" + route + "#project=" + session);
        if (view === "migrations") await page.getByRole("searchbox", { name: "Search dictionary" }).waitFor();
        else await button("Inspect database").waitFor();
      }
      async function capture(label, width = 1440) {
        await page.setViewportSize({ width, height: width === 320 ? 700 : 920 });
        await page.emulateMedia({
          colorScheme: width === 768 ? "dark" : "light",
          forcedColors: width === 320 ? "active" : "none",
        });
        await page.evaluate((w) => {
          document.documentElement.style.fontSize = w === 320 ? "200%" : "";
        }, width);
        assert.ok(
          !/private-test-|synthetic-shared|kp_owner|kp_denied|kp_reader|postgres(ql)?:\/\//i.test(
            await page.locator("body").innerText(),
          ),
          "Private values must stay off the review screen",
        );
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, runtime + "-" + label + ".png"),
            mask: [page.locator(".repair-list strong")],
            maskColor: "#d6d9df",
          });
        assert.ok(
          await page.evaluate(
            () =>
              document.documentElement.scrollWidth <= innerWidth + 1 &&
              [...document.querySelectorAll("dialog[open]")].every((d) => d.scrollWidth <= d.clientWidth + 1),
          ),
          "Page and dialogs must fit at " + width,
        );
        assert.ok(
          await page.evaluate(() =>
            [...document.querySelectorAll("dialog[open] footer, dialog[open] .data-actions")].every((group) => {
              const boxes = [...group.querySelectorAll("button")].map((el) => el.getBoundingClientRect());
              return boxes.every((a) => boxes.every((b) => a.top !== b.top || a.height === b.height));
            }),
          ),
          "Peer actions on a row must match height",
        );
      }
      async function compare(title, label, detail) {
        const trigger = button("Compare versions");
        await trigger.press("Enter");
        const drawer = page.getByRole("dialog", { name: "Schema comparison" });
        await drawer.getByText(title, { exact: true }).waitFor();
        if (detail) assert.ok(detail.test(await drawer.innerText()), "Expected comparison details for " + title);
        if (label === "reader") assert.ok((await drawer.innerText()).includes("Insufficient permission"));
        if (label === "denied") assert.ok(!/\d+ records? checked/.test(await drawer.innerText()));
        await capture(label);
        await page.keyboard.press("Escape");
        await drawer.waitFor({ state: "hidden" });
        assert.ok(await trigger.evaluate((el) => el === document.activeElement));
      }
      async function approval(pending) {
        await button("Review schema").click();
        const commit = button("Apply revision");
        const backup = page.getByRole("checkbox", { name: /backup/ });
        await commit.waitFor();
        assert.ok(await commit.isDisabled());
        assert.ok(/2 records checked/.test(await dialog().innerText()));
        assert.equal(await button("Rename revision").count(), pending ? 0 : 1);
        if (pending) await capture("resume");
        else {
          assert.ok((await dialog().innerText()).includes("claim.priority"));
          await capture("review-dark", 768);
          await capture("review-compact", 320);
          await backup.focus();
          await page.keyboard.press("Space");
          assert.ok(await commit.isEnabled());
          await commit.focus();
          await capture("review-compact-confirm", 320);
          assert.ok(
            await commit.evaluate((el) => {
              const box = el.getBoundingClientRect();
              return (
                document.activeElement === el &&
                box.left >= 0 &&
                box.top >= 0 &&
                box.bottom <= innerHeight + 1 &&
                box.right <= innerWidth + 1
              );
            }),
            "The confirmation must remain reachable at 320px and 200% text",
          );
          await backup.press("Space");
          assert.ok(await commit.isDisabled());
          await capture("review");
        }
        await backup.press("Space");
        assert.ok(await commit.isEnabled());
        await commit.click();
        await button("Check status").waitFor({ timeout: 100000 });
        assert.ok(/Outcome unknown/.test(await dialog().innerText()));
        assert.equal(await commit.count(), 0);
        await capture(pending ? "lost-response" : "interrupted");
        const response = page.waitForResponse((r) => r.url().endsWith("/fields/status"));
        await button("Check status").click();
        assert.equal((await response).status(), 200);
        assert.ok(lookups.at(-1) && lookups.at(-1) === requests.at(-1), "Lookup must use the same receipt");
      }

      await db.pauseWrite();
      const startingIndexes = await db.indexes();
      await open("kp_reader");
      const readonly = await db.preview();
      assert.equal(readonly.count, 2);
      assert.equal(readonly.applyPermission, "restricted");
      assert.ok(!readonly.id);
      await assert.rejects(
        workspace.migrations.apply({ id: readonly.id, kind: readonly.kind, confirmed: true }),
        /confirm/i,
      );
      await compare("Source changes to review", "reader", /2 records checked/);
      await button("Review schema").click();
      await dialog()
        .getByText(/Read-only review/)
        .waitFor();
      assert.equal(await button("Apply revision").count(), 0);
      await capture("read-only");
      await preserved(baseline);
      await open("kp_denied");
      await assert.rejects(db.preview(), /permission/i);
      await compare("Read permission required", "denied");
      await preserved(baseline);
      assert.equal(await db.writeAttempts(), 0);
      assert.equal(requests.length, 0);
      t.diagnostic("Read-only and denied accounts have no approval. Neither sent a write.");

      await open("kp_owner");
      await approval(false);
      await button("Check saved state").waitFor();
      const reload = page.waitForResponse((r) => r.url().endsWith("/fields/status"));
      await page.reload();
      assert.equal((await reload).status(), 200);
      await button("Check saved state").waitFor();
      assert.ok(lookups.at(-1) === requests[0]);
      assert.equal(requests.length, 1);
      assert.equal(await db.writeAttempts(), 1);
      const revisions = db.files();
      assert.equal(revisions.length, 2);
      assert.ok(isDeepStrictEqual(await db.indexes(), startingIndexes), "Failed transaction left index changes");
      await preserved(baseline);
      await db.resume();
      await closeHost();
      await db.restart();
      await open("kp_owner");
      const receipt = (id) => workspace.migrations.status({ id }).status;
      assert.equal(receipt(requests[0]), "unconfirmed");
      await compare("Pending revisions", "pending", /1 applied · 1 pending/);
      await preserved(baseline);
      t.diagnostic(
        "Failed database write rolled back. Reopened host and restarted PostgreSQL retain one pending file.",
      );

      // Commit once, drop the browser response, and reconcile the saved receipt.
      let delivered;
      await page.route(
        "**/fields/apply",
        async (route) => {
          const result = await route.fetch({ timeout: 95000 });
          delivered = result.status();
          await route.abort("failed");
        },
        { times: 1 },
      );
      await approval(true);
      await dialog()
        .getByText(/Revision verified/)
        .waitFor();
      assert.equal(delivered, 200);
      assert.equal(requests.length, 2);
      assert.ok(requests[0] !== requests[1], "A fresh approval requires a new receipt");
      assert.equal(receipt(requests[0]), "unconfirmed");
      assert.equal(receipt(requests[1]), "complete");
      assert.ok(isDeepStrictEqual(db.files(), revisions), "The retry must reuse the saved revision byte-for-byte");
      const final = await db.history();
      assert.equal(final.versions.length, 2);
      if (go) assert.equal(final.journal.length, 2);
      for (const key of ["versions", "journal"])
        assert.ok(
          baseline[key].every((old) => final[key].some((row) => isDeepStrictEqual(row, old))),
          "A new revision must leave every earlier " + key + " entry intact",
        );
      await preserved(final);
      await capture("verified");
      await button("Done").click();
      t.diagnostic("Pending file applied once. A dropped success response was resolved by its receipt.");

      const fill = await db.backfill();
      assert.equal(fill.changes, 2);
      assert.equal(fill.issues.length, 0);
      assert.ok(fill.id);
      await button("Review fields").click();
      await button("Fill missing values").click();
      const picker = page.getByRole("button", { name: /^Destination field/ });
      await picker.press("Enter");
      await page.keyboard.press("Escape");
      assert.ok(await picker.evaluate((el) => el === document.activeElement));
      await picker.click();
      await page.getByRole("option", { name: /^notes/ }).click();
      await button("Preview fill").click();
      await dialog().getByText("Choose or enter a value.", { exact: true }).waitFor();
      assert.ok((await picker.innerText()).includes("notes"));
      await page.getByLabel("Value", { exact: true }).fill("reviewed");
      await button("Preview fill").click();
      await button("Apply backfill").waitFor();
      assert.ok(await button("Apply backfill").isDisabled());
      assert.ok(/2 to update · 0 unchanged/.test(await dialog().innerText()));
      await capture("preview-fill");
      await page.keyboard.press("Escape");
      await button("Keep editing").click();
      await button("Apply backfill").waitFor();
      assert.equal(await dialog().locator(".repair-list strong").count(), 2);
      await page.keyboard.press("Escape");
      await button("Discard corrections").click();
      assert.equal(requests.length, 2);
      await preserved(final);
      t.diagnostic("Backfill preview identified two changes. Cancellation preserved all values.");

      async function blockedIndex(label, pattern) {
        const plan = await db.index("plan");
        assert.ok(plan.issues.some((issue) => pattern.test(issue)));
        assert.ok(!plan.id);
        await assert.rejects(db.index("apply", plan.id));
        await open("kp_owner", "indexes");
        await button("Inspect database").click();
        const result = page.locator(".index-results");
        await result.getByText("Resolve issues first", { exact: true }).waitFor();
        assert.equal(await button("Review migration").count(), 0);
        await capture(label);
      }
      if (go) {
        await db.sql("CREATE INDEX kp_recovery_drift ON kp_records(version)");
        try {
          await assert.rejects(db.preview(), /drift/i);
          await compare("Catalog check failed", "drift");
        } finally {
          await db.sql("DROP INDEX kp_recovery_drift");
        }
      } else {
        // Node creates managed physical indexes in its own approved operation.
        const add = await db.index("plan");
        assert.ok(add.id);
        const installed = await db.index("apply", add.id);
        const name = installed.active.find((i) => !i.unique).name;
        assert.match(name, /^kp_[a-z0-9_]{12,60}$/);
        await db.sql("ALTER INDEX " + name + " RENAME TO original_rating_index");
        try {
          await db.sql("CREATE INDEX " + name + " ON kp_documents(record)");
          await blockedIndex("drift", /changed outside/i);
          await db.sql("DROP INDEX " + name);
        } finally {
          await db.sql("ALTER INDEX original_rating_index RENAME TO " + name);
        }
      }
      await preserved(final);
      const cleanIndexes = await db.indexes();
      assert.equal(cleanIndexes.length, startingIndexes.length + 1, "Expected one new managed rating index");
      const saved = workspace.read().design.modules.find((m) => m.name === "claim");
      await db.save((m) => {
        if (go) {
          const code = m.fields.find((f) => f.name === "code");
          code.options = { ...code.options, unique: true };
        } else m.behavior.indexes = [db.ratingIndex, { fields: { code: 1, active: 1 }, options: { unique: true } }];
      });
      if (go) {
        await assert.rejects(db.preview(), /duplicate.*unique/i);
        await open("kp_owner");
        await compare("Duplicate values block uniqueness", "duplicates");
      } else {
        await blockedIndex("duplicates", /duplicate/i);
        const blocked = await db.backfill();
        assert.ok(blocked.issues.some((issue) => /duplicate combination/i.test(issue)));
        assert.ok(!blocked.id);
      }
      await preserved(final);
      assert.ok(isDeepStrictEqual(await db.indexes(), cleanIndexes), "A blocked review changed the index catalog");
      await db.save((m) => {
        m.fields = saved.fields;
        m.behavior = saved.behavior;
      });
      assert.ok((await db.preview()).verified);
      t.diagnostic("Catalog drift and duplicate uniqueness each blocked approval without changing stored data.");

      await closeHost();
      await db.restart();
      await open("kp_owner");
      await compare("Saved revisions match", "restart", /2 applied · 0 pending/);
      assert.equal(receipt(requests[1]), "complete");
      assert.ok(isDeepStrictEqual(db.files(), revisions));
      assert.ok(isDeepStrictEqual(await db.indexes(), cleanIndexes));
      await db.reread();
      await preserved(final);
      assert.equal(requests.length, 2);
      assert.deepEqual(errors, []);
      t.diagnostic(
        db.checkpoints() +
          " full data and history checks. Reopened service denied restricted reads and returned both original records.",
      );
    },
  );
