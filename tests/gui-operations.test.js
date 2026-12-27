const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomUUID, createHash } = require("node:crypto");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const operations = require("../gui/operations");
const nodeCLI = [process.execPath, require.resolve("../bin/cli")];

function fixture(t, go = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-ops-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "demo"),
    stateDir = path.join(dir, "state");
  fs.mkdirSync(stateDir, { mode: 0o700 });
  const cli = go ? [process.env.KIMEPOP_GO] : nodeCLI;
  const env = () => ({
    ...process.env,
    NODE_ENV: "test",
    APP_ENV: "development",
    AUTH_MODE: "dev",
    DATABASE_URL: path.join(root, "demo.db"),
    DB_DRIVER: "sqlite",
    LOG_LEVEL: "silent",
  });
  const run = (cwd, ...args) =>
    execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, env: env(), stdio: "pipe" });
  run(dir, "new", "demo", "--db", "sqlite");
  run(
    root,
    "m",
    "ticket",
    "-f",
    go ? "name:string!" : "name:string!,source:file",
    ...(go ? ["--files"] : []),
  );
  const { read } = require("../gui/project")(root, cli);
  const create = () => {
    const service = operations({ root, cli, read, env, stateDir });
    t.after(() => service.close());
    return service;
  };
  const service = create(),
    status = () => service.handle({ action: "status" });
  const send = (action, extra = {}) =>
    service.handle({ action, id: randomUUID(), revision: read().revision, ...extra });
  const wait = async (id) => {
    const deadline = Date.now() + 600000;
    while (Date.now() < deadline) {
      const record = (await status()).runs.find((r) => r.id === id);
      if (record && !["Running", "Starting"].includes(record.status)) return record;
      await new Promise((ok) => setTimeout(ok, 100));
    }
    throw Error("operation timeout");
  };
  return { root, stateDir, read, service, status, send, wait, env, run, create };
}
test("operations are allowlisted, idempotent and revision bound", async (t) => {
  const { send, status, create, stateDir, service } = fixture(t);
  await assert.rejects(send("exec", { command: "bad" }));
  await assert.rejects(send("start", { revision: "stale" }));
  await assert.rejects(send("schedule", { task: "rm", minutes: 5 }));
  await assert.rejects(send("schedule", { task: "doctor", minutes: 0 }));
  const id = randomUUID();
  await send("schedule", { task: "doctor", minutes: 15, id });
  await send("schedule", { task: "doctor", minutes: 15, id });
  await assert.rejects(send("schedule", { task: "doctor", minutes: 30, id }));
  assert.equal((await status()).schedules.length, 1);
  await service.close();
  const next = create();
  assert.equal((await next.handle({ action: "status" })).schedules.length, 1);
  assert.ok(fs.readdirSync(stateDir).length);
});
test("private file store checks content and refuses stale deletions", async (t) => {
  const { send, status, service } = fixture(t);
  const bytes = Buffer.from("invoice fixture"),
    data = bytes.toString("base64");
  await send("storage", { limit: 100, types: ["text/plain"] });
  await assert.rejects(send("upload", { name: "../a.txt", type: "text/plain", data }));
  await assert.rejects(send("upload", { name: "a.txt", type: "image/png", data }));
  await send("upload", { name: "a.txt", type: "text/plain", data });
  const file = (await status()).files[0];
  const hash = createHash("sha256").update(bytes).digest("hex");
  assert.equal(file.sha256, hash);
  assert.equal((await service.handle({ action: "download", file: file.id })).data, data);
  await assert.rejects(send("deleteFile", { file: file.id, sha256: "bad", confirmed: true }));
  await send("deleteFile", { file: file.id, sha256: hash, confirmed: true });
  assert.equal((await status()).files.length, 0);
});
const runnable = process.env.KP_OPERATIONS_LIVE === "1";
for (const go of [false, true])
  test(
    (go ? "Go" : "Node") + " managed process serves API, reports tests and stops",
    { skip: !runnable },
    async (t) => {
      const { env, run, root, send, status, service, wait } = fixture(t, go);
      if (go) {
        run(root, "migrate", "create", "initial");
        run(root, "migrate", "apply");
      } else
        execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, env: env(), stdio: "pipe" });
      await send("notify", { events: ["domain", "failure", "success"], filter: "CREATED" });
      await send("storage", { limit: 200, types: ["text/plain"] });
      const bytes = Buffer.from("test attachment contents");
      await send("upload", { name: "fixture.txt", type: "text/plain", data: bytes.toString("base64") });
      const file = (await status()).files[0];
      assert.deepEqual(service.fileBody(file.id).bytes, bytes);
      const id = randomUUID();
      await send("start", { id });
      const started = await wait(id);
      assert.equal(started.status, "Passed", JSON.stringify(started));
      assert.match(service.origin(), /^http:\/\/127\.0\.0\.1:\d+$/);
      assert.equal((await fetch(service.origin() + "/health")).status, 200);
      const result = await fetch(service.origin() + "/api/v1/tickets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Private ticket" }),
      });
      assert.equal(result.status, 201);
      await new Promise((ok) => setTimeout(ok, 300));
      assert.ok((await status()).inbox.some((x) => x.kind === "domain"));
      assert.doesNotMatch(JSON.stringify(await status()), /Private ticket/);
      const recordId = (await result.json()).data.ticketId;
      const endpoint = service.origin() + "/api/v1/tickets/" + recordId;
      if (go) {
        const form = new FormData();
        form.set("file", new Blob([bytes], { type: "text/plain" }), "fixture.txt");
        const added = await fetch(endpoint + "/files", { method: "POST", body: form });
        assert.equal(added.status, 201);
        const r = await added.json();
        assert.equal(r.data.sha256, file.sha256);
        const oversized = new FormData();
        oversized.set("file", new Blob([Buffer.alloc(201, 65)]), "large.txt");
        assert.ok((await fetch(endpoint + "/files", { method: "POST", body: oversized })).status >= 400);
      } else {
        const patch = (url) =>
          fetch(url, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ source: file.id }),
          });
        assert.equal((await patch(endpoint)).status, 403);
        await send("link", {
          file: file.id,
          sha256: file.sha256,
          confirmed: true,
          module: "ticket",
          recordId,
          actor: "dev-user",
        });
        const saved = await patch(endpoint);
        assert.equal(saved.status, 200);
        assert.equal((await saved.json()).data.source, file.id);
        await send("unlink", { file: file.id, confirmed: true });
        await assert.rejects(send("deleteFile", { file: file.id, confirmed: true, sha256: file.sha256 }));
      }
      assert.ok(
        (await status()).inbox.filter((x) => x.kind === "domain").every((x) => x.message.includes("CREATED")),
      );
      const stop = randomUUID();
      await send("stop", { id: stop, confirmed: true });
      assert.equal((await wait(stop)).status, "Passed");
      assert.equal(service.origin(), null);
      const schema = randomUUID();
      await send("run", { task: "schema", id: schema });
      const verified = await wait(schema);
      assert.equal(verified.status, "Passed", JSON.stringify(verified));
      const tests = randomUUID();
      await send("run", { task: "tests", id: tests });
      const suite = await wait(tests);
      assert.equal(suite.status, "Passed", JSON.stringify(suite));
      assert.ok(suite.counts.passed > 0);
    },
  );

