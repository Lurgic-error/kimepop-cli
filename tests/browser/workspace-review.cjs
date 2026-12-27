// Offline operator review only. The host starts with execution disabled, no
// signing seed, no deployment target and a sentinel that must never run.
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID, createHash, generateKeyPairSync, sign } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { zipSync } = require("fflate");
const { browserType } = require("./fixture-engine.cjs");
const setup = require("../workspace-fixture.cjs");
const digest = (value) => createHash("sha256").update(value).digest("hex");

function state(service) {
  const ledger = {
    version: 1, runs: [], schedules: [], inbox: [], events: [], files: [],
    storage: { limit: 524288, types: [] }, receipts: [], releases: [], plugins: [],
  };
  const dir = path.join(process.env.KIMEPOP_GUI_HOME, digest(service));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const save = () => fs.writeFileSync(path.join(dir, "operations.json"), JSON.stringify(ledger), { mode: 0o600 });
  return { dir, ledger, save };
}

function syntheticApproval(service, registry) {
  // Create an isolated synthetic source tree. No existing repository is touched.
  const home = process.env.KIMEPOP_GUI_HOME;
  const git = (...args) => execFileSync("git", [
    "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false",
    "-c", "user.email=local@example.invalid", "-c", "user.name=Fixture", ...args,
  ], {
    cwd: service,
    env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: os.devNull },
    stdio: ["ignore", "pipe", "ignore"],
  }).toString().trim();
  assert.equal(fs.existsSync(path.join(service, ".git")), false);
  git("init", "-q");
  fs.writeFileSync(path.join(service, ".gitignore"), "*\n");
  fs.writeFileSync(path.join(service, "package-lock.json"), "{}\n", { flag: "wx" });
  const files = ["package-lock.json", "package.json", "src/index.js"];
  git("add", "--force", "--", ...files);
  git("commit", "--quiet", "-m", "Disposable approval fixture");
  assert.equal(git("status", "--porcelain", "--untracked-files=all", "--", "."), "");
  const commit = git("rev-parse", "HEAD");
  const src = Object.fromEntries(files.map((name) => [name, fs.readFileSync(path.join(service, name))]));
  const archive = zipSync(src, { mtime: new Date(2000, 0, 1), level: 6 });
  const inventory = Object.fromEntries(files.map((name) => [name, digest(src[name])]));
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const signed = (prefix, bytes) => sign(null, Buffer.concat([Buffer.from(prefix + "\0"), bytes]), privateKey);
  const runner = path.join(home, "sentinel");
  const marker = path.join(home, "must-never-run");
  fs.writeFileSync(runner, '#!/bin/sh\n: > "' + marker + '"\nexit 1\n', { mode: 0o700 });
  process.env.KIMEPOP_RELEASE_RUNNER = runner;
  process.env.KIMEPOP_RELEASE_KEY = publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("base64");
  const record = { id: randomUUID(), version: "v1.2.3", verified: Date.now(), commit, sha256: digest(archive) };
  const manifest = Buffer.from(JSON.stringify({ ...record, project: "catalog", source: digest(JSON.stringify(inventory)) }));
  const destination = path.join(registry.dir, "releases", record.id);
  fs.mkdirSync(destination, { recursive: true, mode: 0o700 });
  for (const [name, bytes] of [
    ["release.json", manifest], ["signature", signed("kimepop-console-node-v1", manifest)], ["service.zip", archive],
  ]) fs.writeFileSync(path.join(destination, name), bytes, { mode: 0o600, flag: "wx" });
  registry.ledger.releases.push(record);
  registry.save();
  const packet = (environment, direction = "deploy") => {
    const raw = Buffer.from(JSON.stringify({
      id: "example-" + randomUUID(), project: "catalog", action: direction, environment,
      commit, artifact: record.sha256, runner: digest(fs.readFileSync(runner)),
      expires: new Date(Date.now() + 600000).toISOString(),
    }));
    return { approval: raw.toString("base64"), signature: signed("kimepop-release-v1", raw).toString("base64") };
  };
  return { packet, marker, release: record.id };
}

