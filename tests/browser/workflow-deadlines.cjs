const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { once } = require("node:events");
const { browserType } = require("./fixture-engine.cjs");
const { generate, sample } = require("../fixtures/workflow-service.cjs");
const gui = require("../../gui/server");

function policy(m) {
  Object.assign(m.behavior.workflowPolicy.guards[0], { withinMinutes: 30, escalation: "claims:escalate" });
}

async function consoleFor(t, project, timezoneId) {
  let session;
  const capture = t.mock.method(console, "log", value => {
    const match = String(value).match(/#project=([a-f0-9-]+)/);
    if (match) session = match[1];
  });
  const listener = await gui({ port: "0", project, chooseFolder: null });
  capture.mock.restore();
  t.after(async () => {
    listener.close();
    await once(listener, "close");
  });
  if (project) assert.ok(session);
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, reducedMotion: "reduce", timezoneId });
  const errors = [];
  page.on("pageerror", e => errors.push(e.name));
  const url = "http://127.0.0.1:" + listener.address().port + "/";
  const open = async (view, module = "claim", params = {}) => {
    await page.goto("about:blank");
    const search = new URLSearchParams({ view, ...(module ? { module } : {}), ...params });
    await page.goto(url + "?" + search + (session ? "#project=" + session : ""))
      .catch(() => { throw Error("Could not open project view"); });
  };
  const btn = (name, root = page) => root.getByRole("button", { name, exact: true });
  const dialog = page.locator("dialog[open]").last();
  const sizing = async (name, root = dialog) => {
    for (const [width, scale, mode, forced] of [
      [1440, 100, "light", "none"], [768, 100, "dark", "none"],
      [320, 200, "dark", "none"], [768, 100, "light", "active"],
    ]) {
      await page.setViewportSize({ width, height: 935 });
      await page.emulateMedia({ colorScheme: mode, forcedColors: forced, reducedMotion: "reduce" });
      await page.evaluate(s => document.documentElement.style.fontSize = s + "%", scale);
      if (name.endsWith("-jobs")) {
        await btn("Pause automatic checks", root).evaluate(button => button.scrollIntoView({ block: "center" }));
      }
      if (name.endsWith("-extension")) {
        const field = root.getByLabel("Extension limit", { exact: true });
        await field.focus();
        await field.evaluate(input => input.scrollIntoView({ block: "center" }));
        await field.click({ trial: true });
        assert.equal(await field.evaluate(input => input === document.activeElement), true);
      }
      await page.waitForTimeout(150);
      const clipped = await root.evaluate(el => [
        document.documentElement.scrollWidth - innerWidth, el.scrollWidth - el.clientWidth,
        ...[...el.querySelectorAll(".body,.ops-actions,.ops-item,.wf-controls,button")]
          .filter(x => x.clientWidth > 0).map(x => x.scrollWidth - x.clientWidth),
      ]);
      assert.ok(Math.max(...clipped) <= 2, name + " at " + width + " overflowed " + Math.max(...clipped));
      const peers = await root.locator("header button,footer button").evaluateAll(buttons =>
        buttons.filter(b => b.offsetWidth).map(b => [b.getBoundingClientRect().top, b.offsetHeight]));
      for (const [top, h] of peers)
        assert.ok(peers.every(([y, height]) => y !== top || h === height));
      if (await page.evaluate(() => matchMedia("(forced-colors: active)").matches)) {
        if (name.endsWith("-extension")) {
          const seams = await root.locator(".wf-details[open] .domain-checks").first().evaluate(group => {
            const outer = getComputedStyle(group);
            const cells = [...group.querySelectorAll(".box")].map(el => getComputedStyle(el));
            return { gap: outer.gap, border: outer.borderWidth, cells: cells.length,
              joined: cells.every(cell => cell.borderWidth === "0px" && cell.backgroundColor !== outer.backgroundColor) };
          });
          assert.deepEqual(seams, { gap: "1px", border: "1px", cells: 6, joined: true },
            "Use one visible divider between adjoining required fields.");
        }
        const dividers = await root.evaluate(el => {
          // Playwright WebKit supports the media query but not the
          // adjustment property. Always check the rendered system colour.
          const sample = document.createElement("span");
          sample.style.color = "CanvasText";
          el.append(sample);
          const ink = getComputedStyle(sample).color;
          sample.remove();
          const rules = [
            [":scope > header", "::after"],
            ["footer", "::before"],
            [".ops-list > .ops-item:not(:last-child)", "::after"],
          ];
          return rules.flatMap(([selector, part]) => [...el.querySelectorAll(selector)].map(row => {
            const line = getComputedStyle(row, part);
            return [selector, line.height, Math.abs(parseFloat(line.width) - row.clientWidth) <= 1,
              line.pointerEvents, line.backgroundColor === ink,
              !CSS.supports("forced-color-adjust", "none") || line.forcedColorAdjust === "none"];
          }));
        });
        assert.ok(dividers.length >= 2);
        for (const [selector, ...line] of dividers)
          assert.deepEqual(line, ["1px", true, "none", true, true], "Visible system dividers on " + name + " " + selector);
      }
      if (name.endsWith("-schedule")) {
        const controls = await root.locator("input:not([type=checkbox]):visible").evaluateAll(nodes =>
          nodes.map(i => {
            const style = getComputedStyle(i);
            return [i.offsetHeight, style.borderRadius, style.backgroundColor];
          }));
        assert.equal(controls.length, 5);
        for (const style of controls.slice(1)) assert.deepEqual(style, controls[0], "Match schedule field controls");
        const borders = await root.locator(".domain-checks").evaluateAll(nodes => nodes.map(el => {
          const s = getComputedStyle(el);
          return [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth];
        }));
        assert.equal(borders.length, 2, "Both calendar and notice choices are available");
        for (const border of borders)
          assert.deepEqual(border, Array(4).fill("1px"), "Keep the checkbox group's outline connected at each corner");
      }
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE,
          name + "-" + width + "-" + (forced === "active" ? "forced" : mode) + ".png") });
      if (width === 320) {
        const target = name.endsWith("-jobs") ? btn("Pause automatic checks", root) : root.locator("footer button").last();
        await target.evaluate(button => button.scrollIntoView({ block: "center" }));
        await target.focus();
        await target.click({ trial: true });
        assert.ok(await target.evaluate(button => {
          const rect = button.getBoundingClientRect();
          return button === document.activeElement && rect.top >= 0 && rect.bottom <= innerHeight;
        }), "The next action is reachable at 320px and 200% text");
      }
    }
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.emulateMedia({ colorScheme: "light", forcedColors: "none" });
    await page.evaluate(() => document.documentElement.style.fontSize = "");
  };
  return { page, btn, open, dialog, sizing, errors };
}

