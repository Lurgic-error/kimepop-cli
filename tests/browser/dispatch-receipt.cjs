const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { controls, lab, button } = require("../fixtures/operation-controls.cjs");

test(
  "Run now links one reserved dispatch to the selected schedule and completed worker check",
  {
    timeout: 90000,
  },
  async (t) => {
    const ctx = await lab(t, { node: true });
    await ctx.submit("upload", {
      name: "sample.txt",
      type: "text/plain",
      data: Buffer.from("Local verification sample\n").toString("base64"),
    });
    for (const minutes of [600, 720])
      await ctx.submit("schedule", { worker: true, task: "integrity", minutes });
    const [other, selected] = (await ctx.status()).schedules;
    const { page, dialog, press, open, observe, requestFor, copied, close, errors } = await controls(t, ctx);
    const sends = [];
    page.on("request", (r) => {
      if (requestFor(r, "dispatch")) sends.push(r.postDataJSON().id);
    });
    await open("jobs", "Start worker");
    const row = page.locator('[data-return-key="schedule-' + selected.id + '"]');
    assert.equal(await button(row, "Run now").count(), 0);
    await press("Start worker");
    await observe("worker", () => press("Start worker", dialog));
    try {
      const [reservation, response] = await Promise.all([
        page.waitForResponse(
          (r) =>
            requestFor(r.request(), "reserveOperation") &&
            r.request().postDataJSON().operation === "dispatch",
        ),
        page.waitForResponse((r) => requestFor(r.request(), "dispatch")),
        press("Run now", row),
      ]);
      assert.equal(reservation.status(), 200);
      assert.equal(response.status(), 200);
      const { id } = await reservation.json();
      const sent = response.request().postDataJSON();
      assert.ok(id);
      assert.equal(sent.id, id);
      assert.equal(sent.prepared, true);
      assert.equal(sent.schedule, selected.id);
      assert.equal(sent.revision, ctx.revision);
      const queued = (await response.json()).schedules.find((s) => s.id === selected.id);
      assert.notEqual(queued.generation, selected.generation);
      await page.locator(".ops-table").getByText("Passed", { exact: true }).waitFor({ timeout: 20000 });

      // The receipt acknowledges a schedule change. The detached worker assigns
      // its own run ID when it claims that generation and its exact due time.
      const read = (name) => JSON.parse(fs.readFileSync(path.join(ctx.stateDir, name), "utf8"));
      const host = read("operations.json");
      assert.equal(host.receipts.filter((r) => r.id === id).length, 1);
      const schedule = host.schedules.find((s) => s.id === selected.id);
      assert.equal(schedule.generation, queued.generation);
      assert.deepEqual(
        host.schedules.find((s) => s.id === other.id),
        other,
      );
      const journal = read("worker.json");
      assert.equal(journal.cursor[selected.id].generation, schedule.generation);
      assert.equal(journal.cursor[other.id], undefined);
      assert.equal(journal.runs.length, 1);
      const [run] = journal.runs;
      assert.equal(run.schedule, sent.schedule);
      assert.equal(run.due, schedule.next);
      assert.equal(run.revision, sent.revision);
      assert.equal(run.worker, true);
      assert.equal(run.kind, "integrity");
      assert.equal(run.status, "Passed");
      assert.match(run.message, /1 saved item verified/);
      await press("Stop worker");
      await observe("worker", () => press("Stop worker", dialog));
      await button(page, "Start worker").waitFor();
      await page.reload();
      const result = page.locator('[data-return-key="run-' + run.id + '"]');
      await result.getByText("Passed", { exact: true }).waitFor();
      await press("File verification", result);
      await copied(button(dialog, "Copy run ID"), run.id);
      await close();
      assert.deepEqual(sends, [id]);
      assert.deepEqual(errors, []);
      await page.close();
      await ctx.restart();
      assert.equal((await ctx.call("lookup", { id })).state, "received");
      const saved = await ctx.status();
      assert.equal(saved.worker.status, "Stopped");
      assert.deepEqual(saved.runs, [run]);
    } finally {
      if (["Starting", "Running"].includes((await ctx.status()).worker.status))
        await ctx.submit("worker", { enabled: false });
    }
  },
);
