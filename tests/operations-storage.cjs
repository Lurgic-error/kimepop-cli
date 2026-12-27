// Optional loopback integration fixture. Provision s3rver outside the workspace
// via NODE_PATH. No cloud credentials, connection profiles or CLI tools are used.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { execFileSync } = require("node:child_process");
const { createHash, randomUUID, randomBytes } = require("node:crypto");
const operations = require("../gui/operations");
const hash = (b) => createHash("sha256").update(b).digest("hex");
async function setup(t, go = false) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-mirror-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const cli = go ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../bin/cli")];
  const run = (cwd, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe" });
  run(temp, "new", "demo", "--db", "sqlite");
  const root = fs.realpathSync(path.join(temp, "demo"));
  run(root, "m", "invoice", "-f", "name:string!");
  const { read } = require("../gui/project")(root, cli);
  const home = path.join(temp, "private");
  const stateDir = path.join(home, hash(root));
  const { providerFile, profile, provision, requests, directory, unknown } =
    await require("./fixtures/operation-vault.cjs")(t, temp, stateDir);
  const start = () =>
    operations({ root, read, stateDir, cli, env: () => ({ ...process.env, NODE_ENV: "test" }) });
  let service = start();
  t.after(() => service.close());
  const send = (action, fields = {}) =>
    service.handle({ id: randomUUID(), action, revision: read().revision, ...fields });
  const restart = async () => {
    await service.close();
    service = start();
  };
  return {
    root,
    send,
    stateDir,
    home,
    providerFile,
    profile,
    provision,
    restart,
    requests,
    directory,
    unknown,
  };
}
const content = Buffer.from("issued in the local integration suite");
const upload = { name: "invoice.txt", type: "text/plain", data: content.toString("base64") };
const settings = { limit: 524288, types: ["text/plain"], provider: "primary", days: 1 };
for (const go of [false, true])
  test(
    (go ? "Go" : "Node") + " stores and recovers exact file versions through the signed private S3 provider",
    async (t) => {
      const ctx = await setup(t, go);
      const { send, stateDir, profile, providerFile, provision, requests } = ctx;
      const status = () => send("status");
      const initial = await status();
      assert.equal(initial.providers.length, 1);
      const { binding } = initial.providers[0];
      assert.equal(binding.length, 64);
      assert.equal(initial.providers[0].label, profile.label);
      for (const key of ["secretAccessKey", "accessKeyId", "endpoint", "ca", "prefix", "bucket"])
        assert.ok(!JSON.stringify(initial).includes(profile[key]));
      const select = (fields) => send("storage", { ...settings, binding, ...fields });
      await assert.rejects(select({ provider: "unknown" }));
      await assert.rejects(select({ days: 0 }));
      await assert.rejects(select({ binding: "forged" }));
      for (const bad of [
        { endpoint: "http://127.0.0.1" },
        { prefix: "../unsafe" },
        { bucket: "private/other" },
      ]) {
        provision(bad);
        await assert.rejects(select());
      }
      provision();
      fs.chmodSync(providerFile, 0o644);
      await assert.rejects(select());
      fs.chmodSync(providerFile, 0o600);
      await select();
      await assert.rejects(send("upload", { ...upload, provider: "primary", binding: "forged" }));
      const request = { ...upload, profileBinding: binding, id: randomUUID() };
      const entry = (await send("upload", request)).files[0];
      assert.equal(entry.mirror.state, "Verified");
      assert.ok(entry.retainUntil >= entry.at + 86400000);
      assert.deepEqual(
        requests.map((x) => x.method),
        ["PUT", "GET"],
      );
      assert.equal(requests[0].conditional, "*");
      assert.ok(requests.every((x) => x.signed && !x.key.includes("invoice")));
      assert.equal((await send("upload", request)).files.length, 1);
      assert.equal(requests.length, 2);
      const file = { file: entry.id, sha256: entry.sha256, confirmed: true };
      await assert.rejects(send("deleteFile", file));
      await assert.rejects(send("recoverFile", { ...file, sha256: "wrong" }));
      await ctx.restart();
      assert.equal((await status()).storage.provider, "primary");
      const blob = path.join(stateDir, "blobs", entry.id);
      fs.writeFileSync(blob, "broken");
      await assert.rejects(send("download", file));
      assert.equal((await send("downloadMirror", file)).data, upload.data);
      await send("recoverFile", file);
      assert.deepEqual(fs.readFileSync(blob), content);
      await select({ provider: "local", binding: "", days: 0 });
      const local = (await send("upload", upload)).files[0];
      assert.equal(local.version, 2);
      assert.equal(local.mirror, undefined);
      assert.equal((await send("downloadMirror", file)).data, upload.data);
      await send("deleteFile", { file: local.id, sha256: local.sha256, confirmed: true });
      // Switching the destination or deleting v2 must not recycle its number.
      // An operator may still have the downloaded v2 even after removal.
      await ctx.restart();
      await select();
      const nextBytes = Buffer.from("Revised synthetic invoice\n");
      const nextUpload = { ...request, id: randomUUID(), data: nextBytes.toString("base64") };
      const next = (await send("upload", nextUpload)).files[0];
      assert.equal(next.mirror.state, "Verified");
      assert.equal(next.sha256, hash(nextBytes));
      assert.equal(next.version, 3, "a new verified copy must not reuse a removed version");
      const verified = { file: next.id, sha256: next.sha256 };
      assert.equal((await send("downloadMirror", verified)).data, nextUpload.data);
      assert.equal((await send("downloadMirror", file)).data, upload.data);
      assert.deepEqual((await send("upload", nextUpload)).files.map(f => f.version), [3, 1]);
      assert.equal(requests.filter(r => r.method === "PUT").length, 2);
      const count = requests.length;
      provision({ prefix: "other" });
      await assert.rejects(send("downloadMirror", file));
      assert.equal(requests.length, count);
      await assert.rejects(send("upload", { ...upload, profileBinding: binding }));
      fs.renameSync(providerFile, providerFile + ".saved");
      fs.symlinkSync(providerFile + ".saved", providerFile);
      await assert.rejects(select());
      fs.unlinkSync(providerFile);
      fs.renameSync(providerFile + ".saved", providerFile);
      provision();
      const raw = fs.readFileSync(path.join(stateDir, "operations.json"), "utf8");
      for (const key of ["accessKeyId", "secretAccessKey", "endpoint", "prefix", "bucket"])
        assert.ok(!raw.includes(profile[key]));
    },
  );
