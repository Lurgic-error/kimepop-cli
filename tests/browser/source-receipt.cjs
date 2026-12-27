const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { sourceEditor } = require("./fixture-editor.cjs");

async function start(t, runtime, tracked = true) {
  const ctx = await sourceEditor(t, runtime, {
    database: "sqlite",
    fields: tracked ? "label:string!,serial:sequence(gapless)" : undefined,
  });
  const { page, main, visit, top, root } = ctx;
  page.setDefaultTimeout(12000);
  const dialog = page.locator("dialog[open]").last();
  const b = (name, scope = dialog) => scope.getByRole("button", { name, exact: true });
  const post = (route) =>
    page.waitForResponse((r) => new URL(r.url()).pathname === route && r.request().method() === "POST", {
      timeout: 60000,
    });
  const send = async (route, trigger, status = 200) => {
    const [r] = await Promise.all([post(route), trigger.press("Enter")]);
    assert.equal(r.status(), status, route + " status");
    return r;
  };
  const writes = [],
    lookups = [],
    db = [];
  page.on("request", (r) => {
    const p = new URL(r.url()).pathname;
    if (!["/apply", "/apply/status"].includes(p)) {
      if (/^\/(numbers|fields|database|migrate)(?:\/|$)/.test(p)) db.push(p);
      return;
    }
    (p === "/apply" ? writes : lookups).push(r.postDataJSON().id);
  });
  await visit("fields&module=shipment");
  const add = async (name, n = 3) => {
    await b("Add field", main).click();
    const input = main.getByLabel("Field name " + n, { exact: true });
    await input.fill(name);
    await input.press("Tab");
  };
  const fieldNames = () =>
    ctx.project
      .read()
      .design.modules.find((m) => m.name === "shipment")
      .fields.map((f) => f.name);
  const plan = async () => {
    const response = await send("/review", b("Review changes", top));
    await b("Apply changes").waitFor();
    return (await response.json()).id;
  };
  const stale = path.join(root, "test-only-change.txt");
  return { ...ctx, dialog, b, writes, lookups, db, add, send, plan, stale, fieldNames };
}

