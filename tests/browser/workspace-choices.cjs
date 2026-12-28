// Supply the dependencies locked in internal/scaffold/project/packages.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const deps = process.env.KP_TEST_WEB;
test(
  "generated workspace language uses one value through narrow and enlarged layouts",
  { skip: !deps },
  async (t) => {
    const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-workspace-controls-"));
    t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
    for (const file of ["Workspace.tsx", "Forms.tsx", "fields.tsx", "workspace.css", "forms.css"])
      fs.copyFileSync(
        path.resolve(__dirname, "../../internal/scaffold/project/packages/" + file + ".tmpl"),
        path.join(dir, file),
      );
    fs.copyFileSync(
      path.resolve(__dirname, "../../internal/core/portal/choices.css"),
      path.join(dir, "choices.css"),
    );
    const external = path.resolve(deps, "node_modules");
    const out = await require(path.join(external, "esbuild")).build({
      stdin: {
        contents: `import {createRoot} from "react-dom/client";
  import {WorkflowQueue} from "./Workspace";
  const screens=[{id:"A",owner:"Review",label:"Claims",search:true,queue:"list",read:"read",param:"id"}]
  createRoot(document.querySelector("#root")).render(<WorkflowQueue account="Pilot" screens={screens} read={async(op,input)=>op==="list"?{rows:[{id:window.recordID||"A1",reference:"Claim 01",stage:"draft"}]}:{record:{id:input.path.id,reference:"Claim 01",stage:"draft",version:1,createdAt:"2026-12-17"}}}/>);`,
        loader: "tsx",
        resolveDir: dir,
      },
      nodePaths: [external],
      bundle: true,
      jsx: "automatic",
      write: false,
      outdir: dir,
    });
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1280, height: 810 } });
    page.setDefaultTimeout(5000);
    await page.route("http://fixture.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><html lang="en"><style>body{margin:0}</style><div id="root"></div></html>',
      }),
    );
    await page.goto("http://fixture.test");
    for (const file of out.outputFiles)
      if (file.path.endsWith(".css")) await page.addStyleTag({ content: file.text });
    for (const file of out.outputFiles)
      if (file.path.endsWith(".js")) await page.addScriptTag({ content: file.text });
    const sw = page.locator(".locale button[lang=sw]"),
      en = page.locator(".locale button[lang=en]"),
      picker = page.locator("header select"),
      search = page.locator("nav input");
    await search.fill("Claims");
    await sw.click();
    const shot = async (name) => {
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(process.env.KP_EVIDENCE, "generated-workspace-" + name + ".png"),
        });
    };
    await shot("wide");
    assert.ok(
      await sw.evaluate(
        (e) => e.parentElement.getBoundingClientRect().right - e.getBoundingClientRect().right >= 3,
      ),
    );
    for (const [width, zoom] of [
      [820, 1],
      [481, 1],
      [480, 1],
      [320, 2],
    ]) {
      await page.setViewportSize({ width, height: 800 });
      await page.evaluate((z) => (document.documentElement.style.fontSize = z * 100 + "%"), zoom);
      await (width > 480 ? sw : picker).waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      assert.equal(await search.inputValue(), "Claims");
      assert.equal(await page.locator(".kp").getAttribute("lang"), "sw");
    }
    await shot("compact");
    assert.ok(await picker.evaluate((el) => el === document.activeElement));
    await picker.click();
    await page.keyboard.press("Home");
    await page.keyboard.press("Escape");
    assert.equal(await picker.inputValue(), "sw");
    await picker.selectOption("en");
    await page.locator(".kp[lang=en]").waitFor();
    await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
    await page.setViewportSize({ width: 1440, height: 800 });
    await en.waitFor();
    assert.ok(await en.evaluate((el) => el === document.activeElement));
    assert.equal(await en.getAttribute("aria-pressed"), "true");
    await page.evaluate(() => {
      window.recordID = " ";
      location.hash = "workflow=A";
    });
    await page.locator("main :is(table,[role=alert])").waitFor();
    await shot("bad-id");
    assert.equal(await page.locator("main table").count(), 0);
    await page.evaluate(() => {
      window.recordID = "A1";
    });
    await page.getByRole("button", { name: "Reload" }).click();
    const row = page.getByRole("link", { name: "Claim 01" });
    await row.click();
    await page.locator("dl").waitFor();
    await page.getByRole("link", { name: "Back to queue" }).press("Enter");
    await page.waitForFunction(() => document.activeElement.id === "row-A1");
    await page.evaluate(() => {
      location.hash = "workflow=A&record=A1&record=A2";
    });
    await page.getByText("This link is invalid or unavailable.").waitFor();
    assert.equal(await search.inputValue(), "Claims");
  },
);