test("lost S3 response is reconciled without resending, failed or tampered copies never replace local bytes", async (t) => {
  const { send, unknown, requests, provision, directory, profile, stateDir } = await setup(t);
  const { binding } = (await send("status")).providers[0];
  await send("storage", { ...settings, binding });
  unknown();
  const first = (await send("upload", { ...upload, profileBinding: binding })).files[0];
  assert.equal(first.mirror.state, "Outcome unknown");
  const file = { file: first.id, sha256: first.sha256, confirmed: true };
  await assert.rejects(send("retryMirror", file));
  assert.equal((await send("checkMirror", file)).files[0].mirror.state, "Verified");
  assert.equal(requests.filter((x) => x.method === "PUT").length, 1);
  await assert.rejects(send("storage", { types: ["text/plain"], limit: 3200 }));
  const objects = fs.readdirSync(directory, { recursive: true }).filter((f) => f.endsWith("._S3rver_object"));
  assert.equal(objects.length, 1);
  const original = fs.readFileSync(path.join(directory, objects[0]));
  assert.deepEqual(original, content);
  fs.writeFileSync(path.join(directory, objects[0]), "tampered");
  await assert.rejects(send("downloadMirror", file));
  await assert.rejects(send("recoverFile", file));
  assert.deepEqual(fs.readFileSync(path.join(stateDir, "blobs", first.id)), content);
  assert.equal((await send("checkMirror", file)).files[0].mirror.state, "Outcome unknown");
  await assert.rejects(send("retryMirror", file));
  fs.unlinkSync(path.join(directory, objects[0]));
  assert.equal((await send("checkMirror", file)).files[0].mirror.state, "Missing");
  assert.equal((await send("retryMirror", file)).files[0].mirror.state, "Verified");
  provision({ accessKeyId: randomBytes(12).toString("hex") });
  const denied = (await send("upload", { ...upload, profileBinding: binding })).files[0];
  assert.equal(denied.mirror.state, "Rejected");
  const retry = { file: denied.id, sha256: denied.sha256, confirmed: true };
  provision();
  assert.equal((await send("retryMirror", retry)).files[0].mirror.state, "Verified");
  await assert.rejects(send("retryMirror", retry));
});

