// Locally provisioned interrupted receipts. This suite never invokes a deployment runner.
const test = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { generateKeyPairSync, createHash, randomUUID, sign } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const hash = (v) => createHash("sha256").update(v).digest("hex");
const publicKey = (keys) =>
  keys.publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("base64");

async function setup(t, go = false) {
  const old = { ...process.env };
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-result-")));
  t.after(() => {
    process.env = old;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const home = path.join(dir, "private"),
    root = path.join(dir, "catalog");
  process.env.KIMEPOP_GUI_HOME = home;
  delete process.env.KIMEPOP_GUI_RELEASES;
  delete process.env.KIMEPOP_RELEASE_RUNNER;
  delete process.env.KIMEPOP_RELEASE_APPROVAL_KEY;
  const cli = go ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../bin/cli")];
  execFileSync(cli[0], [...cli.slice(1), "new", "catalog", "--db", "sqlite"], { cwd: dir, stdio: "pipe" });
  const { read } = require("../gui/project")(root, cli);
  const stateDir = path.join(home, hash(root)),
    store = path.join(stateDir, "releases");
  fs.mkdirSync(store, { recursive: true, mode: 0o700 });
  const service = () => require("../gui/operations")({ root, cli, stateDir, read, env: () => process.env });
  const base = service();
  await base.handle({
    action: "notify",
    revision: read().revision,
    id: randomUUID(),
    events: ["failure"],
    filter: "",
  });
  await base.close();
  const now = Date.now(),
    file = path.join(stateDir, "operations.json");
  const data = JSON.parse(fs.readFileSync(file));
  const release = {
    action: go ? "rollback" : "deploy",
    project: "catalog",
    environment: "testing",
    approval: "fixture123",
    commit: hash("commit").slice(0, 40),
    artifact: hash("artifact"),
    runner: hash("runner"),
    version: "v1.2.0",
    expires: new Date(now - 1000).toISOString(),
  };
  const run = {
    id: randomUUID(),
    revision: read().revision,
    kind: "execute",
    status: "Running",
    title: go ? "Roll back release" : "Deploy release",
    started: now - 5000,
    release,
  };
  const attempt = path.join(store, "attempt-" + hash(release.approval));
  fs.writeFileSync(
    attempt,
    JSON.stringify({ approval: release.approval, run: run.id, attempted: now - 3500 }),
  );
  data.runs = [run];
  fs.writeFileSync(file, JSON.stringify(data));
  const keys = generateKeyPairSync("ed25519");
  process.env.KIMEPOP_RELEASE_KEY = publicKey(generateKeyPairSync("ed25519"));
  process.env.KIMEPOP_RELEASE_RESULT_KEY = publicKey(keys);
  const result = {
    run: run.id,
    approval: release.approval,
    action: release.action,
    project: release.project,
    environment: release.environment,
    commit: release.commit,
    artifact: release.artifact,
    runner: release.runner,
    status: "applied",
    completedAt: new Date(now - 1500).toISOString(),
  };
  const signed = (changes = {}, signer = keys) => {
    const raw = Buffer.from(JSON.stringify({ ...result, ...changes }));
    return {
      result: raw.toString("base64"),
      signature: sign(
        null,
        Buffer.concat([Buffer.from("kimepop-release-result-v1\0"), raw]),
        signer.privateKey,
      ).toString("base64"),
    };
  };
  return { run, service, attempt, root, signed, read, file };
}
function interruptedPreflight(file) {
  const saved = JSON.parse(fs.readFileSync(file));
  const run = structuredClone(saved.runs[0]);
  run.id = randomUUID();
  run.release.approval = "reviewOnly";
  run.releasePhase = "preflight";
  saved.runs.push(run);
  fs.writeFileSync(file, JSON.stringify(saved));
  return run;
}
test("release recovery distinguishes interrupted verification from a possible launch", async (t) => {
  const { file, service, attempt, signed } = await setup(t);
  const first = interruptedPreflight(file);
  const saved = JSON.parse(fs.readFileSync(file));
  const dispatch = structuredClone(first);
  dispatch.release.approval = "missingReceipt";
  dispatch.id = randomUUID();
  dispatch.releasePhase = "dispatch";
  const legacy = structuredClone(first);
  legacy.id = randomUUID();
  legacy.release.approval = "legacy";
  delete legacy.releasePhase;
  saved.runs[0].releasePhase = "preflight"; // a receipt exists but no dispatch checkpoint
  saved.runs.push(dispatch, legacy);
  fs.writeFileSync(file, JSON.stringify(saved));
  const proof = fs.readFileSync(attempt);
  for (let i = 0; i < 2; i++) {
    const api = service();
    t.after(() => api.close());
    const { runs } = await api.handle({ action: "status" });
    const never = runs.find((r) => r.id === first.id);
    assert.equal(never.status, "Not started");
    assert.match(never.message, /signed approval/i);
    assert.equal(runs.filter((r) => r.status === "Outcome unknown").length, 3);
    assert.equal(JSON.parse(fs.readFileSync(file)).runs.find((r) => r.id === first.id).status, "Not started");
    await assert.rejects(api.handle({ action: "inspectResult", run: first.id, packet: signed() }));
    assert.deepEqual(fs.readFileSync(attempt), proof);
    await api.close();
  }
});
test("signed result key must differ from the optional approval key", async (t) => {
  const { run, service, signed } = await setup(t);
  const api = service();
  t.after(() => api.close());
  process.env.KIMEPOP_RELEASE_APPROVAL_KEY = process.env.KIMEPOP_RELEASE_RESULT_KEY;
  assert.equal((await api.handle({ action: "status" })).resultKey, false);
  await assert.rejects(api.handle({ action: "inspectResult", run: run.id, packet: signed() }));
});
for (const go of [true, false]) {
  test((go ? "Go" : "Node") + " accepts a separately signed exact outcome once after restart", async (t) => {
    const { run, service, attempt, signed, read, file } = await setup(t, go);
    const api = service();
    t.after(() => api.close());
    const packet = signed({ status: go ? "rejected" : "applied" });
    const send = (action, fields = {}) =>
      api.handle({ action, id: randomUUID(), revision: read().revision, run: run.id, packet, ...fields });
    const first = await send("inspectResult");
    assert.equal(first.status, go ? "rejected" : "applied");
    assert.equal(first.digest.length, 64);
    for (const changes of [
      { approval: "other" },
      { action: "remove" },
      { runner: hash("other") },
      { commit: "invalid" },
      { environment: "production" },
      { run: randomUUID() },
      { project: "other" },
      { artifact: hash("other") },
      { status: "unknown" },
      { completedAt: new Date(0).toISOString() },
      { completedAt: new Date(Date.now() + 3600000).toISOString() },
      { secret: "forbidden" },
    ]) {
      await assert.rejects(send("inspectResult", { packet: signed(changes) }));
    }
    await assert.rejects(send("inspectResult", { packet: signed({}, generateKeyPairSync("ed25519")) }));
    await assert.rejects(send("inspectResult", { packet: { ...packet, result: packet.result + "!" } }));
    const previous = process.env.KIMEPOP_RELEASE_KEY;
    process.env.KIMEPOP_RELEASE_KEY = process.env.KIMEPOP_RELEASE_RESULT_KEY;
    await assert.rejects(send("inspectResult"));
    process.env.KIMEPOP_RELEASE_KEY = previous;
    const receipt = fs.readFileSync(attempt);
    fs.unlinkSync(attempt);
    await assert.rejects(send("inspectResult"));
    fs.writeFileSync(attempt, receipt);
    const d = { authority: first.authority, digest: first.digest, confirmed: true, id: randomUUID() };
    await assert.rejects(send("resolveResult", { ...d, confirmed: false }));
    await assert.rejects(
      send("resolveResult", { ...d, packet: signed({ status: go ? "applied" : "rejected" }) }),
    );
    await assert.rejects(send("resolveResult", { ...d, digest: hash("other") }));
    const before = fs.readFileSync(file);
    fs.renameSync(file, file + ".saved");
    fs.mkdirSync(file);
    await assert.rejects(send("resolveResult", d));
    fs.rmdirSync(file);
    fs.writeFileSync(file, before);
    const committed = await send("resolveResult", d);
    assert.equal(committed.runs[0].result.status, first.status);
    assert.equal(committed.runs[0].status, "Outcome unknown");
    assert.ok(!JSON.stringify(committed).includes(packet.signature));
    assert.deepEqual((await send("resolveResult", d)).runs, committed.runs);
    await assert.rejects(send("resolveResult", { ...d, id: randomUUID() }));
    assert.deepEqual(fs.readFileSync(attempt), receipt);
    await api.close();
    const again = service();
    t.after(() => again.close());
    const state = await again.handle({ action: "status" });
    assert.deepEqual(state.runs[0].result, committed.runs[0].result);
    assert.equal(state.activation, false);
  });
}

for (const go of [true, false])
  test(
    (go ? "Go" : "Node") + " browser verifies and reconciles a signed result without launching a runner",
    async (t) => {
      const { root, signed, attempt, file } = await setup(t, go);
      interruptedPreflight(file);
      process.env.KIMEPOP_RELEASE_APPROVAL_KEY = publicKey(generateKeyPairSync("ed25519"));
      const before = fs.readFileSync(attempt);
      const server = await require("../gui/server")({ port: "0", chooseFolder: async () => root });
      const browser = await require("playwright").chromium.launch();
      t.after(async () => {
        await browser.close();
        server.close();
      });
      const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      page.setDefaultTimeout(5000);
      const button = (name) => page.getByRole("button", { name, exact: true }).last();
      const click = (name) => button(name).click();
      const base = "http://127.0.0.1:" + server.address().port;
      const shot = async (name) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(
              process.env.KP_EVIDENCE,
              "ops-results-" + (go ? "go" : "node") + "-" + name + ".png",
            ),
          });
      };
      await page.goto(base + "/");
      await click("Open project");
      await click("Choose folder…");
      await button("Review changes").waitFor();
      await page.goto(base + "/?view=releases" + new URL(page.url()).hash);
      await page.getByText(/Separate approval key/).waitFor();
      await page.getByText("Not started", { exact: true }).waitFor();
      assert.equal(await button("Check outcome").isVisible(), true);
      await page.getByLabel("Filter runs").fill("not started");
      await click(go ? "Roll back release" : "Deploy release");
      await page
        .getByRole("dialog")
        .getByText(/signed approval/i)
        .waitFor();
      await shot("not-started");
      await page.keyboard.press("Escape");
      await page.getByLabel("Filter runs").fill("");
      await click("Check outcome");
      const attach = (packet) =>
        page.getByLabel("Signed result", { exact: true }).setInputFiles({
          name: "evidence.json",
          mimeType: "application/json",
          buffer: Buffer.from(JSON.stringify(packet)),
        });
      await attach(signed({ environment: "incorrect" }));
      await click("Verify result");
      await page.getByText(/Check the signed result/).waitFor();
      await click("Remove file");
      const status = go ? "rejected" : "applied";
      const packet = signed({ status });
      await attach(packet);
      await click("Verify result");
      const commit = "Record as " + status;
      await button(commit).waitFor();
      await shot("review");
      await page.keyboard.press("Escape");
      await click("Check outcome");
      await attach(packet);
      await click("Verify result");
      // Wait only for dispatch. The preceding reservation is not a result write.
      const dispatched = page.waitForRequest(
        (request) =>
          request.url().endsWith("/operations") && request.postDataJSON()?.action === "resolveResult",
      );
      await click(commit);
      await dispatched;
      await page.reload();
      await page.getByText(go ? "Confirmed rejected" : "Confirmed applied", { exact: true }).waitFor();
      assert.equal(await button("Check outcome").count(), 0);
      const keyword = go ? "confirmed rejected" : "confirmed applied";
      await page.getByLabel("Filter runs").fill(keyword);
      await page.locator('[data-sort="title"]').click();
      const row = button(go ? "Roll back release" : "Deploy release");
      await row.click();
      const dialog = page.getByRole("dialog", { name: "Run details" });
      await dialog
        .getByText(/Signed result/)
        .first()
        .waitFor();
      assert.ok(!(await dialog.innerText()).includes(packet.signature));
      await page.keyboard.press("Escape");
      assert.ok(await row.evaluate((element) => element === document.activeElement));
      const main = page.locator("#editor");
      const y = await main.evaluate((el) => el.scrollTop);
      await page.keyboard.press("Control+k");
      await page.getByLabel("Search tools").fill("jobs");
      await page.keyboard.press("Enter");
      await page.waitForURL(/view=jobs/);
      await page.goBack();
      await page.waitForFunction(() => document.activeElement?.closest("[data-return-key]"));
      assert.ok(await row.evaluate((element) => element === document.activeElement));
      assert.equal(await main.evaluate((el) => el.scrollTop), y);
      assert.equal(await page.getByLabel("Filter runs").inputValue(), keyword);
      assert.equal(
        await page.locator('[data-sort="title"]').evaluate((e) => e.closest("th").getAttribute("aria-sort")),
        "ascending",
      );
      await row.press("Enter");
      await dialog.waitFor();
      for (const width of [768, 320]) {
        await page.setViewportSize({ width, height: 860 });
        await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
        if (width === 320) await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
        await dialog
          .getByText(/Signed result/)
          .first()
          .scrollIntoViewIfNeeded();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await shot(width);
      }
      assert.deepEqual(errors, []);
      assert.deepEqual(fs.readFileSync(attempt), before);
    },
  );

test("interrupted launch stays inspectable through ordinary history trimming and signed recovery", async (t) => {
  const { run, service, signed, read, file } = await setup(t);
  const data = JSON.parse(fs.readFileSync(file));
  for (let i = 0; i < 85; i++)
    data.runs.unshift({ kind: "tests", id: randomUUID(), started: run.started + i + 1, status: "Passed" });
  fs.writeFileSync(file, JSON.stringify(data));
  const api = service();
  t.after(() => api.close());
  const send = (action, fields = {}) =>
    api.handle({
      action,
      id: randomUUID(),
      revision: read().revision,
      run: run.id,
      packet: signed(),
      ...fields,
    });
  const active = (await send("status")).runs.find((r) => r.id === run.id);
  assert.equal(active.status, "Outcome unknown");
  const { authority, digest } = await send("inspectResult");
  const updated = await send("resolveResult", { authority, digest, confirmed: true });
  assert.equal(updated.runs.find((r) => r.id === run.id)?.result.status, "applied");
});
