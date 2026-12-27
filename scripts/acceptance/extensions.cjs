const { test } = require("node:test");
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  net = require("node:net");
const { generateKeyPairSync, sign } = require("node:crypto");
const { execFileSync, spawn } = require("node:child_process");
const { once } = require("node:events");
test("signed data and geographic packages generate an independent API", { timeout: 480000 }, async (t) => {
  const cli = process.env.KIMEPOP_GO;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-pack-"));
  if (process.env.KP_KEEP_PACK) fs.writeFileSync(process.env.KP_KEEP_PACK, dir);
  else t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const env = { HOME: os.homedir(), PATH: process.env.PATH, GOWORK: "off" };
  const trust = JSON.stringify({
    publisher: publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("base64"),
  });
  let cwd = dir;
  const run = (cmd, ...args) =>
    execFileSync(cmd, args, {
      cwd,
      env: cmd === cli ? { ...env, KIMEPOP_EXTENSION_KEYS: trust } : env,
      stdio: "pipe",
      timeout: 180000,
    });
  run(cli, "new", "catalog", "--db", "sqlite");
  cwd = path.join(dir, "catalog");
  const bundle = (raw) => ({
    key: "publisher",
    manifest: raw.toString("base64"),
    signature: sign(null, Buffer.concat([Buffer.from("kimepop-extension-v1\0"), raw]), privateKey).toString(
      "base64",
    ),
  });
  const bind = async (extension, upgrade) => {
    const previous = process.env.KIMEPOP_EXTENSION_KEYS;
    process.env.KIMEPOP_EXTENSION_KEYS = trust;
    const host = await require("../../gui/server")({ port: "0", chooseFolder: async () => cwd });
    const browser = await require("playwright").chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1120, height: 780 } });
      page.setDefaultTimeout(12500);
      const button = (name) => page.getByRole("button", { name, exact: true }).first();
      const base = "http://127.0.0.1:" + host.address().port;
      await page.goto(base + "/");
      await button("Open project").click();
      await button("Choose folder…").click();
      await button("Review changes").waitFor();
      await page.goto(base + "/?view=plugins" + new URL(page.url()).hash);
      const lock = path.join(cwd, ".kimepop/extensions.lock.json");
      const original = fs.readFileSync(lock);
      if (upgrade) {
        await button("Add extension").click();
        await page.locator("dialog input[type=file]").setInputFiles(upgrade);
        const confirm = (name) =>
          page.locator("dialog[open]").last().getByRole("button", { name, exact: true }).click();
        await confirm("Verify bundle");
        await page.getByText("New optional fields", { exact: true }).waitFor({ timeout: 30000 });
        await page.getByText("followUp", { exact: true }).waitFor();
        assert.deepEqual(fs.readFileSync(lock), original);
        await confirm("Upgrade extension");
        await button("Reopen project").click({ timeout: 45000 });
        await button("Bind " + extension).waitFor();
        assert.equal(JSON.parse(fs.readFileSync(lock))[extension].version, "v1.1.0");
        assert.ok(await button("Remove " + extension).isDisabled());
        return;
      }
      for (const op of ["Disable", "Enable"]) {
        await button(op + " " + extension).click({ timeout: 4500 });
        const confirm = page.locator("dialog[open]").last();
        await confirm.getByRole("button", { name: op + " extension", exact: true }).click();
        await button("Reopen project").click({ timeout: 30000 });
        await button((op === "Disable" ? "Enable " : "Disable ") + extension).waitFor();
        if (op === "Disable") {
          assert.ok(JSON.parse(fs.readFileSync(lock))[extension].disabled);
          assert.equal(await button("Bind " + extension).count(), 0);
          assert.throws(() => run(cli, "extension", "bind", extension, "disabled"));
        } else assert.deepEqual(fs.readFileSync(lock), original);
      }
      await button("Bind " + extension).click();
      const field = page.getByLabel("New module name", { exact: true });
      await field.fill("bad/path");
      await button("Review binding").click();
      await page
        .getByRole("alert")
        .filter({ hasText: /letters and digits/i })
        .waitFor();
      await field.fill(extension);
      await button("Review binding").click();
      const dialog = page.locator("dialog[open]").last();
      await dialog
        .getByText("internal/modules/" + extension + "/" + extension + ".spec.json", { exact: true })
        .waitFor();
      assert.ok(!fs.existsSync(path.join(cwd, "internal/modules", extension)));
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "binding-" + extension + ".png") });
      for (const [width, height, size] of [
        [1807, 1315, 16],
        [1120, 780, 16],
        [768, 900, 16],
        [320, 740, 16],
        [320, 740, 32],
      ]) {
        await page.setViewportSize({ width, height });
        await page.evaluate((n) => (document.documentElement.style.fontSize = n + "px"), size);
        assert.equal(
          await page.evaluate(() => getComputedStyle(document.documentElement).fontSize),
          size + "px",
        );
        assert.ok(
          await dialog.evaluate((e) =>
            [e, e.querySelector(".body"), e.querySelector("footer")].every(
              (x) => x.scrollWidth <= x.clientWidth + 1,
            ),
          ),
          "review width " + width + " text " + size,
        );
        if (width === 320 && size === 32 && process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, "binding-" + extension + "-320.png"),
          });
      }
      await button("Create module").press("Enter");
      await page.setViewportSize({ width: 1120, height: 780 });
      await page.evaluate(() => document.documentElement.style.removeProperty("font-size"));
      await button("Reopen project").click({ timeout: 30000 });
      await button("Bind " + extension).waitFor();
      assert.ok(await button("Remove " + extension).isDisabled());
      assert.ok(await button("Disable " + extension).isDisabled());
      await page
        .getByText(" · Imported by " + extension, { exact: true })
        .first()
        .waitFor();
      const spec = JSON.parse(
        fs.readFileSync(path.join(cwd, "internal/modules", extension, extension + ".spec.json")),
      );
      assert.deepEqual(spec.imports, ["extension:" + extension]);
      await button("Bind " + extension).click();
      await field.fill(extension);
      await button("Review binding").click();
      await page
        .getByRole("alert")
        .filter({ hasText: /new module name/i })
        .waitFor();
    } finally {
      await browser.close();
      await host.close();
      if (previous === undefined) delete process.env.KIMEPOP_EXTENSION_KEYS;
      else process.env.KIMEPOP_EXTENSION_KEYS = previous;
    }
  };
  for (const name of ["inspection", "district"]) {
    const raw = fs.readFileSync(path.join(__dirname, "../../examples/extensions", name + ".json"));
    const file = path.join(dir, name + ".json");
    fs.writeFileSync(
      file,
      JSON.stringify({ ...bundle(raw), manifest: Buffer.from("{}").toString("base64") }),
    );
    assert.throws(() => run(cli, "add", file), /untrusted/);
    fs.writeFileSync(file, JSON.stringify(bundle(raw)));
    run(cli, "add", file);
    if (process.env.KP_BIND_GUI === "1") await bind(name);
    else run(cli, "extension", "bind", name, name);
    assert.throws(() => run(cli, "remove", name));
  }
  run(cli, "extension", "test");
  run(cli, "doctor");
  const source = path.join(cwd, "internal/modules/inspection/hooks.go");
  const hook = fs.readFileSync(source);
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  server.close();
  const base = "http://127.0.0.1:" + port;
  let proc;
  const stop = async () => {
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      const end = once(proc, "exit");
      proc.kill();
      await end;
    }
  };
  t.after(stop);
  const start = async () => {
    run("go", "build", "-o", "../catalog-api", ".");
    proc = spawn("../catalog-api", [], {
      cwd,
      stdio: "ignore",
      env: {
        ...env,
        HOST: "127.0.0.1",
        PORT: String(port),
        AUTH_MODE: "dev",
        APP_ENV: "development",
        DB_DRIVER: "sqlite",
        DATABASE_URL: path.join(dir, "store.db"),
      },
    });
    for (let i = 0; i < 150; i++) {
      assert.equal(proc.exitCode, null);
      try {
        if ((await fetch(base + "/health")).ok) return;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    throw Error("catalog did not start");
  };
  const api = async (method, url, status, body) => {
    const response = await fetch(base + "/api/v1/" + url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    console.log(method, url.split("?")[0], response.status, result.error?.code || "");
    assert.ok([status].flat().includes(response.status), JSON.stringify(result.error));
    return result.data;
  };
  await start();
  assert.equal((await api("GET", "districts/locate?longitude=2&latitude=3", 200)).inside, true);
  assert.equal((await api("GET", "districts/locate?longitude=10&latitude=2", 200)).inside, false);
  await api("GET", "districts/locate?longitude=180.1&latitude=3", [400, 422]);
  await api("GET", "districts/locate?longitude=2&latitude=3&latitude=4", 400);
  const record = await api("POST", "inspections", 201, { site: "warehouse", finding: "damaged cover" });
  const url = "inspections/" + record.inspectionId;
  await api("PATCH", url + "/status", 422, { status: "ready" });
  await api("PATCH", url, 200, { remedy: "cover replaced" });
  await api("PATCH", url + "/status", 200, { status: "ready" });
  await api("PATCH", url + "/status", 403, { status: "closed" });
  await stop();
  const pack = fs.readFileSync(path.join(__dirname, "../../examples/extensions/inspection.json"), "utf8");
  const upgrade = path.join(dir, "upgrade.json");
  const lock = path.join(cwd, ".kimepop/extensions.lock.json");
  const old = fs.readFileSync(lock);
  const newer = pack.replace('"v1.0.0"', '"v1.1.0"');
  const signed = (value) => JSON.stringify(bundle(Buffer.from(value)));
  fs.writeFileSync(upgrade, signed(newer.replace('"remedy": "string"', '"remedy": "integer"')));
  assert.throws(() => run(cli, "extension", "upgrade", upgrade));
  assert.deepEqual(fs.readFileSync(lock), old);
  fs.writeFileSync(
    upgrade,
    signed(newer.replace('"remedy": "string"', '"remedy": "string", "followUp": "text"')),
  );
  if (process.env.KP_BIND_GUI === "1") await bind("inspection", upgrade);
  else run(cli, "extension", "upgrade", upgrade);
  run(cli, "upgrade", "--allow-dirty");
  run(cli, "generate");
  run(cli, "generate");
  assert.deepEqual(fs.readFileSync(source), hook);
  await start();
  const restored = await api("GET", url, 200);
  assert.equal(restored.status, "ready");
  assert.equal(restored.remedy, "cover replaced");
  assert.equal((await api("PATCH", url, 200, { followUp: "verified" })).followUp, "verified");
  assert.equal((await api("GET", url, 200)).followUp, "verified");
  await stop();
  run("go", "mod", "verify");
  run("go", "build", "./...");
  run("go", "vet", "./...");
  run("go", "test", "-race", "-count=1", "./...");
});
