const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
test("visual query keeps row identity and drafts across reflow", async (t) => {
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("http://fixture.test/**", async (route) => {
    const file = new URL(route.request().url()).pathname.slice(1);
    if (!file)
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang=en>
    <link rel=stylesheet href=/admin.css><link rel=stylesheet href=/query.css>
    <main><section id="builder"></section><output></output></main>
    <script type=module>
    import {mountQuery} from "./query.mjs";
    const rows=[{units:2,id:"a",region:"West"},{units:10,id:"b",region:"East"},{units:0,id:"c",region:"West"}];
    window.refresh=mountQuery(document.querySelector("section"),{fields:[{name:"units",label:"Units",type:"integer"},{name:"region",label:"Region",type:"string"}],rows,
      apply: result=>document.querySelector("output").textContent=result.map(r=>rows.indexOf(r)).join(",")});
    window.rows=rows;
    </script></html>`,
      });
    if (!/^(?:controls|query|queryset|i18n)\.mjs$|^(?:admin|query)\.css$/.test(file)) return route.abort();
    return route.fulfill({
      path: path.resolve(
        __dirname,
        "../../templates",
        file === "queryset.mjs" ? "core/utils/query.mjs" : "admin/" + file,
      ),
      contentType: file.endsWith(".css") ? "text/css" : "text/javascript",
    });
  });
  await page.goto("http://fixture.test/");
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("Add condition").click();
  const op = page.getByRole("button", { name: /^Comparison/ }).first();
  await op.press("Enter");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  assert.equal(await op.evaluate((n) => n === document.activeElement), true);
  await op.click();
  await page.getByRole("option", { name: "Greater than", exact: true }).click();
  const input = page.getByLabel("Value", { exact: true }).first();
  await input.fill("2");
  await button("Apply query").press("Enter");
  assert.equal(await page.locator("output").textContent(), "1");
  await button("Add condition").click();
  await page.getByLabel("Value", { exact: true }).last().fill("0");
  await button("Any").click();
  await button("Apply query").click();
  assert.equal(await page.locator("output").textContent(), "1,2");
  for (const [width, scale] of [
    [1440, 1],
    [768, 1],
    [320, 1],
    [320, 2],
  ]) {
    await page.setViewportSize({ width, height: 640 });
    await page.emulateMedia({ colorScheme: width === 768 || scale === 2 ? "dark" : "light" });
    await page.evaluate((s) => (document.documentElement.style.fontSize = s * 100 + "%"), scale);
    await op.scrollIntoViewIfNeeded();
    await op.press("Enter");
    assert.ok(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth + 1 &&
          [...document.querySelectorAll("button,input,.pick-list")].every(
            (el) => el.scrollWidth <= el.clientWidth + 2,
          ),
      ),
      width + " at " + scale,
    );
    if (process.env.KP_EVIDENCE)
      await page.screenshot({
        path: path.join(process.env.KP_EVIDENCE, "query-" + width + "-" + scale + ".png"),
        fullPage: true,
      });
    await page.keyboard.press("Escape");
    assert.equal(await input.inputValue(), "2");
  }
  await input.fill("99");
  await page.evaluate(() => window.refresh(window.rows.slice(0, 2)));
  assert.equal(await page.locator("output").textContent(), "1");
  assert.equal(await input.inputValue(), "99");
  await page.evaluate(() => window.refresh(window.rows));
  await button("Clear query").click();
  assert.equal(await page.locator("output").textContent(), "0,1,2");
  for (const [trigger, option] of [
    [/^Group by/, "Region"],
    [/^Total/, "Units"],
    [/^Sort by/, "Units"],
  ]) {
    await page.getByRole("button", { name: trigger }).click();
    await page.getByRole("option", { name: option, exact: true }).click();
  }
  await button("Apply query").click();
  assert.equal(await page.locator("output").textContent(), "2,0,1");
  assert.deepEqual(await page.locator(".query-groups tbody tr").allTextContents(), ["West22", "East110"]);
  await button("Clear query").click();
  assert.equal(await page.locator(".query-groups table").count(), 0);
  await button("Add condition").click();
  await op.click();
  await page.getByRole("option", { name: "Greater than", exact: true }).click();
  await input.fill("0");
  const addGroup = button("Add group");
  await addGroup.press("Enter");
  const group = page.getByRole("group", { name: "Condition group 1", exact: true });
  assert.equal(
    await group
      .getByRole("button", { name: /^Field/ })
      .first()
      .evaluate((n) => document.activeElement === n),
    true,
  );
  await group.getByLabel("Value", { exact: true }).fill("2");
  await group.getByRole("button", { name: "Add to group" }).click();
  await group.getByLabel("Value", { exact: true }).last().fill("0");
  await button("Apply query").click();
  assert.equal(await page.locator("output").textContent(), "");
  const match = group.getByRole("button", { name: /^Match conditions/ });
  await match.press("Enter");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  assert.equal(await match.innerText(), "Any");
  await button("Apply query").click();
  assert.equal(await page.locator("output").textContent(), "0");
  for (const [width, scale] of [
    [1440, 1],
    [768, 1],
    [320, 2],
  ]) {
    await page.setViewportSize({ width, height: 760 });
    await page.emulateMedia({ colorScheme: width === 768 ? "dark" : "light" });
    await page.evaluate((s) => (document.documentElement.style.fontSize = s * 100 + "%"), scale);
    await (width > 480 ? group.getByRole("button", { name: "Any", pressed: true }) : match).waitFor();
    await group.getByRole("button", { name: "Remove group" }).scrollIntoViewIfNeeded();
    assert.ok(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth + 1 &&
          [...document.querySelectorAll("button,input")].every((n) => n.scrollWidth <= n.clientWidth + 2),
      ),
      width + " nested at " + scale,
    );
    if (process.env.KP_EVIDENCE)
      await page.screenshot({
        path: path.join(process.env.KP_EVIDENCE, "groups-" + width + "-" + scale + ".png"),
        fullPage: true,
      });
  }
  const draft = group.getByLabel("Value", { exact: true }).first();
  await draft.fill("10");
  await page.evaluate(() => window.refresh(window.rows.slice(0, 2)));
  assert.equal(await page.locator("output").textContent(), "0");
  assert.equal(await draft.inputValue(), "10");
  await button("Apply query").click();
  assert.equal(await page.locator("output").textContent(), "1");
  await group.getByRole("button", { name: "Remove group" }).click();
  assert.equal(await addGroup.evaluate((n) => document.activeElement === n), true);
  await button("Apply query").click();
  assert.equal(await page.locator("output").textContent(), "0,1");
  assert.deepEqual(errors, []);
});

test("admin choices fit translated labels and follow the viewport even inside a fixed width panel", async (t) => {
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 800, height: 680 } });
  page.setDefaultTimeout(3000);
  await page.route("http://admin.test/**", async (route) => {
    const file = new URL(route.request().url()).pathname.slice(1);
    if (file)
      return route.fulfill({ path: path.resolve(__dirname, "../../templates/admin", path.basename(file)) });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><link rel=stylesheet href=/admin.css><link rel=stylesheet href=/query.css>
  <div id=short style="width:260px"></div><div id=long style="width:240px"></div>
  <script type=module>
    import {choiceGroup} from "/controls.mjs";
    window.events=[];
    function mount(id,labels){
      const options=labels.map((label,value)=>({label,value}));
      document.getElementById(id).append(choiceGroup("Scope",options,1,v=>events.push(v)));
    }
    mount("short",["This page","All pages"]);
    mount("long",["Records on the current page","All authorized records"]);
  </script></html>`,
    });
  });
  await page.goto("http://admin.test/");
  const wide = page.getByRole("button", { name: "All pages", exact: true });
  const compact = page.getByRole("button", { name: "Scope All pages", exact: true });
  await wide.focus();
  await page.setViewportSize({ width: 480, height: 680 });
  await compact.waitFor();
  assert.ok(await compact.evaluate((el) => el === document.activeElement));
  await compact.press("Enter");
  await page.setViewportSize({ width: 481, height: 680 });
  await wide.waitFor();
  assert.ok(await wide.evaluate((el) => el === document.activeElement));
  assert.equal(await page.getByRole("listbox").count(), 0);
  assert.equal(await page.locator("#long .query-match:visible").count(), 0);
  assert.equal(await page.locator("#long .picker > button").innerText(), "All authorized records");
  assert.deepEqual(await page.evaluate(() => events), []);
});
