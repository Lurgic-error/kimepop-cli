const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { fixture } = require("./fixtures/server-reload.cjs");
const live = { skip: process.env.KP_OPERATIONS_LIVE !== "1", timeout: 240000 };
test(
  "development reload restarts the actual API once per saved batch, binds the source and stops watching on stop",
  live,
  async (t) => {
    const { file, op, prepare, change, status, until, revision, wait } = await fixture(t);
    const state = await status();
    assert.equal(state.reload?.state, "available");
    await op({ ...(await prepare("start")), watch: true, confirmed: false }, 422);
    await op({ ...(await prepare("start")), watch: "true" }, 422);
    assert.equal((await status()).server.status, "Stopped");
    const request = { ...(await prepare("start")), watch: true };
    await op(request);
    const first = await until((s) => !s.current && s.server.status === "Running");
    assert.equal(first.reload.state, "watching");
    assert.equal(first.reload.count, 0);
    assert.equal(first.server.revision, revision);
    const { origin } = first.server;
    assert.equal((await fetch(origin + "/health")).status, 200);
    const create = await fetch(origin + "/api/v1/tickets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "still here" }),
    });
    assert.equal(create.status, 201);
    await create.arrayBuffer();
    const marker = file("src/modules/ticket/no-reload.txt");
    fs.writeFileSync(marker, "ignored");
    await wait(1200);
    assert.equal((await status()).server.origin, origin);
    fs.unlinkSync(marker);
    change();
    change();
    change();
    const second = await until((s) => !s.current && s.reload?.count === 1);
    assert.equal(second.server.status, "Running");
    assert.notEqual(second.server.revision, revision);
    assert.notEqual(second.server.origin, origin);
    assert.equal(second.runs.filter((r) => r.title === "Reload server" && r.status === "Passed").length, 1);
    const records = await fetch(second.server.origin + "/api/v1/tickets");
    assert.equal(records.status, 200);
    assert.equal(records.headers.get("X-Local-Edit"), "3");
    assert.match(await records.text(), /still here/);
    assert.equal((await op({ action: "lookup", id: request.id })).run.status, "Passed");
    fs.appendFileSync(file(".env"), "\nAPP_ENV=changed\n");
    change();
    const paused = await until((s) => s.reload?.state === "paused");
    assert.equal(paused.server.origin, second.server.origin);
    assert.doesNotMatch(JSON.stringify(paused.reload), /APP_ENV|ticket\.spec|\.env|\.db/);
    assert.equal(paused.runs.filter((r) => r.title === "Reload server").length, 1);
    await op(await prepare("stop"));
    await until((s) => !s.current && s.server.status === "Stopped");
    change();
    await wait(1200);
    assert.equal((await status()).server.status, "Stopped");
  },
);
test("a non-static module pauses reload and leaves Stop usable without evaluating it", live, async (t) => {
  const { file, prepare, op, until } = await fixture(t);
  await op({ ...(await prepare("start")), watch: true });
  const first = await until((s) => !s.current && s.server.status === "Running");
  fs.appendFileSync(file("src/modules/ticket/ticket.spec.js"), "\n// outside the editor's static format\n");
  const paused = await until((s) => s.reload?.state === "paused");
  assert.equal(paused.server.origin, first.server.origin);
  assert.equal(paused.reload.count, 0);
  await op(await prepare("stop"));
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if ((await op({ action: "status" })).server.status === "Stopped") return;
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.fail("the local server stayed up");
});
test(
  "a second operator cannot inherit development reload and a normal restart clears it",
  live,
  async (t) => {
    const { app, op, prepare, change, status, until, wait } = await fixture(t);
    await op({ ...(await prepare("start")), watch: true });
    const original = await until((s) => !s.current && s.server.status === "Running");
    await app.open();
    const adopted = await status();
    assert.equal(adopted.reload?.state, "paused");
    assert.equal(adopted.reload.reason, "session");
    await op(await prepare("restart"));
    const manual = await until((s) => !s.current && s.server.status === "Running");
    assert.notEqual(manual.server.origin, original.server.origin);
    assert.equal(manual.reload, undefined);
    change();
    await wait(5600);
    const same = await status();
    assert.equal(same.server.origin, manual.server.origin);
    assert.equal(same.runs.filter((r) => r.kind === "restart").length, 1);
    await op(await prepare("stop"));
    await until((s) => !s.current && s.server.status === "Stopped");
  },
);
test(
  "development reload refuses private, tenant and production profiles, changed launchers and stale consent",
  live,
  async (t) => {
    const { file, op, prepare, change, status } = await fixture(t);
    for (const [key, val] of [
      ["NODE_ENV", "production"],
      ["AUTH_MODE", "jwt"],
      ["OIDC_DISCOVERY", "true"],
      ["KIMEPOP_TENANT_MODE", "isolated"],
      ["APP_ENV", "production"],
    ]) {
      const before = process.env[key];
      process.env[key] = val;
      const result = await status();
      assert.notEqual(result.reload?.state, "available", key);
      await op({ ...(await prepare("start")), watch: true }, 422);
      if (before === undefined) delete process.env[key];
      else process.env[key] = before;
    }
    const launch = file("src/index.js"),
      source = fs.readFileSync(launch);
    fs.appendFileSync(launch, "\n// custom entrypoint");
    assert.notEqual((await status()).reload?.state, "available");
    fs.writeFileSync(launch, source);
    const review = await prepare("start");
    change();
    await op({ ...review, watch: true }, 422);
    assert.equal((await status()).server.status, "Stopped");
  },
);
