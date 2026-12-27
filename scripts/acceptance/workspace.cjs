const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path"),
  fs = require("node:fs"),
  os = require("node:os");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");
test(
  "fictional workspace preserves scale, owners, references and contracts",
  { timeout: 1800000 },
  async (t) => {
    const { scale } = await import("../../examples/regulatory/design.mjs");
    const { plan } = await import("../../gui/web/design.mjs");
    const design = scale();
    assert.deepEqual(design, scale());
    assert.equal(design.modules.length, 122);
    const a = design.architecture;
    assert.equal(a.services.length, 11);
    assert.equal(a.services.flatMap((s) => s.domains).length, 37);
    assert.equal(a.integrations.length, 10);
    plan(design);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-scale-"));
    if (process.env.KP_KEEP_SCALE) fs.writeFileSync(process.env.KP_KEEP_SCALE, dir);
    else t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, "input.json"), JSON.stringify(design));
    const cli = process.env.KIMEPOP_GO,
      env = { ...process.env, GOWORK: "off" };
    function run(cwd, cmd, ...args) {
      const start = performance.now();
      try {
        return execFileSync(cmd, args, { cwd, env, stdio: "pipe", timeout: 300000 });
      } catch (e) {
        console.log(e.stderr?.toString().slice(0, 600), e.stdout?.toString().slice(-450));
        throw e;
      } finally {
        console.log(
          path.basename(cwd),
          path.basename(cmd),
          args[0],
          Math.round(performance.now() - start) + "ms",
        );
      }
    }
    const server = await require("../../gui/server")({
      port: "0",
      chooseFolder: async () => path.join(dir, design.name),
    });
    t.after(() => server.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1120, height: 780 } });
    page.on("pageerror", (e) => console.log("page", e.message));
    page.setDefaultTimeout(15000);
    await page.goto("http://127.0.0.1:" + server.address().port + "/?view=schema");
    const b = (name) => page.getByRole("button", { name, exact: true });
    await b("Save design").waitFor();
    await page.locator("#upload").setInputFiles(path.join(dir, "input.json"));
    await page.getByRole("dialog").getByRole("button", { name: "Open design", exact: true }).click();
    const dl = page.waitForEvent("download");
    await b("Save design").click();
    await (await dl).saveAs(path.join(dir, "saved.json"));
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "saved.json")));
    assert.deepEqual(saved.architecture, a);
    assert.deepEqual(saved.modules, design.modules);
    run(dir, cli, "build-design", "saved.json", "-o", "output.zip");
    run(dir, "unzip", "-q", "output.zip");
    const root = path.join(dir, design.name);
    console.log("root", fs.readdirSync(root).slice(0, 17));
    await b("Open project").click();
    await b("Choose folder…").click({ timeout: 120000 });
    await page.getByRole("button", { name: "Architecture", exact: true }).first().waitFor({ timeout: 60000 });
    await page.getByRole("button", { name: "Architecture", exact: true }).first().click();
    await page.getByText(a.project.name, { exact: true }).first().waitFor({ timeout: 30000 });
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "scale.png") });
    for (const s of a.services) {
      const member = path.join(root, "services", s.name);
      assert.ok(fs.existsSync(path.join(member, "internal/modules/registry_gen.go")));
      run(member, cli, "doctor");
      run(member, "go", "mod", "verify");
      run(member, "go", "build", "./...");
      run(member, "go", "vet", "./...");
      run(member, "go", "test", "-race", "-count=1", "./...");
    }
    const failures = [];
    for (const s of a.services) {
      try {
        run(path.join(root, "services", s.name), cli, "doctor", "--strict");
      } catch {
        failures.push(s.name);
      }
    }
    assert.deepEqual(failures, [], "strict source review failed");
  },
);
