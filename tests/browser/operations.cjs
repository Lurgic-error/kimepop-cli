const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path"),
  os = require("node:os"),
  fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const gui = require("../../gui/server");
const { chromium } = require("playwright");

test("service console keeps schedules, file versions and local runtime outcomes", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-ops-ui-")),
    root = path.join(tmp, "demo");
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const original = { ...process.env };
  t.after(() => {
    process.env = original;
  });
  Object.assign(process.env, {
    KIMEPOP_GUI_HOME: path.join(tmp, "state"),
    NODE_ENV: "test",
    AUTH_MODE: "dev",
    DATABASE_URL: path.join(root, "demo.db"),
    DB_DRIVER: "sqlite",
    LOG_LEVEL: "silent",
  });
  const run = (cwd, ...args) =>
    execFileSync(process.execPath, [require.resolve("../../bin/cli"), ...args], { cwd, stdio: "pipe" });
  run(tmp, "new", "demo", "--db", "sqlite");
  run(root, "m", "ticket", "-f", "name:string!");
  const live = process.env.KP_OPERATIONS_LIVE === "1";
  if (live) execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, stdio: "pipe" });
  const server = await gui({ port: "0", chooseFolder: async () => root });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  page.setDefaultTimeout(7500);
  const base = "http://127.0.0.1:" + server.address().port;
  const button = (name) => page.getByRole("button", { name, exact: true }).first();
  const click = (n) => button(n).click();
  const confirm = (name) => page.locator("dialog").last().getByRole("button", { name, exact: true }).click();
  const shot = async (label) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "ops-" + label + ".png") });
  };
  await page.goto(base + "/");
  await click("Open project");
  await click("Choose folder…");
  await button("Review changes").waitFor();
  const hash = new URL(page.url()).hash;
  const view = async (key) => {
    if (key === "jobs" || key === "server") await page.goto(base + "/?view=" + key + hash);
    else {
      await click("Console");
      await page.locator('[data-view="' + key + '"]').click();
    }
    await page.locator(".ops-page section").first().waitFor();
  };
  await view("jobs");
  await click("Add schedule");
  const choice = button("Task · Project diagnostics");
  await choice.press("Enter");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  assert.ok(await choice.evaluate((el) => el === document.activeElement));
  await page.getByLabel("Interval in minutes").fill("30");
  await page.keyboard.press("Escape");
  await confirm("Keep editing");
  assert.equal(await page.getByLabel("Interval in minutes").inputValue(), "30");
  let writes = 0;
  await page.route("**/operations", async (route) => {
    if (route.request().postDataJSON().action !== "schedule") return route.continue();
    writes++;
    await route.fetch();
    await route.abort();
  });
  await confirm("Save schedule");
  await button("Check status").waitFor();
  await page.reload();
  await button("Pause").waitFor();
  assert.equal(writes, 1);
  await page.unroute("**/operations");
  await click("Pause");
  await button("Resume").waitFor();
  await page.reload();
  await click("Resume");
  await button("Pause").waitFor();
  await shot("jobs");
  await view("events");
  await click("Event settings");
  await page.getByLabel("Event name contains").fill("CREATED");
  await page.getByRole("checkbox", { name: "Domain events" }).check({ force: true });
  await page.getByRole("checkbox", { name: "Successful tasks" }).check({ force: true });
  await confirm("Save settings");
  await page.getByText(/Names containing CREATED/).waitFor();
  await view("files");
  await click("Upload file");
  const content = Buffer.from("verified fixture");
  await page
    .locator("dialog input[type=file]")
    .setInputFiles({ name: "fixture.txt", mimeType: "text/plain", buffer: content });
  await confirm("Store file");
  const pending = page.waitForEvent("download");
  await click("Download");
  const download = await pending;
  assert.deepEqual(fs.readFileSync(await download.path()), content);
  await click("Verify files");
  await confirm("Run check");
  await page.locator("dialog[open]").waitFor({ state: "hidden" });
  await view("events");
  await page.setViewportSize({ width: 480, height: 820 });
  await button("Notification filter · All").press("Enter");
  await page.getByRole("option", { name: "Unread", exact: true }).click();
  assert.ok(await button("Notification filter · Unread").evaluate(el => el === document.activeElement));
  await page.setViewportSize({ width: 1440, height: 900 });
  assert.equal(await button("Unread").getAttribute("aria-pressed"), "true");
  await page.getByText("File verification · Passed", { exact: true }).first().waitFor();
  await click("Mark all read");
  await page.getByText("You have no unread notifications.").waitFor();
  await click("All");
  assert.equal(await button("All").getAttribute("aria-pressed"), "true");
  await page.locator(".ops-page").getByText("File verification · Passed", { exact: true }).waitFor();
  await view("jobs");
  await click("Add schedule");
  await page.getByRole("checkbox", { name: "Use background worker" }).check({ force: true });
  await button("Task · File verification").waitFor();
  await confirm("Save schedule");
  await click("Start worker");
  await confirm("Start worker");
  await button("Stop worker").waitFor({ timeout: 15000 });
  await click("Run now");
  await page.locator(".ops-table").getByText("Passed", { exact: true }).nth(1).waitFor({ timeout: 20000 });
  await shot("worker");
  await click("Stop worker");
  await confirm("Stop worker");
  await button("Start worker").waitFor({ timeout: 15000 });
  await view("events");
  await click("Unread");
  await click("View run");
  await page.locator("dialog").getByText("Background worker", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await view("files");
  await click("Delete");
  await confirm("Delete version");
  await page.getByText(/No files stored/).waitFor();
  await view("plugins");
  await click("Enable request IDs");
  await confirm("Enable extension");
  await button("Disable request IDs").waitFor();
  await view("server");
  if (live) {
    await click("Start server");
    await confirm("Start server");
    await button("Stop server").waitFor({ timeout: 60000 });
    const origin = (await page.locator(".ops-page").innerText()).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    const resp = await fetch(origin + "/health");
    assert.equal(resp.status, 200);
    assert.ok(resp.headers.get("x-request-id"));
    await shot("server");
    await click("Stop server");
    await confirm("Stop server");
    await button("Start server").waitFor({ timeout: 30000 });
  }
  await view("tests");
  if (live) {
    await click("Run tests");
    await confirm("Run tests");
    await page.getByText("Passed", { exact: true }).first().waitFor({ timeout: 80000 });
  }
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await shot("tests-dark");
  if (live) {
    await click("Duration");
    await click("Generated tests");
    await button("Run again").waitFor();
    await page.keyboard.press("Escape");
    assert.equal(
      await page.locator('[data-sort="duration"]').evaluate((e) => e.closest("th").getAttribute("aria-sort")),
      "ascending",
    );
  }
  await view("releases");
  for (const width of [768, 320]) {
    await page.setViewportSize({ width, height: 800 });
    if (width === 320) await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await page
      .locator("#notice")
      .filter({ hasText: /Passed/ })
      .waitFor({ state: "hidden" });
    await shot("releases-" + width);
    assert.ok(await page.locator(".ops-page").evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
  }
  await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
  await shot("forced");
  assert.deepEqual(errors, []);
});

