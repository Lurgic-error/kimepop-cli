const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");

async function open(t) {
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 960, height: 660 } });
  page.setDefaultTimeout(4000);
  await page.route("http://choice.test/**", (route) => {
    const file = new URL(route.request().url()).pathname.slice(1);
    if (file === "ui.js" || file === "style.css")
      return route.fulfill({ path: path.resolve(__dirname, "../../gui/web", file) });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><link href="/style.css" rel="stylesheet">
   <style>body {padding:10px} #case {width:100%;max-width:42rem} #draft{max-width:100%}</style>
   <form id="case"><input id="draft" aria-label="Draft" value="unsaved"><output>Overview</output></form>
   <script type="module">
    import * as ui from "./ui.js";
    window.ui=ui;window.changes=[];
    const group=ui.el("div",{class:"views",role:"group","aria-label":"Report"});
    for(const label of ["Overview","Monthly","Annual"]){
      const b=ui.button(label,null,()=>{
       if(window.reject)return;
       changes.push(label);
       for(const n of group.querySelectorAll("[aria-pressed]"))n.setAttribute("aria-pressed",String(n===b));
       document.querySelector("output").value=label;
      });
      b.setAttribute("aria-pressed",String(label==="Overview"));
      group.append(b);
    }
    document.querySelector("form").append(group);
    window.group=group;
    ui.responsiveChoices?.(group);
   </script></html>`,
    });
  });
  await page.goto("http://choice.test/?draft=1");
  await page.waitForFunction(() => window.group);
  return page;
}
const resize = (page, width) => page.setViewportSize({ width, height: 660 });
const active = (el) => el === document.activeElement;
test("shared choices keep one selected value and focus across both layout changes", async (t) => {
  const page = await open(t);
  const trigger = page.locator(".choice-select");
  const pills = page.locator("[aria-pressed]");
  for (const i of [0, 1, 2]) {
    await pills.nth(i).click();
    assert.ok(
      await pills.nth(i).evaluate((el) => {
        const r = el.parentElement.getBoundingClientRect(),
          s = el.getBoundingClientRect();
        return (
          Math.min(s.left - r.left, s.top - r.top, r.right - s.right, r.bottom - s.bottom) >= 3 &&
          [...el.parentElement.children].every(
            (n) => Math.abs(n.getBoundingClientRect().width - s.width) < 1 && n.offsetTop === el.offsetTop,
          )
        );
      }),
      "every choice should be equally wide and inset",
    );
  }
  await resize(page, 481);
  await pills.last().focus();
  await resize(page, 480);
  await trigger.waitFor();
  assert.ok(await trigger.evaluate(active));
  assert.equal(await trigger.innerText(), "Annual");
  assert.equal(await page.getByRole("button").count(), 1);
  await trigger.press("Enter");
  const option = page.getByRole("option");
  await page.keyboard.press("Home");
  await page.keyboard.press("Escape");
  assert.ok(await trigger.evaluate(active));
  assert.equal(await trigger.innerText(), "Annual");
  await trigger.click();
  await option.nth(1).click();
  assert.equal(await page.locator("output").innerText(), "Monthly");
  await resize(page, 320);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await trigger.press("ArrowDown");
  assert.equal(await page.getByRole("option", { selected: true }).innerText(), "Monthly");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  const popup = await page.locator(".options").boundingBox();
  assert.ok(popup.x >= 0 && popup.x + popup.width <= 320 && popup.y >= 0 && popup.y + popup.height <= 660);
  await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
  await resize(page, 960);
  await pills.nth(1).waitFor();
  assert.ok(await pills.nth(1).evaluate(active));
  assert.equal(await option.count(), 0);
  assert.equal(await page.locator("#draft").inputValue(), "unsaved");
  assert.equal(page.url(), "http://choice.test/?draft=1");
  assert.deepEqual(await page.evaluate(() => changes), ["Overview", "Monthly", "Annual", "Monthly"]);
});
test("compact layout follows available space and current permissions, including dismissed and rejected changes", async (t) => {
  const page = await open(t);
  await page.evaluate(() => {
    document.querySelector("form").style.width = "155px";
    group.children[1].disabled = true;
  });
  const trigger = page.locator(".choice-select");
  await trigger.waitFor();
  await trigger.click();
  assert.ok(await page.getByRole("option", { name: "Monthly" }).isDisabled());
  await page.keyboard.press("ArrowDown");
  assert.ok(await page.getByRole("option", { name: "Annual" }).evaluate(active));
  await page.evaluate(() => (window.reject = true));
  await page.keyboard.press("Enter");
  assert.equal(await trigger.innerText(), "Overview");
  await page.evaluate(() => {
    window.reject = false;
    group.children[1].hidden = true;
  });
  await trigger.click();
  assert.equal(await page.getByRole("option").count(), 2);
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  assert.equal(await trigger.innerText(), "Annual");
  await trigger.click();
  await page.evaluate(() => {
    for (const n of group.querySelectorAll("[aria-pressed]")) n.disabled = true;
  });
  await page.getByRole("listbox").waitFor({ state: "detached" });
  assert.ok(await trigger.isDisabled());
  assert.deepEqual(await page.evaluate(() => changes), ["Annual"]);
});

test("an intrinsic toolbar regains its full choice group after a narrow visit", async (t) => {
  const page = await open(t);
  await page.evaluate(() => {
    group.parentElement.style.display = "flex";
    group.parentElement.querySelector("input").remove();
  });
  const trigger = page.locator(".choice-select");
  await resize(page, 400);
  await trigger.click();
  await resize(page, 1280);
  await page.getByRole("button", { name: "Overview", exact: true }).waitFor();
  assert.ok(await page.getByRole("button", { name: "Overview", exact: true }).evaluate(active));
  assert.equal(await trigger.count(), 0);
});

for (const runtime of ["go", "node"])
  test(
    runtime + " Designer preserves the field draft through the compact editor switch",
    { skip: runtime === "go" && !process.env.KIMEPOP_GO, timeout: 30000 },
    async (t) => {
      let base;
      if (runtime === "go") {
        const child = require("node:child_process").spawn(
          process.env.KIMEPOP_GO,
          ["gui", "--designer", "--port", "0"],
          { stdio: ["ignore", "pipe", "ignore"] },
        );
        t.after(() => child.kill());
        base = await new Promise((resolve, reject) => {
          child.once("error", reject);
          child.once("exit", () => reject(Error("Embedded designer stopped unexpectedly.")));
          let output = "";
          child.stdout.on("data", (data) => {
            output += data;
            const m = output.match(/http:\/\/127\.0\.0\.1:\d+/);
            if (m) resolve(m[0]);
          });
        });
      } else {
        const server = await require("../../gui/server")({ port: "0", chooseFolder: null });
        t.after(() => server.close());
        base = "http://127.0.0.1:" + server.address().port;
      }
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: 1100, height: 820 },
        colorScheme: runtime === "go" ? "dark" : "light",
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(4200);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      await page.goto(base + "/?view=fields");
      const field = page.getByLabel("Field name 1", { exact: true });
      await field.fill("localCode");
      const scope = page.getByRole("group", { name: "Editor view", exact: true });
      const fields = scope.getByRole("button", { name: "Fields", exact: true });
      await fields.focus();
      const url = page.url();
      await resize(page, 480);
      const trigger = scope.locator(".choice-select");
      await trigger.waitFor();
      assert.ok(await trigger.evaluate(active));
      await trigger.press("Enter");
      await page.keyboard.press("End");
      await page.keyboard.press("Escape");
      assert.ok(await trigger.evaluate(active));
      assert.equal(page.url(), url);
      assert.equal(await field.inputValue(), "localCode");
      await trigger.click();
      await page.getByRole("option", { name: "Schema", exact: true }).click();
      await page.getByRole("heading", { name: "Project schema", exact: true }).waitFor();
      assert.equal(await trigger.innerText(), "Schema");
      assert.equal(new URL(page.url()).searchParams.get("view"), "schema");
      await resize(page, 320);
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await trigger.press("Enter");
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-host-320.png") });
      await page.keyboard.press("Home");
      await page.keyboard.press("Enter");
      assert.equal(await field.inputValue(), "localCode");
      await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
      await resize(page, 1100);
      await fields.waitFor();
      assert.equal(await fields.getAttribute("aria-pressed"), "true");
      assert.equal(await field.inputValue(), "localCode");
      assert.deepEqual(errors, []);
    },
  );
