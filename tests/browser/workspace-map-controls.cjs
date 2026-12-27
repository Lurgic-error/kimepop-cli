// Synthetic, generated SQLite services. Only source reviews explicitly confirmed
// in a test may be written, and the chosen workspace is disposed afterwards.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const setup = require("../workspace-fixture.cjs");
const gui = require("../../gui/server");

async function launch(t, runtime = "node", iam) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kp-map-services-"));
  const previous = process.env.KIMEPOP_GUI_HOME;
  process.env.KIMEPOP_GUI_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.KIMEPOP_GUI_HOME;
    else process.env.KIMEPOP_GUI_HOME = previous;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const app = await setup(t, runtime, iam);
  const session = await app.pick();
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1440, height: 920 },
    colorScheme: runtime === "node" ? "dark" : "light",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(14000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  t.after(() => assert.deepEqual(errors, []));
  const calls = [];
  page.on("request", (req) => {
    const { pathname } = new URL(req.url());
    if (req.method() === "POST") calls.push(pathname);
  });
  const address = app.origin + "/?view=workspace#project=" + session;
  const editor = page.locator("#editor");
  const dialog = page.locator("dialog[open]").last();
  const buttons = (name, root = page) => root.getByRole("button", { name, exact: typeof name === "string" });
  const b = (name, root = page) => buttons(name, root).first();
  const title = (name) => editor.getByRole("heading", { name, level: 1, exact: true });
  const search = page.getByLabel("Find services", { exact: true });
  const pick = async (label, value) => {
    await b(new RegExp("^" + label + " ·"), editor).press("Enter");
    await page.getByRole("option", { name: value, exact: true }).press("Enter");
  };
  const shot = async (name) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-" + name + ".png") });
  };
  const manifest = () => fs.readFileSync(path.join(app.root, "services.json"));
  const mapFile = path.join(app.root, "project.kimepop.json");
  const params = () => new URL(page.url()).searchParams;
  await page.goto(address);
  await title("Service workspace").waitFor();
  return {
    app,
    page,
    b,
    buttons,
    title,
    search,
    editor,
    dialog,
    pick,
    shot,
    calls,
    manifest,
    mapFile,
    params,
  };
}

