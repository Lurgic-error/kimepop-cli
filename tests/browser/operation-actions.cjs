const test = require("node:test");
const assert = require("node:assert/strict");
const { controls, lab, go, button } = require("../fixtures/operation-controls.cjs");

for (const runtime of ["go", "node"]) {
  test(
    runtime + " console preserves the service while opening provider, setup and storage actions",
    {
      timeout: 140000,
      skip: runtime === "go" && !go,
    },
    async (t) => {
      const ctx = await lab(t, { node: runtime === "node", signed: true, localDatabase: true });
      const { page, dialog, errors, observe, dropRead, open, enter, press, shot } = await controls(t, ctx);
      const rejected = await dropRead("status");
      await open("files", "Check status");
      await rejected();
      await observe("status", () => press("Check status"));
      await button(page, "Storage settings").click();
      const limit = dialog.getByLabel("Maximum bytes per file");
      await limit.fill("1.5");
      await press("Save settings", dialog);
      await dialog.getByText("Use a whole number of bytes.", { exact: true }).waitFor();
      assert.equal((await ctx.status()).storage.limit, 524288);
      await limit.fill("24576");
      await dialog.getByLabel("Keep versions for (days)").fill("1");
      const saved = await observe("storage", () => press("Save settings", dialog));
      assert.equal(saved.limit, 24576);
      await dialog.waitFor({ state: "hidden" });
      assert.equal((await ctx.status()).storage.limit, 24576);
      await page.reload();
      await press("Storage settings");
      assert.equal(await limit.inputValue(), "24576");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await enter("Server", "server", page.locator(".ops-page"));
      await enter("Environment", "environment", page.locator(".ops-page"));
      await open("plugins", "Verify extensions");
      await enter("Server", "server", page.locator(".ops-page"));
      await enter("Connections", "connections", page.locator(".ops-page"));
      await open("jobs", "Schedule backup");
      const unavailable = await dropRead("backupTarget");
      await press("Schedule backup");
      await button(page.locator(".ops-message"), "Connections").waitFor();
      await unavailable();
      await enter("Connections", "connections", page.locator(".ops-message"));
      assert.equal((await ctx.status()).schedules.length, 0);
      await open("jobs", "Schedule backup");
      await press("Schedule backup");
      await dialog.getByLabel("Private destination name").fill("Evening");
      const minutes = dialog.getByLabel("Interval in minutes");
      await minutes.fill("121");
      await dialog.getByLabel("Snapshots to keep").fill("3");
      await press("Schedule backup", dialog);
      await dialog.getByText(/Confirm the retention/).waitFor();
      await dialog.getByRole("checkbox", { name: /After a successful backup/ }).press("Space");
      assert.equal(await minutes.inputValue(), "121");
      await shot(runtime + "-retention");
      const scheduled = await observe("schedule", () => press("Schedule backup", dialog));
      assert.equal(scheduled.minutes, 121);
      await dialog.waitFor({ state: "hidden" });
      await page.reload();
      await page.getByText("Backup · Evening", { exact: true }).waitFor();
      const { schedules } = await ctx.status();
      assert.equal(schedules.length, 1);
      assert.equal(schedules[0].minutes, 121);
      assert.equal(schedules[0].backup.keep, 3);
      assert.equal(schedules[0].backup.destination, "Evening");
      assert.equal((await ctx.project()).revision, ctx.revision);
      assert.deepEqual(errors, []);
    },
  );

  test(
    runtime + " Run task, repeat, event receipt and refresh follow one real operation at a time",
    {
      timeout: 105000,
      skip: runtime === "go" && !go,
    },
    async (t) => {
      const ctx = await lab(t, { node: runtime === "node" });
      const { page, dialog, errors, copied, observe, dropRead, open, enter, press, close, shot } =
        await controls(t, ctx);
      await open("events", "Event settings");
      await press("Event settings");
      for (const name of ["Domain events", "Successful tasks"]) {
        const line = dialog.getByRole("checkbox", { name });
        if (!(await line.isChecked())) await line.press("Space");
      }
      await press("Save settings", dialog);
      await dialog.waitFor({ state: "hidden" });
      assert.deepEqual((await ctx.status()).events.sort(), ["domain", "failure", "success"]);
      await enter("Open server", "server", page.locator(".ops-page"));
      await open("jobs", "Run task");
      await observe("status", () => press("Refresh", page.locator(".ops-page")));
      await press("Run task", page.locator(".ops-page"));
      await press("Task · Project diagnostics", dialog);
      await page.getByRole("option", { name: "File verification", exact: true }).click();
      const first = await observe("run", () => press("Run task", dialog));
      assert.equal(first.task, "integrity");
      await ctx.completed(first.id);
      const firstRow = page.locator('[data-return-key="run-' + first.id + '"]');
      await firstRow.getByText("Passed", { exact: true }).waitFor();
      await press("File verification", firstRow);
      await copied(button(dialog, "Copy run ID"), first.id);
      await press("Run again", dialog);
      const second = await observe("run", () => press("Run check", dialog));
      assert.equal(second.task, first.task);
      assert.notEqual(first.id, second.id);
      await ctx.completed(second.id);
      const state = await ctx.status();
      assert.deepEqual(
        state.runs.map((r) => r.id),
        [second.id, first.id],
      );
      await open("events", "Event settings");
      await observe("status", () => press("Refresh", page.locator(".ops-page")));
      const rows = page.locator(".ops-item").filter({ hasText: "File verification · Passed" });
      await rows.nth(1).waitFor();
      const offline = await dropRead("lookup");
      await press("View run", rows.first());
      const claim = page.locator(".ops-message");
      await button(claim, "Check status").waitFor();
      await offline();
      const checked = await observe("lookup", () => press("Check status", claim));
      assert.equal(checked.id, second.id);
      await copied(button(dialog, "Copy run ID"), second.id);
      await close();
      await shot(runtime + "-inbox");
      await press("Mark read", rows.nth(1));
      await rows.nth(1).getByText("Read", { exact: true }).waitFor();
      await page.reload();
      await rows.nth(1).getByText("Read", { exact: true }).waitFor();
      const updated = await ctx.status();
      assert.deepEqual(
        updated.runs.map((r) => r.id),
        [second.id, first.id],
      );
      assert.ok(updated.inbox.find((item) => item.run === first.id).read);
      assert.ok(!updated.inbox.find((item) => item.run === second.id).read);
      assert.deepEqual(errors, []);
    },
  );
}
