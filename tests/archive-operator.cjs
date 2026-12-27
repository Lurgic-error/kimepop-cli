const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");
const fixture = require("./fixtures/archive-operator.cjs");
const live = { skip: !process.env.KIMEPOP_GUI_TEST_GO };
async function settle(review) {
  for (let i = 0; i < 200; i++) {
    const value = await review();
    assert.doesNotMatch(JSON.stringify(value), /arn:aws|private|\/archive-files|uploadSignature|KIMEPOP_/);
    if (!["sending", "checking"].includes(value.state)) return value;
    await wait(50);
  }
  assert.fail("File archive did not settle");
}
test("File archives reject unidentified, wrong-runtime and tenant actions before reading private storage", async () => {
  const handle = require("../gui/archive-operator");
  const revision = "f".repeat(64);
  for (const [ctx, body] of [
    [{ deployment: {} }, { action: "review", revision }],
    [{ read: () => ({ revision, design: { runtime: "node" } }) }, { action: "review", revision }],
    [{}, { action: "review" }],
    [{}, { action: "put", revision, approval: revision }],
    [{}, { action: "put", revision, confirmed: false, approval: revision }],
    [{}, { action: "verify", revision, approval: "short" }],
    [{}, { action: "verify", revision, approval: revision, put: true }],
    [{}, { action: "review", revision, file: "unauthorized" }],
    [{}, { action: "review", revision, project: "other" }],
    [{}, { action: "review", revision, command: "archive" }],
    [{}, { action: "review", revision, origin: "https://unapproved.invalid" }],
    [{}, { action: "apply", revision }],
    [{}, null],
  ])
    await assert.rejects(handle(ctx, body), require("../utils/project").UserError);
});

test("Only a pinned private source and owner-approved destination can reach the operator", live, async (t) => {
  const fx = await fixture(t);
  const { ctx, config, source, revision, profile, bytes, provision, seen } = fx;
  const op = (action, body) => require("../gui/archive-operator")(ctx, { action, revision, ...body });
  const review = () => op("review");
  assert.deepEqual(await review(), { state: "empty" });
  for (const overrides of [
    { project: "foreign" },
    { credentials: "unexpected" },
    { file: ".." },
    { file: "../foreign" },
    { until: "2004-02-01T00:00:00Z" },
    { until: "2080-02-31T00:00:00Z" },
    { sha256: "missing" },
    { head: profile.head.replace("/batch", "/other") },
    { put: "https://unapproved.invalid/abc?a" },
    { head: profile.head + "#fragment" },
    { head: profile.head.replace("https://", "https://u:p@") },
    { head: profile.head.replace("/audit", "/%2e%2e/audit") },
    { kms: "" },
  ]) {
    provision(overrides);
    await assert.rejects(review(), /private archive/i);
  }
  fs.writeFileSync(config, JSON.stringify(profile).replace("{", '{"project":"duplicate",'));
  await assert.rejects(review(), /private archive/i);
  provision();
  const { approval } = await review();
  const put = () => op("put", { approval, confirmed: true });
  await assert.rejects(op("verify", { approval }), /submission/i);
  await assert.rejects(op("review", { revision: "f".repeat(64) }), /changed/i);
  await assert.rejects(op("put", { approval: "a".repeat(64), confirmed: true }), /changed/i);
  const folder = path.dirname(source);
  fs.chmodSync(folder, 0o755);
  await assert.rejects(put(), /private archive/i);
  fs.chmodSync(folder, 0o700);
  const digest = require("node:crypto")
    .createHash("sha256")
    .update(profile.origin + "/audit/batch.bin")
    .digest("hex");
  const reserved = path.join(ctx.stateDir, "archive-" + digest + ".json");
  fs.writeFileSync(reserved, JSON.stringify({ count: 1, approval: "a".repeat(64) }), { mode: 0o600 });
  await assert.rejects(put(), /private archive/i);
  fs.unlinkSync(reserved);
  for (const local of [config, source]) {
    fs.chmodSync(local, 0o644);
    await assert.rejects(put(), /private archive/i);
    fs.chmodSync(local, 0o600);
    fs.linkSync(local, local + ".copy");
    await assert.rejects(put(), /private archive/i);
    fs.unlinkSync(local + ".copy");
    fs.renameSync(local, local + ".orig");
    fs.symlinkSync(local + ".orig", local);
    await assert.rejects(put(), /private archive/i);
    fs.unlinkSync(local);
    fs.renameSync(local + ".orig", local);
  }
  provision({ until: "2080-02-01T00:00:00Z" });
  await assert.rejects(put(), /changed/i);
  provision();
  const snapshot = await review();
  fs.writeFileSync(source, Buffer.alloc(bytes.length));
  await assert.rejects(op("put", { approval: snapshot.approval, confirmed: true }), /changed/i);
  const changed = await review();
  await op("put", { approval: changed.approval, confirmed: true });
  assert.equal((await settle(review)).state, "rejected");
  assert.equal(seen.puts.length + seen.checks, 0);
  assert.ok(!fs.readdirSync(ctx.stateDir).some((file) => /^archive-[0-9a-f]+\.json$/.test(file)));
});

