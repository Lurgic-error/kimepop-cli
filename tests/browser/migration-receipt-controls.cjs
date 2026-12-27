const test = require("node:test");
const assert = require("node:assert/strict");
const { host } = require("../fixtures/source-history.cjs");
const { controls, button } = require("../fixtures/operation-controls.cjs");

async function desk(t, root) {
  const app = await host(root);
  t.after(() => app.close());
  const ui = await controls(t, app);
  const { page, dialog, press, open } = ui;
  const posts = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url() === app.origin + "/fields/apply") posts.push(r.postDataJSON().id);
  });
  const check = async (label, apply = false, status = 200) => {
    const path = apply ? "/fields/apply" : "/fields/revision";
    const [res] = await Promise.all([
      page.waitForResponse((r) => r.url() === app.origin + path && r.request().method() === "POST", {
        timeout: 130000,
      }),
      press(label),
    ]);
    assert.equal(res.status(), status);
    if (status === 200) return { data: await res.json(), request: res.request().postDataJSON() };
  };
  const failRead = async (label) => {
    let drops = 0;
    await page.route(
      app.origin + "/fields/revision",
      async (route) => {
        assert.equal(route.request().method(), "POST");
        drops++;
        await route.abort("failed");
      },
      { times: 1 },
    );
    await press(label);
    await button(dialog, "Check again").waitFor();
    assert.equal(drops, 1);
  };
  const supersede = async (plan) => {
    // A separate operator's fresh preview invalidates this tab's approval.
    const newer = await app.request("/fields/revision", plan.request);
    assert.ok(newer.id && newer.id !== plan.data.id);
  };
  await open("migrations", "Refresh history");
  return { ...ui, app, posts, check, failRead, supersede };
}

for (const runtime of ["go", "node"])
  test(
    runtime + " retry cleanup keeps active receipts when read, cancel and obsolete approval paths overlap",
    { timeout: 150000 },
    async (t) => {
      const { root, keys, add } = await require("../fixtures/receipt-maintenance.cjs")(t, runtime);
      const { app, dialog, errors, press, posts, check, failRead, supersede } = await desk(t, root);
      const original = keys();
      assert.deepEqual(original, [1, 1, 9999999999]);
      await failRead("Review receipts");
      const retry = await check("Check again");
      assert.equal(retry.data.count, 2);
      await press("Review removal", dialog);
      await press("Cancel", dialog);
      await dialog.waitFor({ state: "hidden" });
      assert.deepEqual(posts, []);
      assert.deepEqual(keys(), original);
      const plan = await check("Review receipts");
      await press("Review removal", dialog);
      await supersede(plan);
      await check("Remove 2 receipts", true, 422);
      await dialog.getByText("No receipts were removed.").waitFor();
      assert.deepEqual(keys(), original);
      const revised = await check("Review again");
      assert.ok(revised.data.id !== plan.data.id);
      await press("Review removal", dialog);
      add(1, 1, "changed");
      const conflict = await check("Remove 2 receipts", true);
      assert.equal(conflict.data.status, "rejected");
      assert.equal(conflict.data.id, revised.data.id);
      assert.deepEqual(keys(), original);
      const final = await check("Review again");
      await press("Review removal", dialog);
      const done = await check("Remove 2 receipts", true);
      assert.equal(done.data.status, "complete");
      assert.deepEqual(keys(), [9999999999]);
      await press("Done", dialog);
      const { entries } = await app.request("/database", { action: "migration-history" });
      assert.deepEqual(
        entries.map((r) => [r.id, r.kind, r.status]),
        [
          [final.data.id, "receipts", "complete"],
          [revised.data.id, "receipts", "rejected"],
        ],
      );
      assert.deepEqual(posts, [plan.data.id, revised.data.id, final.data.id]);
      assert.deepEqual(errors, []);
    },
  );

test(
  "Go maintenance revokes superseded previews, confirms the next batch and keeps one audit row per repair",
  {
    timeout: 170000,
    skip: process.env.KP_OPERATIONS_LIVE !== "1" || !process.env.KIMEPOP_GUI_TEST_GO,
  },
  async (t) => {
    const { root, sql, addDefault } = await require("../fixtures/database-care.cjs")(t);
    const { page, dialog, app, press, check, failRead, supersede, posts, errors } = await desk(t, root);
    const confirm = async () => {
      await dialog.getByLabel("Operator ID", { exact: true }).fill("local-review");
      await dialog.getByRole("checkbox", { name: "I have a backup and paused writes" }).check();
    };
    const audit = async () => (await sql("SELECT count(*) n FROM kp_audit"))[0].n;
    const task = "Review repair for claim.source";
    await failRead("Inspect database");
    await check("Check again");
    await check(task);
    await check("Back");
    assert.equal(posts.length, 0);
    const plan = await check(task);
    await confirm();
    await supersede(plan);
    await check("Clear 1 link", true, 422);
    assert.equal(await audit(), 0);
    await check("Review again");
    const reviewed = await check(task);
    await confirm();
    await sql("UPDATE kp_records SET version=2 WHERE id='first-private'");
    const conflict = await check("Clear 1 link", true);
    assert.equal(conflict.data.status, "rejected");
    assert.equal(await audit(), 0);
    await sql("UPDATE kp_records SET version=1 WHERE id='first-private'");
    await check("Review again");
    const corrected = await check(task);
    await confirm();
    const saved = await check("Clear 1 link", true);
    assert.equal(saved.data.status, "complete");
    const next = await check("Review next batch");
    assert.ok(next.data.repairs.includes("claim.source"));
    const cleared = await check(task);
    assert.equal(cleared.data.count, 0);
    assert.equal(cleared.data.id, undefined);
    await dialog.getByText("Nothing to change in this batch.").waitFor();
    await press("Done", dialog);
    assert.equal(await audit(), 1);
    addDefault();
    await page.reload();
    await check("Inspect database");
    const defaults = await check("Review backfill for claim.category");
    await confirm();
    const repaired = await check("Fill 2 values", true);
    assert.equal(repaired.data.applied, 2);
    const remaining = await check("Review next batch");
    assert.ok(remaining.data.backfills.includes("claim.category"));
    const complete = await check("Review backfill for claim.category");
    assert.equal(complete.data.count, 0);
    assert.equal(complete.data.id, undefined);
    await dialog.getByText("Nothing to change in this batch.").waitFor();
    await press("Done", dialog);
    assert.equal(await audit(), 3);
    assert.equal(
      (
        await sql(
          "SELECT count(*) n FROM kp_records WHERE module='claim' AND json_extract(data,'$.category')='general'",
        )
      )[0].n,
      2,
    );
    assert.deepEqual(posts, [plan.data.id, reviewed.data.id, corrected.data.id, defaults.data.id]);
    const { entries } = await app.request("/database", { action: "migration-history" });
    assert.deepEqual(
      entries.map((r) => [r.kind, r.status]),
      [
        ["backfill", "complete"],
        ["repair", "complete"],
        ["repair", "rejected"],
      ],
    );
    assert.deepEqual(errors, []);
  },
);
