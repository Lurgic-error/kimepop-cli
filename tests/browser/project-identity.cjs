// Local browser-only checks on generated fixture folders. Never print URLs,
// private folder references or capability values in diagnostics.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const setup = require("../workspace-fixture.cjs");
const gui = require("../../gui/server");
const { browserType } = require("./fixture-engine.cjs");

async function fixture(t, placement, runtime = "node") {
  const previous = process.env;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kp-folder-identity-"));
  process.env = { ...previous, KIMEPOP_GUI_HOME: home };
  t.after(() => {
    process.env = previous;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const ws = await setup(t, runtime, placement);
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.name));
  t.after(() => assert.deepEqual(errors, []));
  const button = (name, scope = page) => scope.getByRole("button", { name, exact: true });
  const capture = async (name) => {
    assert.equal(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth > innerWidth ||
          document.querySelector("#editor").scrollWidth > document.querySelector("#editor").clientWidth + 1,
      ),
      false,
    );
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, name + ".png") });
  };
  return { page, ws, button, capture };
}

test("same-named folders keep their label and exact target across switching, reload and the directory", async (t) => {
  const { ws, page, button, capture } = await fixture(t);
  const folders = [ws.root, path.join(path.dirname(ws.root), "other")].map((dir) =>
    path.join(dir, "services", "vendors"),
  );
  fs.cpSync(ws.root, path.join(path.dirname(ws.root), "other"), { recursive: true });
  let index = 0;
  const host = await gui({ port: "0", chooseFolder: async () => folders[index++] });
  t.after(() => host.close());
  const origin = "http://127.0.0.1:" + host.address().port;
  const tokens = [];
  const loaded = async (i) => {
    await button("View service vendors").waitFor();
    assert.ok(new URL(page.url()).hash === "#project=" + tokens[i]);
  };
  for (let i = 0; i < 2; i++) {
    const response = await fetch(origin + "/choose", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(response.status, 200);
    const { session } = await response.json();
    tokens.push(session);
    await page.goto(origin + "/?view=overview&edit=" + i + "#project=" + session);
    await loaded(i);
  }
  const trigger = button(/^Switch project · .+/);
  const options = page.getByRole("option", { name: /^vendors · Project folder · Session [0-9]+$/ });
  const privacy = async () => {
    const markup = await page.evaluate(() => document.body.innerHTML + JSON.stringify(localStorage));
    assert.ok(tokens.every((token) => !markup.includes(token) && !markup.includes(token.slice(-8))));
    assert.ok(folders.every((folder) => !markup.includes(folder)));
  };
  await trigger.press("ArrowDown");
  assert.equal(await options.count(), 2);
  const label = async (i) => options.nth(i).getAttribute("aria-label");
  const current = await label(0),
    original = await label(1);
  assert.notEqual(current, original);
  await privacy();
  await capture("same-name-before");
  await options.nth(1).press("Enter");
  await loaded(0);
  await trigger.press("ArrowDown");
  await capture("same-name-after");
  assert.equal(await label(0), original);
  assert.equal(await label(1), current);
  assert.equal(await options.first().getAttribute("aria-selected"), "true");
  await page.keyboard.press("Escape");
  assert.ok(await trigger.evaluate((e) => document.activeElement === e));
  await page.reload();
  await loaded(0);
  await trigger.click();
  await button("All projects").click();
  const row = button(original, page.locator("#module"));
  await row.waitFor();
  assert.equal(await row.getAttribute("aria-current"), "true");
  await privacy();
  await button(current, page.locator("#module")).press("Enter");
  await loaded(1);
  await page.setViewportSize({ width: 320, height: 540 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await trigger.click();
  assert.equal(await label(0), current);
  await privacy();
  await capture("same-name-320");
  await page.keyboard.press("Escape");
  // Existing tabs predate stable labels. Adopt their current order once.
  await page.evaluate(() => {
    const key = "kimepop.recent-projects.1";
    sessionStorage.setItem(
      key,
      JSON.stringify(
        JSON.parse(sessionStorage.getItem(key)).map(({ id, name, group }) => ({ id, name, group })),
      ),
    );
  });
  await trigger.click();
  const legacy = await label(1);
  await options.nth(1).click();
  await loaded(0);
  await trigger.click();
  assert.equal(await label(0), legacy);
  await privacy();
  await page.keyboard.press("Escape");
});

for (const [runtime, placement, owner] of [
  ["node", "embedded", "catalog"],
  ["node", "standalone", "identity"],
  ["go", "standalone", "identity"],
]) {
  test(
    runtime + " " + placement + " workspace IAM owner is visible from the member overview and service detail",
    async (t) => {
      const { ws, page, button, capture } = await fixture(t, placement, runtime);
      await page.goto(ws.origin + "/?view=workspace#project=" + (await ws.pick()));
      await button("Open vendors").click();
      const overview = button("Identity & access", page.locator("#module"));
      await overview.waitFor();
      await capture(runtime + "-" + placement + "-overview");
      const intro = await page.locator(".wb-intro").innerText();
      assert.ok(intro.includes(owner));
      assert.doesNotMatch(intro, /administrator/);
      assert.match(await overview.innerText(), /Workspace IAM/);
      assert.ok((await overview.innerText()).includes("IAM service · " + owner));
      assert.ok(
        await overview.evaluate(
          (b, owner) =>
            b.getAttribute("aria-describedby").split(/\s+/).some(
              (id) => document.getElementById(id)?.textContent.includes(owner),
            ),
          owner,
        ),
      );
      await overview.press("Enter");
      await page.waitForURL(/view=services/);
      await page.goBack();
      await button("View service vendors").press("Enter");
      await button("Configure service").waitFor();
      const link = button("IAM service · " + owner);
      assert.equal(await link.count(), 1);
      assert.doesNotMatch(await page.locator(".wb-details").innerText(), /External issuer|Connected to/i);
      await page.setViewportSize({ width: 768, height: 860 });
      await page.emulateMedia({ colorScheme: "dark" });
      await capture(runtime + "-" + placement + "-detail");
      await link.press("Enter");
      await page.waitForURL(/view=services/);
      await page.setViewportSize({ width: 1440, height: 900 });
      await button("View IAM service").press("Enter");
      await page.waitForURL(/view=workspace&member=/);
      assert.equal(new URL(page.url()).searchParams.get("member"), owner);
      await button("Open " + owner).click();
      await overview.waitFor();
      assert.match(await overview.innerText(), /This service manages accounts/);
      const file = path.join(ws.root, "services.json");
      const original = fs.readFileSync(file);
      try {
        const layout = JSON.parse(original);
        layout.services.find((s) => s.name === owner).database = "mysql";
        fs.writeFileSync(file, JSON.stringify(layout));
        await page.reload();
        await overview.waitFor();
        assert.match(await overview.innerText(), /Check workspace/);
        assert.doesNotMatch(await overview.innerText(), /This service manages accounts/);
      } finally {
        fs.writeFileSync(file, original);
      }
    },
  );
}
