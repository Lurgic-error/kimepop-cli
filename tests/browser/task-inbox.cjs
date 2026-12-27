// Browser acceptance on disposable designs and signed-in, generated services.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { once } = require("node:events");
const { randomBytes, randomUUID } = require("node:crypto");
const { setTimeout: wait } = require("node:timers/promises");
const { browserType } = require("./fixture-engine.cjs");
const { sample, generate } = require("../fixtures/workflow-service.cjs");
const gui = require("../../gui/server");

const button = (root, name) => root.getByRole("button", { name, exact: true }).last();
const latest = page => page.locator("dialog[open]").last();
async function choose(page, name, value) {
  const control = latest(page).getByRole("button", { name: new RegExp("^" + name + " · ") });
  if (name === "Review action" && !await control.count()) {
    await latest(page).getByText(value, { exact: true }).first().waitFor();
    return;
  }
  if (await control.getAttribute("aria-label") === name + " · " + value) return;
  await control.press("Enter");
  await page.getByRole("option", { name: value, exact: true }).press("Enter");
}
async function responsive(page, container, name, folder) {
  for (const [width, size, scheme, forced] of [
    [1440, 100, "light", "none"], [768, 100, "dark", "none"],
    [320, 200, "dark", "none"], [768, 100, "light", "active"],
  ]) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: scheme, forcedColors: forced, reducedMotion: "reduce" });
    await page.evaluate(size => { document.documentElement.style.fontSize = size + "%"; }, size);
    await page.waitForTimeout(145);
    const target = name.endsWith("-recovery") ? container.getByLabel("Compensation permission") :
      name.endsWith("-guidance") ? container.getByLabel("Public guidance") :
      name === "configure" ? container.getByLabel("Delegation window in minutes") :
      name.endsWith("-approve") ? container.getByLabel("Case reference") :
        name === "workflow-inbox" ? button(container, "Task inbox") :
        container.getByRole("button", { name: /^(Record selection · )?Task inbox$/ });
    await target.focus();
    await target.evaluate(el => el.scrollIntoView({ block: "center" }));
    await target.click({ trial: true });
    assert.ok(await target.evaluate(el => el === document.activeElement), name + " reachable at " + width);
    if (name.endsWith("-guidance"))
      assert.ok(await target.evaluate(el => el.scrollWidth <= el.clientWidth + 2),
        "Guidance should wrap at " + width + "px without horizontal input scrolling.");
    const shape = await container.evaluate(el => {
      const visible = selector => [...el.querySelectorAll(selector)].filter(x => x.clientWidth > 0);
      const group = visible(".adm-task-filter button");
      return {
        fits: [el, ...visible(".body,.adm-review-facts,.adm-task-filter,.wf-layout,.wf-controls,.adm-table,button")]
          .every(n => n.scrollWidth <= n.clientWidth + 2) && document.documentElement.scrollWidth <= innerWidth + 2,
        heights: new Set(group.map(n => n.offsetHeight)).size <= 1,
        joined: group.every((n, i) => {
          const previous = group[i - 1];
          return !previous || (Math.abs(n.offsetLeft - previous.offsetLeft - previous.offsetWidth) <= 1 ||
            Math.abs(n.offsetTop - previous.offsetTop - previous.offsetHeight) <= 1);
        }),
      };
    });
    assert.deepEqual(shape, { fits: true, heights: true, joined: true }, name + " at " + width);
    if (forced === "active" && name !== "configure" && !name.endsWith("-guidance") && !name.endsWith("-recovery")) {
      const visible = await container.evaluate(el => {
        if (!matchMedia("(forced-colors: active)").matches) return true;
        const visibleRule = (edge, pseudo) => {
          if (!edge) return false;
          const separator = getComputedStyle(edge, pseudo);
          // WebKit emulates the media query but does not implement
          // forced-color-adjust. Check actual paint and geometry everywhere.
          return separator.height === "1px" && separator.width === edge.clientWidth + "px" &&
            (!CSS.supports("forced-color-adjust", "none") || separator.forcedColorAdjust === "none") &&
            separator.backgroundColor !== "rgba(0, 0, 0, 0)" &&
            separator.backgroundColor !== getComputedStyle(el).backgroundColor;
        };
        return visibleRule(el.querySelector(":scope > header"), "::after") &&
          (el.tagName !== "DIALOG" || visibleRule(el.querySelector(":scope > form > footer"), "::before"));
      });
      assert.ok(visible, "Show the full-width " + name + " divider in forced colors");
    }
    if (folder) await page.screenshot({
      path: path.join(folder, name + "-" + width + "-" + (forced === "active" ? "forced" : scheme) + ".png"),
    });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "light", forcedColors: "none" });
  await page.evaluate(() => { document.documentElement.style.fontSize = "100%"; });
}

test("Workflow editor opts in to delegation and simulates an independently approved transfer", async t => {
  const host = await gui({ port: "0", chooseFolder: null });
  t.after(async () => { host.close(); await once(host, "close"); });
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const design = await sample("node");
  design.modules[0].behavior.workflowPolicy = {
    version: 1, guards: [{ from: "draft", to: "submitted", claimMinutes: 15,
      reviewers: [{ permission: "review:legal", count: 1 }] }],
  };
  await page.addInitScript(draft => {
    if (location.protocol === "http:" && !localStorage.getItem("kimepop.design.1"))
      localStorage.setItem("kimepop.design.1", JSON.stringify(draft));
  }, design);
  page.setDefaultTimeout(18000);
  const saved = () => page.evaluate(() =>
    JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0].behavior.workflowPolicy.guards[0]);
  const errors = [];
  page.on("pageerror", e => errors.push(e.name));
  await page.goto("http://127.0.0.1:" + host.address().port + "/?view=workflow&module=claim");
  await button(page, "Edit guard from draft to submitted").waitFor();
  assert.equal(await button(page, "Task inbox").count(), 0, "Do not offer guest designs access to live queues");
  await button(page, "Edit guard from draft to submitted").click();
  const drawer = latest(page);
  await drawer.getByLabel("Assignment window in minutes").waitFor();
  const option = drawer.getByLabel("Allow temporary delegation");
  assert.equal(await option.count(), 1, "Assigned reviews need an explicit opt-in for delegation");
  assert.equal(await option.isChecked(), false);
  await option.press("Space");
  const duration = drawer.getByLabel("Delegation window in minutes");
  await duration.fill("16");
  await button(drawer, "Review transition").click();
  await drawer.getByText(/delegation window between/i).waitFor();
  assert.equal((await saved()).delegateMinutes, undefined);
  await duration.fill("3");
  await option.press("Space");
  await option.press("Space");
  assert.equal(await duration.inputValue(), "3");
  await page.keyboard.press("Escape");
  await button(page, "Keep editing").click();
  assert.equal(await duration.inputValue(), "3");
  await duration.focus();
  await responsive(page, drawer, "configure", process.env.KP_EVIDENCE);
  await button(drawer, "Review transition").click();
  await drawer.getByText(/Delegation.*3 min/).waitFor();
  await button(drawer, "Apply transition").click();
  await page.reload();
  await button(page, "Simulate draft to submitted").click();
  assert.equal((await saved()).delegateMinutes, 3);
  const simulate = async (action, expected) => {
    await choose(page, "Routing step", action);
    if (action !== "Record vote") await drawer.getByLabel("Sample case reference").fill("Case.17");
    await button(drawer, "Run simulation").press("Enter");
    await drawer.getByRole("status").filter({ hasText: expected }).waitFor();
  };
  await simulate("Request assignment", /No vote recorded/);
  await simulate("Assign reviewer", /No vote recorded/);
  await button(drawer, "Next reviewer").click();
  await simulate("Request assignment", /No vote recorded/);
  await simulate("Delegate vote", /No vote recorded/);
  await drawer.getByText(/Awaiting approval.*reviewer-2/).waitFor();
  await simulate("Record vote", /active assignment/);
  await simulate("Approve delegation", /No vote recorded/);
  await drawer.getByText(/Delegated to reviewer-2/).waitFor();
  await simulate("Record vote", /passed/);
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});

