const { test } = require("node:test");
const assert = require("node:assert/strict");
const { browserType } = require("./fixture-engine.cjs");

test("schema resolves a unique deep link in a project with other duplicated names and rejects a conflicting owner", async (t) => {
  const design = (await import("../../examples/regulatory/design.mjs")).pilot();
  const server = await require("../../gui/server")({ port: 0, chooseFolder: null });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1120, height: 780 }, reducedMotion: "reduce" });
  await page.addInitScript((d) => localStorage.setItem("kimepop.design.1", JSON.stringify(d)), design);
  const base = "http://127.0.0.1:" + server.address().port + "/?view=schema&module=";
  const id = (name) => design.architecture.services.find((s) => s.name === name).id;
  const check = async () => {
    await page
      .locator(".diagram article")
      .first()
      .or(page.locator("#module [role=alert]").first())
      .waitFor({ timeout: 5000 });
  };
  await page.goto(base + "submission");
  await check();
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: require("path").join(process.env.KP_EVIDENCE, "owner-link.png") });
  assert.equal(new URL(page.url()).searchParams.get("memberId"), id("casework"));
  await page.reload();
  await check();
  assert.equal(await page.locator(".diagram article").count(), 1);
  await page.getByRole("button", { name: "Open submission fields", exact: true }).click();
  await page.getByRole("button", { name: "Schema", exact: true }).press("Enter");
  await check();
  assert.equal(new URL(page.url()).searchParams.get("memberId"), id("casework"));
  for (const invalid of [
    "receipt",
    "unknown",
    "submission&memberId=" + id("alerts"),
    "submission&module=submission",
    "submission&memberId=" + id("casework") + "&memberId=" + id("casework"),
  ]) {
    await page.goto(base + invalid);
    await page.getByRole("alert").first().waitFor({ timeout: 4000 });
    assert.equal(await page.locator(".diagram article").count(), 0);
  }
});

test("Schema service chooser shows actual ownership, keeps filtered Back and rejects stale service IDs", async (t) => {
  const design = (await import("../../examples/regulatory/design.mjs")).pilot();
  const host = await require("../../gui/server")({ port: 0, chooseFolder: null });
  t.after(() => host.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1440, height: 870 },
    colorScheme: "dark",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(6500);
  const key = "00000000-0000-4000-8000-000000000010";
  await page.addInitScript(
    ({ design, key }) => localStorage.setItem("kimepop.service." + key, JSON.stringify(design)),
    { design, key },
  );
  const base = "http://127.0.0.1:" + host.address().port + "/?service=" + key + "&view=schema";
  const cap = async (name) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: require("path").join(process.env.KP_EVIDENCE, name + ".png") });
  };
  await page.goto(base);
  const b = (name) => page.getByRole("button", { name, exact: true });
  await b("Schema · casework").waitFor();
  await cap("chooser");
  assert.equal(await page.locator("#module [role=alert]").count(), 0);
  const search = page.getByRole("searchbox", { name: "Find a service or module" });
  const choices = page.locator(".schema-owner-row");
  assert.equal(await choices.count(), 4);
  assert.match(await b("Schema · entitlements").innerText(), /mandate/);
  await search.fill("absent");
  await b("Clear search").click();
  assert.equal(await choices.count(), 4);
  await search.fill("receipt");
  assert.equal(await choices.count(), 3);
  await b("Schema · alerts").press("Enter");
  await page.locator(".diagram article").first().waitFor();
  const id = (name) => design.architecture.services.find((s) => s.name === name).id;
  assert.equal(new URL(page.url()).searchParams.get("memberId"), id("alerts"));
  assert.equal(await page.locator(".diagram article").count(), 1);
  await page.goBack();
  await b("Schema · alerts").waitFor();
  assert.equal(await search.inputValue(), "receipt");
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Schema · alerts");
  await search.fill("");
  for (const [width, size, scheme] of [
    [900, 16, "light"],
    [640, 16, "dark"],
    [320, 32, "light"],
  ]) {
    await page.setViewportSize({ width, height: 830 });
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate((size) => (document.documentElement.style.fontSize = size + "px"), size);
    await cap("chooser-" + width);
    assert.equal(
      await choices.evaluateAll((rows) =>
        rows.every(
          (row) =>
            row.scrollWidth <= row.clientWidth + 1 && row.getBoundingClientRect().right <= innerWidth + 1,
        ),
      ),
      true,
    );
  }
  await page.setViewportSize({ width: 1150, height: 800 });
  await page.goto(base + "&memberId=unknown");
  await page.locator("#module [role=alert]").waitFor();
  assert.equal(await page.locator(".diagram article").count(), 0);
  await b("Schema · entitlements").click();
  await page.locator(".diagram article").first().waitFor();
  assert.equal(await page.locator(".diagram article").count(), 2);
  await page.goto(base + "&memberId=" + id("alerts") + "&memberId=" + id("casework"));
  await page.locator("#module [role=alert]").waitFor();
  assert.equal(await page.locator(".diagram article").count(), 0);
  await page.goto(base.replace("view=schema", "view=module&module=receipt&memberId=" + id("alerts")));
  await b("Project schema").click();
  await page.locator(".diagram article").first().waitFor();
  assert.equal(new URL(page.url()).searchParams.get("memberId"), id("alerts"));
});
