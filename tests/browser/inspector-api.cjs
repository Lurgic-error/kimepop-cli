const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

async function inspect(t, options = {}) {
  const { root, runtime = "go", design } = options;
  const host = await gui({ port: "0", chooseFolder: root ? async () => root : null });
  t.after(() => host.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    colorScheme: runtime === "go" ? "light" : "dark",
    reducedMotion: "reduce",
  });
  const errors = [],
    actions = [];
  page.on("pageerror", (error) => errors.push(error.name));
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/admin") actions.push(r.postDataJSON().action);
  });
  t.after(() => assert.deepEqual(errors, []));
  page.setDefaultTimeout(5500);
  const origin = "http://127.0.0.1:" + host.address().port;
  const headers = { Origin: origin };
  let session;
  if (root) {
    const choice = await page.request.post(origin + "/choose", { data: {}, headers });
    session = (await choice.json()).session;
    assert.ok(session);
    headers["X-Kimepop-Session"] = session;
  } else await page.addInitScript((d) => localStorage.setItem("kimepop.design.1", JSON.stringify(d)), design);
  await page.goto(origin + "/?view=schema&module=product" + (root ? "#project=" + session : ""));
  const b = (name) => page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog", { name: "Inspect selection" });
  const open = async (name) => {
    const search = page.getByLabel("Search schema", { exact: true });
    await search.fill(name);
    await search.press("Enter");
    await b("Inspect selection").press("Enter");
    assert.equal(await dialog.locator(".si-identity strong").innerText(), name);
    await b("Indexes and API").click();
  };
  const capture = async (name) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({
        path: path.join(process.env.KP_EVIDENCE, runtime + "-inspect-" + name + ".png"),
      });
  };
  const describe = async () => {
    const res = await page.request.post(origin + "/admin", { data: { action: "describe" }, headers });
    assert.equal(res.status(), 200);
    return res.json();
  };
  return { page, dialog, b, open, capture, describe, actions };
}

test("draft schema separates proposed declarations from saved endpoints and other fields’ history", async (t) => {
  const { starter } = await import("../../gui/web/design.mjs");
  const { page, b, open, dialog, actions } = await inspect(t, { design: starter() });
  await b("Edit product.name").click();
  await page.locator(".schema-inline").getByText("Array", { exact: true }).click();
  await b("Done").click();
  await open("product.price");
  await dialog.getByText(/Open a generated project to inspect saved endpoints/).waitFor();
  assert.equal(await dialog.getByRole("button", { name: /^Open in API testing/ }).count(), 0);
  await b("Changes").press("Enter");
  await dialog.getByText("No recent edits to product.price.", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await open("product.name");
  await b("Changes").press("Enter");
  await dialog.getByText("Changed product.name · Array", { exact: true }).waitFor();
  assert.deepEqual(actions, []);
});

test("command search finds API Studio and returning to the diagram keeps its selection", async (t) => {
  const { starter } = await import("../../gui/web/design.mjs");
  const { page, b, open, capture, actions } = await inspect(t, { design: starter() });
  await open("product.price");
  await page.keyboard.press("Escape");
  await b("Inspect selection").focus();
  await page.keyboard.press("?");
  await page.getByRole("dialog", { name: "Keyboard shortcuts" }).waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  const search = page.getByLabel("Search tools", { exact: true });
  for (const term of ["API collection", "API suite", "API Studio"]) {
    await search.fill(term);
    assert.equal(await b("API testing").count(), 1, term);
  }
  await search.press("ArrowDown");
  await b("API testing").and(page.locator(":focus")).waitFor();
  await capture("command");
  await page.keyboard.press("Enter");
  await b("Choose project").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("view"), "api");
  assert.equal(await b("Generate ZIP").count(), 1);
  await page.goBack();
  assert.equal(await page.getByLabel("Search schema", { exact: true }).inputValue(), "product.price");
  await page.keyboard.press("Meta+k");
  await search.fill("Swagger");
  assert.equal(await page.getByRole("button", { name: /documentation/i }).count(), 1);
  await page.keyboard.press("Escape");
  assert.equal(new URL(page.url()).searchParams.get("view"), "schema");
  assert.deepEqual(actions, []);
});