test(
  "direct member links return to their own workspace despite another parent in history",
  {
    timeout: 120000,
  },
  async (t) => {
    const { app, page, b, title, editor, dialog, shot, manifest } = await launch(t);
    const before = manifest();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-map-peer-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const peer = path.join(dir, "catalog");
    fs.cpSync(app.root, peer, { recursive: true });
    let folder;
    const server = await gui({ port: 0, chooseFolder: async () => folder });
    t.after(() => server.close());
    const origin = "http://127.0.0.1:" + server.address().port;
    const choose = async (root) => {
      folder = root;
      const res = await fetch(origin + "/choose", {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(res.status, 200);
      return (await res.json()).session;
    };
    const parent = await choose(app.root);
    const other = await choose(peer);
    assert.ok(parent !== other);
    const at = async (id) => {
      await page.goto(origin + "/?view=workspace#project=" + id);
      await title("Service workspace").waitFor();
    };
    const current = () => new URL(page.url());
    const matches = (id) => current().hash === "#project=" + id;
    await at(parent);
    await b("Open vendors").click();
    await page.waitForURL((u) => u.searchParams.get("view") === "overview");
    await b("All services").waitFor();
    const member = current();
    await at(other);
    await b("Open vendors").click();
    await page.waitForURL((u) => u.searchParams.get("view") === "overview");
    assert.ok(current().hash !== member.hash, "two similarly named services have independent scopes");
    await b("All services").click();
    await title("Service workspace").waitFor();
    assert.ok(matches(other));
    member.search = "?view=architecture";
    await page.goto(member.href);
    await editor.getByText(/Open the workspace root to edit contracts/).waitFor();
    await b("Project catalogue").press("Enter");
    await b("Inspect vendors").waitFor();
    await b("All services").click();
    await title("Service workspace").waitFor();
    assert.ok(matches(parent), "All services must use this member's own workspace");
    await page.goBack();
    await b("Inspect vendors").waitFor();
    assert.ok(current().hash === member.hash);
    await page.reload();
    await b("Inspect vendors").waitFor();
    await shot("catalogue-restored");
    // A copied route for another project is still rejected after restoration.
    const unowned = current();
    unowned.searchParams.set("projectId", require("node:crypto").randomUUID());
    await page.goto(unowned.href);
    await editor.getByText("Selection unavailable", { exact: true }).waitFor();
    assert.equal(await b("Inspect vendors").count(), 0);
    member.search = "?view=create-module";
    await page.goto(member.href);
    const name = editor.getByLabel("Module name", { exact: true });
    await name.fill("privateDraft");
    await b("All services").press("Enter");
    await b("Keep editing", dialog).click();
    assert.equal(await name.inputValue(), "privateDraft");
    assert.ok(current().hash === member.hash);
    await shot("return-guard");
    await b("All services").press("Enter");
    await b("Discard changes", dialog).click();
    await title("Service workspace").waitFor();
    assert.ok(matches(parent));
    await page.goto(member.href);
    await name.fill("mapDraft");
    const mapAllowed = page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/service" && r.request().postDataJSON()?.action === "directory",
    );
    await b("Architecture", page.locator("#rail")).click();
    assert.equal((await mapAllowed).status(), 200);
    await b("Keep editing", dialog).press("Enter");
    assert.equal(await name.inputValue(), "mapDraft");
    assert.ok(current().hash === member.hash);
    await b("Architecture", page.locator("#rail")).press("Enter");
    await b("Discard changes", dialog).press("Enter");
    await title("Architecture").waitFor();
    assert.ok(matches(parent));
    assert.equal(current().searchParams.get("map"), "architecture");
    await b("Project catalogue").waitFor();
    await shot("member-parent-map");
    // Simulate an obsolete same-tab bookmark after a same-named service in
    // another workspace was opened. The real host must reject the mismatch.
    await page.evaluate(
      ({ id, other }) => {
        sessionStorage.setItem("kimepop.workspace-entry." + id, other);
      },
      { id: member.hash.slice("#project=".length), other },
    );
    await page.goto(member.href);
    await name.fill("staleDraft");
    const checked = page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/service" && r.request().postDataJSON()?.action === "directory",
    );
    await b("All services").click();
    assert.equal((await checked).ok(), false);
    await page.locator("#notice").filter({ hasText: "Could not verify this service" }).waitFor();
    assert.equal(await name.inputValue(), "staleDraft");
    assert.equal(await dialog.count(), 0, "no offer to discard for an unverifiable target");
    assert.ok(current().hash === member.hash);
    await shot("unverified-workspace");
    // The map is another exit to the parent. Verify membership there too,
    // before showing a discard prompt or opening somebody else's map.
    const mapCheck = page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/service" && r.request().postDataJSON()?.action === "directory",
    );
    await b("Architecture", page.locator("#rail")).press("Enter");
    assert.equal((await mapCheck).ok(), false);
    await page.locator("#notice").filter({ hasText: "Could not verify this service" }).waitFor();
    assert.equal(await dialog.count(), 0, "An invalid map owner cannot trigger a discard prompt");
    assert.equal(await name.inputValue(), "staleDraft");
    assert.ok(current().hash === member.hash);
    assert.deepEqual(manifest(), before);
    assert.deepEqual(fs.readFileSync(path.join(peer, "services.json")), before);
  },
);

test(
  "workspace shortcuts keep owner and filter scope across setup, source history and the member map",
  {
    timeout: 125000,
  },
  async (t) => {
    const { page, b, title, search, editor, dialog, shot, manifest, mapFile, params } = await launch(t);
    const initial = manifest();
    await b("Workspace guide").press("Enter");
    await dialog.getByText(/Open a service to manage/).waitFor();
    await page.keyboard.press("Escape");
    await b("Find service").click();
    assert.ok(await search.evaluate((el) => el === document.activeElement));
    await search.fill("missing-service");
    await editor.getByText("No services match this search.", { exact: true }).waitFor();
    await b("Clear search", editor).click();
    assert.equal(await search.inputValue(), "");
    await search.fill("supplier");
    await b("Source history", editor).click();
    await page.getByRole("dialog", { name: "Source history" }).waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await search.inputValue(), "supplier");
    await b("Set up vendors").press("Enter");
    await title("Set up vendors").waitFor();
    await b("Service architecture", editor).press("Enter");
    await page.waitForURL((url) => url.searchParams.get("view") === "services");
    // The sidebar Architecture command opens the parent workspace. A direct
    // member URL must keep its narrower scope instead of inheriting that grant.
    const memberMap = new URL(page.url());
    memberMap.search = "?view=architecture";
    await b("All services").click();
    await title("Set up vendors").waitFor();
    await b("Back to services", editor).click();
    await title("Service workspace").waitFor();
    assert.equal(await search.inputValue(), "supplier");
    await b("Operations").click();
    await title("Workspace operations").waitFor();
    await b("Back to services", editor).click();
    await title("Service workspace").waitFor();
    assert.equal(await search.inputValue(), "supplier");
    await b("Project builder").press("Enter");
    await page.waitForURL((url) => !url.hash && !url.searchParams.has("task"));
    assert.notEqual(params().get("view"), "workspace");
    await page.goto(memberMap.href);
    await b("Project catalogue").waitFor();
    await editor.getByText(/Open the workspace root to edit contracts/).waitFor();
    assert.equal(await b("Connect services", editor).count(), 0);
    await b("Project catalogue").click();
    await b("Inspect vendors").click();
    await b("Inspect vendors / supplier", dialog).waitFor();
    assert.equal(await b("Archive module supplier", dialog).count(), 0);
    assert.equal(await b("Edit setup", dialog).count(), 0);
    await shot("member-catalogue");
    await page.keyboard.press("Escape");
    assert.deepEqual(manifest(), initial);
    assert.equal(fs.existsSync(mapFile), false);
  },
);