test("extensions and release actions reject forged paths and unapproved runs", async (t) => {
  const { send, status } = fixture(t);
  await assert.rejects(send("extension", { name: "../../shell", confirmed: true }));
  await assert.rejects(send("release", { versionName: "../../invalid" }));
  await assert.rejects(send("execute", { approval: "untrusted", confirmed: true }));
  await send("plugin", { name: "requestId", enabled: true, confirmed: true });
  assert.deepEqual((await status()).plugins, ["requestId"]);
  await send("plugin", { name: "requestId", enabled: false, confirmed: true });
  assert.deepEqual((await status()).plugins, []);
});
for (const go of [false, true])
  test(
    (go ? "Go" : "Node") + " signed artifact binds approved revision and catches edits",
    { skip: !runnable || (go && !process.env.KP_GO_RELEASE_TEST) },
    async (t) => {
      const { privateKey, publicKey } = require("node:crypto").generateKeyPairSync("ed25519");
      const seed = privateKey.export({ type: "pkcs8", format: "der" }).subarray(-32);
      const key = publicKey.export({ type: "spki", format: "der" }).subarray(-32);
      const old = { ...process.env };
      t.after(() => {
        process.env = old;
      });
      delete process.env.KIMEPOP_GUI_RELEASES;
      process.env.KIMEPOP_RELEASE_SIGNING_SEED = seed.toString("base64");
      process.env.KIMEPOP_RELEASE_KEY = key.toString("base64");
      const { root, stateDir, send, status, wait, service, create } = fixture(t, go);
      const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
      git("init", "-q");
      if (!go)
        execFileSync(
          "npm",
          ["install", "--package-lock-only", "--offline", "--no-audit", "--ignore-scripts"],
          { cwd: root, stdio: "pipe" },
        );
      git("add", ".");
      git(
        "-c",
        "user.name=Synthetic Fixture",
        "-c",
        "user.email=ci@example.invalid",
        "-c",
        "core.hooksPath=/dev/null",
        "commit",
        "-q",
        "-m",
        "Synthetic release",
      );
      const id = randomUUID();
      await send("release", { id, versionName: "v1.0.0", confirmed: true });
      const result = await wait(id);
      assert.equal(result.status, "Passed", JSON.stringify(result));
      const artifact = (await status()).releases[0];
      assert.equal(artifact.commit, git("rev-parse", "HEAD").toString().trim());
      const check = randomUUID();
      await send("verifyRelease", { id: check, release: artifact.id });
      assert.equal((await wait(check)).status, "Passed");

      const runner = path.join(stateDir, "private-runner");
      const log = path.join(stateDir, "runner-log");
      const code = [
        "#!/bin/sh",
        "set -eu",
        '[ "$2" = demo ] && [ "$3" = local ] || exit 22',
        '[ -z "${DATABASE_URL:-}" ] && [ -z "${KIMEPOP_RELEASE_SIGNING_SEED:-}" ] || exit 21',
        '/bin/cat > "' + path.join(stateDir, "receipt") + '"',
        'echo "$1 $4 $5 $6" >> "' + log + '"',
        '[ "$4" != failExample ] || exit 23',
        "",
      ].join("\n");
      fs.writeFileSync(runner, code, { mode: 0o700 });
      process.env.KIMEPOP_RELEASE_RUNNER = runner;
      const packetData = {
        action: "deploy",
        id: "fixture123",
        project: "demo",
        environment: "local",
        artifact: artifact.sha256,
        commit: artifact.commit,
        runner: createHash("sha256").update(fs.readFileSync(runner)).digest("hex"),
        expires: new Date(Date.now() + 300000).toISOString(),
      };
      const sign = (settings = {}) => {
        const raw = Buffer.from(JSON.stringify({ ...packetData, ...settings }));
        const signature = require("node:crypto").sign(
          null,
          Buffer.concat([Buffer.from("kimepop-release-v1\0"), raw]),
          privateKey,
        );
        return { approval: raw.toString("base64"), signature: signature.toString("base64") };
      };
      const plan = (direction, packet) => send("planRelease", { direction, packet, release: artifact.id });
      const run = async (review) => {
        const id = randomUUID();
        await send("execute", { id, review: review.id, confirmed: true, environment: "local" });
        return wait(id);
      };
      const packet = sign();
      await assert.rejects(plan("rollback", packet));
      await assert.rejects(plan("deploy", sign({ expires: "2001-01-01T00:00:00Z" })));
      await assert.rejects(plan("deploy", sign({ commit: "0".repeat(40) })));
      await assert.rejects(plan("deploy", sign({ runner: "0".repeat(64) })));
      assert.equal(fs.existsSync(log), false);
      const deploy = await plan("deploy", packet);
      await assert.rejects(send("execute", { review: deploy.id, confirmed: true, environment: "local" }));
      process.env.KIMEPOP_GUI_RELEASES = "enabled";
      await assert.rejects(send("execute", { review: deploy.id, confirmed: true, environment: "elsewhere" }));
      const deployed = await run(deploy);
      assert.equal(deployed.status, "Passed", JSON.stringify(deployed));
      const observedDigest = () =>
        createHash("sha256")
          .update(fs.readFileSync(path.join(stateDir, "receipt")))
          .digest("hex");
      assert.equal(observedDigest(), artifact.sha256);
      await assert.rejects(plan("deploy", packet));
      // A subsequent release advances the checkout. Rollback must verify the
      // prior commit while leaving even uncommitted current sources intact.
      const index = path.join(root, go ? "main.go" : "src/index.js");
      fs.appendFileSync(index, "\n// Next release\n");
      git("add", ".");
      git(
        "-c",
        "user.name=Synthetic Fixture",
        "-c",
        "user.email=ci@example.invalid",
        "-c",
        "core.hooksPath=/dev/null",
        "commit",
        "-qm",
        "Next release",
      );
      const current = git("rev-parse", "HEAD").toString().trim();
      assert.notEqual(current, artifact.commit);
      fs.appendFileSync(index, "// Work in progress\n");
      const before = fs.readFileSync(index, "utf8");
      await assert.rejects(plan("deploy", sign({ id: "outdated" })));
      const rollbackPacket = sign({ action: "rollback", id: "recoverExample" });
      const rollback = await plan("rollback", rollbackPacket);
      const failedPacket = sign({ action: "rollback", id: "failExample" });
      const recovered = await run(rollback);
      assert.equal(recovered.status, "Passed", JSON.stringify(recovered));
      assert.equal(observedDigest(), artifact.sha256);
      await assert.rejects(plan("rollback", rollbackPacket));
      const failed = await run(await plan("rollback", failedPacket));
      assert.equal(failed.status, "Outcome unknown");
      await assert.rejects(plan("rollback", failedPacket));
      assert.equal(fs.readFileSync(index, "utf8"), before);
      assert.equal(git("rev-parse", "HEAD").toString().trim(), current);
      assert.deepEqual(
        fs.readFileSync(log, "utf8").trim().split("\n"),
        ["deploy fixture123", "rollback recoverExample", "rollback failExample"].map(
          (k) => k + " " + artifact.commit + " " + artifact.sha256,
        ),
      );
      const history = (await status()).runs.filter((r) => r.kind === "execute");
      assert.deepEqual(
        history.map((r) => r.release.approval),
        ["failExample", "recoverExample", "fixture123"],
      );
      assert.ok(
        history.every(
          (r) =>
            r.release.commit === artifact.commit &&
            r.release.artifact === artifact.sha256 &&
            r.release.environment === "local" &&
            r.release.runner === packetData.runner,
        ),
      );
      assert.equal((await status()).releases[0].lastRun.approval, "recoverExample");
      assert.ok(!JSON.stringify(history).includes(packet.signature));
      fs.appendFileSync(path.join(stateDir, "releases", artifact.id, go ? "api" : "service.zip"), "tampered");
      const bad = randomUUID();
      await send("verifyRelease", { id: bad, release: artifact.id });
      assert.equal((await wait(bad)).status, "Failed");
      await assert.rejects(plan("rollback", sign({ id: "afterEdit", action: "rollback" })));
      await service.close();
      const reopened = await create().handle({ action: "status" });
      assert.deepEqual(
        reopened.runs.filter((r) => r.kind === "execute"),
        history,
      );
    },
  );
