const { chromium } = require("playwright");
const test = require("node:test"),
  assert = require("node:assert/strict");
const gui = require("../../gui/server");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const long = "pendingSeniorManagerDepartmentApprovalAndBudgetReview";
async function setup(t, runtime) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-visual-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, "inventory-api");
  const server = await gui({ port: "0", chooseFolder: async () => root });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(6000);
  const btn = (name) => page.getByRole("button", { name, exact: true });
  const click = (name, options) => btn(name).first().click(options);
  const picker = async (name, value) => {
    await page.getByRole("button", { name: new RegExp("^" + name + " ·") }).click();
    await page.getByRole("option", { name: value, exact: true }).click();
  };
  const capture = async (name) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({
        path: path.join(process.env.KP_EVIDENCE, "designer-" + runtime + "-" + name + ".png"),
      });
  };
  const route = async (view, module = "product") => {
    const url = new URL(page.url());
    url.searchParams.set("view", view);
    url.searchParams.set("module", module);
    await page.goto(url.href);
  };
  await page.goto("http://127.0.0.1:" + server.address().port + "/?view=fields");
  if (runtime === "node") await click("Node.js");
  return { tmp, root, page, btn, click, picker, capture, route, errors };
}
for (const runtime of ["node", ...(process.env.KIMEPOP_GO ? ["go"] : [])])
  test(
    runtime + " graphic designer retains source, target and status across generation and upgrades",
    async (t) => {
      const { page, root, tmp, btn, click, picker, capture, route, errors } = await setup(t, runtime);
      // The GUI and browser harness share a Node event loop. Real generation
      // and source comparisons can occupy it after the click was dispatched.
      const projectIO = { timeout: 30000 };
      await route("schema");
      await btn("Add relationship").waitFor();
      await page.getByText(/No relationships yet/).waitFor();
      await capture("empty");
      await click("Add relationship");
      await page.getByLabel("Field name", { exact: true }).fill("primaryCategory");
      await picker("On archive", "Restrict");
      await page.getByRole("dialog").getByRole("button", { name: "Add relationship" }).click();
      const row = btn("Configure product.primaryCategory");
      await row.waitFor();
      await page.waitForFunction(
        () => document.activeElement.getAttribute("aria-label") === "Configure product.primaryCategory",
      );
      await picker("Trace relationship", "product.primaryCategory → category");
      assert.match(await page.locator(".schema-trace").innerText(), /Archive · restrict/);
      await capture("trace");
      await click("Target module");
      assert.ok(await btn("Open category fields").evaluate((b) => b === document.activeElement));
      await click("Source field");
      await page.keyboard.press("Enter");
      await page.getByRole("button", { name: "On archive · Restrict" }).waitFor();
      await page.getByLabel("Description", { exact: true }).fill("Dispatch by category");
      await page.keyboard.press("Escape");
      await click("Keep editing");
      await click("Apply and edit field");
      await btn("Configure primaryCategory").waitFor();
      await click("Schema");
      await click("Add relationship");
      await picker("From module", "category");
      await page.getByLabel("Field name", { exact: true }).fill("retailProduct");
      await page.getByRole("dialog").getByRole("button", { name: "Add relationship" }).click();
      assert.match(await page.getByRole("alert").innerText(), /Circular/);
      await page.keyboard.press("Escape");
      await click("Discard changes");
      assert.equal(await btn("Configure category.retailProduct").count(), 0);
      await route("workflow");
      const diagram = page.getByRole("region", { name: "Workflow diagram" });
      await diagram.waitFor();
      await diagram.locator("svg path").first().waitFor({ state: "attached" });
      await click("Follow draft to active");
      await btn("Inspect status · active").waitFor();
      await click("Edit transitions from active");
      await page.getByRole("checkbox", { name: "archived" }).uncheck();
      await click("Save transitions");
      await btn("Edit transitions from active").waitFor();
      await page.waitForFunction(
        () => document.activeElement.getAttribute("aria-label") === "Edit transitions from active",
      );
      assert.ok(await btn("Follow active to draft").count());
      assert.equal(await btn("Follow active to archived").count(), 0);
      await capture("network");
      const down = page.waitForEvent("download", { timeout: 30000 });
      await click("Generate project", projectIO);
      const files = require("fflate").unzipSync(fs.readFileSync(await (await down).path()));
      for (const [file, bytes] of Object.entries(files)) {
        const dest = path.resolve(tmp, file);
        assert.ok(dest.startsWith(root + path.sep));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, bytes);
      }
      await click("Close");
      await click("Open project");
      await click("Choose folder…", projectIO);
      await btn("Review changes").waitFor({ timeout: 15000 });
      await route("workflow");
      await click("Follow draft to active");
      assert.equal(await btn("Follow active to archived").count(), 0);
      await click("Edit transitions from active");
      await page.getByRole("checkbox", { name: "draft", exact: true }).uncheck();
      await click("Save transitions");
      await diagram.getByText("Terminal", { exact: true }).first().waitFor();
      await click("Fields");
      await click("Schema");
      await row.click();
      await page.getByRole("button", { name: "On archive · Restrict" }).waitFor();
      await picker("On delete", "Allow");
      await click("Apply and edit field");
      await click("Review changes", projectIO);
      await btn("Apply changes").waitFor({ timeout: 30000 });
      await click("Apply changes", projectIO);
      await click("Done");
      await route("workflow");
      await click("Follow draft to active");
      await diagram.getByText("Terminal", { exact: true }).first().waitFor();
      await route("schema");
      await row.click();
      await page.getByRole("button", { name: "On delete · Allow" }).waitFor();
      assert.equal(
        await page.getByLabel("Description", { exact: true }).inputValue(),
        "Dispatch by category",
      );
      assert.deepEqual(errors, []);
    },
  );
