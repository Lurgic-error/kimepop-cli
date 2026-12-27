const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const setup = require("../workspace-fixture.cjs");
const linked = require("../workspace-links-fixture.cjs");
const { controls, button } = require("../fixtures/operation-controls.cjs");

const operations = "workspace&task=operations";
function privateHome(t) {
  const original = process.env.KIMEPOP_GUI_HOME;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "workspace-actions-"));
  process.env.KIMEPOP_GUI_HOME = home;
  t.after(() => {
    if (original === undefined) delete process.env.KIMEPOP_GUI_HOME;
    else process.env.KIMEPOP_GUI_HOME = original;
    fs.rmSync(home, { force: true, recursive: true });
  });
  return () => {
    const workspaces = fs.readdirSync(home).filter((name) => name.startsWith("workspace-"));
    assert.equal(workspaces.length, 1);
    return path.join(home, workspaces[0]);
  };
}
async function workspace(t, app) {
  const session = app.token || (await app.pick());
  const context = await controls(t, { origin: app.origin, session });
  const { page, requestFor, press } = context;
  const command = (verb, fields = {}) =>
    app.request("/service", { action: "operations", verb, ...fields }, 200, session);
  const calls = [];
  const match = (request, verb) =>
    requestFor(request, "operations", "/service") && request.postDataJSON().verb === verb;
  page.on("request", (request) => {
    if (requestFor(request, "operations", "/service")) calls.push(request.postDataJSON());
  });
  const requests = (verb) => calls.filter((call) => call.verb === verb);
  // Deliberately interrupt only this request. Never forge a host result.
  const miss = async (verb) => {
    let lost = 0;
    const url = app.origin + "/service";
    async function stop(route) {
      if (!match(route.request(), verb) || lost) return route.fallback();
      lost++;
      await route.abort("failed");
    }
    await page.route(url, stop);
    return async () => {
      await page.unroute(url, stop);
      assert.equal(lost, 1);
    };
  };
  const observe = async (verb, act) => {
    const [response] = await Promise.all([page.waitForResponse((r) => match(r.request(), verb)), act()]);
    assert.equal(response.status(), 200);
    return response.json();
  };
  const task = async (name, was = "Validate") => {
    await press("Task · " + was);
    await page.getByRole("option", { name, exact: true }).click();
  };
  return {
    ...context,
    command,
    session,
    requests,
    miss,
    observe,
    task,
    search: page.getByRole("searchbox", { name: "Find a service", exact: true }),
    current: page.locator(".ws-current"),
    recent: (verb) => page.getByRole("button", { name: new RegExp("^View " + verb + " from ") }).first(),
  };
}

test(
  "workspace reloads the roster, clears a no-match and recovers the exact build receipt from history",
  { timeout: 120000 },
  async (t) => {
    const app = await setup(t, "node");
    const {
      page,
      search,
      current,
      open,
      errors,
      press,
      requests,
      miss,
      observe,
      command,
      task,
      copied,
      recent,
      shot,
    } = await workspace(t, app);
    const restore = await miss("read");
    await open(operations, "Retry");
    await page.getByText("Could not load operations", { exact: true }).waitFor();
    await restore();
    await observe("read", () => press("Retry"));
    await search.fill("vendors");
    await press("Select visible");
    await search.fill("zz-no-such-service");
    await press("Clear search");
    assert.ok(await search.evaluate((e) => e === document.activeElement));
    assert.equal(await search.inputValue(), "");
    for (const name of ["catalog", "vendors"]) {
      assert.equal(
        await page.getByRole("checkbox", { name: "Select " + name, exact: true }).isChecked(),
        name === "vendors",
      );
    }
    await task("Build");
    await press("Review build");
    const started = await observe("commit", () => press("Build 1 service"));
    await current.getByText("Passed", { exact: true }).first().waitFor({ timeout: 60000 });
    const saved = await command("status", { id: started.id });
    assert.equal(saved.state, "Passed");
    assert.deepEqual(saved.selection, ["vendors"]);
    assert.equal(saved.steps.length, 1);
    assert.equal(saved.steps[0].name, "vendors");
    const summary = current.locator("summary").filter({ hasText: "Service results" });
    await summary.press("Enter");
    await copied(button(current, "Copy vendors receipt"), saved.steps[0].receipt);
    await page.getByText("Receipt ID copied.", { exact: true }).waitFor();
    await press("Hide result", current);
    assert.ok(await search.evaluate((e) => e === document.activeElement));
    assert.equal(await current.getByRole("button").count(), 0);
    const reconnect = await miss("status");
    await recent("Build").click();
    await current.getByText("Cannot read this result", { exact: true }).waitFor();
    await reconnect();
    const again = await observe("status", () => press("Check status", current));
    assert.equal(again.id, saved.id);
    assert.equal(again.steps[0].receipt, saved.steps[0].receipt);
    await current.getByText("Passed", { exact: true }).first().waitFor();
    assert.equal(requests("commit").length, 1);
    await shot("workspace-history");
    assert.deepEqual(errors, []);
  },
);

