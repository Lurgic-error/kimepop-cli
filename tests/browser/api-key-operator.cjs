const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { fixture } = require("../fixtures/privacy-inventory.cjs");
const go = process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO;
const shot = async (page, name) => {
  if (process.env.KP_AXE) {
    const violations = await page.evaluate(async () => {
      const target = document.querySelector("dialog[open]") || document.querySelector("main");
      const results = await window.axe.run(target, {
        runOnly: {
          type: "tag",
          values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
        },
      });
      return results.violations.map((v) => [v.id, v.nodes.map((n) => n.target)]);
    });
    assert.deepEqual(violations, [], name);
  }
  if (!process.env.KP_EVIDENCE) return;
  fs.mkdirSync(process.env.KP_EVIDENCE, { recursive: true });
  await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "machine-keys-" + name + ".png") });
};
async function open(t, runtime) {
  const { gui, root, run } = await fixture(t, runtime);
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  if (process.env.KP_AXE) await page.addInitScript({ path: process.env.KP_AXE });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  t.after(() => assert.deepEqual(errors, []));
  const b = (name, root = page) => root.getByRole("button", { name, exact: true });
  const goTo = (view) => page.goto(gui.origin + "/?view=" + view + "#project=" + gui.session);
  await goTo("console");
  await b("Users & authentication").first().waitFor();
  return { gui, page, b, goTo, root, run };
}
test("API key operator is hidden on Node services including direct navigation", async (t) => {
  const { page, b, goTo } = await open(t, "node");
  assert.equal(await b("API keys").count(), 0);
  await goTo("api-keys");
  await page.getByText("API keys require a saved standard Go service.", { exact: true }).waitFor();
  assert.equal(await b("Issue key").count(), 0);
});
test(
  "Go key editor guards drafts, reviews exact grants and reconciles a dropped apply after reload",
  {
    skip: !go,
    timeout: 130000,
  },
  async (t) => {
    const { page, b, gui } = await open(t, "go");
    const main = page.locator("main");
    const modal = page.getByRole("dialog");
    const details = (name) => page.getByRole("dialog", { name, exact: true });
    const requests = [];
    let interrupted = true;
    await page.route("**/api-keys", async (route) => {
      const action = route.request().postDataJSON().action;
      requests.push(action);
      if (action === "apply" && interrupted) {
        interrupted = false;
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        assert.doesNotMatch(await response.text(), /signingKey|authorization|digest|ApiKey /i);
        await route.abort("failed");
      } else await route.continue();
    });
    await b("API keys", main).click();
    await main.getByText("No API keys yet", { exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("view"), "api-keys");
    await shot(page, "empty");
    await b("Issue key").focus();
    await page.keyboard.press("Enter");
    const form = details("Issue API key");
    const input = form.getByRole("textbox", { name: "Key ID", exact: true });
    await input.fill("reporter.invalid");
    await b("Review key").click();
    await form
      .getByRole("alert")
      .getByText(/Start with a letter/)
      .first()
      .waitFor();
    await input.fill("reporter");
    const search = form.getByRole("searchbox", { name: "Filter permissions" });
    await search.fill("read");
    const read = form.getByRole("checkbox", { name: "claim:read", exact: true });
    await read.focus();
    await page.keyboard.press("Space");
    await search.fill("does-not-match");
    await form.getByText(/No permissions match/).waitFor();
    await search.fill("read");
    assert.ok(await read.isChecked());
    // Escape in a native search field can clear just that filter.
    await input.focus();
    await page.keyboard.press("Escape");
    await b("Keep editing").click();
    assert.equal(await input.inputValue(), "reporter");
    // Pointer cancellation goes through the same draft guard as Escape.
    await b("Cancel", form).click();
    const discard = details("Discard changes?");
    await discard.getByText(/Unsaved changes to the API key/).waitFor();
    await b("Keep editing", discard).press("Enter");
    await discard.waitFor({ state: "detached" });
    assert.equal(await input.inputValue(), "reporter");
    assert.ok(await read.isChecked());
    assert.equal(requests.filter((a) => a === "apply").length, 0);
    await shot(page, "form");
    await b("Review key").click();
    const review = details("Review API key");
    await review
      .getByRole("code")
      .filter({ hasText: /^claim:read$/ })
      .waitFor();
    await b("Back to edit").click();
    assert.ok(await read.isChecked());
    await b("Review key").click();
    await b("Issue 1 key").click();
    await main.getByText("Outcome unknown", { exact: true }).waitFor();
    await shot(page, "unknown");
    await page.reload();
    await b("Check status").click();
    await main.getByText("API key issued", { exact: true }).waitFor();
    assert.equal(requests.filter((a) => a === "apply").length, 1);
    assert.equal(requests.filter((a) => a === "check").length, 1);
    const row = main.locator("tbody tr").filter({ hasText: "reporter" });
    await row.waitFor();
    await shot(page, "issued");
    const check = async () => {
      const result = await gui.request("/api-keys", { action: "list" });
      return result.keys.map((k) => ({ id: k.id, permissions: k.permissions, signed: k.signed }));
    };
    assert.deepEqual(await check(), [{ id: "reporter", permissions: ["claim:read"], signed: true }]);
    const sensitive = await page.evaluate(() =>
      [document.body.innerText, ...Object.values(sessionStorage), ...Object.values(localStorage)].join(" "),
    );
    assert.doesNotMatch(sensitive, /signingKey|ApiKey reporter\.|registryDigest|\"digest\":\"/);
    const filter = main.getByRole("searchbox", { name: "Find API keys" });
    await filter.fill("unlisted");
    await main.getByText("No matching keys", { exact: true }).waitFor();
    await filter.fill("report");
    await b("Expires", main).click();
    assert.equal(await main.locator('th[aria-sort="ascending"]').innerText(), "Expires");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width: 768, height: 860 });
    await b("Revoke reporter").click();
    await details("Revoke API key").getByText("reporter", { exact: true }).waitFor();
    await shot(page, "revoke");
    await page.keyboard.press("Escape");
    await modal.waitFor({ state: "hidden" });
    assert.equal(await filter.inputValue(), "report");
    assert.ok(await b("Revoke reporter").evaluate((n) => n === document.activeElement));
    assert.equal((await check()).length, 1);
    await b("Revoke reporter").press("Enter");
    const revoke = details("Revoke API key");
    await revoke.getByText("reporter", { exact: true }).waitFor();
    await b("Cancel", revoke).click();
    await revoke.waitFor({ state: "detached" });
    assert.equal(await filter.inputValue(), "report");
    assert.ok(await b("Revoke reporter").evaluate((n) => n === document.activeElement));
    assert.equal(requests.filter((a) => a === "apply").length, 1);
    assert.deepEqual(await check(), [{ id: "reporter", permissions: ["claim:read"], signed: true }]);
    await page.setViewportSize({ width: 320, height: 740 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "32px";
    });
    const overflow = () => main.evaluate((n) => n.scrollWidth - n.clientWidth);
    assert.ok((await overflow()) <= 1, "narrow main area");
    const overflowing = await row
      .locator("td")
      .evaluateAll((cells) =>
        cells.flatMap((n, i) =>
          n.scrollHeight > n.clientHeight + 1 || n.scrollWidth > n.clientWidth + 1 ? [i] : [],
        ),
      );
    assert.deepEqual(overflowing, [], "each wrapped value fits its own cell at 320 pixels and double text");
    await b("Revoke reporter").scrollIntoViewIfNeeded();
    await shot(page, "narrow");
    await page.emulateMedia({ forcedColors: "active" });
    await b("Revoke reporter").click();
    await b("Revoke 1 key").waitFor();
    assert.ok(await modal.evaluate((n) => n.scrollWidth <= n.clientWidth + 1));
    await shot(page, "narrow-revoke");
    await b("Revoke 1 key").click();
    await main.getByText("API key revoked", { exact: true }).waitFor();
    assert.deepEqual(await check(), []);
    assert.equal(requests.filter((a) => a === "apply").length, 2);
  },
);
test(
  "private registry import, stale review recovery and an edited issue each have one outcome",
  {
    skip: !go,
    timeout: 105000,
  },
  async (t) => {
    const { page, b, gui, root, run } = await open(t, "go");
    await page.setViewportSize({ width: 1040, height: 780 });
    await page.emulateMedia({ colorScheme: "dark" });
    await b("API keys", page.locator("main")).click();
    await b("Registry files").click();
    const base = path.join(
      process.env.KIMEPOP_GUI_HOME,
      createHash("sha256").update(root).digest("hex"),
      "machine-keys",
    );
    run(
      "api-key",
      "issue",
      "previous",
      "--ttl",
      "8h",
      "--permissions",
      "claim:read",
      "--output",
      path.join(base, "stock"),
    );
    fs.copyFileSync(path.join(base, "stock/registry.json"), path.join(base, "import/registry.json"));
    await b("Review import").click();
    await b("Import 1 key").waitFor();
    await shot(page, "import");
    await b("Import 1 key").click();
    await page.getByText("API keys imported", { exact: true }).waitFor();
    await b("1 permission for previous").click();
    await b("Done").click();
    await b("Issue key").click();
    const id = page.getByRole("textbox", { name: "Key ID", exact: true });
    const read = page.getByRole("checkbox", { name: "claim:read", exact: true });
    const lifetime = page.getByRole("spinbutton", { name: "Lifetime in minutes", exact: true });
    await id.fill("previous");
    await lifetime.fill("90");
    await read.check();
    await b("Review key").click();
    await page.getByText(/already in the registry/).waitFor();
    await id.fill("inventory");
    await b("Review key").click();
    await b("Issue 1 key").waitFor();
    const list = () => gui.request("/api-keys", { action: "list" });
    const { revision, edition } = await list();
    const competing = await gui.request("/api-keys", {
      action: "review",
      operation: "revoke",
      id: "previous",
      revision,
      edition,
    });
    await gui.request("/api-keys", { action: "apply", review: competing.review });
    await b("Issue 1 key").click();
    await page.getByText("No change saved", { exact: true }).waitFor();
    assert.deepEqual((await list()).keys, []);
    await b("Edit key").click();
    assert.equal(await id.inputValue(), "inventory");
    assert.equal(await lifetime.inputValue(), "90");
    assert.equal(await read.isChecked(), true);
    await b("Review key").click();
    await b("Issue 1 key").click();
    await page.getByText("API key issued", { exact: true }).waitFor();
    assert.deepEqual(
      (await list()).keys.map((k) => k.id),
      ["inventory"],
    );
    assert.equal((await list()).edition, 3);
    assert.equal(await b("Edit key").count(), 0);
  },
);
