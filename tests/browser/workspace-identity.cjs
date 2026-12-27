const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { randomBytes } = require("node:crypto");
const setup = require("../workspace-fixture.cjs");
const gui = require("../../gui/server");
const { browserType } = require("./fixture-engine.cjs");

async function member(workspace, name) {
  const { revision } = await workspace.read();
  const { session } = await workspace.request("/service", { revision, name });
  const request = (route, data, code) => workspace.request(route, data, code, session);
  return { session, request, project: await request("/project", {}) };
}

function isolated(t) {
  const before = { ...process.env };
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kp-member-"));
  process.env.KIMEPOP_GUI_HOME = home;
  t.after(() => {
    fs.rmSync(home, { recursive: true, force: true });
    for (const key in process.env) if (!Object.hasOwn(before, key)) delete process.env[key];
    Object.assign(process.env, before);
  });
  for (const key of [
    "KIMEPOP_IAM_ORIGIN",
    "JWT_SECRET_FILE",
    "KIMEPOP_TENANT_MODE",
    "KIMEPOP_ACCOUNT_POLICY",
  ])
    delete process.env[key];
  Object.assign(process.env, { AUTH_MODE: "jwt", JWT_SECRET: "", DATABASE_URL: "", DB_DRIVER: "sqlite" });
}

test("a changing workspace owner invalidates a pending setup read even when source is unchanged", async () => {
  const setupStatus = require("../../gui/setup-status");
  const design = { runtime: "go", name: "vendors", database: "sqlite" };
  let owner = "catalog";
  const revision = "same";
  const ctx = {
    read: () => ({ design, revision, membership: { owner } }),
    settings: { snapshot: () => ({ revision: "settings" }) },
    env: () => ({}),
  };
  const admin = async () => {
    const observed = { revision, membership: { owner }, iam: false, issuers: [], modules: [] };
    owner = "identity";
    return observed;
  };
  await assert.rejects(
    setupStatus(ctx, { action: "setup", revision }, admin, () => ({ status: "Stopped" })),
    /project changed/i,
  );
});

for (const [runtime, placement, owner] of [
  ["go", "standalone", "identity"],
  ["node", "embedded", "catalog"],
]) {
  test(
    runtime + " consumer respects " + placement + " ownership through both folder entry points",
    async (t) => {
      isolated(t);
      const ws = await setup(t, runtime, placement);
      const consumer = await member(ws, "vendors");
      const direct = await gui({
        port: "0",
        chooseFolder: async () => path.join(ws.root, "services/vendors"),
      });
      t.after(() => direct.close());
      const origin = "http://127.0.0.1:" + direct.address().port;
      let token = "";
      async function request(route, data, code = 200) {
        const r = await fetch(origin + route, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: origin, "X-Kimepop-Session": token },
          body: JSON.stringify(data),
        });
        assert.equal(r.status, code, route);
        return code === 200 ? r.json() : r.text();
      }
      token = (await request("/choose", {})).session;
      const snapshot = await ws.read();
      for (const read of [consumer.request, request]) {
        const { revision, design, membership } = await read("/project", {});
        assert.deepEqual(membership, { owner });
        const input = { task: "add-iam", revision, design, membership: null, consumerCatalog: [] };
        const refusal = await read("/review", input, 422);
        assert.ok(refusal.includes(owner));
        await read("/service", { name: owner, revision: snapshot.revision }, 403);
        const state = await read("/database", { action: "setup", revision });
        assert.deepEqual(state.membership, { owner });
        assert.equal(state.canConnect, false);
      }
      assert.equal((await ws.read()).revision, snapshot.revision);
      const file = path.join(ws.root, "services.json");
      const saved = fs.readFileSync(file);
      const broken = JSON.parse(saved);
      broken.services.find((s) => s.name === "vendors").database = "mysql";
      fs.writeFileSync(file, JSON.stringify(broken));
      try {
        const { revision, design, membership } = await request("/project", {});
        assert.deepEqual(membership, { invalid: true });
        await request("/review", { revision, design, task: "add-iam" }, 422);
      } finally {
        fs.writeFileSync(file, saved);
      }
      assert.deepEqual((await request("/project", {})).membership, { owner });
    },
  );
}

