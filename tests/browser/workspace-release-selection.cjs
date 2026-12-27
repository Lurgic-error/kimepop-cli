const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { browserType } = require("./fixture-engine.cjs");
const linked = require("../workspace-links-fixture.cjs");

test(
  "review filtered release selections without mistaking local evidence for target status",
  {
    timeout: 220000,
  },
  async (t) => {
    const { KP_AXE: axe, KP_EVIDENCE: evidence, KP_OPERATIONS_LIVE: live } = process.env;
    const app = await linked(t, process.env.KIMEPOP_GO ? "go" : "node");
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    if (axe) await page.addInitScript({ path: axe });
    page.setDefaultTimeout(15000);
    const errors = [],
      calls = [],
      writes = [];
    page.on("pageerror", (e) => errors.push(e.name));
    page.on("request", (req) => {
      if (req.method() !== "POST") return;
      if (req.url() === app.origin + "/service") calls.push(req.postDataJSON().verb);
      if (req.url() === app.origin + "/operations" && !["status", "desktopStatus"].includes(req.postDataJSON().action))
        writes.push(req.postDataJSON().action);
    });
    const by = (role, name, parent = page) => parent.getByRole(role, { name, exact: true }).first();
    const button = (name, parent) => by("button", name, parent);
    const action = button("Review release selection");
    const drawer = by("dialog", "Release selection");
    const search = by("searchbox", "Find a service");
    const enter = (name) => button("Releases for " + name, drawer);
    const focus = async (n) => {
      await n.waitFor();
      assert.ok(await n.evaluate((el) => document.activeElement === el));
    };
    async function capture(name, width = 1440, theme = "light", size = 100) {
      await page.setViewportSize({ width, height: 880 });
      await page.emulateMedia({
        colorScheme: theme === "dark" ? "dark" : "light",
        forcedColors: theme === "forced" ? "active" : "none",
      });
      await page.evaluate((n) => (document.documentElement.style.fontSize = n + "%"), size);
      if (evidence) await page.screenshot({ path: path.join(evidence, name + ".png") });
      const result = await page.evaluate(async (scan) => {
        const root = document.querySelector("dialog[open]") || document.querySelector(".ws-ops");
        const overflow = [
          root,
          ...root.querySelectorAll(".body,.ws-steps,li,.ws-line,button,footer,.ws-buttons,.ws-roster"),
        ]
          .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.className);
        const heights = [];
        for (const parent of root.querySelectorAll("footer,.ws-buttons,.ws-line")) {
          const top = new Map();
          for (const el of parent.querySelectorAll(":scope > button")) {
            const bounds = el.getBoundingClientRect();
            if (top.has(bounds.top) && top.get(bounds.top) !== bounds.height) heights.push(el.className);
            top.set(bounds.top, bounds.height);
          }
        }
        const axe = scan
          ? (
              await window.axe.run(root, {
                runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
              })
            ).violations.map((v) => v.id)
          : [];
        return { overflow, heights, axe };
      }, Boolean(axe));
      assert.deepEqual(result, { overflow: [], heights: [], axe: [] }, name);
    }
    async function choose(from, to) {
      await button("Environment · " + from).click();
      await by("option", to).press("Enter");
      await button("Environment · " + to).waitFor();
    }
    await page.goto(app.origin + "/?view=workspace&task=operations#project=" + app.token);
    await search.waitFor();
    assert.equal(await action.count(), 0);
    await choose("Development", "Staging");
    await capture("target-list");
    assert.equal(await action.count(), 1, "Review the exact release selection before opening a service");
    assert.ok(await action.isDisabled());
    assert.equal(await button("Local server").count(), 0);
    await button("Service").click();
    await button("Select visible").click();
    await search.fill("orders");
    await action.press("Enter");
    await enter("orders").waitFor();
    assert.match(await drawer.innerText(), /1 outside the current filter/);
    assert.match(await drawer.innerText(), /No recent local checks/);
    assert.match(await drawer.innerText(), /Staging · 2 services/);
    await capture("release-1440");
    await capture("release-768", 768, "forced");
    await capture("release-320", 320, "dark", 200);
    await enter("invoicing").focus();
    await enter("invoicing").scrollIntoViewIfNeeded();
    await focus(enter("invoicing"));
    await capture("release-320-owner", 320, "dark", 200);
    assert.ok(
      await enter("invoicing").evaluate(
        (el) => el.getBoundingClientRect().width >= el.parentElement.clientWidth - 1,
      ),
      "The stacked service action should use the full row",
    );
    await page.keyboard.press("Escape");
    await focus(action);
    assert.equal(await search.inputValue(), "orders");
    await capture("target-list-320", 320, "dark", 200);
    await capture("target-list-768", 768, "dark");
    assert.match(await page.locator(".ws-history").innerText(), /Development or Testing/);
    await page.route("**/service", (route) => route.abort(), { times: 1 });
    await action.click();
    await drawer.getByRole("alert").waitFor();
    assert.equal(await enter("orders").count(), 0);
    await button("Refresh review", drawer).click();
    await enter("orders").waitFor();
    let finish;
    const pending = new Promise((resolve) => (finish = resolve));
    await page.route(
      "**/service",
      async (route) => {
        const response = await route.fetch();
        await pending;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    const response = page.waitForResponse(
      (r) => r.url().endsWith("/service") && r.request().postDataJSON().verb === "openRelease",
    );
    await enter("orders").click();
    await drawer.getByText("Checking the service", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await focus(action);
    finish();
    assert.ok((await response).ok());
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    await focus(action);
    assert.equal(new URL(page.url()).searchParams.get("view"), "workspace");
    await action.click();
    await enter("orders").waitFor();
    const { revision, profiles } = await app.call("read");
    await app.call("profile", {
      revision,
      environment: "staging",
      selection: ["orders"],
      confirmed: true,
      version: profiles.staging.version,
      id: randomUUID(),
    });
    await enter("orders").click();
    await drawer.getByRole("alert").waitFor();
    assert.equal(await enter("orders").count(), 0);
    assert.equal(new URL(page.url()).searchParams.get("view"), "workspace");
    await capture("stale-target", 768);
    await button("Refresh review", drawer).click();
    await enter("invoicing").waitFor();
    await enter("invoicing").press("Enter");
    await page.waitForURL((url) => url.searchParams.get("view") === "releases");
    const owner = async () =>
      (await app.request("/project", {}, 200, new URL(page.url()).hash.slice("#project=".length))).design
        .name;
    assert.equal(new URL(page.url()).searchParams.get("workspaceTarget"), "staging");
    assert.equal(await owner(), "invoicing");
    const staging = await browser.newPage();
    await staging.goto(page.url());
    await staging.getByText("Workspace target", {exact:true}).first().waitFor();
    await page.goBack();
    await focus(search);
    assert.equal(await search.inputValue(), "orders");
    assert.equal(await page.locator('th[aria-sort="descending"]').count(), 1);
    await choose("Staging", "Production");
    await search.fill("orders");
    await button("Select visible").click();
    if (live === "1") assert.equal((await app.run("validate", "testing", ["orders"])).state, "Passed");
    await action.click();
    await enter("orders").waitFor();
    assert.equal(await enter("invoicing").count(), 0);
    assert.match(await drawer.innerText(), /Outside this selection · invoicing/);
    assert.match(await drawer.innerText(), /Production · 1 service/);
    if (live === "1") assert.match(await drawer.innerText(), /Testing · Passed/);
    await capture("production-review", 1440);
    await capture("production-review-small", 320, "dark", 200);
    await enter("orders").click();
    await page.waitForURL((url) => url.searchParams.get("view") === "releases");
    assert.equal(new URL(page.url()).searchParams.get("workspaceTarget"), "production");
    await page.getByText("Workspace target", { exact: true }).first().waitFor();
    assert.match(await page.locator("main").innerText(), /production/i);
    assert.equal(await owner(), "orders");
    await page.goBack();
    await focus(button("Manage orders"));
    assert.equal(await search.inputValue(), "orders");
    await page.goForward();
    await page.waitForURL(url => url.searchParams.get("view") === "releases");
    await page.getByText("Workspace target",{exact:true}).first().waitFor();
    await staging.reload();
    await staging.getByText("Workspace target",{exact:true}).first().waitFor();
    assert.match(await staging.locator("main").innerText(), /staging/i);
    assert.match(await page.locator("main").innerText(), /production/i);
    const altered = new URL(page.url());
    altered.searchParams.set("workspaceTarget","staging");
    await page.goto(altered.href);
    await page.getByText(/Reopen Releases from Workspace operations/).first().waitFor();
    assert.equal(await button("Prepare request").count(),0);
    await page.goBack();
    await page.getByText("Workspace target",{exact:true}).first().waitFor();
    assert.equal(calls.filter((v) => v === "openRelease").length, 4);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  },
);
