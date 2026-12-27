// The diagnostic is derived from a local design. It must not request data or persist a report.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { sample } = require("../fixtures/workflow-service.cjs");

for (const runtime of ["go", "node"])
  test(runtime + " rule editor explains impossible matches and preserves a deliberate restriction", async (t) => {
    const gui = await require("../../gui/server")({ port: "0", chooseFolder: null });
    t.after(() => gui.close());
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, reducedMotion: "reduce" });
    const design = await sample(runtime);
    const m = design.modules[0];
    m.statuses = [];
    m.fields = m.fields.filter((f) => ["quantity", "cost", "expires"].includes(f.name));
    m.behavior = {
      workflowPolicy: {
        version: 1,
        rules: [{ id: "floor", onWrite: true, condition: { field: "quantity", op: "gte", value: "5" } }],
      },
    };
    await page.addInitScript((d) => {
      if (!localStorage.getItem("kimepop.design.1")) localStorage.setItem("kimepop.design.1", JSON.stringify(d));
    }, design);
    const errors = [],
      writes = [];
    page.on("pageerror", (e) => errors.push(e.name));
    page.on("request", (r) => {
      if (r.method() !== "GET") writes.push(r.method());
    });
    page.setDefaultTimeout(10000);
    const active = page.locator("dialog[open]").last();
    const field = (name) => active.getByLabel(name, { exact: true });
    const button = (name, root = active) => root.getByRole("button", { name, exact: true });
    const choice = (name) => active.getByRole("button", { name: new RegExp("^" + name + " · ") });
    const choose = async (name, value) => {
      await choice(name).click();
      await page.getByRole("option", { name: value, exact: true }).click();
    };
    const read = () =>
      page.evaluate(
        () => JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0].behavior.workflowPolicy.rules,
      );
    const note = active.getByRole("status", { name: "Condition checks" });
    const snap = async (tag) => {
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(process.env.KP_EVIDENCE, runtime + "-" + browserType.name() + "-" + tag + ".png"),
        });
    };
    await page.goto("http://127.0.0.1:" + gui.address().port + "/?module=claim&view=rules");
    await button("Add rule", page).click();
    await field("Rule ID").fill("limit");
    await choose("Comparison 1", "At least");
    await field("Value 1").fill("5");
    await button("Add condition").click();
    await choice("Comparison 2").press("Enter");
    await page.getByRole("option", { name: "Less than", exact: true }).waitFor();
    await page.keyboard.press("Escape");
    assert.ok(await choice("Comparison 2").evaluate((e) => e === document.activeElement));
    await choose("Comparison 2", "Less than");
    await field("Value 2").fill("5");
    await button("Review rule").scrollIntoViewIfNeeded();
    await snap("draft");
    assert.equal(await note.count(), 1, "A contradictory draft needs local advice before review");
    assert.match(await note.innerText(), /cannot match/i);
    assert.match(await note.innerText(), /quantity/);
    assert.match(await note.innerText(), /conditions 1 and 2/i);
    assert.equal((await read()).length, 1);
    const verifyAdvice = async (comparison) => {
      for (const [width, scale, colorScheme, forcedColors] of [
        [1440, 100, "light", "none"],
        [768, 100, "dark", "none"],
        [320, 200, "dark", "none"],
        [768, 100, "light", "active"],
      ]) {
        await page.setViewportSize({ width, height: 820 });
        await page.emulateMedia({ colorScheme, forcedColors });
        await page.evaluate((zoom) => (document.documentElement.style.fontSize = zoom + "%"), scale);
        const show = button("Show condition 2");
        await show.scrollIntoViewIfNeeded();
        await snap((comparison ? "pair-" : "") + width + "-" + (forcedColors === "active" ? "forced" : colorScheme));
        const measured = await active.evaluate((d) => {
          const items = [
            d,
            ...d.querySelectorAll(".body,.wf-layout,.wf-results,.wf-block,.wf-controls,button"),
          ].filter((e) => e.clientWidth);
          return (
            items.every((e) => e.scrollWidth <= e.clientWidth + 2) &&
            [...d.querySelectorAll(".wf-controls,footer")].every((r) => {
              const peers = [...r.querySelectorAll("button,input:not([type=checkbox])")]
                .map((e) => e.getBoundingClientRect())
                .filter((b) => b.width);
              return peers.every((a) =>
                peers.every((b) => Math.abs(a.top - b.top) > 1 || Math.abs(a.height - b.height) < 1),
              );
            })
          );
        });
        assert.ok(measured, "Layout and peer controls at " + width);
        await show.press("Enter");
        const focused = comparison ? choice("Comparison 2") : field("Value 2");
        assert.ok(await focused.evaluate((e) => document.activeElement === e));
      }
      await page.setViewportSize({ width: 1440, height: 940 });
      await page.emulateMedia({ colorScheme: "light", forcedColors: "none" });
      await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
    };
    await verifyAdvice(false);
    await page.keyboard.press("Escape");
    await button("Keep editing").click();
    assert.equal(await field("Value 2").inputValue(), "5");
    await field("Value 2").fill("6");
    assert.equal(await active.getByText(/cannot match/i).count(), 0);
    await field("Value 2").fill("5");
    await button("Review rule").click();
    await active.getByText(/cannot match/i).waitFor();
    await button("Save rule").click();
    await page.getByText("Cannot match", { exact: true }).waitFor();
    await page.reload();
    await page.getByText("Cannot match", { exact: true }).waitFor();
    await button("Edit rule limit", page).click();
    await button("Remove condition 1").click();
    await active.getByText("Validate every write", { exact: true }).click();
    await note.getByText(/cannot pass together/i).waitFor();
    assert.match(await note.innerText(), /floor/);
    await snap("combined");
    await field("Value 1").fill("6");
    assert.equal(await active.getByText(/cannot pass together/i).count(), 0);
    await button("Review rule").click();
    await button("Save rule").click();
    await page.reload();
    await button("Edit rule limit", page).waitFor();
    assert.equal(await page.getByText("Cannot match", { exact: true }).count(), 0);
    const persisted = (await read()).find((r) => r.id === "limit");
    assert.deepEqual(persisted, {
      id: "limit",
      onWrite: true,
      condition: { all: [{ field: "quantity", op: "lt", value: "6" }] },
    });
    await button("Add rule", page).click();
    await field("Rule ID").fill("pairCheck");
    await choose("Comparison 1", "Greater than");
    await choose("Compare with 1", "cost · decimal");
    await button("Add condition").click();
    await choose("Field 2", "cost · decimal");
    await choose("Comparison 2", "At least");
    await choose("Compare with 2", "quantity · integer");
    await note.scrollIntoViewIfNeeded();
    await snap("pair-draft");
    assert.match(await note.innerText(), /cannot match/i);
    assert.match(await note.innerText(), /conditions 1 and 2/i);
    assert.match(await note.innerText(), /quantity/);
    assert.match(await note.innerText(), /cost/);
    await verifyAdvice(true);
    await page.keyboard.press("Escape");
    await button("Keep editing").click();
    assert.match(await choice("Compare with 2").innerText(), /quantity/);
    await button("Review rule").click();
    await active.getByText(/cannot match/i).waitFor();
    await button("Save rule").click();
    await page.getByText("Cannot match", { exact: true }).waitFor();
    await page.reload();
    await button("Edit rule pairCheck", page).click();
    await choose("Comparison 2", "Less than");
    assert.doesNotMatch(await note.innerText(), /cannot match/i);
    await choose("Field 2", "quantity · integer");
    await choose("Comparison 2", "Greater than");
    await choose("Compare with 2", "quantity · integer");
    assert.match(await note.innerText(), /itself/);
    await choose("Field 1", "expires · dateOnly");
    await choose("Comparison 1", "After now");
    await choose("Field 2", "expires · dateOnly");
    await choose("Comparison 2", "Before now");
    assert.match(await note.innerText(), /expires.*(time|now)/i);
    await note.scrollIntoViewIfNeeded();
    await snap("clock");
    await choose("Comparison 2", "After now");
    assert.doesNotMatch(await note.innerText(), /cannot match/i);
    await button("Review rule").click();
    await button("Save rule").click();
    await page.reload();
    await button("Edit rule pairCheck", page).waitFor();
    assert.equal(await page.getByText("Cannot match", { exact: true }).count(), 0);
    const revised = (await read()).find((r) => r.id === "pairCheck");
    assert.deepEqual(revised.condition.all, [
      { field: "expires", op: "afterNow" },
      { field: "expires", op: "afterNow" },
    ]);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  });

