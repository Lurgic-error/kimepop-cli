const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { browserType, fullTab } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

async function fixture(t, runtime, owner = true, fresh = false) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "kp-setup-"));
  const root = path.join(folder, "inventory");
  const before = { ...process.env };
  t.after(() => {
    for (const key in process.env) if (!Object.hasOwn(before, key)) delete process.env[key];
    Object.assign(process.env, before);
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const secret = randomBytes(40).toString("hex");
  Object.assign(process.env, {
    KIMEPOP_GUI_HOME: path.join(folder, "private"),
    AUTH_MODE: fresh ? "" : "jwt",
    JWT_SECRET: fresh ? "" : secret,
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    DATABASE_URL: path.join(root, "app.db"),
    DB_DRIVER: "sqlite",
  });
  for (const key of [
    "KIMEPOP_IAM_ORIGIN",
    "KIMEPOP_TENANT_MODE",
    "KIMEPOP_ACCOUNT_POLICY",
    "MONGO_URI",
    "JWT_SECRET_FILE",
    "JWT_REFRESH_SECRET",
    "ENCRYPTION_KEY",
  ])
    delete process.env[key];
  const cli =
    runtime === "go"
      ? [process.env.KIMEPOP_GO || "kimepop-go"]
      : [process.execPath, require.resolve("../../bin/cli")];
  const run = (cwd, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe" });
  run(folder, "new", "inventory", "--db", "sqlite");
  run(root, "m", "product", "-f", "name:string!");
  if (owner) run(root, "add-iam");
  else {
    process.env.AUTH_MODE = "dev";
    delete process.env.JWT_SECRET;
  }
  const host = await gui({ port: "0", chooseFolder: async () => root });
  t.after(() => host.close());
  const origin = "http://127.0.0.1:" + host.address().port;
  let session = "";
  async function post(route, data = {}, status = 200, scope = session) {
    const r = await fetch(origin + route, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", "X-Kimepop-Session": scope },
      body: JSON.stringify(data),
    });
    assert.equal(r.status, status, route + " " + (data.action || "read"));
    if (status === 200) return r.json();
  }
  session = (await post("/choose")).session;
  const inspect = async (options, code) => {
    const { revision } = await post("/project");
    const result = await post("/database", { action: "setup", revision, ...options }, code);
    if (result) {
      const payload = JSON.stringify(result);
      for (const privateValue of [secret, root, session, "@example.test"])
        assert.equal(payload.includes(privateValue), false);
    }
    return result;
  };
  return { root, post, inspect, url: origin + "/?view=setup#project=" + session };
}

for (const runtime of ["node", "go"])
  test(
    runtime + " setup reads the selected database without creating it or accepting a new target",
    async (t) => {
      const { root, inspect } = await fixture(t, runtime);
      const state = await inspect();
      assert.equal(state.database, "new");
      assert.equal(state.accounts, "unchecked");
      assert.equal(state.iam, true);
      assert.equal(state.server, "Stopped");
      assert.equal(state.authenticated, false);
      await inspect({ revision: "changed" }, 422);
      await inspect({ uri: "other.db" }, 422);
      await inspect({ tenant: "other" }, 422);
      assert.equal(fs.existsSync(path.join(root, "app.db")), false);
    },
  );

async function browserFixture(t, runtime, owner = true, fresh = false) {
  const project = await fixture(t, runtime, owner, fresh);
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(15000);
  if (process.env.KP_GUIDE_AXE) await page.addInitScript({ path: require.resolve("axe-core/axe.min.js") });
  const errors = [];
  const writes = [];
  page.on("pageerror", () => errors.push("Script error"));
  page.on("request", (r) => {
    if (r.method() !== "POST") return;
    const { action } = r.postDataJSON();
    if (
      action &&
      !["read", "setup", "describe", "status", "desktopStatus", "migration-history"].includes(action)
    )
      writes.push(action);
  });
  const button = (name, scope = page) => scope.getByRole("button", { name, exact: true }).last();
  const guide = page.locator(".setup-guide");
  const next = async (name) => {
    const action = button(name, guide);
    await action.waitFor();
    assert.equal(await guide.locator("button.primary").count(), 1);
    assert.ok(await action.evaluate((b) => b.classList.contains("primary")));
    return action;
  };
  const scan = async (selector, name) => {
    if (!process.env.KP_GUIDE_AXE) return;
    const report = await page.evaluate(async (selector) => {
      const result = await window.axe.run(document.querySelector(selector), {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      });
      return {
        passes: result.passes.length,
        violations: result.violations.map((rule) => ({
          id: rule.id,
          targets: rule.nodes.map((n) => n.target),
        })),
        incomplete: result.incomplete.map((rule) => rule.id),
      };
    }, selector);
    if (process.env.KP_EVIDENCE)
      fs.writeFileSync(path.join(process.env.KP_EVIDENCE, name + ".json"), JSON.stringify(report));
    assert.deepEqual(report.violations, []);
  };
  const capture = async (name) => {
    assert.deepEqual(
      await guide.evaluate((root) => {
        const issues = [];
        if (document.documentElement.scrollWidth > innerWidth) issues.push("page");
        for (const el of root.querySelectorAll("section,header,button,li,small,h2,h3,span,p")) {
          if (!el.clientWidth) continue;
          const css = getComputedStyle(el);
          if (el.scrollWidth > el.clientWidth + 1) issues.push(el.tagName);
          if (
            new Set([css.borderTopWidth, css.borderBottomWidth, css.borderRightWidth, css.borderLeftWidth])
              .size > 1
          )
            issues.push("partial outline");
        }
        const active = root.querySelector(".setup-next button:focus");
        if (active) {
          const rect = active.getBoundingClientRect();
          if (rect.bottom < 0 || rect.top > innerHeight) issues.push("hidden focus");
        }
        return issues;
      }),
      [],
    );
    await scan(".setup-guide", runtime + "-setup-" + name);
    if (process.env.KP_EVIDENCE)
      await page.screenshot({
        path: path.join(process.env.KP_EVIDENCE, runtime + "-setup-" + name + ".png"),
      });
  };
  await page.goto(project.url);
  return { ...project, page, button, guide, next, capture, scan, errors, writes };
}

for (const runtime of ["node", "go"])
  test(
    runtime + " guided first administrator signs in and saves a real record",
    { timeout: 270000 },
    async (t) => {
      const { page, button, guide, inspect, next, capture, scan, errors, writes } = await browserFixture(
        t,
        runtime,
        true,
        true,
      );
      const dialog = page.locator("dialog[open]").last();
      const field = (name) => dialog.getByLabel(name, { exact: true });
      const email = "guide@example.test";
      const password = randomBytes(20).toString("hex");
      const configure = await next(runtime === "node" ? "Set account policy" : "Open environment");
      assert.match(await guide.innerText(), /first administrator/i);
      await capture("new");
      assert.deepEqual(writes, []);
      await configure.press("Enter");
      await button("Authentication · Inherit").click();
      await page.getByRole("option", { name: "JWT", exact: true }).click();
      await button("Generate JWT signing secret").click();
      const signing = page.getByLabel("JWT signing secret", { exact: true });
      assert.ok(await signing.evaluate((el) => el.value.length >= 43 && el.type === "password"));
      assert.equal(writes.filter((s) => s === "update").length, 0);
      if (runtime === "node") {
        await page.getByRole("checkbox", { name: "Enable account policy" }).press("Space");
      }
      await scan(".data-settings", runtime + "-signing");
      await button("Review settings").click();
      await dialog.getByText("Set generated secret", { exact: true }).waitFor();
      assert.ok(
        await signing.evaluate(
          (el) =>
            ![
              document.body.innerText,
              JSON.stringify(localStorage),
              JSON.stringify(sessionStorage),
              location.href,
            ].some((text) => text.includes(el.value)),
        ),
      );
      await button("Save settings", dialog).click();
      await page.getByText("Settings saved", { exact: true }).waitFor();
      assert.ok(await signing.evaluate((el) => el.value.length === 0));
      assert.equal(writes.filter((s) => s === "update").length, 1);
      await page.goBack();
      await (await next("Prepare database")).press("Enter");
      await button("Initialize database").click();
      const updated = page.waitForResponse((res) => res.url().endsWith("/project"), { timeout: 90000 });
      await button("Initialize app.db", dialog).click();
      await updated;
      await page.getByText("Database initialized", { exact: true }).waitFor();
      await page.goBack();
      const setup = await next("Open account setup");
      assert.match(await guide.innerText(), /database login/i);
      await capture("first");
      for (const [width, height, theme, contrast] of [
        [768, 910, "dark", false],
        [320, 480, "dark", false],
        [320, 480, "light", true],
      ]) {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ colorScheme: theme, forcedColors: contrast ? "active" : "none" });
        await page.evaluate(
          (width) => (document.documentElement.style.fontSize = width === 320 ? "200%" : ""),
          width,
        );
        await setup.focus();
        await setup.scrollIntoViewIfNeeded();
        await capture(contrast ? "contrast" : String(width));
      }
      await setup.press("Enter");
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      await page.emulateMedia({ colorScheme: "light", forcedColors: "none" });
      await page.setViewportSize({ width: 1440, height: 960 });
      await button("Set up administrator").click();
      await field("Email").fill(email);
      await field("Password").fill(password);
      await button("Create administrator", dialog).click();
      await button("Create first administrator", dialog).click();
      await dialog.waitFor({ state: "hidden", timeout: 90000 });
      await page.goBack();
      await next("Open server");
      assert.equal((await inspect()).accounts, "present");
      await page.reload();
      await (await next("Open server")).click();
      await button("Start server").click();
      await button("Start server", dialog).click();
      await button("Stop server").waitFor({ timeout: 90000 });
      await page.goBack();
      await (await next("Open sign-in")).click();
      await button("Sign in").click();
      await field("Email").fill(email);
      await field("Password").fill(password);
      await button("Sign in", dialog).click();
      await button("Add user").waitFor();
      await page.goBack();
      await next("Open records");
      assert.equal(await guide.getByText("First administrator", { exact: true }).count(), 0);
      await capture("signed-in");
      assert.ok(!(await guide.innerText()).includes(email));
      assert.equal(writes.filter((s) => s === "seed").length, 1);
      await (await next("Open records")).click();
      await button("Add record").press("Enter");
      await field("name").fill("Sample item");
      await button("Create record", dialog).click();
      const item = page.getByText("Sample item", { exact: true }).first();
      await item.waitFor();
      await page.reload();
      await item.waitFor();
      await page.goBack();
      await guide.getByRole("button", { name: /^Roles & permissions/ }).click();
      await button("Add role").waitFor();
      await page.goBack();
      await guide.getByRole("button", { name: /^Application server/ }).click();
      await button("Stop server").click();
      await button("Stop server", dialog).click();
      await button("Start server").waitFor();
      assert.deepEqual(errors, []);
    },
  );