test(
  "Lost confirmation survives reopen and signed link rotation with one upload and immutable proof",
  live,
  async (t) => {
    const fx = await fixture(t);
    const { project, ctx, profile, bytes, provision, seen, revision, stateDir, config } = fx;
    provision();
    const original = fs.readFileSync(config);
    const invoke = (action, fields) =>
      project.console.handle("archive-operator", { action, revision, ...fields });
    const review = () => invoke("review");
    const snapshot = await review();
    assert.equal(snapshot.state, "draft");
    assert.equal(snapshot.bytes, bytes.length);
    assert.equal(snapshot.file, profile.file);
    assert.equal(snapshot.sha256, profile.sha256);
    assert.doesNotMatch(JSON.stringify(snapshot), /arn:aws|private|\/archive-files|uploadSignature/);
    const approval = snapshot.approval;
    const submit = () => invoke("put", { approval, confirmed: true });
    seen.valid = false;
    const attempts = await Promise.allSettled([submit(), submit()]);
    assert.equal(attempts.filter((r) => r.status === "fulfilled" && r.value.state === "sending").length, 1);
    assert.equal((await settle(review)).state, "unknown");
    assert.deepEqual(fs.readFileSync(config), original);
    assert.deepEqual(seen.puts, [bytes]);
    assert.equal(seen.checks, 1);
    await assert.rejects(submit(), /already|submitted/i);
    provision({ head: profile.head.replace("/batch", "/other"), put: undefined });
    await assert.rejects(invoke("verify", { approval }), /changed|private archive/i);
    provision({ put: undefined, head: profile.head + "-rotated" });
    const reopened = require("../gui/console")(ctx.root, ctx.cli, ctx.read);
    const verify = () => reopened.handle("archive-operator", { action: "verify", approval, revision });
    assert.equal((await verify()).state, "checking");
    assert.equal((await settle(review)).state, "unknown");
    seen.valid = true;
    await verify();
    const success = await settle(review);
    assert.equal(success.state, "verified");
    assert.equal(success.version, "file-v1");
    assert.equal(success.retainUntil, profile.until);
    const file = fs.readdirSync(stateDir).find((name) => /^archive-[0-9a-f]+\.json\.verified$/.test(name));
    const proof = fs.readFileSync(path.join(stateDir, file), "utf8");
    assert.doesNotMatch(proof, /private|arn:aws|\?|Synthetic|KIMEPOP_/);
    seen.version = "file-v2";
    await verify();
    const changed = await settle(review);
    assert.equal(changed.state, "unknown");
    assert.equal(changed.version, "file-v1");
    assert.equal(fs.readFileSync(path.join(stateDir, file), "utf8"), proof);
    await assert.rejects(submit(), /already|submitted/i);
    assert.equal(seen.puts.length, 1);
    assert.equal(seen.checks, 4);
    assert.equal(seen.headers, true);
    assert.ok(!fs.readdirSync(stateDir).some((file) => file.startsWith(".file-archive-")));
    seen.version = "file-v1";
    await verify();
    assert.equal((await settle(review)).state, "verified");
    fs.renameSync(path.join(stateDir, file), path.join(stateDir, file + ".removed"));
    await assert.rejects(verify(), /private archive/i);
    await assert.rejects(review(), /private archive/i);
    assert.equal(seen.puts.length, 1);
    assert.equal(seen.checks, 5);
  },
);