test("large graph remains connected at 320px enlarged, tablet and desktop", async (t) => {
  const { page, route, btn, capture, click, errors } = await setup(t, "large");
  await page.waitForFunction(() => !!localStorage.getItem("kimepop.design.1"));
  await page.evaluate((long) => {
    const design = JSON.parse(localStorage.getItem("kimepop.design.1"));
    const product = design.modules[0];
    product.statuses = ["draft", "review", long, "done"];
    product.behavior = {
      transitions: {
        draft: ["review", long],
        review: ["draft", long, "done"],
        [long]: ["review", "done"],
        done: [],
      },
    };
    for (let i = 0; i < 14; i++) {
      const name = "department" + i + "VeryLongPurchasingOfficeName";
      design.modules.push({
        name,
        fields: [
          { name: "accountName", type: "string", required: true, array: false, arg: "", properties: [] },
        ],
        statuses: [],
        domain: "",
      });
      product.fields.push({
        name: "buyingDepartment" + i,
        type: "ref",
        required: false,
        array: true,
        arg: name,
        properties: [],
      });
    }
    localStorage.setItem("kimepop.design.1", JSON.stringify(design));
  }, long);
  for (const view of ["workflow", "schema"]) {
    await route(view);
    if (view === "workflow") await btn("Edit transitions from draft").waitFor();
    else await btn("Configure product.buyingDepartment0").waitFor();
    await capture("journey-" + view);
    const root = page.locator(view === "workflow" ? ".workflow-diagram" : ".diagram");
    await root.waitFor();
    for (const width of [1440, 768, 320]) {
      await page.setViewportSize({ width, height: width === 320 ? 644 : 940 });
      await page.emulateMedia({ colorScheme: width === 1440 ? "light" : "dark" });
      await page.evaluate(
        (width) => (document.documentElement.style.fontSize = width === 320 ? "200%" : ""),
        width,
      );
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      if (width === 1440)
        assert.ok(
          await page
            .locator("#rail > button")
            .evaluateAll((buttons) =>
              buttons.filter((b) => b.clientHeight).every((b) => b.scrollHeight <= b.clientHeight + 1),
            ),
          "sidebar clips module labels",
        );
      if (width === 1440 && view === "schema") {
        const lanes = await root
          .locator(".lane")
          .evaluateAll((l) =>
            l.map((el) => ({ top: el.offsetTop, name: el.firstElementChild.getAttribute("aria-label") })),
          );
        assert.equal(lanes[0].top, lanes[1].top, "both lanes start at the top");
        assert.equal(lanes[0].name, "product");
        assert.match(lanes[1].name, /^department/);
      }
      const size = await root.evaluate((d) => ({
        width: d.clientWidth,
        overflow: d.scrollWidth - d.clientWidth,
        page: document.documentElement.scrollWidth - innerWidth,
        paths: d.querySelectorAll("svg path[data-link]").length,
      }));
      assert.ok(size.paths >= (view === "schema" ? 14 : 3), JSON.stringify(size));
      assert.ok(size.overflow <= 1 && size.page <= 1, JSON.stringify(size));
      await root.evaluate((el) => el.scrollIntoView({ block: "start" }));
      await capture(view + "-" + width);
    }
    if (view === "schema") {
      await btn("Trace relationship · All relationships").press("Enter");
      await page.getByLabel("Search Trace relationship").fill("buyingDepartment9");
      await page.keyboard.press("Enter");
      await page.locator("g.selected").first().waitFor({ state: "attached" });
      await page.getByText(/Multiple records/).waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.setViewportSize({ width: 768, height: 940 });
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      // The canvas rebuilds its lanes on the frame after ResizeObserver.
      // Measure the live controls together, in viewport coordinates. A
      // detached button from the previous layout has no measurable height.
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      const dimensions = await page.locator(".schema-trace").evaluate((trace) =>
        [...trace.querySelectorAll("button")].map((button) => {
          const { top, height, width } = button.getBoundingClientRect();
          return { top, height, width, name: button.getAttribute("aria-label") || button.title };
        }),
      );
      for (const endpoint of ["Source field", "Target module", "Fit both", "Back to selection", "Clear trace"]) {
        assert.ok(dimensions.some((item) => item.name === endpoint), "missing " + endpoint);
      }
      for (const [i, control] of dimensions.entries()) {
        assert.ok(control.height > 0 && control.width > 0, "hidden control " + control.name);
        for (const peer of dimensions.slice(i + 1)) {
          if (peer.top >= control.top + control.height || control.top >= peer.top + peer.height) continue;
          assert.deepEqual([peer.top, peer.height], [control.top, control.height],
            control.name + " and " + peer.name + " should align when a trace name wraps");
        }
      }
      await page.setViewportSize({ width: 320, height: 644 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await btn("Source field").press("Enter");
      assert.ok(
        await btn("Configure product.buyingDepartment9").evaluate((b) => b === document.activeElement),
      );
      await capture("trace-mobile");
      await page.keyboard.press("Enter");
      await page.getByLabel("Description", { exact: true }).fill("Mobile edit");
      assert.ok(await page.locator("dialog").evaluate((d) => d.scrollWidth <= d.clientWidth));
      await page.keyboard.press("Escape");
      await click("Keep editing");
      assert.equal(await page.getByLabel("Description", { exact: true }).inputValue(), "Mobile edit");
      await click("Cancel");
      await click("Discard changes");
    }
    if (view === "workflow") {
      await page.emulateMedia({ forcedColors: "active" });
      await btn("Follow draft to " + long).focus();
      await page.keyboard.press("Enter");
      await btn("Inspect status · " + long).waitFor();
      await click("Edit transitions from " + long);
      assert.ok(await page.locator("dialog").evaluate((d) => d.scrollWidth <= d.clientWidth));
      await page.keyboard.press("Escape");
      await page.emulateMedia({ forcedColors: "none" });
    }
  }
  assert.deepEqual(errors, []);
});
test("same-status declarations survive edited cycles and diagram navigation", async (t) => {
  const { page, route, click, btn, errors } = await setup(t, "cycle");
  await page.waitForFunction(() => !!localStorage.getItem("kimepop.design.1"));
  await page.evaluate(() => {
    const design = JSON.parse(localStorage.getItem("kimepop.design.1"));
    design.modules[0].behavior = {
      transitions: { draft: ["draft", "active"], active: ["draft"], archived: ["archived"] },
    };
    localStorage.setItem("kimepop.design.1", JSON.stringify(design));
  });
  await route("workflow");
  await click("Edit paths");
  await page.getByRole("checkbox", { name: "archived", exact: true }).check();
  await click("Save transitions");
  await btn("Edit paths").waitFor();
  assert.deepEqual(
    await page.evaluate(
      () => JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0].behavior.transitions.draft,
    ),
    ["draft", "active", "archived"],
  );
  await btn("Follow draft to archived").press("Enter");
  await btn("Inspect status · archived").waitFor();
  assert.ok(await btn("Edit paths").evaluate((b) => b === document.activeElement));
  await page.getByRole("region", { name: "Workflow diagram" }).getByText("Terminal").first().waitFor();
  await route("permissions");
  await page.locator(".domain-permissions").getByRole("button", { name: "Roles & permissions" }).click();
  assert.equal(new URL(page.url()).searchParams.get("view"), "roles");
  assert.deepEqual(errors, []);
});
test("field controls guard typed changes on browser Back and return to the right module", async (t) => {
  const { page, click, btn, errors } = await setup(t, "fields");
  await click("category");
  await click("Schema");
  await click("Configure product.sku");
  await page.getByLabel("Minimum length").fill("7");
  await page.evaluate(() => history.back());
  await click("Keep editing");
  assert.match(page.url(), /view=schema/);
  assert.equal(await page.getByLabel("Minimum length").inputValue(), "7");
  await page.getByLabel("Maximum length").fill("4");
  await click("Apply settings");
  const error = page.getByRole("alert");
  assert.match(await error.innerText(), /Minimum/);
  const min = page.getByLabel("Minimum length");
  assert.ok(await min.evaluate((e) => e === document.activeElement));
  assert.equal(await min.getAttribute("aria-invalid"), "true");
  const errorId = await error.getAttribute("id");
  assert.equal(await min.getAttribute("aria-describedby"), errorId);
  await page.getByLabel("Maximum length").fill("12");
  assert.equal(await page.locator("#" + errorId).textContent(), "");
  assert.equal(await min.getAttribute("aria-invalid"), null);
  assert.equal(await min.getAttribute("aria-describedby"), null);
  await click("Apply settings");
  await page.waitForFunction(
    () => document.activeElement.getAttribute("aria-label") === "Configure product.sku",
  );
  await btn("Configure category.code").press("Enter");
  assert.equal(await page.getByLabel("Minimum length").inputValue(), "");
  await page.keyboard.press("Escape");
  await btn("Configure product.sku").press("Enter");
  assert.equal(await page.getByRole("dialog").getByLabel("Maximum length").inputValue(), "12");
  assert.deepEqual(errors, []);
});

test("a queued field close never takes focus back from the next keyboard target", async (t) => {
  const { page, btn, click, errors } = await setup(t, "focus");
  await click("Schema");
  const sku = btn("Configure product.sku");
  await btn("Configure category.code").press("Enter");
  await page.getByRole("dialog", { name: "Field settings" }).waitFor();
  // The platform dispatches close on a later task. A keyboard user can
  // already be focused on another field when that notification arrives.
  await sku.evaluate(async (next) => {
    const dialog = document.querySelector("dialog.field-settings[open]");
    const closed = new Promise((resolve) => dialog.addEventListener("close", () => resolve(), {once:true}));
    dialog.querySelector('footer [aria-label="Cancel"]').click();
    next.focus();
    await closed;
  });
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Configure product.sku");
  await page.keyboard.press("Enter");
  await page.getByRole("dialog").getByText("product.sku", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
});