async function project(t, { signed = false, runtime = "node" } = {}) {
  const previous = process.env;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kp-review-only-"));
  const env = require("../../scripts/verify-gui.cjs").testEnvironment(previous, home);
  if (previous.CFFIXED_USER_HOME) env.CFFIXED_USER_HOME = previous.CFFIXED_USER_HOME;
  process.env = { ...env, KIMEPOP_GUI_HOME: home };
  if (runtime === "go") {
    process.env.KIMEPOP_GO = previous.KIMEPOP_GUI_TEST_GO;
    process.env.GOPROXY = "off";
  }
  for (const name of Object.keys(process.env))
    if (name.startsWith("KIMEPOP_RELEASE_") || name === "KIMEPOP_GUI_RELEASES") delete process.env[name];
  t.after(() => {
    process.env = previous;
    fs.rmSync(home, { force: true, recursive: true });
  });
  const app = await setup(t, runtime);
  const service = fs.realpathSync(path.join(app.root, "services/catalog"));
  const registry = state(service);
  const approval = signed && syntheticApproval(service, registry);
  const { revision } = await app.read();
  const { session } = await app.request("/service", { name: "catalog", revision });
  const { revision: memberRevision } = await app.request("/project", {}, 200, session);
  const operation = async (action, payload, status = 200) => {
    const reply = await app.post("/operations", { action, ...payload, revision: memberRevision }, session);
    const value = reply.ok ? await reply.json() : await reply.text();
    const reason = !reply.ok && /^(Choose a saved release|The release, signature|Commit or set aside|Configure a|Check the release|Check the project)/.exec(value);
    assert.equal(reply.status, status, action + " " + (reason?.[1] || ""));
    return value;
  };
  const activity = () =>
    app.request("/service", { action: "operations", verb: "activity", name: "catalog", revision });
  if (signed) t.after(() => assert.equal(fs.existsSync(approval.marker), false));
  const visit = async () => {
    const browser = await browserType.launch({ env });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 880 }, reducedMotion: "reduce" });
    if (previous.KP_AXE) await page.addInitScript({ path: previous.KP_AXE });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.name));
    t.after(() => assert.deepEqual(errors, []));
    const button = (name) => page.getByRole("button", { name, exact: true }).first();
    const shot = async (name) => {
      const current = page.locator("dialog[open]").last();
      if (await current.count()) {
        assert.ok(await current.evaluate((root) => [root, ...root.querySelectorAll(".body,.ws-steps,button")]
          .every((el) => el.clientWidth === 0 || el.scrollWidth <= el.clientWidth + 1)), name + " fits");
        if (previous.KP_AXE) {
          const violations = await current.evaluate(async (el) => {
            const data = await window.axe.run(el, {
              runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
            });
            return data.violations.map((failure) => failure.id);
          });
          assert.deepEqual(violations, [], name);
        }
      }
      if (previous.KP_EVIDENCE)
        await page.screenshot({ path: path.join(previous.KP_EVIDENCE, "workspace-" + name + ".png") });
    };
    const workspace = app.origin + "/?view=workspace&task=operations#project=" + await app.pick();
    await page.goto(workspace);
    await button("Task · Validate").waitFor();
    return { page, workspace, button, shot };
  };
  return { registry, operation, activity, visit, memberRevision, ...approval };
}

test("release preparation and a verified approval must match the selected workspace target", async (t) => {
  const { operation, packet, marker, release } = await project(t, { signed: true });
  const direct = { release, direction: "deploy", environment: "qa-local" };
  const unsigned = await operation("prepareApproval", direct);
  assert.equal(unsigned.environment, "qa-local");
  const independent = await operation("planRelease", { release, direction: "deploy", packet: packet("qa-local") });
  assert.equal(independent.environment, "qa-local");
  for (const workspaceTarget of ["staging", "production"]) {
    const scoped = { release, direction: "deploy", workspaceTarget };
    const approved = await operation("planRelease", { ...scoped, packet: packet(workspaceTarget) });
    assert.equal(approved.environment, workspaceTarget);
    assert.equal((await operation("prepareApproval", { ...scoped, environment: workspaceTarget })).environment, workspaceTarget);
    const other = workspaceTarget === "staging" ? "production" : "staging";
    for (const direction of ["deploy", "rollback"])
      assert.match(await operation("planRelease", { ...scoped, direction, packet: packet(other, direction) }, 422),
        /workspace target/i);
    assert.match(await operation("prepareApproval", { ...scoped, environment: other }, 422), /workspace target/i);
  }
  for (const value of [null, ["staging"], "", "qa-local", "Production", {}]) {
    await operation("prepareApproval", { ...direct, workspaceTarget: value }, 422);
    await operation("planRelease", { ...direct, workspaceTarget: value, packet: packet("qa-local") }, 422);
  }
  const tampered = packet("production");
  tampered.signature = "invalid";
  assert.match(await operation("planRelease", {
    release, direction: "deploy", packet: tampered, workspaceTarget: "staging",
  }, 422), /signature|approval|operator/i);
  assert.equal((await operation("status", {})).activation, false);
  assert.equal(fs.existsSync(marker), false);
});