for (const go of [true, false])
  test(
    (go ? "Go" : "Node") + " browser selects a provisioned vault, reopens policy and restores local bytes",
    async (t) => {
      const { root, home, profile, requests, stateDir, unknown, directory } = await setup(t, go);
      const prior = process.env.KIMEPOP_GUI_HOME;
      process.env.KIMEPOP_GUI_HOME = home;
      t.after(() => {
        if (prior) process.env.KIMEPOP_GUI_HOME = prior;
        else delete process.env.KIMEPOP_GUI_HOME;
      });
      const server = await require("../gui/server")({ port: "0", chooseFolder: async () => root });
      t.after(() => server.close());
      const browser = await require("playwright").chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      page.setDefaultTimeout(6000);
      const base = "http://127.0.0.1:" + server.address().port;
      const button = (name) => page.getByRole("button", { name, exact: true }).first();
      const click = (name) => button(name).click();
      const dialog = page.locator("dialog[open]").last();
      const confirm = (name) => dialog.getByRole("button", { name, exact: true }).click();
      const shot = async (name) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "ops-vault-" + name + ".png") });
      };
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      await page.goto(base + "/");
      await click("Open project");
      await click("Choose folder…");
      await button("Review changes").waitFor();
      await page.goto(base + "/?view=files" + new URL(page.url()).hash);
      // Removing the last copy and reloading must not reuse an old
      // confirmation label. A different filename still starts at v1.
      for (const version of [1, 2]) {
        await click("Upload file");
        await dialog.locator('input[type="file"]').setInputFiles({
          name: "archive-sample.txt",
          mimeType: upload.type,
          buffer: Buffer.from("private test " + version),
        });
        await confirm("Store file");
        await dialog.waitFor({ state: "hidden" });
        await button("Delete").waitFor();
        const row = page.locator(".ops-version").filter({ hasText: "archive-sample.txt" });
        assert.ok((await row.innerText()).includes("v" + version + " · text/plain"), "deleted labels stay retired");
        await row.getByRole("button", { name: "Delete", exact: true }).click();
        await dialog.getByText(new RegExp("archive-sample[.]txt v" + version + " ")).waitFor();
        if (version === 2) {
          await shot("delete-v2-" + (go ? "go" : "node"));
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          assert.equal(await row.count(), 1);
          await button("Delete").press("Enter");
        }
        await confirm("Delete version");
        await row.waitFor({ state: "detached" });
        await page.reload();
      }
      assert.equal(requests.length, 0, "local uploads stay local");
      await click("Storage settings");
      const picker = button("Storage provider · Local only");
      await picker.press("Enter");
      await page.keyboard.press("Escape");
      assert.ok(await picker.evaluate((e) => document.activeElement === e));
      await picker.press("Enter");
      await page.getByRole("option", { name: /Test vault/ }).click();
      const days = dialog.getByLabel("Keep versions for (days)");
      await days.fill("0");
      await confirm("Save settings");
      await dialog
        .getByRole("alert")
        .filter({ hasText: /at least 1 day/ })
        .waitFor();
      await days.fill("2");
      await shot("settings");
      await confirm("Save settings");
      await dialog.waitFor({ state: "hidden" });
      await page.reload();
      await page
        .getByText(/Test vault/)
        .first()
        .waitFor();
      unknown();
      await click("Upload file");
      await dialog
        .locator('input[type="file"]')
        .setInputFiles({ name: upload.name, mimeType: upload.type, buffer: content });
      await confirm("Store file");
      await button("Check status").waitFor();
      assert.equal(await button("Retry upload").count(), 0, "unknown delivery cannot be resent");
      await shot("unknown");
      await page.reload();
      await click("Check status");
      await button("Download S3 copy").waitFor();
      assert.equal(requests.filter((x) => x.method === "PUT").length, 1);
      assert.equal(await button("Delete").count(), 0);
      const pending = page.waitForEvent("download");
      await click("Download S3 copy");
      assert.deepEqual(fs.readFileSync(await (await pending).path()), content);
      const [f] = JSON.parse(fs.readFileSync(path.join(stateDir, "operations.json"))).files;
      const blob = path.join(stateDir, "blobs", f.id);
      fs.unlinkSync(blob);
      await click("Restore local");
      await dialog.getByText(/invoice.txt v1/).waitFor();
      await confirm("Restore version");
      await dialog.waitFor({ state: "hidden" });
      assert.deepEqual(fs.readFileSync(blob), content);
      await page.locator("#notice").waitFor({ state: "hidden" });
      await shot("verified");
      await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
      await page.setViewportSize({ width: 768, height: 930 });
      await button("Restore local").scrollIntoViewIfNeeded();
      await shot("dark");
      await page.setViewportSize({ width: 320, height: 900 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await button("Restore local").scrollIntoViewIfNeeded();
      assert.ok(await page.locator(".ops-page").evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await shot("phone");
      await click("Details");
      await dialog.getByText("SHA-256").waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      // Emulate a lost object in this private test provider. Only explicit
      // verification may enable the conditional retry of this exact version.
      const objects = fs.readdirSync(directory, { recursive: true }).filter((f) => f.endsWith("._S3rver_object"));
      assert.equal(objects.length, 1);
      const object = path.join(directory, objects[0]);
      assert.deepEqual(fs.readFileSync(object), content);
      fs.unlinkSync(object);
      assert.equal(await button("Retry upload").count(), 0);
      await button("Verify S3 copy").press("Enter");
      await page.getByText("Missing", { exact: true }).waitFor();
      assert.deepEqual(fs.readFileSync(blob), content);
      await click("Retry upload");
      await dialog.getByText(/invoice.txt v1 to Test vault/).waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.equal(requests.filter((r) => r.method === "PUT").length, 1);
      assert.equal(fs.existsSync(object), false);
      await page.reload();
      await button("Retry upload").press("Enter");
      await dialog.getByText(/cannot overwrite an existing object/).waitFor();
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url().endsWith("/operations") && r.request().postDataJSON().action === "retryMirror"),
        confirm("Retry upload"),
      ]);
      assert.equal(response.status(), 200);
      const decision = response.request().postDataJSON();
      assert.deepEqual([decision.file, decision.sha256, decision.confirmed], [f.id, f.sha256, true]);
      await button("Download S3 copy").waitFor();
      const puts = requests.filter((r) => r.method === "PUT");
      assert.equal(puts.length, 2);
      assert.equal(puts[0].key, puts[1].key);
      assert.ok(puts[1].signed && puts[1].conditional === "*");
      assert.deepEqual(fs.readFileSync(object), content);
      assert.deepEqual(fs.readFileSync(blob), content);
      await page.reload();
      await button("Verify S3 copy").waitFor();
      assert.equal(await button("Retry upload").count(), 0);
      const after = JSON.parse(fs.readFileSync(path.join(stateDir, "operations.json"))).files;
      assert.deepEqual(after.map(item => [item.id, item.version, item.mirror.state]), [[f.id, 1, "Verified"]]);
      for (const key of ["accessKeyId", "secretAccessKey", "endpoint", "bucket", "prefix"])
        assert.ok(!(await page.content()).includes(profile[key]));
      assert.deepEqual(errors, []);
    },
  );
