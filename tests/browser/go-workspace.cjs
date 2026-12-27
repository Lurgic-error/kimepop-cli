const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("node:path");
const fs = require("node:fs");
const { once, EventEmitter } = require("node:events");
const { browserType } = require("./fixture-engine.cjs");
const fixture = require("../fixtures/go-workspace.cjs"),
  open = require("../fixtures/go-workspace-console.cjs");
const setup = { skip: !process.env.KIMEPOP_GUI_TEST_GO, timeout: 280000 };

async function pageFor(t, f, app) {
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(40000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.name));
  const button = (name, area = page) => area.getByRole("button", { name, exact: true }).first();
  const shot = async (name) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "manifest-" + name + ".png") });
  };
  await page.goto(app.url);
  await page.locator("#editor h1").first().waitFor();
  await shot("entry");
  assert.equal(await page.getByRole("heading", { name: "Go workspace", exact: true }).count(), 1);
  async function size(width) {
    await page.setViewportSize({ width, height: width === 320 ? 600 : 900 });
    await page.emulateMedia({
      colorScheme: width === 1440 ? "light" : "dark",
      forcedColors: width === 900 ? "active" : "none",
    });
    await page.evaluate((w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""), width);
  }
  const fit = async () => {
    f.publicOnly(await page.locator("body").innerText());
    assert.deepEqual(
      await page.evaluate(() => {
        const bad = [];
        for (const e of document.querySelectorAll(
          "main,#heading,#module,.go-manifest section,.go-manifest button,.go-manifest input,dialog[open],dialog[open] .body,dialog[open] footer",
        )) {
          if (!e.getClientRects().length) continue;
          const r = e.getBoundingClientRect();
          if (r.width > 1 && (r.left < -1 || r.right > innerWidth + 1 || e.scrollWidth > e.clientWidth + 1))
            bad.push(e.tagName + "." + e.className);
        }
        for (const panel of document.querySelectorAll("#module section:has(.go-rows)")) {
          if (!panel.getClientRects().length) continue;
          const r = panel.getBoundingClientRect();
          if (r.bottom > 3 && r.bottom <= innerHeight && !document.querySelector("dialog[open]")) {
            const hit = document.elementFromPoint(r.right - 2, r.bottom - 2);
            if (hit?.closest(".go-rows")) bad.push("protruding list corner");
          }
        }
        for (const group of document.querySelectorAll(".go-actions, .go-popup footer")) {
          const r = Array.from(group.querySelectorAll("button"))
            .filter((b) => b.getClientRects().length)
            .map((b) => b.getBoundingClientRect());
          if (r.length === 2 && r[0].top === r[1].top && r[0].height !== r[1].height)
            bad.push("different action heights");
        }
        if (
          document.body.scrollHeight > innerHeight + 2 ||
          document.documentElement.scrollWidth > innerWidth + 2
        )
          bad.push("frame");
        return bad;
      }),
      [],
    );
    assert.deepEqual(errors, []);
  };
  return { page, shot, size, fit, button, dialog: page.locator("dialog[open]").last() };
}

