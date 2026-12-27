const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID, randomBytes } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const jwt = require("jsonwebtoken");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");
async function fixture(t, runtime, { fileWrite = false } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-api-studio-")));
  const root = path.join(dir, "inventory");
  const go = runtime === "go";
  const before = process.env;
  process.env = Object.fromEntries(
    Object.entries(before).filter(([key]) =>
      /^(HOME|PATH|USER|TMPDIR|GOMAXPROCS|GOCACHE|GOMODCACHE|GOPROXY|NODE_PATH|KIMEPOP_GO|KP_EVIDENCE|PLAYWRIGHT_BROWSERS_PATH)$/.test(
        key,
      ),
    ),
  );
  const signing = randomBytes(36).toString("hex");
  Object.assign(process.env, {
    KIMEPOP_GUI_HOME: path.join(dir, "private"),
    AUTH_MODE: "jwt",
    JWT_SECRET: signing,
    APP_ENV: "test",
    NODE_ENV: "test",
    DB_DRIVER: "sqlite",
    DATABASE_URL: path.join(dir, "local.db"),
    LOG_LEVEL: "silent",
  });
  let server,
    browser,
    started = false;
  t.after(async () => {
    try {
      await browser?.close();
      if (started) await manage("stop");
    } finally {
      if (server) {
        server.close();
        await once(server, "close");
      }
      process.env = before;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  const cli = go
    ? [process.env.KIMEPOP_GO || "kimepop-go"]
    : [process.execPath, require.resolve("../../bin/cli")];
  const run = (cwd, ...args) =>
    execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe", timeout: 120000 });
  run(dir, "new", "inventory", "--db", "sqlite");
  const fields = runtime === "node-inline" ? "name:string!,count:integer" : "name:string!,count:integer,source:file" + (fileWrite && !go ? ",receipt:document,photo:image" : "");
  run(root, "m", "product", "-f", fields, ...(go || runtime === "node-inline" ? ["--files"] : []));
  run(root, "m", "supplier", "-f", "name:string!");
  run(root, "migrate", "create", "base");
  run(root, "migrate", "apply");
  let session;
  const capture = t.mock.method(console, "log", (message) => {
    const match = String(message).match(/#project=([a-f0-9-]+)/);
    if (match) session = match[1];
  });
  server = await gui({ port: 0, project: root });
  capture.mock.restore();
  assert.ok(session);
  const origin = "http://127.0.0.1:" + server.address().port;
  const call = async (route, payload = {}) => {
    const response = await fetch(origin + "/" + route, {
      method: "POST",
      headers: { origin, "content-type": "application/json", "x-kimepop-session": session },
      body: JSON.stringify(payload),
    });
    assert.equal(response.status, 200, route + " " + (payload.operation || payload.action || ""));
    return response.json();
  };
  const { revision } = await call("project");
  const operations = (action, args = {}) => call("operations", { revision, action, ...args });
  async function manage(action) {
    const id = randomUUID();
    await operations(action, { id, confirmed: true });
    for (let i = 0; i < 1200; i++) {
      const state = await operations("status");
      const job = state.runs.find((r) => r.id === id);
      if (job?.finished) {
        assert.equal(job.status, "Passed", action);
        return state.server.origin;
      }
      await delay(100);
    }
    throw Error("Timed out waiting for local service.");
  }
  const address = await manage("start");
  started = true;
  const token = (permissions) =>
    jwt.sign({ userId: "synthetic", permissions }, signing, { expiresIn: "10m" });
  const admin = (action, args = {}) => call("admin", { action, revision, ...args });
  const bearer = token([
    "product:create",
    "product:read",
    "product:uploadFile",
    "product:listFiles",
    "console:listFiles",
    "product:downloadFile",
    ...(fileWrite && runtime === "node" ? ["product:update", "console:downloadFile"] : []),
  ]);
  await admin("bearer", { token: bearer });
  const record = await admin("call", {
    id: randomUUID(),
    confirmed: true,
    route: "POST /api/v1/products",
    body: { name: "Fictional", count: 0 },
  });
  assert.equal(record.status, 201);
  const recordId = record.body.data.productId;
  browser = await browserType.launch();
  const page = await browser.newPage({
    viewport: { width: 1807, height: 1315 },
    colorScheme: go ? "light" : "dark",
    reducedMotion: "reduce",
    hasTouch: true,
  });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  const open = async (path) =>
    page.goto(origin + "/?view=api" + path + "#project=" + session).catch(() => {
      throw Error("Could not open the private API page.");
    });
  await open("&module=product");
  const alternate = token(["supplier:read"]);
  const scope = (await admin("describe")).archiveScope;
  const library = () => admin("studio", { operation: "library", archiveScope: scope });
  function clean(value) {
    const encoded = JSON.stringify(value);
    for (const raw of [recordId, bearer, alternate, "Fictional", signing, session])
      assert.ok(!encoded.includes(raw), "Sensitive values escaped the test session.");
  }
  return { page, library, errors, open, operations, clean, alternate, recordId, address, bearer, admin };
}

for (const runtime of ["go","node"])
  test(runtime + " API Studio opts into a checked problem response and reopens its saved request", async t => {
    const { page, library, errors, clean } = await fixture(t, runtime);
    const button = (name, scope=page) => scope.getByRole("button",{name,exact:true}).last();
    const dialog = page.locator("dialog[open]").last();
    const profile = page.getByRole("checkbox", { name:"Request problem details", exact:true });
    await button("Request options").click();
    await profile.waitFor();
    assert.equal(await profile.isChecked(), false);
    await button("Authentication · Current session").click();
    await page.getByRole("option", {name:"Anonymous",exact:true}).click();
    await button("Send request").click();
    await page.getByRole("heading", {name:"HTTP 401"}).waitFor();
    const verified = page.getByText("Problem details verified. Private error text stays hidden.", {exact:true});
    assert.equal(await verified.count(),0);
    await profile.focus();
    await page.keyboard.press("Space");
    assert.ok(await profile.isChecked());
    assert.equal(await page.getByRole("heading", {name:"HTTP 401"}).count(),0);
    await page.getByLabel("Request headers",{exact:true}).fill('{"Accept":"text/html"}');
    await button("Send request").click();
    await page.getByText("Remove Accept here and use the Request problem details checkbox.",{exact:true}).waitFor();
    assert.ok(await page.getByLabel("Request headers",{exact:true}).evaluate(box=>box === document.activeElement));
    assert.ok(await profile.isChecked());
    await page.getByLabel("Request headers",{exact:true}).fill("{}");
    await button("Send request").click();
    await verified.waitFor();
    const outcome = verified.locator("..");
    assert.match(await outcome.textContent(), /application\/problem\+json/);
    assert.ok(!(await outcome.textContent()).includes("HTTP_401"),"The console fallback must not masquerade as the service response.");
    for (const width of [1440,768,320]) {
      await page.setViewportSize({width,height:800});
      await page.evaluate(enlarge=>{
        document.documentElement.style.fontSize = enlarge ? "200%" : "";
      },width===320);
      await profile.scrollIntoViewIfNeeded();
      const fits = await profile.evaluate(box=>{
        const row=box.closest("label"), rect=row.getBoundingClientRect();
        return rect.left >= -1 && rect.right<=innerWidth+1 && row.scrollWidth<=row.clientWidth+1 &&
          document.documentElement.scrollWidth<=innerWidth+1;
      });
      assert.ok(fits, "Request options fit at width "+width);
      if (process.env.KP_EVIDENCE)
        await page.screenshot({path:path.join(process.env.KP_EVIDENCE,runtime+"-problem-"+width+".png")});
    }
    if (browserType.name() === "chromium") {
      await page.emulateMedia({forcedColors:"active"});
      await profile.focus();
      await page.keyboard.press("Space");
      assert.equal(await profile.isChecked(),false);
      await page.keyboard.press("Space");
      assert.ok(await profile.isChecked());
      if (process.env.KP_EVIDENCE)
        await page.screenshot({path:path.join(process.env.KP_EVIDENCE,runtime+"-problem-contrast.png")});
      await page.emulateMedia({forcedColors:"none"});
    }
    await page.evaluate(()=>{document.documentElement.style.fontSize="";});
    await page.setViewportSize({width:1280,height:920});
    await button("Save request").click();
    await dialog.getByLabel("Request name").fill("Access check");
    await dialog.getByLabel("Collection name").fill("Problem responses");
    await button("Save request",dialog).click();
    await button("Run collection").click();
    assert.equal(await dialog.getByLabel("Run variables").count(),0);
    await button("Run checks",dialog).click();
    await button("View report").waitFor();
    const stored = await library();
    assert.deepEqual(stored.requests[0].headers,{accept:"application/problem+json"});
    assert.deepEqual(stored.history[0].results.map(r=>[r.status,r.reason]),[[401,"passed"]]);
    assert.equal(stored.history[0].results[0].problemDetails,true);
    clean(stored);
    await button("Collections").click();
    await button("Open").click();
    await button("Replace draft",dialog).click();
    await profile.waitFor();
    assert.ok(await profile.isChecked());
    assert.equal(await page.getByLabel("Request headers",{exact:true}).inputValue(),"{}");
    await profile.locator("..").click();
    assert.equal(await profile.isChecked(),false);
    await button("Send request").click();
    await page.getByRole("heading", {name:"HTTP 401"}).waitFor();
    assert.equal(await verified.count(),0);
    assert.deepEqual(errors,[]);
  });

for (const runtime of ["go", "node"])
  test(
    runtime +
      " API Studio runs persisted checks against a generated service and preserves approval boundaries",
    async (t) => {
      const { page, errors, library, open, clean, alternate, recordId, operations, address, bearer } =
        await fixture(t, runtime);
      const btn = (name, scope = page) => scope.getByRole("button", { name, exact: true }).last();
      const field = (name, scope = page) => scope.getByLabel(name, { exact: true }).last();
      const dialog = page.locator("dialog[open]").last();
      const capture = async (label) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, runtime + "-studio-" + label + ".png"),
          });
      };
      const layout = async () => {
        const issues = await page.evaluate(() => {
          const bad = [];
          for (const item of [
            document.documentElement,
            ...document.querySelectorAll(".adm-main,.studio,dialog[open],.studio-selector,.studio-work"),
          ]) {
            if (item.scrollWidth > item.clientWidth + 1) bad.push("overflow " + item.className);
          }
          for (const row of document.querySelectorAll(
            ".studio-selector,.adm-actions,.adm footer,.studio-submit,.studio-target",
          )) {
            const controls = [
              ...row.querySelectorAll(":scope>button,:scope>input,:scope>a,:scope>label>.picker"),
            ]
              .map((x) => x.getBoundingClientRect())
              .filter((r) => r.height);
            for (const a of controls)
              for (const b of controls) {
                if (Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) && a.height !== b.height)
                  bad.push(innerWidth + " " + row.className + " " + a.height + " vs " + b.height);
              }
          }
          const ids = [...document.querySelectorAll("[id]")].map((n) => n.id).filter(Boolean);
          if (new Set(ids).size !== ids.length) bad.push("duplicate ID");
          return bad;
        });
        assert.deepEqual(issues, []);
      };
      await btn("Send request").waitFor();
      await capture("request");
      await btn("Collections").focus();
      await page.keyboard.press("Enter");
      await btn("Generate checks").click();
      await field("Collection name", dialog).fill("Product access");
      await btn("Create checks", dialog).click();
      await btn("Run collection").waitFor();
      await layout();
      await capture("collection");
      await btn("Run collection").click();
      await btn("Run checks", dialog).click();
      await btn("View report").waitFor();
      const first = await library();
      assert.deepEqual(
        first.history[0].results.map((x) => [x.status, x.reason]),
        [
          [200, "passed"],
          [401, "passed"],
          [404, "passed"],
        ],
      );
      clean(first);
      await btn("View report").click();
      await layout();
      await capture("report");
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        btn("Download report", dialog).click(),
      ]);
      const report = JSON.parse(fs.readFileSync(await download.path(), "utf8"));
      assert.deepEqual(report, first.history[0]);
      clean(report);
      require("../../scripts/acceptance/control-receipt.cjs").confirm("api-report");
      await page.keyboard.press("Escape");
      await btn("Request").click();
      await btn("Request options").click();
      await btn("Authentication · Current session").click();
      await page.getByRole("option", { name: "Temporary bearer", exact: true }).click();
      await field("Temporary bearer").fill(alternate);
      await btn("Send request").click();
      await page.getByRole("heading", { name: "HTTP 403" }).waitFor();
      // A response for a previous credential must never be shown as that of the active credential.
      let release;
      const pause = new Promise((resolve) => (release = resolve));
      const pending = page.waitForRequest(
        (request) => request.url().endsWith("/admin") && request.postDataJSON()?.operation === "probe",
      );
      await page.route("**/admin", async (r) => {
        if (r.request().postDataJSON().operation !== "probe") return r.continue();
        const response = await r.fetch();
        await pause;
        await r.fulfill({ response });
      });
      await btn("Send request").click();
      try {
        await pending;
        await field("Temporary bearer").fill(bearer);
      } finally {
        release();
      }
      await page.waitForFunction(() =>
        [...document.querySelectorAll("button")].some(
          (b) => b.textContent.trim() === "Send request" && !b.disabled,
        ),
      );
      assert.equal(await page.getByRole("heading", { name: "HTTP 403" }).count(), 0);
      await page.unroute("**/admin");
      await btn("Authentication · Temporary bearer").click();
      await page.getByRole("option", { name: "Current session", exact: true }).click();
      await field("Request headers").fill("{");
      await btn("Request options").click();
      await btn("Save request").click();
      await page.getByText("Enter a JSON object for request headers.", { exact: true }).waitFor();
      assert.ok(
        await field("Request headers").isVisible(),
        "Saving must expose invalid headers inside collapsed request options.",
      );
      assert.equal(await field("Request headers").inputValue(), "{");
      assert.ok(await field("Request headers").evaluate((control) => document.activeElement === control));
      assert.equal(await field("Request headers").getAttribute("aria-invalid"), "true");
      await field("Request headers").fill("[");
      assert.equal(await field("Request headers").getAttribute("aria-invalid"), null);
      await btn("Request options").click();
      await btn("Send request").click();
      assert.ok(
        await field("Request headers").isVisible(),
        "Expose the invalid field inside request options.",
      );
      assert.ok(await field("Request headers").evaluate((control) => document.activeElement === control));
      await field("Query parameters").fill("limit={{size}}");
      await field("Environment values").fill('{"size":5}');
      await field("Request headers").fill('{"accept-language":"en"}');
      await btn("Send request").click();
      await page.getByRole("heading", { name: "HTTP 200" }).waitFor();
      await btn("Save request").click();
      await field("Request name", dialog).fill("Count products");
      await field("Collection name", dialog).fill("Quantity");
      await btn("Response check · List of records", dialog).click();
      await page.getByRole("option", { name: "Array length", exact: true }).click();
      await field("Expected variable", dialog).fill("count");
      await btn("Save request", dialog).click();
      await btn("Run collection").click();
      await field("Run variables", dialog).fill('{"count":1,"size":5,"acceptLanguage":"en"}');
      await btn("Run checks", dialog).click();
      await btn("View report").waitFor();
      const second = await library();
      assert.equal(second.history[0].results[0].passed, true);
      assert.equal(second.history[0].collection, "Quantity");
      clean(second);
      await page.reload();
      await btn("History").click();
      await btn("View report").waitFor();
      // An editor lost the local receipt after the actual suite completed.
      // Recover the same operation after reloading without executing it twice.
      await btn("Collections").click();
      let submissions = 0,
        loseLibrary = false;
      const checks = [];
      let submitted;
      await page.route("**/admin", async (r) => {
        const body = r.request().postDataJSON();
        if (body.operation === "receipt") {
          checks.push(body.id);
          loseLibrary = checks.length === 1;
        }
        if (loseLibrary && body.operation === "library") {
          loseLibrary = false;
          return r.abort();
        }
        if (body.operation !== "run") return r.continue();
        submitted = body.id;
        submissions++;
        await r.fetch();
        await r.abort();
      });
      await btn("Run collection").click();
      await btn("Run checks", dialog).click();
      await btn("Check status").waitFor();
      await page.reload();
      await btn("Run collection").waitFor();
      await btn("Check status").click();
      await page
        .locator(".studio-feedback")
        .getByText(/could not load|status unavailable/i)
        .waitFor();
      assert.ok(
        await page.evaluate((id) => Object.values(sessionStorage).includes(id), submitted),
        "A confirmed receipt must survive a second interruption while loading its report",
      );
      await page.reload();
      await btn("Run collection").waitFor();
      await btn("Check status").click();
      await btn("View report").waitFor();
      assert.equal(submissions, 1);
      assert.deepEqual(checks, [submitted, submitted], "Look up the exact original attempt");
      const recovered = await library();
      assert.equal(recovered.history.length, 3);
      assert.equal(recovered.history[0].id, submitted);
      clean(recovered);
      await page.unroute("**/admin");
      await btn("Open run report").press("Enter");
      await dialog.getByText(submitted, { exact: true }).waitFor();
      await page.keyboard.press("Escape");
      assert.ok(await btn("Open run report").evaluate((b) => document.activeElement === b));
      // A submission that never reached the console has no receipt. Keep the
      // original attempt until the operator has inspected the saved library.
      await btn("Collections").click();
      assert.equal(await btn("Open run report").count(), 0);
      const notReceived = [];
      await page.route("**/admin", async (r) => {
        const body = r.request().postDataJSON();
        if (body.operation !== "run") return r.continue();
        notReceived.push(body.id);
        return r.abort();
      });
      await btn("Run collection").click();
      await btn("Run checks", dialog).click();
      await btn("Check status").waitFor();
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
      );
      assert.ok(
        await btn("Check status").evaluate((b) => document.activeElement === b),
        "Focus the next safe recovery action.",
      );
      await btn("Check status").press("Enter");
      await btn("I checked the library").waitFor();
      await btn("History").click();
      await btn("View report").waitFor();
      assert.equal(notReceived.length, 1);
      assert.ok(await page.evaluate((id) => Object.values(sessionStorage).includes(id), notReceived[0]));
      await btn("I checked the library").click();
      assert.equal(await btn("Check status").count(), 0);
      assert.equal(
        await page.evaluate((id) => Object.values(sessionStorage).includes(id), notReceived[0]),
        false,
      );
      await page.unroute("**/admin");
      assert.equal((await library()).history.length, recovered.history.length);
      await btn("Request").click();
      await field("Query parameters").fill("limit=7");
      await btn("Collections").click();
      await btn("Open", page.getByRole("row").filter({ hasText: "Read records" })).click();
      await btn("Keep editing", dialog).click();
      await btn("Request").click();
      assert.equal(await field("Query parameters").inputValue(), "limit=7");
      await field("Query parameters").fill("");
      await btn("Collections").click();
      await btn("Remove Unknown record").click();
      await dialog.getByText("Remove 1 template from Product access.", { exact: true }).waitFor();
      await btn("Cancel", dialog).click();
      assert.equal((await library()).requests.length, recovered.requests.length);
      await btn("Remove Unknown record").click();
      await btn("Remove request", dialog).click();
      await page.getByText("Request removed.", { exact: true }).waitFor();
      assert.equal((await library()).requests.length, recovered.requests.length - 1);
      await btn("Generate checks").click();
      await field("Collection name", dialog).fill("Limited access");
      await btn("Second credential · No second credential", dialog).click();
      await page.getByRole("option", { name: "Restricted access", exact: true }).click();
      await dialog.getByRole("checkbox", { name: "Check an existing test record" }).press("Space");
      await btn("Create checks", dialog).click();
      await btn("Run collection").click();
      await field("Run variables", dialog).fill(JSON.stringify({ recordId }));
      await field("Temporary bearer", dialog).fill(alternate);
      await btn("Run checks", dialog).click();
      await btn("View report").waitFor();
      const restricted = await library();
      assert.equal(restricted.history[0].results.at(-1).status, 403);
      assert.deepEqual(
        restricted.history[0].results.map((r) => r.status),
        [200, 401, 404, 200, 200, 401, 403],
      );
      assert.ok(restricted.history[0].results.every((r) => r.passed));
      clean(restricted);
      await btn("Collections").click();
      await btn("Open", page.getByRole("row").filter({ hasText: "Record identity" })).click();
      await btn("Send request").waitFor();
      assert.equal(await field("productId").inputValue(), "{{recordId}}");
      assert.ok(
        await field("Environment values").isVisible(),
        "A shared path and assertion variable still needs a value.",
      );
      await btn("History").click();
      await btn("View report").waitFor();
      for (const [width, height, forced, zoom] of [
        [1120, 780],
        [768, 900],
        [320, 740],
        [320, 740, true],
        [320, 740, false, true],
      ]) {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({
          colorScheme: runtime === "node" ? "light" : "dark",
          forcedColors: forced ? "active" : "none",
          reducedMotion: "reduce",
        });
        await page.evaluate(
          (large) => (document.documentElement.style.fontSize = large ? "200%" : ""),
          !!zoom,
        );
        await layout();
        await page
          .locator(".studio-work .adm-table")
          .evaluate((el) => el.scrollIntoView({ block: "center" }));
        await capture("history-" + width + (zoom ? "-200" : forced ? "-forced" : ""));
        const switchView = async (name) => {
          const group = page.locator(".studio-selector");
          const compact = group.locator(".choice-select");
          if (width <= 480 || await compact.isVisible()) {
            await compact.tap();
            await page.getByRole("option", { name, exact: true }).tap();
            await group.getByRole("button", { name: "API testing views · " + name, exact: true }).waitFor();
          } else await btn(name, group).tap();
        };
        await switchView("Collections");
        await btn("Run collection").waitFor();
        await page
          .locator(".studio-work .adm-filter")
          .evaluate((el) => el.scrollIntoView({ block: "center" }));
        await capture("collection-" + width + (zoom ? "-200" : forced ? "-forced" : ""));
        await layout();
        await switchView("Request");
        await btn("Send request").waitFor();
        await layout();
        await switchView("History");
        await btn("View report").waitFor();
      }
      await page.setViewportSize({ width: 1440, height: 960 });
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      // A response with HTTP 200 can still fail a data check. Show which rule
      // failed, then open its saved request without replaying it or its inputs.
      await btn("Collections").click();
      await btn("Collection · Limited access").click();
      await page.getByRole("option", { name: "Quantity", exact: true }).click();
      await btn("Run collection").click();
      await field("Run variables", dialog).fill('{"count":2,"size":5,"acceptLanguage":"en"}');
      await btn("Run checks", dialog).click();
      await btn("Open run report").waitFor();
      const mismatch = await library();
      const failed = mismatch.history[0].results[0];
      assert.equal(failed.status, 200);
      assert.equal(failed.reason, "assertion");
      assert.equal(failed.passed, false);
      clean(mismatch);
      await page.locator(".studio-feedback").getByText("Quantity · 0 passed · 1 failed").waitFor();
      await btn("Open run report").press("Enter");
      await dialog.getByText("Response check failed", { exact: true }).waitFor();
      assert.match(await dialog.innerText(), /Expected HTTP 200 · Array length at data · \{\{count\}\}/);
      assert.match(await dialog.innerText(), /Received HTTP 200/);
      await capture("failed");
      await layout();
      await page.setViewportSize({ width: 320, height: 740 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await layout();
      let sends = 0;
      const count = (r) => {
        if (!r.url().endsWith("/admin")) return;
        const { action, operation } = r.postDataJSON();
        if (action === "call" || ["probe", "run"].includes(operation)) sends++;
      };
      page.on("request", count);
      await btn("Inspect request", dialog).press("Enter");
      await btn("Send request").waitFor();
      assert.equal(await field("Query parameters").inputValue(), "limit={{size}}");
      assert.equal(await field("Environment values").inputValue(), "{}");
      assert.equal(sends, 0);
      page.off("request", count);
      await page.setViewportSize({ width: 1440, height: 960 });
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      if (runtime === "go") {
        const bytes = Buffer.from("synthetic document");
        await operations("upload", {
          id: randomUUID(),
          confirmed: true,
          name: "product.txt",
          type: "text/plain",
          data: bytes.toString("base64"),
        });
        const route = "POST /api/v1/products/{productId}/files";
        await open("&endpoint=" + encodeURIComponent(route));
        await field("productId").fill(recordId);
        await btn("Choose stored file").click();
        await btn("Use file", dialog).click();
        await btn("Send request").click();
        await btn("Cancel", dialog).click();
        assert.equal(await field("productId").inputValue(), recordId);
        await btn("Send request").click();
        await btn("Send POST", dialog).click();
        await page.getByRole("heading", { name: /HTTP 20[01]/ }).waitFor();
        const files = "/api/v1/products/" + recordId + "/files";
        const auth = { headers: { authorization: "Bearer " + bearer } };
        const result = await fetch(address + files, auth);
        assert.equal(result.status, 200);
        const data = (await result.json()).data;
        const entries = Array.isArray(data) ? data : data.files;
        assert.equal(entries.length, 1);
        const raw = await fetch(address + files + "/" + entries[0].fileId, auth);
        assert.ok(Buffer.from(await raw.arrayBuffer()).equals(bytes));
      }
      assert.deepEqual(errors, []);
    },
  );