test("Go install requires trusted signature and blocks unknown names", { skip: !runnable }, async (t) => {
  const { privateKey, publicKey } = require("node:crypto").generateKeyPairSync("ed25519");
  const old = process.env.KIMEPOP_EXTENSION_KEYS;
  t.after(() => {
    if (old) process.env.KIMEPOP_EXTENSION_KEYS = old;
    else delete process.env.KIMEPOP_EXTENSION_KEYS;
  });
  process.env.KIMEPOP_EXTENSION_KEYS = JSON.stringify({
    publisher: publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("base64"),
  });
  const { send, status, wait } = fixture(t, true);
  const raw = Buffer.from(
    JSON.stringify({
      name: "address",
      version: "v1.0.0",
      minimum: "v0.4.0",
      maximum: "v1.0.0",
      description: "Reusable address",
      fragment: { fields: { area: "string!" } },
    }),
  );
  const signature = require("node:crypto").sign(
    null,
    Buffer.concat([Buffer.from("kimepop-extension-v1\0"), raw]),
    privateKey,
  );
  const bundle = {
    key: "publisher",
    manifest: raw.toString("base64"),
    signature: signature.toString("base64"),
  };
  await assert.rejects(send("inspectBundle", { bundle: { ...bundle, key: "other" } }));
  const preview = await send("inspectBundle", { bundle });
  assert.equal(preview.name, "address");
  const install = randomUUID();
  await send("addBundle", { id: install, review: preview.id, confirmed: true });
  assert.equal((await wait(install)).status, "Passed");
  assert.equal((await status()).signed[0].name, "address");
  const removal = randomUUID();
  await assert.rejects(
    send("removeBundle", { id: randomUUID(), name: "address", confirmed: true }),
    /review/i,
  );
  const plan = await send("reviewRemoval", { name: "address", sha256: preview.sha256 });
  await send("removeBundle", { id: removal, name: "address", review: plan.id, confirmed: true });
  assert.equal((await wait(removal)).status, "Passed");
  assert.equal((await status()).signed.length, 0);
  const builtin = randomUUID();
  await assert.rejects(send("extension", { id: randomUUID(), name: "ledger", confirmed: true }), /review/i);
  const ledger = await send("reviewPackage", { name: "ledger" });
  assert.ok(ledger.paths.includes("internal/addons/ledger/ledger.go"));
  await send("extension", { id: builtin, name: "ledger", review: ledger.id, confirmed: true });
  assert.equal((await wait(builtin)).status, "Passed");
  assert.ok((await status()).available.find((p) => p.name === "ledger").installed);
});

