const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { browserType } = require("./fixture-engine.cjs");
const { fixture } = require("../fixtures/server-reload.cjs");
test(
  "lost reload consent response is resolved by the same receipt after an unavailable lookup and a page reload",
  { skip: process.env.KP_OPERATIONS_LIVE !== "1", timeout: 160000 },
  async (t) => {
    const { app, env, until } = await fixture(t);
    const browser = await browserType.launch({ env });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 768, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(24000);
    const writes = [], lookups = [];
    await page.route("**/operations", async (route) => {
      const data = route.request().postDataJSON();
      if (data.action === "start") {
        writes.push(data.id);
        const sent = await route.fetch({ timeout: 60000 });
        assert.equal(sent.status(), 200);
        return route.abort("failed");
      }
      if (data.action === "lookup") {
        lookups.push(data.id);
        if (lookups.length === 1) return route.abort("failed");
      }
      return route.continue();
    });
    const button = (name, scope = page) => scope.getByRole("button", { name, exact: true }).first();
    const confirm = async (name) => {
      await button(name).click({ timeout: 60000 });
      await button(name, page.getByRole("dialog")).click();
    };
    const stored = () => page.evaluate(() => sessionStorage.getItem("kimepop.operation." + location.hash));
    await page.goto(app.origin + "/?view=server#project=" + app.session);
    await confirm("Start with reload");
    const unknown = page.locator(".ops-message").getByText(/Outcome unknown/);
    await unknown.waitFor({ timeout: 72000 });
    assert.equal(writes.length, 1);
    assert.ok(writes[0]);
    assert.equal(await stored(), writes[0]);
    await page.reload();
    await unknown.waitFor();
    assert.deepEqual(lookups, [writes[0]]);
    assert.equal(await stored(), writes[0]);
    const running = await until((s) => !s.current && s.server.status === "Running");
    assert.equal(running.runs.filter((r) => r.id === writes[0]).length, 1);
    assert.equal(running.reload.state, "watching");
    await button("Check status", page.locator(".ops-message")).press("Enter");
    await page.getByText(/The host received the previous operation/).waitFor();
    await page.getByText(running.server.origin, { exact: true }).first().waitFor();
    assert.equal(await stored(), null);
    assert.equal(writes.length, 1);
    assert.deepEqual(lookups, [writes[0], writes[0]]);
    await confirm("Stop server");
    const stopped = await until((s) => !s.current && s.server.status === "Stopped");
    assert.equal(stopped.runs.filter((r) => r.title === "Start with reload").length, 1);
  },
);
test(
  "developer explicitly watches trusted JavaScript, sees one live reload and stops without leaving the server screen",
  { skip: process.env.KP_OPERATIONS_LIVE !== "1", timeout: 240000 },
  async (t) => {
    const { app, env, status, change, until } = await fixture(t);
    const browser = await browserType.launch({ env });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(20000);
    if (process.env.KP_RECOVERY_AXE)
      await page.addInitScript({ path: require.resolve("axe-core/axe.min.js") });
    const errors = [],
      actions = [];
    page.on("pageerror", (e) => errors.push(e.name));
    page.on("request", (r) => {
      if (!r.url().endsWith("/operations")) return;
      const d = r.postDataJSON();
      if (["start", "stop", "restart"].includes(d.action)) actions.push([d.action, d.confirmed, d.watch]);
    });
    const button = (name, scope = page) => scope.getByRole("button", { name, exact: true }).first();
    await page.goto(app.origin + "/?view=server#project=" + app.session);
    await button("Start server").waitFor({ timeout: 78000 });
    const trigger = button("Start with reload");
    assert.equal(await trigger.count(), 1, "no explicit watch action");
    const open = page.getByRole("dialog", { name: /reload/i });
    await trigger.press("Enter");
    assert.match(await open.innerText(), /trusted/i);
    assert.match(await open.innerText(), /port/i);
    const layouts = async (label, scope) => {
      for (const [width, text, mode] of [
        [1440, 100, "light"],
        [768, 100, "dark"],
        [768, 100, "forced"],
        [320, 200, "dark"],
      ]) {
        await page.setViewportSize({ width, height: width === 320 ? 720 : 940 });
        await page.emulateMedia({
          colorScheme: mode === "dark" ? "dark" : "light",
          forcedColors: mode === "forced" ? "active" : "none",
        });
        await page.evaluate((n) => (document.documentElement.style.fontSize = n + "%"), text);
        await scope.scrollIntoViewIfNeeded();
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, label + "-" + width + "-" + mode + ".png"),
          });
        assert.deepEqual(
          await scope.evaluate((d) =>
            [d, ...d.querySelectorAll("header,footer,button,.body,.ops-item")]
              .filter((e) => e.clientWidth && e.scrollWidth > e.clientWidth + 1)
              .map((e) => e.tagName),
          ),
          [],
        );
        if (mode !== "forced" && process.env.KP_RECOVERY_AXE)
          assert.deepEqual(
            await scope.evaluate(async (d) =>
              (
                await axe.run(d, {
                  runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
                })
              ).violations.map((v) => v.id),
            ),
            [],
          );
      }
      await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
      await page.setViewportSize({ width: 1440, height: 940 });
    };
    await layouts("consent", open);
    await page.keyboard.press("Escape");
    await open.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.textContent.includes("Start with reload"));
    assert.equal((await status()).server.status, "Stopped");
    await trigger.click();
    await button("Start with reload", open).click();
    const initial = await until((s) => !s.current && s.server.status === "Running");
    await page
      .getByText(/Watching JavaScript/)
      .first()
      .waitFor();
    change();
    const updated = await until((s) => !s.current && s.reload?.count === 1);
    assert.notEqual(initial.server.origin, updated.server.origin);
    const row = page.locator(".ops-item").filter({ hasText: "Development reload" }).first();
    await row.getByText(/1 reload\b/).waitFor({ timeout: 28000 });
    await page.getByText(updated.server.origin, { exact: true }).first().waitFor();
    await layouts("active", row);
    assert.ok(
      await button("Restart server").isDisabled(),
      "Review the new project revision before manual restart",
    );
    assert.ok(await button("Check health").isDisabled());
    assert.ok(await button("Stop server").isEnabled());
    await button("Reopen project").click();
    await row.getByText(/1 reload\b/).waitFor({ timeout: 78000 });
    await page.waitForFunction(
      () =>
        !document.querySelector('[aria-label="Reopen project"]') &&
        document.querySelector('[aria-label="Restart server"]:not(:disabled)'),
    );
    assert.ok(await button("Check health").isEnabled());
    await button("Stop server").press("Enter");
    await button("Stop server", page.getByRole("dialog")).press("Enter");
    await until((s) => !s.current && s.server.status === "Stopped");
    assert.deepEqual(actions, [
      ["start", true, true],
      ["stop", true, undefined],
    ]);
    assert.deepEqual(errors, []);
  },
);
