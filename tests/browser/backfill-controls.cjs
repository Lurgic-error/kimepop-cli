const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: pause } = require("node:timers/promises");
const migrationHistory = require("../../gui/migration-history");
const { project, open } = require("./fixture-admin-actions.cjs");

const focused = (control) => control.evaluate((el) => el === document.activeElement);
const button = (scope, name) => scope.getByRole("button", { name, exact: true });

// Hold a real response until the document reloads. The host receives the
// request and persists its result, while the tab still sees a pending send.
async function holdReply(page, url) {
  const received = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route(
    url,
    async (route) => {
      try {
        const response = await route.fetch({ timeout: 20000 });
        received.resolve(response.ok() ? await response.json() : { error: response.status() });
      } catch (error) {
        received.resolve({ error: error.name });
      }
      await release.promise;
      await route.abort("failed").catch((error) => {
        if (!/Route is already handled/.test(error.message)) throw error;
      });
    },
    { times: 1 },
  );
  return { result: received.promise, release: release.resolve };
}

async function series(t, runtime, { tracking = true, alternate = false } = {}) {
  const go = runtime === "go";
  const { root, run, env } = project(t, runtime);
  if (alternate) run("m", "notice", "-f", "name:string!,serial:sequence(gapless)");
  run("m", "ticket", "-f", "name:string!,serial:sequence" + (tracking ? "(gapless)" : ""));
  let db;
  if (tracking) {
    if (go) {
      run("migrate", "create", "baseline");
      run("migrate", "apply");
    } else {
      execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, env, stdio: "pipe" });
    }
    db = require("better-sqlite3")(env.DATABASE_URL);
    t.after(() => db.close());
  }
  const id = "TKT-0001";
  const seed = () => {
    const data = JSON.stringify({ _id: id, ticketId: id, version: 1, name: "Private fixture", serial: "1" });
    db.prepare(
      go
        ? "INSERT INTO kp_records VALUES ('ticket',?,1,?)"
        : "INSERT INTO kp_documents VALUES ('ticket',?,?)",
    ).run(id, data);
  };
  const history = () =>
    db
      .prepare(
        go
          ? "SELECT id,json_extract(event,'$.actor.userId') actor,json_extract(event,'$.reason') reason FROM kp_audit"
          : "SELECT json_extract(payload,'$.recordId') id,json_extract(payload,'$.actorId') actor,json_extract(payload,'$.reason') reason FROM kp_documents WHERE collection='_number_register' AND json_extract(payload,'$.kind')='allocation'",
      )
      .all();
  const { page, origin, shot } = await open(t, root);
  const dialog = page.locator("dialog.backfill[open]");
  const footer = (name) => button(dialog.locator("footer"), name);
  const launcher = button(page, "Project tools");
  const launch = async () => {
    await launcher.press("Enter");
    await button(page.getByRole("dialog", { name: "Project tools" }), "Backfill numbers").press("Enter");
    await dialog.waitFor();
  };
  const preview = async (code = 200) => {
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url() === origin + "/numbers/preview"),
      footer("Preview backfill").press("Enter"),
    ]);
    assert.equal(response.status(), code);
    assert.equal(response.request().postDataJSON().target, "ticket.serial");
    if (code === 200) return response.json();
  };
  const recovery = () =>
    page.evaluate(() => {
      const key = "kimepop.numberReview." + new URLSearchParams(location.hash.slice(1)).get("project");
      return sessionStorage.getItem(key);
    });
  const requests = [];
  page.on("request", (request) => {
    if (request.url().startsWith(origin + "/numbers/")) {
      requests.push({ path: new URL(request.url()).pathname, body: request.postDataJSON() });
    }
  });
  const capture = async (name) => {
    const fit = await dialog.evaluate((el) => {
      const actions = [...el.querySelectorAll("footer button")];
      return {
        fits: [el, el.querySelector(".body"), ...actions].every((n) => n.scrollWidth <= n.clientWidth + 1),
        equal: new Set(actions.map((n) => n.offsetHeight)).size === 1,
      };
    });
    assert.deepEqual(fit, { fits: true, equal: true }, name);
    await shot("backfill-" + runtime + "-" + name);
  };
  return {
    db,
    page,
    origin,
    run,
    id,
    seed,
    history,
    launch,
    preview,
    requests,
    recovery,
    dialog,
    launcher,
    footer,
    capture,
  };
}

