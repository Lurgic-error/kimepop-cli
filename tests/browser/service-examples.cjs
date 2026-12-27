const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { test } = require("node:test");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

const file = (name) => path.resolve(__dirname, "../../docs/designs", name + ".kimepop.json");
const endpoint = "/service-examples.json";
const goOnly = ["go-embedded", "go-standalone"];
const samples = fs
  .readdirSync(path.dirname(file("mixed-services")))
  .filter((name) => name.endsWith(".kimepop.json"))
  .map((name) => name.split(".")[0])
  .sort();

async function host(t, embedded) {
  if (!embedded) {
    const server = await gui({ port: "0", chooseFolder: null });
    t.after(() => server.close());
    return "http://127.0.0.1:" + server.address().port;
  }
  const child = spawn(process.env.KIMEPOP_GO || "kimepop-go", ["gui", "--designer", "--port", "0"], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  t.after(() => child.kill());
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", () => reject(Error("Embedded designer stopped unexpectedly.")));
    let output = "";
    child.stdout.on("data", (part) => {
      output += part;
      const origin = output.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (origin) resolve(origin[0]);
    });
  });
}

for (const embedded of [false, true]) {
  const source = embedded ? "Go designer" : "Console";
  test(
    source + " opens an independent example and preserves the current project",
    { timeout: 90000 },
    async (t) => {
      const base = await host(t, embedded);
      const response = await fetch(base + endpoint);
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type"), /^application\/json/);
      const designs = await response.json();
      const expected = embedded ? goOnly : samples;
      assert.deepEqual(Object.keys(designs).sort(), expected);
      for (const name of expected) assert.deepEqual(designs[name], JSON.parse(fs.readFileSync(file(name))));
      assert.equal((await fetch(base + "/service-examples.json/other")).status, 404);
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: 1440, height: 960 },
        reducedMotion: "reduce",
        colorScheme: embedded ? "dark" : "light",
      });
      page.setDefaultTimeout(12000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      const button = (name, root = page) => root.getByRole("button", { name, exact: true });
      const original = () => page.evaluate(() => localStorage.getItem("kimepop.design.1"));
      const copies = () =>
        page.evaluate(() => Object.keys(localStorage).filter((n) => n.startsWith("kimepop.service.")));
      await page.goto(base + "/?view=services");
      const launch = button("Examples");
      await launch.waitFor();
      const before = await original();
      assert.ok(before);
      const dialog = page.getByRole("dialog", { name: "Service examples" });
      const open = button("Open copy", dialog);
      await page.route("**" + endpoint, (route) => route.abort(), { times: 1 });
      await launch.press("Enter");
      await dialog.getByRole("alert").waitFor();
      assert.equal(await open.count(), 0);
      await button("Retry", dialog).press("Enter");
      await open.waitFor();
      const layouts = dialog.getByRole("button", { name: /^Example · / });
      const shot = async (name) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(
              process.env.KP_EVIDENCE,
              "examples-" + (embedded ? "go-" : "console-") + name + ".png",
            ),
          });
      };
      await shot("wide");
      await layouts.press("Enter");
      const options = page.getByRole("option");
      assert.equal(await options.count(), expected.length);
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.deepEqual(await copies(), []);
      assert.equal(await original(), before);
      assert.ok(await launch.evaluate((b) => document.activeElement === b));
      await page.setViewportSize({ width: 320, height: 480 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await launch.click();
      await layouts.waitFor();
      if (embedded) {
        await layouts.press("Enter");
        await page.getByRole("option", { name: "Go with standalone IAM", exact: true }).press("Enter");
      }
      await dialog.getByText("identity", { exact: true }).waitFor();
      await open.scrollIntoViewIfNeeded();
      const geometry = await dialog.evaluate((d) => {
        const buttons = [...d.querySelectorAll("footer button")].map((b) => b.offsetHeight);
        return {
          buttons,
          overflow: d.scrollWidth > d.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth,
        };
      });
      assert.equal(geometry.buttons.length, 2);
      assert.equal(geometry.buttons[0], geometry.buttons[1]);
      assert.equal(geometry.overflow, false);
      await shot("narrow");
      await page.evaluate(() => {
        const original = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (key.startsWith("kimepop.service."))
            throw new DOMException("Storage full", "QuotaExceededError");
          return original.call(this, key, value);
        };
        window.allowStorage = () => (Storage.prototype.setItem = original);
      });
      await open.press("Enter");
      await dialog
        .getByRole("alert")
        .filter({ hasText: /storage/i })
        .waitFor();
      assert.deepEqual(await copies(), []);
      await page.evaluate(() => window.allowStorage());
      const tab = page.context().waitForEvent("page");
      await open.click();
      const copy = await tab;
      copy.setDefaultTimeout(12000);
      await button("Standalone", copy).waitFor();
      assert.equal(await button("Standalone", copy).getAttribute("aria-pressed"), "true");
      const target = new URL(copy.url());
      assert.equal(target.searchParams.get("view"), "services");
      assert.equal(target.hash, "");
      const id = target.searchParams.get("service");
      assert.match(id, /^[a-f0-9-]{36}$/);
      assert.deepEqual(await copies(), ["kimepop.service." + id]);
      const draft = await copy.evaluate(
        (id) => JSON.parse(localStorage.getItem("kimepop.service." + id)),
        id,
      );
      assert.deepEqual(draft, designs[embedded ? "go-standalone" : "mixed-services"]);
      await button("External", copy).click();
      await copy.reload();
      await copy.locator('.placement [aria-pressed="true"]').waitFor();
      assert.equal(await button("External", copy).getAttribute("aria-pressed"), "true");
      assert.equal(await original(), before);
      assert.deepEqual(errors, []);
    },
  );
}