for (const runtime of ["node", "go", "node-inline"])
  test(
    runtime +
      " API Studio saves a manual file request, reopens without private values and confirms only the selected version",
    {
      skip: process.env.KP_OPERATIONS_LIVE !== "1" || (runtime === "go" && !process.env.KIMEPOP_GO),
      timeout: 210000,
    },
    async (t) => {
      const axe = process.env.KP_AXE;
      const { page, library, errors, open, operations, clean, recordId, address, bearer, admin } =
        await fixture(t, runtime, { fileWrite: true });
      if (axe) await page.addInitScript({ path: axe });
      const multipart = runtime !== "node";
      const method = multipart ? "POST" : "PATCH";
      const endpoint = method + " /api/v1/products/{productId}" + (multipart ? "/files" : "");
      await open("&endpoint=" + encodeURIComponent(endpoint));
      const button = (name, root = page) => root.getByRole("button", { name, exact: true }).last();
      const input = (name, root = page) => root.getByLabel(name, { exact: true }).last();
      const dialog = page.locator("dialog[open]").last();
      const shot = async (label) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, runtime + "-files-" + label + ".png"),
          });
      };
      async function checkEditor(width, colorScheme, force, enlarged) {
        await page.setViewportSize({ width, height: 860 });
        await page.emulateMedia({
          colorScheme,
          forcedColors: force ? "active" : "none",
          reducedMotion: "reduce",
        });
        await page.evaluate(
          (large) => (document.documentElement.style.fontSize = large ? "200%" : ""),
          enlarged,
        );
        await button("Choose stored file").evaluate((b) => b.scrollIntoView({ block: "center" }));
        const layout = await page.evaluate(() => {
          const issues = [];
          for (const el of document.querySelectorAll(
            "html,.adm-main,.studio,.studio-work,.studio-body-mode,.studio-submit,.studio .picker,.studio .studio-fields,.studio .studio-fields button",
          )) {
            if (el.scrollWidth > el.clientWidth + 1) issues.push("overflow " + el.className);
          }
          for (const el of document.querySelectorAll(
            ".studio-body-mode,.studio-submit,.studio-fields .adm-actions",
          )) {
            const heights = new Map();
            for (const button of el.querySelectorAll(":scope > button")) {
              const { top, height } = button.getBoundingClientRect();
              if (heights.has(top) && heights.get(top) !== height) issues.push("height " + el.className);
              if (
                innerWidth === 320 &&
                el.matches(".adm-actions") &&
                Math.abs(button.offsetWidth - el.clientWidth) > 1
              )
                issues.push("stacked actions should each fill the row");
              heights.set(top, height);
            }
          }
          const ids = Array.from(document.querySelectorAll("[id]"), (el) => el.id).filter(Boolean);
          if (new Set(ids).size !== ids.length) issues.push("duplicate ID");
          return issues;
        });
        assert.deepEqual(layout, [], "Request layout at " + width + "px");
        if (!multipart) {
          const mode = page.getByRole("group", { name: "Request body" });
          if (width <= 480) {
            const trigger = button("Request body · Stored file", mode);
            await trigger.press("Enter");
            assert.equal(await page.getByRole("option", { selected:true }).innerText(), "Stored file");
            await page.keyboard.press("Escape");
            assert.ok(await trigger.evaluate(n=>n===document.activeElement));
          } else {
            assert.equal(await mode.getByRole("button", { pressed: true }).count(), 1);
            assert.equal(await button("Stored file", mode).getAttribute("aria-pressed"), "true");
          }
        }
        await shot(width + "-" + colorScheme + (force ? "-forced" : "") + (enlarged ? "-200" : ""));
        if (axe && !force) {
          const violations = await page.evaluate(async () => {
            const result = await window.axe.run(".studio-work", {
              runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
            });
            return result.violations.map(({ id, nodes }) => [id, nodes.map((n) => n.target)]);
          });
          assert.deepEqual(violations, [], "Accessibility at " + width + "px");
        }
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await input("productId").waitFor();
      await shot("editor");
      assert.ok(
        await input("productId").evaluate(
          (field) => !/^(?:null|undefined)$/m.test(field.closest(".studio-work").innerText),
        ),
        "Optional editor controls must not leave null or undefined text",
      );
      assert.equal(
        await page.getByRole("button", { name: multipart ? "Save request" : "Stored file", exact: true }).count(),
        1,
      );
      if (!multipart) {
        await input("JSON body").fill('{"name":"unsent edit"}');
        await button("Stored file").click();
        assert.equal(await input("JSON body").count(), 0);
        await button("JSON").press("Enter");
        assert.equal(await input("JSON body").inputValue(), '{"name":"unsent edit"}');
        await button("Stored file").press("Enter");
      }
      const bytes = Buffer.from("synthetic private test file");
      const name = "private-manual-version.txt";
      await button("Choose stored file").click();
      await page.getByText(/Add a file in File storage|Grant access in File storage/).waitFor();
      assert.equal(
        await page.getByText(/Add a file in File storage/).count(),
        1,
        "An empty store requires an upload before a grant",
      );
      await operations("upload", {
        id: randomUUID(),
        confirmed: true,
        name,
        type: "text/plain",
        data: bytes.toString("base64"),
      });
      const entry = (await operations("status")).files[0];
      await operations("upload", {
        id: randomUUID(),
        confirmed: true,
        name,
        type: "text/plain",
        data: Buffer.from("a newer version").toString("base64"),
      });
      const choose = async () => {
        await button("Choose stored file").click();
        if (multipart) {
          await button("Use file", dialog).click();
          await dialog.getByText("Choose one file version.").waitFor();
          await button("Stored file · Choose a version", dialog).press("Enter");
          await page.getByRole("option", { name: /v1 · text\/plain/ }).click();
        }
        await button("Use file", dialog).press("Enter");
        await page.locator('dialog[aria-label="Choose stored file"]').waitFor({ state: "detached" });
        await button("Remove file").waitFor();
        assert.ok(
          await button("Remove file").evaluate((b) => b === document.activeElement),
          "Return after version selection",
        );
      };
      await input("productId").fill(recordId);
      if (!multipart) {
        await button("Choose stored file").click();
        await page.getByText(/Grant access in File storage/).waitFor();
        assert.equal(await page.getByText(name, { exact: true }).count(), 0);
        await operations("link", {
          id: randomUUID(),
          file: entry.id,
          sha256: entry.sha256,
          module: "product",
          recordId,
          actor: "synthetic",
          confirmed: true,
        });
      }
      await choose();
      await button("Save request").click();
      await input("Request name", dialog).fill("Attach evidence");
      await input("Collection name", dialog).fill("Receipts");
      await button("Save request", dialog).click();
      await page.getByText("Request saved.", { exact: true }).waitFor();
      const data = await library();
      const checkStorage = (saved) => {
        clean(saved);
        for (const v of [entry.id, entry.sha256, name, bytes.toString("base64"), "unsent edit"])
          assert.ok(!JSON.stringify(saved).includes(v), "Unexpected retained request value");
      };
      checkStorage(data);
      assert.deepEqual(
        data.requests[0].file,
        multipart ? { kind: "multipart" } : { kind: "reference", field: "source" },
      );
      assert.deepEqual(data.requests[0].params, { productId: "productId" });
      const scope = (await admin("describe")).archiveScope;
      await admin("studio", {
        operation: "save",
        archiveScope: scope,
        id: randomUUID(),
        confirmed: true,
        version: data.version,
        request: {
          name: "List products",
          collection: "Receipts",
          route: "GET /api/v1/products",
          profile: "session",
          expect: { kind: "list", status: 200, path: "data" },
        },
      });
      page.on("dialog", (dialog) => dialog.accept());
      await page.reload();
      await button("Run collection").click();
      await button("Run checks", dialog).click();
      await button("Open run report").waitFor();
      const checked = await library();
      checkStorage(checked);
      assert.equal(checked.history[0].manual, 1);
      assert.equal(checked.history[0].results.length, 1);
      assert.equal(checked.history[0].results[0].passed, true);
      await button("Collections").click();
      const row = page.getByRole("row").filter({ hasText: "Attach evidence" });
      await button("Open", row).click();
      assert.equal(await input("productId").inputValue(), "{{productId}}");
      await button("Choose stored file").waitFor();
      assert.equal(await button("Remove file").count(), 0);
      assert.equal(await page.getByText(name, { exact: true }).count(), 0);
      await checkEditor(1440, "light", false, false);
      await checkEditor(768, "dark", true, false);
      await checkEditor(320, "light", false, true);
      await button("Choose stored file").tap();
      await button("Use file", dialog).waitFor();
      assert.ok(await dialog.locator(".picker").evaluate((b) => b === document.activeElement));
      await page.keyboard.press("Escape");
      await page.locator('dialog[aria-label="Choose stored file"]').waitFor({ state: "detached" });
      assert.ok(
        await button("Choose stored file").evaluate((b) => b === document.activeElement),
        "Return from file chooser",
      );
      await checkEditor(1440, "dark", false, false);
      const variables = JSON.stringify({ productId: recordId });
      await input("Environment values").fill(variables);
      await button("Send request").click();
      await page.getByText("Choose one verified file version before sending.").waitFor();
      await choose();
      await button("Remove file").click();
      await choose();
      if (!multipart) {
        await button("Record field · source (file)").press("Enter");
        await page.getByRole("option", { name: "photo (image)", exact: true }).click();
        assert.equal(await button("Remove file").count(), 0);
        await button("Choose stored file").click();
        await page
          .getByText(/Add an image in File storage|Grant access in File storage for an image/)
          .waitFor();
        assert.equal(
          await page.getByText(/Add an image in File storage/).count(),
          1,
          "A text file cannot become an image by granting access",
        );
        await button("Record field · photo (image)").press("Enter");
        await page.getByRole("option", { name: "receipt (document)", exact: true }).click();
        assert.equal(await button("Remove file").count(), 0);
        await choose();
      }
      const review = async () => {
        await button("Send request").click();
        await button("Send " + method, dialog).waitFor();
        const text = await dialog.innerText();
        for (const v of [recordId, name, "v1", bytes.length + " bytes"]) assert.ok(text.includes(v));
        if (!multipart)
          assert.ok(text.includes("product · receipt"), "Review the field selected after opening a template");
      };
      await review();
      await page.keyboard.press("Escape");
      await page.locator('dialog[aria-label="Review API write"]').waitFor({ state: "detached" });
      assert.equal(await input("productId").inputValue(), "{{productId}}");
      assert.equal(await input("Environment values").inputValue(), variables);
      assert.ok(await button("Send request").evaluate((b) => b === document.activeElement));
      await button("Remove file").waitFor();
      if (!multipart) {
        await button("JSON").press("Enter");
        await button("Stored file").press("Enter");
        assert.equal(
          await button("Record field · receipt (document)").count(),
          1,
          "Keep the chosen destination on body mode switch",
        );
        assert.equal(await button("Remove file").count(), 0);
        await choose();
      }
      await review();
      if (!multipart) {
        const changed = await admin("call", {
          id: randomUUID(),
          confirmed: true,
          route: endpoint,
          params: { productId: recordId },
          body: { version: 1, name: "edited elsewhere" },
        });
        assert.equal(changed.status, 200);
        await button("Send PATCH", dialog).click();
        await page.getByText(/Record changed/).waitFor();
        await review();
        await operations("unlink", { id: randomUUID(), file: entry.id, confirmed: true });
        await button("Send PATCH", dialog).click();
        await page.getByText(/^HTTP 403/).waitFor();
        assert.equal(await button("Remove file").count(), 1);
        assert.equal(await page.getByText(/Saved a file reference/).count(), 0);
        await operations("link", {
          id: randomUUID(),
          file: entry.id,
          sha256: entry.sha256,
          module: "product",
          recordId,
          actor: "synthetic",
          confirmed: true,
        });
        await review();
      }
      let writes = 0;
      const action = multipart ? "upload" : "reference-save";
      await page.route("**/admin", async (route) => {
        const body = route.request().postDataJSON();
        if (body.action !== action) return route.continue();
        writes++;
        assert.equal(body.recordId, recordId);
        assert.equal(body.fileId, entry.id);
        assert.equal(body.sha256, entry.sha256);
        assert.equal(body.body, undefined);
        if (!multipart) {
          assert.equal(body.version, 2);
          assert.equal(body.field, "receipt");
        }
        await route.fetch({ maxRetries: 0 });
        await route.abort();
      });
      await button("Send " + method, dialog).click();
      await button("Check status").waitFor();
      await page.reload();
      await button("Check status").click();
      await page
        .getByText(/^Confirmed ·/)
        .first()
        .waitFor();
      assert.equal(writes, 1);
      const files = address + "/api/v1/products/" + recordId + "/files";
      const auth = { headers: { authorization: "Bearer " + bearer } };
      const records = await fetch(files, auth);
      assert.equal(records.status, 200);
      const entries = (await records.json()).data;
      assert.equal(entries.length, 1);
      if (!multipart) {
        const record = await fetch(address + "/api/v1/products/" + recordId, auth);
        const item = (await record.json()).data;
        assert.equal(item.source, undefined);
        assert.equal(item.receipt.fileId, entry.id);
        assert.equal(item.receipt.sha256, entry.sha256);
      }
      const stored = await fetch(files + "/" + entries[0].fileId, auth);
      assert.equal(stored.status, 200);
      assert.ok(Buffer.from(await stored.arrayBuffer()).equals(bytes));
      await page.unroute("**/admin");
      if (!multipart) {
        await open("&endpoint=" + encodeURIComponent(endpoint));
        await input("productId").fill(recordId);
        await button("Stored file").click();
        await choose();
        await button("Send request").click();
        await dialog.getByText("product · source").waitFor();
        await button("Send PATCH", dialog).click();
        await page.getByText("Saved a file reference in product.source.").waitFor();
        assert.equal(await button("Remove file").count(), 0);
        const status = page.getByRole("heading", { name: "HTTP 200" });
        assert.ok(
          await status.evaluate((heading) => document.activeElement === heading),
          "Announce a confirmed file write at the HTTP result",
        );
        await choose();
        await button("Send request").click();
        await page.getByText(/This field already has a value/).waitFor();
        assert.equal(await dialog.count(), 0);
        const response = await fetch(address + "/api/v1/products/" + recordId, auth);
        const saved = (await response.json()).data;
        assert.equal(saved.source, entry.id);
        assert.equal(saved.receipt.fileId, entry.id);
        assert.equal(saved.version, 4);
      }
      checkStorage(await library());
      assert.deepEqual(errors, []);
    },
  );