test(
  "scheduled check reaches the saved inbox without a manual run",
  { skip: !process.env.KP_SCHEDULE_TEST, timeout: 85000 },
  async (t) => {
    const { send, status } = fixture(t);
    await send("notify", { events: ["success"] });
    const {
      schedules: [s],
    } = await send("schedule", { task: "integrity", minutes: 1 });
    const deadline = Date.now() + 75000;
    while (Date.now() < deadline) {
      const state = await status(),
        run = state.runs.find((r) => r.schedule === s.id);
      if (run?.finished) {
        assert.equal(run.status, "Passed");
        assert.ok(state.inbox.some((x) => x.message.includes("File verification")));
        return;
      }
      await new Promise((ok) => setTimeout(ok, 1000));
    }
    assert.fail("No completed check");
  },
);

test("failed registry save preserves file access and rejects unsaved schedules", async (t) => {
  const { send, status, service, stateDir } = fixture(t);
  const bytes = Buffer.from("private fixture");
  const {
    files: [f],
  } = await send("upload", { name: "dates.txt", type: "text/plain", data: bytes.toString("base64") });
  const saved = path.join(stateDir, "operations.json");
  fs.renameSync(saved, saved + ".bak");
  fs.mkdirSync(saved);
  await assert.rejects(send("deleteFile", { file: f.id, sha256: f.sha256, confirmed: true }));
  await assert.rejects(send("schedule", { task: "doctor", minutes: 20 }));
  assert.deepEqual(service.fileBody(f.id).bytes, bytes);
  assert.equal((await status()).schedules.length, 0);
});

