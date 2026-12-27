const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const setup = require("../workspace-fixture.cjs");

test(
  "workspace operations retain selection, confirm one real build and recover its lost response",
  {
    timeout: 200000,
  },
  async (t) => {
    const { origin, pick, read, request } = await setup(t, "node");
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 910 } });
    if (process.env.KP_AXE) await page.addInitScript({ path: process.env.KP_AXE });
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.setDefaultTimeout(12000);
    const named = (role, name, at = page) => at.getByRole(role, { name, exact: true }).first();
    const click = (n, at) => named("button", n, at).click();
    const choose = async (label, option) => {
      await click(label);
      await named("option", option).click();
    };
    async function shot(name) {
      if (process.env.KP_AXE && ["desktop", "result", "details", "768", "320"].includes(name)) {
        const violations = await page.evaluate(async () => {
          const scope = document.querySelector("dialog[open]") || document.querySelector(".ws-ops");
          const result = await window.axe.run(scope, {
            runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          });
          return result.violations.map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target) }));
        });
        assert.deepEqual(violations, [], name + " accessible controls");
      }
      assert.deepEqual(
        await page.evaluate(() =>
          Array.from(
            document.querySelectorAll(
              "html,body,#editor,#module,.ws-ops,.ws-ops table,.ws-ops .ws-tools,.ws-ops tbody td,dialog[open],dialog[open] .body",
            ),
          )
            .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
            .map((el) => [el.localName, el.className, el.scrollWidth - el.clientWidth]),
        ),
        [],
      );
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "workspace-ops-" + name + ".png") });
    }
    const token = await pick();
    await page.goto(origin + "/?view=workspace#project=" + token);
    await named("button", "Operations").press("Enter");
    await named("heading", "Workspace operations").waitFor();
    assert.equal(new URL(page.url()).searchParams.get("task"), "operations");
    const search = named("searchbox", "Find a service");
    await search.waitFor();
    await shot("desktop");
    assert.equal(await named("button", "Review validation").count(), 1);
    await search.fill("missing");
    await page.getByText("No matching services", { exact: true }).waitFor();
    await search.fill("vendors");
    await click("Select visible");
    await page.getByText("1 selected", { exact: true }).waitFor();
    await search.fill("");
    await choose("Task · Validate", "Build");
    await click("Review build");
    const confirm = named("dialog", "Review build");
    await confirm.waitFor();
    assert.match(await confirm.innerText(), /vendors/);
    assert.doesNotMatch(await confirm.innerText(), /catalog(\s·|\s*$)/m);
    await page.keyboard.press("Escape");
    assert.ok(await named("checkbox", "Select vendors").isChecked());
    await click("Review build");
    let lost = 0;
    await page.route("**/service", async (route) => {
      let data;
      try {
        data = route.request().postDataJSON();
      } catch {}
      if (data?.verb !== "commit") return route.continue();
      lost++;
      await route.fetch();
      await route.abort("failed");
    });
    await click("Build 1 service", confirm);
    await page.getByText("Outcome unknown", { exact: true }).first().waitFor();
    await page.reload();
    await named("button", "Check status").waitFor();
    await click("Check status");
    await page
      .locator(".ws-current")
      .getByText("Passed", { exact: true })
      .first()
      .waitFor({ timeout: 60000 });
    assert.equal(lost, 1);
    const view = await read();
    const { session } = await request("/service", { revision: view.revision, name: "vendors" }, 200, token);
    const child = await request("/operations", { action: "status" }, 200, session);
    assert.equal(child.runs.filter((r) => r.kind === "build").length, 1);
    await page.unroute("**/service");
    await shot("result");
    const fold = page.locator(".ws-current details > summary").first();
    assert.equal(await fold.evaluate((s) => getComputedStyle(s).listStyleType), "none");
    assert.equal(await fold.locator("svg").count(), 1);
    await click("Manage vendors");
    await named("dialog", "Manage vendors").waitFor();
    await named("dialog", "Manage vendors").getByText("Build · Passed", { exact: true }).waitFor();
    await shot("details");
    await page.keyboard.press("Escape");
    assert.equal(
      await page.evaluate(() => document.activeElement.getAttribute("aria-label")),
      "Manage vendors",
    );
    await choose("Environment · Development", "Production");
    await page.getByText("Release approval required", { exact: true }).waitFor();
    assert.equal(await named("button", "Review build").count(), 0);
    await click("Manage vendors");
    assert.equal(await named("button", "Server, logs & dependencies").count(), 0);
    await named("button", "Releases").waitFor();
    await page.keyboard.press("Escape");
    await choose("Environment · Production", "Testing");
    await click("Select visible");
    await click("Save selection");
    await click("Save 2 services");
    await page.getByText("Saved for Testing", { exact: true }).waitFor();
    await page.reload();
    await page.getByText("2 selected", { exact: true }).waitFor();
    await choose("Environment · Testing", "Development");
    await choose("Task · Validate", "Export project");
    await click("Review export");
    let release;
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    await page.route("**/service", async (route) => {
      if (route.request().postDataJSON()?.verb === "status") await pending;
      await route.continue();
    });
    await click("Export 2 services");
    await click("Hide progress");
    assert.ok(!(await page.locator(".ws-current").isVisible()));
    await click("Show progress");
    release();
    await named("button", "Download ZIP").waitFor();
    await page.unroute("**/service");
    const received = page.waitForEvent("download");
    await click("Download ZIP");
    assert.equal(await (await received).failure(), null);
    for (const [width, scheme] of [
      [1000, "light"],
      [768, "dark"],
      [320, "dark"],
    ]) {
      await page.setViewportSize({ width, height: 820 });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await shot(String(width));
    }
    await page.evaluate(() => {
      const controls = [...document.querySelectorAll(".ws-ops,.ws-ops *:not(svg):not(path)")];
      const sizes = controls.map((item) => parseFloat(getComputedStyle(item).fontSize));
      controls.forEach((item, index) => (item.style.fontSize = 2 * sizes[index] + "px"));
    });
    await page.emulateMedia({ forcedColors: "active" });
    await shot("320-text200");
    assert.deepEqual(errors, []);
    await page.goto(origin + "/?view=workspace&task=operations&task=operations#project=" + token);
    await named("heading", "Workspace selection unavailable").waitFor();
  },
);