test("rule checks guide first use on an existing guard and review a copied condition before linking", async (t) => {
  const gui = await require("../../gui/server")({ port: "0", chooseFolder: null });
  t.after(() => gui.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(5500);
  const design = await sample("go");
  const m = design.modules[0];
  m.behavior.workflowPolicy = {
    version: 1,
    guards: [{ from: "draft", to: "submitted", required: ["quantity"] }],
  };
  const sibling = structuredClone(m);
  sibling.name = "invoice";
  sibling.behavior.workflowPolicy = {
    version: 1,
    rules: [
      {
        id: "suspended",
        condition: {
          all: [
            { field: "quantity", op: "gte", value: "5" },
            { field: "quantity", op: "lt", value: "5" },
          ],
        },
      },
    ],
  };
  design.modules.push(sibling);
  await page.addInitScript((d) => {
    if (!localStorage.getItem("kimepop.design.1")) localStorage.setItem("kimepop.design.1", JSON.stringify(d));
  }, design);
  const route = (view) => page.goto("http://127.0.0.1:" + gui.address().port + "/?module=claim&view=" + view);
  const active = page.locator("dialog[open]").last();
  const button = (name) => page.getByRole("button", { name, exact: true });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  await route("rules");
  await button("Add rule").click();
  await active.getByLabel("Rule ID", { exact: true }).fill("standalone");
  await active.getByLabel("Value 1", { exact: true }).fill("3");
  await button("Review rule").click();
  await button("Save rule").click();
  await button("Copy rule").click();
  await button("Review copy").click();
  assert.match(await active.innerText(), /cannot match/i);
  await button("Save copy").click();
  await page.getByText("Cannot match", { exact: true }).waitFor();
  await route("workflow");
  await button("Edit guard from draft to submitted").click();
  await active.getByRole("button", { name: /^Business rule · / }).click();
  await page.getByRole("option", { name: "suspended", exact: true }).click();
  await button("Review transition").click();
  assert.match(await active.innerText(), /cannot match/i);
  await button("Apply transition").click();
  await page.reload();
  await button("Edit guard from draft to submitted").waitFor();
  const policy = await page.evaluate(
    () => JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0].behavior.workflowPolicy,
  );
  assert.equal(policy.guards[0].rule, "suspended");
  assert.deepEqual(policy.guards[0].required, ["quantity"]);
  assert.deepEqual(errors, []);
});