for (const go of [false, true])
  test(
    (go ? "Go" : "Node") + " managed file attachment targets one existing record",
    { skip: process.env.KP_OPERATIONS_LIVE !== "1" },
    async (t) => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-file-ui-")),
        root = path.join(tmp, "demo");
      t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
      const original = { ...process.env };
      t.after(() => {
        process.env = original;
      });
      Object.assign(process.env, {
        KIMEPOP_GUI_HOME: path.join(tmp, "state"),
        NODE_ENV: "test",
        APP_ENV: "development",
        AUTH_MODE: "dev",
        DATABASE_URL: path.join(root, "demo.db"),
        DB_DRIVER: "sqlite",
        LOG_LEVEL: "silent",
      });
      const cli = go ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../../bin/cli")];
      const run = (cwd, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe" });
      run(tmp, "new", "demo", "--db", "sqlite");
      run(
        root,
        "m",
        "ticket",
        "-f",
        go ? "name:string!" : "name:string!,source:file",
        ...(go ? ["--files"] : []),
      );
      if (go) {
        run(root, "migrate", "create", "initial");
        run(root, "migrate", "apply");
      } else execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, stdio: "pipe" });
      const server = await gui({ port: "0", chooseFolder: async () => root });
      t.after(() => server.close());
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
      page.setDefaultTimeout(9000);
      const base = "http://127.0.0.1:" + server.address().port;
      const button = (name) => page.getByRole("button", { name, exact: true }).first();
      const click = (n) => button(n).click();
      const confirm = (name) =>
        page.locator("dialog").last().getByRole("button", { name, exact: true }).click();
      await page.goto(base + "/");
      await click("Open project");
      await click("Choose folder…");
      await button("Review changes").waitFor();
      const hash = new URL(page.url()).hash;
      await page.goto(base + "/?view=server" + hash);
      await click("Start server");
      await confirm("Start server");
      await button("Stop server").waitFor({ timeout: 60000 });
      const origin = (await page.locator(".ops-page").innerText()).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
      const result = await fetch(origin + "/api/v1/tickets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Record fixture" }),
      });
      assert.equal(result.status, 201);
      const recordId = (await result.json()).data.ticketId;
      const endpoint = origin + "/api/v1/tickets/" + recordId;
      await page.goto(base + "/?view=files" + hash);
      await click("Upload file");
      const bytes = Buffer.from("verified attachment");
      await page
        .locator("dialog input[type=file]")
        .setInputFiles({ name: "fixture.txt", mimeType: "text/plain", buffer: bytes });
      await confirm("Store file");
      await click(go ? "Attach to record" : "Grant access");
      await page.getByLabel("Record ID", { exact: true }).fill(recordId);
      if (!go) await page.getByLabel("User ID", { exact: true }).fill("dev-user");
      assert.ok(await page.locator("dialog.ops-form .ops-copy").evaluate((e) => e.clientHeight < 90));
      const heights = await page
        .locator("dialog.ops-form footer button")
        .evaluateAll((xs) => xs.map((x) => x.getBoundingClientRect().height));
      assert.equal(new Set(heights).size, 1);
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(process.env.KP_EVIDENCE, "ops-attachment-" + (go ? "go" : "node") + ".png"),
        });
      await confirm(go ? "Attach file" : "Grant access");
      if (go) {
        await page.getByText("Attachment saved.", { exact: true }).waitFor();
        const result = await fetch(endpoint + "/files");
        assert.equal(result.status, 200);
        assert.ok(
          (await result.text()).includes(
            require("node:crypto").createHash("sha256").update(bytes).digest("hex"),
          ),
        );
      } else {
        await button("Revoke access").waitFor();
        await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
        await click("Copy file ID");
        const source = await page.evaluate(() => navigator.clipboard.readText());
        assert.match(source, /^[a-f0-9-]{36}$/);
        const saved = await fetch(endpoint, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ source }),
        });
        assert.equal(saved.status, 200);
        await click("Revoke access");
        await confirm("Revoke access");
        await button("Grant access").waitFor();
      }
      await page.goto(base + "/?view=server" + hash);
      await click("Stop server");
      await confirm("Stop server");
      await button("Start server").waitFor({ timeout: 30000 });
    },
  );

