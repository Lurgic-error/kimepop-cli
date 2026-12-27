const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { unzipSync } = require("fflate");
const { go, fixture } = require("./fixtures/client-export.cjs");
const { api, events, reference, encode } = require("./fixtures/contract-tools.cjs");
const project = require("../gui/project");
const { withPrivateGo } = require("../gui/go-declarations");
const options = { skip: !go, timeout: 180000 };
function service(f, cli = go, member) {
  const app = project(f.root, [cli], undefined, member);
  f.cleanup.push(() => app.console.close());
  const invoke = (data) => app.console.handle("admin", data);
  async function bound() {
    const { revision, archiveScope } = await invoke({ action: "describe" });
    return { action: "contractTools", revision, archiveScope };
  }
  return { invoke, bound, read: app.read };
}
test(
  "Go contract tools call the real typed compiler without staging service declarations",
  options,
  async (t) => {
    const f = fixture(t, true);
    f.existing();
    let scratch;
    await withPrivateGo({ root: f.root, cli: [go] }, async (binary, { cwd, env }) => {
      scratch = cwd;
      assert.equal(binary, fs.realpathSync(go));
      assert.deepEqual(fs.readdirSync(cwd), []);
      assert.equal(env.HOME, cwd);
      assert.equal(env.GOPROXY, "off");
      assert.ok(!Object.hasOwn(env, "JWT_SECRET") && !Object.hasOwn(env, "DATABASE_URL"));
    });
    assert.equal(fs.existsSync(scratch), false);
    const { verify, merge } = reference(f);
    const { invoke, bound, read } = service(f);
    const request = await bound();
    const run = (kind, ...documents) => invoke({ ...request, kind, documents: documents.map(encode) });
    const left = api("stocks"),
      right = api("orders");
    const check = async (kind, sample, ...documents) => {
      const result = await run(kind, ...documents);
      assert.equal(result.kind, kind);
      assert.equal(result.revision, request.revision);
      assert.equal(result.files, kind === "merge" ? 1 : 5);
      assert.equal(result.filename, kind === "merge" ? "merged-contract.json" : "go-contract.zip");
      const payload = Buffer.from(result.bundle, "base64");
      assert.equal(payload.length, result.bytes);
      verify(payload, sample);
      assert.equal(read().revision, request.revision);
    };
    await check("generate", "left", left);
    await check("generate", "events", events);
    await check("merge", "merge", left, right);
    for (const [before, after, compatible, unit] of [
      [left, merge, true, "paths"],
      [merge, left, false, "paths"],
      [events, events, true, "channels"],
      [events, JSON.parse(JSON.stringify(events).replace("completed", "received")), false, "channels"],
      [left, { ...left, security: [] }, false, "paths"],
    ]) {
      assert.deepEqual(await run("diff", before, after), {
        kind: "diff",
        revision: request.revision,
        compatible,
        unit,
      });
    }
    assert.match(fs.readFileSync(path.join(f.root, "sdk/client_gen.go"), "utf8"), /local-file-do-not-export/);
    assert.equal(fs.existsSync(path.join(f.root, "contracts")), false);
    assert.equal(read().revision, request.revision);
  },
);
test(
  "Contract tools preserve supported string formats and reject invalid shapes and defaults",
  options,
  async (t) => {
    const f = fixture(t);
    const { invoke, bound, read } = service(f);
    const request = await bound();
    const generate = (properties) => {
      const doc = api("stocks");
      doc.components.schemas.Entry = { type: "object", properties };
      return invoke({ ...request, kind: "generate", documents: [encode(doc)] });
    };
    const formats = { id: "uuid", due: "date", issued: "date-time", location: "uri" };
    const properties = Object.fromEntries(
      Object.entries(formats).map(([key, format]) => [key, { type: "string", format }]),
    );
    const result = await generate(properties);
    const files = unzipSync(Buffer.from(result.bundle, "base64"));
    const code = Buffer.from(files["contracts_gen.go"]).toString();
    for (const format of Object.values(formats))
      assert.ok(code.includes(String.raw`\"format\":\"${format}\"`), format);
    assert.match(Buffer.from(files["validation_gen.go"]).toString(), /func validFormat\(/);
    for (const bad of [
      { type: "string", format: "unknown" },
      { type: "number", format: "date" },
      { type: "string", format: "date", default: "2024-02-29" },
    ])
      await assert.rejects(generate({ unsafe: bad }), /valid contract files/);
    assert.equal(read().revision, request.revision);
  },
);
test(
  "Contract tools reject stale, nonlocal, sensitive or unsupported files and caller-selected paths",
  options,
  async (t) => {
    const f = fixture(t),
      { invoke, bound } = service(f);
    const request = await bound(),
      left = api("stocks"),
      right = api("orders");
    const args = { ...request, kind: "generate", documents: [encode(left)] };
    const refuse = (change) =>
      assert.rejects(
        invoke({ ...args, ...change }),
        (e) =>
          /project|contract|session|refresh|service/i.test(e.message) &&
          !e.message.includes("SENSITIVE") &&
          !e.message.includes(f.root),
      );
    for (const bad of [
      { revision: "old" },
      { archiveScope: "" },
      { output: "out" },
      { cwd: f.root },
      { args: [] },
      { source: "project" },
      { kind: ["generate"] },
      { kind: "compile" },
      { kind: "diff" },
      { documents: [] },
      { documents: [args.documents[0], ""] },
      { documents: [left] },
      { documents: ["!!"] },
      { documents: [Buffer.from([255]).toString("base64")] },
    ])
      await refuse(bad);
    const raw = JSON.stringify(left);
    for (const doc of [
      "{SENSITIVE",
      raw.replace('"openapi":', '"openapi": "3.0.0","OPENAPI":'),
      raw.replace("#/components/schemas/Entry", "https://example.invalid/SENSITIVE.json"),
      raw.replace("#/components/schemas/Entry", "right.json#/paths"),
      raw.replace("#/components/schemas/Entry", "../../kimepop.json"),
      raw.replace("#/components/schemas/Entry", "#/components/schemas/Missing"),
      raw.replace('"type":"integer"', '"type":"integer","example":9'),
      raw.replace('"type":"integer"', '"type":"string","default":"SENSITIVE"'),
      raw.replace('"count"', '"password"'),
      raw.replace('"description":"OK"', '"description":"/private/SENSITIVE"'),
      { ...left, servers: [{ url: "https://example.invalid/SENSITIVE" }] },
      { ...left, credentials: "SENSITIVE" },
      { ...left, paths: {} },
      { ...left, summary: "x".repeat(256 * 1024) },
    ])
      await refuse({ documents: [encode(doc)] });
    for (const second of [events, left, { ...right, security: [] }, { ...right, openapi: "3.0.0" }])
      await refuse({ kind: "merge", documents: [encode(left), encode(second)] });
    const denied = service(f, go, true);
    await assert.rejects(denied.invoke({ ...args, ...(await denied.bound()) }), /standalone/i);
    const untrusted = path.join(f.root, "local-tool");
    fs.symlinkSync(go, untrusted);
    await assert.rejects(
      withPrivateGo({ root: f.root, cli: [untrusted] }, () => assert.fail("Project tool ran")),
      /trusted Go CLI/,
    );
    fs.unlinkSync(untrusted);
    fs.appendFileSync(f.file, "\n");
    await refuse({});
  },
);

test(
  "Node contract tools match native Go generation and deny stale or shared requests",
  options,
  async (t) => {
    const f = fixture(t, false, "node");
    const { verify } = reference(f);
    const cli = [process.execPath, require.resolve("../bin/cli")];
    const app = project(f.root, cli);
    f.cleanup.push(() => app.console.close());
    const invoke = (data) => app.console.handle("admin", data);
    const { revision, archiveScope, clientExports } = await invoke({ action: "describe" });
    assert.ok(!clientExports);
    const request = {
      action: "contractTools",
      revision,
      archiveScope,
      kind: "generate",
      documents: [encode(events)],
    };
    const result = await invoke(request);
    verify(Buffer.from(result.bundle, "base64"), "events");
    await assert.rejects(invoke({ ...request, revision: "stale" }));
    await assert.rejects(invoke({ ...request, archiveScope: "other" }));
    await assert.rejects(invoke({ ...request, kind: "sdk", action: "exportClient" }));
    const member = project(f.root, cli, undefined, true);
    f.cleanup.push(() => member.console.close());
    const other = await member.console.handle("admin", { action: "describe" });
    await assert.rejects(
      member.console.handle("admin", { ...request, archiveScope: other.archiveScope }),
      /standalone/i,
    );
    assert.equal(app.read().revision, revision);
  },
);

test("Node contract CLI generates a checked archive, compares and merges local files", options, async (t) => {
  const f = fixture(t, false, "node");
  const { verify } = reference(f);
  for (const [file, doc] of [
    ["left", api("stocks")],
    ["right", api("orders")],
    ["events", events],
  ])
    fs.writeFileSync(path.join(f.root, file + ".json"), JSON.stringify(doc));
  const run = (...args) => f.node("contract", ...args);
  const merged = run("merge", "left.json", "right.json");
  verify(Buffer.from(merged), "merge");
  fs.writeFileSync(path.join(f.root, "both.json"), merged);
  assert.equal(run("diff", "left.json", "both.json").trim(), "compatible paths");
  assert.throws(() => run("diff", "left.json", "right.json"), { status: 1 });
  run("generate", "events.json", "api.zip");
  assert.throws(() => run("generate", "left.json", "api.zip"), { status: 1 });
  assert.throws(() => run("generate", "left.json", "../api.zip"), { status: 1 });
  assert.throws(() => run("merge", "left.json", "left.json"), { status: 1 });
  const archive = fs.readFileSync(path.join(f.root, "api.zip"));
  verify(archive, "events");
  const cwd = path.join(f.dir, "consumer");
  fs.mkdirSync(cwd);
  for (const [file, bytes] of Object.entries(require("fflate").unzipSync(archive))) {
    assert.equal(path.basename(file), file);
    fs.writeFileSync(path.join(cwd, file), bytes, { flag: "wx" });
  }
  const check = (...args) =>
    require("node:child_process").execFileSync("go", args, {
      cwd,
      env: { ...process.env, GOPROXY: "off", GOWORK: "off" },
      timeout: 90000,
      stdio: "pipe",
    });
  check("mod", "init", "example.test/consumer");
  check("mod", "verify");
  check("build", "./...");
  check("vet", "./...");
  check("test", "-race", "-count=1", "./...");
  assert.equal(fs.existsSync(path.join(f.dir, "api.zip")), false);
});