test("opening Releases from Operations keeps its exact target through reload, packet review and direct entry", {
  timeout: 70000,
}, async (t) => {
  const { visit, packet } = await project(t, { signed: true });
  const { page, button, shot, workspace } = await visit();
  const requests = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/operations") && req.method() === "POST") {
      const data = req.postDataJSON();
      requests.push([data.action, data.workspaceTarget]);
    }
  });
  const dialog = page.getByRole("dialog");
  const review = (name) => dialog.last().getByRole("button", { name, exact: true });
  const selectEnvironment = async (name) => {
    await page.getByRole("button", { name: /^Environment · / }).first().click();
    await page.getByRole("option", { name, exact: true }).click();
    await button("Manage catalog").press("Enter");
    await review("Releases").click();
    await button("Prepare request").waitFor();
  };
  await selectEnvironment("Staging");
  const current = () => new URL(page.url()).searchParams.getAll("workspaceTarget");
  await shot(current().length ? "release-target" : "release-target-before");
  assert.deepEqual(current(), ["staging"]);
  await page.reload();
  await button("Prepare request").press("Enter");
  const target = dialog.first().getByRole("textbox", { name: "Environment", exact: true });
  assert.equal(await target.inputValue(), "staging");
  assert.equal(await target.isEditable(), false);
  await review("Review request").press("Enter");
  await button("Download request").waitFor();
  assert.match(await dialog.last().innerText(), /staging/);
  assert.deepEqual(requests.filter(([action]) => action === "prepareApproval"), [["prepareApproval", "staging"]]);
  await page.keyboard.press("Escape");
  await button("Download request").waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
  await button("Review deployment").click();
  const file = dialog.locator('input[type="file"]');
  const choose = (environment) => file.setInputFiles({
    name: "signed.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(packet(environment))),
  });
  await choose("production");
  await review("Verify approval").click();
  await dialog.getByRole("alert").filter({ hasText: /workspace target/i }).waitFor();
  assert.equal(await file.evaluate((node) => node.files.length), 1);
  await shot("release-mismatch");
  await choose("staging");
  await review("Verify approval").click();
  await page.getByRole("dialog", { name: "Approval verified" }).waitFor();
  assert.deepEqual(requests.filter(([action]) => action === "planRelease"),
    [["planRelease", "staging"], ["planRelease", "staging"]]);
  await page.keyboard.press("Escape");
  await page.goto(workspace);
  await selectEnvironment("Production");
  assert.deepEqual(current(), ["production"]);
  await button("Prepare request").click();
  assert.equal(await target.inputValue(), "production");
  await page.setViewportSize({ width: 320, height: 600 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await review("Review request").scrollIntoViewIfNeeded();
  assert.ok(await dialog.last().evaluate((el) =>
    [el, ...el.querySelectorAll(".body, button, input")].every((node) => node.scrollWidth <= node.clientWidth + 1)));
  await shot("release-target-320");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1000, height: 780 });
  const url = new URL(page.url());
  for (const invalid of [["staging", "production"], ["production", "production"], [""], ["other"]]) {
    url.searchParams.delete("workspaceTarget");
    for (const value of invalid) url.searchParams.append("workspaceTarget", value);
    await page.goto(url.href);
    await page.getByText(/Reopen Releases from Workspace operations/).first().waitFor();
    assert.equal(await button("Prepare request").count(), 0);
  }
  url.searchParams.delete("workspaceTarget");
  await page.goto(url.href);
  await button("Prepare request").click();
  assert.equal(await target.inputValue(), "");
  assert.equal(await target.isEditable(), true);
  assert.ok(requests.every(([action]) => !["release", "execute", "reserve"].includes(action)));
});

