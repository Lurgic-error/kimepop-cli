const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { go, fixture } = require("./fixtures/client-export.cjs");
const project = require("../gui/project");
const opts = { skip: !go, timeout: 120000 };

function admin(f, opts = {}) {
  const service = project(f.root, opts.cli || [go], undefined, opts.member);
  f.cleanup.push(() => service.console.close());
  const invoke = (d) => service.console.handle("admin", d);
  const describe = async () => {
    const { archiveScope, revision, clientExports } = await invoke({ action: "describe" });
    return { request: { action: "exportClient", archiveScope, revision }, clientExports };
  };
  return { invoke, describe, read: service.read };
}

test(
  "Client export matches Go SDK and public testkit files without modifying the service or IAM roles",
  opts,
  async (t) => {
    const f = fixture(t, true);
    const { invoke, describe, read } = admin(f);
    const { request, clientExports } = await describe();
    assert.equal(clientExports, true, "The saved standalone Go service must offer client exports");
    f.oracle();
    for (const kind of ["sdk", "testkit"]) {
      const out = await invoke({ ...request, kind });
      assert.equal(out.filename, "supply-" + kind + ".zip");
      assert.equal(out.revision, request.revision);
      assert.equal(out.kind, kind);
      const bytes = Buffer.from(out.bundle, "base64");
      assert.equal(bytes.length, out.bytes);
      assert.equal(f.verify(bytes, kind), out.files);
      assert.equal(read().revision, request.revision);
      assert.ok(!fs.existsSync(path.join(f.root, kind === "sdk" ? "sdk" : "testing")));
      t.diagnostic(kind + " · " + out.files + " files matched independent IAM CLI output");
    }
  },
);

test("Client export denies unbound requests, unsupported targets and stale declarations", opts, async (t) => {
  const f = fixture(t);
  const { invoke, describe, read } = admin(f);
  const { request } = await describe();
  const args = { ...request, kind: "sdk" };
  for (const bad of [
    { archiveScope: undefined },
    { archiveScope: "another-account" },
    { revision: "prior" },
    { kind: "build" },
    { kind: "sdk --force" },
    { kind: ["sdk"] },
    { kind: "constructor" },
    { output: "sdk" },
    { args: [] },
    { project: "other" },
    { module: "store" },
  ]) {
    await assert.rejects(invoke({ ...args, ...bad }), /client|session|service|project/i);
  }
  const member = admin(f, { member: true });
  const blocked = await member.describe();
  assert.ok(!blocked.clientExports);
  await assert.rejects(member.invoke({ ...blocked.request, kind: "sdk" }), /standalone/i);
  const revision = read().revision;
  assert.equal(revision, request.revision);
  f.existing();
  await assert.rejects(invoke(args), /project|refresh/i);
  const spec = JSON.parse(fs.readFileSync(f.file));
  spec.fields.additional = "integer";
  fs.writeFileSync(f.file, JSON.stringify(spec));
  const stale = (await describe()).request;
  await assert.rejects(invoke({ ...stale, kind: "testkit" }), /regenerate/i);
  assert.equal(read().revision, stale.revision);
  f.run(f.root, "g");
  const updated = (await describe()).request;
  const prepared = await invoke({ ...updated, kind: "sdk" });
  assert.equal(prepared.revision, updated.revision);
  assert.equal(read().revision, updated.revision);
  assert.match(fs.readFileSync(path.join(f.root, "sdk/client_gen.go"), "utf8"), /local-file-do-not-export/);
});

test(
  "Refreshing Go docs alone cannot publish a field the installed module still protects",
  opts,
  async (t) => {
    const f = fixture(t);
    const { describe, invoke } = admin(f);
    const spec = JSON.parse(fs.readFileSync(f.file));
    spec.fields.reviewMemo = { type: "string", description: "outside-client-contract" };
    fs.writeFileSync(f.file, JSON.stringify(spec));
    f.run(f.root, "docs");
    const { request } = await describe();
    // Do not print even a synthetic archive on a missed refusal.
    const stopped = await invoke({ ...request, kind: "sdk" }).then(
      () => false,
      (error) => /regenerate/i.test(error.message) && !error.message.includes("reviewMemo"),
    );
    assert.ok(stopped, "A declaration-only change cannot relax the installed field policy.");
  },
);

test("Node services and Go commands inside a project cannot opt into a client export", opts, async (t) => {
  const f = fixture(t);
  const local = admin(f, { cli: [path.join(f.root, "kimepop.json")] });
  const bound = await local.describe();
  await assert.rejects(local.invoke({ ...bound.request, kind: "sdk" }), /trusted Go CLI/);
  const cli = [process.execPath, require.resolve("../bin/cli")];
  const root = path.join(f.dir, "store-api");
  for (const [cwd, args] of [
    [f.dir, ["new", "store-api", "--db", "sqlite"]],
    [root, ["m", "store", "-f", "title:string!"]],
  ]) {
    execFileSync(cli[0], [cli[1], ...args], { cwd, stdio: "pipe", timeout: 45000 });
  }
  const js = admin({ ...f, root }, { cli });
  const description = await js.describe();
  assert.ok(!description.clientExports);
  await assert.rejects(js.invoke({ ...description.request, kind: "testkit" }), /standalone/i);
});

test("Contract-kit requests must match the installed module's saved routes and grants", opts, async (t) => {
  const f = fixture(t);
  const spec = JSON.parse(fs.readFileSync(f.file));
  spec.actions = ["list"];
  fs.writeFileSync(f.file, JSON.stringify(spec));
  f.run(f.root, "docs");
  const { describe, invoke } = admin(f);
  const { request } = await describe();
  const stopped = await invoke({ ...request, kind: "testkit" }).then(
    () => false,
    (error) => /regenerate/i.test(error.message),
  );
  assert.ok(stopped, "A client must not claim an authored route change already reached the service.");
  delete spec.actions;
  spec.permissions = { read: "ticket:privateRead" };
  fs.writeFileSync(f.file, JSON.stringify(spec));
  f.run(f.root, "docs");
  const changed = (await describe()).request;
  const blocked = await invoke({ ...changed, kind: "testkit" }).then(
    () => false,
    (error) => /regenerate/i.test(error.message),
  );
  assert.ok(blocked, "Changing just a grant also requires regeneration.");
  f.run(f.root, "g");
  const current = (await describe()).request;
  const output = await invoke({ ...current, kind: "testkit" });
  const files = require("fflate").unzipSync(Buffer.from(output.bundle, "base64"));
  assert.match(Buffer.from(files["testing/postman.json"]).toString(), /ticket:privateRead/);
});
