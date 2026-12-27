const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");

test(
  "Thirteen owners and 25 modules in one service survive a GUI, CLI and source round trip",
  { timeout: 900000 },
  async (t) => {
    const { moduleSpec, field, plan } = await import("../../gui/web/design.mjs");
    const { architectureFor } = await import("../../gui/web/project-model.mjs");
    const d = {
      version: 1,
      name: "registry",
      database: "sqlite",
      nodeDatabase: "sqlite",
      enterprise: false,
      runtime: "go",
      modules: [],
    };
    for (let i = 0; i < 13; i++)
      for (let j = 0; j < (i ? 1 : 25); j++) {
        const m = {
          ...moduleSpec("record" + j),
          fields: [field("label", "string", true)],
          statuses: ["draft", "saved"],
        };
        if (i) m.service = "office" + i;
        else if (j) m.fields.push({ ...field("parentId", "ref", true), arg: "record0" });
        d.modules.push(m);
      }
    d.architecture = architectureFor(d);
    plan(d);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-expanded-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const root = path.join(dir, d.name);
    const host = await require("../../gui/server")({ port: 0, chooseFolder: async () => root });
    t.after(() => host.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1340, height: 860 } });
    const origin = "http://127.0.0.1:" + host.address().port;
    await page.goto(origin + "/?view=schema");
    const b = (name) => page.getByRole("button", { name, exact: true });
    await b("Save design").waitFor();
    await page
      .locator("#upload")
      .setInputFiles({
        name: "expanded.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(d)),
      });
    await page.getByRole("dialog").getByRole("button", { name: "Open design", exact: true }).click();
    const download = page.waitForEvent("download");
    await b("Save design").click();
    await (await download).saveAs(path.join(dir, "design.json"));
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "design.json")));
    assert.deepEqual(saved.architecture, d.architecture);
    assert.deepEqual(saved.modules, d.modules);
    const run = (cwd, cmd, ...args) =>
      execFileSync(cmd, args, {
        cwd,
        env: { ...process.env, GOWORK: "off" },
        timeout: 360000,
        stdio: "pipe",
      });
    run(dir, process.env.KIMEPOP_GO, "build-design", "design.json", "-o", "expanded.zip");
    run(dir, "unzip", "-q", "expanded.zip");
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "services.json")));
    assert.equal(manifest.services.length, 13);
    assert.equal(manifest.services.find((m) => m.name === d.name).owns.length, 25);
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(root, "project.kimepop.json"))),
      saved.architecture,
    );
    await b("Open project").click();
    const project = page.waitForResponse((r) => r.url() === origin + "/project", { timeout: 90000 });
    await b("Choose folder…").click();
    const source = await (await project).json();
    assert.equal(source.services.length, 13);
    const api = async (url, data) => {
      const res = await fetch(origin + url, {
        method: "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          "X-Kimepop-Session": new URL(page.url()).hash.slice(9),
        },
        body: JSON.stringify(data),
      });
      assert.equal(res.status, 200, url);
      return res.json();
    };
    const graph = await api("/architecture", { revision: source.revision });
    assert.deepEqual(graph.architecture, saved.architecture);
    for (const service of manifest.services) {
      const member = path.join(root, "services", service.name);
      for (const name of service.owns) {
        const m = saved.modules.find((m) => m.name === name && (m.service || d.name) === service.name);
        assert.ok(m);
        const spec = JSON.parse(
          fs.readFileSync(path.join(member, "internal/modules", name, name + ".spec.json")),
        );
        assert.deepEqual(Object.keys(spec.fields).sort(), m.fields.map((f) => f.name).sort());
        if (m.fields.length > 1) assert.ok(JSON.stringify(spec.fields.parentId).includes("record0"));
        assert.ok(JSON.stringify(spec).includes("draft") && JSON.stringify(spec).includes("saved"));
      }
      run(member, "go", "build", "./...");
      console.log("Built", service.name, service.owns.length);
    }
  },
);
