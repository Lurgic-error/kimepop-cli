const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID, generateKeyPairSync, sign, createHash } = require("node:crypto");
const { runtimeEnvironment } = require("../gui/operation-runtime");

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-check-scope-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const profile = path.join(root, "release-probe.json");
  const origin = "http://127.0.0.1:54443";
  const database = path.join(root, "check.db");
  fs.writeFileSync(database, Buffer.alloc(0));
  const save = (raw = JSON.stringify({ project: "desk", environment: "local", origin })) =>
    fs.writeFileSync(profile, raw, { mode: 0o600 });
  const record = { id: randomUUID(), commit: "a".repeat(40), sha256: "b".repeat(64), version: "v1.0.0" };
  const design = { runtime: "go", name: "desk", database: "sqlite" };
  const env = { DB_DRIVER: "sqlite", DATABASE_URL: database };
  const ctx = {
    stateDir: root,
    root,
    settings: { migrationEnvironment: () => env },
    read: () => ({ design, revision: "signed-source" }),
  };
  const data = { releases: [record], runs: [] };
  const operator = Symbol();
  const controls = require("../gui/release-checks")(
    ctx,
    true,
    data,
    {
      entry: (id) => {
        assert.equal(id, record.id);
        return record;
      },
    },
    () => "original",
  );
  const review = (check = "smoke") =>
    controls.review(
      { action: "reviewReleaseCheck", release: record.id, check, revision: "signed-source" },
      operator,
    );
  const accept = (review, extra = {}, session = operator) =>
    controls.accept(
      {
        action: "checkRelease",
        review: review.id,
        revision: "signed-source",
        confirmed: true,
        prepared: true,
        id: randomUUID(),
        ...extra,
      },
      session,
    );
  return {
    root,
    profile,
    origin,
    database,
    save,
    review,
    accept,
    env,
    design,
    data,
    record,
    settings: ctx.settings,
  };
}

function dispatch(t, root, data, record) {
  const old = process.env;
  t.after(() => {
    process.env = old;
  });
  const key = () => generateKeyPairSync("ed25519");
  const raw = (keys) => keys.publicKey.export({ type: "spki", format: "der" }).subarray(-32);
  const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const artifact = raw(key()),
    approver = raw(key()),
    signer = key();
  process.env = {
    ...old,
    KIMEPOP_RELEASE_KEY: artifact.toString("base64"),
    KIMEPOP_RELEASE_APPROVAL_KEY: approver.toString("base64"),
    KIMEPOP_RELEASE_RESULT_KEY: raw(signer).toString("base64"),
  };
  const now = Date.now();
  const release = {
    action: "deploy",
    project: "desk",
    environment: "local",
    approval: "accepted",
    version: record.version,
    commit: record.commit,
    artifact: record.sha256,
    runner: hash("inert"),
    approvalAuthority: hash(approver),
    artifactAuthority: hash(artifact),
    expires: new Date(now + 60000).toISOString(),
  };
  const run = {
    id: randomUUID(),
    kind: "execute",
    status: "Passed",
    release,
    releasePhase: "dispatch",
    started: now - 500,
    finished: now - 250,
  };
  data.runs = [run];
  data.runFolders = { [run.id]: "original" };
  const dir = path.join(root, "releases");
  fs.mkdirSync(dir);
  const file = path.join(dir, "attempt-" + hash(release.approval));
  const attempted = { approval: release.approval, run: run.id, attempted: now - 300 };
  fs.writeFileSync(file, JSON.stringify(attempted), { mode: 0o600 });
  const packet = (status = "applied") => {
    const body = Buffer.from(
      JSON.stringify({
        run: run.id,
        approval: release.approval,
        action: release.action,
        project: release.project,
        environment: release.environment,
        commit: release.commit,
        artifact: release.artifact,
        runner: release.runner,
        status,
        completedAt: new Date(now - 100).toISOString(),
      }),
    );
    return {
      result: body.toString("base64"),
      signature: sign(
        null,
        Buffer.concat([Buffer.from("kimepop-release-result-v1\0"), body]),
        signer.privateKey,
      ).toString("base64"),
    };
  };
  return { run, file, attempted, packet };
}

