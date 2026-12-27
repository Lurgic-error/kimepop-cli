const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");
const { controls, lab, button } = require("../fixtures/operation-controls.cjs");
test(
  "Check status clears a recovered read failure only after the original receipt bytes are available",
  { timeout: 70000 },
  async (t) => {
    const ctx = await lab(t, { node: true });
    const id = await ctx.submit("run", { task: "integrity" });
    const receipt = await ctx.completed(id);
    const file = path.join(ctx.stateDir, "operations.json");
    const copy = file + ".held";
    const original = fs.readFileSync(file);
    const { page, open, press, errors, shot } = await controls(t, ctx);
    await open("jobs", "Run task");
    const warning = page.getByRole("alert").filter({ hasText: "Private storage unavailable" });
    const check = button(warning, "Check status");
    async function refresh(name, scope, pointer = false) {
      const [r] = await Promise.all([
        page.waitForResponse(
          (r) => r.url() === ctx.origin + "/operations" && r.request().postDataJSON().action === "status",
        ),
        pointer ? button(scope, name).click() : press(name, scope),
      ]);
      assert.equal(r.status(), 200);
      const state = await r.json();
      assert.equal(state.runs.length, 1);
      assert.equal(state.runs[0].id, receipt.id);
      return state.storageError;
    }
    fs.renameSync(file, copy);
    try {
      assert.equal(await refresh("Refresh", page.locator(".ops-page")), true);
      await check.waitFor();
      assert.equal(await refresh("Check status", warning), true);
      await check.waitFor();
      await shot("history-outage");
      for (const [width, forcedColors] of [[768, "none"], [320, "none"], [320, "active"]]) {
        await page.setViewportSize({ width, height: 620 });
        await page.emulateMedia({ colorScheme: "dark", forcedColors });
        await page.evaluate((zoom) => { document.documentElement.style.fontSize = zoom; }, width === 320 ? "200%" : "");
        await check.focus();
        await warning.scrollIntoViewIfNeeded();
        assert.ok(await warning.evaluate((alert) => {
          const rect = alert.getBoundingClientRect();
          const editor = document.getElementById("editor").getBoundingClientRect();
          return rect.top >= editor.top && rect.bottom <= editor.bottom + 1;
        }), "The full storage warning and action fit in the content area");
        assert.ok(await check.evaluate((b) => {
          const rect = b.getBoundingClientRect();
          return document.activeElement === b && b.scrollWidth <= b.clientWidth + 1 &&
            rect.left >= 0 && rect.right <= innerWidth + 1 && rect.top >= 0 && rect.bottom <= innerHeight &&
            b.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        }), "The status check remains readable and reachable");
        await shot("history-outage-" + width + "-" + forcedColors);
      }
      fs.writeFileSync(file, "{", { flag: "wx", mode: 0o600 });
      assert.equal(await refresh("Check status", warning, true), true);
      await check.waitFor();
      assert.equal(fs.readFileSync(file, "utf8"), "{", "An incomplete file must not be rewritten on read");
    } finally {
      fs.renameSync(copy, file);
    }
    const failed = await refresh("Check status", warning);
    assert.equal(fs.readFileSync(file).equals(original), true);
    assert.equal(failed, false, "A successful read of the same history should clear a read-only outage");
    await warning.waitFor({ state: "hidden" });
    await shot("history-available");
    assert.equal((await ctx.status()).storageError, false);
    assert.deepEqual(errors, []);
  },
);

test(
  "receipt recovery never clears a failed checkpoint or turns it into a confirmed rejection",
  { timeout: 70000 },
  async (t) => {
    const ctx = await lab(t, { node: true });
    const prior = await ctx.submit("run", { task: "integrity" });
    await ctx.completed(prior);
    const original = await ctx.status();
    const file = path.join(ctx.stateDir, "operations.json");
    const copy = file + ".held";
    const bytes = fs.readFileSync(file);
    const id = await ctx.reserve("schedule");
    const rename = fs.renameSync;
    let blocked = 0;
    const fault = t.mock.method(fs, "renameSync", (from, to) => {
      if (to === file) {
        blocked++;
        throw Error("Fixture cannot save receipt");
      }
      return rename(from, to);
    });
    try {
      await ctx.call(
        "schedule",
        { id, task: "integrity", minutes: 37, version: original.version + 1, prepared: true },
        422,
      );
    } finally {
      fault.mock.restore();
    }
    assert.equal(blocked, 1);
    assert.equal((await ctx.status()).storageError, true);
    assert.equal((await ctx.call("lookup", { id })).state, "unknown");
    fs.renameSync(file, copy);
    try {
      assert.equal((await ctx.status()).storageError, true);
    } finally {
      fs.renameSync(copy, file);
    }
    const state = await ctx.status();
    assert.equal(state.storageError, true);
    assert.equal(state.schedules.length, 0);
    assert.equal((await ctx.call("lookup", { id })).state, "unknown");
    assert.ok(fs.readFileSync(file).equals(bytes));
  },
);