test(
  "workspace checks an unused reservation twice then cancels it without accepting the late command",
  { timeout: 90000 },
  async (t) => {
    const app = await setup(t, "node");
    const { open, press, current, miss, observe, requests, errors, session, dialog, page } = await workspace(
      t,
      app,
    );
    const before = await app.read();
    await open(operations, "Select visible");
    await press("Select visible");
    await press("Review validation");
    const resume = await miss("commit");
    await press("Validate 2 services");
    await page.getByText("Outcome unknown", { exact: true }).first().waitFor();
    await resume();
    const [request] = requests("commit");
    for (let i = 0; i < 2; i++) {
      const record = await observe("status", () => press("Check status", current));
      assert.equal(record.id, request.id);
      assert.equal(record.state, "Unreceived");
      assert.deepEqual(record.selection, ["catalog", "vendors"]);
      await current.getByText("Request not received", { exact: true }).waitFor();
    }
    await press("Cancel unused request", current);
    assert.match(await dialog.innerText(), /catalog, vendors/);
    await press("Cancel 2 services", dialog);
    await current.getByText("Cancelled", { exact: true }).first().waitFor();
    assert.equal(requests("commit").length, 1);
    const late = await app.request("/service", request, 200, session);
    assert.equal(late.id, request.id);
    assert.equal(late.state, "Cancelled");
    assert.ok(late.steps.every((s) => !s.receipt));
    assert.equal((await app.read()).revision, before.revision);
    assert.deepEqual(errors, []);
  },
);

test(
  "workspace cancellations preserve selection and delivery activity opens the selected service contract",
  { timeout: 120000 },
  async (t) => {
    const evidence = process.env.KP_EVIDENCE;
    const app = await linked(t, "node");
    if (evidence) process.env.KP_EVIDENCE = evidence;
    const { revision, architecture } = await app.request("/project");
    const source = architecture.services.find((s) => s.name === "orders");
    const edge = architecture.integrations.find((e) => e.source === source.name);
    source.setup = {
      version: 1,
      generator: "kimepop",
      database: "sqlite",
      environments: [{ name: "development", settings: ["API_PREFIX"], checks: ["tests", "integration"] }],
    };
    const review = await app.request("/review", {
      revision,
      task: "workspace",
      design: { operation: "architecture", architecture },
    });
    await app.request("/apply", { id: review.id });
    const before = await app.request("/project");
    assert.deepEqual(before.architecture.services.find((s) => s.name === source.name).setup, source.setup);
    const { open, search, page, dialog, press, errors, requests, task, shot } = await workspace(t, app);
    await open(operations, "Portable setup");
    await search.fill("orders");
    await press("Select visible");
    const assertedSelection = async () => {
      assert.equal(await search.inputValue(), "orders");
      await page.locator(".ws-ops .ws-controls .ws-count").getByText("1 selected", { exact: true }).waitFor();
      assert.ok(await page.getByRole("checkbox", { name: "Select orders", exact: true }).isChecked());
    };
    await press("Portable setup");
    assert.match(await dialog.innerText(), /API_PREFIX/);
    await press("Cancel", dialog);
    await dialog.waitFor({ state: "hidden" });
    await assertedSelection();
    await task("Start");
    await press("Review dependencies");
    await button(dialog, "Include 1 service").waitFor();
    assert.match(await dialog.innerText(), /invoicing/);
    await press("Cancel", dialog);
    await dialog.waitFor({ state: "hidden" });
    await assertedSelection();
    await press("Manage orders");
    await press("Delivery activity · " + edge.id, dialog);
    await page.waitForURL((u) => u.searchParams.get("edge") === edge.id);
    const params = new URL(page.url()).searchParams;
    assert.equal(params.get("view"), "workspace");
    assert.equal(params.get("map"), "architecture");
    assert.equal(params.get("node"), source.id);
    await button(page, "Manage orders").waitFor({ state: "hidden" });
    await button(page, "Integrations").waitFor();
    await shot("workspace-edge");
    await press("Delivery activity");
    await dialog.getByText(edge.id + " · v" + edge.version, { exact: true }).waitFor();
    await button(dialog, "Refresh activity").waitFor();
    await shot("workspace-activity");
    assert.equal((await app.request("/project")).revision, before.revision);
    assert.equal(requests("commit").length, 0);
    assert.deepEqual(errors, []);
  },
);