test(
  "a source map failure returns to its directory and a changed map gates the service wizard",
  {
    timeout: 125000,
  },
  async (t) => {
    const { app, page, b, title, editor, dialog, shot, manifest, mapFile, calls } = await launch(t);
    const before = manifest();
    const refuse = () =>
      page.route(
        app.origin + "/architecture",
        (route) =>
          route.fulfill({
            status: 409,
            contentType: "text/plain",
            body: "Review the newer workspace revision.",
          }),
        { times: 1 },
      );
    await refuse();
    await b("Architecture").click();
    await editor.getByText("Architecture unavailable", { exact: true }).waitFor();
    await b("Back to services", editor).press("Enter");
    await title("Service workspace").waitFor();
    await refuse();
    await b("Architecture").press("Enter");
    await editor.getByText("Architecture unavailable", { exact: true }).waitFor();
    await b("Refresh workspace", editor).click();
    await b("Project details").waitFor();
    await b("All services", editor).click();
    await title("Service workspace").waitFor();
    await b("Architecture").click();
    await b("Project details").click();
    await dialog.getByLabel("Project name", { exact: true }).fill("Local catalogue");
    await b("Save details", dialog).press("Enter");
    await b("Create service", editor).click();
    await page.getByRole("dialog", { name: "Review architecture first" }).waitFor();
    await b("Cancel", dialog).click();
    await b("Create service", editor).click();
    await b("Review architecture", dialog).press("Enter");
    await dialog.locator(".files li").filter({ hasText: "project.kimepop.json" }).waitFor();
    await shot("architecture-gate");
    await b("Cancel", dialog).click();
    await page.reload();
    await page.locator(".graph-title").getByText("Local catalogue", { exact: true }).waitFor();
    assert.equal(calls.filter((route) => route === "/review").length, 1);
    assert.equal(calls.filter((route) => route === "/apply").length, 0);
    assert.equal(fs.existsSync(mapFile), false);
    assert.deepEqual(manifest(), before);
  },
);