test(
  "Go workspace browser reviews creation, resolves a lost result, and keeps member focus and ownership",
  setup,
  async (t) => {
    const f = fixture(t),
      app = await open(t, f);
    const { page, shot, size, fit, button, dialog } = await pageFor(t, f, app);
    const create = button("Review creation");
    await create.press("Enter");
    await button("Create workspace", dialog).waitFor();
    assert.ok(!fs.existsSync(f.output));
    for (const width of [1440, 768, 900, 320]) {
      await size(width);
      await button("Create workspace", dialog).focus();
      await fit();
      await shot("create-" + width);
      const footer = dialog.locator("footer");
      assert.ok(
        await footer.evaluate((f) => {
          const r = f.getBoundingClientRect(),
            body = f.closest("dialog").querySelector(".body");
          const buttons = [...f.querySelectorAll("button")].map((b) => b.getBoundingClientRect());
          return (
            r.bottom <= innerHeight + 1 &&
            body.clientHeight > 64 &&
            buttons.length === 2 &&
            (buttons[0].top !== buttons[1].top || buttons[0].height === buttons[1].height)
          );
        }),
      );
    }
    const query = dialog.getByLabel("Find changed files");
    await query.fill("not-in-the-change");
    await dialog.getByText("No matching files.", { exact: true }).waitFor();
    await query.fill("go.work");
    await dialog.getByText("go.work", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.ok(await create.evaluate((el) => el === document.activeElement));
    assert.ok(!fs.existsSync(f.output));
    await size(1440);
    await create.click();
    let sends = 0;
    const checks = [];
    let transaction;
    await page.route("**/go-workspace", async (route) => {
      const { action, id } = route.request().postDataJSON();
      if (action === "status") checks.push(id);
      if (action !== "apply") return route.continue();
      sends++;
      transaction = id;
      const response = await route.fetch({ maxRetries: 0 });
      assert.equal(response.status(), 200);
      await route.abort();
    });
    await button("Create workspace", dialog).click();
    await button("Check status").waitFor();
    await page.reload();
    await page.getByText("Workspace created", { exact: true }).waitFor();
    assert.equal(sends, 1);
    assert.ok(checks.length > 0 && checks.every((id) => id === transaction));
    assert.ok(fs.existsSync(path.join(f.output, "registry.json")));
    await shot("confirmed");
    await page.keyboard.press("Control+k");
    const search = page.getByRole("textbox", { name: "Find services" });
    await search.waitFor();
    await search.fill("stock");
    const view = button("View stock");
    await view.waitFor();
    assert.equal(await button("View billing").count(), 0);
    assert.ok(!(await page.locator("#module").innerText()).includes("product"));
    await view.press("Enter");
    await dialog.getByText("product", { exact: true }).waitFor();
    await dialog.getByText("catalog", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.ok(await view.evaluate((el) => el === document.activeElement));
    assert.equal(await search.inputValue(), "stock");
    await search.press("Enter");
    assert.equal(await dialog.count(), 1);
    await dialog.getByText("product", { exact: true }).waitFor();
    await button("Done", dialog).click();
    await button("Setup guide").click();
    await page.getByRole("heading", { name: "Workspace setup", exact: true }).waitFor();
    await page.goBack();
    await view.waitFor();
    assert.equal(await search.inputValue(), "stock");
    await page.locator(".skip").press("Enter");
    assert.ok(await page.locator("#editor").evaluate((el) => el === document.activeElement));
    assert.ok(page.url().includes("tab=services"));
    await search.fill("");
    for (const width of [1440, 768, 320]) {
      await size(width);
      await fit();
      await shot("services-" + width);
    }
    await page.keyboard.press("Escape");
    await page.getByRole("heading", { name: "Go workspace", exact: true }).waitFor();
    await fit();
  },
);

test(
  "Go workspace browser reviews scoped build and launch, refuses stale edits and shows the sync rollback",
  setup,
  async (t) => {
    const f = fixture(t);
    f.run([f.manifest, f.output]);
    const app = await open(t, f, f.output);
    const { page, shot, size, fit, button, dialog } = await pageFor(t, f, app);
    await button("Review verification").click();
    await dialog.getByText("go test -race -count=1", { exact: true }).waitFor();
    await button("Cancel", dialog).click();
    await button("Review build").click();
    await dialog.getByText("go build", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    f.save(path.join(f.envDir, "stock.json"), {
      PORT: "47551",
      JWT_AUDIENCE: f.hidden,
      DATABASE_URL: path.join(f.owner, "test.db"),
    });
    await button("Choose services").click();
    assert.equal(await dialog.getByRole("checkbox", { name: "carrier" }).count(), 0);
    await dialog.getByRole("checkbox", { name: "stock" }).check();
    await button("Review launch", dialog).click();
    await dialog
      .getByRole("alert")
      .filter({ hasText: /enterprise/i })
      .waitFor();
    assert.ok(await dialog.getByRole("checkbox", { name: "stock" }).isChecked());
    assert.equal(await button("Launch services", dialog).count(), 0);
    f.save(path.join(f.envDir, "stock.json"), {
      ...require("../fixtures/go-workspace-identity.cjs")(f.owner),
      PORT: "47551",
      JWT_AUDIENCE: f.hidden,
      DATABASE_URL: path.join(f.owner, "test.db"),
    });
    await button("Review launch", dialog).click();
    await button("Launch services", dialog).waitFor();
    assert.ok((await dialog.innerText()).includes("47551"));
    assert.equal(await button("Edit", dialog).count(), 1);
    await button("Edit", dialog).click();
    assert.ok(await dialog.getByRole("checkbox", { name: "stock" }).isChecked());
    assert.ok(!(await dialog.getByRole("checkbox", { name: "billing" }).isChecked()));
    await button("Review launch", dialog).click();
    await button("Launch services", dialog).waitFor();
    await size(320);
    await fit();
    await shot("launch");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await size(1440);
    f.save(f.manifest, { services: f.definition.services.slice(0, 2) });
    const refreshing = new EventEmitter();
    let release;
    const held = new Promise((resolve) => (release = resolve));
    t.after(() => release());
    await page.route(
      "**/project",
      async (route) => {
        refreshing.emit("review");
        await held;
        return route.continue().catch(() => {});
      },
      { times: 1 },
    );
    const started = once(refreshing, "review", { signal: AbortSignal.timeout(40000) });
    await button("Refresh workspace").click();
    await started;
    const sync = button("Review sync");
    const blocked = await sync.isDisabled();
    release();
    assert.equal(blocked, true);
    await sync.click();
    await button("Apply sync", dialog).waitFor();
    assert.ok((await dialog.innerText()).includes("carrier"));
    const file = path.join(f.output, "notes.md");
    fs.writeFileSync(file, "Keep this file");
    await button("Apply sync", dialog).click();
    await page.getByText("Command declined", { exact: true }).waitFor();
    assert.ok(fs.existsSync(path.join(f.output, "services", "carrier")));
    await button("Refresh workspace").click();
    await sync.click();
    await button("Apply sync", dialog).waitFor();
    await shot("review-sync");
    await button("Apply sync", dialog).click();
    await page.getByText("Workspace synchronized", { exact: true }).waitFor();
    const text = await page.locator("#module").innerText();
    assert.ok(text.includes(".kimepop-previous-"));
    assert.equal(fs.readFileSync(file, "utf8"), "Keep this file");
    assert.equal(fs.existsSync(path.join(f.output, "services", "carrier")), false);
    await fit();
    await shot("sync");
  },
);

test("Go workspace opens without an activation profile and explains the trusted setup", setup, async (t) => {
  const f = fixture(t);
  delete process.env.KIMEPOP_GUI_GO_WORKSPACE;
  const app = await open(t, f);
  const { page, fit, shot, size, button } = await pageFor(t, f, app);
  await page.getByText("KIMEPOP_GUI_GO_WORKSPACE", { exact: true }).waitFor();
  assert.equal(await button("Review creation").count(), 0);
  await size(320);
  await fit();
  await shot("setup");
  await page.locator("#module summary").press("Enter");
  await page.locator("#module details[open]").waitFor();
  await fit();
  await size(1440);
  const invalid = new URL(app.url);
  invalid.search = "?view=go-workspace&tab=services&tab=setup";
  await page.goto(invalid.href);
  await button("Go to commands").waitFor();
  assert.equal(await button("Review creation").count(), 0);
  await button("Go to commands").click();
  await page.getByRole("heading", { name: "Go workspace", exact: true }).waitFor();
  assert.equal(new URL(page.url()).search, "?view=go-workspace&tab=commands");
  await page.keyboard.press("Control+/");
  await page.getByRole("heading", { name: "Workspace setup", exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("heading", { name: "Go workspace", exact: true }).waitFor();
  await page.goto(app.origin);
  await button("Open project").click();
  await page.getByText("Checking folder access…", { exact: true }).waitFor({ state: "hidden" });
  const help = page.getByText("Open a Go manifest workspace", { exact: true });
  await help.press("Enter");
  const guide = page.locator("dialog details[open]").filter({ has: help });
  await guide.waitFor();
  assert.ok((await guide.innerText()).includes("KIMEPOP_GUI_GO_WORKSPACE"));
  await shot("discovery");
  await page.keyboard.press("Escape");
});

test(
  "Workspace relocation guards unsaved edits, restores both drafts and renames only the chosen service",
  setup,
  async (t) => {
    const f = fixture(t);
    f.run([f.manifest, f.output]);
    const stock = f.definition.services[0];
    const authored = path.join(f.output, "services", "stock", "private-notes.md");
    fs.writeFileSync(authored, "Keep developer changes.");
    f.save(f.manifest, {
      services: [{ ...stock, name: "warehouse", databaseName: "stock" }, ...f.definition.services.slice(1)],
    });
    const app = await open(t, f, f.output);
    const { page, dialog, button, fit, shot, size } = await pageFor(t, f, app);
    const move = button("Move or rename");
    await move.click();
    const choose = async (from, to) => {
      const trigger = button(from, dialog);
      await trigger.press("Enter");
      const option = dialog.getByRole("option", { name: to, exact: true });
      await option.click();
    };
    await choose("From service · Choose", "stock");
    const destination = dialog.getByLabel("New service name");
    await destination.fill("stock");
    assert.ok(await button("Review sync", dialog).isDisabled());
    await dialog.getByText("Choose a different destination.", { exact: true }).waitFor();
    await destination.fill("warehouse");
    await dialog.getByText("Choose a different destination.", { exact: true }).waitFor({ state: "detached" });
    await page.keyboard.press("Escape");
    assert.equal(await button("Keep editing", dialog).count(), 1);
    await button("Keep editing", dialog).click();
    assert.equal(await destination.inputValue(), "warehouse");
    await choose("Change · Rename service", "Move module");
    await choose("From service · Choose", "stock");
    await dialog.getByLabel("Top-level module").fill("product");
    await choose("To service · Choose", "billing");
    await size(320);
    await fit();
    await shot("relocation");
    await choose("Change · Move module", "Rename service");
    assert.equal(await destination.inputValue(), "warehouse");
    assert.equal(await button("From service · stock", dialog).count(), 1);
    await choose("Change · Rename service", "Move module");
    assert.equal(await dialog.getByLabel("Top-level module").inputValue(), "product");
    assert.equal(await button("To service · billing", dialog).count(), 1);
    await choose("Change · Move module", "Rename service");
    await size(768);
    await button("Review sync", dialog).click();
    await button("Apply sync", dialog).waitFor();
    await dialog.getByText("Rename stock to warehouse", { exact: true }).waitFor();
    assert.equal(await dialog.getByText("Remove 1 service · stock", { exact: true }).count(), 0);
    await fit();
    await shot("rename");
    await button("Apply sync", dialog).click();
    await page.getByText("Workspace synchronized", { exact: true }).waitFor();
    assert.ok(!fs.existsSync(authored));
    assert.equal(
      fs.readFileSync(path.join(f.output, "services", "warehouse", "private-notes.md"), "utf8"),
      "Keep developer changes.",
    );
    assert.ok(fs.existsSync(path.join(f.output, "services", "billing", "service.json")));
    await fit();
  },
);

test("A lost, unsent command survives a status reload and can only be withdrawn", setup, async (t) => {
  const f = fixture(t),
    app = await open(t, f);
  const { page, button, dialog, fit, shot } = await pageFor(t, f, app);
  const events = new EventEmitter();
  const lookup = once(events, "checking", { signal: AbortSignal.timeout(40000) });
  let release;
  const held = new Promise((resolve) => (release = resolve));
  t.after(() => release());
  let sends = 0,
    withdrawals = 0;
  const lookups = [];
  let target;
  await button("Review creation").click();
  await button("Create workspace", dialog).waitFor();
  await page.route("**/go-workspace", async (route) => {
    const { action, id } = route.request().postDataJSON();
    if (action === "apply") {
      sends++;
      target = id;
      return route.abort();
    }
    if (action === "status") {
      lookups.push(id);
      if (lookups.length === 1) {
        events.emit("checking");
        await held;
        return route.abort().catch(() => {});
      }
    }
    if (action === "cancel") {
      withdrawals++;
      assert.equal(id, target);
      const response = await route.fetch({ maxRetries: 0 });
      assert.equal(response.status(), 200);
      return route.abort();
    }
    return route.continue();
  });
  await button("Create workspace", dialog).click();
  await button("Check status").click();
  await lookup;
  await page.reload();
  await button("Withdraw review").waitFor();
  release();
  assert.equal(await button("Review creation").count(), 0);
  await fit();
  await shot("withdraw");
  await button("Withdraw review").click();
  await button("Check status").click();
  await button("Review creation").waitFor();
  assert.equal(sends, 1);
  assert.equal(withdrawals, 1);
  assert.ok(lookups.length >= 3 && lookups.every((id) => id === target));
  assert.equal((await app.status(target)).state, "cancelled");
  assert.ok(!fs.existsSync(f.output));
  await fit();
});