test("an IAM review from an independent folder cannot be applied after it becomes a workspace member", async (t) => {
  isolated(t);
  const ws = await setup(t, "node", "standalone");
  const file = path.join(ws.root, "services.json");
  const saved = fs.readFileSync(file);
  const folder = path.join(ws.root, "services/vendors");
  fs.unlinkSync(file);
  const app = require("../../gui/project")(folder, [process.execPath, require.resolve("../../bin/cli")]);
  const snapshot = app.read();
  assert.equal(snapshot.membership, undefined);
  const plan = await app.review(snapshot.revision, snapshot.design, "add-iam");
  fs.writeFileSync(file, saved);
  assert.throws(
    () => app.apply(plan.id),
    (error) => error.beforeWrite && /workspace/.test(error.message),
  );
  assert.equal(app.read().revision, snapshot.revision);
  assert.equal((await ws.read()).services.filter((s) => s.identity).length, 1);
});

test("member source editing cannot assign IAM ownership through a module domain", async (t) => {
  isolated(t);
  const ws = await setup(t, "node");
  const { request, project, session } = await member(ws, "vendors");
  const { design, revision } = project;
  assert.deepEqual(project.membership, { owner: null });
  await request("/review", { revision, design, task: "add-iam" }, 422);
  const forged = structuredClone(design);
  forged.modules[0].domain = "iam";
  await request("/review", { revision, design: forged, task: "generate" }, 422);
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const guide = page.locator(".setup-guide");
  await page.goto(ws.origin + "/?view=setup#project=" + session);
  await guide.getByRole("button", { name: "Choose account setup" }).waitFor();
  assert.doesNotMatch(await guide.innerText(), /Add IAM|Export standalone/);
  const plan = await ws.review(await ws.read(), { operation: "embedded", name: "catalog" });
  await ws.apply(plan);
  assert.equal((await request("/project", {})).membership.owner, "catalog");
  const { membership } = await request("/database", { action: "setup", revision });
  assert.equal(membership.owner, "catalog");
  await guide.getByRole("button", { name: "Refresh status" }).click();
  await guide.getByRole("button", { name: /Where accounts live.*catalog/ }).click();
  await page.locator(".identity-mode").waitFor();
  assert.match(await page.locator(".identity-mode").innerText(), /catalog/);
  const original = path.join(ws.root, "services.json");
  const moved = path.join(ws.root, "saved.json");
  fs.renameSync(original, moved);
  try {
    assert.deepEqual((await request("/project", {})).membership, { invalid: true });
    await request("/review", { revision, design, task: "add-iam" }, 422);
  } finally {
    fs.renameSync(moved, original);
  }
});

test("a named IAM service from another workspace is not a candidate even with matching test credentials", async (t) => {
  isolated(t);
  const ws = await setup(t, "go", "standalone");
  const data = path.join(path.dirname(ws.root), "copy");
  fs.cpSync(ws.root, data, { recursive: true });
  const key = randomBytes(48).toString("hex");
  const admin = require("../../gui/admin");
  const make = (workspace, name, port) => {
    const root = path.join(workspace, "services", name);
    const { read } = require("../../gui/project")(root, [process.env.KIMEPOP_GO || "kimepop-go"]);
    const database = path.join(root, "app.db");
    fs.writeFileSync(database, "");
    return admin({
      root,
      read,
      stateDir: path.join(workspace, "private", name),
      origin: () => "http://127.0.0.1:" + port,
      env: () => ({
        AUTH_MODE: "jwt",
        JWT_SECRET: key,
        JWT_ISSUER: "test",
        JWT_AUDIENCE: "test",
        DATABASE_URL: database,
      }),
    });
  };
  make(data, "identity", 3184);
  const describe = make(ws.root, "vendors", 3185);
  const addresses = async () => (await describe({ action: "describe" })).issuers.map((i) => i.address);
  assert.deepEqual(await addresses(), []);
  make(ws.root, "identity", 3186);
  assert.deepEqual(await addresses(), ["http://127.0.0.1:3186"]);
});