test(
  "The project guide leaves the saved workspace intact and offers a link if a new tab is blocked",
  { timeout: 120000 },
  async (t) => {
    const setup = require("../workspace-fixture.cjs");
    const { origin, pick, read, request } = await setup(t, "node", "standalone");
    const initial = await read();
    const member = await request("/service", { name: "catalog", revision: initial.revision });
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
    page.setDefaultTimeout(15000);
    const button = (name, root = page) => root.getByRole("button", { name, exact: true }).first();
    const targets = [
      "/?view=workspace#project=" + (await pick()),
      "/?view=services#project=" + member.session,
    ];
    for (const target of targets) {
      await page.goto(origin + target);
      const guide = button("Guide");
      await guide.waitFor();
      const before = page.url();
      await guide.press("Enter");
      await button("Service examples").press("Enter");
      const dlg = page.getByRole("dialog", { name: "Service examples" });
      await button("Open copy", dlg).waitFor();
      // Block only the automatic popup. The operator can still follow the link.
      await page.evaluate(() =>
        document.addEventListener("click", (e) => {
          if (!e.isTrusted && e.target.matches('a[target="_blank"]')) e.preventDefault();
        }),
      );
      await button("Open copy", dlg).press("Enter");
      const fallback = dlg.getByRole("link", { name: "Open stock-api in another tab", exact: true });
      await fallback.waitFor();
      assert.ok(await fallback.evaluate((link) => document.activeElement === link));
      assert.equal(await fallback.getAttribute("rel"), "noopener noreferrer");
      const href = await fallback.getAttribute("href");
      assert.match(href, /^\/\?service=[0-9a-f-]{36}&view=services$/);
      assert.equal(await page.evaluate(() => localStorage.getItem("kimepop.design.1")), null);
      assert.equal(
        await page.evaluate(
          (id) => JSON.parse(localStorage.getItem("kimepop.service." + id)).name,
          new URL(href, origin).searchParams.get("service"),
        ),
        "stock-api",
      );
      assert.equal(page.context().pages().length, 1);
      const serviceSlots = () =>
        page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("kimepop.service.")).sort());
      const slots = await serviceSlots();
      const [copy] = await Promise.all([
        page.context().waitForEvent("page", { timeout: 15000 }),
        target === targets[0] ? page.keyboard.press("Enter") : fallback.click(),
      ]);
      copy.setDefaultTimeout(15000);
      await button("Standalone", copy).waitFor();
      assert.equal(await button("Standalone", copy).getAttribute("aria-pressed"), "true");
      assert.ok(copy.url() === origin + href, "Reuse the selected draft without a source session.");
      assert.ok(await copy.evaluate(() => window.opener === null && document.referrer === ""));
      const loaded = await copy.evaluate(() => {
        const id = new URL(location.href).searchParams.get("service");
        return JSON.parse(localStorage.getItem("kimepop.service." + id));
      });
      assert.deepEqual(loaded, JSON.parse(fs.readFileSync(file("mixed-services"))));
      assert.deepEqual(await serviceSlots(), slots);
      assert.equal(page.context().pages().length, 2);
      await copy.close();
      await page.bringToFront();
      assert.equal(await page.evaluate(() => localStorage.getItem("kimepop.design.1")), null);
      await page.keyboard.press("Escape");
      await dlg.waitFor({ state: "hidden" });
      assert.ok(page.url() === before);
      assert.equal((await read()).revision, initial.revision);
      assert.ok(await guide.evaluate((b) => document.activeElement === b));
    }
  },
);
