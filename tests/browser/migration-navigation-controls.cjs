const { test } = require("node:test");
const assert = require("node:assert/strict");
const { databaseControls, button } = require("../fixtures/database-controls.cjs");

test(
  "a failed comparison can return to the connection, retry, or prepare a cancellable offline revision",
  { timeout: 130000 },
  async (t) => {
    const { page, dialog, app, errors, open, enter, waitFor, press, reply, shot, run } =
      await databaseControls(t, "go", { database: "postgres", cohort: "comparison" });
    const before = (await app.request("/project")).revision;
    const diff = () => JSON.parse(run(["migrate", "diff", "--json"]));
    const original = diff();
    assert.equal(original.operations.length, 219);
    const writes = [];
    page.on("request", (r) => {
      if (r.method() !== "POST") return;
      const p = new URL(r.url()).pathname;
      if (
        p === "/apply" ||
        (p.startsWith("/fields/") && p !== "/fields/revision") ||
        (p === "/database" && r.postDataJSON().action === "commit")
      )
        writes.push(p);
    });
    await open("migrations", "Compare versions");
    const service = app.origin + "/fields/revision";
    let failures = 0;
    await page.route(service, async (route) => {
      const request = route.request().postDataJSON();
      if (request.fileOnly) return route.fallback();
      failures++;
      await route.abort("failed");
    });
    await press("Compare versions");
    await waitFor(/Comparison unavailable/, dialog);
    await enter("Check connection", "connections", dialog);
    await enter("Back to migrations", "migrations");
    await press("Review schema", page.locator("main"));
    await enter("Configure connection", "connections", dialog);
    await enter("Back to migrations", "migrations");
    await press("Review schema", page.locator("main"));
    await press("Check again", dialog);
    await button(dialog, "Prepare offline revision").waitFor();
    assert.equal(failures, 4);
    await page.unroute(service);
    const plan = await reply("/fields/revision", () => press("Prepare offline revision", dialog));
    assert.equal(plan.kind, "source");
    assert.equal(plan.operations.length, original.operations.length);
    const first = dialog.locator(".revision-list summary").first();
    await first.waitFor();
    const label = await first.innerText();
    assert.ok(label);
    await press("Next operations", dialog);
    assert.notEqual(await first.innerText(), label);
    await button(dialog, "Previous operations").click();
    assert.equal(await first.innerText(), label);
    await press("Rename revision", dialog);
    await press("Cancel", dialog);
    await button(dialog, "Rename revision").waitFor();
    await press("Rename revision", dialog);
    const input = dialog.getByLabel("Revision name", { exact: true });
    assert.equal(await input.inputValue(), plan.name);
    await input.fill("draft-review");
    await input.press("Escape");
    await press("Keep editing", dialog);
    assert.equal(await input.inputValue(), "draft-review");
    await press("Cancel", dialog);
    await press("Discard name", dialog);
    await waitFor(plan.file, dialog);
    await shot("revision-name-discard");
    await press("Cancel", dialog);
    await dialog.waitFor({ state: "hidden" });
    const fields = page
      .locator("section")
      .filter({ has: page.getByRole("searchbox", { name: "Search dictionary" }) });
    const row = fields.locator(".data-row").first();
    const originalField = await row.innerText();
    await press("Next fields", fields);
    assert.notEqual(await row.innerText(), originalField);
    await press("Previous fields", fields);
    assert.equal(await row.innerText(), originalField);
    assert.equal(
      await row
        .locator("button")
        .first()
        .evaluate((b) => b === document.activeElement),
      true,
    );
    assert.deepEqual(diff(), original);
    assert.equal((await app.request("/project")).revision, before);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  },
);

test("an offline revision superseded by a second review never publishes, and a lost final checkpoint recovers the file once", async (t) => {
  const path = require("node:path");
  const fs = require("node:fs");
  const { page, dialog, app, errors, open, press, waitFor, reply, shot, run, root, directory } =
    await databaseControls(t, "go", { database: "postgres" });
  const diff = () => JSON.parse(run(["migrate", "diff", "--json"])).operations;
  assert.ok(diff().length > 0);
  const writes = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url() === app.origin + "/fields/apply") writes.push(r.postDataJSON().id);
  });
  await open("connections", "Prepare offline revision");
  const first = await reply("/fields/revision", () => press("Prepare offline revision"));
  const { revision } = await app.request("/project");
  const competing = await app.request("/fields/revision", {
    revision,
    wholeProject: true,
    name: "another-plan",
    fileOnly: true,
  });
  assert.notEqual(competing.id, first.id);
  await reply("/fields/apply", () => press("Create revision file", dialog), 422);
  assert.ok(diff().length > 0);
  const approved = await reply("/fields/revision", () => press("Review again", dialog));
  assert.ok(approved.id && approved.id !== first.id);
  const checkpoint = path.join(directory(), "migrations", approved.id + ".json");
  const rename = fs.renameSync;
  let refusals = 0;
  let saved;
  // A real source file is published. Only finalizing its private receipt
  // fails, after the durable "pending" entry exists.
  try {
    fs.renameSync = function (from, to) {
      if (to === checkpoint && fs.existsSync(checkpoint)) {
        refusals++;
        throw Object.assign(Error("private test checkpoint unavailable"), { code: "EIO" });
      }
      return rename.apply(this, arguments);
    };
    saved = await reply("/fields/apply", () => press("Create revision file", dialog));
  } finally {
    fs.renameSync = rename;
  }
  assert.equal(refusals, 1);
  assert.equal(saved.id, approved.id);
  assert.equal(saved.status, "unconfirmed");
  assert.equal(JSON.parse(fs.readFileSync(checkpoint)).status, "pending");
  const file = path.join(root, "migrations", approved.file);
  const bytes = fs.readFileSync(file);
  await waitFor("Outcome unknown", dialog);
  await shot("unconfirmed-revision");
  await Promise.all([page.waitForEvent("load"), press("Check saved state", dialog)]);
  await button(page, "Prepare offline revision").waitFor();
  assert.equal(await dialog.count(), 0);
  await press("Review migrations");
  await waitFor(/Outcome unknown/, page.locator(".data-page"));
  await press("View receipt");
  await waitFor(approved.id, dialog);
  assert.deepEqual(writes, [first.id, approved.id]);
  assert.equal(fs.readFileSync(file).equals(bytes), true);
  assert.deepEqual(diff(), []);
  assert.deepEqual(errors, []);
});

