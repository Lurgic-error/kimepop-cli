const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const fixture = require("./fixture-account.cjs");
const { project, open, isolate } = require("./fixture-admin-actions.cjs");

const limits = { timeout: 240000 };
const region = (page, name) => page.getByRole("region", { name, exact: true });
const dialog = (page, name) => page.getByRole("dialog", { name, exact: true });
const panel = (page, name) =>
  page
    .locator("section")
    .filter({
      has: page.getByRole("heading", { name, exact: true }),
    })
    .last();
const view = (page, name) => page.waitForURL((url) => url.searchParams.get("view") === name);
const button = (page, name) => page.getByRole("button", { name, exact: true });
async function direct(page, view, params = {}) {
  const url = new URL(page.url());
  url.search = new URLSearchParams({ view, ...params }).toString();
  await page.goto(url.href).catch(() => {
    throw Error("Could not open " + view);
  });
}

for (const runtime of ["go", "node"]) {
  test(
    runtime + " retries only failed account reads, then returns from an invalid collection",
    limits,
    async (t) => {
      if (process.env.KP_TEST_GO_MFA_DRIVER) throw Error("Use only isolated SQLite fixtures.");
      const env = process.env;
      const previous = env.KP_ACCOUNT_SQL;
      env.KP_ACCOUNT_SQL = "sqlite";
      t.after(() => {
        if (previous === undefined) delete env.KP_ACCOUNT_SQL;
        else env.KP_ACCOUNT_SQL = previous;
      });
      await fixture(t, runtime === "node", async ({ page, click, email, errors, post }) => {
        await page.locator(".adm-main table").filter({ hasText: email }).waitFor();
        await page.setViewportSize({ width: 768, height: 900 });
        await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
        const sent = [],
          reads = [];
        const retry = new Set(["me", "login-history"]);
        await page.route("**/admin", async (route) => {
          const { action, route: endpoint } = route.request().postDataJSON();
          sent.push(action);
          if (endpoint) reads.push(endpoint);
          if (retry.delete(action)) return route.abort();
          return route.continue();
        });
        await button(page, "My account").press("Enter");
        const my = dialog(page, "My account");
        await button(my, "Retry").press("Space");
        await my.getByText(email, { exact: true }).waitFor();
        assert.equal(await button(my, "Retry").count(), 0);
        await button(my, "Manage sessions").click();
        const manage = dialog(page, "Manage sessions");
        await button(manage, "Retry").press("Enter");
        await region(manage, "Sign-in history").locator("tbody tr").first().waitFor();
        await region(manage, "Recognized devices").waitFor();
        assert.equal(await button(manage, "Retry").count(), 0);
        assert.equal(await button(manage, "End session").count(), 1);
        assert.deepEqual(
          sent.filter((name) => ["me", "login-history", "sessions", "devices"].includes(name)),
          ["me", "me", "sessions", "login-history", "sessions", "login-history", "devices"],
        );
        assert.ok(!sent.some((name) => ["logout", "end-session", "logout-all", "refresh"].includes(name)));
        await page.keyboard.press("Escape");
        await manage.waitFor({ state: "hidden" });
        assert.equal((await post("admin", "describe")).authenticated, true);
        // A valid system module is not a data collection. This link may not
        // silently open a different module or expose IAM records.
        reads.length = 0;
        await direct(page, "records", { module: "users" });
        const missing = panel(page, "Unknown module");
        await button(missing, "All records").waitFor();
        assert.equal(await page.locator(".adm-main table").count(), 0);
        assert.deepEqual(reads, []);
        await button(missing, "All records").click();
        await page.waitForURL(
          (url) => url.searchParams.get("view") === "records" && !url.searchParams.has("module"),
        );
        if (runtime === "node") {
          // This issuer was generated alongside an empty ticket collection.
          await region(page, "Records").waitFor();
          assert.deepEqual(reads, ["GET /api/v1/tickets"]);
        } else {
          // The standalone issuer has only system modules.
          await button(panel(page, "No data modules"), "Schema").click();
          await view(page, "schema");
          assert.deepEqual(reads, []);
        }
        assert.equal((await post("admin", "describe")).authenticated, true);
        assert.deepEqual(errors, []);
      });
    },
  );
}

