const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const httpCases = require("../fixtures/http-scenarios.cjs");

async function open(t, runtime, { requests = false, root } = {}) {
  const server = await require("../../gui/server")({ port: 0, chooseFolder: root ? async () => root : null });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1440, height: 920 },
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  const errors = [];
  const actions = [];
  page.on("pageerror", (e) => errors.push(e.name));
  page.on("request", (r) => {
    if (r.method() !== "GET") actions.push(new URL(r.url()).pathname);
  });
  t.after(() => {
    assert.deepEqual(errors, []);
    if (!root) assert.deepEqual(actions, [], "draft decisions and simulations stay local");
  });
  page.setDefaultTimeout(10500);
  const base = "http://127.0.0.1:" + server.address().port;
  const target = requests || root ? "/?view=rules&module=claim" : "/?view=workflow&module=product";
  const editor = page.locator("#editor");
  const dialog = page.locator("dialog[open]").last();
  const b = (name, scope = page) => scope.getByRole("button", { name, exact: typeof name === "string" });
  const f = (name) => dialog.getByLabel(name, { exact: true });
  const pick = async (name, value) => {
    const trigger = b(new RegExp("^" + name + " · "), dialog);
    await trigger.press("Enter");
    await page.getByRole("option", { name: value, exact: true }).press("Enter");
  };
  const state = () =>
    page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0].behavior || {});
  const viewport = async (width, forced = false) => {
    await page.setViewportSize({ width, height: width === 320 ? 700 : 900 });
    await page.emulateMedia({
      colorScheme: width === 1440 ? "light" : "dark",
      forcedColors: forced ? "active" : "none",
      reducedMotion: "reduce",
    });
    await page.evaluate((w) => {
      document.documentElement.style.fontSize = w === 320 ? "200%" : "100%";
      return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, width);
  };
  const shot = async (key) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-" + key + ".png") });
  };
  const measure = async (key, controls, focus) => {
    for (const width of [320, 768, 1440]) {
      await viewport(width);
      await focus.scrollIntoViewIfNeeded();
      // Gecko subtracts absolute coordinates when computing DOMRect.height.
      // Require identical CSS heights and also check the real boxes, allowing
      // only floating-point noise below a thousandth of a CSS pixel.
      const boxes = await Promise.all(
        controls.map((el) =>
          el.evaluate((n) => ({
            height: n.getBoundingClientRect().height,
            computed: getComputedStyle(n).height,
          })),
        ),
      );
      const heights = boxes.map(({ height }) => height);
      assert.equal(new Set(boxes.map(({ computed }) => computed)).size, 1);
      assert.ok(
        heights[0] > 0 && Math.max(...heights) - Math.min(...heights) < 0.001,
        key + " peer heights at " + width + " (" + heights.join(", ") + ")",
      );
      if (process.env.KP_EVIDENCE)
        console.log("Measured", runtime, key, width, boxes[0].computed, heights.join(", "));
      const fit = await dialog.evaluate((d) =>
        [document.documentElement, d, ...d.querySelectorAll(".body,.wf-controls,footer,button")].every(
          (n) => n.scrollWidth <= n.clientWidth + 2,
        ),
      );
      await shot(key + "-" + width);
      assert.ok(fit, key + " has no unintended horizontal scroll at " + width);
      assert.ok(
        await focus.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return r.x >= -1 && r.right <= innerWidth + 1 && r.y >= -1 && r.bottom <= innerHeight + 1;
        }),
        key + " control remains visible at " + width,
      );
    }
  };
  if (root) {
    const result = await page.request.post(base + "/choose", { headers: { Origin: base }, data: {} });
    assert.ok(result.ok());
    const { session } = await result.json();
    assert.ok(session);
    await page.goto(base + target + "#project=" + session);
  } else {
    const { starter, field } = await import("../../gui/web/design.mjs");
    const d = requests ? await httpCases.design(runtime, "sqlite") : starter();
    d.runtime = runtime;
    d.database = d.nodeDatabase = "sqlite";
    if (!requests) d.modules[0].fields.push(field("available", "boolean"));
    await page.addInitScript((d) => {
      if (!localStorage.getItem("kimepop.design.1"))
        localStorage.setItem("kimepop.design.1", JSON.stringify(d));
    }, d);
    await page.goto(base + target);
  }
  return { page, server, editor, dialog, b, f, pick, state, viewport, shot, measure, actions };
}