test("Manage shows due schedules, source-bound local migration attention and package readiness without sensitive fields", {
  timeout: 60000,
}, async (t) => {
  const { registry, memberRevision, activity, operation, visit } = await project(t);
  const empty = await activity();
  assert.deepEqual(empty.migrations, { reviewed: 0, pending: 0, unconfirmed: 0, rejected: 0 });
  const packages = (await operation("status", { packages: true })).packages;
  assert.equal(empty.packages, packages.status);
  const migrations = require("../../gui/migration-history")(registry.dir);
  const marker = "private-migration-marker";
  const record = (kind, status, revision = memberRevision) => {
    const id = randomUUID();
    migrations.begin({ id, kind, revision, target: marker, plan: { checksum: marker, file: marker } });
    migrations.finish({ id, status, database: marker });
    return id;
  };
  record("fields", "complete");
  record("source", "rejected");
  record("rollback", "rejected", "stale");
  record("numbers", "unconfirmed");
  record("revision", "rejected");
  const id = randomUUID();
  migrations.begin({ id, kind: "revision", revision: memberRevision, target: marker });
  try {
    const info = await activity();
    assert.deepEqual(info.migrations, { reviewed: 4, pending: 1, unconfirmed: 1, rejected: 1 });
    assert.ok(!JSON.stringify(info).includes(marker));
    assert.ok(!JSON.stringify(info).includes(id));
    const { page, button, shot } = await visit();
    await button("Manage catalog").press("Enter");
    const modal = page.getByRole("dialog", { name: "Manage catalog" });
    await modal.getByText(/0 schedules due/).waitFor();
    const text = await modal.innerText();
    assert.match(text, /4 migration receipts/);
    assert.match(text, /1 running/);
    assert.match(text, /1 unconfirmed/);
    assert.match(text, /1 rejected/);
    assert.match(text, /Node\.js packages/i);
    assert.ok(!text.includes(marker));
    assert.doesNotMatch(text, /queued jobs/);
    await shot("member-summary");
    await page.setViewportSize({ width: 320, height: 600 });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    await modal.getByText(/migration receipts/).first().scrollIntoViewIfNeeded();
    await shot("member-summary-320");
    await modal.getByRole("button", { name: "Migrations", exact: true }).focus();
    await modal.getByRole("button", { name: "Migrations", exact: true }).scrollIntoViewIfNeeded();
    await page.keyboard.press("Escape");
    await page.evaluate(() => { document.documentElement.style.fontSize = "100%"; });
    await button("Manage vendors").click();
    await page.getByText(/No migration receipts for this source/).first().waitFor();
    await page.keyboard.press("Escape");
  } finally {
    migrations.finish({ id, status: "complete" });
  }
  const malformed = path.join(registry.dir, "migrations", randomUUID() + ".json");
  fs.writeFileSync(malformed, marker, { mode: 0o600 });
  const broken = await activity();
  assert.deepEqual(broken.migrations, { unavailable: true });
  assert.equal(broken.packages, packages.status);
  assert.ok(!JSON.stringify(broken).includes(marker));
});

test("Go workspace offers a local import check, isolated receipt counts and the right review target", {
  skip: !process.env.KIMEPOP_GUI_TEST_GO, timeout: 60000,
}, async (t) => {
  const { activity, visit, registry, memberRevision } = await project(t, { runtime: "go" });
  const history = require("../../gui/migration-history")(registry.dir);
  const id = randomUUID();
  history.begin({ id, revision: memberRevision, kind: "rollback", target: "private-review-marker" });
  history.finish({ id, status: "unconfirmed" });
  const recorded = await activity();
  assert.equal(recorded.packages, undefined);
  assert.deepEqual(recorded.migrations, { reviewed: 1, pending: 0, unconfirmed: 1, rejected: 0 });
  assert.ok(!JSON.stringify(recorded).includes("private-review-marker"));
  const { page, button, shot } = await visit();
  await page.setViewportSize({ width: 768, height: 840 });
  await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
  await button("Manage catalog").press("Enter");
  const modal = page.getByRole("dialog");
  await modal.getByText("Go imports", { exact: true }).waitFor();
  await modal.getByText("Run Build to check this source", { exact: true }).waitFor();
  assert.match(await modal.innerText(), /1 unconfirmed/);
  // Verify the rendered full-width junctions. In forced colors, shadows and
  // grid backgrounds can disappear while computed dimensions still match.
  const separators = await modal.evaluate(async (dialog, bytes) => {
    const image = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/png" }));
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    image.close();
    return ["header", ".ws-steps > :first-child"].map((selector) => {
      const { left, right, bottom } = dialog.querySelector(selector).getBoundingClientRect();
      const row = (delta) => {
        const pixels = context.getImageData(Math.ceil(left) + 2, Math.round(bottom) + delta,
          Math.floor(right - left) - 4, 1).data;
        return Array.from(pixels).filter((_, i) => i % 4 === 0);
      };
      const base = row(-4);
      return [-1, 0].some((delta) => row(delta).every((value, i) => Math.abs(value - base[i]) > 127));
    });
  }, Array.from(await page.screenshot()));
  await shot(separators.every(Boolean) ? "member-summary-go-768" : "member-summary-go-768-before");
  assert.deepEqual(separators, [true, true], "Forced colors retain the header and row dividers");
  await page.keyboard.press("Escape");
  await button("Environment · Development").click();
  await page.getByRole("option", { name: "Staging", exact: true }).click();
  await button("Manage catalog").press("Enter");
  assert.equal(await modal.getByText("Go imports", { exact: true }).count(), 0);
  await modal.getByRole("button", { name: "Releases", exact: true }).click();
  await page.getByText("Workspace target", { exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("workspaceTarget"), "staging");
  assert.equal(await page.getByText("staging", { exact: true }).count(), 1);
});