test("an unregistered saved number blocks a stale revision and comparison opens only its number preview", async (t) => {
  const path = require("node:path");
  const fs = require("node:fs");
  const { page, dialog, root, app, errors, open, press, waitFor, reply, shot, sqlite, state } =
    await databaseControls(t, "go", {
      prepare({ run, root }) {
        const env = {
          DATABASE_URL: path.join(root, "review.db"),
          DB_DRIVER: "sqlite",
          KIMEPOP_MIGRATION_ACTOR: "test",
        };
        const cli = (...args) => run(args, { env });
        cli("m", "ticket", "-f", "name:string!,serial:sequence(gapless)");
        cli("migrate", "create", "baseline");
        cli("migrate", "apply");
        cli("m", "team", "-f", "name:string");
      },
    });
  const { revision } = await state();
  const backup = await app.request("/database", { action: "prepare", revision, operation: "backup" });
  assert.equal(
    (await app.request("/database", { action: "commit", id: backup.id, confirmed: true, revision })).status,
    "complete",
  );
  const directory = path.join(root, "migrations");
  const files = fs.readdirSync(directory);
  const submitted = [];
  page.on("request", (r) => {
    if (r.method() !== "POST") return;
    const p = new URL(r.url()).pathname;
    if (p === "/fields/apply" || p === "/numbers/apply") submitted.push([p, r.postDataJSON().id]);
  });
  await open("migrations", "Compare versions");
  const plan = await reply("/fields/revision", () => press("Review schema", page.locator("main")));
  assert.equal(plan.kind, "revision");
  assert.ok(plan.id);
  const apply = button(dialog, "Apply revision");
  await apply.waitFor();
  assert.ok(await apply.isDisabled());
  // A concurrent import missed the number register after the operator
  // opened the plan. The write must repeat the checks against real rows.
  const row = {
    _id: "TKT-0001",
    ticketId: "TKT-0001",
    version: 1,
    name: "private ticket",
    serial: "1",
    metadata: { keep: 1 },
  };
  const db = sqlite();
  try {
    db.prepare("INSERT INTO kp_records VALUES ('ticket',?,1,?)").run(row._id, JSON.stringify(row));
  } finally {
    db.close();
  }
  await dialog.getByRole("checkbox", { name: "I have a backup and paused writes" }).check();
  const result = await reply("/fields/apply", () => apply.press("Enter"));
  assert.equal(result.status, "rejected");
  assert.equal(result.id, plan.id);
  await waitFor("No changes were applied.", dialog);
  await reply("/fields/revision", () => press("Review again", dialog), 422);
  await waitFor(/backfill the saved numbers/i, dialog);
  await press("Done", dialog);
  await dialog.waitFor({ state: "hidden" });
  const comparison = await reply("/fields/revision", () => press("Compare versions"));
  assert.equal(comparison.finding, "numbering");
  await waitFor("Numbering needs a backfill", dialog);
  await press("Backfill numbers", dialog);
  await button(dialog, "Sequence field · ticket.serial").waitFor();
  const preview = await reply("/numbers/preview", () => press("Preview backfill", dialog));
  assert.equal(preview.target, "ticket.serial");
  await waitFor("TKT-0001", dialog);
  assert.equal(await dialog.locator(".record-id").count(), 1);
  assert.ok(await button(dialog, "Apply backfill").isDisabled());
  assert.doesNotMatch(await dialog.innerText(), /private ticket/);
  await shot("number-review");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(submitted, [["/fields/apply", plan.id]]);
  assert.deepEqual(fs.readdirSync(directory), files);
  const check = sqlite();
  try {
    assert.equal(check.prepare("SELECT count(*) AS n FROM kp_audit").get().n, 0);
    assert.ok(
      check.prepare("SELECT data FROM kp_records WHERE id=?").get(row._id).data === JSON.stringify(row),
    );
  } finally {
    check.close();
  }
  assert.deepEqual(errors, []);
});