for (const runtime of process.env.KIMEPOP_GUI_TEST_GO ? ["go", "node"] : ["node"]) {
  test(runtime + " checks one pending apply twice and cancels it before any source changes", async (t) => {
    const { page, initial, project, b, add, send, writes, lookups, plan, dialog, db, snapshot } = await start(
      t,
      runtime,
    );
    await add("destination");
    const id = await plan();
    await page.route("**/apply", (r) => r.abort("failed"), { times: 1 });
    await b("Apply changes").click();
    await dialog.getByText(/Outcome unknown/).waitFor();
    for (let i = 0; i < 2; i++) {
      const result = await send("/apply/status", b("Check status"));
      assert.equal((await result.json()).state, "ready");
      await b("Cancel pending apply").waitFor();
    }
    await snapshot("waiting");
    await send("/apply/cancel", b("Cancel pending apply"));
    await dialog.getByText(/did not run/).waitFor();
    assert.deepEqual(writes, [id]);
    assert.deepEqual(lookups, [id, id]);
    assert.equal(project.read().revision, initial.revision);
    assert.deepEqual(db, []);
  });

  test(
    runtime + " preserves newer field edits as a portable draft after confirming a lost source reply",
    async (t) => {
      const {
        page,
        main,
        top,
        initial,
        project,
        b,
        add,
        send,
        writes,
        lookups,
        plan,
        dialog,
        fieldNames,
        db,
        snapshot,
        narrow,
      } = await start(t, runtime);
      await add("destination");
      const id = await plan();
      let applied;
      await page.route(
        "**/apply",
        async (r) => {
          applied = (await r.fetch({ timeout: 50000 })).status();
          return r.abort("failed");
        },
        { times: 1 },
      );
      await b("Apply changes").press("Enter");
      await b("Check status").waitFor({ timeout: 60000 });
      assert.equal(applied, 200);
      const saved = project.read().revision;
      assert.notEqual(saved, initial.revision);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await add("internalNotes", 4);
      await send("/apply/status", b("Check source status", top));
      await b("Save draft").waitFor();
      assert.ok(await b("Save draft").evaluate((button) => button === document.activeElement));
      assert.match(await dialog.innerText(), /later browser edits/);
      await narrow();
      await snapshot("later-draft");
      const visible = await b("Save draft").evaluate((button) => {
        const panel = button.closest(".body").getBoundingClientRect();
        const field = button.getBoundingClientRect();
        return field.top >= panel.top && field.bottom <= Math.min(innerHeight, panel.bottom);
      });
      assert.ok(visible, "Keep draft recovery above the backup path at 320px with enlarged text");
      const heights = await Promise.all(
        ["Save draft", "Reopen project"].map((name) => b(name).evaluate((button) => button.offsetHeight)),
      );
      assert.equal(heights[0], heights[1]);
      assert.match(await dialog.innerText(), /Backups of changed and removed files/);
      const [download] = await Promise.all([page.waitForEvent("download"), b("Save draft").click()]);
      assert.equal(download.suggestedFilename(), "fielddesk.kimepop.json");
      const bytes = fs.readFileSync(await download.path(), "utf8");
      assert.deepEqual(
        JSON.parse(bytes).modules[0].fields.map((f) => f.name),
        ["label", "serial", "destination", "internalNotes"],
      );
      assert.equal(bytes.includes(id), false);
      assert.deepEqual(fieldNames(), ["label", "serial", "destination"]);
      assert.equal(project.read().revision, saved);
      assert.deepEqual(writes, [id]);
      assert.deepEqual(lookups, [id]);
      assert.deepEqual(db, []);
      await b("Done").click();
      assert.equal(await main.getByLabel("Field name 4", { exact: true }).inputValue(), "internalNotes");
    },
  );

  for (const tracked of [false, true]) {
    const action = tracked ? "Backfill numbers" : "Schema migration";
    test(runtime + " opens " + action + " only for its saved target", async (t) => {
      const { b, add, send, writes, plan, dialog, db, fieldNames, project, stale, snapshot } = await start(
        t,
        runtime,
        tracked,
      );
      await add("destination");
      const id = await plan();
      await send("/apply", b("Apply changes"));
      await b(action).waitFor();
      const saved = project.read().revision;
      if (!tracked) {
        fs.writeFileSync(stale, "edit made on disk\n", { flag: "wx" });
        await send("/review", b("Review source restore"), 422);
        await b("Close review").press("Enter");
        await b("Review source restore").waitFor();
        assert.ok(await b("Review source restore").evaluate((e) => e === document.activeElement));
        assert.equal(fs.readFileSync(stale, "utf8"), "edit made on disk\n");
        fs.unlinkSync(stale);
        assert.equal(project.read().revision, saved);
        assert.equal(await b("Backfill numbers").count(), 0);
      } else {
        assert.equal(
          await b("Review source restore").count(),
          0,
          "A sequence cannot be restored as an ordinary field",
        );
      }
      await b(action).click();
      await b(tracked ? "Preview backfill" : "Preview migration").waitFor();
      await b(tracked ? "Sequence field · shipment.serial" : "Module · shipment").waitFor();
      await snapshot(tracked ? "number-target" : "migration-target");
      await b("Cancel").press("Enter");
      await dialog.waitFor({ state: "hidden" });
      assert.equal(project.read().revision, saved);
      assert.deepEqual(fieldNames(), ["label", tracked ? "serial" : "weight", "destination"]);
      assert.deepEqual(writes, [id]);
      assert.deepEqual(db, []);
    });
  }

  test(
    runtime +
      " retries a rejected source check from the same project revision and preserves a competing file",
    async (t) => {
      const { b, main, initial, project, send, stale, snapshot, dialog, db, writes } = await start(
        t,
        runtime,
      );
      const open = b("Project tools", main);
      await open.click();
      fs.writeFileSync(stale, "edit made on disk\n", { flag: "wx" });
      if (runtime === "go") {
        const format = b("Format specifications");
        await send("/review", format, 422);
        await b("Close review").press("Enter");
        await format.waitFor();
        assert.ok(await format.evaluate((e) => e === document.activeElement));
      }
      await send("/review", b("Run doctor"), 422);
      await b("Keep editing").click();
      const again = b("Review again", main);
      await again.waitFor();
      await snapshot("refused");
      assert.equal(fs.readFileSync(stale, "utf8"), "edit made on disk\n");
      fs.unlinkSync(stale);
      assert.equal(project.read().revision, initial.revision);
      const accepted = await send("/review", again);
      assert.equal(accepted.request().postDataJSON().task, "doctor");
      assert.equal(accepted.request().postDataJSON().revision, initial.revision);
      await b("Done").waitFor();
      assert.match(await dialog.innerText(), /passed/i);
      await b("Done").press("Enter");
      assert.equal(await again.count(), 0);
      assert.equal(project.read().revision, initial.revision);
      assert.deepEqual(writes, []);
      assert.deepEqual(db, []);
    },
  );
}