test("release route tests bind Supertest to the same loopback address as its client", async (t) => {
  const server = require("node:http").createServer((req, res) => res.end("ok"));
  t.after(() => server.close());
  const listen = server.listen.bind(server);
  server.listen = (port, host) => {
    // Fail before an older dependency can open a wildcard listener.
    assert.equal(host, "127.0.0.1");
    return listen(0, host);
  };
  await require("supertest")(server).get("/").expect(200, "ok");
});

async function waitForReleaseReview(page, base, submit, review) {
  // A failed build never produces a review button. Observe the console's
  // existing status requests and report only this synthetic ticket's suites.
  let id, report;
  const failed = new Promise((resolve) => {
    report = resolve;
  });
  async function observe(response) {
    const req = response.request();
    if (response.url() !== base + "/operations" || req.method() !== "POST") return;
    const data = req.postDataJSON();
    if (data.action === "release" && !id) {
      id = data.id;
      if (response.status() >= 400) return report("Release request failed with HTTP " + response.status());
    } else if (!id || data.action !== "status") return;
    const state = await response.json().catch(() => null);
    const run = state?.runs?.find((r) => r.id === id && r.kind === "release");
    if (!["Failed", "Cancelled", "Outcome unknown", "Not started"].includes(run?.status)) return;
    const summary = ["passed", "failed", "skipped", "todo"].map((key) => {
      const n = run.counts?.[key];
      return (Number.isSafeInteger(n) && n >= 0 ? n : "—") + " " + (key === "todo" ? "TODO" : key);
    });
    const labels = ["routes", "entity", "validators", "events", "actions", "references"].filter((name) =>
      run.failures?.includes("src/modules/ticket/tests/_generated/" + name + ".test.js"),
    );
    const reason = `Release build ${run.status} (${summary.join(", ")}).`;
    report(labels.length ? reason + " Failing suites: " + labels.join(", ") : reason);
  }
  page.on("response", observe);
  try {
    await submit();
    const diagnostic = await Promise.race([failed, review.waitFor({ timeout: 120000 })]);
    if (diagnostic) assert.fail(diagnostic);
  } finally {
    page.off("response", observe);
  }
}

