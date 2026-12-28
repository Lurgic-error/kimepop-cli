const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomBytes, createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { host } = require("../fixtures/source-history.cjs");
const { controls, button } = require("../fixtures/operation-controls.cjs");

const bytes = Buffer.from("Synthetic field log\n");

async function server(t, mode, { customDocumentation = false } = {}) {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-op-files-")));
  const root = path.join(parent, "desk");
  const prev = process.env;
  let app;
  t.after(async () => {
    await app?.close();
    process.env = prev;
    fs.rmSync(parent, { recursive: true, force: true });
  });
  process.env = {
    ...prev,
    AUTH_MODE: mode,
    NODE_ENV: "test",
    APP_ENV: "development",
    LOG_LEVEL: "silent",
    JWT_SECRET: randomBytes(32).toString("hex"),
    KIMEPOP_GUI_HOME: path.join(parent, "state"),
    DB_DRIVER: "sqlite",
    DATABASE_URL: path.join(parent, "data.db"),
  };
  const cli = require.resolve("../../bin/cli");
  const run = (cwd, ...args) => execFileSync(process.execPath, args, { cwd, stdio: "pipe", timeout: 60000 });
  run(parent, cli, "new", "desk", "--db", "sqlite");
  run(root, cli, "m", "product", "-f", "name:string!", "--files");
  run(root, cli, "m", "voucher", "-f", "name:string!,receipt:file");
  run(root, "src/db.js", "migrate");
  if (customDocumentation) {
    // A service can mount its own OpenAPI endpoint. Keep the generated
    // service running while the conventional /docs.json is unavailable.
    const file = path.join(root, "src/app.js");
    const source = fs.readFileSync(file, "utf8");
    const changed = source.replace(
      '["/docs.json", "/openapi.json"]',
      '["/service-contract.json", "/openapi.json"]',
    );
    assert.ok(source !== changed);
    fs.writeFileSync(file, changed);
  }
  app = await host(root);
  const context = await controls(t, app);
  const { page, dialog, observe, open, press } = context;
  const status = () => app.request("/operations", { action: "status" });
  // Run history also contains “Start server” while shutdown is in progress.
  // Only the actionable command in the live panel confirms the transition.
  const commands = page.locator("section > header").filter({
    has: page.getByRole("heading", { name: "Local server", exact: true }),
  });
  await open("server", "Start server");
  await press("Start server", commands);
  await observe("start", () => press("Start server", dialog));
  await button(commands, "Stop server").waitFor({ timeout: 75000 });
  const { server } = await status();
  assert.equal(server.status, "Running");
  assert.match(server.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const { origin } = server;
  if (customDocumentation) {
    assert.equal((await fetch(origin + "/service-contract.json")).status, 200);
    assert.notEqual((await fetch(origin + "/docs.json")).status, 200);
    assert.ok(!server.swagger);
    await observe(
      "describe",
      () => context.enter("Documentation", "docs", page.locator(".ops-page")),
      "/admin",
    );
    await page.locator(".adm-docs").waitFor();
    await context.shot("custom-api-docs");
  }
  await open("files", "Upload file");
  await press("Upload file");
  const upload = dialog.locator('input[type="file"]');
  await press("Store file", dialog);
  await dialog.getByText(/Choose one nonempty file/).waitFor();
  if (process.env.KP_EVIDENCE)
    await dialog.screenshot({ path: path.join(process.env.KP_EVIDENCE, "workspace-upload.png") });
  assert.ok(
    await upload.evaluate((f) => {
      const hints = (f.getAttribute("aria-describedby") || "")
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent)
        .join(" ");
      return (
        document.activeElement === f &&
        f.getAttribute("aria-invalid") === "true" &&
        hints.includes("Choose one nonempty file") &&
        hints.includes("Text (.txt)")
      );
    }),
    "The file field must receive focus with its formats and correction",
  );
  await upload.setInputFiles({ name: "untitled.csv", mimeType: "text/csv", buffer: bytes });
  await press("Store file", dialog);
  await dialog.getByText(/allowed formats/).waitFor();
  assert.equal((await status()).files.length, 0);
  await press("Remove file", dialog);
  assert.equal(await upload.getAttribute("aria-invalid"), null);
  assert.match(await upload.getAttribute("aria-describedby"), /^formats-/);
  const source = path.join(parent, "sample.txt");
  fs.writeFileSync(source, bytes, { flag: "wx", mode: 0o600 });
  const pick = async (activate) => {
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), activate()]);
    assert.equal(chooser.isMultiple(), false);
    assert.ok(await upload.evaluate((el, selected) => el === selected, chooser.element()));
    await chooser.setFiles(source);
    const meta = dialog.locator(".ops-file");
    await meta.getByText("sample.txt", { exact: true }).waitFor();
    assert.ok((await meta.innerText()).includes("text/plain · " + bytes.length + " bytes"));
  };
  await pick(() => upload.click());
  await press("Remove file", dialog);
  assert.equal(await upload.inputValue(), "");
  assert.ok(await upload.evaluate((el) => el === document.activeElement));
  await pick(() => upload.press("Enter"));
  await observe("upload", () => press("Store file", dialog));
  await button(page, "Attach to record").waitFor();
  const [file] = (await status()).files;
  assert.equal(file.sha256, createHash("sha256").update(bytes).digest("hex"));
  async function stop() {
    await open("server", "Stop server");
    await press("Stop server", commands);
    const request = await observe("stop", () => press("Stop server", dialog));
    await button(commands, "Start server").waitFor({ timeout: 30000 });
    const final = await status();
    assert.equal(final.server.status, "Stopped");
    assert.equal(final.runs.find((run) => run.id === request.id && run.kind === "stop")?.status, "Passed");
    assert.deepEqual(context.errors, []);
  }
  return { ...context, status, app, origin, file, stop };
}

