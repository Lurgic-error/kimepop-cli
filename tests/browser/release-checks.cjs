const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const { once } = require("node:events");
const { spawn } = require("node:child_process");
const { setTimeout: wait } = require("node:timers/promises");
const { lab, go, button } = require("../fixtures/release-lab.cjs");

async function launch(t, ctx, release) {
  const slot = net.createServer();
  slot.listen(0, "127.0.0.1");
  await once(slot, "listening");
  const { port } = slot.address();
  await new Promise((resolve) => slot.close(resolve));
  const origin = "http://127.0.0.1:" + port;
  const file = path.join(ctx.stateDir, "releases", release.id, "api");
  const child = spawn(file, [], {
    cwd: ctx.dir,
    stdio: "ignore",
    env: {
      HOST: "127.0.0.1",
      PORT: String(port),
      DB_DRIVER: "sqlite",
      DATABASE_URL: ctx.database,
      APP_ENV: "development",
      AUTH_MODE: "dev",
      LOG_LEVEL: "silent",
      GOMAXPROCS: "1",
    },
  });
  const done = once(child, "close");
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    await done;
  });
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) break;
    try {
      const res = await fetch(origin + "/ready", { redirect: "error", signal: AbortSignal.timeout(2000) });
      await res.arrayBuffer();
      if (res.ok && res.headers.get("X-Kimepop-Revision") === release.commit) return origin;
    } catch {}
    await wait(120);
  }
  assert.fail("The signed local API did not become ready");
}