test(
  "workspace cancels both selected services during ZIP preparation and withholds the download",
  { timeout: 90000 },
  async (t) => {
    const ledger = privateHome(t);
    const app = await setup(t, "node");
    const before = await app.read();
    const { page, open, press, current, dialog, observe, task, errors, requests, session, shot } =
      await workspace(t, app);
    let downloads = 0;
    page.on("download", () => downloads++);
    await open(operations, "Select visible");
    await press("Select visible");
    await task("Export project");
    await press("Review export");
    // Pause at the real disk budget check until the user has cancelled. Leave
    // all permission checks, archive data, signals and receipts untouched.
    const archive = require("../../gui/generation-archive");
    const limits = archive.limits;
    let release, startedCheck;
    const pause = new Promise((resolve) => {
      release = resolve;
    });
    const reached = new Promise((resolve) => {
      startedCheck = resolve;
    });
    const gate = t.mock.method(archive, "limits", async (...args) => {
      const budget = await limits(...args);
      startedCheck();
      await pause;
      return budget;
    });
    let id;
    try {
      const started = await observe("commit", () => press("Export 2 services", dialog));
      id = started.id;
      assert.equal(started.state, "Running");
      await reached;
      await press("Cancel export", current);
      assert.match(await dialog.innerText(), /catalog, vendors/);
      await shot("workspace-cancel");
      const stopped = await observe("cancel", () => press("Cancel export", dialog));
      assert.equal(stopped.id, id);
      assert.equal(stopped.cancelled, true);
    } finally {
      release();
      gate.mock.restore();
    }
    await current.getByText("Cancelled", { exact: true }).first().waitFor();
    const stored = JSON.parse(fs.readFileSync(path.join(ledger(), id + ".json"), "utf8"));
    assert.equal(stored.state, "Cancelled");
    assert.ok(stored.steps.every((s) => ["Skipped", "Cancelled"].includes(s.state)));
    assert.equal(stored.artifact, undefined);
    assert.equal(fs.existsSync(path.join(ledger(), id + ".zip")), false);
    assert.equal(await button(current, "Download ZIP").count(), 0);
    await app.request("/service", { action: "operations", verb: "download", id }, 422, session);
    assert.equal(downloads, 0);
    assert.equal(requests("commit").length, 1);
    assert.equal((await app.read()).revision, before.revision);
    assert.deepEqual(errors, []);
  },
);