test(
  "the consumer names the workspace owner and offers setup only through the authorized workspace",
  { timeout: 120000 },
  async (t) => {
    isolated(t);
    const ws = await setup(t, "node", "embedded");
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    page.setDefaultTimeout(12000);
    if (process.env.KP_MEMBER_AXE) await page.addInitScript({ path: require.resolve("axe-core/axe.min.js") });
    const errors = [];
    const writes = [];
    page.on("pageerror", () => errors.push("Unexpected script error"));
    page.on("request", (r) => {
      if (["/review", "/apply", "/identity"].includes(new URL(r.url()).pathname)) writes.push(r.method());
    });
    const editor = page.locator("#editor");
    const btn = (name, root = editor) => root.getByRole("button", { name, exact: true }).first();
    const capture = async (name) => {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      assert.equal(await editor.evaluate((e) => e.scrollWidth > e.clientWidth + 1), false);
      const layout = await editor.evaluate((root) => {
        const errors = [];
        for (const item of root.querySelectorAll("#module section, #module section > header button")) {
          const style = getComputedStyle(item);
          if (
            new Set(["Top", "Right", "Bottom", "Left"].map((side) => style["border" + side + "Width"])).size >
            1
          )
            errors.push("Uneven border on " + item.tagName);
        }
        for (const group of root.querySelectorAll("#module .console-actions")) {
          const controls = [...group.querySelectorAll("button")].filter((b) => b.offsetHeight);
          for (const b of controls)
            if (controls.some((a) => a.offsetTop === b.offsetTop && a.offsetHeight !== b.offsetHeight))
              errors.push("Mismatched neighboring actions");
        }
        return errors;
      });
      assert.deepEqual(layout, []);
      if (process.env.KP_MEMBER_AXE) {
        const audit = await page.evaluate(async () => {
          const check = await window.axe.run(document.querySelector("#module"), {
            runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          });
          return {
            passes: check.passes.length,
            violations: check.violations.map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target) })),
            incomplete: check.incomplete.map((v) => v.id),
          };
        });
        if (process.env.KP_EVIDENCE)
          fs.writeFileSync(path.join(process.env.KP_EVIDENCE, name + ".json"), JSON.stringify(audit));
        assert.deepEqual(audit.violations, []);
      }
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, name + ".png") });
    };
    const session = await ws.pick();
    await page.goto(ws.origin + "/?view=workspace#project=" + session);
    await btn("Set up vendors").press("Enter");
    await btn("Guided setup").press("Enter");
    const check = editor.locator(".setup-guide");
    await check.locator(".setup-next h3").waitFor();
    assert.match(await check.innerText(), /catalog/);
    assert.equal(await check.getByText(/Add IAM|Export standalone|Choose account setup/).count(), 0);
    await capture("guide-light");
    const badge = check.getByRole("button", { name: /Where accounts live.*catalog/ });
    await badge.press("Enter");
    await btn("View IAM service").waitFor();
    assert.match(await editor.innerText(), /catalog/);
    assert.equal(await btn("Add IAM module").count(), 0);
    assert.equal(await btn("Export standalone IAM").count(), 0);
    const location = new URL(page.url());
    const consumer = new URLSearchParams(location.hash.slice(1)).get("project");
    assert.ok(consumer && consumer !== session);
    await page.setViewportSize({ width: 768, height: 920 });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await capture("architecture-dark");
    await btn("View IAM service").click();
    await editor.getByRole("heading", { level: 1, name: "Set up catalog", exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("member"), "catalog");
    await btn("Guided setup").press("Enter");
    await check.getByRole("button", { name: /Account policy/ }).waitFor();
    assert.ok(new URL(page.url()).hash !== location.hash);
    await page.setViewportSize({ width: 320, height: 600 });
    await page.emulateMedia({ forcedColors: "active" });
    for (const view of ["users", "roles", "services"]) {
      location.search = "?view=" + view;
      await page.goto(location.href);
      await editor
        .getByText(/catalog/)
        .first()
        .waitFor();
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      assert.equal(await editor.getByRole("button", { name: /Add IAM|Export standalone/ }).count(), 0);
      const target = btn("View IAM service");
      await target.scrollIntoViewIfNeeded();
      await capture(view + "-forced-320");
    }
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.evaluate(() => (document.documentElement.style.fontSize = ""));
    await btn("Project tools", page).click();
    const dialog = page.locator("dialog[open]").last();
    await dialog.waitFor();
    assert.equal(await dialog.getByRole("button", { name: /Add IAM|Export standalone/ }).count(), 0);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    const separate = await browser.newPage();
    await separate.goto(location.href);
    await separate
      .locator("#editor")
      .getByText(/catalog/)
      .first()
      .waitFor();
    assert.equal(await btn("View IAM service", separate).count(), 0);
    assert.match(await separate.locator("#editor").innerText(), /workspace folder/);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  },
);