for (const runtime of ["go", "node"]) test(runtime + " Workflow configures a named correction edge and checks it locally", async t => {
  const host = await gui({ port: "0", chooseFolder: null });
  t.after(async () => { host.close(); await once(host, "close"); });
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const design = await sample(runtime);
  design.modules[0].behavior.workflowPolicy = {
    version: 1, guards: [{ from: "submitted", to: "returned", reason: true }],
  };
  await page.addInitScript(draft => {
    if (location.protocol === "http:" && !localStorage.getItem("kimepop.design.1"))
      localStorage.setItem("kimepop.design.1", JSON.stringify(draft));
  }, design);
  page.setDefaultTimeout(15000);
  const saved = () => page.evaluate(() =>
    JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0].behavior.workflowPolicy.guards[0]);
  const errors = [];
  page.on("pageerror", e => errors.push(e.name));
  await page.goto("http://127.0.0.1:" + host.address().port + "/?view=workflow&module=claim");
  await button(page, "Edit guard from submitted to returned").press("Enter");
  const drawer = latest(page);
  await drawer.getByLabel("Required permission", { exact: true }).waitFor();
  assert.equal(await drawer.getByRole("button", { name: /^Decision type · / }).count(), 1);
  await choose(page, "Decision type", "Reject");
  await drawer.getByText(/live IAM/i).first().waitFor();
  const guidance = drawer.getByLabel("Public guidance", { exact: true });
  const message = "Correct the evidence and submit it for review.";
  await guidance.fill(message);
  await button(drawer, "Review transition").click();
  await drawer.getByText(/A decision needs an explicit transition/i).waitFor();
  assert.equal((await saved()).decision, undefined);
  await drawer.getByLabel("Required permission", { exact: true }).fill("claims:reject");
  await choose(page, "Decision type", "Standard transition");
  await choose(page, "Decision type", "Reject");
  assert.equal(await guidance.inputValue(), message);
  await page.keyboard.press("Escape");
  await button(page, "Keep editing").press("Enter");
  assert.equal(await guidance.inputValue(), message);
  await responsive(page, drawer, runtime + "-guidance", process.env.KP_EVIDENCE);
  await button(drawer, "Review transition").click();
  await drawer.getByText(/Reject.*Independent reviewer/).waitFor();
  await button(drawer, "Apply transition").click();
  await page.reload();
  await button(page, "Simulate submitted to returned").press("Enter");
  assert.deepEqual(await saved(), { from: "submitted", to: "returned", reason: true,
    independent: true, permission: "claims:reject", decision: "reject", guidance: message });
  await drawer.getByLabel("Sample case reference").fill("Case-29");
  await button(drawer, "Run simulation").press("Enter");
  await drawer.getByRole("status").filter({ hasText: /passed/ }).waitFor();
  await drawer.getByLabel("Actor is the creator").press("Space");
  await button(drawer, "Run simulation").press("Enter");
  await drawer.getByRole("status").filter({ hasText: /independent human/i }).waitFor();
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});

test("Workflow provides a direct link to the saved module inbox and restores focus on Back", async t => {
  const { root } = await generate(t, "node", module => {
    Object.assign(module.behavior.workflowPolicy.guards[1], {
      reviewers: [{ permission: "review:legal", count: 1 }], claimMinutes: 30,
    });
  });
  const host = await gui({ port: "0", chooseFolder: async () => root });
  t.after(async () => { host.close(); await once(host, "close"); });
  const origin = "http://127.0.0.1:" + host.address().port;
  const chosen = await fetch(origin + "/choose", { method: "POST",
    headers: { origin, "content-type": "application/json" }, body: "{}" });
  assert.equal(chosen.status, 200);
  const { session } = await chosen.json();
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 768, height: 840 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(18000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.name));
  await page.goto(origin + "/?view=workflow&module=claim#project=" + session)
    .catch(() => { throw Error("Could not open the synthetic workflow editor."); });
  await button(page, "Edit guard from submitted to approved").waitFor();
  const link = button(page, "Task inbox");
  assert.equal(await link.count(), 1, "The configured review needs a direct path to its saved queue");
  await responsive(page, link.locator("xpath=ancestor::section[1]"), "workflow-inbox", process.env.KP_EVIDENCE);
  await page.setViewportSize({ width: 768, height: 840 });
  await link.press("Enter");
  assert.equal(new URL(page.url()).search, "?view=records&module=claim&queue=inbox");
  await page.evaluate(() => history.back());
  await link.waitFor();
  assert.equal(new URL(page.url()).search, "?view=workflow&module=claim");
  await page.waitForFunction(() => document.activeElement?.textContent.trim() === "Task inbox");
  assert.deepEqual(errors, []);
});