test("both development-mode IAM warnings lead to the active project's environment", limits, async (t) => {
  const { root, run } = project(t, "go", { AUTH_MODE: "dev" });
  run("add-iam");
  const { page, route, back, post } = await open(t, root);
  await route("users");
  const recap = await post("admin", "describe");
  assert.ok(recap.iam && recap.dev && !recap.seedReady);
  const level = (name) => button(panel(page, name), "Environment");
  await page.setViewportSize({ width: 320, height: 700 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  for (const permission of ["Account setup", "JWT required"]) {
    await level(permission).waitFor();
    assert.equal(await button(page, "Set up administrator").count(), 0);
    await level(permission).scrollIntoViewIfNeeded();
    const fit = await level(permission).evaluate((el) => {
      const { left, right, width } = el.getBoundingClientRect();
      const main = document.querySelector("#editor");
      return (
        left >= 0 &&
        right <= innerWidth &&
        width > 0 &&
        main.scrollWidth <= main.clientWidth + 1 &&
        el.scrollWidth <= el.clientWidth + 1
      );
    });
    assert.ok(fit, permission + " action must fit in the editor at 320 CSS px with 200% type");
    await level(permission).press("Enter");
    await view(page, "environment");
    await button(page, "Review settings").first().waitFor();
    await back("users");
  }
  assert.equal((await post("admin", "describe")).seedReady, false);
});

test(
  "API testing follows generated routes, recovers a missing endpoint, and opens file storage",
  limits,
  async (t) => {
    const { root, run } = project(t, "node");
    run("m", "product", "-f", "name:string!,source:file");
    const { page, main, route, back, post } = await open(t, root);
    const description = await post("admin", "describe");
    const product = description.modules.find((m) => m.name === "product");
    assert.ok(product.attachmentReader && !description.authenticated && !description.iam);
    const endpoint = description.routes.find(
      (r) => r.module === "product" && r.method === "PATCH" && r.path.endsWith("/archive"),
    );
    assert.ok(endpoint);
    const seen = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/admin")) seen.push(r.postDataJSON()?.action);
    });
    await route("users");
    const recheck = button(panel(page, "Standalone IAM"), "Check again");
    await recheck.waitFor();
    const count = () => seen.filter((key) => key === "describe").length;
    const before = count();
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().endsWith("/admin") && r.request().postDataJSON()?.action === "describe",
      ),
      recheck.press("Enter"),
    ]);
    assert.equal(response.status(), 200);
    await recheck.waitFor();
    assert.equal(count(), before + 1);
    await route("docs");
    await button(main, "API testing").press("Enter");
    await view(page, "api");
    await main.getByRole("button", { name: /^Endpoint · GET .*products/ }).waitFor();
    await direct(page, "api", { endpoint: "GET /api/v1/not-declared" });
    await main.getByText(/This endpoint is unavailable/).waitFor();
    assert.equal(await main.getByRole("button", { name: /^Endpoint · / }).count(), 0);
    await button(main, "Documentation").click();
    await view(page, "docs");
    await region(page, "Generated routes").waitFor();
    await direct(page, "api", { endpoint: endpoint.id, module: "product" });
    await button(main, "Open File storage").press("Enter");
    await view(page, "files");
    await page.locator("#heading").filter({ hasText: "File storage" }).waitFor();
    await back("api");
    assert.equal(new URL(page.url()).searchParams.get("endpoint"), endpoint.id);
    await button(main, "Open File storage").waitFor();
    assert.ok(!seen.includes("call"), "Navigation must not submit any endpoint");
  },
);

test(
  "workspace access opens the owning IAM service, while a detached member keeps its own scope",
  limits,
  async (t) => {
    isolate(t);
    const ws = await require("../workspace-fixture.cjs")(t, "node", "standalone");
    const member = path.join(ws.root, "services", "vendors");
    const { page, route, post } = await open(t, member);
    const account = panel(page, "Account management");
    await route("users");
    await button(account, "Service architecture").waitFor();
    const source = await post("admin", "describe");
    assert.equal(source.membership.owner, "identity");
    assert.equal(await button(account, "View IAM service").count(), 0);
    await button(account, "Service architecture").click();
    await view(page, "services");
    await page
      .locator("#editor")
      .getByText(/Open the workspace folder/)
      .first()
      .waitFor();
    await button(page.locator("#editor"), "Sign-in settings").press("Enter");
    await view(page, "environment");
    await button(page, "Review settings").waitFor();
    assert.equal((await post("admin", "describe")).membership.owner, "identity");
    await page.goto(ws.origin + "/?view=workspace#project=" + (await ws.pick())).catch(() => {
      throw Error("Could not open fixture workspace");
    });
    await button(page, "Open vendors").click();
    await button(page, "Review changes").waitFor();
    await route("users");
    await button(account, "View IAM service").press("Enter");
    await view(page, "workspace");
    assert.equal(new URL(page.url()).searchParams.get("member"), "identity");
    await button(page, "Open identity").click();
    await button(page, "Review changes").waitFor();
    assert.equal((await post("admin", "describe")).iam, true);
  },
);

test("only the accepted IAM review upgrades the previous session archive action", limits, async (t) => {
  const { root, run } = project(t, "node", { KIMEPOP_ACCOUNT_POLICY: "{}" });
  run("add-iam");
  const name = "src/modules/sessions/use-cases/archiveSession.js";
  const target = path.join(root, name);
  const current = fs.readFileSync(target, "utf8");
  const previous = require("../../generators/useCases").generateUseCase(
    {
      naming: {
        singular: "Session",
        plural: "Sessions",
        camelSingular: "session",
        camelPlural: "sessions",
        idField: "sessionId",
      },
    },
    "archive",
  ).source;
  assert.notEqual(previous, current);
  fs.writeFileSync(target, previous);
  fs.writeFileSync(path.join(root, "README.md"), "Owned by the local author.");
  const { page, route, button, post, click } = await open(t, root);
  await route("users");
  await button("Review IAM upgrade").press("Enter");
  const apply = button("Apply changes");
  await apply.waitFor({ timeout: 60000 });
  const preview = page.getByRole("dialog").last();
  assert.ok((await preview.innerText()).includes(name));
  assert.equal(fs.readFileSync(target, "utf8"), previous);
  await apply.click();
  await click("Done");
  assert.equal(fs.readFileSync(target, "utf8"), current);
  assert.equal(fs.readFileSync(path.join(root, "README.md"), "utf8"), "Owned by the local author.");
  assert.equal((await post("admin", "describe")).nodeAccountUpgrade, false);
  await page.reload();
  await button("Set up administrator").waitFor();
  assert.equal(await button("Review IAM upgrade").count(), 0);
});