test(
  "Go release checks use the signed revision, a private local probe and the matching recorded runner outcome",
  { timeout: 930000, skip: !go },
  async (t) => {
    const ctx = await lab(t, { signed: true });
    const { page, shot, errors } = await ctx.open();
    const { submit, call, completed, release, status, stateDir } = ctx;
    const artifact = await release();
    await page.reload();
    const open = button(page, "Release checks");
    await open.waitFor();
    const dialog = page.getByRole("dialog");
    await page.setViewportSize({ width: 320, height: 480 });
    await page.emulateMedia({ colorScheme: "dark", forcedColors: "active" });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await open.press("Enter");
    const picker = dialog.getByRole("button", { name: /^Check ·/ });
    await picker.waitFor();
    const choose = async (name) => {
      await picker.press("Enter");
      await dialog.getByRole("option", { name, exact: true }).press("Enter");
      assert.ok(await picker.evaluate((n) => n === document.activeElement));
    };
    await choose("Smoke test");
    await dialog
      .getByText(/operator/i)
      .first()
      .waitFor();
    assert.ok(await button(dialog, "Run check").isDisabled());
    await shot("release-operator");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.ok(await open.evaluate((n) => n === document.activeElement));
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.emulateMedia({ colorScheme: "light", forcedColors: "none" });
    await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
    assert.equal(fs.existsSync(ctx.invocations), false);
    const read = (check, other = {}, code = 200) =>
      call("reviewReleaseCheck", { release: artifact.id, check, ...other }, code);
    for (const data of [
      { origin: "http://127.0.0.1:9999" },
      { credentials: {} },
      { release: artifact.id + "/copy" },
      { revision: "different" },
      { check: "deploy" },
      { workspaceTarget: "staging" },
    ])
      await read("preflight", data, 422);
    await read("smoke", {}, 422);
    const origin = await launch(t, ctx, artifact);
    const profile = path.join(stateDir, "release-probe.json");
    const save = (extra = {}) =>
      fs.writeFileSync(profile, JSON.stringify({ project: "desk", environment: "local", origin, ...extra }), {
        mode: 0o600,
      });
    for (const invalid of [
      { origin: origin + "/health" },
      { origin: "https://service.invalid" },
      { origin: "http://localhost:8080" },
      { origin: origin + "?query=1" },
      { origin: "http://127.0.0.1" },
      { project: "unrelated" },
      { key: "not-a-key" },
    ]) {
      save(invalid);
      await read("smoke", {}, 422);
    }
    // Fix the private profile without closing the failed review. Reviewing
    // again must keep this smoke check and cannot authorize a run.
    const before = (await status()).runs.map((r) => r.id);
    const smokeReview = async (activate) => {
      const [response] = await Promise.all([
        page.waitForResponse((r) => {
          if (r.url() !== ctx.origin + "/operations") return false;
          const data = r.request().postDataJSON();
          return data.action === "reviewReleaseCheck" && data.check === "smoke";
        }),
        activate(),
      ]);
      return response;
    };
    await page.setViewportSize({ width: 768, height: 900 });
    await open.press("Enter");
    const blocked = await smokeReview(() => choose("Smoke test"));
    assert.equal(blocked.status(), 422);
    const again = button(dialog, "Review again");
    await again.waitFor();
    assert.ok(await button(dialog, "Run check").isDisabled());
    save();
    const reviewed = await smokeReview(() => again.press("Enter"));
    assert.equal(reviewed.status(), 200);
    assert.deepEqual(reviewed.request().postDataJSON(), blocked.request().postDataJSON());
    assert.equal(reviewed.request().postDataJSON().release, artifact.id);
    assert.equal(reviewed.request().postDataJSON().revision, ctx.revision);
    await dialog.getByText(artifact.commit, { exact: true }).waitFor();
    assert.ok((await dialog.innerText()).includes(artifact.sha256));
    assert.ok(await button(dialog, "Run check").isEnabled());
    assert.equal(await again.count(), 0);
    await shot("release-review-again");
    await button(dialog, "Cancel").click();
    await dialog.waitFor({ state: "detached" });
    assert.ok(await open.evaluate((n) => n === document.activeElement));
    assert.deepEqual(
      (await status()).runs.map((r) => r.id),
      before,
    );
    assert.equal(fs.existsSync(ctx.invocations), false);
    await page.setViewportSize({ width: 1440, height: 960 });
    const review = await read("smoke");
    assert.equal(review.commit, artifact.commit);
    assert.equal(review.artifact, artifact.sha256);
    assert.equal(review.environment, "local");
    assert.ok(!JSON.stringify(review).includes(stateDir));
    save({ environment: "another" });
    await submit("checkRelease", { review: review.id }, 422);
    save();
    await read("post-deploy", {}, 422);
    await read("post-rollback", {}, 422);
    // A responsive server with a different binary cannot satisfy the probe.
    const other = require("node:http").createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "application/json", "X-Kimepop-Revision": "other" });
      res.end(JSON.stringify({ success: true }));
    });
    other.listen(0, "127.0.0.1");
    await once(other, "listening");
    try {
      save({ origin: "http://127.0.0.1:" + other.address().port });
      const mismatch = await read("smoke");
      const failed = await completed(await submit("checkRelease", { review: mismatch.id }), "Failed");
      assert.match(failed.message, /Probe failed/);
      await submit("checkRelease", { review: mismatch.id }, 422);
    } finally {
      await new Promise((resolve) => other.close(resolve));
      save();
    }
    const submitted = [];
    let dropped = false;
    await page.route("**/operations", async (route) => {
      const data = route.request().postDataJSON();
      if (data.action !== "checkRelease" || dropped) return route.continue();
      dropped = true;
      const applied = await route.fetch();
      assert.equal(applied.status(), 200);
      return route.abort();
    });
    page.on("request", (request) => {
      if (request.url().endsWith("/operations")) {
        const data = request.postDataJSON();
        if (data.action === "checkRelease") submitted.push(data);
      }
    });
    const start = async (name, kind, digest) => {
      await open.click();
      if (name !== "Database preflight") await choose(name);
      const run = button(dialog, "Run check");
      await dialog.getByText(artifact.commit, { exact: true }).waitFor();
      assert.ok((await dialog.innerText()).includes(artifact.sha256));
      assert.ok((await dialog.innerText()).includes("desk"));
      if (digest) assert.ok((await dialog.innerText()).includes(digest));
      if (name === "Database preflight") await shot("release-preflight");
      if (kind === "post-rollback") {
        await picker.scrollIntoViewIfNeeded();
        await shot("release-rollback");
        await run.scrollIntoViewIfNeeded();
        await shot("release-rollback-run");
      }
      await run.press("Enter");
      await dialog.waitFor({ state: "detached" });
      if (kind === "preflight") await button(page, "Check status").waitFor();
      const sent = submitted.at(-1);
      assert.equal(sent.prepared, true);
      assert.equal(sent.confirmed, true);
      assert.ok(!Object.hasOwn(sent, "origin"));
      const result = await completed(sent.id);
      assert.equal(result.kind, "checkRelease");
      assert.equal(result.check.kind, kind);
      assert.equal(result.check.commit, artifact.commit);
      assert.equal(result.check.artifact, artifact.sha256);
      await page.reload();
      const row = page.locator('[data-return-key="run-' + result.id + '"]');
      await row.getByText("Passed", { exact: true }).waitFor();
      await button(row, name).press("Enter");
      assert.ok((await dialog.innerText()).includes("desk · " + artifact.version));
      assert.ok((await dialog.innerText()).includes(artifact.sha256));
      if (digest) assert.ok((await dialog.innerText()).includes(digest));
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
    };
    await start("Database preflight", "preflight");
    await start("Smoke test", "smoke");
    assert.equal(fs.existsSync(ctx.invocations), false);
    await ctx.outcome(artifact, "deploy");
    await page.reload();
    await start("After deployment", "post-deploy");
    await read("post-rollback", {}, 422);
    // Rollback uses the signed commit from a detached private copy. The
    // developer's current checkout remains on the newer source throughout.
    fs.writeFileSync(path.join(ctx.root, "NEXT.md"), "Next release\n");
    ctx.git("add", "NEXT.md");
    ctx.git("commit", "--quiet", "-m", "Later source");
    const next = await ctx.project();
    const current = next.revision;
    assert.notEqual(current, ctx.revision);
    await ctx.outcome(artifact, "rollback");
    await page.reload();
    await page.setViewportSize({ width: 320, height: 620 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await start("After rollback", "post-rollback");
    assert.equal((await ctx.project()).revision, current);
    assert.equal(ctx.git("status", "--porcelain"), "");
    assert.equal(fs.readFileSync(ctx.invocations, "utf8"), "deploy\nrollback\n");
    assert.equal(submitted.length, 4);
    const runs = (await status()).runs.filter((r) => r.kind === "checkRelease");
    assert.equal(runs.filter((r) => r.status === "Passed").length, 4);
    assert.equal(runs.filter((r) => r.status === "Failed").length, 1);
    assert.equal(runs.length, 5);
    // A lost runner acknowledgement blocks post-rollback even when the
    // preceding attempt succeeded. Only the independently signed result
    // for this precise dispatched attempt can replace the missing reply.
    const interrupted = await ctx.outcome(artifact, "rollback", true);
    await read("post-rollback", { revision: current }, 422);
    const packet = ctx.attestation(interrupted);
    const resolving = { run: interrupted.id, packet, revision: current };
    const proof = await call("inspectResult", resolving);
    await submit("resolveResult", { ...resolving, digest: proof.digest, authority: proof.authority });
    await page.reload();
    await start("After rollback", "post-rollback", proof.digest);
    const final = await status();
    assert.equal(final.runs.filter((r) => r.kind === "checkRelease").length, 6);
    assert.equal(final.runs.find((r) => r.id === interrupted.id).status, "Outcome unknown");
    assert.equal(final.runs.find((r) => r.id === interrupted.id).result.status, "applied");
    assert.equal(final.runs.find((r) => r.kind === "checkRelease").check.runnerReceipt, interrupted.id);
    assert.equal(submitted.length, 5);
    assert.equal(fs.readFileSync(ctx.invocations, "utf8"), "deploy\nrollback\nrollback\n");
    assert.equal((await ctx.project()).revision, current);
    assert.deepEqual(errors, []);
  },
);
