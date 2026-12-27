const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path"),
  fs = require("node:fs");
const { browserType } = require("./fixture-engine.cjs");

test("Associate two existing services through a reviewed workspace manifest", async (t) => {
  const ws = await require("../workspace-fixture.cjs")(t);
  const file = path.join(ws.root, "services.json");
  const original = JSON.parse(fs.readFileSync(file));
  const members = original.services;
  const hook = path.join(ws.root, "services", members[0].name, "internal/modules/product/hooks.go");
  const before = fs.readFileSync(hook);
  fs.unlinkSync(file);
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 900, height: 790 } });
  const b = (name) => page.getByRole("button", { name, exact: true });
  page.setDefaultTimeout(12000);
  await page.goto(ws.origin);
  await b("Open project").click();
  await b("Associate services…").press("Enter");
  for (const m of members) {
    await page.getByRole("checkbox", { name: "Include " + m.name, exact: true }).check();
    await page.getByLabel("Port for " + m.name, { exact: true }).fill("3000");
  }
  await b("Review association").click();
  await page.getByRole("alert").filter({ hasText: /port/i }).waitFor();
  assert.equal(fs.existsSync(file), false);
  for (const m of members) await page.getByLabel("Port for " + m.name, { exact: true }).fill("" + m.port);
  await b("Review association").click();
  await b("Create workspace").waitFor();
  await b("Edit selection").press("Enter");
  for (const m of members) {
    assert.equal(await page.getByLabel("Port for " + m.name, { exact: true }).inputValue(), String(m.port));
  }
  await b("Review association").click();
  await b("Create workspace").waitFor();
  assert.equal(fs.existsSync(file), false);
  await page.setViewportSize({ width: 320, height: 690 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  const modal = page.getByRole("dialog", { name: "Associate services" });
  assert.ok(await modal.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
  assert.match(await modal.innerText(), /product/);
  assert.match(await modal.innerText(), /supplier/);
  let commits = 0;
  await page.route("**/associate", async (route) => {
    if (route.request().postDataJSON().action !== "apply") return route.continue();
    commits++;
    const r = await route.fetch();
    assert.equal(r.status(), 200);
    return route.abort();
  });
  await b("Create workspace").press("Enter");
  await b("Check status").waitFor();
  const receipt = () => page.evaluate(() => sessionStorage.getItem("kimepop.association"));
  const originalReceipt = await receipt();
  assert.ok(originalReceipt);
  await b("Choose another folder…").click();
  await modal
    .getByRole("alert")
    .filter({ hasText: /already contains services\.json/ })
    .waitFor();
  assert.equal((await receipt()) === originalReceipt, true, "A rejected folder selection keeps the receipt");
  await page.reload();
  await b("Open project").click();
  await b("Associate services…").click();
  await b("Check status").click();
  await b("Open workspace").waitFor();
  assert.equal(commits, 1);
  const services = JSON.parse(fs.readFileSync(file)).services;
  assert.deepEqual(
    services.sort((a, b) => a.name.localeCompare(b.name)),
    members.sort((a, b) => a.name.localeCompare(b.name)),
  );
  assert.deepEqual(fs.readFileSync(hook), before);
  await b("Open workspace").click();
  await page.waitForURL(/#project=/);
  assert.ok(
    (await ws.request("/project", {}, 200, decodeURIComponent(new URL(page.url()).hash.split("=")[1])))
      .services,
  );
});

test("association validates ports as they change, protects drafts and supports a cancelled folder switch", async (t) => {
  const ws = await require("../workspace-fixture.cjs")(t, "node");
  const file = path.join(ws.root, "services.json");
  const { services } = JSON.parse(fs.readFileSync(file));
  fs.unlinkSync(file);
  const choices = [path.join(ws.root, "services"), ws.root, null, ws.root, ws.root];
  const gui = await require("../../gui/server")({ port: "0", chooseFolder: async () => choices.shift() });
  t.after(() => gui.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 900, height: 804 },
    colorScheme: "dark",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(5500);
  const b = (name) => page.getByRole("button", { name, exact: true });
  await page.goto("http://127.0.0.1:" + gui.address().port + "/");
  await b("Open project").click();
  await b("Associate services…").click();
  const modal = page.getByRole("dialog", { name: "Associate services" });
  const alert = modal.locator('[role="alert"]');
  await alert.filter({ hasText: /local services directory/ }).waitFor();
  await b("Choose workspace folder…").press("Enter");
  const port = (i) => modal.getByLabel("Port for " + services[i].name, { exact: true });
  for (const [i, m] of services.entries()) {
    await page.getByRole("checkbox", { name: "Include " + m.name, exact: true }).check();
    await port(i).fill("3333");
  }
  await b("Review association").click();
  await alert.filter({ hasText: /port/i }).waitFor();
  await port(1).fill("3334");
  assert.equal(await alert.textContent(), "", "Correcting a duplicate port clears the old warning");
  const cancelled = page.waitForResponse(
    (r) => r.url().endsWith("/associate") && r.request().postDataJSON().action === "select",
  );
  await b("Change folder…").click();
  assert.equal((await (await cancelled).json()).cancelled, true);
  await modal.locator(".body:not([inert])").waitFor();
  assert.equal(await port(0).inputValue(), "3333");
  assert.equal(await port(1).inputValue(), "3334");
  await page.keyboard.press("Escape");
  await b("Keep editing").click();
  await b("Change folder…").click();
  const change = page.getByRole("dialog", { name: "Replace service selection?" });
  await change.waitFor();
  for (const service of services) assert.ok((await change.innerText()).includes(service.name));
  await b("Keep editing").click();
  await b("Review association").click();
  await b("Create workspace").waitFor();
  await b("Edit selection").click();
  await b("Change folder…").click();
  await b("Replace selection").press("Enter");
  for (const [i, m] of services.entries()) {
    assert.equal(await port(i).inputValue(), "");
    assert.equal(await port(i).isDisabled(), true);
    await page.getByRole("checkbox", { name: "Include " + m.name, exact: true }).check();
    await port(i).fill(String(m.port));
  }
  await b("Review association").click();
  await b("Create workspace").waitFor();
  await page.keyboard.press("Escape");
  await b("Discard changes").press("Enter");
  await modal.waitFor({ state: "hidden" });
  assert.equal(fs.existsSync(file), false);
  assert.equal(choices.length, 0);
});

test("unreceived workspace write stays checkable through a cancelled switch until explicit dismissal", async (t) => {
  const ws = await require("../workspace-fixture.cjs")(t);
  const file = path.join(ws.root, "services.json");
  const services = JSON.parse(fs.readFileSync(file)).services;
  const dir = path.join(path.dirname(ws.root), "other");
  fs.mkdirSync(path.join(dir, "services"), { recursive: true });
  for (const { name } of services) fs.mkdirSync(path.join(dir, "services", name));
  fs.unlinkSync(file);
  const choices = [ws.root, null, dir, dir];
  const picker = await require("../../gui/server")({ port: "0", chooseFolder: async () => choices.shift() });
  t.after(() => picker.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 900, height: 740 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(11000);
  const b = (name) => page.getByRole("button", { name, exact: true });
  const receipt = () => page.evaluate(() => sessionStorage.getItem("kimepop.association"));
  let writes = 0,
    lookups = 0;
  await page.route("**/associate", async (route) => {
    const action = route.request().postDataJSON().action;
    if (action === "apply") {
      writes++;
      return route.abort();
    }
    if (action === "status") lookups++;
    return route.continue();
  });
  await page.goto("http://127.0.0.1:" + picker.address().port + "/");
  await b("Open project").click();
  await b("Associate services…").click();
  for (const m of services) {
    await page.getByRole("checkbox", { name: "Include " + m.name, exact: true }).check();
    await page.getByLabel("Port for " + m.name, { exact: true }).fill(String(m.port));
  }
  await b("Review association").click();
  await b("Create workspace").press("Enter");
  await b("Check status").waitFor();
  const before = await receipt();
  assert.ok(before);
  const choose = async () => {
    const picked = page.waitForResponse(
      (r) => r.url().endsWith("/associate") && r.request().postDataJSON().action === "select",
    );
    await b("Choose another folder…").click();
    await picked;
    await page.locator("dialog.association .body:not([inert])").waitFor();
  };
  await choose();
  assert.equal(before === (await receipt()), true);
  await choose();
  await page.setViewportSize({ width: 320, height: 601 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await page.emulateMedia({ colorScheme: "dark" });
  const warning = page.getByRole("dialog", { name: "Stop tracking the earlier request?" });
  await warning.waitFor();
  await b("Keep tracking").scrollIntoViewIfNeeded();
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "association-unknown.png") });
  assert.ok(await warning.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
  await b("Keep tracking").press("Enter");
  assert.equal(before === (await receipt()), true);
  await b("Check status").click();
  await b("Check status").waitFor();
  await choose();
  await b("Stop tracking").click();
  await b("Review association").waitFor();
  assert.equal((await receipt()) === null, true);
  assert.equal(writes, 1);
  assert.equal(lookups, 1);
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.existsSync(path.join(dir, "services.json")), false);
});