test(
  "stale mark-read refresh and two checks of an unsent operation preserve the original event",
  { timeout: 75000 },
  async (t) => {
    const ctx = await lab(t, { node: true });
    await ctx.submit("notify", { events: ["success", "failure"] });
    await ctx.completed(await ctx.submit("run", { task: "integrity" }));
    const first = await ctx.status();
    const [item] = first.inbox;
    assert.ok(item && !item.read);
    const { page, open, dialog, press, observe, requestFor, shot, errors } = await controls(t, ctx);
    await open("events", "Event settings");
    const row = page.locator(".ops-item").filter({ hasText: "File verification · Passed" });
    const alert = page.locator(".ops-message");
    await button(row, "Mark read").waitFor();
    // Another legitimate settings change leaves this tab with an older revision.
    await ctx.submit("notify", { events: ["success", "failure", "domain"] });
    await press("Mark read", row);
    await alert.getByText(/Settings changed/).waitFor();
    assert.ok(!(await ctx.status()).inbox[0].read);
    await observe("status", () => press("Refresh", alert));
    await button(page, "Open server").waitFor();
    const packets = [];
    await page.route(ctx.origin + "/operations", async (route) => {
      if (!requestFor(route.request(), "read")) return route.continue();
      packets.push(route.request().postDataJSON());
      await route.abort("failed");
    });
    await press("Mark read", row);
    await alert.getByText(/Outcome unknown/).waitFor();
    for (let i = 0; i < 2; i++) {
      const lookup = await observe("lookup", () => press("Check status", alert));
      assert.equal(lookup.id, packets[0].id);
      await alert.getByText(/No submission received/).waitFor();
    }
    assert.equal(packets.length, 1);
    assert.deepEqual(packets[0].ids, [item.id]);
    await press("Cancel unsent request", alert);
    await shot("unreceived");
    const blocked = await observe("cancelUnreceived", () => press("Block delivery", dialog));
    assert.equal(blocked.id, packets[0].id);
    await alert.getByText(/Late delivery is blocked/).waitFor();
    await ctx.call("read", packets[0], 422);
    assert.equal((await ctx.call("lookup", { id: packets[0].id })).state, "cancelled");
    assert.equal((await ctx.status()).inbox.filter((x) => !x.read && x.id === item.id).length, 1);
    await page.unroute(ctx.origin + "/operations");
    const finished = await observe("read", () => press("Mark read", row));
    assert.notEqual(finished.id, packets[0].id);
    assert.deepEqual(finished.ids, [item.id]);
    await row.getByText("Read", { exact: true }).waitFor();
    assert.equal((await ctx.status()).inbox.filter((x) => x.read && x.id === item.id).length, 1);
    assert.deepEqual(errors, []);
  },
);

test(
  "failed verification opens the affected run details and retains its private receipt",
  { timeout: 75000 },
  async (t) => {
    const ctx = await lab(t, { node: true });
    const bytes = Buffer.from("First local version");
    await ctx.submit("upload", { name: "content.txt", type: "text/plain", data: bytes.toString("base64") });
    const [file] = (await ctx.status()).files;
    const local = path.join(ctx.stateDir, "blobs", file.id);
    fs.writeFileSync(local, Buffer.from("Incomplete copy"));
    const id = await ctx.submit("run", { task: "integrity" });
    const receipt = await ctx.completed(id, "Failed");
    assert.match(receipt.message, /missing or changed/);
    const { page, open, dialog, press, copied, close, errors, shot } = await controls(t, ctx);
    await open("jobs", "Run task");
    const alert = page.getByRole("alert").filter({ hasText: receipt.message });
    await press("Details", alert);
    assert.ok((await dialog.innerText()).includes(receipt.message));
    await copied(button(dialog, "Copy run ID"), id);
    await shot("damaged-copy");
    await close();
    fs.writeFileSync(local, bytes);
    const fixed = await ctx.submit("run", { task: "integrity" });
    await ctx.completed(fixed);
    await page.reload();
    await button(page, "Run task").waitFor();
    assert.equal(await alert.count(), 0);
    assert.deepEqual(
      (await ctx.status()).runs.map((r) => [r.id, r.status]),
      [
        [fixed, "Passed"],
        [id, "Failed"],
      ],
    );
    assert.deepEqual(errors, []);
  },
);