for (const runtime of process.env.KIMEPOP_GUI_TEST_GO ? ["node", "go"] : ["node"]) {
  test(
    runtime + " schema follows saved routes and grants, preserves the field and protects IAM",
    async (t) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-inspector-api-"));
      const env = process.env;
      process.env = { ...env, API_PREFIX: "/sandbox/v2", KIMEPOP_GUI_HOME: path.join(dir, "state") };
      t.after(() => {
        process.env = env;
        fs.rmSync(dir, { recursive: true, force: true });
      });
      const root = path.join(dir, "catalog");
      const cli =
        runtime === "go"
          ? [process.env.KIMEPOP_GUI_TEST_GO]
          : [process.execPath, require.resolve("../../bin/cli")];
      const run = (cwd, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe" });
      run(dir, "new", "catalog", "--db", "sqlite");
      run(root, "m", "product", "-f", "name:string!,price:number!");
      run(root, "m", "supplier", "-f", "name:string!");
      run(root, "add-iam");
      const { page, b, open, dialog, capture, describe, actions } = await inspect(t, { root, runtime });
      const { revision, routes } = await describe();
      const saved = routes.filter((r) => r.module === "product" && !r.synthetic);
      const id = "GET /sandbox/v2/products";
      assert.ok(saved.find((r) => r.id === id));
      await b("Edit product.price").click();
      await b("Advanced settings").press("Enter");
      await page.getByRole("dialog").getByText("Indexed", { exact: true }).click();
      await b("Apply settings").click();
      await b("Done").click();
      await open("product.price");
      const target = b("Open in API testing · " + id);
      await target.waitFor();
      assert.equal(await dialog.getByRole("button", { name: /^Open in API testing/ }).count(), saved.length);
      assert.ok((await dialog.innerText()).includes(revision.slice(0, 12)));
      assert.doesNotMatch(await dialog.innerText(), /suppliers|\/users\b/);
      for (const route of saved) {
        const row = dialog.getByRole("listitem").filter({ has: b("Open in API testing · " + route.id) });
        assert.ok((await row.innerText()).includes(route.id));
        if (route.permission) assert.ok((await row.innerText()).includes(route.permission));
      }
      await capture("saved");
      await target.press("Enter");
      await b("Endpoint · " + id).waitFor();
      assert.equal(new URL(page.url()).searchParams.get("endpoint"), id);
      assert.equal(new URL(page.url()).searchParams.get("module"), "product");
      assert.equal(await page.getByLabel("Query parameters", { exact: true }).inputValue(), "");
      await page.goBack();
      await target.and(page.locator(":focus")).waitFor();
      assert.equal(await page.getByLabel("Search schema", { exact: true }).inputValue(), "product.price");
      const scopeState = await page.evaluate(() => history.state.inspection);
      assert.equal(scopeState, undefined, "The return checkpoint is consumed after Back");
      assert.equal(await dialog.locator(".si-identity strong").innerText(), "product.price");
      await dialog.getByText("Pending edit", { exact: true }).waitFor();
      await b("Changes").press("Enter");
      await dialog.getByText("Changed product.price · Indexed", { exact: true }).waitFor();
      await capture("history");
      const framed = (selector) =>
        dialog.locator(selector).evaluate((node) => getComputedStyle(node).borderTopWidth);
      assert.equal(await framed(".si-list > :first-child"), "0px", "No extra frame around revision details");
      await page.keyboard.press("Escape");
      await b("Inspect selection").and(page.locator(":focus")).waitFor();
      await b("Undo").click();
      await open("product.price");
      await b("Changes").press("Enter");
      await dialog.getByText("No recent edits to product.price.", { exact: true }).waitFor();
      await page.keyboard.press("Escape");
      const count = actions.length;
      await open("users");
      await dialog.getByText(/Managed by IAM/).waitFor();
      assert.equal(await dialog.getByRole("button", { name: /^Open in API testing/ }).count(), 0);
      assert.equal(await b("Edit settings").count(), 0);
      assert.equal(actions.length, count, "No generic endpoint discovery for managed IAM modules");
      await page.keyboard.press("Escape");
      await b("Add field to product").click();
      await page.locator(".schema-inline").getByLabel("Field name", { exact: true }).fill("taxAmount");
      await b("Done").click();
      await open("product.taxAmount");
      await dialog.getByText(/selection has no saved source/).waitFor();
      assert.equal(await dialog.getByRole("button", { name: /^Open in API testing/ }).count(), 0);
      assert.equal(actions.length, count);
      await page.keyboard.press("Escape");
      await b("Undo").click();
      await open("product.price");
      await target.waitFor();
      const file = path.join(root, runtime === "go" ? "docs/API.md" : "src/modules/product/docs/API.md");
      const original = fs.readFileSync(file);
      fs.appendFileSync(file, "\nSynthetic external edit\n");
      assert.notEqual((await describe()).revision, revision);
      await target.click();
      await dialog
        .getByRole("alert")
        .filter({ hasText: /source changed/i })
        .waitFor();
      assert.equal(new URL(page.url()).searchParams.get("view"), "schema");
      fs.writeFileSync(file, original);
      await b("Reload endpoints").click();
      await target.waitFor();
      assert.equal((await describe()).revision, revision);
      assert.equal(await framed(".si-endpoints"), "0px", "No extra frame around the endpoint list");
      for (const [width, height, scale, forced] of [
        [1440, 900, 100, "none"],
        [768, 900, 100, "active"],
        [320, 740, 100, "none"],
        [320, 740, 200, "none"],
      ]) {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ forcedColors: forced });
        await page.evaluate((s) => {
          document.documentElement.style.fontSize = s + "%";
        }, scale);
        await target.scrollIntoViewIfNeeded();
        const layout = await dialog.evaluate((d) => ({
          font: parseFloat(getComputedStyle(document.documentElement).fontSize),
          separated:
            getComputedStyle(d.querySelector(".si-endpoints ul")).backgroundColor !==
            getComputedStyle(d.querySelector(".si-endpoints li")).backgroundColor,
          fits: [
            document.documentElement,
            d,
            d.querySelector(".body"),
            ...d.querySelectorAll(".si-endpoints, .si-endpoints *"),
          ]
            .filter((el) => el.clientWidth > 0)
            .every((el) => el.scrollWidth <= el.clientWidth + 2),
          aligned: [...d.querySelectorAll(".si-endpoints li")].every((row) => {
            const [info, control] = Array.from(row.children, (el) => el.getBoundingClientRect());
            return info.bottom < control.top
              ? Math.abs(info.width - control.width) <= 1
              : Math.abs(info.top + info.bottom - control.top - control.bottom) <= 2;
          }),
        }));
        assert.deepEqual(
          layout,
          { font: (16 * scale) / 100, separated: true, fits: true, aligned: true },
          width + " at " + scale + "%",
        );
        await capture("saved-" + width + "-" + scale);
      }
      const picker = b("Inspect · Indexes and API");
      await picker.press("Enter");
      await page.keyboard.press("Escape");
      await picker.and(page.locator(":focus")).waitFor();
      await picker.click();
      await page.getByRole("option", { name: "Changes", exact: true }).click();
      await dialog.getByText("No recent edits to product.price.", { exact: true }).waitFor();
      assert.ok(!actions.includes("call"));
    },
  );
}
