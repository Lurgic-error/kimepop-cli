const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { randomUUID, randomBytes } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const confirmation = require("../fixtures/operation-confirmation.cjs");

// A new ZIP has no node_modules. Keep the GUI test runner's NODE_PATH out
// of the service so a globally installed fixture cannot mask that state.
async function fixture(t, driver = "sqlite", iam = true) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-new-install-"));
  const root = path.join(tmp, "inventory");
  const env = {
    PATH: process.env.PATH,
    HOME: tmp,
    KIMEPOP_GUI_HOME: path.join(tmp, "private"),
    NODE_ENV: "test",
    KP_FIXTURE_SECRET: randomBytes(48).toString("hex"),
    LOG_LEVEL: "silent",
  };
  let host;
  t.after(async () => {
    if (host && host.exitCode === null && !host.signalCode) {
      const closed = once(host, "exit");
      const stop = setTimeout(() => host.kill("SIGKILL"), 5000);
      if (host.connected) host.disconnect();
      await closed;
      clearTimeout(stop);
    }
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  });
  const run = (cwd, ...args) =>
    execFileSync(process.execPath, [require.resolve("../../bin/cli"), ...args], { cwd, env, stdio: "pipe" });
  run(tmp, "new", "inventory", "--db", driver);
  run(root, "m", "product", "-f", "name:string!");
  if (iam) run(root, "add-iam");
  const source =
    "require('./gui/server')({ port: '0', chooseFolder: async () => process.argv[1] }).then(host => { process.on('disconnect', () => host.close(() => process.exit())); process.send(host.address().port); })";
  host = spawn(process.execPath, ["-e", source, root], {
    env,
    cwd: path.resolve(__dirname, "../.."),
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const [port] = await Promise.race([
    once(host, "message"),
    once(host, "exit").then(() => {
      throw Error("The private console closed before opening.");
    }),
  ]);
  const base = "http://127.0.0.1:" + port;
  let session = "";
  const post = async (route, body = {}, expected = 200) => {
    const res = await fetch(base + route, {
      method: "POST",
      headers: { Origin: base, "Content-Type": "application/json", "X-Kimepop-Session": session },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, expected, route + " " + (body.action || "read"));
    const text = await res.text();
    for (const privateValue of [env.KP_FIXTURE_SECRET, root, ...(session ? [session] : [])])
      assert.equal(text.includes(privateValue), false);
    if (expected === 200) return JSON.parse(text);
  };
  session = (await post("/choose")).session;
  const inspect = async () => {
    const { revision } = await post("/project");
    return post("/database", { action: "setup", revision });
  };
  const state = () => post("/operations", { action: "status", packages: true });
  const url = base + "/?view=setup#project=" + session;
  return { root, run, env, post, inspect, state, url };
}

for (const driver of ["sqlite", "postgres", "mysql", "mongodb"]) {
  test(
    driver + " package setup checks the fresh service before it can run, without installing on read",
    { timeout: 45000 },
    async (t) => {
      const { root, inspect, state, post } = await fixture(t, driver, driver !== "mysql");
      const initial = (await inspect()).packages;
      assert.equal(initial?.status, "missing");
      assert.ok(initial.count > 0);
      const { revision } = await post("/project");
      const plan = (await state()).packages;
      assert.equal(plan.status, "missing");
      assert.match(plan.review, /^[a-f0-9]{64}$/);
      assert.equal(plan.packages.length, initial.count);
      assert.equal(plan.native, driver === "sqlite");
      if (driver !== "mysql") assert.ok(plan.packages.includes("@simplewebauthn/server"));
      const install = (extra) =>
        post(
          "/operations",
          {
            action: "installPackages",
            id: randomUUID(),
            revision,
            confirmed: true,
            review: plan.review,
            ...extra,
          },
          422,
        );
      await install({ confirmed: false });
      await install({ review: "not-current" });
      await install({ args: ["--force"] });
      await install({ revision: "not-current" });
      const manifest = path.join(root, "package.json");
      const original = fs.readFileSync(manifest);
      const actual = JSON.parse(original);
      actual.scripts.postinstall = "node -e 'process.exit(1)'";
      fs.writeFileSync(manifest, JSON.stringify(actual));
      assert.equal((await state()).packages.status, "manual");
      await install({ revision: (await post("/project")).revision });
      fs.writeFileSync(manifest, original);
      for (const marker of [".npmrc", "package-lock.json", "yarn.lock", "node_modules"]) {
        const f = path.join(root, marker);
        if (marker === "node_modules") fs.mkdirSync(f);
        else fs.writeFileSync(f, "");
        assert.equal((await state()).packages.status, "manual");
        fs.rmSync(f, { recursive: true });
      }
      assert.deepEqual(fs.readFileSync(manifest), original);
      assert.equal(fs.existsSync(path.join(root, "node_modules")), false);
      assert.equal(fs.existsSync(path.join(root, "package-lock.json")), false);
      assert.equal((await state()).runs.length, 0);
    },
  );
}

// Same registry opt-in as the lost-response test below. A PostgreSQL target
// leaves application and native install hooks off and needs no running database.
test(
  "direct operation response installs the reviewed packages once in the selected Node.js service",
  { timeout: 420000, skip: process.env.KP_INSTALL_TEST !== "1" },
  async (t) => {
    const { root, url, state, post, env } = await fixture(t, "postgres", false);
    const { revision } = await post("/project");
    const { packages: plan } = await state();
    assert.equal(plan.status, "missing");
    assert.equal(plan.native, false);
    const manifest = path.join(root, "package.json");
    const source = fs.readFileSync(manifest);
    const pkg = JSON.parse(source);
    const lock = path.join(root, "package-lock.json");
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 820 }, reducedMotion: "reduce" });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.name));
    const button = (name, scope = page) => scope.getByRole("button", { name, exact: true }).last();
    await page.goto(url.replace("?view=setup", "?view=server"));
    const request = confirmation(page, "installPackages", revision);
    await button("Review install").click();
    const dialog = page.getByRole("dialog", { name: "Install dependencies?", exact: true });
    assert.ok((await dialog.innerText()).includes("for inventory?"));
    await dialog.getByText(plan.packages.join(", "), { exact: true }).waitFor();
    assert.equal(fs.existsSync(lock), false);
    assert.equal(fs.existsSync(path.join(root, "node_modules")), false);
    const sent = await request.start(() => button("Install dependencies", dialog).press("Enter"));
    assert.equal(sent.review, plan.review);
    await button("Continue setup").waitFor({ timeout: 330000 });
    const installed = await state();
    const runs = installed.runs.filter((r) => r.kind === "installPackages");
    assert.deepEqual(
      runs.map((r) => r.id),
      [sent.id],
    );
    assert.equal(runs[0].status, "Passed");
    assert.equal(installed.server.status, "Stopped");
    assert.equal(installed.packages.status, "ready");
    const bytes = fs.readFileSync(lock);
    const selected = JSON.parse(bytes).packages[""];
    assert.equal(selected.name, pkg.name);
    assert.deepEqual(selected.dependencies, pkg.dependencies);
    assert.deepEqual(selected.devDependencies, pkg.devDependencies);
    assert.deepEqual(fs.readFileSync(manifest), source);
    // The isolated child has no inherited NODE_PATH. Resolve actual packages
    // from the published directory without opening a database connection.
    execFileSync(process.execPath, ["-e", "require('pg'); require('express'); require('knex')"], {
      cwd: root,
      env,
      stdio: "pipe",
    });
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "install-direct.png") });
    // The setup shell mounts before its read finishes. Observe that read
    // instead of racing it with a second request to the serialized host.
    const current = await post("/project");
    const [setup] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url() === new URL("/database", url).href &&
          r.request().method() === "POST" &&
          r.request().postDataJSON().action === "setup",
      ),
      button("Continue setup").click(),
    ]);
    assert.equal(setup.status(), 200);
    assert.equal(setup.request().postDataJSON().revision, current.revision);
    assert.equal((await setup.json()).packages.status, "ready");
    await page.waitForURL(url);
    const checklist = page.getByRole("list", { name: "Setup checklist", exact: true });
    await checklist.waitFor();
    assert.equal(await checklist.getByText("Node.js dependencies", { exact: true }).count(), 0);
    assert.deepEqual(
      (await state()).runs.filter((r) => r.kind === "installPackages").map((r) => r.id),
      [sent.id],
    );
    assert.deepEqual(fs.readFileSync(lock), bytes);
    request.once();
    assert.deepEqual(errors, []);
  },
);