test("Task inbox bounds each read to four pages and rejects ambiguous rows and cancelled reads", async t => {
  const host = await gui({ port: "0", chooseFolder: null });
  t.after(async () => { host.close(); await once(host, "close"); });
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:" + host.address().port + "/");
  // Synthetic pages exercise the browser loader independently of the two
  // live services below. Never request a fifth page until the user asks.
  const result = await page.evaluate(async () => {
    const { taskWindow } = await import("/review-tasks.js");
    const abort = new AbortController();
    const reads = [];
    const read = async page => {
      reads.push(page);
      return {
        data: Array.from({ length: page === 5 ? 1 : 50 }, (_, i) => ({ id: page + "-" + i })),
        meta: { hasNext: page < 5, pages: 5 },
      };
    };
    const batch = n => taskWindow(read, n, "id", abort.signal);
    const first = await batch(1);
    const firstPages = [...reads];
    const second = await batch(2);
    const failures = [];
    for (const request of [
      async () => ({ data: [{ id: "same" }], meta: { hasNext: true } }),
      async () => ({ data: [{}] }),
      async () => { abort.abort(); return read(1); },
    ]) {
      try { await taskWindow(request, 1, "id", abort.signal); }
      catch (error) { failures.push(error.name === "AbortError" ? "cancelled" : error.message); }
    }
    return { firstPages, firstCount: first.items.length, second: second.items.map(i => i.id),
      next: [first.meta.hasNext, second.meta.hasNext], failures };
  });
  assert.deepEqual(result.firstPages, [1, 2, 3, 4]);
  assert.equal(result.firstCount, 200);
  assert.deepEqual(result.second, ["5-0"]);
  assert.deepEqual(result.next, [true, false]);
  assert.equal(result.failures.length, 3);
  assert.match(result.failures[0], /Refresh the inbox/);
  assert.match(result.failures[1], /Refresh the inbox/);
  assert.equal(result.failures[2], "cancelled");
});

for (const runtime of ["node", "go"]) test(runtime + " Workflow reserves a unique audit event for one case decision", async t => {
  const host = await gui({ port: "0", chooseFolder: null });
  t.after(async () => { host.close(); await once(host, "close"); });
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const design = await sample(runtime);
  await page.addInitScript(value => {
    if (location.protocol === "http:" && !localStorage.getItem("kimepop.design.1"))
      localStorage.setItem("kimepop.design.1", JSON.stringify(value));
  }, design);
  const errors = [];
  page.on("pageerror", e => errors.push(e.name));
  page.setDefaultTimeout(18000);
  await page.goto("http://127.0.0.1:" + host.address().port + "/?view=workflow&module=claim");
  const edit = button(page, "Edit guard from submitted to approved");
  await edit.press("Enter");
  const drawer = latest(page);
  await drawer.getByRole("button", { name: /^Decision type · / }).press("Enter");
  const option = page.getByRole("option", { name: "Record decision", exact: true });
  assert.equal(await option.count(), 1, "An independent case decision can carry its own event.");
  await option.press("Enter");
  const code = drawer.getByLabel("Audit event", { exact: true });
  await code.fill("system.changed");
  await button(drawer, "Review transition").click();
  await drawer.getByRole("alert").filter({ hasText: /audit event/i }).waitFor();
  assert.equal(await code.inputValue(), "system.changed");
  await code.fill("claims.approved");
  await choose(page, "Decision type", "Standard transition");
  assert.equal(await code.count(), 0);
  await choose(page, "Decision type", "Record decision");
  assert.equal(await code.inputValue(), "claims.approved");
  await responsive(page, drawer, runtime + "-audit-guidance", process.env.KP_EVIDENCE);
  await button(drawer, "Review transition").click();
  await latest(page).getByText(/claims[.]approved/).waitFor();
  await button(page, "Apply transition").click();
  await page.reload();
  await edit.click();
  assert.equal(await code.inputValue(), "claims.approved");
  const stored = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0].behavior.workflowPolicy.guards[1]);
  assert.deepEqual(stored, { ...design.modules[0].behavior.workflowPolicy.guards[1],
    decision: "record", auditEvent: "claims.approved" });
  assert.deepEqual(errors, []);
});

for (const runtime of ["node", "go"]) test(runtime + " Workflow adds a compensation path in one reviewed edit", async t => {
  const host = await gui({ port: "0", chooseFolder: null });
  t.after(async () => { host.close(); await once(host, "close"); });
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const design = await sample(runtime);
  const errors = [];
  page.on("pageerror", e => errors.push(e.name));
  page.setDefaultTimeout(12000);
  await page.addInitScript(draft => {
    if (location.protocol === "http:" && !localStorage.getItem("kimepop.design.1"))
      localStorage.setItem("kimepop.design.1", JSON.stringify(draft));
  }, design);
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0]);
  await page.goto("http://127.0.0.1:" + host.address().port + "/?view=workflow&module=claim");
  await button(page, "Edit guard from draft to submitted").waitFor();
  const trigger = button(page, "Add recovery");
  assert.equal(await trigger.count(), 1, "Add all recovery steps together.");
  await trigger.press("Enter");
  const drawer = latest(page);
  await choose(page, "Starting status", "submitted");
  await drawer.getByLabel("Completed step status").fill("reserved");
  await drawer.getByLabel("Failure status").fill("failed");
  await drawer.getByLabel("Perform permission").fill("claims:perform");
  await drawer.getByLabel("Report permission").fill("claims:reportFailure");
  const grant = drawer.getByLabel("Compensation permission");
  await grant.fill("claims:perform");
  await button(drawer, "Review recovery").click();
  await drawer.getByText(/three distinct business permissions/).waitFor();
  await grant.fill("claims:compensate");
  await grant.press("Escape");
  await button(page, "Keep editing").click();
  assert.equal(await grant.inputValue(), "claims:compensate");
  await responsive(page, drawer, runtime + "-recovery", process.env.KP_EVIDENCE);
  await button(drawer, "Review recovery").click();
  await button(page, "Save recovery").waitFor();
  const summary = await latest(page).innerText();
  assert.ok(["submitted → reserved", "reserved → failed", "failed → submitted", "claims:perform",
    "claims:reportFailure", "claims:compensate", "local status"].every(label => summary.includes(label)));
  assert.equal((await saved()).statuses.includes("failed"), false);
  await button(page, "Save recovery").press("Enter");
  const edit = button(page, "Edit guard from failed to submitted");
  await edit.waitFor();
  const after = await saved();
  assert.deepEqual(after.behavior.workflowPolicy.guards.slice(0, 2), design.modules[0].behavior.workflowPolicy.guards);
  assert.deepEqual(after.behavior.workflowPolicy.guards.slice(2).map(g => g.decision), ["perform", "reportFailure", "compensate"]);
  await button(page, "Undo").click();
  await trigger.waitFor();
  assert.equal((await saved()).statuses.includes("reserved"), false);
  await button(page, "Redo").click();
  await edit.waitFor();
  await page.reload();
  await edit.waitFor();
  assert.deepEqual(await saved(), after);
  await edit.click();
  await drawer.getByText(/only the local status/i).first().waitFor();
  await page.keyboard.press("Escape");
  await button(page, "Simulate failed to submitted").click();
  await drawer.getByLabel("Sample quantity").fill("2");
  await drawer.getByLabel("Sample case reference").fill("Case-7");
  await button(drawer, "Run simulation").click();
  await drawer.getByRole("status").filter({ hasText: /passed/i }).waitFor();
  await drawer.getByLabel("Completed decision on this record").press("Space");
  await button(drawer, "Run simulation").click();
  await drawer.getByRole("status").filter({ hasText: /Review the last completed step/ }).waitFor();
  await page.keyboard.press("Escape");
  await button(page, "Remove recovery").click();
  await latest(page).getByText(/3 transitions/).waitFor();
  await page.keyboard.press("Escape");
  await edit.waitFor();
  assert.deepEqual(await saved(), after);
  await button(page, "Remove recovery").click();
  await button(latest(page), "Remove recovery").click();
  await trigger.waitFor();
  const retired = await saved();
  assert.deepEqual(retired.behavior.transitions.submitted, design.modules[0].behavior.transitions.submitted);
  assert.deepEqual(retired.behavior.transitions.failed, []);
  assert.deepEqual(retired.behavior.workflowPolicy.guards, design.modules[0].behavior.workflowPolicy.guards);
  await button(page, "Undo").click();
  await edit.waitFor();
  assert.deepEqual(await saved(), after);
  assert.deepEqual(errors, []);
});