test(
  "workspace requires the matching child receipt before a status check reconciles an interrupted build",
  { timeout: 90000 },
  async (t) => {
    const ledger = privateHome(t);
    const app = await setup(t, "node");
    const { open, press, current, observe, task, errors, requests, search, recent, command, shot } =
      await workspace(t, app);
    await open(operations, "Select visible");
    await search.fill("vendors");
    await press("Select visible");
    await task("Build");
    await press("Review build");
    const { id } = await observe("commit", () => press("Build 1 service"));
    await current.getByText("Passed", { exact: true }).first().waitFor({ timeout: 60000 });
    const result = await command("status", { id });
    assert.equal(result.state, "Passed");
    assert.equal(result.steps[0].name, "vendors");
    const receipt = result.steps[0].receipt;
    assert.ok(receipt);
    await press("Hide result", current);
    // Simulate a parent interrupted after the child completed. The first
    // checkpoint deliberately references an unavailable receipt. The real
    // service result is untouched, including its original receipt and times.
    const file = path.join(ledger(), id + ".json");
    const lock = path.join(ledger(), "active");
    const interrupt = (child) =>
      fs.writeFileSync(
        file,
        JSON.stringify({
          ...result,
          state: "Running",
          finished: undefined,
          steps: [{ ...result.steps[0], state: "Running", finished: undefined, receipt: child }],
        }),
      );
    interrupt(randomUUID());
    fs.writeFileSync(lock, JSON.stringify({ id, pid: process.pid }), { flag: "wx", mode: 0o600 });
    const unresolved = await observe("status", () => recent("Build").click());
    assert.equal(unresolved.state, "Outcome unknown");
    assert.ok(fs.existsSync(lock));
    await button(current, "Check status").waitFor();
    await shot("workspace-interruption");
    interrupt(receipt);
    const restored = await observe("status", () => press("Check status", current));
    assert.equal(restored.id, id);
    assert.equal(restored.steps[0].receipt, receipt);
    assert.equal(restored.state, "Passed");
    await current.getByText("Passed", { exact: true }).first().waitFor();
    assert.equal(fs.existsSync(lock), false);
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(saved.state, "Passed");
    assert.equal(saved.steps[0].receipt, receipt);
    const { revision } = await app.read();
    const child = await app.request("/service", { revision, name: "vendors" });
    const history = await app.request("/operations", { action: "status" }, 200, child.session);
    assert.equal(history.runs.filter((r) => r.kind === "build").length, 1);
    assert.equal(requests("commit").length, 1);
    assert.deepEqual(errors, []);
  },
);

test(
  "workspace loads a deferred source excerpt from its exact reviewed file without applying it",
  { timeout: 120000 },
  async (t) => {
    const { setup: preview, files, marker } = require("../workspace-preview-fixture.cjs");
    const evidence = process.env.KP_EVIDENCE;
    const app = await preview(t, "node");
    if (evidence) process.env.KP_EVIDENCE = evidence;
    const before = app.snapshot();
    const { page, dialog, search, open, press, task, observe, requests, shot, errors } = await workspace(
      t,
      app,
    );
    let writes = 0,
      review;
    page.on("request", (request) => {
      if (request.url() === app.origin + "/apply") writes++;
    });
    // Simulate exhaustion of the inline excerpt budget on a small fixture.
    // Remove only the optional excerpt in transit. The plan and the follow-up
    // comparison are generated by the host, with the same revision and index.
    await page.route(app.origin + "/review", async (route) => {
      const original = await route.fetch({ timeout: 60000 });
      if (original.status() !== 200) return route.fulfill({ response: original });
      const body = await original.json();
      const index = body.files.findIndex((f) => f.path === files.orders);
      const selected = body.files[index];
      review = { id: body.id, revision: body.revision, index, diff: selected?.diff };
      if (selected) delete selected.diff;
      await route.fulfill({ response: original, json: body });
    });
    await open(operations, "Select visible");
    await search.fill("orders");
    await press("Select visible");
    await task("Generate source");
    await press("Preview source changes");
    await page.getByRole("dialog", { name: "Review generated source" }).waitFor({ timeout: 60000 });
    assert.match(review.diff, /line000/);
    await dialog.getByRole("searchbox", { name: "Find a changed file" }).fill("schema.js");
    const row = dialog.locator("details").filter({ hasText: files.orders });
    await row.locator("summary").press("Enter");
    assert.ok(await row.locator("pre").isHidden());
    const record = await observe("sourcePreview", () => press("Load comparison", row));
    for (const key of ["revision", "id", "index", "diff"]) assert.equal(record[key], review[key]);
    await row.locator("pre").waitFor();
    assert.equal(await row.locator("pre").textContent(), review.diff);
    assert.ok(!(await dialog.innerText()).includes(marker));
    assert.equal(requests("sourcePreview").length, 1);
    await shot("workspace-excerpt");
    await press("Cancel", dialog);
    await dialog.waitFor({ state: "hidden" });
    assert.equal(writes, 0);
    assert.equal(app.snapshot(), before);
    assert.deepEqual(errors, []);
  },
);