test(
  "Package review keeps a new Node.js service on its setup path until dependencies are ready",
  { timeout: 420000 },
  async (t) => {
    const { root, url, state, inspect, env } = await fixture(t);
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 820 }, reducedMotion: "reduce" });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.name));
    page.setDefaultTimeout(15000);
    const action = (name, scope = page) => scope.getByRole("button", { name, exact: true }).last();
    await page.goto(url);
    await action("Review dependencies").click();
    assert.equal(new URL(page.url()).searchParams.get("view"), "server");
    const open = action("Review install");
    await open.click();
    const dialog = page.locator("dialog[open]").last();
    assert.match(await dialog.innerText(), /inventory/);
    assert.match(await dialog.innerText(), /better-sqlite3/);
    assert.match(await dialog.innerText(), /package-lock.json/);
    assert.match(await dialog.innerText(), /@simplewebauthn\/server/);
    for (const [width, height, scale, scheme] of [
      [1440, 820, 100, "light"],
      [768, 720, 100, "dark"],
      [320, 480, 200, "dark"],
    ]) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await page.evaluate((n) => {
        document.documentElement.style.fontSize = n + "%";
      }, scale);
      await action("Install dependencies", dialog).scrollIntoViewIfNeeded();
      const heights = await dialog
        .locator("footer button")
        .evaluateAll((btns) => btns.map((b) => b.offsetHeight));
      assert.equal(new Set(heights).size, 1, "action heights at " + width);
      assert.equal(
        await dialog.evaluate(
          (d) =>
            d.scrollWidth <= d.clientWidth + 1 &&
            [...d.querySelectorAll("button")].every((b) => b.scrollWidth <= b.clientWidth + 1),
        ),
        true,
        "dialog at " + width,
      );
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "install-node-" + width + ".png") });
    }
    await page.keyboard.press("Escape");
    assert.equal(await open.evaluate((el) => el === document.activeElement), true);
    await page.setViewportSize({ width: 1440, height: 820 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "";
    });
    assert.equal((await state()).runs.length, 0);
    if (process.env.KP_INSTALL_TEST === "1") {
      let writes = 0;
      await page.route("**/operations", async (route) => {
        if (route.request().postDataJSON().action !== "installPackages") return route.continue();
        writes++;
        await route.fetch();
        await route.abort();
      });
      await open.click();
      await action("Install dependencies", dialog).click();
      await action("Check status").waitFor();
      await page.reload();
      await action("Continue setup").waitFor({ timeout: 330000 });
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "dependencies-ready.png") });
      assert.equal(
        await page.getByRole("button", { name: "Start server", exact: true }).count(),
        0,
        "Only offer continuation until the saved revision has been loaded",
      );
      await action("Continue setup").click();
      await page.locator(".setup-guide .setup-next .primary").waitFor();
      assert.equal((await inspect()).packages.status, "ready");
      assert.equal(writes, 1);
      const runs = (await state()).runs.filter((r) => r.kind === "installPackages");
      assert.equal(runs.length, 1);
      assert.equal(runs[0].status, "Passed");
      assert.ok(fs.statSync(path.join(root, "package-lock.json")).isFile());
      // Opening Server again after the revision refresh takes the ordinary
      // in-app path. Both continuation controls must preserve this install.
      const lock = fs.readFileSync(path.join(root, "package-lock.json"));
      await page.goto(url.replace("?view=setup", "?view=server"));
      await action("Start server").waitFor();
      await action("Continue setup").press("Enter");
      await page.locator(".setup-guide .setup-next .primary").waitFor();
      assert.equal(page.url(), url);
      assert.deepEqual(
        (await state()).runs.filter((r) => r.kind === "installPackages").map((r) => r.id),
        [runs[0].id],
      );
      assert.ok(fs.readFileSync(path.join(root, "package-lock.json")).equals(lock));
      assert.equal(writes, 1);
      execFileSync(
        process.execPath,
        [
          "-e",
          "require('@simplewebauthn/server'); require('better-sqlite3')(':memory:').close(); require('express');",
        ],
        { cwd: root, env, stdio: "pipe" },
      );
      // Continue without any inherited credentials, database overrides,
      // NODE_PATH or project files other than those generated for this service.
      const guide = page.locator(".setup-guide");
      const next = (name) => action(name, guide).click();
      await next("Set account policy");
      await action("Authentication · Inherit").click();
      await page.getByRole("option", { name: "JWT", exact: true }).click();
      await action("Generate JWT signing secret").click();
      await page.getByRole("checkbox", { name: "Enable account policy" }).press("Space");
      await action("Review settings").click();
      await action("Save settings", dialog).click();
      await page.getByText("Settings saved", { exact: true }).waitFor();
      await page.goBack();
      await next("Prepare database");
      await action("Initialize database").click();
      const refreshed = page.waitForResponse((r) => r.url().endsWith("/project"), { timeout: 90000 });
      await action("Initialize app.db", dialog).click();
      await refreshed;
      await page.getByText("Database initialized", { exact: true }).waitFor({ timeout: 90000 });
      await page.goBack();
      await action("Open account setup", guide).waitFor();
      assert.equal((await inspect()).database, "present");
      const password = randomBytes(32).toString("hex");
      const input = (name, value) => dialog.getByLabel(name, { exact: true }).fill(value);
      const credentials = async () => {
        await input("Email", "setup@example.test");
        await input("Password", password);
      };
      await next("Open account setup");
      await action("Set up administrator").click();
      await credentials();
      await action("Create administrator", dialog).click();
      await action("Create first administrator", dialog).click();
      await dialog.waitFor({ state: "hidden", timeout: 90000 });
      await page.goBack();
      await next("Open server");
      // History rows retain the same operation title. Check the live
      // controller separately from earlier runs.
      const controls = page.locator(".ops-page section > header");
      await action("Start server", controls).click();
      await action("Start server", dialog).click();
      await action("Stop server", controls).waitFor({ timeout: 90000 });
      await page.goBack();
      await next("Open sign-in");
      await action("Sign in").click();
      await credentials();
      await action("Sign in", dialog).click();
      await action("Add user").waitFor();
      await page.goBack();
      await next("Open records");
      await action("Add record").click();
      await input("name", "Starter kit");
      await action("Create record", dialog).click();
      const item = page.getByText("Starter kit", { exact: true }).first();
      await item.waitFor();
      await page.reload();
      await item.waitFor();
      assert.equal(
        await page.evaluate(
          (p) =>
            [location.href, JSON.stringify(localStorage), JSON.stringify(sessionStorage)].some((s) =>
              s.includes(p),
            ),
          password,
        ),
        false,
      );
      await page.goBack();
      await guide.getByRole("button", { name: /^Application server/ }).click();
      await action("Stop server", controls).click();
      await action("Stop server", dialog).click();
      await action("Start server", controls).waitFor({ timeout: 30000 });
      assert.equal((await inspect()).server, "Stopped");
    }
    assert.deepEqual(errors, []);
  },
);