for (const runtime of ["go", "node"]) {
  test(
    runtime + " initial status, nested rules and policy revisions retain only reviewed values",
    { timeout: 110000 },
    async (t) => {
      const { page, editor, dialog, b, f, pick, state, measure, shot } = await open(t, runtime);
      await b("Initial status", editor).press("Enter");
      await pick("Initial status", "active");
      await b("Set initial status", dialog).click();
      await b("Business rules", editor).waitFor();
      assert.equal((await state()).initialStatus, "active");
      await b("Business rules", editor).press("Enter");
      await b("Add rule", editor).click();
      await f("Rule ID").fill("aboveZero");
      await pick("Field 1", "stock · integer");
      await pick("Comparison 1", "Greater than");
      await f("Value 1").fill("0");
      await b("Add group", dialog).press("Enter");
      await b("Add subgroup 2", dialog).click();
      await b("Remove group 3", dialog).press("Enter");
      await b("Remove group 2", dialog).click();
      assert.equal(await b("Remove group 2", dialog).count(), 0);
      assert.equal(await f("Value 1").inputValue(), "0");
      await b("Review rule", dialog).press("Enter");
      await b("Save rule", dialog).click();
      await b("Edit rule aboveZero", editor).waitFor();
      assert.deepEqual((await state()).workflowPolicy.rules[0].condition.all, [
        { field: "stock", op: "gt", value: "0" },
      ]);
      await b("Add decision table", editor).click();
      await f("Rule ID").fill("inStock");
      await pick("First field", "available · boolean");
      await pick("Case 1 · available", "True");
      await b("Add case", dialog).click();
      await pick("Case 2 · available", "False");
      await pick("Result for case 2", "Deny");
      await measure(
        "decisions",
        [b(/^Case 1 · available ·/, dialog), b(/^Result for case 1 ·/, dialog)],
        b(/^Result for case 1 ·/, dialog),
      );
      await b("Review decision table", dialog).press("Enter");
      await b("Save decision table", dialog).click();
      await b("Edit rule inStock", editor).waitFor();
      const configured = await state();
      assert.deepEqual(configured.workflowPolicy.rules[1].outcomes, ["allow", "deny"]);
      await b("Workflows", editor).press("Enter");
      const prior = configured.workflowPolicy.version;
      await b("Policy v" + prior, editor).click();
      const revision = f("Policy version"),
        earlier = f("Migrate from version");
      await revision.fill(String(prior + 2));
      await earlier.fill("invalid");
      await f("Sat").press("Space");
      await f("Sun").press("Space");
      const holidays = dialog.getByLabel(/Holidays · one/);
      await holidays.fill("2027-01-01\n2027-02-01");
      await b("Review policy", dialog).click();
      await dialog.getByText(/Enter a previous version/).waitFor();
      assert.deepEqual(await state(), configured);
      await earlier.fill(String(prior));
      await measure("policy", [revision, earlier], earlier);
      assert.equal(await holidays.inputValue(), "2027-01-01\n2027-02-01");
      await b("Review policy", dialog).press("Enter");
      await dialog.getByText(/5 working days per week · 2 holiday dates/).waitFor();
      await dialog.getByText(/Allow explicit migration from version/).waitFor();
      await shot("policy-confirmation");
      await b("Save policy", dialog).click();
      await b("Policy v" + (prior + 2), editor).waitFor();
      await page.reload();
      await b("Policy v" + (prior + 2), editor).waitFor();
      const saved = await state();
      assert.equal(saved.initialStatus, "active");
      assert.equal(saved.workflowPolicy.migrateFrom, prior);
      assert.deepEqual(saved.workflowPolicy.calendar, {
        weekdays: [1, 2, 3, 4, 5],
        holidays: ["2027-01-01", "2027-02-01"],
      });
      assert.deepEqual(saved.workflowPolicy.rules, configured.workflowPolicy.rules);
    },
  );

  test(
    runtime + " transition guards require a named field and a qualified coordinator without storing samples",
    { timeout: 100000 },
    async (t) => {
      const { page, editor, dialog, b, f, pick, state, measure, shot } = await open(t, runtime);
      await b("Configure transition", editor).press("Enter");
      await f("Required permission").fill("product:review");
      await f("Require a decision reason").press("Space");
      await dialog.getByText("Required fields and references", { exact: true }).click();
      await f("name").press("Space");
      await dialog.getByText("Reviewers and approvals", { exact: true }).click();
      await b("Add reviewer group", dialog).click();
      await f("Reviewer permission 1").fill("review:unused");
      await b("Add reviewer group", dialog).click();
      await f("Reviewer permission 2").fill("review:inventory");
      await f("Approvals needed 2").fill("1");
      await b("Remove reviewer group 1", dialog).press("Enter");
      assert.equal(await f("Reviewer permission 1").inputValue(), "review:inventory");
      await f("Require an assigned reviewer").press("Space");
      await f("Assignment window in minutes").fill("30");
      await measure("guard", [f("Required permission"), f("Authorized role")], f("Required permission"));
      await b("Review transition", dialog).press("Enter");
      await b("Apply transition", dialog).click();
      await b("Edit guard from draft to active", editor).waitFor();
      const configured = await state();
      const guard = configured.workflowPolicy.guards[0];
      assert.deepEqual(guard.required, ["name"]);
      assert.equal(guard.reviewers.length, 1);
      assert.equal(guard.reviewers[0].permission, "review:inventory");
      assert.equal(guard.reason, true);
      await b("Simulate draft to active", editor).click();
      const simulate = async (pattern) => {
        await b("Run simulation", dialog).click();
        await dialog.getByRole("status").filter({ hasText: pattern }).waitFor();
      };
      await f("Sample name").fill("Test inventory");
      await f("Sample case reference").fill("Review.52");
      await simulate(/No vote recorded/);
      await pick("Routing step", "Assign reviewer");
      const grants = f("Explicit grants · comma separated");
      await grants.fill("product:review");
      await simulate(/coordinator is required/);
      await grants.fill("product:review, workflow:assign");
      await simulate(/No vote recorded/);
      await pick("Routing step", "Record vote");
      await f("Decision reason").fill("Reviewed sample inventory");
      await simulate(/passed/);
      await shot("assigned-review");
      await page.keyboard.press("Escape");
      assert.deepEqual(await state(), configured, "simulation cannot alter approvals or the saved rule");
      const remove = "Remove guard from draft to active";
      await b(remove, editor).click();
      await dialog.getByText(/Remove 1 guard in product/).waitFor();
      await b("Cancel", dialog).press("Enter");
      assert.deepEqual(await state(), configured);
      await b(remove, editor).click();
      await b(remove, dialog).press("Enter");
      await b(remove, editor).waitFor({ state: "hidden" });
      await page.reload();
      await b("Configure transition", editor).waitFor();
      assert.equal((await state()).workflowPolicy?.guards?.length || 0, 0);
    },
  );

  test(
    runtime + " deleting an HTTP scenario step keeps neighboring commands and the existing owner",
    { timeout: 65000 },
    async (t) => {
      const { page, editor, dialog, b, state, viewport, shot } = await open(t, runtime, { requests: true });
      await b("Edit scenario routeCase", editor).click();
      const before = (await state()).scenarios[0].requests;
      assert.equal(before.length, 4);
      await viewport(768, true);
      await b("Remove HTTP request 2", dialog).press("Enter");
      assert.equal(await b("Remove HTTP request 4", dialog).count(), 0);
      await b("Remove HTTP request 3", dialog).scrollIntoViewIfNeeded();
      await shot("http-remove-high-contrast");
      await page.keyboard.press("Escape");
      await shot("http-remove-on-escape");
      await b("Keep editing").press("Enter");
      assert.deepEqual((await state()).scenarios[0].requests, before);
      await viewport(320);
      await b("Review scenario", dialog).click();
      await b("Save scenario", dialog).scrollIntoViewIfNeeded();
      await shot("http-save-320");
      await b("Save scenario", dialog).press("Enter");
      await b("Edit scenario routeCase", editor).waitFor();
      await page.reload();
      await b("Edit scenario routeCase", editor).waitFor();
      assert.deepEqual(
        (await state()).scenarios[0].requests,
        before.filter((_, index) => index !== 1),
      );
    },
  );

  test(runtime + " adding an HTTP request alone protects the unsaved step on Cancel", async (t) => {
    const { editor, dialog, b, state, viewport, shot } = await open(t, runtime, { requests: true });
    await b("Edit scenario routeCase", editor).click();
    await viewport(320);
    const before = await state();
    await b("Add HTTP request", dialog).press("Enter");
    await b("Remove HTTP request 5", dialog).waitFor();
    await b("Cancel", dialog).click();
    await shot("http-add-on-cancel");
    await b("Keep editing").press("Enter");
    await b("Remove HTTP request 5", dialog).waitFor();
    await b("Cancel", dialog).click();
    await b("Discard edits", dialog).press("Enter");
    await b("Edit scenario routeCase", editor).waitFor();
    assert.deepEqual(await state(), before);
  });

  test(
    runtime + " a canceled generated test uses its own host request and never records a result",
    {
      skip: process.env.KP_OPERATIONS_LIVE !== "1" || (runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO),
      timeout: 160000,
    },
    async (t) => {
      const { root } = await httpCases.generate(t, runtime, "sqlite");
      const { page, server, editor, dialog, b, actions, shot } = await open(t, runtime, { root });
      await b("Scenario coverage", editor).click();
      await b("Run generated tests", dialog).click();
      let started, finished;
      const received = new Promise((resolve) => (started = resolve));
      const ended = new Promise((resolve) => (finished = resolve));
      server.on("request", (req, res) => {
        if (req.url !== "/scenario-run") return;
        res.once("close", () => finished(!res.writableEnded));
        started();
      });
      await b("Start tests", dialog).press("Enter");
      await received;
      await b("Cancel run", dialog).press("Enter");
      const cancelled = dialog.getByText("Run cancelled. No results recorded.", { exact: true });
      await cancelled.waitFor();
      assert.equal(await ended, true, "the original host response must be closed before completion");
      assert.equal(await b("Export results", dialog).count(), 0);
      assert.ok(await cancelled.evaluate((n) => n === document.activeElement));
      await shot("cancelled");
      await page.keyboard.press("Escape");
      await b("Scenario coverage", editor).click();
      assert.equal(await b("Export results", dialog).count(), 0);
      assert.deepEqual(
        actions.filter((p) => p === "/scenario-run"),
        ["/scenario-run"],
      );
    },
  );
}