test(
  "An independently locked file can be verified without providing or using an upload capability",
  live,
  async (t) => {
    const { ctx, seen, revision, provision, bytes } = await fixture(t);
    seen.independent = bytes;
    provision({ put: undefined, version: "file-v1" });
    const invoke = (action, fields) => require("../gui/archive-operator")(ctx, { action, revision, ...fields });
    const pending = await invoke("review");
    assert.equal(pending.state, "unverified");
    const approval = pending.approval;
    await assert.rejects(invoke("put", { approval, confirmed: true }));
    await invoke("verify", { approval });
    assert.equal((await settle(() => invoke("review"))).state, "verified");
    assert.equal(seen.puts.length, 0);
    assert.equal(seen.checks, 1);
    // An older confirmation is evidence of the stored object only. It
    // cannot certify a later local replacement, even of the same length.
    const local = path.join(ctx.stateDir, "archive-files", pending.file);
    fs.writeFileSync(local, Buffer.alloc(bytes.length));
    const changed = await invoke("review");
    assert.equal(changed.state, "unknown");
    assert.equal(changed.version, "file-v1");
    assert.notEqual(changed.approval, approval);
    await assert.rejects(invoke("verify", { approval }), /changed/i);
    await invoke("verify", { approval: changed.approval });
    assert.equal((await settle(() => invoke("review"))).state, "unknown");
    assert.equal(seen.checks, 1);
    fs.writeFileSync(local, bytes);
    await invoke("verify", { approval: (await invoke("review")).approval });
    assert.equal((await settle(() => invoke("review"))).state, "verified");
    assert.equal(seen.puts.length, 0);
    assert.equal(seen.checks, 2);
  },
);

test(
  "A shorter retention period cannot reconfirm a longer immutable receipt even if the minimum still holds",
  live,
  async (t) => {
    const { ctx, seen, revision, provision, bytes, profile } = await fixture(t);
    seen.independent = bytes;
    provision({ put: undefined, version: "file-v1" });
    const invoke = (action, fields) => require("../gui/archive-operator")(ctx, { action, revision, ...fields });
    const review = () => invoke("review");
    const { approval } = await review();
    const check = async (until) => {
      seen.until = until;
      await invoke("verify", { approval });
      return settle(review);
    };
    const immutable = profile.until.replace("Z", ".000000002Z");
    const receipt = await check(immutable);
    assert.equal(receipt.state, "verified");
    assert.equal(receipt.retainUntil, immutable);
    const shorter = await check(profile.until.replace("Z", ".000000001Z"));
    assert.equal(shorter.state, "unknown");
    assert.equal(shorter.retainUntil, immutable);
    const extension = await check(profile.until.replace("Z", ".000000003Z"));
    assert.equal(extension.state, "verified");
    assert.equal(extension.retainUntil, immutable);
    assert.equal(seen.puts.length, 0);
    assert.equal(seen.checks, 3);
  },
);

test(
  "The production CLI rejects an untrusted storage certificate without replay or disclosure",
  live,
  async (t) => {
    const binary = process.env.KIMEPOP_GO || "kimepop-go";
    const { ctx, seen, revision, provision } = await fixture(t);
    provision();
    ctx.cli = [binary];
    const invoke = (action, fields) => require("../gui/archive-operator")(ctx, { action, revision, ...fields });
    const review = () => invoke("review");
    const { approval } = await review();
    await invoke("put", { approval, confirmed: true });
    assert.equal((await settle(review)).state, "unknown");
    await assert.rejects(invoke("put", { approval, confirmed: true }), /submitted/i);
    await invoke("verify", { approval });
    assert.equal((await settle(review)).state, "unknown");
    assert.equal(seen.puts.length + seen.checks, 0);
  },
);