test(
  "lost dependency preflight refusals reconcile on reload with no install or automatic resend",
  { timeout: 60000 },
  async (t) => {
    const { url, root, state, post } = await fixture(t, "sqlite", false);
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 850 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(8500);
    const action = (name, scope = page) => scope.getByRole("button", { name, exact: true }).last();
    const msg = page.locator(".ops-message");
    let posted = 0,
      lookups = 0,
      unavailable = false;
    const replies = [];
    await page.route("**/operations", async (route) => {
      const payload = route.request().postDataJSON();
      if (payload.action === "installPackages") {
        posted++;
        const result = await route.fetch();
        replies.push({ id: payload.id, status: result.status() });
        return route.abort();
      }
      if (payload.action === "lookup") {
        lookups++;
        if (unavailable) {
          unavailable = false;
          return route.abort();
        }
      }
      return route.continue();
    });
    const manifest = path.join(root, "package.json"),
      modules = path.join(root, "node_modules");
    const source = fs.readFileSync(manifest);
    const modified = JSON.stringify({ ...JSON.parse(source), description: "local manifest change" });
    await page.goto(url);
    await action("Review dependencies").click();
    for (const change of ["node_modules", "package.json"]) {
      await action("Review install").click();
      const dialog = page.locator("dialog[open]").last();
      const install = action("Install dependencies", dialog);
      await install.waitFor();
      if (change === "node_modules") fs.mkdirSync(modules);
      else fs.writeFileSync(manifest, modified);
      const count = posted + 1;
      await install.press("Enter");
      await action("Check status", msg).waitFor();
      assert.equal(replies.length, count);
      assert.equal(replies.at(-1).status, 422);
      if (count === 1) {
        unavailable = true;
        await page.reload();
        await action("Check status", msg).waitFor();
        assert.match(await msg.innerText(), /Outcome unknown/);
        await action("Check status", msg).click();
      } else await page.reload();
      await msg.getByText(/Installation rejected/).waitFor();
      assert.doesNotMatch(await msg.innerText(), /Outcome unknown|cancelled|accepted/i);
      if (count === 2) {
        await page.emulateMedia({ colorScheme: "dark" });
        for (const width of [768, 320]) {
          await page.setViewportSize({ width, height: 568 });
          await page.evaluate((w) => {
            document.documentElement.style.fontSize = w === 320 ? "200%" : "";
          }, width);
          await msg.scrollIntoViewIfNeeded();
          assert.ok(
            await msg.evaluate((el) => {
              const rect = el.getBoundingClientRect();
              return rect.left >= 0 && rect.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1;
            }),
          );
        }
      }
      assert.equal(
        (await post("/operations", { action: "lookup", id: replies.at(-1).id })).state,
        "rejected",
      );
      assert.equal(await action("Cancel unsent request").count(), 0);
      assert.equal(
        await page.evaluate(() => sessionStorage.getItem("kimepop.operation." + location.hash)),
        null,
      );
      assert.equal(posted, count);
      assert.ok(lookups >= count);
      assert.equal((await state()).runs.length, 0);
      assert.equal(fs.existsSync(path.join(root, "package-lock.json")), false);
      if (change === "node_modules") {
        assert.deepEqual(fs.readdirSync(modules), []);
        fs.rmdirSync(modules);
      } else {
        assert.equal(fs.readFileSync(manifest, "utf8"), modified);
        assert.equal(fs.existsSync(modules), false);
        fs.writeFileSync(manifest, source);
      }
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(process.env.KP_EVIDENCE, "install-refused-" + count + ".png"),
        });
      await page.reload();
      await action("Review install").waitFor();
      assert.equal(posted, count);
    }
    // Existing dependency folders are operator-owned. Refresh must recheck
    // availability without editing the directory or repeating an install.
    fs.mkdirSync(modules);
    await page.reload();
    const refresh = action("Refresh status");
    await refresh.waitFor();
    assert.equal(await action("Review install").count(), 0);
    assert.equal((await state()).packages.status, "manual");
    assert.deepEqual(fs.readdirSync(modules), []);
    fs.rmdirSync(modules);
    await refresh.press("Enter");
    await action("Review install").waitFor();
    assert.equal((await state()).packages.status, "missing");
    assert.equal((await state()).runs.length, 0);
    assert.equal(posted, 2);
  },
);