async function reviewed(t, runtime, actor, options) {
  const ctx = await series(t, runtime, options);
  const { id, seed, history, launch, preview, dialog, footer, recovery, requests } = ctx;
  seed();
  await launch();
  if (options?.alternate) {
    await button(dialog, "Sequence field · notice.serial").click();
    await dialog.getByRole("option", { name: "ticket.serial", exact: true }).press("Enter");
    assert.equal(await focused(button(dialog, "Sequence field · ticket.serial")), true);
  }
  const plan = await preview();
  assert.ok(plan.id);
  assert.equal(plan.changes, 1);
  assert.deepEqual(
    plan.rows.map((row) => row.id),
    [id],
  );
  await dialog.getByLabel("Operator ID").fill(actor);
  const applyButton = footer("Apply backfill");
  assert.equal(await applyButton.isDisabled(), true);
  await dialog.getByRole("checkbox", { name: /backup/ }).press("Space");
  assert.equal(await applyButton.isEnabled(), true);
  assert.deepEqual(history(), []);
  const checkHistory = () => assert.deepEqual(history(), [{ id, actor, reason: "Number backfill" }]);
  const verified = async () => {
    assert.equal(await recovery(), null);
    assert.deepEqual(
      requests.map((req) => req.path),
      ["/numbers/preview", "/numbers/apply", "/numbers/status", "/numbers/status"],
    );
    assert.ok(requests.slice(1).every((request) => request.body.id === plan.id));
    checkHistory();
  };
  return { ...ctx, plan, applyButton, checkHistory, verified };
}

