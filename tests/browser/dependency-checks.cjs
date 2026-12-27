const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const host = require("../../gui/server");

async function open(t, runtime, count) {
  const { scenario } = await import("../../examples/designer/scenario.mjs");
  const { connection } = await import("../../gui/web/project-links.mjs");
  const { ownersOf, validateArchitecture } = await import("../../gui/web/project-model.mjs");
  const d = scenario(count);
  d.runtime = runtime;
  const a = d.architecture;
  const services = ownersOf(d);
  const ctx = { a, services, modules: d.modules };
  const add = (source, target, id) =>
    a.integrations.push({
      ...connection(ctx, source, target),
      id,
      trigger: "create",
      enabled: true,
      mappings: [{ from: "label", to: "label", type: "string", required: false, transform: "copy" }],
    });
  add("alpha", "beta", "first");
  add("alpha", "beta", "replica");
  add("beta", a.services[2].name, "relay");
  validateArchitecture(a, services, d.modules);
  const server = await host({ port: 0, chooseFolder: null });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1440, height: 940 },
    colorScheme: runtime === "go" ? "dark" : "light",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.addInitScript((d) => {
    if (!localStorage.getItem("kimepop.design.1"))
      localStorage.setItem("kimepop.design.1", JSON.stringify(d));
  }, d);
  const origin = "http://127.0.0.1:" + server.address().port;
  await page.goto(origin + "/?view=architecture");
  const button = (name, root = page) => root.getByRole("button", { name, exact: true }).first();
  const dialog = page.getByRole("dialog", { name: "Integrations", exact: true });
  const cap = async (name) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-" + name + ".png") });
  };
  await button("Integrations").press("Enter");
  const search = dialog.getByRole("searchbox", { name: "Search integrations" });
  await search.fill("replica");
  await dialog.locator("summary").filter({ hasText: "Check dependencies" }).press("Enter");
  return { a, page, dialog, button, search, cap };
}

for (const runtime of ["go", "node"])
  test(
    runtime + " dependency findings keep service identity, filter and focus through map inspection",
    async (t) => {
      const { a, page, dialog, button, search, cap } = await open(t, runtime);
      const snapshot = () => page.evaluate(() => localStorage.getItem("kimepop.design.1"));
      const before = await snapshot();
      await dialog.getByRole("list", { name: "Single intermediaries" }).waitFor();
      assert.ok((await dialog.innerText()).includes("alpha → beta → " + a.services[2].name));
      assert.equal(await dialog.getByRole("list", { name: "Overlapping delivery targets" }).count(), 1);
      assert.match(await dialog.innerText(), /first.*replica/s);
      await cap("contracts");
      const jump = button("Show beta on map", dialog);
      await jump.scrollIntoViewIfNeeded();
      await cap("paths");
      await jump.press("Enter");
      await page.waitForURL((u) => u.searchParams.get("node") === a.services[1].id);
      assert.equal(new URL(page.url()).searchParams.get("projectId"), a.project.id);
      await page.goBack();
      await jump.waitFor();
      await page.waitForFunction(
        () => document.activeElement?.getAttribute("aria-label") === "Show beta on map",
      );
      assert.equal(await search.inputValue(), "replica");
      const place = button(
        "Show place on map",
        dialog.getByRole("list", { name: "Permission not documented" }),
      );
      await place.click();
      await page.waitForURL((u) => u.searchParams.get("edge") === a.relations[0].id);
      assert.equal(new URL(page.url()).searchParams.get("node"), a.services[0].id);
      await page.goBack();
      await place.waitFor();
      await page.waitForFunction(
        () => document.activeElement?.getAttribute("aria-label") === "Show place on map",
      );
      for (const width of [768, 320]) {
        await page.setViewportSize({ width, height: 690 });
        if (width === 320) await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
        await place.scrollIntoViewIfNeeded();
        const fit = await dialog.evaluate((d) => {
          const body = d.querySelector(".body");
          return d.scrollWidth <= d.clientWidth + 1 && body.scrollWidth <= body.clientWidth + 1;
        });
        await cap("checks-" + width);
        assert.equal(fit, true);
        if (width === 320)
          assert.ok(
            await place.evaluate((e) => e.parentElement.clientWidth >= 270),
            "give findings the full narrow drawer",
          );
      }
      assert.equal(before, await snapshot());
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.equal(
        await page.evaluate(() => document.activeElement?.getAttribute("aria-label")),
        "Integrations",
      );
      await page.reload();
      await button("Integrations").waitFor();
      assert.equal(await dialog.count(), 0);
    },
  );