test(
  "failing Jest suite reports actionable paths without retaining supplied diagnostics",
  { skip: !runnable },
  async (t) => {
    const { root, send, status, wait, stateDir } = fixture(t);
    const canary = "SYNTHETIC_ACCESS_" + randomUUID().replaceAll("-", "");
    fs.writeFileSync(
      path.join(root, "src/safety.test.js"),
      'test("' + canary + '",()=>{throw Error("' + canary + '")})',
    );
    const id = randomUUID();
    await send("run", { task: "tests", id });
    const result = await wait(id);
    assert.equal(result.status, "Failed");
    assert.ok(result.counts.failed >= 1);
    assert.ok(result.failures.includes("src/safety.test.js"));
    assert.ok(!JSON.stringify(await status()).includes(canary));
    assert.ok(!fs.readFileSync(path.join(stateDir, "operations.json"), "utf8").includes(canary));
  },
);

test(
  "background worker accepts only read-only checks and survives the GUI host closing",
  { skip: process.env.KP_WORKER_TEST !== "1", timeout: 120000 },
  async (t) => {
    const { service, create, send, stateDir, root } = fixture(t);
    const marker = path.join(stateDir, "unexpected");
    fs.writeFileSync(
      path.join(root, "never-load.js"),
      'require("node:fs").writeFileSync(' + JSON.stringify(marker) + ',"unsafe")',
    );
    const journal = path.join(stateDir, "worker.json");
    const waitFor = async (condition, timeout = 15000) => {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        const result = await condition();
        if (result) return result;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      assert.fail("Timed out waiting for the local worker.");
    };
    const registry = path.join(stateDir, "operations.json");
    t.after(() => {
      if (fs.existsSync(registry)) fs.rmSync(registry, { force: true });
    });
    await assert.rejects(send("schedule", { task: "tests", minutes: 1, worker: true }));
    await assert.rejects(send("worker", { enabled: true }));
    await send("notify", { events: ["failure", "success"] });
    const initial = await send("schedule", { task: "integrity", minutes: 1, worker: true });
    const schedule = initial.schedules[0];
    assert.equal(schedule.worker, true);
    await send("worker", { enabled: true, confirmed: true });
    await waitFor(async () => (await service.handle({ action: "status" })).worker.status === "Running");
    await assert.rejects(send("worker", { enabled: true, confirmed: true }));
    await service.close();
    const completed = await waitFor(() => {
      if (!fs.existsSync(journal)) return;
      return JSON.parse(fs.readFileSync(journal)).runs.find((r) => r.schedule === schedule.id && r.finished);
    }, 85000);
    assert.equal(completed.status, "Passed");
    const reopened = create(),
      status = () => reopened.handle({ action: "status" });
    assert.equal((await status()).runs.filter((r) => r.schedule === schedule.id).length, 1);
    const note = (await status()).inbox.find((n) => n.run === completed.id);
    assert.ok(note);
    const { revision } = require("../gui/project")(root, nodeCLI).read();
    await reopened.handle({ action: "read", id: randomUUID(), ids: [note.id], revision });
    assert.equal((await status()).inbox.find((n) => n.run === completed.id).read, true);
    await reopened.handle({ action: "worker", id: randomUUID(), enabled: false, confirmed: true, revision });
    await waitFor(async () => (await status()).worker.status === "Stopped");
    assert.equal(fs.existsSync(marker), false);
  },
);