for (const runtime of ["go", "node"]) {
  const options = { timeout: 100000, skip: runtime === "go" && !process.env.KIMEPOP_GO };
  test(
    runtime + " backfill explains missing tracking and returns to Project tools without a database call",
    options,
    async (t) => {
      const { page, dialog, footer, launcher, launch, requests, capture } = await series(t, runtime, {
        tracking: false,
      });
      await launch();
      await dialog.getByText(/enable gapless numbering or reservations/).waitFor();
      assert.equal(await footer("Preview backfill").count(), 0);
      await capture("no-tracking");
      await footer("Done").press("Enter");
      await dialog.waitFor({ state: "hidden" });
      assert.deepEqual(requests, []);
      assert.equal(await focused(launcher), true);
      assert.equal(await page.locator("dialog[open]").count(), 0);
      await page.setViewportSize({ width: 320, height: 670 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      const menu = button(page, "Project navigation");
      await menu.click();
      await button(page.getByRole("dialog", { name: "Project builder" }), "Project tools").click();
      await button(page.getByRole("dialog", { name: "Project tools" }), "Backfill numbers").click();
      await dialog.getByText(/enable gapless numbering or reservations/).waitFor();
      await footer("Done").scrollIntoViewIfNeeded();
      await capture("no-tracking-mobile");
      await footer("Done").click();
      await dialog.waitFor({ state: "hidden" });
      assert.equal(await focused(menu), true);
      assert.deepEqual(requests, []);
    },
  );

  test(
    runtime + " backfill distinguishes an empty series from a changed source and closes without writes",
    options,
    async (t) => {
      const { page, run, history, launch, preview, dialog, footer, launcher, capture, requests } =
        await series(t, runtime);
      await launch();
      await page.setViewportSize({ width: 768, height: 810 });
      const empty = await preview();
      assert.deepEqual(empty.rows, []);
      assert.ok(!empty.id);
      await dialog.getByText("No records in this series.").waitFor();
      assert.equal(await dialog.getByRole("table").count(), 0);
      assert.equal(await footer("Apply backfill").count(), 0);
      await capture("empty");
      const reviewName = await page.getByRole("dialog", { name: "Review backfill", exact: true }).count();
      await page.setViewportSize({ width: 1440, height: 920 });
      await footer("Done").click();
      await dialog.waitFor({ state: "hidden" });
      await launch();
      run("m", "shipment", "-f", "name:string!");
      await preview(422);
      await dialog
        .getByRole("alert")
        .filter({ hasText: "Project changed. Reopen it before previewing." })
        .waitFor();
      const close = footer("Close");
      await page.setViewportSize({ width: 320, height: 480 });
      await page.emulateMedia({ colorScheme: "dark" });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await close.scrollIntoViewIfNeeded();
      await capture("stale");
      const errorName = await page.getByRole("dialog", { name: "Check backfill", exact: true }).count();
      await page.setViewportSize({ width: 1440, height: 920 });
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      await close.press("Enter");
      await dialog.waitFor({ state: "hidden" });
      assert.deepEqual(
        requests.map((req) => req.path),
        ["/numbers/preview", "/numbers/preview"],
      );
      assert.deepEqual(history(), []);
      assert.deepEqual([reviewName, errorName], [1, 1], "each dialog name must follow the current heading");
      assert.equal(await focused(launcher), true);
    },
  );

  test(
    runtime + " Check status recovers one approved number after a lost reply and an unavailable lookup",
    options,
    async (t) => {
      const {
        page,
        origin,
        id,
        plan,
        recovery,
        dialog,
        footer,
        capture,
        applyButton: apply,
        checkHistory,
        verified,
      } = await reviewed(t, runtime, "check-operator");
      // Interrupt only the response. A real CLI transaction must finish first.
      let committed;
      await page.route(origin + "/numbers/apply", async (route) => {
        const response = await route.fetch();
        if (response.status() === 200) committed = await response.json();
        await route.abort("failed");
      });
      await apply.press("Enter");
      const check = footer("Check status");
      await check.waitFor();
      assert.equal(committed?.status, "complete");
      assert.ok(committed.id === plan.id && (await recovery()) === plan.id);
      assert.equal(await apply.count(), 0);
      checkHistory();
      await dialog.getByRole("alert").filter({ hasText: "The response was lost" }).waitFor();
      await capture("interrupted");
      await page.route(origin + "/numbers/status", (route) => route.abort("failed"), { times: 1 });
      await check.press("Enter");
      await dialog.getByRole("alert").filter({ hasText: "Status unavailable" }).waitFor();
      assert.ok((await recovery()) === plan.id);
      assert.equal(await apply.count(), 0);
      checkHistory();
      await page.setViewportSize({ width: 320, height: 480 });
      await page.emulateMedia({ colorScheme: "dark" });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await check.scrollIntoViewIfNeeded();
      await capture("lookup");
      const [response] = await Promise.all([
        page.waitForResponse((r) => r.url() === origin + "/numbers/status"),
        check.click(),
      ]);
      assert.equal(response.status(), 200);
      const found = await response.json();
      assert.ok(found.id === plan.id && found.status === "complete");
      assert.deepEqual(
        found.rows.map((row) => row.id),
        [id],
      );
      await dialog.getByRole("heading", { name: "Backfill complete" }).waitFor();
      await dialog.getByText("1 record updated · 0 unchanged").waitFor();
      await verified();
      await page.setViewportSize({ width: 1440, height: 920 });
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      await capture("confirmed");
      assert.equal(await page.getByRole("dialog", { name: "Backfill complete", exact: true }).count(), 1);
      await footer("Done").press("Enter");
      await dialog.waitFor({ state: "hidden" });
    },
  );

  test(
    runtime + " reload during backfill and again during lookup retains one approval and one receipt",
    options,
    async (t) => {
      const { page, origin, plan, dialog, footer, recovery, verified } = await reviewed(
        t,
        runtime,
        "reload-operator",
      );
      const apply = await holdReply(page, origin + "/numbers/apply");
      const lookup = await holdReply(page, origin + "/numbers/status");
      try {
        await footer("Apply backfill").click();
        const committed = await apply.result;
        assert.ok(committed.status === "complete" && committed.id === plan.id);
        await page.getByRole("dialog", { name: "Applying backfill", exact: true }).waitFor();
        assert.equal(await button(dialog, "Close").isDisabled(), true);
        await page.keyboard.press("Escape");
        assert.equal(await dialog.isVisible(), true);
        assert.ok((await recovery()) === plan.id);
        await page.reload();
        const reply = await lookup.result;
        assert.ok(reply.status === "complete" && reply.id === plan.id);
        await page.getByRole("dialog", { name: "Checking backfill", exact: true }).waitFor();
        assert.ok((await recovery()) === plan.id);
        await page.reload();
        await page.getByRole("dialog", { name: "Backfill complete", exact: true }).waitFor();
      } finally {
        apply.release();
        lookup.release();
      }
      await verified();
      await footer("Done").click();
      await dialog.waitFor({ state: "hidden" });
    },
  );

  test(
    runtime + " backfill stays pending during a competing write and confirms the same receipt after release",
    options,
    async (t) => {
      const { page, origin, plan, db, history, dialog, footer, recovery, capture, verified } = await reviewed(
        t,
        runtime,
        "hold-operator",
        { alternate: true },
      );
      const home = process.env.KIMEPOP_GUI_HOME;
      const dirs = fs.readdirSync(home, { withFileTypes: true }).filter((entry) => entry.isDirectory());
      assert.equal(dirs.length, 1);
      const receipts = migrationHistory(path.join(home, dirs[0].name));
      assert.deepEqual(receipts.list(), []);
      const apply = await holdReply(page, origin + "/numbers/apply");
      try {
        // Block the initial read, so a SQLite lock upgrade cannot fail midway.
        db.exec("BEGIN EXCLUSIVE");
        try {
          await footer("Apply backfill").press("Enter");
          const deadline = Date.now() + 3000;
          while (!receipts.list().length && Date.now() < deadline) await pause(20);
          assert.equal(receipts.lookup(plan.id).status, "pending");
          const [check] = await Promise.all([
            page.waitForResponse(origin + "/numbers/status"),
            page.reload(),
          ]);
          const receipt = await check.json();
          assert.ok(receipt.id === plan.id && receipt.status === "pending");
          assert.equal(receipt.target, "ticket.serial");
          assert.deepEqual(history(), []);
        } finally {
          db.exec("ROLLBACK");
        }
        await dialog.getByText("The database operation is still in progress.").waitFor();
        assert.equal(await footer("Apply backfill").count(), 0);
        assert.ok((await recovery()) === plan.id);
        await capture("pending");
        assert.equal(
          await page.getByRole("dialog", { name: "Backfill in progress", exact: true }).count(),
          1,
        );
        assert.equal(await dialog.getByRole("status").filter({ hasText: "still in progress" }).count(), 1);
        assert.equal(await dialog.getByRole("alert").count(), 0);
        assert.equal(await dialog.locator("h3").innerText(), "ticket.serial");
        assert.match(await dialog.locator(".db-target").innerText(), /catalog.*SQLite/);
        const done = await apply.result;
        assert.ok(done.status === "complete" && done.id === plan.id);
        await footer("Check status").press("Enter");
        await page.getByRole("dialog", { name: "Backfill complete", exact: true }).waitFor();
        await verified();
        assert.equal(receipts.list().length, 1);
        assert.equal(receipts.lookup(plan.id).status, "complete");
      } finally {
        apply.release();
      }
    },
  );
}