// Generate a real embedded issuer for the personalized task queue. Every
// operator signs in independently. Credentials stay inside the fixture.
async function signedIn(t, runtime, decisions = false) {
  const recovery = decisions === "recovery";
  const events = decisions === "events";
  const before = process.env;
  const binary = before.KIMEPOP_GUI_TEST_GO || before.KIMEPOP_GO;
  // Stop this service before generate()'s later hook removes its source.
  let host, browser, stop;
  t.after(async () => {
    try {
      await browser?.close();
      if (stop) await stop();
    } finally {
      if (host) {
        host.close();
        await once(host, "close");
      }
      process.env = before;
    }
  });
  const { root, run, env } = await generate(t, runtime, module => {
    if (runtime === "go") module.behavior.auditTrail = true;
    if (recovery) return require("../fixtures/workflow-compensation.cjs")(module);
    if (events) return Object.assign(module.behavior.workflowPolicy.guards[1], {
      decision: "record", auditEvent: "claims.approved",
      withinMinutes: 30, escalation: "claims:late", escalationMinutes: 60,
    });
    if (decisions) return require("../fixtures/workflow-decisions.cjs")(module);
    Object.assign(module.behavior.workflowPolicy.guards[1], {
      reviewers: [{ permission: "review:legal", count: 1 }], claimMinutes: 30, delegateMinutes: 15, withinMinutes: 60,
    });
  });
  run("add-iam");
  run("generate");
  Object.assign(env, {
    KIMEPOP_ACCOUNT_POLICY: JSON.stringify({ sessionLimit: 15 }),
    JWT_ISSUER: "urn:fixture:issuer", JWT_AUDIENCE: "urn:fixture:claims", TENANT_ID: "local",
    SERVICE_PURPOSE: "claims", GOFLAGS: "-p=1", GOPROXY: "off",
  });
  if (runtime === "go") {
    run("migrate", "create", "initial");
    run("migrate", "apply");
  } else require("node:child_process").execFileSync(process.execPath, ["src/db.js", "migrate"],
    { cwd: root, env, stdio: "pipe" });
  browser = await browserType.launch();
  process.env = { ...env, KIMEPOP_GUI_TEST_GO: binary, KIMEPOP_GO: binary };
  host = await gui({ port: "0", chooseFolder: async () => root });
  const origin = "http://127.0.0.1:" + host.address().port;
  const headers = { origin, "content-type": "application/json" };
  const post = async (path, body = {}) => {
    const reply = await fetch(origin + "/" + path, { method: "POST", headers, redirect: "error",
      body: JSON.stringify(body) }).catch(() => { throw Error("Lost synthetic fixture response"); });
    assert.equal(reply.status, 200, path + " " + (body.action || "") + " HTTP " + reply.status);
    return reply.json();
  };
  const session = headers["x-kimepop-session"] = (await post("choose")).session;
  const { revision } = await post("project");
  const admin = (action, data) => post("admin", { action, id: randomUUID(), revision, confirmed: true, ...data });
  const call = async (route, body, expected = 200, params, query) => {
    const result = await admin("call", { route, body, params, query });
    assert.equal(result.status, expected, "Synthetic " + route + " HTTP " + result.status);
    return result.body.data;
  };
  async function manage(action) {
    const id = randomUUID();
    await post("operations", { revision, id, action, confirmed: true });
    for (let i = 0; i < 1200; i++) {
      const job = (await post("operations", { revision, action: "status" })).runs.find(r => r.id === id);
      if (job?.finished) return assert.equal(job.status, "Passed", action);
      await wait(100);
    }
    throw Error("Timed out while checking the managed service.");
  }
  const login = name => ({ email: name + "@example.test", password: randomBytes(24).toString("hex") });
  const people = { maker: login("maker"), holder: login("holder"), peer: login("peer"), router: login("router") };
  const signIn = async who => {
    await admin("disconnect");
    assert.equal((await admin("login", people[who])).status, 200);
  };
  assert.equal((await admin("seed", people.maker)).status, 201);
  await manage("start");
  stop = () => manage("stop");
  await signIn("maker");
  const common = ["claim:read", "claim:changeStatus", "workflow:human"];
  const roles = events ? [
    ["legal", "role:finance", "claims:approve"],
    ["routing", "role:finance", "claims:approve"],
  ] : recovery ? [
    ["legal", "claims:perform", "claims:reportFailure", "claims:compensate", "role:operations"],
    ["routing", "claims:compensate"],
  ] : decisions ? [
    ["author", "claim:create", "claim:update", "claims:resubmit", "claims:withdraw", "claims:reject"],
    ["legal", "claims:reject", "claims:cancel", "claims:resubmit"],
    ["routing", "claims:reopen"],
  ] : [
    ["legal", "role:finance", "claims:approve", "review:legal"],
    ["routing", "role:finance", "claims:approve", "workflow:assign"],
  ];
  for (const [name, ...permissions] of roles)
    await call("POST /api/v1/roles", { name, permissions: [...common, ...permissions] }, 201);
  for (const who of ["holder", "peer", "router"])
    await call("POST /api/v1/users", { ...people[who], fullName: "Local " + who,
      roles: [who === "router" ? "routing" : decisions === true && who === "holder" ? "author" : "legal"] }, 201);
  if (decisions === true) await signIn("holder");
  const seed = { quantity: 1, cost: "10.01", verified: true, evidence: "Evidence.10", signedRef: "Confirmed.75" };
  // Include records on both sides of the normal register page boundary.
  const first = await call("POST /api/v1/claims", seed, 201);
  if (!decisions) await call("POST /api/v1/claims/bulk", { items: Array.from({ length: 50 }, () => ({ ...seed })) }, 201);
  const last = decisions ? null : await call("POST /api/v1/claims", seed, 201);
  const status = "PATCH /api/v1/claims/{claimId}/status";
  for (const { claimId } of recovery ? [] : [first, last].filter(Boolean))
    await call(status, { status: "submitted", version: 1 }, 200, { claimId });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", e => errors.push(e.name));
  page.setDefaultTimeout(18000);
  const open = async (who, view = "records") => {
    await signIn(who);
    await page.goto("about:blank");
    await page.goto(origin + "/?view=" + view + "&module=claim#project=" + session)
      .catch(() => { throw Error("Could not open the synthetic Records console."); });
    if (view === "workflow") await button(page, "Task inbox").press("Enter");
    await button(page, view === "audit" ? "Read history" : "Review tasks").waitFor();
  };
  return { page, errors, open, signIn, status, admin, call, first: first.claimId, last: last?.claimId, folder: before.KP_EVIDENCE };
}