test(
  "blocked receipt storage, an unsent command and a cancelled late packet leave both owners untouched",
  {
    timeout: 120000,
  },
  async (t) => {
    const { origin, pick, request } = await setup(t, "node");
    const session = await pick();
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 980, height: 790 } });
    page.setDefaultTimeout(13000);
    const btn = (name) => page.getByRole("button", { name, exact: true }).first();
    await page.goto(origin + "/?view=workspace&task=operations#project=" + session);
    await btn("Select visible").click();
    const original = await page.evaluate(() => {
      const setItem = Storage.prototype.setItem;
      window.allowReceipt = () => (Storage.prototype.setItem = setItem);
      Storage.prototype.setItem = function (k, v) {
        if (k.startsWith("kimepop.workspace-operation.")) throw new DOMException("Fixture");
        return setItem.apply(this, arguments);
      };
      return true;
    });
    assert.ok(original);
    const packets = [];
    await page.route("**/service", async (r) => {
      const d = r.request().postDataJSON();
      if (d.verb !== "commit") return r.continue();
      packets.push(d);
      return r.abort("failed");
    });
    await btn("Review validation").click();
    await btn("Validate 2 services").click();
    await page.getByText(/Allow this tab to save a receipt/).waitFor();
    assert.equal(packets.length, 0);
    await page.evaluate(() => window.allowReceipt());
    await btn("Review validation").click();
    await btn("Validate 2 services").click();
    await btn("Check status").click();
    await page.getByText("Request not received", { exact: true }).waitFor();
    await btn("Cancel unused request").click();
    await btn("Cancel 2 services").click();
    await page.locator(".ws-current").getByText("Cancelled", { exact: true }).first().waitFor();
    assert.equal(packets.length, 1);
    const next = await request("/service", packets[0], 200, session);
    assert.equal(next.state, "Cancelled");
    assert.ok(next.steps.every((s) => !s.receipt));
  },
);

test(
  "Go existing workspace previews and commits generated source from a direct operations link",
  {
    timeout: 180000,
    skip: !process.env.KIMEPOP_GUI_TEST_GO,
  },
  async (t) => {
    const { origin, root, pick, read } = await setup(t, "go");
    const fs = require("node:fs");
    const spec = path.join(root, "services/catalog/internal/modules/product/product.spec.json");
    const module = JSON.parse(fs.readFileSync(spec));
    module.fields.remarks = { type: "string" };
    fs.writeFileSync(spec, JSON.stringify(module, null, 2));
    const before = await read();
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1100, height: 820 }, colorScheme: "dark" });
    const btn = (name) => page.getByRole("button", { name, exact: true }).first();
    page.setDefaultTimeout(30000);
    await page.goto(origin + "/?view=workspace&task=operations#project=" + (await pick()));
    await btn("Select visible").click();
    await btn("Task · Validate").click();
    await page.getByRole("option", { name: "Generate source", exact: true }).click();
    await btn("Preview source changes").click();
    const review = page.getByRole("dialog", { name: "Review generated source" });
    await review.waitFor();
    assert.equal((await read()).revision, before.revision);
    assert.match(await review.innerText(), /2 services/);
    const details = review.locator("details").filter({ hasText: "remarks" }).first();
    await details.locator("summary").press("Enter");
    await details.locator("pre").waitFor();
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "workspace-ops-source.png") });
    await review.getByRole("button", { name: /^Apply [0-9]+ files?$/ }).click();
    await btn("Done").click();
    assert.notEqual((await read()).revision, before.revision);
    await page.getByRole("heading", { name: "Workspace operations" }).waitFor();
    await btn("Select visible").click();
    await btn("Task · Validate").click();
    await page.getByRole("option", { name: "Generate source", exact: true }).click();
    await btn("Preview source changes").click();
    await page.getByText("Source is current", { exact: true }).waitFor();
  },
);