test(
  "anonymous attachment actions return to sign-in and do not read or write record data",
  {
    timeout: 140000,
    skip: process.env.KP_OPERATIONS_LIVE !== "1",
  },
  async (t) => {
    const { page, dialog, open, press, enter, observe, requestFor, status, stop } = await server(t, "jwt", {
      customDocumentation: true,
    });
    const seen = [];
    page.on("request", (r) => {
      for (const action of ["upload", "record-files", "record-download", "reference-save"])
        if (requestFor(r, action, "/admin")) seen.push(action);
    });
    const needLogin = async (name) => {
      await observe("describe", () => press(name), "/admin");
      const feedback = page.locator(".ops-message");
      await enter("Sign in", "users", feedback);
      await open("files", "Browse attachments");
    };
    await needLogin("Browse attachments");
    await needLogin("Attach to record");
    await press("Grant access");
    await dialog.getByLabel("Record ID", { exact: true }).fill("synthetic-voucher");
    await dialog.getByLabel("User ID", { exact: true }).fill("fixture-subject");
    await observe("link", () => press("Grant access", dialog));
    await needLogin("Save reference");
    await press("Revoke access");
    await observe("unlink", () => press("Revoke access", dialog));
    assert.ok(!(await status()).files[0].grant);
    assert.equal((await status()).files[0].retained, true);
    await open("events", "Event settings");
    await press("Event settings");
    const toggle = dialog.getByRole("checkbox", { name: "Domain events" });
    if (!(await toggle.isChecked())) await toggle.press("Space");
    await observe("notify", () => press("Save settings", dialog));
    await dialog.waitFor({ state: "hidden" });
    assert.ok((await status()).recoverySince);
    await observe("describe", () => press("Recover events"), "/admin");
    await observe("describe", () => enter("Open users", "users", page.locator(".ops-message")), "/admin");
    assert.equal((await status()).inbox.filter((entry) => entry.kind === "domain").length, 0);
    assert.deepEqual(seen, []);
    await stop();
  },
);

test(
  "server shortcuts, lost attachment and failed file reads reconcile one stored copy",
  {
    timeout: 160000,
    skip: process.env.KP_OPERATIONS_LIVE !== "1",
  },
  async (t) => {
    const {
      page,
      dialog,
      open,
      press,
      enter,
      observe,
      dropRead,
      copied,
      requestFor,
      close,
      shot,
      status,
      app,
      origin,
      file,
      stop,
    } = await server(t, "dev");
    await open("server", "Copy address");
    await copied(button(page, "Copy address"), origin);
    await enter("Test API", "api");
    await page.getByRole("heading").first().waitFor();
    const api = origin + "/api/v1/products";
    const response = await fetch(api, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Synthetic" }),
    });
    assert.equal(response.status, 201);
    const recordId = (await response.json()).data.productId;
    assert.ok(recordId);
    await open("files", "Browse attachments");
    const item = page.locator(".ops-item").filter({ hasText: "sample.txt" });
    await press("Details", item);
    await copied(button(dialog, "Copy file ID"), file.id);
    await copied(button(dialog, "Copy checksum"), file.sha256);
    await close();
    const files = [];
    page.on("download", (d) => files.push(d));
    const offline = await dropRead("download");
    await press("Download", item);
    const msg = page.locator(".ops-message");
    await button(msg, "Refresh").waitFor();
    await offline();
    assert.equal(files.length, 0);
    await observe("status", () => press("Refresh", msg));
    const download = async (trigger) => {
      const [out] = await Promise.all([page.waitForEvent("download"), trigger.press("Enter")]);
      assert.equal(out.suggestedFilename(), "sample.txt");
      assert.deepEqual(fs.readFileSync(await out.path()), bytes);
    };
    await download(button(item, "Download"));
    await press("Attach to record", item);
    await dialog.getByLabel("Record ID", { exact: true }).fill(recordId);
    const pending = [];
    await page.route(app.origin + "/admin", async (route) => {
      if (!requestFor(route.request(), "upload", "/admin")) return route.fallback();
      const { id, sha256, fileId } = route.request().postDataJSON();
      pending.push(id);
      assert.equal(sha256, file.sha256);
      assert.equal(fileId, file.id);
      const actual = await route.fetch();
      assert.equal(actual.status(), 200);
      await route.abort("failed");
    });
    await press("Attach file", dialog);
    await button(msg, "Check status").waitFor();
    const active = await observe("status", () => press("Check status", msg), "/admin");
    assert.deepEqual(pending, [active.id]);
    await msg.getByText("Attachment saved.", { exact: true }).waitFor();
    await page.reload();
    await press("Browse attachments");
    await dialog.getByLabel("Record ID", { exact: true }).fill(recordId);
    const reviewed = await observe("record-files", () => press("Find attachments", dialog), "/admin");
    assert.equal(reviewed.recordId, recordId);
    const result = await fetch(api + "/" + recordId + "/files");
    assert.equal(result.status, 200);
    const saved = (await result.json()).data;
    assert.equal(saved.length, 1);
    assert.equal(saved[0].sha256, file.sha256);
    await copied(button(dialog, "Copy file ID"), saved[0].fileId);
    await download(button(dialog, "Download attachment"));
    assert.equal(files.length, 2);
    require("../../scripts/acceptance/control-receipt.cjs").confirm("record-file");
    await shot("actual-file");
    await close();
    assert.equal((await status()).files.length, 1);
    assert.equal(pending.length, 1);
    await stop();
  },
);