async function copySetupTemplate(page, title, runtime, root) {
  const setup = page.getByRole("dialog", { name: title, exact: true });
  const copy = setup.getByRole("button", { name: "Copy template", exact: true });
  const text = await setup.locator("pre").textContent();
  const template = JSON.parse(text);
  const service = require("node:crypto").createHash("sha256").update(fs.realpathSync(root)).digest("hex");
  assert.equal(template.service, service);
  assert.equal(template.runtime, runtime);
  assert.equal(template.database, "sqlite");
  assert.equal(template.name, path.basename(root));
  assert.deepEqual(template.environment, title === "Expiry setup"
    ? { KIMEPOP_EXPIRY_CA: "", KIMEPOP_EXPIRY_URL: "" }
    : { KIMEPOP_DEADLINE_KEY: "", KIMEPOP_DEADLINE_URL: "" });
  await setup.getByText(service + ".json", { exact: true }).waitFor();
  // Isolate both clipboard outcomes to this page. Never read or modify the operator's clipboard.
  await page.evaluate(() => {
    const writes = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writes, async writeText(value) {
        writes.push(value);
        if (writes.length === 1) throw new DOMException("Denied", "NotAllowedError");
      } },
    });
  });
  await copy.press("Enter");
  const manual = page.getByRole("dialog", { name: "Copy value", exact: true });
  await manual.waitFor();
  assert.ok(await manual.locator("code").textContent() === text, "Manual copy keeps the complete empty profile.");
  assert.notEqual(await page.locator("#notice").textContent(), "Copied");
  await page.keyboard.press("Escape");
  await manual.waitFor({ state: "hidden" });
  assert.ok(await copy.evaluate(b => b === document.activeElement));
  await copy.click();
  await page.locator("#notice").filter({ hasText: /^Copied$/ }).waitFor({ state: "attached" });
  assert.ok(await page.evaluate(expected => {
    const { writes } = navigator.clipboard;
    delete navigator.clipboard;
    return writes.length === 2 && writes.every(value => value === expected);
  }, text), "Each attempt copied the displayed profile exactly once.");
  assert.equal(await manual.count(), 0);
  return template;
}

test("Workflow keeps a new module scoped to its service through Back, Undo and a stale details link", async t => {
  const { page, btn, open, errors } = await consoleFor(t);
  page.setDefaultTimeout(9000);
  const { moduleSpec, field } = await import("../../gui/web/design.mjs");
  const { architectureFor } = await import("../../gui/web/project-model.mjs");
  const design = await sample("node");
  policy(design.modules[0]);
  design.modules.push({ ...moduleSpec("parcel"), service: "dispatch", fields: [field("label", "string")] });
  design.architecture = architectureFor(design);
  const owner = design.architecture.services.find(s => s.name === "dispatch").id;
  await page.addInitScript(value => {
    if (location.protocol === "http:" && !localStorage.getItem("kimepop.design.1"))
      localStorage.setItem("kimepop.design.1", JSON.stringify(value));
  }, design);
  await open("create-module", null, { owner: "dispatch" });
  await page.getByLabel("Module name", { exact: true }).fill("claim");
  await btn("Continue").click();
  await btn("Review module").click();
  await btn("Add module", page.getByRole("form", { name: "Add module" })).click();
  const duplicate = () => page.waitForFunction(() =>
    JSON.parse(localStorage.getItem("kimepop.design.1")).modules.some(m => m.name === "claim" && m.service === "dispatch"));
  await duplicate();
  const scoped = view => {
    const params = new URL(page.url()).searchParams;
    assert.equal(params.get("view"), view);
    assert.deepEqual(params.getAll("module"), ["claim"]);
    assert.deepEqual(params.getAll("memberId"), [owner], "Route must identify the new service");
  };
  for (let visit = 0; visit < 2; visit++) {
    scoped("module");
    await page.locator("#heading").getByText("dispatch", { exact: true }).waitFor();
    assert.equal(await btn("Edit field quantity").count(), 0);
    await btn("Configure").press("Enter");
    await btn("Workflows").waitFor();
    scoped("module-config");
    if (!visit) {
      await page.goBack();
      await btn("Edit fields").waitFor();
    }
  }
  await btn("Workflows").click();
  const bar = page.locator(".domain-workflow .domain-toolbar");
  await btn("Undo", bar).waitFor();
  scoped("workflow");
  assert.equal(await btn("Schedule checks").count(), 0, "Do not borrow the other claim's policy");
  await btn("Undo", bar).focus();
  await page.keyboard.press("Control+z");
  await page.getByText("The selected module is no longer in the draft.").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("view"), "schema");
  const scopedSchema = async () => {
    const params = new URL(page.url()).searchParams;
    assert.deepEqual(params.getAll("memberId"), [owner]);
    assert.equal(params.has("module"), false);
    await btn("Edit parcel.label").waitFor();
    assert.equal(await btn("Edit claim.quantity").count(), 0);
  };
  await scopedSchema();
  const modules = await page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")).modules);
  assert.deepEqual(modules, design.modules);
  await page.goBack();
  await page.getByRole("alert").filter({ hasText: /unknown or ambiguous module/i }).waitFor();
  scoped("module-config");
  assert.equal(await btn("Workflows").count(), 0);
  await page.goForward();
  await scopedSchema();
  await btn("Redo").click();
  await duplicate();
  await scopedSchema();
  await btn("Add field to claim").waitFor();
  assert.deepEqual(errors, []);
});