for (const runtime of ["node", "go"]) test(runtime + " Signed workflow event filters the current record audit and retains the service action",
  { timeout: 420000 }, async t => {
    const { page, errors, open, call, first, status } = await signedIn(t, runtime, "events");
    await open("peer");
    await button(page, "Task inbox").press("Enter");
    const row = page.locator(".adm-table tr").filter({ hasText: first });
    await button(row, "View record").press("Enter");
    await button(page, "Review task").press("Enter");
    const task = page.getByRole("dialog", { name: "Review task" });
    await task.waitFor();
    if (await task.getByRole("button", { name: /^Next status · / }).count())
      await choose(page, "Next status", "Record decision · approved");
    assert.match(await task.innerText(), /Late review closes/);
    assert.match(await task.innerText(), /working min, rounded up at/);
    await task.getByLabel("Case reference", { exact: true }).fill("Event-2");
    await button(task, "Review decision").press("Enter");
    const confirm = page.getByRole("dialog", { name: "Record decision · 1 claim" });
    await confirm.waitFor();
    const summary = await confirm.innerText();
    for (const fact of [first, "Event-2", "claims.approved", "approved"])
      assert.ok(summary.includes(fact), "Review one record, its case reference, event and target before confirming.");
    await button(confirm, "Cancel").press("Enter");
    assert.equal(await task.getByLabel("Case reference", { exact: true }).inputValue(), "Event-2");
    await button(task, "Review decision").press("Enter");
    // Discard only the browser reply after the signed service write. Recover
    // through the actual console attempt and reconcile with the audit trail.
    const writes = [], lookups = [];
    let outcome;
    const intercept = async route => {
      const body = route.request().postDataJSON();
      if (body?.action === "status") lookups.push(body.id);
      if (!body?.confirmed || body.route !== status) return route.continue();
      writes.push(body.id);
      outcome = (await (await route.fetch()).json()).status;
      await route.abort();
    };
    await page.route("**/admin", intercept);
    await button(confirm, "Record decision").press("Enter");
    const check = button(page, "Check status");
    await check.waitFor();
    assert.equal(outcome, 200);
    await page.reload();
    await page.getByText(/No tasks for you in this module/).waitFor();
    await check.press("Enter");
    await button(page, "Refresh results").waitFor();
    await page.unroute("**/admin", intercept);
    assert.equal(writes.length, 1);
    assert.ok(writes[0]);
    assert.deepEqual(lookups, writes);
    const rowData = await call("GET /api/v1/claims/{claimId}", undefined, 200, { claimId: first });
    assert.equal(rowData.version, 3);
    assert.equal(rowData.status, "approved");
    assert.equal(rowData.metadata.workflow.receipt.reference, "Event-2");
    assert.equal(rowData.metadata.workflow.receipt.auditEvent, "claims.approved");
    await open("maker", "audit");
    await page.getByLabel("Record ID", { exact: true }).fill(first);
    await button(page, "Read history").press("Enter");
    const history = page.getByRole("dialog", { name: "Record history" });
    await history.waitFor();
    const search = history.getByRole("textbox", { name: "Search Events" });
    await search.fill("claims.approved");
    const rows = history.locator("tbody tr");
    await rows.first().waitFor();
    assert.equal(await rows.count(), 1);
    const event = await rows.first().innerText();
    assert.match(event, /CLAIM_STATUS_CHANGED/);
    assert.match(event, /claims[.]approved/);
    await rows.first().getByText("Inspect").click();
    const evidence = await rows.first().innerText();
    assert.ok(evidence.includes(rowData.metadata.workflow.receipt.id));
    assert.doesNotMatch(evidence, /Event-2|workflow:human|role:finance/);
    await search.fill("claims.withdrawn");
    assert.equal(await rows.count(), 0);
    await search.fill("");
    assert.ok(await rows.count() > 1);
    // Wait for the independent retention read before stopping this service.
    // The fixture has no configured archive and should offer setup guidance.
    await history.getByText(/To lock event metadata/).waitFor();
    assert.deepEqual(errors, []);
  });