test("worker resumes a persisted claim without replay and excludes a second owner", async (t) => {
  const worker = require("../gui/operation-worker");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-jobs-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const token = randomUUID(),
    generation = randomUUID(),
    schedule = randomUUID(),
    id = randomUUID(),
    now = Date.now();
  const registry = path.join(dir, "operations.json");
  const data = {
    worker: { token, enabled: true },
    events: ["failure", "success"],
    schedules: [
      {
        id: schedule,
        generation,
        worker: true,
        task: "integrity",
        minutes: 20,
        next: now - 3000,
        enabled: true,
      },
      {
        id: randomUUID(),
        generation: randomUUID(),
        worker: true,
        task: "tests",
        minutes: 5,
        next: 0,
        enabled: true,
      },
    ],
    files: [],
  };
  fs.writeFileSync(registry, JSON.stringify(data));
  fs.writeFileSync(
    path.join(dir, "worker.json"),
    JSON.stringify({
      runs: [
        {
          id,
          schedule,
          due: now - 3000,
          title: "File verification",
          started: now - 1000,
          status: "Running",
          worker: true,
        },
      ],
      inbox: [],
      cursor: { [schedule]: { generation, next: now + 1200000 } },
    }),
  );
  const owned = worker.work(dir, token);
  try {
    await assert.rejects(worker.work(dir, token), (e) => e.code === "EEXIST");
    const journal = worker.journal(dir);
    assert.equal(journal.runs.length, 1);
    assert.equal(journal.runs[0].status, "Outcome unknown");
    assert.equal(journal.inbox[0].run, id);
    assert.equal(journal.inbox.length, 1);
    assert.equal(worker.next(data.schedules[0], journal), now + 1200000);
  } finally {
    data.worker.enabled = false;
    fs.writeFileSync(registry, JSON.stringify(data));
    await owned;
  }
  assert.equal(worker.control(dir, data.worker).status, "Stopped");
});

test("background checks detect tampered snapshots and releases without project execution", async (t) => {
  const worker = require("../gui/operation-worker");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-checks-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const contents = Buffer.from("synthetic bytes"),
    sha256 = createHash("sha256").update(contents).digest("hex");
  const id = randomUUID(),
    snapshot = path.join(dir, id + ".snapshot"),
    release = path.join(dir, "releases", id);
  fs.mkdirSync(release, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "backups.json"),
    JSON.stringify([{ operation: "backup", id, status: "complete", sha256 }]),
  );
  fs.writeFileSync(snapshot, contents);
  fs.writeFileSync(path.join(release, "api"), contents);
  const data = { releases: [{ id, sha256 }] };
  assert.match(await worker.verify(dir, "backupCheck", data), /^1 saved item/);
  assert.match(await worker.verify(dir, "releaseCheck", data), /^1 saved item/);
  fs.appendFileSync(snapshot, "damage");
  fs.appendFileSync(path.join(release, "api"), "damage");
  await assert.rejects(worker.verify(dir, "releaseCheck", data));
  await assert.rejects(worker.verify(dir, "backupCheck", data));
  await assert.rejects(worker.verify(dir, "tests", data));
  await assert.rejects(worker.verify(dir, "releaseCheck", { releases: [{ id: "../other", sha256 }] }));
});

test("independent host approvals cannot own the same worker journal concurrently", async (t) => {
  const worker = require("../gui/operation-worker");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-owner-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const registry = path.join(dir, "operations.json");
  const write = (token) =>
    fs.writeFileSync(registry, JSON.stringify({ worker: { token, enabled: true }, schedules: [] }));
  const one = randomUUID(),
    two = randomUUID();
  write(one);
  const first = worker.work(dir, one);
  write(two);
  const second = worker.work(dir, two);
  try {
    const result = await Promise.race([
      second.then(
        () => false,
        (e) => e.code === "EEXIST",
      ),
      new Promise((resolve) => setTimeout(() => resolve(false), 50)),
    ]);
    assert.equal(result, true);
  } finally {
    fs.writeFileSync(registry, "{}");
    await Promise.allSettled([first, second]);
  }
});

