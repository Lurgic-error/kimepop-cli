const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType, fullTab } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

test("IAM placement and account management are discoverable from navigation and both searches", async (t) => {
  const server = await gui({ port: "0", chooseFolder: null });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  const base = "http://127.0.0.1:" + server.address().port + "/";
  await page.goto(base + "?view=console");
  const rail = page.locator("#rail");
  const button = (root, name) => root.getByRole("button", { name, exact: true });
  const label = "Identity & access (IAM)";
  const trigger = button(rail, label);
  await trigger.waitFor();
  assert.equal(await trigger.getAttribute("aria-expanded"), "false");
  await trigger.focus();
  await page.keyboard.press("Enter");
  const links = (root) => root.getByRole("group", { name: "IAM tools" });
  assert.equal(await links(rail).getByRole("button").count(), 6);
  assert.ok(await button(links(rail), "Account policy").isVisible());
  await page.keyboard.press(fullTab);
  assert.ok(await button(links(rail), "Service architecture").evaluate((e) => e === document.activeElement));
  await page.keyboard.press("End");
  assert.ok(await button(links(rail), "Audit log").evaluate((e) => e === document.activeElement));
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  assert.ok(await button(links(rail), "Roles & permissions").evaluate((e) => e === document.activeElement));
  await page.keyboard.press("ArrowUp");
  assert.ok(await button(links(rail), "Service architecture").evaluate((e) => e === document.activeElement));
  await page.keyboard.press("Escape");
  assert.equal(await trigger.getAttribute("aria-expanded"), "false");
  assert.ok(await trigger.evaluate((e) => e === document.activeElement));
  await page.keyboard.press("ArrowDown");
  assert.ok(await button(links(rail), "Service architecture").evaluate((e) => e === document.activeElement));
  await page.keyboard.press("Escape");
  const results = page.locator(".tool-directory");
  const filter = page.getByLabel("Find a tool", { exact: true });
  for (const [term, destination] of [
    ["iam", "services"],
    ["RBAC", "roles"],
    ["microservices", "services"],
    ["MFA", "users"],
    ["csv", "migrations"],
    ["ERD", "schema"],
    ["fiscal", "migrations"],
  ]) {
    await filter.fill(term);
    assert.ok(await results.locator('[data-view="' + destination + '"]').isVisible(), term);
    if (term === "fiscal") assert.ok(await results.locator('[data-view="numbering"]').isVisible());
    assert.equal(await results.locator("section:visible").count(), term === "fiscal" ? 2 : 1);
  }
  await filter.fill("IAM");
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "Service architecture", exact: true }).waitFor();
  await page.goBack();
  assert.equal(await filter.inputValue(), "IAM");
  await filter.fill("");
  await page.keyboard.press("Control+k");
  const search = page.getByLabel("Search tools", { exact: true });
  await search.fill("passkeys");
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "Users & authentication", exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("view"), "users");
  await page.keyboard.press("Meta+k");
  await search.fill("microservices");
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "Service architecture", exact: true }).waitFor();
  const snapshot = async (file) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "iam-nav-" + file + ".png") });
    assert.ok(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth &&
          [...document.querySelectorAll("dialog[open], [aria-label='IAM tools'] button")]
            .filter((e) => e.offsetWidth)
            .every((e) => e.scrollWidth <= e.clientWidth + 1),
      ),
    );
  };
  const open = async (root) => {
    const target = button(root, label);
    if ((await target.getAttribute("aria-expanded")) !== "true") await target.click();
    await links(root).waitFor();
    assert.equal(await links(root).locator('[aria-current="page"]').count(), 1);
  };
  await open(rail);
  await snapshot("desktop");
  for (const width of [768, 320]) {
    await page.setViewportSize({ width, height: 820 });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await page.evaluate((w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""), width);
    await button(page, "Project navigation").click();
    const menu = page.locator("dialog[open] nav");
    await open(menu);
    await snapshot(String(width));
    if (width === 320) {
      await page.emulateMedia({ forcedColors: "active" });
      await snapshot("contrast");
    }
    await button(links(menu), "Roles & permissions").click();
    await page.getByRole("heading", { name: "Roles & permissions", exact: true }).waitFor();
    assert.equal(await page.locator("dialog[open]").count(), 0);
    await page.goBack();
    await page.getByRole("heading", { name: "Service architecture", exact: true }).waitFor();
  }
  assert.deepEqual(errors, []);
});