test("release review diagnoses only its own failed build without logging private test output", async () => {
  const page = new (require("node:events").EventEmitter)();
  const base = "http://127.0.0.1:1234";
  const id = require("node:crypto").randomUUID();
  const response = (request, runs) =>
    page.emit("response", {
      url: () => base + "/operations",
      request: () => ({ method: () => "POST", postDataJSON: () => request }),
      status: () => 200,
      json: async () => ({ runs }),
    });
  const failure = {
    id,
    kind: "release",
    status: "Failed",
    message: "private failure",
    counts: { passed: 77, failed: 2, skipped: 0, todo: 1, debug: "private output" },
    failures: [
      "src/modules/ticket/tests/_generated/routes.test.js",
      "/private/file.test.js",
      "private title",
    ],
  };
  const submit = async () => {
    response({ action: "release", id }, [{ ...failure, status: "Running" }]);
    response({ action: "status" }, [{ ...failure, id: "previous", status: "Cancelled" }]);
    response({ action: "status" }, [failure]);
  };
  const review = {
    waitFor: () => new Promise((_, reject) => setImmediate(reject, new Error("Waited for a missing button"))),
  };
  await assert.rejects(waitForReleaseReview(page, base, submit, review), {
    message: "Release build Failed (77 passed, 2 failed, 0 skipped, 1 TODO). Failing suites: routes",
  });
  assert.equal(page.listenerCount("response"), 0);
});

