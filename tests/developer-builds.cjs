const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { lab, go, digest } = require("./fixtures/release-lab.cjs");

test(
  "developer artifacts require Go, matching saved source and an explicit fresh review",
  { skip: !go, timeout: 120000 },
  async (t) => {
    const ctx = await lab(t);
    const { submit, status, call } = ctx;
    for (const payload of [
      { format: "binary", confirmed: false },
      { format: "package", prepared: false },
      { format: "binary", destination: "bin/custom" },
      { format: "binary", revision: "old" },
      { format: "binary", workspaceTarget: "staging" },
      { format: "release" },
      { format: ["package"] },
    ]) {
      const id = await submit("buildExport", payload, 422);
      assert.equal((await status()).runs.length, 0);
      assert.ok(id);
    }
    await call("downloadBuild", { build: randomUUID(), sha256: "a".repeat(64) }, 422);
    assert.ok(!fs.existsSync(path.join(ctx.stateDir, "developer-builds")));
  },
);

test(
  "Node projects cannot request Go outputs, verification or probe controls through a direct action",
  { timeout: 120000 },
  async (t) => {
    const ctx = await lab(t, { node: true });
    const { page, errors } = await ctx.open();
    assert.equal(await page.getByText("Developer builds", { exact: true }).count(), 0);
    await ctx.submit("buildExport", { format: "package" }, 422);
    await ctx.call("reviewReleaseCheck", { release: randomUUID(), check: "smoke" }, 422);
    await ctx.submit("checkRelease", { review: randomUUID() }, 422);
    const state = await ctx.status();
    assert.equal(state.runs.length, 0);
    assert.deepEqual(errors, []);
  },
);

test(
  "private Go builds keep the two exact outputs after restart and reject stale or foreign bytes",
  { skip: !go, timeout: 420000 },
  async (t) => {
    const ctx = await lab(t);
    const { root, status, call, submit, completed } = ctx;
    const id = await submit("buildExport", { format: "binary" });
    assert.equal((await completed(id)).kind, "buildExport");
    const first = (await status()).builds[0];
    assert.equal(first.name, process.platform === "win32" ? "desk.exe" : "desk");
    assert.equal(first.id, id);
    assert.equal(first.revision, ctx.revision);
    assert.equal(first.format, "binary");
    assert.equal(first.sha256.length, 64);
    assert.ok(first.size > 1 << 20);
    await submit("buildExport", { format: "binary" }, 422);
    const zip = await submit("buildExport", { format: "package" });
    await completed(zip);
    await ctx.restart();
    const state = await status();
    assert.deepEqual(
      state.builds.map((b) => b.id),
      [zip, id],
    );
    assert.equal(state.releases.length, 0);
    assert.equal(state.builds[0].name, "desk.zip");
    await submit("buildExport", { format: "package" }, 422);
    await call("planRelease", { release: id, direction: "deploy", packet: {} }, 422);
    const file = path.join(ctx.stateDir, "developer-builds", id);
    assert.equal(digest(fs.readFileSync(file)), first.sha256);
    assert.equal(fs.lstatSync(file).mode & 0o077, 0);
    const selection = { build: id, sha256: first.sha256 };
    const read = (payload, session = ctx.session) =>
      fetch(ctx.origin + "/operations", {
        method: "POST",
        headers: { origin: ctx.origin, "content-type": "application/json", "x-kimepop-session": session },
        body: JSON.stringify({ action: "downloadBuild", revision: ctx.revision, ...selection, ...payload }),
      });
    assert.equal((await read({}, randomUUID())).status, 403);
    for (const bad of [{ build: zip }, { sha256: "0".repeat(64) }, { path: file }, { revision: "old" }])
      assert.equal((await read(bad)).status, 422);
    const full = await read({});
    assert.equal(full.status, 200);
    assert.equal(full.headers.get("content-type"), "application/octet-stream");
    assert.equal(digest(Buffer.from(await full.arrayBuffer())), first.sha256);
    const other = path.join(ctx.dir, "different");
    fs.renameSync(file, other);
    fs.symlinkSync(other, file);
    assert.equal((await read({})).status, 422);
    fs.unlinkSync(file);
    fs.renameSync(other, file);
    const handle = fs.openSync(file, "r+");
    const original = Buffer.alloc(1);
    try {
      fs.readSync(handle, original, 0, 1, 0);
      fs.writeSync(handle, Buffer.from([original[0] ^ 1]), 0, 1, 0);
      assert.equal((await read({})).status, 422);
      fs.writeSync(handle, original, 0, 1, 0);
    } finally {
      fs.closeSync(handle);
    }
    for (const invalid of [{ confirmed: false }, { sha256: "0".repeat(64) }, { build: zip }])
      await submit("removeBuild", { ...selection, ...invalid }, 422);
    assert.equal(fs.existsSync(file), true);
    await submit("removeBuild", selection);
    assert.equal(fs.existsSync(file), false);
    assert.deepEqual(
      (await status()).builds.map((b) => b.id),
      [zip],
    );
    assert.equal((await read({})).status, 422);
    assert.equal(fs.readFileSync(path.join(root, "bin", "desk"), "utf8"), "authored binary");
    assert.equal(fs.readFileSync(path.join(root, "bin", "desk.zip"), "utf8"), "authored package");
    assert.equal((await ctx.project()).revision, ctx.revision);
    assert.equal(fs.existsSync(ctx.invocations), false);
  },
);