test(
  "service filters, sort and focus survive a detail visit, with mobile keyboard controls and no clipped rows",
  {
    timeout: 130000,
  },
  async (t) => {
    const { origin, pick } = await setup(t, "node");
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 880 } });
    page.setDefaultTimeout(15000);
    const btn = (name) => page.getByRole("button", { name, exact: true }).first();
    const search = page.getByRole("searchbox", { name: "Find a service" });
    await page.goto(origin + "/?view=workspace&task=operations#project=" + (await pick()));
    await btn("Select visible").click();
    await btn("Service").press("Enter");
    assert.equal(await page.locator(".ws-ops th[aria-sort]").getAttribute("aria-sort"), "descending");
    await search.fill("vendors");
    await page.getByText("1 outside the current filter", { exact: true }).waitFor();
    await btn("Review validation").click();
    const review = page.getByRole("dialog", { name: "Review validation" });
    assert.match(await review.innerText(), /catalog/);
    assert.match(await review.innerText(), /vendors/);
    await page.keyboard.press("Escape");
    await btn("Manage vendors").press("Enter");
    await btn("Job queue").press("Enter");
    await page.waitForURL((url) => url.searchParams.get("view") === "jobs");
    await page.getByRole("heading", { level: 1, name: "Jobs & schedules" }).waitFor();
    await page.goBack();
    await search.waitFor();
    assert.equal(await search.inputValue(), "vendors");
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Manage vendors");
    assert.equal(await page.locator(".ws-ops th[aria-sort]").getAttribute("aria-sort"), "descending");
    await page.keyboard.press("Control+k");
    assert.ok(await search.evaluate((el) => el === document.activeElement));
    await search.fill("");
    for (const width of [1440, 1060, 768, 540, 320]) {
      await page.setViewportSize({ width, height: 730 });
      await page.emulateMedia({ colorScheme: width % 3 ? "dark" : "light", reducedMotion: "reduce" });
      const info = await page.evaluate(() => {
        const rects = Array.from(document.querySelectorAll(".ws-tools .control > *")).map((el) =>
          el.getBoundingClientRect(),
        );
        return {
          same: rects.every((a) => rects.every((b) => a.top !== b.top || a.height === b.height)),
          clipped: Array.from(
            document.querySelectorAll(".ws-ops :is(td,button,input[type=search],tr,th),html,#editor"),
          )
            .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
            .map((el) => el.localName + ":" + el.className),
        };
      });
      assert.deepEqual(info, { same: true, clipped: [] }, width + " px");
      await btn("Manage vendors").scrollIntoViewIfNeeded();
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(process.env.KP_EVIDENCE, "workspace-ops-roster-" + width + ".png"),
        });
    }
    await page.evaluate(() => {
      const nodes = [...document.querySelectorAll(".ws-ops,.ws-ops *:not(svg):not(path)")];
      const sizes = nodes.map((el) => parseFloat(getComputedStyle(el).fontSize));
      nodes.forEach((el, i) => (el.style.fontSize = sizes[i] * 2 + "px"));
    });
    await btn("Manage vendors").scrollIntoViewIfNeeded();
    assert.deepEqual(
      await page.evaluate(() =>
        [...document.querySelectorAll(".ws-ops,.ws-ops button,.ws-ops td,.ws-ops th,.ws-ops tr,html")]
          .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.localName + ":" + el.className),
      ),
      [],
    );
    assert.deepEqual(
      await page.evaluate(() =>
        [...document.querySelectorAll(".ws-ops td,.ws-ops th,.ws-ops button")]
          .filter((el) => el.clientHeight && el.scrollHeight > el.clientHeight + 1)
          .map((el) => el.localName + ":" + el.className),
      ),
      [],
    );
    if (process.env.KP_EVIDENCE)
      await page.screenshot({
        path: path.join(process.env.KP_EVIDENCE, "workspace-ops-roster-320-text200.png"),
      });
    await btn("Manage vendors").press("Enter");
    await btn("Service dependencies").press("Enter");
    await page.waitForURL((url) => url.searchParams.get("map") === "architecture");
    await page.getByRole("heading", { level: 1, name: "Architecture" }).waitFor();
  },
);