test(
  "release review verifies local-only approval, confirms target and reports rollback",
  { skip: process.env.KP_OPERATIONS_LIVE !== "1" },
  async (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-release-ui-")),
      root = path.join(tmp, "demo");
    const old = { ...process.env };
    t.after(() => {
      process.env = old;
      fs.rmSync(tmp, { recursive: true, force: true });
    });
    const { createHash, generateKeyPairSync, sign } = require("node:crypto");
    const digest = (data) => createHash("sha256").update(data).digest("hex");
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const runner = path.join(tmp, "runner"),
      target = path.join(tmp, "local-bytes");
    fs.writeFileSync(
      runner,
      '#!/bin/sh\nset -eu\n[ "$3" = local ]\n/bin/cat > "' +
        target +
        '"\n[ "$4" != "failureExample" ] || exit 23\n',
      {
        mode: 0o700,
      },
    );
    const run = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" }).toString().trim();
    execFileSync(process.execPath, [require.resolve("../../bin/cli"), "new", "demo", "--db", "sqlite"], {
      cwd: tmp,
      stdio: "pipe",
    });
    execFileSync(process.execPath, [require.resolve("../../bin/cli"), "m", "ticket", "-f", "name:string!"], {
      cwd: root,
      stdio: "pipe",
    });
    execFileSync("npm", ["install", "--offline", "--package-lock-only", "--no-audit", "--ignore-scripts"], {
      cwd: root,
      stdio: "pipe",
    });
    run("init", "-q");
    run("add", ".");
    run(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "-qm",
      "Synthetic fixture",
    );
    const commit = run("rev-parse", "HEAD");
    Object.assign(process.env, {
      KIMEPOP_GUI_HOME: path.join(tmp, "state"),
      KIMEPOP_RELEASE_SIGNING_SEED: privateKey
        .export({ type: "pkcs8", format: "der" })
        .subarray(-32)
        .toString("base64"),
      KIMEPOP_RELEASE_KEY: publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("base64"),
      KIMEPOP_RELEASE_RUNNER: runner,
      KIMEPOP_GUI_RELEASES: "enabled",
      NODE_ENV: "test",
    });
    const server = await gui({ port: "0", chooseFolder: async () => root });
    t.after(() => server.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    page.setDefaultTimeout(45000);
    const base = "http://127.0.0.1:" + server.address().port;
    const button = (name) => page.getByRole("button", { name, exact: true }).first();
    const click = (n) => button(n).click();
    const confirm = (name) =>
      page.locator("dialog").last().getByRole("button", { name, exact: true }).click();
    await page.goto(base + "/");
    await click("Open project");
    await click("Choose folder…");
    await button("Review changes").waitFor();
    const hash = new URL(page.url()).hash;
    await page.goto(base + "/?view=releases" + hash);
    await click("Build release");
    await page.getByLabel("Version", { exact: true }).fill("v1.0.0");
    await waitForReleaseReview(page, base, () => confirm("Build release"), button("Review deployment"));
    const artifact = (await page.locator(".ops-artifact code").allTextContents()).find((x) =>
      /^[a-f0-9]{64}$/.test(x),
    );
    assert.ok(artifact);
    // Recheck the selected private build through the real verifier. Neither
    // building nor verifying a signature authorizes the local test runner.
    const [verification] = await Promise.all([
      page.waitForResponse((response) =>
        response.url() === base + "/operations" &&
        response.request().postDataJSON()?.action === "verifyRelease",
      ),
      button("Verify").press("Enter"),
    ]);
    assert.equal(verification.status(), 200);
    const sent = verification.request().postDataJSON();
    const state = await verification.json();
    const selected = state.releases.find((item) => item.id === sent.release);
    assert.equal(selected.sha256, artifact);
    assert.equal(selected.commit, commit);
    assert.equal(sent.prepared, true);
    assert.equal(state.runs.find((item) => item.id === sent.id)?.kind, "verifyRelease");
    const check = page.locator('[data-return-key="run-' + sent.id + '"]');
    await check.getByText("Passed", { exact: true }).waitFor();
    await check.getByRole("button", { name: "Verify release", exact: true }).press("Enter");
    const receipt = page.getByRole("dialog", { name: "Run details" });
    await receipt.getByText(sent.id, { exact: true }).waitFor();
    assert.equal(fs.existsSync(target), false);
    await page.keyboard.press("Escape");
    await receipt.waitFor({ state: "detached" });
    assert.equal(run("rev-parse", "HEAD"), commit);
    assert.equal(run("status", "--porcelain"), "");
    for (const [action, approvalId] of [
      ["deploy", "deployExample"],
      ["rollback", "rollbackExample"],
      ["rollback", "failureExample"],
    ]) {
      if (fs.existsSync(target)) fs.unlinkSync(target);
      const raw = Buffer.from(
        JSON.stringify({
          action,
          id: approvalId,
          project: "demo",
          environment: "local",
          artifact,
          commit,
          runner: digest(fs.readFileSync(runner)),
          expires: new Date(Date.now() + 300000).toISOString(),
        }),
      );
      const signature = sign(
        null,
        Buffer.concat([Buffer.from("kimepop-release-v1\0"), raw]),
        privateKey,
      ).toString("base64");
      const packet = Buffer.from(JSON.stringify({ approval: raw.toString("base64"), signature }));
      await click(action === "deploy" ? "Review deployment" : "Review rollback");
      await page
        .locator("dialog input[type=file]")
        .setInputFiles({ name: "approval.json", mimeType: "application/json", buffer: packet });
      await confirm("Verify approval");
      const launch = action === "deploy" ? "Deploy release" : "Roll back release";
      const entry = page.getByLabel("Enter local to run the approved " + action);
      await entry.fill("elsewhere");
      await confirm(launch);
      await page.getByText("Enter the exact environment name.").waitFor();
      assert.equal(fs.existsSync(target), false);
      await entry.fill("local");
      await confirm(launch);
      if (approvalId === "failureExample") {
        await button("Check status").waitFor({ timeout: 60000 });
        assert.equal(digest(fs.readFileSync(target)), artifact);
        await click("Check status");
        await page.locator("dialog.ops-detail").getByText("failureExample", { exact: true }).waitFor();
        await page.keyboard.press("Escape");
        continue;
      }
      await page
        .getByText(new RegExp(action + " · local · " + action + "Example"))
        .waitFor({ timeout: 50000 });
      assert.equal(digest(fs.readFileSync(target)), artifact);
    }
    await page.reload();
    await page.getByRole("button", { name: "Roll back release", exact: true }).nth(1).click();
    const drawer = page.locator("dialog.ops-detail");
    await drawer.getByText("rollbackExample", { exact: true }).waitFor();
    const evidence = await drawer.innerText();
    assert.ok(evidence.includes(commit) && evidence.includes(artifact));
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "ops-release-history.png") });
  },
);