test("Workflow undo leaves a removed module for the schema without switching the decision target", async t => {
  const { page, btn, open, errors } = await consoleFor(t);
  page.setDefaultTimeout(12000);
  await page.addInitScript(value => {
    if (location.protocol === "http:" && !localStorage.getItem("kimepop.design.1"))
      localStorage.setItem("kimepop.design.1", JSON.stringify(value));
  }, await sample("node"));
  await open("create-module", null);
  await page.getByLabel("Module name", { exact: true }).fill("intake");
  await btn("Continue").click();
  await btn("Review module").click();
  await btn("Add module", page.getByRole("form", { name: "Add module" })).click();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("kimepop.design.1")).modules.some(m => m.name === "intake"));
  await open("workflow", "intake");
  const bar = page.locator(".domain-workflow .domain-toolbar");
  await btn("Undo", bar).waitFor();
  for (const [width, scale] of [[1440, 100], [768, 100], [320, 200]]) {
    await page.setViewportSize({ width, height: 780 });
    await page.evaluate(percent => document.documentElement.style.fontSize = percent + "%", scale);
    const boxes = await bar.locator("button:visible").evaluateAll(nodes => nodes.map(node => {
      const { top, bottom, height } = node.getBoundingClientRect();
      return { top, bottom, height, overflow: node.scrollWidth - node.clientWidth };
    }));
    assert.ok(boxes.length >= 4);
    for (const item of boxes) {
      assert.ok(item.overflow <= 2);
      for (const peer of boxes)
        if (item.top < peer.bottom && peer.top < item.bottom)
          assert.equal(peer.height, item.height, "Match workflow toolbar controls at " + width);
    }
  }
  assert.equal(await btn("Undo", bar).isEnabled(), true, "Module creation must preserve the same project's edit history");
  await btn("Undo", bar).focus();
  await page.keyboard.press("Control+z");
  await page.getByText("The selected module is no longer in the draft.").waitFor();
  const location = new URL(page.url());
  assert.equal(location.searchParams.get("view"), "schema");
  assert.equal(location.searchParams.has("module"), false);
  assert.equal(await bar.count(), 0);
  const modules = await page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")).modules.map(m => m.name));
  assert.deepEqual(modules, ["claim"]);
  assert.deepEqual(errors, []);
});