for (const runtime of ["node", "go"]) test(runtime + " Record compensation confirms the exact receipt and hides tasks from prior actors",
  { timeout: 420000 }, async t => {
    const { page, errors, open, status, call, first, folder } = await signedIn(t, runtime, "recovery");
    const row = page.locator(".adm-table tr").filter({ hasText: first });
    const inbox = async actor => {
      await open(actor);
      await button(page, "Task inbox").press("Enter");
      await page.locator('.adm-table[aria-label="Task inbox"]').waitFor();
    };
    const read = () => call("GET /api/v1/claims/{claimId}", undefined, 200, { claimId: first });
    const deny = async actor => {
      await inbox(actor);
      await page.getByText(/No tasks for you in this module/).waitFor();
      assert.equal(await row.count(), 0);
    };
    let version = 1;
    const decide = async (actor, caption, target, prior) => {
      await inbox(actor);
      await row.waitFor();
      assert.ok((await row.innerText()).includes(caption));
      await button(row, "View record").press("Enter");
      if (prior) assert.ok((await latest(page).innerText()).includes(prior.id));
      await button(page, "Review task").press("Enter");
      const panel = page.getByRole("dialog", { name: "Review task" });
      await panel.waitFor();
      if (await panel.getByRole("button", { name: /^Next status · / }).count())
        await choose(page, "Next status", caption + " · " + target);
      const reason = "Case-" + version;
      const input = panel.getByLabel("Case reference", { exact: true });
      await input.fill(reason);
      if (version === 3) await responsive(page, panel, runtime + "-compensate-approve", folder);
      const confirm = page.getByRole("dialog", { name: caption + " · 1 claim", exact: true });
      await button(panel, "Review decision").press("Enter");
      await confirm.waitFor();
      const summary = await confirm.innerText();
      for (const value of [first, reason, target, ...(prior ? [prior.id, prior.reference] : [])])
        assert.ok(summary.includes(value), "Explicit local receipt review");
      if (version === 3) {
        assert.match(summary, /only the local status/i);
        assert.ok(summary.includes(prior.operation.id));
      }
      await button(confirm, "Cancel").click();
      assert.equal(await input.inputValue(), reason);
      assert.equal((await read()).version, version);
      await button(panel, "Review decision").click();
      const pending = page.waitForResponse(r => r.url().endsWith("/admin") && r.request().postDataJSON()?.confirmed);
      await button(confirm, caption).press("Enter");
      const response = await pending;
      const sent = response.request().postDataJSON();
      assert.equal(sent.route, status);
      assert.deepEqual(sent.params, { claimId: first });
      assert.deepEqual(sent.body, { reason, version, status: target });
      assert.equal((await response.json()).status, 200);
      await panel.waitFor({ state: "hidden" });
      await page.getByText(new RegExp("^Status changed to " + target + "[.]")).waitFor();
      const record = await read();
      assert.equal(record.version, ++version);
      return record.metadata.workflow.receipt;
    };
    const operation = await decide("holder", "Perform step", "reserved");
    await deny("holder");
    const failure = await decide("peer", "Report failure", "failed", operation);
    await deny("holder");
    await deny("peer");
    const done = await decide("router", "Compensate locally", "available", failure);
    await open("router");
    await button(row, "View record").click();
    const details = await latest(page).innerText();
    for (const ref of [done, operation, failure]) assert.ok(details.includes(ref.id) && details.includes(ref.reference));
    assert.deepEqual(errors, []);
  });

for (const runtime of ["node", "go"]) test(runtime + " Named decisions show personal corrections and independent exits",
  { timeout: 420000 }, async t => {
    const { page, errors, open, status, call, first, folder } = await signedIn(t, runtime, true);
    const row = page.locator(".adm-table tr").filter({ hasText: first });
    const caption = {
      reject: "Reject", resubmit: "Resubmit", withdraw: "Withdraw", cancel: "Cancel record", reopen: "Reopen",
    };
    let version = 2;
    const inbox = async actor => {
      await open(actor);
      const trigger = button(page, "Task inbox");
      assert.equal(await trigger.count(), 1, "Show the personal inbox for named decision steps");
      await trigger.press("Enter");
      await page.locator('.adm-table[aria-label="Task inbox"]').waitFor();
    };
    const decide = async (who, decision, target) => {
      await inbox(who);
      await row.waitFor();
      await button(row, "View record").press("Enter");
      const drawer = latest(page);
      if (version === 3) {
        await drawer.getByText(/Correct the evidence and submit it for review/).first().waitFor();
        await drawer.getByText(/Case-2/).first().waitFor();
      }
      await button(page, "Review task").press("Enter");
      const panel = page.getByRole("dialog", { name: "Review task" });
      await panel.waitFor();
      if (await panel.getByRole("button", { name: /^Next status · / }).count())
        await choose(page, "Next status", caption[decision] + " · " + target);
      const field = panel.getByLabel("Case reference", { exact: true });
      const ref = "Case-" + version;
      if (version === 2) {
        await field.fill("unsafe spaces");
        await button(panel, "Review decision").click();
        await panel.getByText(/Enter a case reference/).waitFor();
        assert.equal(await field.inputValue(), "unsafe spaces");
      }
      await field.fill(ref);
      if (version === 3) await responsive(page, panel, runtime + "-decision-approve", folder);
      const title = caption[decision] + " · 1 claim";
      await button(panel, "Review decision").click();
      const confirm = page.getByRole("dialog", { name: title, exact: true });
      await confirm.waitFor();
      const summary = await confirm.innerText();
      assert.ok([first, ref, target].every(x => summary.includes(x)));
      await button(confirm, "Cancel").click();
      assert.equal(await field.inputValue(), ref);
      await button(panel, "Review decision").click();
      const pending = page.waitForResponse(r => r.url().endsWith("/admin") && r.request().postDataJSON()?.confirmed);
      await button(confirm, caption[decision]).press("Enter");
      const response = await pending;
      const sent = response.request().postDataJSON();
      assert.equal(sent.route, status);
      assert.deepEqual(sent.body, { reason: ref, version, status: target });
      assert.equal(sent.params.claimId, first);
      assert.equal((await response.json()).status, 200);
      await panel.waitFor({ state: "hidden" });
      await page.getByText(new RegExp("^Status changed to " + target + "[.]")).waitFor();
      await page.locator('.adm-table[aria-label="Task inbox"]').waitFor();
      const record = await call("GET /api/v1/claims/{claimId}", undefined, 200, { claimId: first });
      assert.equal(record.version, ++version);
      assert.equal(record.metadata.workflow.receipt.decision, decision);
      assert.equal(record.metadata.workflow.receipt.reference, ref);
    };
    await inbox("holder");
    assert.match(await row.innerText(), /Withdraw/);
    assert.doesNotMatch(await row.innerText(), /Reject/);
    await decide("peer", "reject", "returned");
    await inbox("peer");
    await page.getByText(/No tasks for you in this module/).waitFor();
    assert.equal(await row.count(), 0, "A peer with resubmit permission cannot act for the creator.");
    await decide("holder", "resubmit", "submitted");
    await decide("holder", "withdraw", "withdrawn");
    await decide("holder", "resubmit", "submitted");
    await decide("peer", "cancel", "cancelled");
    await decide("router", "reopen", "submitted");
    assert.deepEqual(errors, []);
  });