test("a dependency beyond the first page returns to the same relationship and caller", async (t) => {
  const { a, page, dialog, search, button, cap } = await open(t, "go", 48);
  const disclosure = dialog.locator("summary").filter({ hasText: "Permission not documented" });
  await disclosure.press("Enter");
  const list = dialog.getByRole("list", { name: "Permission not documented" });
  await list.waitFor();
  assert.equal(await list.getByRole("listitem").count(), 24);
  const more = disclosure.locator("..").getByRole("button", { name: "Show more findings" });
  await more.press("Enter");
  const link = a.relations.find((r) => r.contract === "read30");
  const destination = button("Show read30 on map", list);
  await destination.press("Enter");
  await page.waitForURL((u) => u.searchParams.get("edge") === link.id);
  assert.equal(new URL(page.url()).searchParams.get("node"), link.from);
  await page.goBack();
  await destination.waitFor();
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("aria-label") === "Show read30 on map",
  );
  assert.equal(await search.inputValue(), "replica");
  assert.equal(await more.isVisible(), false);
  if (process.env.KIMEPOP_GUI_ENGINE === "chromium") {
    await page.emulateMedia({ forcedColors: "active" });
    assert.equal(await page.evaluate(() => matchMedia("(forced-colors: active)").matches), true);
    await cap("checks-forced");
  }
  const check = dialog.locator("summary").filter({ hasText: "Check dependencies" });
  await check.press("Enter");
  assert.equal(
    await check.evaluate((s) => s.parentElement.open),
    false,
    "parent disclosure must actually close",
  );
  const show = button("Show replica", dialog);
  await show.click();
  await page.waitForURL((u) => u.searchParams.get("edge") === "replica");
  await page.goBack();
  await show.waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Show replica");
  assert.equal(await search.inputValue(), "replica");
  assert.equal(
    await check.evaluate((s) => s.parentElement.open),
    false,
    "closed disclosure reopened on return",
  );
  await list.waitFor({ state: "hidden", timeout: 2500 });
});

test("an outage review names possible callers and isolates queued deliveries without changing the design",async(t)=>{
 const {page,button,dialog,cap}=await open(t,"go");
 const snapshot=()=>page.evaluate(()=>localStorage.getItem("kimepop.design.1"));
 const before=await snapshot();
 const trigger=dialog.getByRole("button",{name:/^Unavailable service ·/});
 await trigger.press("Enter");
 await page.getByRole("option",{name:"charlie",exact:true}).press("Enter");
 const callers=dialog.getByRole("list",{name:"Callers at risk"});
 await callers.waitFor();
 assert.deepEqual(await callers.getByRole("listitem").allTextContents(),["alpha → charlie"]);
 const queue=dialog.getByRole("list",{name:"Deliveries at risk"});
 assert.match(await queue.innerText(),/beta → charlie · relay/);
 await trigger.click();
 await page.getByRole("option",{name:"beta",exact:true}).click();
 assert.deepEqual(await callers.getByRole("listitem").allTextContents(),["alpha → beta","charlie → alpha → beta"]);
 await trigger.press("Enter");
 await page.keyboard.press("Escape");
 assert.match(await trigger.innerText(),/beta/);
 for(const width of [1440,768,320]){
   await page.setViewportSize({width,height:700});
   if(width===320)await page.evaluate(()=>document.documentElement.style.fontSize="200%");
   await trigger.scrollIntoViewIfNeeded();
   assert.equal(await dialog.locator(".body").first().evaluate(e=>e.scrollWidth<=e.clientWidth+1),true);
   await cap("outage-"+width);
 }
 assert.equal(await snapshot(),before);
});
