const { chromium } = require("playwright");
const test = require("node:test"),
  assert = require("node:assert/strict");
const gui = require("../../gui/server");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const evidence = process.env.KP_EVIDENCE;
async function setup(t, runtime) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-fields-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, "inventory-api");
  const server = await gui({ port: "0", chooseFolder: async () => root });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1060 },
    reducedMotion: "reduce",
    colorScheme: runtime === "node" ? "dark" : "light",
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(16000);
  const btn = (name) => page.getByRole("button", { name, exact: true }).last();
  const click = (name) => btn(name).click();
  const pick = async (name, option) => {
    await page.getByRole("button", { name: new RegExp("^" + name + " ·") }).click();
    await page.getByRole("option", { name: option, exact: true }).press("Enter");
  };
  const field = (name) => page.getByLabel(name, { exact: true });
  const shot = async (name, width = 1440, height = 980) => {
    await page.setViewportSize({ width, height });
    await page.evaluate((w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""), width);
    if (evidence)
      await page.screenshot({
        path: path.join(evidence, "fields-" + runtime + "-" + name + "-" + width + ".png"),
      });
    if (["numbering", "relationship"].includes(name)) {
      const layout = await page
        .getByRole("dialog")
        .last()
        .evaluate((d) => {
          const actions = Array.from(d.querySelectorAll("footer button")).map((x) =>
            x.getBoundingClientRect(),
          );
          return [
            actions.every((a) => a.bottom <= d.getBoundingClientRect().bottom + 1),
            actions[0].height === actions[1].height,
          ];
        });
      assert.deepEqual(layout, [true, true], name + " actions should remain visible and aligned at " + width);
    }
    assert.ok(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth &&
          Array.from(document.querySelectorAll("dialog[open],.options")).every(
            (x) => x.scrollWidth <= x.clientWidth + 1,
          ),
      ),
      name + " " + width + " overflow",
    );
  };
  await page.goto("http://127.0.0.1:" + server.address().port + "/?view=fields");
  await page.waitForFunction(() => !!localStorage.getItem("kimepop.design.1"));
  await page.evaluate((runtime) => {
    const d = JSON.parse(localStorage.getItem("kimepop.design.1"));
    const f = (name, type, required = false, arg = "") => ({ name, type, required, arg, array: false });
    const product = d.modules[0];
    d.runtime = runtime;
    d.database = d.nodeDatabase = "sqlite";
    product.statuses = ["draft", "issued", "cancelled", "archived"];
    product.fields = [
      f("name", "string", true),
      f("serial", "sequence"),
      f("branch", "enum", true, "HQ,EA"),
      f("enabled", "boolean"),
      f("stock", "integer"),
      f("due", "dateOnly"),
      f("notes", "string"),
    ];
    localStorage.setItem("kimepop.design.1", JSON.stringify(d));
  }, runtime);
  await page.reload();
  await btn("Numbering for serial").waitFor();
  return { page, tmp, root, btn, click, pick, field, shot, errors };
}
for (const runtime of ["node", "go"]) {
  test(runtime + " displays and paints all 42 field icons", async (t) => {
    const { page, btn, errors, shot } = await setup(t, runtime);
    const trigger = btn("Type 1 · string");
    await trigger.press("Enter");
    const menu = page.locator(".options.catalog");
    const choices = page.getByRole("option");
    assert.equal(await choices.count(), 42);
    const visible = new Set();
    const captures = [];
    for (let i = 0; i < 42; i++) {
      const option = choices.nth(i),
        name = await option.getAttribute("value");
      assert.equal(await page.getByRole("option", { name, exact: true }).count(), 1);
      if (visible.has(name)) continue;
      const rendered = await option.evaluate((row) => {
        const results = row.parentElement;
        results.scrollTop = row.offsetTop - results.firstElementChild.offsetTop;
        const bounds = results.getBoundingClientRect();
        return [...results.children]
          .filter((el) => {
            const b = el.getBoundingClientRect();
            return b.top >= bounds.top - 1 && b.bottom <= bounds.bottom + 1;
          })
          .map((el) => {
            const badge = el.querySelector(".symbol"),
              path = badge?.querySelector("path"),
              style = badge && getComputedStyle(badge);
            const content = path
              ? path.getTotalLength() > 2 && getComputedStyle(path).stroke !== "none"
              : !!badge?.dataset.glyph && getComputedStyle(badge, "::before").content !== "none";
            return {
              name: el.value,
              painted: !!(
                badge &&
                content &&
                style.color !== style.backgroundColor &&
                badge.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
                badge.getBoundingClientRect().width >= 16 &&
                badge.getAttribute("aria-hidden") === "true"
              ),
            };
          });
      });
      assert.ok(
        rendered.some((r) => r.name === name),
        name,
      );
      for (const r of rendered) {
        assert.ok(r.painted, r.name);
        visible.add(r.name);
      }
      if (evidence)
        captures.push(
          await menu.screenshot({
            path: path.join(
              evidence,
              "fields-" + runtime + "-icons-" + String(i + 1).padStart(2, "0") + ".png",
            ),
          }),
        );
    }
    assert.equal(visible.size, 42);
    if (evidence) {
      // A contact sheet of the actual scrolled browser captures. Never
      // expand, clone or replace the app's picker to produce the evidence.
      const sheet = await page.context().newPage();
      await sheet.setViewportSize({ width: 1090, height: 824 });
      await sheet.setContent(
        "<style>:root{color-scheme:light dark;color:CanvasText}body{margin:20px;font:16px system-ui}main{display:flex;gap:12px;flex-wrap:wrap}</style><h3>" +
          (runtime === "go" ? "Go" : "Node.js") +
          " · 42 field types</h3><main>" +
          captures
            .map(
              (png, i) =>
                '<img alt="Picker section ' +
                (i + 1) +
                '" src="data:image/png;base64,' +
                png.toString("base64") +
                '">',
            )
            .join("") +
          "</main>",
      );
      await sheet.screenshot({
        path: path.join(evidence, "fields-" + runtime + "-icons-all.png"),
        fullPage: true,
      });
      await sheet.close();
    }
    await page.keyboard.press("Escape");
    assert.ok(await trigger.evaluate((b) => b === document.activeElement));
    await shot("type", 320, 720);
    await trigger.click();
    const overflow = await choices.evaluateAll((items) =>
      items
        .filter((row) => {
          const badge = row.querySelector(".symbol");
          return badge.scrollHeight > badge.clientHeight + 1 || badge.scrollWidth > badge.clientWidth + 1;
        })
        .map((row) => row.value),
    );
    assert.deepEqual(overflow, [], "All symbols fit their badge at 200% text");
    await page.getByPlaceholder("Search 42 types").fill("country");
    await shot("country", 320, 720);
    await page.getByRole("option", { name: "country", exact: true }).press("Enter");
    assert.ok(
      await btn("Type 1 · country")
        .locator(".symbol svg path")
        .evaluate((p) => p.getTotalLength() > 2),
    );
    // The 200% type picker can be much narrower than its parent, even on
    // desktop. Keep the check in its own slot with the same trailing inset.
    const country = btn("Type 1 · country");
    const clipped = [];
    for (const width of [320, 768, 1440]) {
      await page.setViewportSize({ width, height: 760 });
      await country.press("Enter");
      assert.equal(await choices.count(), 42);
      const problems = await menu.evaluate((list) => {
        const selected = list.querySelector('[aria-selected="true"]');
        const tick = selected.querySelector(".tick svg").getBoundingClientRect();
        const inset = parseFloat(getComputedStyle(selected).paddingRight);
        const name = document.createRange();
        name.selectNodeContents(selected.querySelector(".choice").lastChild);
        const rows = [...list.querySelectorAll('[role="option"]')];
        return [
          ...(tick.right > selected.getBoundingClientRect().right - inset + 1 ? ["checkmark"] : []),
          ...(name.getClientRects().length > 1 ? ["wrapped country"] : []),
          ...rows
            .filter((row) =>
              [row, row.querySelector(".choice"), row.querySelector("small")].some(
                (node) => node.scrollWidth > node.clientWidth + 1,
              ),
            )
            .map((row) => row.value),
        ];
      });
      if (problems.length) clipped.push({ width, problems });
      if (evidence)
        await menu.screenshot({
          path: path.join(evidence, "fields-" + runtime + "-selected-" + width + ".png"),
        });
      await page.keyboard.press("Escape");
      assert.ok(await country.evaluate((b) => b === document.activeElement));
    }
    assert.deepEqual(clipped, [], "All labels and checks fit inside their rows at 200% text");
    assert.deepEqual(errors, []);
  });
  test(runtime + " keeps selection checks inside default and fiscal pickers at 200% text", async (t) => {
    const { page, btn, field, click, shot, errors } = await setup(t, runtime);
    const overflows = [];
    const inspect = async (name, expected) => {
      const trigger = btn(name);
      await trigger.scrollIntoViewIfNeeded();
      await trigger.press("Enter");
      const current = page.getByRole("option", { selected: true });
      assert.equal(await current.textContent(), expected);
      const fits = await current.evaluate((row) => {
        const tick = row.querySelector(".tick svg").getBoundingClientRect();
        const inset = parseFloat(getComputedStyle(row).paddingRight);
        return tick.width > 0 && tick.right <= row.getBoundingClientRect().right - inset + 1;
      });
      if (!fits) overflows.push(expected);
      await shot("choice-" + expected.replaceAll(" ", "-"), 320, 740);
      await page.keyboard.press("Escape");
      assert.ok(await trigger.evaluate((b) => b === document.activeElement));
    };
    await click("Configure enabled");
    await shot("default", 320, 740);
    await inspect("Default value · No default", "No default");
    await btn("Default value · No default").click();
    await page.getByRole("option", { name: "false", exact: true }).press("Enter");
    await inspect("Default value · false", "false");
    await click("Apply settings");
    await click("Numbering for serial");
    await field("Number format").fill("{fiscalYear}-{number}");
    await inspect("Fiscal year starts · January", "January");
    assert.deepEqual(overflows, [], "The selected check must fit inside the option padding");
    assert.deepEqual(errors, []);
  });
  test(
    runtime + " numbering and relationship editors preserve scope, zero and false after source review",
    async (t) => {
      const { tmp, root, page, btn, click, pick, field, shot, errors } = await setup(t, runtime);
      const last = () => page.getByRole("dialog").last();
      const serial = "Numbering for serial",
        fmt = "INV-{scope}-{fiscalYear}-{number}";
      await click("category");
      await click("product");
      await click("Configure branch");
      await page.getByText("Create only", { exact: true }).click();
      await click("Apply settings");
      await click(serial);
      assert.ok(!(await btn("Fiscal year starts · January").count()));
      await field("Number format").fill("A-{fiscalYear}-{number}");
      await pick("Fiscal year starts", "July");
      await page.keyboard.press("Escape");
      await click("Keep editing");
      const current = page.url();
      await page.evaluate(() => history.back());
      await click("Keep editing");
      assert.equal(page.url(), current);
      assert.equal(await field("Number format").inputValue(), "A-{fiscalYear}-{number}");
      await click("Cancel");
      await click("Discard changes");
      await click(serial);
      assert.equal(await field("Number format").inputValue(), "{number}");
      await field("Number format").fill(fmt);
      await pick("Fiscal year starts", "July");
      await pick("Scope field", "branch");
      await field("First number").fill("0");
      assert.ok(await btn("Apply numbering").isDisabled());
      await field("First number").fill("9");
      await field("Digits").fill("6");
      await page.getByText("Gapless numbering", { exact: true }).click();
      await pick("Issue number", "issued");
      await pick("Void number", "issued");
      assert.ok(await btn("Apply numbering").isDisabled());
      await pick("Void number", "cancelled");
      await field("Number format").fill("TEMP-{number}");
      assert.equal(await page.getByRole("button", { name: /^(Scope field|Fiscal year starts)/ }).count(), 0);
      await field("Number format").fill(fmt);
      await btn("Fiscal year starts · July").waitFor();
      await btn("Scope field · branch").waitFor();
      await shot("numbering");
      await shot("numbering", 768, 740);
      await shot("numbering", 320, 600);
      await btn("Apply numbering").press("Enter");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await shot("saved", 1440);
      await click(serial);
      await btn("Fiscal year starts · July").waitFor();
      await click("Cancel");
      await click("Configure enabled");
      await pick("Default value", "false");
      await click("Apply settings");
      await click("Configure stock");
      for (const key of ["Minimum", "Maximum", "Default value"]) await field(key).fill("0");
      await click("Apply settings");
      await click("Configure due");
      await pick("Default value", "Current date (UTC)");
      await click("Apply settings");
      await click("Schema");
      await click("Add relationship");
      await field("Field name").fill("mainCategory");
      await pick("On delete", "Allow");
      await pick("On archive", "Restrict");
      await shot("relationship", 320, 620);
      await click("Cancel");
      await click("Keep editing");
      assert.equal(await field("Field name").inputValue(), "mainCategory");
      await shot("relationship", 768, 860);
      await last().getByRole("button", { name: "Add relationship" }).click();
      await shot("relation-saved");
      await click("Fields");
      const download = page.waitForEvent("download", { timeout: 60000 });
      await click("Generate project");
      const files = require("fflate").unzipSync(fs.readFileSync(await (await download).path()));
      for (const [file, bytes] of Object.entries(files)) {
        const dest = path.resolve(tmp, file);
        assert.ok(dest.startsWith(root + path.sep));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, bytes);
      }
      await click("Close");
      await click("Open project");
      await click("Choose folder…");
      await btn("Review changes").waitFor({ timeout: 16000 });
      const open = async () => {
        const url = new URL(page.url());
        url.searchParams.set("view", "fields");
        url.searchParams.set("module", "product");
        await page.goto(url.href);
        await page.reload();
        await btn(serial).waitFor();
      };
      await open();
      const verify = async (digits) => {
        await click(serial);
        await btn("Scope field · branch").waitFor();
        await btn("Fiscal year starts · July").waitFor();
        assert.equal(await field("Number format").inputValue(), fmt);
        assert.equal(await field("Digits").inputValue(), digits);
        await btn("Issue number · issued").waitFor();
        await btn("Void number · cancelled").waitFor();
        assert.ok(await page.getByRole("checkbox", { name: "Gapless numbering" }).isChecked());
        await click("Cancel");
        await click("Configure enabled");
        await btn("Default value · false").waitFor();
        await click("Cancel");
        await click("Configure stock");
        for (const key of ["Minimum", "Maximum", "Default value"])
          assert.equal(await field(key).inputValue(), "0");
        await click("Cancel");
        await click("Configure mainCategory");
        await btn("On delete · Allow").waitFor();
        await btn("On archive · Restrict").waitFor();
        await click("Cancel");
      };
      await verify("6");
      await click(serial);
      await field("Digits").fill("7");
      await click("Apply numbering");
      await click("Review changes");
      await btn("Apply changes").waitFor({ timeout: 30000 });
      await click("Apply changes");
      await click("Done");
      await open();
      await verify("7");
      assert.deepEqual(errors, []);
    },
  );
}
for (const runtime of ["node", "go"])
  test(
    runtime + " hidden controls and conversion reviews preserve reservation and default choices",
    async (t) => {
      const { page, btn, field, pick, click, shot, errors } = await setup(t, runtime);
      const dialog = () => page.getByRole("dialog").last();
      await click("Numbering for serial");
      await field("Number format").fill("X-{scope}-{number}");
      assert.ok(await btn("Apply numbering").isDisabled());
      await dialog()
        .getByText(/Set Create only/)
        .waitFor();
      await field("Number format").fill("{number}");
      await pick("Issue number", "issued");
      await click("Apply numbering");
      await pick("Type 2", "string");
      await dialog().waitFor();
      assert.match(await dialog().innerText(), /product\.serial/);
      assert.match(await dialog().innerText(), /issued/);
      await page.keyboard.press("Escape");
      await click("Numbering for serial");
      await btn("Issue number · issued").waitFor();
      await click("Cancel");
      await click("Configure enabled");
      await pick("Default value", "false");
      await click("Apply settings");
      await page.getByRole("checkbox", { name: "array 4", exact: true }).click({ force: true });
      await dialog().waitFor();
      assert.match(await dialog().innerText(), /product\.enabled/);
      assert.match(await dialog().innerText(), /Default false/);
      assert.doesNotMatch(await dialog().innerText(), /uniqueness|indexed/i);
      await click("Cancel");
      await click("Configure enabled");
      await btn("Default value · false").waitFor();
      await click("Cancel");
      await page.getByRole("checkbox", { name: "array 4", exact: true }).click({ force: true });
      await click("Convert to array");
      await click("Configure enabled");
      assert.equal(await page.getByRole("button", { name: /Default value/ }).count(), 0);
      await click("Cancel");
      await click("Configure due");
      await pick("Default value", "Fixed value");
      await field("Fixed default").fill("2026-12-20");
      await pick("Default value", "Current date (UTC)");
      assert.equal(await field("Fixed default").count(), 0);
      await pick("Default value", "Fixed value");
      assert.equal(await field("Fixed default").inputValue(), "2026-12-20");
      await click("Apply settings");
      await click("Configure due");
      assert.equal(await field("Fixed default").inputValue(), "2026-12-20");
      await click("Cancel");
      await click("Configure stock");
      await shot("empty-guard", 320, 610);
      assert.ok(
        await dialog()
          .locator(".symbol")
          .evaluate((b) => b.scrollHeight <= b.clientHeight + 1),
      );
      await field("Minimum").fill("0");
      await field("Maximum").fill("0");
      await field("Default value").fill("1");
      await click("Apply settings");
      assert.match(await page.getByRole("alert").innerText(), /default/);
      await shot("guard", 320, 610);
      assert.ok(
        await page
          .getByRole("alert")
          .evaluate(
            (a) =>
              a.getBoundingClientRect().top >= a.closest(".body").getBoundingClientRect().top &&
              a.getBoundingClientRect().top < a.closest(".body").getBoundingClientRect().bottom,
          ),
      );
      await field("Default value").fill("0");
      await click("Apply settings");
      await shot("recovered", 768, 860);
      await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
      await btn("Numbering for serial").press("Enter");
      await shot("contrast", 768, 860);
      await btn("Issue number · issued").press("Enter");
      await page.keyboard.press("Escape");
      assert.ok(await btn("Issue number · issued").evaluate((b) => b === document.activeElement));
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      assert.deepEqual(errors, []);
    },
  );