test("Node signed extensions verify exact bytes, reject code, pin dependencies and honor expiry", async (t) => {
  const { send, wait, status, root } = fixture(t);
  const { generateKeyPairSync, sign } = require("node:crypto");
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const previous = process.env.KIMEPOP_EXTENSION_KEYS;
  t.after(() => {
    if (previous) process.env.KIMEPOP_EXTENSION_KEYS = previous;
    else delete process.env.KIMEPOP_EXTENSION_KEYS;
  });
  const trust = JSON.stringify({
    local: publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("base64"),
  });
  process.env.KIMEPOP_EXTENSION_KEYS = trust;
  const manifest = {
    name: "location",
    version: "v1.0.0",
    minimum: "v3.0.0",
    maximum: "v4.0.0",
    description: "Location fields",
    fragment: { fields: { town: "string!", zone: { type: "integer", array: true } } },
  };
  const signed = (changes = {}, override) => {
    const raw = Buffer.from(override ?? JSON.stringify({ ...manifest, ...changes }));
    return {
      key: "local",
      manifest: raw.toString("base64"),
      signature: sign(null, Buffer.concat([Buffer.from("kimepop-extension-v1\0"), raw]), privateKey).toString(
        "base64",
      ),
    };
  };
  const preview = (bundle) => send("inspectBundle", { bundle });
  const install = async (review) => {
    const id = randomUUID();
    await send("addBundle", { id, review: review.id, confirmed: true });
    return wait(id);
  };
  const remove = async (item) => {
    const id = randomUUID();
    const target = item ? { name: item.name } : { recovery: true };
    const plan = await send("reviewRemoval", { ...target, ...(item ? { sha256: item.sha256 } : {}) });
    assert.deepEqual(
      plan.remove.map((p) => p.name),
      [item?.name ?? "location"],
    );
    await send("removeBundle", { id, ...target, review: plan.id, confirmed: true });
    return wait(id);
  };
  const verify = async () => {
    const id = randomUUID();
    await send("extensionTest", { id, confirmed: true });
    return wait(id);
  };
  const valid = signed();
  for (const denied of [
    { ...valid, key: "untrusted" },
    { ...valid, signature: Buffer.alloc(64).toString("base64") },
    signed({ commands: { run: "echo untrusted" } }),
    signed({ fragment: { fields: { constructor: "string" } } }),
    signed({ fragment: { response: ["arbitrary"] } }),
    signed({ minimum: "v4.0.0" }),
    signed({ maximum: "v3.3.2" }),
    signed({ expires: "1999-01-01T00:00:00Z" }),
    signed({ requires: { missing: "v1.0.0" } }),
    signed({ requires: { location: "v1.0.0" } }),
    signed({}, '{"name":"other",' + JSON.stringify(manifest).slice(1)),
  ])
    await assert.rejects(preview(denied));
  const file = path.join(root, ".kimepop/extensions.lock.json");
  const first = await preview(valid);
  assert.equal(fs.existsSync(file), false);
  assert.equal(first.fields[0].name, "town");
  assert.ok(first.fields[0].required);
  const before = Date.now;
  try {
    Date.now = () => before() + 600001;
    await assert.rejects(install(first));
  } finally {
    Date.now = before;
  }
  const review = await preview(valid);
  process.env.KIMEPOP_EXTENSION_KEYS = "{}";
  assert.equal((await install(review)).status, "Failed");
  assert.equal(fs.existsSync(file), false);
  process.env.KIMEPOP_EXTENSION_KEYS = trust;
  const committed = await preview(valid);
  assert.equal((await install(committed)).status, "Passed");
  await assert.rejects(install(committed));
  assert.equal((await status()).signed.length, 1);
  await assert.rejects(preview(valid));
  await assert.rejects(preview(signed({ name: "site", requires: { location: "v2.0.0" } })));
  const dependent = await preview(
    signed({ name: "site", requires: { location: "v1.0.0" }, fragment: { response: ["noIndex"] } }),
  );
  assert.equal((await install(dependent)).status, "Passed");
  await assert.rejects(remove(committed), /depend/i);
  assert.equal((await status()).signed.length, 2);
  assert.equal((await verify()).status, "Passed");
  const data = await send("extensionFields", { name: "location", sha256: committed.sha256 });
  assert.equal(data.fields[1].array, true);
  const exact = fs.readFileSync(file);
  const tampered = JSON.parse(exact);
  tampered.site.sha256 = "0".repeat(64);
  fs.writeFileSync(file, JSON.stringify(tampered));
  assert.equal((await verify()).status, "Failed");
  await assert.rejects(send("extensionFields", { name: "location", sha256: committed.sha256 }));
  fs.writeFileSync(file, exact);
  assert.equal((await remove(dependent)).status, "Passed");
  process.env.KIMEPOP_EXTENSION_KEYS = "{}";
  assert.equal((await verify()).status, "Failed");
  await assert.rejects(
    send("removeBundle", { id: randomUUID(), name: "location", confirmed: true }),
    /review/i,
  );
  assert.equal((await remove()).status, "Passed");
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), {});
});