test(
  "Node signed extension applies reviewed fields and managed response headers, then removes cleanly",
  { skip: process.env.KP_OPERATIONS_LIVE !== "1" },
  async (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-extensions-")),
      root = path.join(tmp, "demo");
    const old = { ...process.env };
    t.after(() => {
      process.env = old;
      fs.rmSync(tmp, { recursive: true, force: true });
    });
    const { generateKeyPairSync, sign } = require("node:crypto");
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const raw = Buffer.from(
      JSON.stringify({
        name: "region",
        version: "v1.0.0",
        minimum: "v3.0.0",
        maximum: "v4.0.0",
        description: "Add an optional town and prevent indexing",
        fragment: { fields: { town: "string" }, response: ["noIndex"] },
      }),
    );
    const signature = sign(
      null,
      Buffer.concat([Buffer.from("kimepop-extension-v1\0"), raw]),
      privateKey,
    ).toString("base64");
    const packet = Buffer.from(
      JSON.stringify({ key: "publisher", manifest: raw.toString("base64"), signature }),
    );
    Object.assign(process.env, {
      KIMEPOP_GUI_HOME: path.join(tmp, "state"),
      KIMEPOP_EXTENSION_KEYS: JSON.stringify({
        publisher: publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("base64"),
      }),
      NODE_ENV: "test",
      AUTH_MODE: "dev",
      DATABASE_URL: path.join(root, "demo.db"),
      DB_DRIVER: "sqlite",
      LOG_LEVEL: "silent",
    });
    const run = (cwd, ...args) =>
      execFileSync(process.execPath, [require.resolve("../../bin/cli"), ...args], { cwd, stdio: "pipe" });
    run(tmp, "new", "demo", "--db", "sqlite");
    run(root, "m", "ticket", "-f", "name:string!");
    execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, stdio: "pipe" });
    const server = await gui({ port: "0", chooseFolder: async () => root });
    t.after(() => server.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(10000);
    const base = "http://127.0.0.1:" + server.address().port;
    const button = (name) => page.getByRole("button", { name, exact: true }).first();
    const click = (name) => button(name).click();
    const confirm = (name) =>
      page.locator("dialog[open]").last().getByRole("button", { name, exact: true }).click();
    await page.goto(base + "/");
    await click("Open project");
    await click("Choose folder…");
    await button("Review changes").waitFor();
    const hash = new URL(page.url()).hash;
    const view = (key) => page.goto(base + "/?view=" + key + hash);
    await view("plugins");
    await click("Add extension");
    await page
      .locator("dialog input[type=file]")
      .setInputFiles({ name: "region.json", mimeType: "application/json", buffer: packet });
    await confirm("Verify bundle");
    await page.getByText("Add an optional town and prevent indexing").first().waitFor();
    await confirm("Install extension");
    await click("Reopen project");
    await button("Use fields").waitFor();
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "ops-node-extensions.png") });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    for (const width of [768, 320]) {
      await page.setViewportSize({ width, height: 800 });
      if (width === 320) await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      assert.ok(await page.locator(".ops-page").evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await button("Details").focus();
      await page.keyboard.press("Enter");
      const drawer = page.locator("dialog[open]").last();
      await drawer.getByText("Manifest SHA-256").waitFor();
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(process.env.KP_EVIDENCE, "ops-node-extensions-dark-" + width + ".png"),
        });
      assert.ok(await drawer.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await page.keyboard.press("Escape");
      await drawer.waitFor({ state: "hidden" });
      assert.ok(await button("Details").evaluate((e) => document.activeElement === e));
    }
    await page.evaluate(() => document.documentElement.style.removeProperty("font-size"));
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.emulateMedia({ colorScheme: "light", forcedColors: "active" });
    await click("Use fields");
    await confirm("Copy fields");
    await page.emulateMedia({ forcedColors: "none" });
    await page.locator('input[value="town"]').first().waitFor();
    await click("Review changes");
    await confirm("Apply changes");
    await button("Done").waitFor({ timeout: 60000 });
    await click("Done");
    const serverCheck = async (value) => {
      await view("server");
      await click("Start server");
      await confirm("Start server");
      await button("Copy address").waitFor({ timeout: 30000 });
      const origin = (await page.locator(".ops-page").innerText()).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
      const response = await fetch(origin + "/health");
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("X-Robots-Tag"), value);
      const created = await fetch(origin + "/api/v1/tickets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "fixture", town: "Town" }),
      });
      assert.equal(created.status, 201);
      assert.equal((await created.json()).data.town, "Town");
      await click("Stop server");
      await confirm("Stop server");
      await button("Environment").waitFor({ timeout: 30000 });
    };
    await serverCheck("noindex, nofollow");
    await view("plugins");
    await click("Remove region");
    await confirm("Remove extension");
    await click("Reopen project");
    await page.getByText(/No signed extensions installed/).waitFor();
    await serverCheck(null);
  },
);