test("operator probe certificates and CA paths never enter service environments", () => {
  const safe = { PORT: "3020" };
  const source = {
    ...safe,
    KIMEPOP_PROBE_CERT: "client",
    KIMEPOP_PROBE_KEY: "key",
    KIMEPOP_PROBE_CA: "root",
  };
  assert.deepEqual(runtimeEnvironment(source), safe);
  assert.equal(source.KIMEPOP_PROBE_KEY, "key");
});
test("the reviewed probe profile is private, unambiguous, session-bound, short-lived and used once", async (t) => {
  const { profile, save, accept, review, origin, design } = fixture(t);
  save('{"project":"wrong","project":"desk","environment":"local","origin":"' + origin + '"}');
  await assert.rejects(review(), /operator/i);
  save();
  if (process.getuid) {
    fs.chmodSync(profile, 0o644);
    await assert.rejects(review(), /operator/i);
    fs.chmodSync(profile, 0o600);
  }
  const p = profile + ".copy";
  fs.renameSync(profile, p);
  fs.symlinkSync(p, profile);
  await assert.rejects(review(), /operator/i);
  fs.unlinkSync(profile);
  fs.linkSync(p, profile);
  await assert.rejects(review(), /operator/i);
  fs.unlinkSync(p);
  const initial = await review();
  assert.ok(initial.expires > Date.now() && initial.expires <= Date.now() + 300000);
  assert.throws(() => accept(initial, {}, Symbol()), /review/i);
  assert.throws(() => accept(initial, { origin }), /review/i);
  assert.throws(() => accept(initial, { confirmed: false }), /review/i);
  const next = await review();
  const receipt = accept(next);
  assert.equal(receipt.details.kind, "smoke");
  assert.throws(() => accept(next), /review/i);
  const stale = await review();
  save(JSON.stringify({ project: "desk", environment: "staging", origin }));
  assert.throws(() => accept(stale), /review/i);
  design.enterprise = true;
  save();
  await assert.rejects(review(), /HTTPS/i);
  save(JSON.stringify({ project: "desk", environment: "local", origin: origin.replace("http:", "https:") }));
  await assert.rejects(review(), /certificate/i);
});
test("preflight binds to the exact existing database and only accepts direct local Go connections", async (t) => {
  const { review, database, accept, design, env } = fixture(t);
  const first = await review("preflight");
  assert.equal(first.database, "sqlite");
  assert.ok(!JSON.stringify(first).includes(database));
  fs.renameSync(database, database + ".previous");
  await assert.rejects(review("preflight"), /database/i);
  fs.writeFileSync(database, Buffer.alloc(0));
  assert.throws(() => accept(first), /review/i);
  for (const [driver, good, bad] of [
    [
      "postgres",
      "postgres://user@127.0.0.1:5432/desk?sslmode=disable",
      "postgres://user@127.0.0.1:5432/desk?host=elsewhere.invalid",
    ],
    ["mysql", "user:@tcp(127.0.0.1:3306)/desk?parseTime=true", "user:@tcp(elsewhere.invalid:3306)/desk"],
    [
      "mongodb",
      "mongodb://127.0.0.1:27017/desk?directConnection=true",
      "mongodb://127.0.0.1:27017/desk?replicaSet=c",
    ],
  ]) {
    design.database = env.DB_DRIVER = driver;
    for (const url of [
      bad,
      good.replace("127.0.0.1", "localhost"),
      good.replace("127.0.0.1", "127.1"),
      good.replace("desk", "admin"),
    ]) {
      env.DATABASE_URL = url;
      await assert.rejects(review("preflight"), /database/i);
    }
    env.DATABASE_URL = good;
    const result = await review("preflight");
    assert.equal(result.database, driver);
    assert.ok(!JSON.stringify(result).includes(good));
  }
  design.enterprise = true;
  await assert.rejects(review("preflight"), /scope/i);
});
test("a saved profile switch invalidates preflight even when both profiles resolve to the same local file", async (t) => {
  const { settings, database, review, accept } = fixture(t);
  const connection = {
    active: "one",
    profiles: [
      { id: "one", name: "Workspace copy", driver: "sqlite", uri: database },
      { id: "two", name: "Training copy", driver: "sqlite", uri: database },
    ],
  };
  settings.config = () => connection;
  const original = await review("preflight");
  assert.ok(original.target.includes("Workspace copy"));
  assert.ok(!JSON.stringify(original).includes(database));
  connection.active = "two";
  assert.throws(() => accept(original), /review|database/i);
  const next = await review("preflight");
  assert.ok(next.target.includes("Training copy"));
  connection.profiles[1].name = database;
  await assert.rejects(
    review("preflight"),
    (error) => /database/i.test(error.message) && !error.message.includes(database),
  );
});
test("a newer unknown runner receipt blocks an older passing post-deploy check", async (t) => {
  const { root, review, save, accept, data, record } = fixture(t);
  save();
  const { run } = dispatch(t, root, data, record);
  await assert.rejects(review("post-rollback"), /runner/i);
  const valid = await review("post-deploy");
  assert.equal(valid.runnerReceipt, run.id);
  const latest = { ...run, id: randomUUID(), status: "Outcome unknown" };
  data.runFolders[latest.id] = "original";
  data.runs.unshift(latest);
  assert.throws(() => accept(valid), /runner|review/i);
  await assert.rejects(review("post-deploy"), /runner/i);
  latest.status = "Passed";
  data.runFolders[latest.id] = "different";
  await assert.rejects(review("post-deploy"), /runner/i);
});