for (const runtime of ["node", "go"]) {
  test(runtime + " Workflow bounds late decisions without changing the original deadline", async t => {
    const { page, btn, open, dialog, sizing, errors } = await consoleFor(t);
    page.setDefaultTimeout(15000);
    const design = await sample(runtime);
    policy(design.modules[0]);
    await page.addInitScript(value => {
      if (location.protocol === "http:" && !localStorage.getItem("kimepop.design.1"))
        localStorage.setItem("kimepop.design.1", JSON.stringify(value));
    }, design);
    await open("workflow");
    const edit = btn("Edit guard from draft to submitted");
    await edit.press("Enter");
    await dialog.getByLabel("Late review permission", { exact: true }).waitFor();
    const field = dialog.getByLabel("Extension limit", { exact: true });
    assert.equal(await field.count(), 1, "Allow an explicit close time for late reviews");
    await field.fill("10081");
    await btn("Review transition", dialog).press("Enter");
    await dialog.getByRole("alert").filter({ hasText: /extension/i }).waitFor();
    assert.equal(await field.inputValue(), "10081");
    await field.fill("60");
    await sizing(runtime + "-extension");
    await btn("Review transition", dialog).click();
    await dialog.getByText(/Extension 60 min/).waitFor();
    await btn("Apply transition", dialog).press("Enter");
    await edit.waitFor();
    await page.reload();
    await edit.click();
    assert.equal(await field.inputValue(), "60");
    const saved = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0].behavior.workflowPolicy.guards[0]);
    assert.equal(saved.withinMinutes, 30);
    assert.equal(saved.escalation, "claims:escalate");
    assert.equal(saved.escalationMinutes, 60);
    await page.keyboard.press("Escape");
    await btn("Simulate draft to submitted").click();
    await dialog.getByLabel("Sample quantity", { exact: true }).fill("2");
    await dialog.getByLabel("Sample evidence", { exact: true }).fill("Ready");
    await dialog.getByLabel("Explicit grants · comma separated").fill("claims:escalate");
    await dialog.locator("summary").filter({ hasText: "Simulation clock" }).click();
    await dialog.getByLabel("Entered status · UTC").fill("2026-12-21T16:00:00Z");
    const result = dialog.getByRole("status");
    await dialog.getByLabel("Decision time · UTC").fill("2026-12-21T17:23:30Z");
    await btn("Run simulation", dialog).click();
    await result.filter({ hasText: /All configured checks passed/ }).waitFor();
    assert.match(await result.innerText(), /7 working minutes/);
    assert.match(await result.innerText(), /2026-12-21T17:30:00/);
    await dialog.getByLabel("Decision time · UTC").fill("2026-12-21T17:30:01Z");
    await btn("Run simulation", dialog).press("Enter");
    await result.filter({ hasText: /extension has ended/ }).waitFor();
    assert.deepEqual(errors, []);
  });

  test(runtime + " Workflow opts into bounded expiry without activating an unattended worker", async t => {
    const { page, btn, open, dialog, sizing, errors } = await consoleFor(t);
    const design = await sample(runtime);
    require("../fixtures/expiry-gateway.cjs").setup(design.modules[0]);
    delete design.modules[0].behavior.schedule;
    await page.addInitScript(value => {
      if (location.protocol === "http:" && !localStorage.getItem("kimepop.design.1"))
        localStorage.setItem("kimepop.design.1", JSON.stringify(value));
    }, design);
    await open("workflow");
    const trigger = btn("Schedule checks");
    await trigger.press("Enter", { timeout: 15000 });
    const toggle = dialog.getByRole("checkbox", { name: "Expire eligible records" });
    assert.equal(await toggle.count(), 1, "Offer timers only for a non-decision terminal path.");
    assert.ok(!await toggle.isChecked());
    await toggle.press("Space");
    await dialog.getByLabel("First check in UTC").fill("2026-01-05 09:00");
    await sizing(runtime + "-expiry-edit");
    await btn("Review schedule", dialog).press("Enter");
    await btn("Save schedule", dialog).waitFor({ timeout: 8000 });
    const scope = await dialog.innerText();
    for (const part of ["open → expired","5 minutes","60 minutes","claim:expire","inactive"])
      assert.ok(scope.includes(part), part + " missing in timer review");
    await btn("Save schedule", dialog).click();
    await page.getByText("Schedule v1", { exact:true }).waitFor();
    await page.reload();
    await trigger.click();
    assert.equal(await toggle.isChecked(),true);
    await page.keyboard.press("Escape");
    await dialog.waitFor({state:"hidden"});
    assert.ok(await trigger.evaluate(b => b === document.activeElement));
    assert.equal(await btn("Open Jobs").count(),0);
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0].behavior.schedule);
    assert.deepEqual(saved,{ version:1, first:"2026-01-05T09:00:00Z", minutes:0, attempts:3, expireFrom:"open" });
    const controls = await page.evaluate(async () => {
      const { recordWorkflow } = await import("/review-tasks.js");
      const module = JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0];
      const row = { status:"open", metadata:{ workflow:{ enteredAt:"2026-01-05T09:00:00Z", version:1 } } };
      const timer = recordWorkflow(module, module);
      const advice = record => timer.feedback(record)?.textContent || "";
      const state = {
        command:timer.command(row, ["*"]), window:advice(row),
        old:advice({status:"open",metadata:{workflow:{...row.metadata.workflow,version:2}}}),
        absent:advice({status:"open"}), done:advice({...row,status:"expired"}),
      };
      delete module.behavior.schedule;
      state.normal = recordWorkflow(module,module).command(row,["*"]);
      return state;
    });
    assert.equal(controls.command,"","Records must never offer a manual decision on the worker-only status route.");
    assert.match(controls.window,/Jobs/);
    assert.match(controls.window,/09:05:00/);
    assert.match(controls.window,/10:00:00/);
    assert.doesNotMatch(controls.old + controls.absent,/09:05/);
    assert.match(controls.absent,/unavailable/);
    assert.equal(controls.done,"");
    assert.equal(controls.normal,"Change status");
    assert.deepEqual(errors,[]);
  });

  test(runtime + " Workflow configures a signed notice and defers delivery until approval", async t => {
    const { page, btn, open, dialog, sizing, errors } = await consoleFor(t);
    const design = await sample(runtime);
    policy(design.modules[0]);
    await page.addInitScript(value => {
      if (location.protocol === "http:" && !localStorage.getItem("kimepop.design.1"))
        localStorage.setItem("kimepop.design.1", JSON.stringify(value));
    }, design);
    await open("workflow");
    const trigger = btn("Schedule checks");
    await trigger.press("Enter", { timeout: 10000 });
    const toggle = dialog.getByRole("checkbox", { name: "Notify a team when work is overdue" });
    assert.equal(await dialog.getByRole("checkbox",{name:"Expire eligible records"}).count(),0);
    assert.equal(await toggle.count(), 1, "Allow reviewed notices on both runtimes.");
    assert.ok(!await toggle.isChecked());
    await toggle.press("Space");
    await dialog.getByLabel("First check in UTC").fill("2026-01-05 09:00");
    await dialog.getByLabel("Responsible team").fill("intake");
    const scope = dialog.getByRole("button", { name: /^Notify for · / });
    assert.equal(await scope.count(), 1, "Allow a single timed transition to own team delivery");
    await scope.press("Enter");
    await page.getByText("draft → submitted", { exact: true }).last().click();
    const picker = dialog.getByRole("button", { name: /^Notification template · / });
    await picker.press("Enter");
    await page.keyboard.press("Escape");
    assert.ok(await picker.evaluate(b => b === document.activeElement));
    await picker.click();
    await page.getByText("Follow-up needed", { exact: true }).last().click();
    await dialog.getByLabel("Escalation team").fill("intake");
    await dialog.getByLabel("Escalate after minutes").fill("90");
    await btn("Review schedule", dialog).click();
    await dialog.getByText(/different team/).waitFor({ timeout: 5000 });
    assert.equal(await dialog.getByLabel("Responsible team").inputValue(), "intake");
    await dialog.getByLabel("Escalation team").fill("review");
    await sizing(runtime + "-notice");
    await btn("Review schedule", dialog).press("Enter");
    await dialog.getByText(/intake .* review after 90/).waitFor({ timeout: 5000 });
    await btn("Save schedule", dialog).click();
    await page.getByText("Schedule v1", { exact: true }).waitFor();
    await page.reload();
    await trigger.click();
    assert.ok(await toggle.isChecked());
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0].behavior.schedule);
    assert.deepEqual(saved.notification, { team: "intake", template: "follow-up", escalation: "review", after: 90,
      from: "draft", to: "submitted" });
    assert.match(await scope.innerText(), /draft → submitted/);
    assert.equal(await dialog.getByLabel("Escalation team").inputValue(), "review");
    assert.equal(await btn("Open Jobs").count(), 0);
    assert.deepEqual(errors, []);
  });

  test(runtime + " Workflow saves an inactive deadline schedule in a new SQLite design", async t => {
    const { page, btn, open, dialog, sizing, errors } = await consoleFor(t, null, "America/New_York");
    const design = await sample(runtime);
    policy(design.modules[0]);
    await page.addInitScript(value => {
      if (location.protocol !== "http:" || localStorage.getItem("kimepop.design.1")) return;
      localStorage.setItem("kimepop.design.1", JSON.stringify(value));
    }, design);
    await open("workflow");
    const trigger = btn("Schedule checks");
    await trigger.press("Enter", { timeout: 6000 });
    const first = dialog.getByLabel("First check in UTC");
    await first.fill("2026-02-31T09:00:00Z");
    await btn("Review schedule", dialog).click();
    await dialog.getByText(/UTC start/i).waitFor();
    const local = dialog.getByRole("status").filter({ hasText: /America\/New_York/ });
    assert.equal(await local.count(), 0, "Invalid days must not roll into a misleading preview");
    await first.fill("2026-01-05 01:15");
    await local.waitFor({ timeout: 4000 });
    assert.match(await local.innerText(), /4 Jan 2026.*20:15/);
    await first.fill("2026-01-05 24:00");
    assert.equal(await local.count(), 0);
    await first.fill("2026-01-05T09:00:00Z");
    assert.match(await local.innerText(), /5 Jan 2026.*04:00/);
    await first.fill("2026-01-05 09:00");
    assert.match(await local.innerText(), /5 Jan 2026.*04:00/);
    const daily = dialog.getByRole("checkbox", { name: "Daily in a time zone" });
    await daily.press("Space");
    await dialog.getByLabel("Time zone", { exact: true }).fill("Asia/Tokyo");
    await dialog.getByText(/Asia\/Tokyo.*18:00/).waitFor();
    assert.match(await local.innerText(), /5 Jan 2026.*04:00/);
    await daily.press("Space");
    await dialog.getByLabel("Repeat every (minutes)").fill("60");
    await dialog.getByLabel("Maximum attempts").fill("2");
    await dialog.getByLabel("Initial retry delay (seconds)").fill("8");
    await dialog.getByLabel("Skip after (minutes)").fill("30");
    await sizing(runtime + "-schedule");
    await btn("Review schedule", dialog).press("Enter");
    await dialog.getByText(/inactive/).waitFor();
    await btn("Save schedule", dialog).click();
    await page.getByText(/Schedule v1/, { exact: true }).waitFor();
    assert.equal(await btn("Open Jobs").count(), 0, "a draft cannot activate a service worker");
    await page.reload();
    await page.getByText(/Schedule v1/, { exact: true }).waitFor();
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0].behavior.schedule);
    assert.deepEqual(saved, { version: 1, first: "2026-01-05T09:00:00Z", minutes: 60, attempts: 2, backoff: 8, skipAfter: 30 });
    await trigger.click();
    assert.equal(await first.inputValue(), saved.first);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    const remove = btn("Remove schedule");
    await remove.waitFor({ timeout: 7000 });
    await btn("Undo").waitFor({ timeout: 7000 });
    await remove.press("Enter");
    await dialog.getByText(/claim v1/).waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.getByText("Schedule v1", { exact: true }).waitFor();
    await remove.click();
    await btn("Remove schedule", dialog).click();
    await page.getByText("No schedule", { exact: true }).waitFor();
    await page.keyboard.press("Control+z");
    await page.getByText("Schedule v1", { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() =>
      JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0].behavior.schedule), saved);
    await btn("Redo").press("Enter");
    await page.getByText("No schedule", { exact: true }).waitFor();
    await page.reload();
    await page.getByText("No schedule", { exact: true }).waitFor();
    assert.deepEqual(errors, []);
  });

  for (const automatic of [false, true]) test(runtime + (automatic
    ? " Jobs executes one automatic expiry after explicit host consent"
    : " Jobs performs exactly one reviewed expiry through the service status endpoint"), {
    skip: process.env.KP_OPERATIONS_LIVE !== "1" || runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO,
    timeout: 360000,
  }, async t => {
    const { createHash } = require("node:crypto");
    const { gateway, setup, actor } = require("../fixtures/expiry-gateway.cjs");
    const { root, env, server, request, design } = await require("../fixtures/workflow-service.cjs").service(t,runtime,setup);
    const created = await request("maker","POST","",{quantity:11});
    assert.equal(created.code,201);
    await server.stop();
    const dir = path.dirname(root);
    const profiles = path.join(dir,"timer-profile");
    fs.mkdirSync(profiles,{mode:0o700});
    const db = require("better-sqlite3")(env.DATABASE_URL);
    try {
      const go = runtime === "go";
      db.prepare(go ? "UPDATE kp_records SET data=json_set(data,'$.metadata.workflow.enteredAt',?) WHERE module='claim'"
        : "UPDATE kp_documents SET payload=json_set(payload,'$.metadata.workflow.enteredAt',?) WHERE collection='claim'")
        .run(new Date(Date.now() - 900000).toISOString());
      env.DATABASE_URL = path.join(root,"workflow.db");
      await db.backup(env.DATABASE_URL);
    } finally { db.close(); }
    await server.start(design,"restart",new AbortController().signal,[]);
    const receiver = await gateway(t,dir,server,env);
    const {KIMEPOP_EXPIRY_TOKEN:token,...environment} = receiver.settings;
    const service = createHash("sha256").update(fs.realpathSync(root)).digest("hex");
    const variable = "KIMEPOP_GUI_EXPIRY_TOKEN_" + service.toUpperCase();
    const previous = process.env;
    process.env = { ...env, KIMEPOP_GO:previous.KIMEPOP_GO,KIMEPOP_GUI_TEST_GO:previous.KIMEPOP_GUI_TEST_GO,
      KP_EVIDENCE:previous.KP_EVIDENCE || "",KIMEPOP_GUI_HOME:path.join(dir,"private"),
      KIMEPOP_GUI_DEADLINE_DIR:profiles,[variable]:token };
    t.after(() => { process.env = previous; });
    const { page, btn, open, dialog, sizing, errors } = await consoleFor(t,root);
    const card = page.locator("section").filter({has:page.getByRole("heading",{name:"Deadline checks",exact:true})}).last();
    const submitted = [];
    let exposed = false;
    const observe = value => { if (Object.values(receiver.settings).some(v => value.includes(v))) exposed = true; };
    await page.route("**/operations",async route => {
      observe(route.request().postData() || "");
      const command = route.request().postDataJSON();
      if (command?.action === "deadlines") submitted.push(command.control);
      if (command?.action === "deadlineAutomation") submitted.push(command.enabled ? "start" : "pause");
      // Browser reload may reset a pooled desktopStatus socket. The
      // observer can reconnect on a read. Never replay a submitted action.
      const readOnly = command?.action === "desktopStatus" || command?.action === "status";
      const res = await route.fetch({ maxRetries:readOnly ? 1 : 0 });
      observe(await res.text());
      if (automatic && command?.action === "deadlineAutomation" && command.enabled) {
        // Simulate loss of the receipt after the host committed consent.
        // Check status must recover the result without reauthorizing a scan.
        assert.equal(res.status(),200);
        return route.abort();
      }
      await route.fulfill({response:res});
    });
    await open("jobs");
    await btn("Connections",card).click({timeout:15000});
    await btn("Add connection").click();
    await dialog.getByLabel("Connection name").fill("Timer fixture");
    await dialog.getByLabel("Database file").fill("workflow.db");
    await btn("Test and activate",dialog).click();
    await dialog.waitFor({state:"hidden"});
    await open("jobs");
    await card.getByText(/Timer fixture/).first().waitFor({timeout:15000});
    assert.equal(await btn("Expiry setup",card).count(),1);
    assert.equal(await btn("Activate checks",card).count(),0);
    await btn("Expiry setup",card).press("Enter");
    const setupText = await dialog.innerText();
    for (const part of [variable,actor,"claim:expire","claim:changeStatus"])
      assert.ok(setupText.includes(part),"Show the exact service identity, grant pair and credential reference.");
    const template = await copySetupTemplate(page, "Expiry setup", runtime, root);
    if (!automatic) await sizing(runtime+"-expiry-profile");
    await page.keyboard.press("Escape");
    assert.ok(await btn("Expiry setup",card).evaluate(b => b === document.activeElement));
    await btn("Expiry setup",card).click();
    await btn("Done",dialog).press("Enter");
    await dialog.waitFor({state:"hidden"});
    assert.ok(await btn("Expiry setup",card).evaluate(b => b === document.activeElement));
    assert.deepEqual(submitted,[]);
    const file = path.join(profiles,service+".json");
    const save = () => fs.writeFileSync(file,JSON.stringify({...template,environment}),{mode:0o600});
    save();
    await page.reload();
    await btn("Activate checks",card).click({timeout:15000});
    await btn("Activate checks",dialog).press("Enter");
    await card.getByText("Waiting",{exact:true}).waitFor({timeout:110000});
    assert.equal(receiver.received.length,0);
    fs.rmSync(file);
    await page.reload();
    await btn("Cancel check",card).waitFor();
    assert.equal(await btn("Start automatic checks",card).count(),0);
    assert.equal(await btn("Run due check",card).count(),0);
    save();
    await page.reload();
    await btn("Start automatic checks",card).press("Enter");
    assert.match(await dialog.innerText(),/expired/);
    if (!automatic) {
      await page.keyboard.press("Escape");
      await btn("Run due check",card).click();
    }
    const text = await dialog.innerText();
    for (const part of ["open → expired","Timer fixture","127.0.0.1","5 minutes","60 minutes"])
      assert.ok(text.includes(part),"Include " + part);
    await sizing(runtime+"-expiry-"+(automatic ? "automatic":"confirm"));
    const execute = automatic ? "Start automatic checks" : "Run due check";
    await btn(execute,dialog).press("Enter");
    if (automatic) await btn("Check status").first().click({timeout:15000});
    await card.getByText("Done",{exact:true}).waitFor({timeout:110000});
    await page.reload();
    await card.getByText(/1 expired/).first().waitFor({timeout:15000});
    observe(await page.locator("body").innerText());
    observe(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage])));
    assert.equal(exposed,false);
    assert.deepEqual(submitted,["activate",automatic ? "start" : "run-once"],
      "Only the host submits work after automatic consent.");
    assert.deepEqual(receiver.errors,[]);
    assert.deepEqual(receiver.received,[{revision:1}]);
    const actual = await request("maker","GET","/"+created.data.claimId);
    assert.equal(actual.data.status,"expired");
    assert.equal(actual.data.version,2);
    await btn("Records",card).press("Enter");
    await page.waitForURL(url=>url.searchParams.get("view")==="records");
    assert.deepEqual(new URL(page.url()).searchParams.getAll("module"),["claim"]);
    assert.deepEqual(receiver.received,[{revision:1}]);
    assert.deepEqual(errors,[]);
  });

  test(runtime + " Jobs requires a current private profile to send signed deadline notices", {
    skip: process.env.KP_OPERATIONS_LIVE !== "1" || runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO,
    timeout: 240000,
  }, async t => {
    const { gateway, notifyClaim } = require("../fixtures/deadline-gateway.cjs");
    const { root, env, server, request } = await require("../fixtures/workflow-service.cjs").service(t, runtime, notifyClaim);
    const go = runtime === "go";
    const dir = path.dirname(root);
    const receiver = await gateway(t, dir);
    assert.equal((await request("maker", "POST", "", {
      quantity: 1, cost: "10.01", evidence: "private-example", signedRef: "private-reference",
    })).code, 201);
    await server.stop();
    const db = require("better-sqlite3")(env.DATABASE_URL);
    const table = go ? "kp_records" : "kp_documents", column = go ? "data" : "payload";
    const where = go ? "module='claim'" : "collection='claim'";
    const row = () => db.prepare("SELECT " + column + " AS v FROM " + table + " WHERE " + where).get().v;
    const record = JSON.parse(row());
    record.metadata.workflow.enteredAt = "2024-01-02T00:00:00Z";
    db.prepare("UPDATE " + table + " SET " + column + "=? WHERE " + where).run(JSON.stringify(record));
    t.after(() => db.close());
    const profiles = path.join(dir, "notices");
    fs.mkdirSync(profiles, { mode: 0o700 });
    const previous = process.env;
    process.env = { ...env, KIMEPOP_GO: previous.KIMEPOP_GO, KIMEPOP_GUI_TEST_GO: previous.KIMEPOP_GUI_TEST_GO,
      KP_EVIDENCE: previous.KP_EVIDENCE || "", KIMEPOP_GUI_HOME: path.join(dir, "private"),
      KIMEPOP_GUI_DEADLINE_DIR: profiles };
    t.after(() => { process.env = previous; });
    const { page, btn, open, dialog, sizing, errors } = await consoleFor(t, root);
    const card = page.locator("section").filter({ has: page.getByRole("heading", { name: "Deadline checks", exact: true }) }).last();
    const activity = [];
    let exposed = false;
    const privateValues = [...Object.values(receiver.worker), ...Object.values(receiver.delivery), "private-example", "private-reference"];
    const observe = text => { if (privateValues.some(secret => text.includes(secret))) exposed = true; };
    await page.route("**/operations", async route => {
      const data = route.request().postDataJSON();
      if (data.action === "deadlines") activity.push(data.control);
      observe(JSON.stringify(data));
      const res = await route.fetch();
      observe(await res.text());
      await route.fulfill({ response: res });
    });
    await open("jobs");
    await btn("Connections", card).click({ timeout: 15000 });
    await btn("Add connection").click();
    await dialog.getByLabel("Connection name").fill("Workflow fixture");
    await dialog.getByLabel("Database file").fill("../review.db");
    await btn("Test and activate", dialog).click();
    await dialog.getByText(/project|folder/i).first().waitFor({ timeout: 6000 });
    await db.backup(path.join(root, "workflow.db"));
    await dialog.getByLabel("Database file").fill("workflow.db");
    await btn("Test and activate", dialog).click();
    await dialog.waitFor({ state: "hidden" });
    await open("jobs");
    await card.getByText(/Workflow fixture/).first().waitFor({ timeout: 15000 });
    assert.equal(await btn("Gateway setup", card).count(), 1, "Expose a source-bound setup without collecting keys.");
    assert.equal(await btn("Activate checks", card).count(), 0);
    await btn("Gateway setup", card).press("Enter");
    const template = await copySetupTemplate(page, "Gateway setup", runtime, root);
    const name = template.service + ".json";
    assert.match(name, /^[0-9a-f]{64}\.json$/);
    assert.ok((await dialog.innerText()).includes(name));
    await sizing(runtime + "-notice-profile");
    await page.keyboard.press("Escape");
    assert.ok(await btn("Gateway setup", card).evaluate(b => b === document.activeElement));
    await btn("Gateway setup", card).click();
    await btn("Done", dialog).press("Enter");
    await dialog.waitFor({state:"hidden"});
    assert.ok(await btn("Gateway setup", card).evaluate(b => b === document.activeElement));
    const save = patch => fs.writeFileSync(path.join(profiles, name),
      JSON.stringify({ ...template, environment: receiver.worker, ...patch }), { mode: 0o600 });
    save({ revision: "stale" });
    await page.reload();
    await card.getByText(/Review the gateway profile/).waitFor({ timeout: 12000 });
    assert.equal(await btn("Activate checks", card).count(), 0);
    save();
    await page.reload();
    const act = async action => {
      await btn(action, card).click({ timeout: 15000 });
      const summary = await dialog.innerText();
      assert.ok(["Workflow fixture", "intake", "review", "60 minutes", "127.0.0.1"].every(s => summary.includes(s)));
      observe(summary);
      await btn(action, dialog).press("Enter");
      await dialog.waitFor({ state: "hidden" });
    };
    await act("Activate checks");
    await card.getByText("Waiting", { exact: true }).waitFor({ timeout: 100000 });
    assert.equal(receiver.messages.length, 0);
    fs.rmSync(path.join(profiles, name));
    await page.reload();
    await btn("Cancel check", card).waitFor({ timeout: 15000 });
    assert.equal(await btn("Run due check", card).count(), 0);
    assert.equal(await btn("Start automatic checks", card).count(), 0);
    save();
    await page.reload();
    await btn("Run due check", card).press("Enter", { timeout: 15000 });
    await sizing(runtime + "-notice-review");
    await page.keyboard.press("Escape");
    assert.deepEqual(activity, ["activate"]);
    await act("Run due check");
    await card.getByText("Done", { exact: true }).waitFor({ timeout: 100000 });
    await card.getByText(/2 accepted .*0 confirmed/).waitFor();
    assert.deepEqual(receiver.messages.map(m => m.recipient), ["intake", "review"]);
    assert.equal(receiver.failures(), 0);
    assert.deepEqual(activity, ["activate", "run-once"]);
    await page.reload();
    await card.getByText(/2 accepted .*0 confirmed/).waitFor();
    observe(await page.locator("body").innerText());
    observe(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])));
    assert.equal(exposed, false, "Neither the authorization material nor private records belong on screen or in console responses");
    assert.deepEqual(errors, []);
  });

  test(runtime + " Jobs confirms one deadline, recovers a lost activation, retries and cancels without decisions", {
    skip: process.env.KP_OPERATIONS_LIVE !== "1" || (runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO),
    timeout: 420000,
  }, async t => {
    const previous = process.env;
    const { root, env, run, workspace } = await generate(t, runtime, m => {
      policy(m);
      m.behavior.schedule = { first: "2026-01-01T00:00:00Z", minutes: 60, attempts: 1, version: 1 };
    });
    env.DATABASE_URL = path.join(root, "workflow.db");
    run("migrate", "create", "initial");
    run("migrate", "apply");
    process.env = { ...env, KIMEPOP_GO: previous.KIMEPOP_GO, KIMEPOP_GUI_TEST_GO: previous.KIMEPOP_GUI_TEST_GO,
      KP_EVIDENCE: previous.KP_EVIDENCE || "", KIMEPOP_GUI_HOME: path.join(path.dirname(root), "private") };
    t.after(() => { process.env = previous; });
    const { page, btn, open, dialog, sizing, errors } = await consoleFor(t, root);
    const card = page.locator("section").filter({ has: page.getByRole("heading", { name: "Deadline checks", exact: true }) }).last();
    const writes = [];
    const switches = [];
    let drop = true;
    await page.route("**/operations", async route => {
      const data = route.request().postDataJSON();
      if (data.action === "deadlineAutomation") {
        assert.equal(data.confirmed, true);
        assert.equal(data.prepared, true);
        switches.push(data.enabled);
        if (data.enabled) {
          const result = await route.fetch();
          assert.equal(result.status(), 200);
          return route.abort();
        }
        return route.continue();
      }
      if (data.action !== "deadlines") return route.continue();
      assert.equal(data.confirmed, true);
      assert.equal(data.prepared, true);
      writes.push({ id: data.id, action: data.control });
      if (drop && data.control === "activate") {
        drop = false;
        const result = await route.fetch();
        assert.equal(result.status(), 200);
        return route.abort();
      }
      await route.continue();
    });
    await open("workflow");
    const jobs = btn("Open Jobs");
    if (runtime === "node") await page.getByText(/Migrations & backfills/).filter({
      hasText: /revision/i,
    }).first().waitFor({ timeout: 6000 });
    await jobs.press("Enter", { timeout: 12000 });
    await card.getByText(/active saved connection/i).waitFor({ timeout: 12000 });
    await page.goBack();
    await jobs.waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "Open Jobs");
    assert.equal(new URL(page.url()).searchParams.get("module"), "claim");
    await jobs.click();
    await btn("Connections", card).click();
    await btn("Add connection").click();
    await dialog.getByLabel("Connection name").fill("Workflow fixture");
    await dialog.getByLabel("Database file").fill("workflow.db");
    await btn("Test and activate", dialog).click();
    await dialog.waitFor({ state: "hidden" });
    await open("jobs");
    const openAction = async name => {
      await btn(name, card).first().click({ timeout: 18000 });
      await dialog.getByText(/Workflow fixture/).first().waitFor();
      assert.match(await dialog.innerText(), /claim/);
    };
    const confirm = async name => {
      await btn(name, dialog).click();
      await dialog.waitFor({ state: "hidden" });
    };
    await openAction("Activate checks");
    await sizing(runtime + "-activation");
    await page.keyboard.press("Escape");
    assert.equal(writes.length, 0);
    await openAction("Activate checks");
    await confirm("Activate checks");
    await page.getByText(/Outcome unknown/).first().waitFor();
    await page.reload();
    await card.getByText("Waiting", { exact: true }).waitFor({ timeout: 100000 });
    assert.equal(writes.filter(w => w.action === "activate").length, 1);
    await open("workflow");
    await btn("Remove schedule").click();
    await page.getByRole("alert").filter({ hasText: /cancel 1 active check in Jobs/i }).waitFor();
    assert.equal(await dialog.count(), 0);
    await jobs.click();
    await card.getByText("Waiting", { exact: true }).waitFor();
    const db = require("better-sqlite3")(env.DATABASE_URL);
    t.after(() => db.close());
    if (runtime === "go") db.exec("ALTER TABLE kp_records RENAME TO suspended_records");
    else db.prepare("INSERT INTO kp_documents(collection,record,payload) VALUES ('claim','unavailable','{')").run();
    await openAction("Run due check");
    await confirm("Run due check");
    await card.getByText(/Outcome unknown/).waitFor({ timeout: 100000 });
    assert.equal(await btn("Run due check", card).count(), 0);
    if (runtime === "go") db.exec("ALTER TABLE suspended_records RENAME TO kp_records");
    else db.prepare("DELETE FROM kp_documents WHERE collection='claim' AND record='unavailable'").run();
    await openAction("Refresh deadlines");
    await confirm("Refresh deadlines");
    await card.getByText("Failed", { exact: true }).waitFor({ timeout: 100000 });
    await openAction("Retry check");
    await confirm("Retry check");
    await card.getByText("Waiting", { exact: true }).waitFor({ timeout: 100000 });
    // Wait beyond the existing host loop. Activation and retry must not
    // themselves authorize any automatic processing.
    await page.waitForTimeout(5500);
    assert.equal(await card.getByText(/Last scan/i).count(), 0);
    await openAction("Start automatic checks");
    await confirm("Start automatic checks");
    await btn("Check status").first().click();
    await card.getByText(/0 overdue .*0 need review/i).waitFor({ timeout: 100000 });
    await card.getByText(/Automatic while this host is open/i).waitFor();
    await sizing(runtime + "-jobs", card);
    await openAction("Pause automatic checks");
    await confirm("Pause automatic checks");
    await card.getByText(/Paused by operator/i).waitFor();
    await page.reload();
    await card.getByText(/Paused by operator/i).waitFor();
    await openAction("Cancel check");
    await confirm("Cancel check");
    await card.getByText("Cancelled", { exact: true }).waitFor({ timeout: 100000 });
    await page.reload();
    await card.getByText("Cancelled", { exact: true }).waitFor({ timeout: 40000 });
    assert.equal(await btn("Activate checks", card).count(), 0);
    assert.equal(await btn("Run due check", card).count(), 0);
    assert.equal(new Set(writes.map(w => w.id)).size, 5);
    assert.deepEqual(switches, [true, false]);
    await open("workflow");
    await btn("Remove schedule").click();
    await dialog.getByText(/claim v1/).waitFor();
    await dialog.getByText(/Workflow fixture/).waitFor();
    if (runtime === "node") assert.match(await dialog.innerText(), /Migrations & backfills/);
    await btn("Remove schedule", dialog).click();
    await page.getByText("No schedule", { exact: true }).waitFor();
    const module = () => workspace.read().design.modules.find(m => m.name === "claim").behavior;
    assert.equal(module().schedule.version, 1);
    await btn("Review changes").click();
    await dialog.getByText(/claim v1 .*Cancelled/).first().waitFor({ timeout: 100000 });
    await btn("Apply changes", dialog).click();
    await dialog.getByText("Changes applied", { exact: true }).waitFor({ timeout: 40000 });
    await page.keyboard.press("Escape");
    await page.reload();
    await page.getByText("No schedule", { exact: true }).waitFor();
    assert.equal(module().schedule, undefined);
    assert.equal(module().workflowPolicy.guards[0].withinMinutes, 30);
    // A retired job keeps its historical ID, so a replacement must be able
    // to use a new one even after reloading a service without declarations.
    await btn("Schedule checks").click();
    const version = dialog.getByLabel("Schedule version");
    await version.waitFor({ timeout: 5000 });
    await dialog.getByLabel("First check in UTC").fill("2027-01-04T09:00:00Z");
    await version.fill("0");
    await btn("Review schedule", dialog).click();
    await dialog.getByText(/version of at least/i).waitFor();
    await version.fill("2");
    await btn("Review schedule", dialog).press("Enter");
    await dialog.getByText(/Deadline checks .* v2/).waitFor();
    if (runtime === "node") assert.match(await dialog.innerText(), /Migrations & backfills/);
    await btn("Save schedule", dialog).click();
    await page.getByText("Schedule v2", { exact: true }).waitFor();
    assert.equal(module().schedule, undefined);
    await btn("Review changes").click();
    await btn("Apply changes", dialog).click({ timeout: 100000 });
    await dialog.getByText("Changes applied", { exact: true }).waitFor({ timeout: 40000 });
    await page.keyboard.press("Escape");
    assert.equal(module().schedule.version, 2);
    assert.equal(workspace.read({ deadlineAccess: true }).ready, true);
    if (runtime === "node") {
      // Node fingerprints generated schema declarations. Keep that guard:
      // the changed schedule must be reviewed against the existing ledger.
      const status = () => require("node:child_process").execFileSync(
        process.execPath, ["src/core/jobs/deadlines.js", "status"], { cwd: root, env, stdio: "pipe" });
      assert.throws(status, e => /^Deadline check failed/.test(String(e.stderr)));
      await db.backup(path.join(path.dirname(root), "cancelled.db"));
      await open("migrations", null);
      await btn("Review schema").first().click();
      const apply = btn("Apply revision", dialog);
      await apply.waitFor({ timeout: 35000 });
      assert.ok(await apply.isDisabled());
      await dialog.getByRole("checkbox", { name: /backup/ }).check();
      await apply.click();
      await page.getByText(/Revision verified/).first().waitFor({ timeout: 40000 });
      await btn("Done", dialog).click();
      assert.deepEqual(Object.values(JSON.parse(status())).map(j => j.Status), ["cancelled"]);
    }
    await open("jobs");
    await openAction("Refresh deadlines");
    await confirm("Refresh deadlines");
    await card.getByText("Cancelled", { exact: true }).waitFor({ timeout: 100000 });
    await btn("Activate checks", card).waitFor();
    assert.equal(await btn("Run due check", card).count(), 0);
    assert.deepEqual(errors, []);
  });
}