test("Desktop notification delivery is opt-in, private, and deduplicated across Chromium tabs", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-desktop-")),
    root = path.join(tmp, "demo");
  const old = { ...process.env };
  t.after(() => {
    process.env = old;
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  process.env.KIMEPOP_GUI_HOME = path.join(tmp, "state");
  const cli = require.resolve("../../bin/cli");
  execFileSync(process.execPath, [cli, "new", "demo", "--db", "sqlite"], { cwd: tmp, stdio: "pipe" });
  execFileSync(process.execPath, [cli, "m", "ticket", "-f", "name:string!"], { cwd: root, stdio: "pipe" });
  const server = await gui({ port: "0", chooseFolder: async () => root });
  t.after(() => server.close());
  const browser = await chromium.launch({ channel: "chromium" });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 920 } });
  const base = "http://127.0.0.1:" + server.address().port;
  const notices = [],
    errors = [];
  let shown = 0;
  let claims = 0;
  context.on("request", (req) => {
    if (req.url() === base + "/operations" && req.postDataJSON().action === "claimDesktop") claims++;
  });
  context.on("weberror", (err) => errors.push(err.error().name));
  await context.exposeFunction("captureDesktop", (item) => notices.push(item));
  await context.exposeFunction("captureNativeShow", () => shown++);
  await context.addInitScript(() => {
    window.Notification = new Proxy(Notification, {
      construct(target, args) {
        const native = Reflect.construct(target, args);
        window.captureDesktop({ title: native.title, body: native.body });
        native.addEventListener("show", () => window.captureNativeShow());
        return native;
      },
    });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  const btn = (name) => page.getByRole("button", { name, exact: true }).first();
  // A document load can finish before the builder imports its modules and
  // opens the project, particularly in the background tab. Charge that time
  // to startup, preserving the separate delivery and interaction budgets.
  async function openBuilder(tab, url) {
    if (url) await tab.goto(url, { timeout: 30000 });
    else await tab.reload({ timeout: 30000 });
    await tab.locator("#startup").waitFor({ state: "detached", timeout: 30000 });
  }
  await openBuilder(page, base + "/");
  await btn("Open project").click();
  await btn("Choose folder…").click();
  await btn("Review changes").waitFor();
  const hash = new URL(page.url()).hash;
  const view = (key) => base + "/?view=" + key + hash;
  await openBuilder(page, view("events"));
  const permission = await context.newCDPSession(page);
  const {
    targetInfo: { browserContextId },
  } = await permission.send("Target.getTargetInfo");
  await permission.send("Browser.setPermission", {
    permission: { name: "notifications" },
    setting: "denied",
    origin: base,
    browserContextId,
  });
  await btn("Enable notifications").waitFor({ state: "visible" });
  await openBuilder(page);
  await page
    .getByText(/blocked in this browser/i)
    .first()
    .waitFor();
  assert.equal(claims, 0);
  await permission.send("Browser.setPermission", {
    permission: { name: "notifications" },
    setting: "granted",
    origin: base,
    browserContextId,
  });
  await openBuilder(page);
  assert.equal(await page.evaluate(() => Notification.permission), "granted");
  await btn("Event settings").click();
  await page.getByRole("checkbox", { name: "Successful tasks" }).check({ force: true });
  await btn("Save settings").click();
  await page
    .getByText(/Failed tasks · Successful tasks/)
    .first()
    .waitFor();
  assert.equal(claims, 0);
  await btn("Enable notifications").press("Enter");
  await btn("Disable notifications").waitFor();
  await page.reload();
  await btn("Disable notifications").waitFor();
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "ops-desktop-on.png") });
  const checkControls = async () => {
    const geometry = await page.locator(".ops-options").evaluate((e) => {
      const label = e.querySelector("button:last-child span"),
        range = document.createRange();
      range.selectNodeContents(label);
      return {
        inline: e.offsetTop === e.nextElementSibling.offsetTop,
        height: e.offsetHeight,
        lines: range.getClientRects().length,
        next: e.nextElementSibling.offsetHeight,
      };
    });
    assert.equal(geometry.inline, true);
    assert.equal(geometry.lines, 1);
    assert.equal(geometry.height, geometry.next);
  };
  await checkControls();
  await page.setViewportSize({ width: 768, height: 920 });
  await checkControls();
  await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "ops-desktop-768.png") });
  await page.emulateMedia({ forcedColors: "none" });
  const other = await context.newPage();
  await openBuilder(other, view("files"));
  const verify = async () => {
    await other.getByRole("button", { name: "Verify files", exact: true }).click();
    await other.locator("dialog[open]").getByRole("button", { name: "Run check", exact: true }).click();
    await other.locator("dialog[open]").waitFor({ state: "hidden" });
  };
  await verify();
  await openBuilder(page, view("fields"));
  const eventually = async (check) => {
    for (let i = 0; i < 120; i++) {
      if (check()) return;
      await new Promise((ok) => setTimeout(ok, 100));
    }
    assert.fail("Timed out waiting for desktop channel · " + JSON.stringify({ claims, notices, errors }));
  };
  await eventually(() => notices.length > 0);
  await eventually(() => shown === 1);
  await openBuilder(page, view("events"));
  await page.getByText("File verification · Passed", { exact: true }).first().waitFor();
  await checkControls();
  assert.deepEqual(notices, [{ title: "Kimepop", body: "Successful tasks · 1" }]);
  await page.setViewportSize({ width: 320, height: 900 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  assert.ok(await page.locator(".ops-page").evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
  await btn("Disable notifications").scrollIntoViewIfNeeded();
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "ops-desktop-320.png") });
  await btn("Disable notifications").click();
  await btn("Enable notifications").waitFor();
  await openBuilder(page);
  await btn("Enable notifications").waitFor();
  const before = claims;
  await verify();
  await new Promise((ok) => setTimeout(ok, 5600));
  assert.equal(claims, before);
  assert.equal(notices.length, 1);
  await btn("Enable notifications").click();
  await btn("Disable notifications").waitFor();
  await permission.send("Browser.setPermission", {
    permission: { name: "notifications" },
    setting: "denied",
    origin: base,
    browserContextId,
  });
  await page
    .getByText(/blocked in this browser/i)
    .first()
    .waitFor();
  await btn("Enable notifications").waitFor();
  assert.equal(await btn("Enable notifications").isDisabled(), true);
  assert.deepEqual(errors, []);
});