test(
  "unavailable workspace links and stale service drafts return safely without applying anything",
  {
    timeout: 95000,
  },
  async (t) => {
    const { app, page, b, title, editor, dialog, shot, manifest, calls } = await launch(t);
    const invalid = new URL(page.url());
    invalid.searchParams.set("member", "vendors");
    invalid.searchParams.append("member", "catalog");
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto(invalid.href);
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await title("Workspace selection unavailable").waitFor();
    assert.equal(await b("Guided setup").count(), 0);
    await shot("conflicting-owners");
    await b("Back to services", editor).press("Enter");
    await title("Service workspace").waitFor();
    assert.equal(new URL(page.url()).searchParams.has("member"), false);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.setViewportSize({ width: 768, height: 880 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
    await b("Create service", editor).click();
    await editor.getByLabel("Service name", { exact: true }).fill("sales");
    await editor.getByLabel("First module", { exact: true }).fill("orders");
    await b("Continue", editor).press("Enter");
    await editor.getByLabel("Local port", { exact: true }).fill("3711");
    fs.appendFileSync(path.join(app.root, "services.json"), "\n");
    const before = manifest();
    await page.reload();
    await editor.getByText("Check your draft", { exact: true }).waitFor();
    await editor.getByText(/sales.*orders/).waitFor();
    await b("Cancel", editor).press("Enter");
    await b("Keep editing", dialog).press("Enter");
    await editor.getByText(/sales.*orders/).waitFor();
    await shot("stale-service");
    await b("Cancel", editor).click();
    await b("Discard changes", dialog).press("Enter");
    await title("Service workspace").waitFor();
    assert.deepEqual(manifest(), before);
    assert.equal(calls.filter((r) => ["/review", "/apply"].includes(r)).length, 0);
    assert.equal(fs.existsSync(path.join(app.root, "services", "sales")), false);
  },
);

test(
  "hiding a lost architecture response preserves the same receipt and the saved map",
  {
    timeout: 100000,
  },
  async (t) => {
    const { app, page, b, title, editor, dialog, shot, manifest, mapFile, calls } = await launch(t);
    const before = manifest();
    await b("Architecture").click();
    await b("Project details").click();
    await dialog.getByLabel("Project name", { exact: true }).fill("Supply operations");
    await b("Save details", dialog).press("Enter");
    await b("Review architecture", editor).click();
    await dialog.locator(".files li").filter({ hasText: "project.kimepop.json" }).waitFor();
    assert.equal(fs.existsSync(mapFile), false);
    let sent, saved;
    await page.route(
      app.origin + "/apply",
      async (route) => {
        sent = route.request().postDataJSON().id;
        const result = await route.fetch();
        saved = (await result.json()).state;
        await route.abort("failed");
      },
      { times: 1 },
    );
    await b("Save architecture", dialog).press("Enter");
    await b("Check status", dialog).waitFor();
    assert.equal(saved, "saved");
    assert.ok(sent);
    const confirmed = fs.readFileSync(mapFile);
    assert.equal(JSON.parse(confirmed).project.name, "Supply operations");
    await page.setViewportSize({ width: 768, height: 880 });
    await b("Hide", dialog).press("Enter");
    await title("Workspace change").waitFor();
    const lookup = b("Check status", editor);
    await lookup.waitFor();
    assert.equal(await lookup.evaluate((el) => el === document.activeElement), true);
    await shot("pending-receipt");
    const checking = page.waitForRequest(app.origin + "/apply/status");
    await lookup.press("Enter");
    const status = await checking;
    assert.ok(status.postDataJSON().id === sent, "the host must look up the original review");
    await b("Done", dialog).press("Enter");
    await page.reload();
    await page.locator(".graph-title").getByText("Supply operations", { exact: true }).waitFor();
    assert.deepEqual(fs.readFileSync(mapFile), confirmed);
    assert.deepEqual(manifest(), before);
    assert.equal(calls.filter((r) => r === "/apply").length, 1);
    assert.equal(calls.filter((r) => r === "/apply/status").length, 1);
  },
);

test(
  "an embedded IAM preview names the owner and leaves permissions and files unchanged after discard",
  {
    timeout: 140000,
  },
  async (t) => {
    const { page, b, title, editor, dialog, pick, manifest, calls, shot } = await launch(t);
    const before = manifest();
    await b("Identity & access").press("Enter");
    await title("Set up IAM").waitFor();
    await b("Standalone", editor).click();
    await b("Embedded", editor).click();
    assert.equal(await b("Embedded", editor).getAttribute("aria-pressed"), "true");
    await b("Continue", editor).click();
    await pick("Service", "vendors");
    await b("Review IAM", editor).click();
    const review = editor.locator(".workspace-review");
    await review.waitFor({ timeout: 45000 });
    assert.match(await review.innerText(), /vendors/);
    const permissions = review.locator("summary").filter({ hasText: "added permission names" });
    await permissions.press("Enter");
    // The new issuer already owns supplier. Only the other service's consumer
    // permissions are being added to this registry.
    const added = await permissions.locator("..").getByRole("listitem").allTextContents();
    assert.ok(added.includes("product:read"));
    assert.ok(added.every((name) => name.startsWith("product:")));
    const files = review.locator("summary").filter({ hasText: "Reviewed files" });
    await files.click();
    assert.ok((await files.locator("..").innerText()).includes("services/vendors/"));
    await shot("iam-preview");
    await b("Back to settings", review).press("Enter");
    await b("Cancel", editor).click();
    await b("Keep editing", dialog).click();
    await b("Service · vendors", editor).waitFor();
    await b("Cancel", editor).click();
    await b("Discard changes", dialog).press("Enter");
    await title("Service workspace").waitFor();
    assert.deepEqual(manifest(), before);
    assert.equal(calls.filter((route) => route === "/apply").length, 0);
  },
);

test(
  "standalone IAM returns to its selected service and opens only the identity owner",
  {
    timeout: 145000,
    skip: !process.env.KIMEPOP_GUI_TEST_GO,
  },
  async (t) => {
    const { page, b, title, editor, manifest, params, search } = await launch(t, "go", "standalone");
    const before = manifest();
    await search.fill("supplier");
    await b("Identity & access").click();
    await title("Set up identity").waitFor();
    await b("Local sign-in", editor).click();
    await title("Local sign-in").waitFor();
    await b("Set up identity", editor).waitFor();
    await b("Back to identity", editor).click();
    await title("Set up identity").waitFor();
    await b("Back to services", editor).click();
    await title("Service workspace").waitFor();
    assert.equal(await search.inputValue(), "supplier");
    await b("Open IAM", editor).click();
    await page.waitForURL((url) => url.searchParams.get("view") === "overview");
    await editor.getByText("identity", { exact: true }).first().waitFor();
    assert.equal(params().get("view"), "overview");
    assert.deepEqual(manifest(), before);
  },
);