for (const runtime of ["node", "go"]) test(runtime + " Task inbox protects active assignment, reviewer eligibility and confirmation",
  { timeout: 420000 }, async t => {
    const { page, open, errors, admin, call, status, first, last, folder } = await signedIn(t, runtime);
    const inbox = button(page, "Task inbox");
    const search = page.getByLabel("Search Task inbox", { exact: true });
    const row = id => page.locator(".adm-table tr").filter({ hasText: id });
    const inspect = async (id = first, reviewData = false) => {
      await button(row(id), "View record").press("Enter");
      await button(page, "Review task").waitFor();
      assert.equal(await button(page, "Review history").count(), 0, "Voting grants cannot open audit history");
      // A live review task has a disclosure. Completed records instead show
      // their data directly alongside history.
      if (reviewData) {
        const data = latest(page).locator("details").filter({has:page.getByText("Record data", {exact:true})});
        const summary = data.locator("summary");
        assert.equal(await data.evaluate(el => el.open), false);
        await summary.press("Enter");
        assert.ok(await data.evaluate(el => el.open));
        assert.ok((await data.innerText()).includes(id));
        await summary.press("Space");
        assert.equal(await data.evaluate(el => el.open), false);
      }
      await button(page, "Review task").press("Enter");
      await page.getByRole("dialog", { name: "Review task" }).waitFor();
    };
    async function myTasks(who) {
      await open(who);
      assert.equal(await inbox.count(), 1, "Expose the signed-in task inbox for assigned reviews.");
      await inbox.press("Enter");
      await row(first).waitFor();
      assert.equal(await inbox.getAttribute("aria-pressed"), "true");
      assert.ok(await inbox.evaluate(el => el === document.activeElement));
    }
    await myTasks("holder");
    await row(last).waitFor();
    assert.equal(await page.locator(".adm-table tbody tr").count(), 2, "Show both tasks from 52 authorized records");
    const panel = page.locator(".adm-task-filter").locator("xpath=ancestor::section[1]");
    await responsive(page, panel, runtime + "-inbox", folder);
    await button(panel, "Record ID").click();
    await search.fill("no-match");
    await page.getByText(/No matching results/).waitFor();
    await search.fill(first);
    assert.equal(await page.locator(".adm-table tbody tr").count(), 1);
    await page.reload();
    await row(first).waitFor();
    assert.equal(await search.inputValue(), first);
    assert.equal(await inbox.getAttribute("aria-pressed"), "true");
    await page.locator('.adm-table th[aria-sort="ascending"]').waitFor();
    await inspect(first, true);
    const drawer = page.getByRole("dialog", { name: "Review task", exact: true });
    const field = drawer.getByLabel("Case reference", { exact: true });
    assert.equal(await drawer.locator(".picker").count(), 0, "Present a fixed request with no false choices");
    assert.ok(await field.evaluate(el => el === document.activeElement));
    const columns = await drawer.evaluate((drawer, id) => [id, "submitted", "approved", "Request assignment"]
      .map(value => [...drawer.querySelectorAll("dd,strong")].find(node => node.textContent === value))
      .map(node => node && Math.round(node.getBoundingClientRect().left)), first);
    assert.ok(columns.every(x => x && x === columns[0]), "Align fixed record, status and action values");
    const act = async (verb, action, version) => {
      await choose(page, "Review action", verb);
      const ref = "Case." + version;
      await (action ? field : drawer.getByLabel("Decision reason", { exact: true })).fill(ref);
      await button(drawer, "Review decision").click();
      const review = latest(page);
      const summary = await review.innerText();
      assert.ok(summary.includes(first) && summary.includes(ref) && summary.includes("approved") && summary.includes("Version"));
      if (action) assert.match(summary, /No vote/);
      if (version === 9) {
        // Lose only the reply after a real service and console transaction.
        let sent;
        let count = 0;
        // Exercise temporary lookup failures without changing the service's
        // recorded result. The final lookup reads the real stored receipt.
        const attempts = [];
        let release;
        const paused = new Promise(resolve => { release = resolve; });
        const intercept = async route => {
          const request = route.request().postDataJSON();
          if (request?.action === "status") {
            attempts.push(request.id);
            if (attempts.length === 1) return route.abort();
            if (attempts.length === 2) return route.fulfill({ json: { state: "pending" } });
            if (attempts.length === 3) {
              await paused;
              return route.abort().catch(() => {});
            }
          }
          if (!request?.confirmed || request.route !== status) return route.continue();
          count++;
          sent = request;
          const actual = await route.fetch();
          assert.equal((await actual.json()).status, 200);
          await route.abort();
        };
        await page.route("**/admin", intercept);
        await button(review, verb).click();
        await button(page, "Check status").waitFor();
        assert.ok(sent?.id && sent.params.claimId === first && sent.body.reason === ref);
        await page.reload();
        await inbox.waitFor();
        const check = button(page, "Check status");
        await check.click();
        await page.getByText(/Status unavailable/).waitFor();
        await check.click();
        await page.getByText(/Operation still running/).waitFor();
        try {
          const checking = page.waitForRequest(r => r.url().endsWith("/admin") && r.postDataJSON()?.action === "status");
          await check.click();
          await checking;
          await page.reload();
        } finally { release(); }
        await check.click();
        await button(page, "Refresh results").waitFor();
        // A status lookup may complete before the list read started by
        // reload. Let that read finish before changing the active session.
        await row(first).waitFor();
        assert.equal(count, 1);
        assert.ok(attempts.length === 4 && attempts.every(id => id === sent.id));
        await page.unroute("**/admin", intercept);
        return;
      }
      const response = page.waitForResponse(r => r.url().endsWith("/admin") && r.request().postDataJSON()?.confirmed);
      await button(review, verb).click();
      const result = await response;
      const sent = result.request().postDataJSON();
      assert.equal(sent.params.claimId, first);
      assert.equal(sent.route, status);
      assert.deepEqual(sent.body, { version, reason: ref,
        ...(action ? { reviewTask: { action, to: "approved" } } : { status: "approved" }) });
      assert.equal((await result.json()).status, 200);
      await page.getByText(action ? /No vote recorded\. Status remains submitted/ : /^Status changed to approved\./).waitFor();
    };
    await act("Request assignment", "request", 2);
    await row(first).getByText("Waiting for approval", { exact: true }).waitFor();
    await inspect();
    assert.ok(await button(drawer, "Review decision").isDisabled(), "The applicant cannot self-assign");
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "hidden" });
    await page.keyboard.press("Escape");
    await page.locator("dialog[open]").waitFor({ state: "hidden" });
    await myTasks("router");
    assert.equal(await row(last).count(), 0, "A coordinator cannot request a vote");
    await inspect();
    await act("Assign reviewer", "assign", 3);
    await myTasks("peer");
    assert.equal(await search.inputValue(), "", "A previous user's filter cannot move to this account");
    await inspect();
    await act("Request assignment", "request", 4);
    await open("holder", "workflow");
    await row(first).waitFor();
    assert.equal(await inbox.getAttribute("aria-pressed"), "true");
    await inspect();
    const options = drawer.getByRole("button", { name: /^Review action · / });
    await options.press("Enter");
    await page.getByRole("option", { name: "Delegate vote" }).waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await options.getAttribute("aria-expanded"), "false");
    assert.ok(await options.evaluate(el => el === document.activeElement));
    await choose(page, "Review action", "Delegate vote");
    await field.fill("Case.5");
    await page.evaluate(() => history.back());
    await page.getByRole("dialog", { name: "Unsaved changes" }).getByRole("button", { name: "Cancel" }).click();
    assert.equal(new URL(page.url()).search, "?view=records&module=claim&queue=inbox");
    assert.equal(await field.inputValue(), "Case.5");
    assert.ok((await drawer.innerText()).includes(first));
    await page.keyboard.press("Escape");
    await button(page, "Cancel").click();
    assert.equal(await field.inputValue(), "Case.5");
    assert.ok((await drawer.innerText()).includes("Case.4"));
    await act("Delegate vote", "delegate", 5);
    await myTasks("router");
    await inspect();
    assert.ok((await drawer.innerText()).includes("Case.5"));
    await responsive(page, drawer, runtime + "-approve", folder);
    await act("Approve delegation", "approveDelegation", 6);
    await myTasks("holder");
    assert.match(await row(first).innerText(), /Reclaim vote/);
    await inspect();
    await act("Reclaim vote", "reclaim", 7);
    await myTasks("peer");
    await inspect();
    await act("Request assignment", "request", 8);
    await myTasks("holder");
    await inspect();
    await act("Delegate vote", "delegate", 9);
    await myTasks("router");
    await inspect();
    await act("Approve delegation", "approveDelegation", 10);
    await myTasks("peer");
    assert.match(await row(first).innerText(), /Record vote/);
    await inspect();
    for (const evidence of ["Case.8", "Case.9", "Case.10"])
      assert.ok((await drawer.innerText()).includes(evidence));
    await act("Record vote", "", 11);
    assert.equal(await row(first).count(), 0);
    assert.ok(await row(last).isVisible());
    await page.getByText(/No longer in this list/).waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent.trim() === "Task inbox");
    const current = await call("GET /api/v1/claims/{claimId}", undefined, 200, { claimId: first });
    assert.equal(current.status, "approved");
    assert.equal(current.version, 12);
    assert.equal(current.metadata.workflow.pending, undefined);
    // Simulate the other tab submitting a request after this tab opened.
    // The old tab must keep its reference and must not write a second request.
    await inspect(last);
    await field.fill("Case.preserved");
    await call(status, { version: 2, reason: "Case.claimed",
      reviewTask: { action: "request", to: "approved" } }, 200, { claimId: last });
    await button(drawer, "Review decision").click();
    const stale = page.waitForResponse(r => r.url().endsWith("/admin") && r.request().postDataJSON()?.confirmed);
    await button(latest(page), "Request assignment").click();
    assert.equal((await (await stale).json()).status, 409);
    await drawer.getByRole("alert").waitFor();
    assert.equal(await field.inputValue(), "Case.preserved");
    await page.keyboard.press("Escape");
    await button(page, "Discard changes").click();
    const second = await call("GET /api/v1/claims/{claimId}", undefined, 200, { claimId: last });
    assert.equal(second.version, 3);
    assert.equal(second.metadata.workflow.pending.claims.request.reference, "Case.claimed");
    const info = await admin("describe");
    const unrelated = await admin("permitted-routes", { archiveScope: info.archiveScope, reviewModule: "missing" });
    assert.equal(unrelated.reviewSubject, undefined);
    await open("maker");
    if (!await row(first).count()) await button(page, "Next").click();
    await button(row(first), "View record").click();
    await latest(page).getByText(first, { exact: true }).first().waitFor();
    assert.equal(await button(page, "Review history").count(), 1, "Use a permitted record-specific audit route");
    const historyReads = [];
    const loseHistory = request => {
      const data = request.request().postDataJSON();
      if (data.action !== "call" || !data.route?.endsWith("/audit")) return request.continue();
      historyReads.push(data.params?.claimId);
      return historyReads.length === 1 ? request.abort("failed") : request.continue();
    };
    await page.route("**/admin", loseHistory);
    await button(page, "Review history").click();
    const events = page.getByRole("dialog", { name: "Review history", exact: true });
    await button(events, "Retry").waitFor();
    assert.equal(await events.getByText("Vote reclaimed", { exact: true }).count(), 0);
    await button(events, "Retry").press("Enter");
    await events.getByText("Vote reclaimed", { exact: true }).waitFor();
    await page.unroute("**/admin", loseHistory);
    assert.deepEqual(historyReads, [first, first], "Retry must read the same record exactly once");
    assert.equal(await button(events, "Retry").count(), 0);
    assert.equal(await events.getByText("Delegation approved", { exact: true }).count(), 2);
    assert.ok((await events.innerText()).includes(first));
    assert.ok(!(await events.innerText()).includes("@example.test"));
    await page.keyboard.press("Escape");
    await events.waitFor({ state: "hidden" });
    assert.ok(await button(page, "Review history").evaluate(e => e === document.activeElement));
    let reads = 0;
    page.on("request", r => {
      if (r.url().endsWith("/admin") && r.postDataJSON()?.route?.startsWith("GET /api/v1/claims")) reads++;
    });
    for (const [link, message] of [
      ["module=missing&queue=inbox", /Unknown or ambiguous module/],
      ["module=claim&module=claim&queue=inbox", /Unknown or ambiguous module/],
      ["module=claim&queue=all", /Task inbox unavailable/],
      ["module=claim&queue=inbox&queue=inbox", /Task inbox unavailable/],
      ["queue=inbox", /Task inbox unavailable/],
    ]) {
      const url = new URL(page.url());
      url.search = "?view=records&" + link;
      await page.goto(url.href).catch(() => { throw Error("Could not load the invalid route fixture."); });
      await page.getByText(message).first().waitFor();
      assert.equal(await search.count(), 0, link);
      assert.equal(reads, 0, "Never substitute another queue for " + link);
    }
    assert.deepEqual(errors, []);
  });