test("setup checks can recover from a lost read without a mutation or a stale recommendation", async (t) => {
  const { page, guide, next, button, writes, errors } = await browserFixture(t, "go");
  const refresh = button("Refresh status", guide);
  const preparation = await next("Prepare database");
  await refresh.focus();
  await page.keyboard.press(fullTab);
  assert.ok(await preparation.evaluate((el) => document.activeElement === el));
  const check = "**/database";
  await page.route(check, (route) => route.abort(), { times: 1 });
  await refresh.press("Enter");
  await guide.getByRole("alert").waitFor();
  assert.ok(!(await guide.innerText()).includes("null"));
  assert.equal(await guide.locator("button.primary").count(), 0);
  assert.equal(await guide.getByRole("list").count(), 0);
  assert.ok(await refresh.evaluate((el) => document.activeElement === el));
  await refresh.press("Enter");
  await next("Prepare database");
  await page.route(
    check,
    (route) =>
      route.fulfill({
        status: 422,
        json: { error: "Synthetic private detail" },
      }),
    { times: 1 },
  );
  await refresh.press("Enter");
  await next("Open project");
  assert.ok(!(await guide.innerText()).includes("Synthetic private detail"));
  await refresh.press("Enter");
  await next("Prepare database");
  assert.equal(await guide.getByRole("button", { name: /^Records/ }).count(), 0);
  await page.setViewportSize({ width: 320, height: 480 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  // A long heading can wrap but must not leave its icon on a separate line.
  const orphaned = await guide.locator("h2").evaluateAll(
    (headings) =>
      headings.filter((heading) => {
        const icon = heading.querySelector("svg").getBoundingClientRect();
        const range = new Range();
        range.selectNodeContents(heading.lastChild);
        return icon.width && icon.bottom < range.getBoundingClientRect().top;
      }).length,
  );
  assert.equal(orphaned, 0);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize({ width: 1440, height: 960 });
  let release;
  const resume = new Promise((resolve) => (release = resolve));
  await page.route(
    check,
    async (route) => {
      const response = await route.fetch();
      await resume;
      return route.fulfill({ response });
    },
    { times: 1 },
  );
  const late = page.waitForResponse(check);
  await refresh.press("Enter");
  await guide.getByText("Checking the saved project…").waitFor();
  try {
    await button("Console", page.locator("#heading")).click();
    await page.locator(".tool-directory").waitFor();
  } finally {
    release();
  }
  await late;
  assert.equal(new URL(page.url()).searchParams.get("view"), "console");
  assert.equal(await guide.count(), 0);
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});

test("setup sends unsigned consumers to account placement without offering first-user creation", async (t) => {
  const { page, guide, button, next, capture, writes, errors } = await browserFixture(t, "node", false);
  const architecture = await next("Choose account setup");
  assert.equal(await guide.getByRole("button", { name: /First administrator|account policy/i }).count(), 0);
  await capture("consumer");
  await architecture.press("Enter");
  await button("Add IAM module").waitFor();
  await button("Export standalone IAM").waitFor();
  await page.goBack();
  await next("Choose account setup");
  await page.waitForFunction(() => document.activeElement?.matches(".setup-next button"));
  await guide.getByRole("button", { name: /^Sign-in settings/ }).click();
  await page.getByText("JWT signing secret", { exact: true }).waitFor();
  assert.equal(await button("Generate JWT signing secret").count(), 0);
  await page.goBack();
  await next("Choose account setup");
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});

for (const runtime of ["node", "go"])
  test(
    runtime + " setup distinguishes an empty database, foreign schema and a partial directory",
    async (t) => {
      const { root, inspect } = await fixture(t, runtime);
      const database = new (require("node:sqlite").DatabaseSync)(path.join(root, "app.db"));
      try {
        assert.equal((await inspect()).database, "empty");
        database.exec("CREATE TABLE unrelated(id INTEGER)");
        assert.equal((await inspect()).database, "review");
        database.exec(
          runtime === "go"
            ? "CREATE TABLE kp_records(module TEXT)"
            : "CREATE TABLE kp_documents(collection TEXT, record TEXT)",
        );
        assert.equal((await inspect()).accounts, "empty");
        if (runtime === "node") {
          database.exec("INSERT INTO kp_documents VALUES ('_kp_bootstrap', 'iam')");
          assert.equal((await inspect()).accounts, "review");
        }
        database.exec(
          runtime === "go"
            ? "INSERT INTO kp_records VALUES ('users')"
            : "INSERT INTO kp_documents VALUES ('user', 'guide@example.test')",
        );
        assert.equal((await inspect()).accounts, "review");
        database.exec(
          runtime === "go"
            ? "INSERT INTO kp_records VALUES ('roles')"
            : "INSERT INTO kp_documents VALUES ('role', 'member')",
        );
        assert.equal((await inspect()).accounts, "present");
      } finally {
        database.close();
      }
    },
  );

test("standalone identity and its consumer use separate setup facts in a generated workspace", async (t) => {
  const before = { ...process.env };
  t.after(() => {
    for (const key in process.env) if (!Object.hasOwn(before, key)) delete process.env[key];
    Object.assign(process.env, before);
  });
  Object.assign(process.env, { AUTH_MODE: "jwt", JWT_SECRET: "", DATABASE_URL: "", DB_DRIVER: "sqlite" });
  const { origin, request, read } = await require("../workspace-fixture.cjs")(t, "go", "standalone");
  const { revision } = await read();
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 768, height: 920 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(18000);
  for (const name of ["identity", "catalog"]) {
    const owner = name === "identity";
    const { session } = await request("/service", { name, revision });
    const project = await request("/project", {}, 200, session);
    const settings = await request("/settings", { action: "read" }, 200, session);
    assert.equal(settings.signing, "shared");
    const status = await request("/database", { action: "setup", revision: project.revision }, 200, session);
    assert.equal(status.iam, owner);
    assert.equal(status.records, !owner);
    assert.equal(status.auth, "missing");
    await page.goto(origin + "/?view=setup#project=" + session);
    const guide = page.locator(".setup-guide");
    const action = guide.getByRole("button", { name: "Open environment" });
    await action.waitFor();
    assert.equal(await guide.getByRole("button", { name: /Account policy/ }).count(), Number(owner));
    assert.equal(
      await guide.getByRole("button", { name: /Where accounts live.*identity/ }).count(),
      Number(!owner),
    );
    if (!owner) assert.match(await guide.locator(".setup-next").innerText(), /identity/i);
    await action.press("Enter");
    const dest = new URL(page.url()).searchParams.get("view");
    assert.equal(dest, "environment");
    await page.getByLabel("JWT signing secret", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Generate JWT signing secret" }).count(), 0);
    await page
      .getByText(/same signing secret/)
      .first()
      .waitFor();
  }
  await page.close();
});

test("setup checks an isolated tenant database without exposing or changing the parent", async (t) => {
  const { post, inspect, root } = await fixture(t, "go");
  const { revision } = await post("/project");
  const input = { tenant: "north", purpose: "orders", secret: randomBytes(36).toString("hex"), revision };
  const { id } = await post("/tenants", { ...input, action: "review" });
  const result = await post("/tenants", { ...input, id, action: "commit", confirmed: true });
  assert.equal(result.status, "complete");
  const { session } = await post("/tenants", { id, action: "open" });
  const tenant = await post("/project", {}, 200, session);
  const data = { action: "setup", revision: tenant.revision };
  const snapshot = await post("/database", data, 200, session);
  for (const value of [input.secret, input.tenant, root, session])
    assert.equal(JSON.stringify(snapshot).includes(value), false);
  assert.equal(snapshot.database, "present");
  assert.equal(snapshot.accounts, "empty");
  assert.equal(snapshot.auth, "jwt");
  assert.equal((await post("/settings", { action: "read" }, 200, session)).signing, "bound");
  await post("/database", { ...data, tenant: "south" }, 422, session);
  assert.equal((await inspect()).database, "new");
  assert.equal(fs.existsSync(path.join(root, "app.db")), false);
});

test("mounted Go keys cannot be generated or overwritten by the local editor", async (t) => {
  const { root, page, button, guide, next, post } = await browserFixture(t, "go", true, true);
  await next("Open environment");
  const before = await post("/settings", { action: "read" });
  const mount = "/outside/managed-credentials";
  process.env.JWT_SECRET_FILE = mount;
  const state = await post("/settings", { action: "read" });
  assert.equal(state.signing, "mounted");
  assert.ok(state.revision !== before.revision);
  assert.ok(!JSON.stringify(state).includes(mount));
  await button("Refresh status", guide).click();
  await guide
    .getByText(/mounted file/)
    .first()
    .waitFor();
  await (await next("Open environment")).click();
  const field = page.getByLabel("JWT signing secret", { exact: true });
  await field.waitFor();
  assert.equal(await field.isEditable(), false);
  assert.equal(await button("Generate JWT signing secret").count(), 0);
  assert.ok(!(await page.locator("#module").innerText()).includes(mount));
  await post(
    "/settings",
    {
      action: "update",
      confirmed: true,
      revision: state.revision,
      values: { JWT_SECRET: randomBytes(48).toString("hex") },
    },
    422,
  );
  assert.equal((await post("/settings", { action: "read" })).revision, state.revision);
  // Database/profile and legacy tenant changes share this write boundary.
  const read = () => ({ design: { name: "inventory", runtime: "go", database: "sqlite" } });
  const settings = require("../../gui/settings")({ root, read, stateDir: process.env.KIMEPOP_GUI_HOME });
  const candidate = settings.config();
  candidate.values.JWT_SECRET = randomBytes(32).toString("base64");
  assert.throws(() => settings.save(settings.snapshot().revision, candidate), /mounted file/);
});

test("setup preserves a provisioned key when authentication mode needs changing", async (t) => {
  const { guide, button, next } = await browserFixture(t, "go");
  await next("Prepare database");
  process.env.AUTH_MODE = "dev";
  await button("Refresh status", guide).click();
  await next("Open environment");
  const instruction = await guide.locator(".setup-next").innerText();
  assert.match(instruction, /keep.*signing secret/i);
  assert.doesNotMatch(instruction, /choose generate/i);
  process.env.JWT_SECRET = "short";
  await button("Refresh status", guide).click();
  await next("Open environment");
  assert.match(await guide.locator(".setup-next").innerText(), /replace.+signing secret/i);
});

test("a generated key stays private and unsaved until review, including replacement and cancellation", async (t) => {
  const { page, guide, next, button, post, errors, scan } = await browserFixture(t, "node");
  await next("Set account policy");
  const read = () => post("/settings", { action: "read" });
  const before = await read();
  assert.equal(before.signing, "local");
  await guide.getByRole("button", { name: /^Sign-in settings/ }).click();
  const field = (name) => page.getByLabel(name, { exact: true });
  const signing = field("JWT signing secret");
  const review = button("Review settings");
  const dialog = page.locator("dialog[open]").last();
  const replace = button("Replace JWT signing secret");
  await replace.waitFor();
  assert.ok(await signing.evaluate((s) => s.value === ""));
  await replace.press("Enter");
  await dialog.getByText(/inherited/i).waitFor();
  await page.keyboard.press("Escape");
  assert.ok(await signing.evaluate((s) => s.value === ""));
  assert.ok(await review.isDisabled());
  for (const width of [1440, 768, 320]) {
    await page.setViewportSize({ width, height: 720 });
    await page.emulateMedia({
      colorScheme: width === 768 ? "dark" : "light",
      forcedColors: width === 320 ? "active" : "none",
    });
    await page.evaluate((w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""), width);
    await replace.scrollIntoViewIfNeeded();
    const sizes = await page.locator(".private-actions").evaluateAll((rows) =>
      rows.map((row) => {
        const {
          children: [input, generate],
        } = row;
        const size = input.getBoundingClientRect();
        const action = generate.getBoundingClientRect();
        return (
          row.scrollWidth <= row.clientWidth + 1 &&
          generate.scrollWidth <= generate.clientWidth + 1 &&
          size.height === action.height &&
          action.width > 0 &&
          (size.top !== action.top || size.width > 120)
        );
      }),
    );
    assert.equal(sizes.length, 3);
    assert.ok(sizes.every(Boolean));
    await scan(".data-settings", "keys-" + width);
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "keys-" + width + ".png") });
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.emulateMedia({ colorScheme: "light", forcedColors: "none" });
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await replace.click();
  await button("Generate replacement", dialog).click();
  await button("Generate refresh secret").click();
  await button("Generate encryption key").press("Enter");
  const privateDraft = () =>
    page.evaluate(() => {
      const fields = [...document.querySelectorAll(".private-actions input")];
      const visible =
        document.documentElement.innerText +
        JSON.stringify(localStorage) +
        JSON.stringify(sessionStorage) +
        location.href;
      return (
        fields.length === 3 &&
        fields.every((field) => field.type === "password" && field.value && !visible.includes(field.value)) &&
        new Set(fields.map((field) => field.value)).size === 3 &&
        atob(fields[2].value).length === 32
      );
    });
  assert.ok(await privateDraft());
  await review.click();
  await dialog
    .getByText(/inherited/i)
    .first()
    .waitFor();
  await dialog
    .getByText(/sign in again/i)
    .first()
    .waitFor();
  await scan(".data-confirm", "keys-review");
  assert.ok(await privateDraft());
  await button("Cancel", dialog).click();
  assert.equal((await read()).revision, before.revision);
  assert.ok(await privateDraft());
  await page.goBack();
  await button("Keep editing", dialog).click();
  assert.ok(await privateDraft());
  await button("Clear generated refresh secret").click();
  assert.ok(await field("Refresh secret").evaluate((s) => s.value === ""));
  await button("Generate refresh secret").click();
  await review.click();
  let writes = 0;
  await page.route("**/settings", async (route) => {
    if (route.request().postDataJSON().action !== "update") return route.continue();
    writes++;
    assert.equal((await route.fetch()).status(), 200);
    await route.abort();
  });
  await button("Save settings and replace 1 secret", dialog).click();
  await button("Check status", dialog).waitFor();
  assert.ok(await privateDraft());
  await button("Check status", dialog).click();
  await page.getByText("Settings saved", { exact: true }).waitFor();
  assert.equal(writes, 1);
  const saved = await read();
  assert.ok(saved.revision !== before.revision);
  for (const key of ["JWT_SECRET", "JWT_REFRESH_SECRET", "ENCRYPTION_KEY"]) {
    assert.ok(saved.overrides.includes(key));
    assert.equal(Object.hasOwn(saved.values, key), false);
  }
  assert.ok(
    await page
      .locator(".private-actions input")
      .evaluateAll((inputs) => inputs.every((input) => input.value === "")),
  );
  assert.deepEqual(errors, []);
});