test(
  "Node signed extension deadline includes a transitive dependency on a field pack",
  { skip: !runnable },
  async (t) => {
    const { send, wait, status, service, env, root } = fixture(t);
    execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, env: env(), stdio: "pipe" });
    const { generateKeyPairSync, sign } = require("node:crypto");
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const previous = process.env.KIMEPOP_EXTENSION_KEYS;
    t.after(() => {
      if (previous) process.env.KIMEPOP_EXTENSION_KEYS = previous;
      else delete process.env.KIMEPOP_EXTENSION_KEYS;
    });
    process.env.KIMEPOP_EXTENSION_KEYS = JSON.stringify({
      local: publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("base64"),
    });
    const change = async (action, options = {}) => {
      const id = randomUUID();
      await send(action, { id, confirmed: true, ...options });
      return (await wait(id)).status;
    };
    const install = async (changes) => {
      const raw = Buffer.from(
        JSON.stringify({
          version: "v1.0.0",
          minimum: "v3.0.0",
          maximum: "v4.0.0",
          description: "Location settings",
          ...changes,
        }),
      );
      const bundle = {
        key: "local",
        manifest: raw.toString("base64"),
        signature: sign(
          null,
          Buffer.concat([Buffer.from("kimepop-extension-v1\0"), raw]),
          privateKey,
        ).toString("base64"),
      };
      const review = await send("inspectBundle", { bundle });
      assert.equal(await change("addBundle", { review: review.id }), "Passed");
    };
    const deadline = Date.now() + 60_000; // Allow all three installs and a cold API start before real expiry.
    await install({
      name: "region",
      fragment: { fields: { district: "string" } },
      expires: new Date(deadline).toISOString(),
    });
    await install({ name: "site", requires: { region: "v1.0.0" }, fragment: { fields: { town: "string" } } });
    await install({
      name: "response",
      requires: { site: "v1.0.0" },
      fragment: { response: ["noIndex", "requestId", "noStore"] },
    });
    assert.equal(await change("start"), "Passed");
    const health = () => fetch(service.origin() + "/health");
    const response = await health();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("X-Robots-Tag"), "noindex, nofollow");
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.ok(response.headers.get("X-Request-ID"));
    await new Promise((resolve) => setTimeout(resolve, Math.max(deadline - Date.now() + 100, 100)));
    assert.equal((await health()).status, 503);
    assert.ok((await status()).signed.every((pin) => pin.untrusted));
    assert.equal(await change("stop"), "Passed");
    assert.equal(await change("start"), "Failed");
    assert.equal(service.origin(), null);
  },
);

test("Desktop notification claims are private, once per project and scoped to unread subscriptions", async (t) => {
  const { send, status, service, create, stateDir } = fixture(t);
  await send("notify", { events: ["domain", "failure", "success"], filter: "Created" });
  const { scope, now } = await send("desktopStatus");
  assert.match(scope, /^[a-f0-9]{64}$/);
  const pathName = path.join(stateDir, "worker.json");
  const event = (kind, message, at = now + 1) => ({ kind, message, id: randomUUID(), at });
  const alerts = [
    event("domain", "privateRecord.CREATED"),
    event("domain", "privateRecord.UPDATED"),
    event("failure", "private failure"),
    event("success", "private success"),
    event("success", "before opt-in", now),
    event("domain", "old.CREATED", now - 130000),
  ];
  fs.writeFileSync(pathName, JSON.stringify({ runs: [], cursor: {}, inbox: alerts }));
  await send("read", { ids: [alerts[3].id] });
  await new Promise((ok) => setTimeout(ok, 10));
  const claim = (v = {}) => send("claimDesktop", { scope, since: now, ...v });
  await assert.rejects(claim({ scope: "0".repeat(64) }));
  await assert.rejects(claim({ since: -1 }));
  const [first, second] = await Promise.all([claim(), claim()]);
  assert.deepEqual(first, { failure: 1, success: 0, domain: 1 });
  assert.deepEqual(second, { failure: 0, success: 0, domain: 0 });
  assert.deepEqual(await claim({ since: now - 140000 }), { failure: 0, success: 1, domain: 0 });
  assert.equal((await status()).inbox.filter((x) => x.read).length, 1);
  await send("notify", { events: ["failure"] });
  alerts.push(event("domain", "new.CREATED"));
  fs.writeFileSync(pathName, JSON.stringify({ runs: [], cursor: {}, inbox: alerts }));
  assert.deepEqual(await claim(), { failure: 0, success: 0, domain: 0 });
  await service.close();
  const reopened = create();
  assert.deepEqual(await reopened.handle({ action: "claimDesktop", scope, since: now }), {
    failure: 0,
    success: 0,
    domain: 0,
  });
});