test("post-deploy revalidates an independent applied result and the original attempt on every check", async (t) => {
  const { root, save, review, accept, data, record } = fixture(t);
  save();
  const { run, file, attempted, packet } = dispatch(t, root, data, record);
  const post = () => review("post-deploy");
  const passing = await post();
  const original = JSON.stringify(attempted);
  fs.writeFileSync(file, '{"approval":"another",' + original.slice(1));
  await assert.rejects(post(), /runner/i);
  fs.writeFileSync(file, JSON.stringify({ ...attempted, approval: "different" }));
  assert.throws(() => accept(passing), /runner|review/i);
  fs.writeFileSync(file, JSON.stringify(attempted));
  run.status = "Outcome unknown";
  const applied = packet();
  const proof = require("../gui/operation-results").inspect(root, run, applied);
  run.result = { ...proof, recorded: Date.now() };
  await assert.rejects(post(), /runner/i);
  data.resultProofs = [{ run: run.id, packet: applied }];
  const checked = await post();
  assert.equal(checked.resultDigest, proof.digest);
  assert.equal(checked.runnerReceipt, run.id);
  fs.writeFileSync(file, '{"attempted":0,' + original.slice(1));
  await assert.rejects(post(), /runner/i);
  fs.writeFileSync(file, original);
  data.resultProofs[0].packet = packet("rejected");
  assert.throws(() => accept(checked), /runner|review/i);
  await assert.rejects(post(), /runner/i);
  data.resultProofs[0].packet = applied;
  for (const changed of [
    { authority: "changed" },
    { completedAt: "changed" },
    { digest: "changed" },
    { status: "rejected" },
  ]) {
    run.result = { ...proof, recorded: Date.now(), ...changed };
    await assert.rejects(post(), /runner/i);
  }
  run.result = { ...proof, recorded: Date.now() };
  const granted = await post();
  process.env.KIMEPOP_RELEASE_RESULT_KEY = process.env.KIMEPOP_RELEASE_APPROVAL_KEY;
  assert.throws(() => accept(granted), /runner|review/i);
  await assert.rejects(post(), /runner/i);
});