for (const runtime of ["node", "go"])
  test(
    runtime + " Studio uploads a local version, recovers its receipt and waits for a separate service review",
    {
      skip: process.env.KP_OPERATIONS_LIVE !== "1" || (runtime === "go" && !process.env.KIMEPOP_GO),
      timeout: 210000,
    },
    async (t) => {
      const axe = process.env.KP_AXE;
      const { page, open, recordId, bearer, address, library, operations, admin, clean, errors } =
        await fixture(t, runtime, { fileWrite: true });
      if (axe) await page.addInitScript({ path: axe });
      const go = runtime === "go";
      const method = go ? "POST" : "PATCH";
      const endpoint = method + " /api/v1/products/{productId}" + (go ? "/files" : "");
      const button = (name, scope = page) => scope.getByRole("button", { name, exact: true }).last();
      const field = (name, scope = page) => scope.getByLabel(name, { exact: true }).last();
      const dialog = page.locator("dialog[open]").last();
      async function layout(width, theme, forced = false, step = "upload") {
        await page.setViewportSize({ width, height: width === 320 ? 700 : 880 });
        await page.emulateMedia({
          colorScheme: theme,
          forcedColors: forced ? "active" : "none",
          reducedMotion: "reduce",
        });
        await page.evaluate(
          (large) => (document.documentElement.style.fontSize = large ? "200%" : ""),
          width === 320,
        );
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(
              process.env.KP_EVIDENCE,
              runtime + "-" + step + "-" + width + "-" + theme + ".png",
            ),
            mask:
              step === "grant"
                ? [field("productId"), field("User ID", dialog), dialog.locator(".adm-value strong")]
                : [],
          });
        const issues = await dialog.evaluate((root) => {
          const bad = [];
          for (const el of [
            root,
            ...root.querySelectorAll(".body,.ops-file,.ops-copy,form,footer,button,.control"),
          ]) {
            if (el.scrollWidth > el.clientWidth + 1) bad.push(el.tagName + " overflow");
          }
          for (const row of root.querySelectorAll("footer")) {
            const rect = [...row.querySelectorAll("button")].map((el) => el.getBoundingClientRect());
            if (rect[0].top === rect[1].top && rect[0].height !== rect[1].height) bad.push("sibling heights");
          }
          return bad;
        });
        assert.deepEqual(issues, [], "Upload dialog at " + width + " px");
        if (width === 320) {
          const submit = dialog.locator('button[type="submit"]');
          await submit.focus();
          assert.ok(
            await submit.evaluate(
              (b) =>
                b.getBoundingClientRect().top >= 0 && b.getBoundingClientRect().bottom <= innerHeight + 1,
            ),
            "The next action must be reachable by keyboard with enlarged text",
          );
        }
        if (axe && !forced) {
          const findings = await page.evaluate(async () => {
            const result = await window.axe.run("dialog[open]", {
              runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
            });
            return result.violations.map((v) => [v.id, v.nodes.map((n) => n.target)]);
          });
          assert.deepEqual(findings, []);
        }
      }
      const prepare = async () => {
        await field("productId").waitFor();
        if (!go) await button("Stored file").press("Enter");
      };
      await open("&endpoint=" + encodeURIComponent(endpoint));
      await prepare();
      assert.equal(
        await button("Upload file").count(),
        1,
        "Studio needs a direct upload without leaving the current request",
      );
      const name = "report.txt",
        bytes = Buffer.from("original local document"),
        mimeType = "text/plain";
      const trace = [],
        actions = [],
        receipt = [],
        stages = [];
      const invalid = Buffer.from([0, 1, 2]);
      let denied = 0;
      await page.route("**/operations", async (r) => {
        const body = r.request().postDataJSON();
        if (body.action === "lookup") {
          receipt.push(body.id);
          if (receipt.length === 1) return r.abort();
        }
        if (!["upload", "link"].includes(body.action)) return r.continue();
        assert.ok(body.prepared && body.confirmed);
        if (body.data === invalid.toString("base64")) {
          denied++;
          return r.continue();
        }
        stages.push(await dialog.locator('button[type="submit"]').innerText());
        actions.push(body.action);
        trace.push(body.id);
        if (body.action === "upload") {
          assert.equal(body.name, name);
          assert.equal(body.type, mimeType);
          assert.ok(Buffer.from(body.data, "base64").equals(bytes));
        }
        if (body.action === "link") {
          assert.equal(body.module, "product");
          assert.equal(body.recordId, recordId);
          assert.equal(body.actor, "synthetic");
        }
        await r.fetch({ maxRetries: 0 });
        return r.abort();
      });
      const writes = [];
      page.on("request", (r) => {
        if (!r.url().endsWith("/admin")) return;
        const { action } = r.postDataJSON();
        if (["upload", "reference-save"].includes(action)) writes.push(action);
      });
      page.on("dialog", (d) => d.accept());
      await button("Upload file").click();
      const upload = field("File", dialog);
      await upload.setInputFiles({ name, mimeType, buffer: bytes });
      await dialog.getByText(name, { exact: true }).waitFor();
      await layout(1440, "light");
      await layout(768, "dark", true);
      await layout(320, "light");
      await page.keyboard.press("Escape");
      await button("Cancel", page.getByRole("dialog", { name: "Unsaved changes" })).click();
      await dialog.getByText(name, { exact: true }).waitFor();
      await layout(1440, "dark");
      await button("Remove file", dialog).click();
      assert.equal(await upload.evaluate((input) => input.files.length), 0);
      await upload.setInputFiles({ name, mimeType, buffer: Buffer.alloc(524289) });
      await button("Store file", dialog).click();
      await dialog.getByText(/Choose one nonempty file/).waitFor();
      assert.equal(actions.length, 0);
      await upload.setInputFiles({ name, mimeType, buffer: invalid });
      await button("Store file", dialog).click();
      await dialog.getByText(/Choose a supported file/).waitFor();
      assert.equal(denied, 1);
      assert.equal((await operations("status")).files.length, 0);
      await upload.setInputFiles({ name, mimeType, buffer: bytes });
      await page.evaluate(() => {
        const save = Storage.prototype.setItem;
        window.restoreStorage = () => {
          Storage.prototype.setItem = save;
        };
        Storage.prototype.setItem = function (name, value) {
          if (name.startsWith("kimepop.operation.")) throw new Error("disabled");
          return save.call(this, name, value);
        };
      });
      await button("Store file", dialog).click();
      await dialog.getByText(/Nothing was submitted/).waitFor();
      assert.equal(actions.length, 0);
      assert.equal(await upload.evaluate((input) => input.files.length), 1);
      await page.evaluate(() => window.restoreStorage());
      await button("Store file", dialog).click();
      await button("Check status").waitFor();
      assert.deepEqual(actions, ["upload"]);
      assert.deepEqual(writes, []);
      const stored = (await operations("status")).files[0];
      assert.equal(stored.grant, false);
      const retained = await page.evaluate(() =>
        JSON.stringify([Object.values(localStorage), Object.values(sessionStorage)]),
      );
      for (const v of [name, bytes.toString("base64"), stored.id, stored.sha256, recordId, bearer])
        assert.ok(!retained.includes(v));
      await button("Check status").click();
      await page.getByText(/Status unavailable/).waitFor();
      const later = await operations("upload", {
        id: randomUUID(),
        confirmed: true,
        name,
        type: mimeType,
        data: Buffer.from("a different version").toString("base64"),
      });
      assert.equal(later.files[0].version, 2);
      const restore = async () => {
        await page.reload();
        await button("Check status").click();
        await page.getByText(/Use the recovered version/).waitFor();
        await prepare();
        await button("Use recovered version").click();
        await page.locator(".studio-file").getByText(name, { exact: true }).waitFor();
        assert.match(await page.locator(".studio-file").innerText(), /v1\b/);
        await field("productId").fill(recordId);
      };
      await restore();
      if (!go) {
        // A grant reviewed against an older listener cannot authorize this one.
        await assert.rejects(
          operations("link", {
            id: randomUUID(),
            confirmed: true,
            file: stored.id,
            sha256: stored.sha256,
            module: "product",
            actor: "synthetic",
            recordId,
            serverStarted: later.server.started - 1,
          }),
          (e) => e.actual === 422,
          "Reject a grant for a previous service instance",
        );
        assert.equal((await operations("status")).files.find((f) => f.id === stored.id).grant, false);
        await button("Send request").click();
        await page.getByText(/Grant access before/).waitFor();
        assert.deepEqual(writes, []);
        await button("Grant access").click();
        await field("User ID", dialog).fill("synthetic");
        await layout(320, "dark", false, "grant");
        await layout(1440, "light", false, "grant");
        const review = await dialog.innerText();
        for (const v of [recordId, name, "v1", "product", "15 minutes", "indefinitely"])
          assert.ok(review.includes(v));
        await button("Grant access", dialog).click();
        await button("Check status").waitFor();
        await restore();
      }
      assert.deepEqual(
        receipt,
        [trace[0], ...trace],
        "A second interruption must recover the same original receipt",
      );
      assert.deepEqual(actions, go ? ["upload"] : ["upload", "link"]);
      assert.deepEqual(stages, go ? ["Storing file…"] : ["Storing file…", "Granting access…"]);
      assert.deepEqual(writes, []);
      await button("Save request").click();
      await field("Request name", dialog).fill("Link report");
      await field("Collection name", dialog).fill("Files");
      await button("Save request", dialog).click();
      await page.getByText("Request saved.", { exact: true }).waitFor();
      const data = await library();
      clean(data);
      for (const secret of [name, bytes.toString("base64"), stored.sha256, stored.id, "synthetic"])
        assert.ok(!JSON.stringify(data).includes(secret));
      await button("Request").click();
      await button("Send request").click();
      await button("Send " + method, dialog).click();
      await page.getByRole("heading", { name: /HTTP 20[01]/ }).waitFor();
      assert.deepEqual(writes, [go ? "upload" : "reference-save"]);
      assert.equal((await operations("status")).files.length, 2);
      const url = address + "/api/v1/products/" + recordId + "/files",
        opts = { headers: { authorization: "Bearer " + bearer } };
      const list = await fetch(url, opts);
      assert.equal(list.status, 200);
      const records = (await list.json()).data;
      assert.equal(records.length, 1);
      const read = await fetch(url + "/" + records[0].fileId, opts);
      assert.equal(read.status, 200);
      assert.ok(bytes.equals(Buffer.from(await read.arrayBuffer())));
      // An uninterrupted upload prepares the selected version but does not
      // create a grant or send a record change. Both steps stay separate.
      await page.unroute("**/operations");
      const next = await admin("call", {
        id: randomUUID(),
        confirmed: true,
        route: "POST /api/v1/products",
        body: { name: "Second", count: 0 },
      });
      const secondId = next.body.data.productId;
      await field("productId").fill(secondId);
      await button("Upload file").click();
      await field("File", dialog).setInputFiles({
        name: "another.txt",
        mimeType,
        buffer: Buffer.from("different content"),
      });
      await button("Store file", dialog).click();
      await page.locator(".studio-file").getByText("another.txt", { exact: true }).waitFor();
      if (!go) {
        await button("Grant access").click();
        await field("User ID", dialog).fill("synthetic");
        await button("Grant access", dialog).click();
        await page
          .locator(".studio-file")
          .getByText(/A grant is active/)
          .waitFor();
      }
      assert.equal(writes.length, 1);
      const links = await fetch(address + "/api/v1/products/" + secondId + "/files", opts);
      assert.equal(links.status, 200);
      assert.equal((await links.json()).data.length, 0);
      await button("Send request").click();
      await button("Send " + method, dialog).click();
      await page.getByRole("heading", { name: /HTTP 20[01]/ }).waitFor();
      assert.equal(writes.length, 2);
      assert.equal((await operations("status")).files.length, 3);
      let unsent, delayed;
      await page.route("**/operations", (r) => {
        const body = r.request().postDataJSON();
        if (body.action !== "upload") return r.continue();
        unsent = body.id;
        delayed = body;
        return r.abort();
      });
      await button("Upload file").click();
      await field("File", dialog).setInputFiles({ name: "cancel.txt", mimeType, buffer: bytes });
      await button("Store file", dialog).click();
      await button("Check status").click();
      await button("Cancel unsent request").click();
      await button("Block delivery", dialog).click();
      await page.getByText(/Late delivery of the unsent request is blocked/).waitFor();
      assert.equal((await operations("lookup", { id: unsent })).state, "cancelled");
      assert.equal((await operations("status")).files.length, 3);
      // A delayed delivery can win while the confirmation is open. Forward
      // the intercepted body once and recover the committed version by ID.
      await button("Upload file").click();
      await field("File", dialog).setInputFiles({ name: "delayed.txt", mimeType, buffer: bytes });
      await button("Store file", dialog).click();
      await button("Check status").click();
      await button("Cancel unsent request").click();
      await operations("upload", delayed);
      await button("Block delivery", dialog).click();
      await page.getByText(/Upload confirmed\. delayed\.txt/).waitFor();
      await button("Dismiss result").click();
      assert.equal((await operations("status")).files.length, 4);
      assert.equal(writes.length, 2);
      assert.deepEqual(errors, []);
    },
  );
