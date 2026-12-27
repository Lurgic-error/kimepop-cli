const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { open, project } = require("./fixture-admin-actions.cjs");
const { signAccessToken } = require("../../templates/core/iam/tokens");

for (const runtime of ["go", "node"]) {
  test(
    runtime +
      " report actions preserve the selected definition across interrupted writes, stale changes and reloads",
    { timeout: 260000 },
    async (t) => {
      const { root, run, env } = project(t, runtime);
      run("m", "category", "-f", "name:string!");
      run("m", "product", "-f", "name:string!,tier:enum(gold,silver)!");
      if (runtime === "go") {
        run("migrate", "create", "baseline");
        run("migrate", "apply");
      } else {
        execFileSync(process.execPath, ["src/db.js", "migrate"], {
          cwd: root,
          env,
          stdio: "pipe",
          timeout: 60000,
        });
      }
      const { page, main, button, click, dialog, route, fill, post, start, stop, shot } = await open(t, root);
      const host = await start();
      try {
        const token = signAccessToken(
          { userId: "reporter", permissions: ["category:read", "product:read", "product:create"] },
          { secret: env.JWT_SECRET },
        );
        const create = async (tier) => {
          const result = await fetch(host + "/api/v1/products", {
            method: "POST",
            headers: { authorization: "Bearer " + token, "content-type": "application/json" },
            body: JSON.stringify({ name: "Sample " + tier, tier }),
            redirect: "error",
            signal: AbortSignal.timeout(10000),
          });
          assert.equal(result.status, 201);
        };
        await create("silver");
        await post("admin", "bearer", { token });
        const { archiveScope } = await post("admin", "describe");
        assert.ok(archiveScope);
        const report = (operation, args = {}) =>
          post("admin", "report", { module: "product", archiveScope, operation, ...args });
        const initial = await report("list");
        assert.equal(initial.active, 1);
        assert.equal(initial.reports.length, 0);

        const calls = [];
        let stopSave = true,
          stopRead = false;
        await page.route("**/admin", async (request) => {
          const { action, operation, id, module, reportId } = request.request().postDataJSON();
          if (action === "report" && operation !== "list") {
            calls.push({ operation, id, module, reportId });
            if (stopSave && operation === "save") {
              stopSave = false;
              // Refuse dispatch. Exercise a genuine missing receipt, without
              // making a retry or spoofing a saved profile.
              return request.abort("failed");
            }
            if (stopRead && operation === "run") {
              stopRead = false;
              return request.abort("failed");
            }
          }
          return request.continue();
        });
        const choose = async (name, label) => {
          await page.getByRole("button", { name: new RegExp("^" + name + " · ") }).press("Enter");
          await page.getByRole("option", { name: label, exact: true }).click();
          assert.ok(await button(name + " · " + label).evaluate((el) => el === document.activeElement));
        };
        const save = async (name) => {
          await click("New report", main);
          await fill("Report name", name);
          await choose("Module", "category");
          await choose("Module", "product");
          await choose("Group by", "tier (enum)");
          await choose("Records", "Active and archived");
          await click("Save report");
        };
        await route("reports");
        await save("Not delivered");
        await click("Check status", main);
        await button("Refresh list", main).press("Enter");
        await click("Check status", main);
        await click("Review outcome", main);
        const notice = dialog("Finish checking the report?");
        await notice.getByText("product", { exact: true }).waitFor();
        await click("Cancel", notice);
        await click("Review outcome", main);
        await click("Dismiss 1 notice", notice);
        await main.getByText("No saved reports yet.", { exact: true }).waitFor();
        const attempts = calls.filter((i) => ["save", "status"].includes(i.operation));
        assert.deepEqual(
          attempts.map((i) => i.operation),
          ["save", "status", "status"],
        );
        assert.ok(attempts[0].id && attempts.every((i) => i.id === attempts[0].id && i.module === "product"));
        assert.equal((await report("list")).version, initial.version);

        await save("Inventory by tier");
        await button("Export report", main).waitFor();
        const loaded = await report("list");
        assert.equal(loaded.reports.length, 1);
        const [{ id, definition }] = loaded.reports;
        assert.equal(definition.scope, "all");
        assert.equal(definition.group, "tier");
        assert.equal(new URL(page.url()).searchParams.get("report"), id);
        const chart = main.getByRole("list", { name: "Record counts by tier (enum)" });
        const counts = () =>
          chart
            .locator("meter")
            .evaluateAll((rows) => rows.map((m) => [m.getAttribute("aria-label"), m.min, m.value]));
        assert.deepEqual(await counts(), [["silver records", 0, 1]]);
        await create("gold");
        await button("Run again", main).press("Enter");
        await chart.locator("meter").nth(1).waitFor();
        assert.deepEqual(await counts(), [
          ["gold records", 0, 1],
          ["silver records", 0, 1],
        ]);
        await shot(runtime + "-report-refresh");
        stopRead = true;
        await click("Run again", main);
        await button("Reload reports", main).waitFor();
        assert.equal(await chart.count(), 0);
        await click("Reload reports", main);
        await chart.locator("meter").nth(1).waitFor();
        assert.equal(new URL(page.url()).searchParams.get("report"), id);

        // Change the same definition via a real second editor request. The
        // earlier confirmation must not remove the newer saved definition.
        await click("Delete report", main);
        const remove = dialog("Delete saved report?");
        await remove.getByText("Inventory by tier", { exact: true }).waitFor();
        const updated = await report("save", {
          version: loaded.version,
          reportId: id,
          definition: { ...definition, name: "Inventory reviewed" },
        });
        assert.equal(updated.state, "saved");
        await click("Delete 1 report", remove);
        await main.getByText(/report list changed/i).waitFor();
        assert.equal((await report("list")).version, updated.version);
        await click("Reload reports", main);
        await button("Saved report · product · Inventory reviewed", main).waitFor();
        const bad = new URL(page.url());
        bad.searchParams.set("report", randomUUID());
        await page.goto(bad.href).catch(() => {
          throw Error("Could not open report route");
        });
        await main.getByText("Report unavailable for this account.", { exact: true }).waitFor();
        assert.equal(await button("Delete report", main).count(), 0);
        await button("Show saved reports", main).press("Enter");
        await button("Saved report · product · Inventory reviewed", main).waitFor();
        assert.equal(new URL(page.url()).searchParams.get("report"), id);
        await click("Delete report", main);
        await remove.getByText("Inventory reviewed", { exact: true }).waitFor();
        await click("Delete 1 report", remove);
        await main.getByText("No saved reports yet.", { exact: true }).waitFor();
        const after = await report("list");
        assert.equal(after.reports.length, 0);
        assert.equal(after.active, 2);
        assert.deepEqual(
          calls.filter((i) => i.operation === "remove").map((i) => i.reportId),
          [id, id],
        );
      } finally {
        await stop();
      }
    },
  );
}
