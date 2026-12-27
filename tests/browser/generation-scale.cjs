// No customer projects or live database. All generated applications are disposable.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID, createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { unzipSync } = require("fflate");
const host = require("../../gui/server");
const cli = require.resolve("../../bin/cli");
const runtimes = ["node", ...(process.env.KIMEPOP_GO ? ["go"] : [])];
const owner = (runtime) => ({
  name: "inventory",
  runtime,
  database: "sqlite",
  enterprise: false,
  modules: [
    { name: "line", domain: "", statuses: "", fields: "code:string!", options: { code: { minLength: 2 } } },
    { name: "crmFeedback", domain: "desk", statuses: "draft,sent", fields: "summary:string,line:ref(line)" },
    { name: "crmFeedback/equipment", domain: "", statuses: "", fields: "capacity:integer" },
  ],
});

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "generation-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function invoke(runtime, cwd, args, input) {
  const [program, ...prefix] = runtime === "go" ? [process.env.KIMEPOP_GO] : [process.execPath, cli];
  return execFileSync(program, [...prefix, ...args], { cwd, input, stdio: "pipe", timeout: 120000 });
}
function contents(root) {
  const result = new Map();
  for (const name of fs.readdirSync(root, { recursive: true }).sort()) {
    const file = path.join(root, name);
    if (fs.lstatSync(file).isFile())
      result.set(name, createHash("sha256").update(fs.readFileSync(file)).digest("hex"));
  }
  return result;
}

for (const runtime of runtimes) {
  test(runtime + " builds one isolated owner in one pass with the same files as the CLI commands", async (t) => {
    const { commands } = await import("../../gui/web/design.mjs");
    const d = owner(runtime);
    const staged = temporary(t), serial = temporary(t);
    invoke(runtime, staged, ["build-service"], JSON.stringify(d));
    const first = path.join(staged, d.name), second = path.join(serial, d.name);
    const all = commands(d);
    for (const [i, args] of all.entries()) invoke(runtime, i ? second : serial, args);
    const expected = contents(second), actual = contents(first);
    assert.ok(expected.size > 100);
    assert.deepEqual([...new Set([...actual.keys(), ...expected.keys()])].filter((k) => expected.get(k) !== actual.get(k)), []);
    assert.throws(() => invoke(runtime, staged, ["build-service"], JSON.stringify(d)));
    assert.deepEqual(contents(first), actual);
    for (const bad of [
      { ...d, name: "../outside" },
      { ...d, modules: [d.modules[0], d.modules[0]] },
      { ...d, modules: [{ ...d.modules[0], name: "../unsafe" }] },
      { ...d, modules: [{ ...d.modules[0], plural: "--force" }] },
      { ...d, modules: [{ ...d.modules[0], fields: "label:ref(unknown)" }] },
      { ...d, modules: [d.modules[0], { ...d.modules[0], name: "second", plural: "lines" }] },
    ]) {
      const other = temporary(t);
      assert.throws(() => invoke(runtime, other, ["build-service"], JSON.stringify(bad)));
      assert.deepEqual(fs.readdirSync(other), []);
    }
  });

  test(runtime + " saves only changed outputs when rebuilding a module and its dependants", (t) => {
    const root = temporary(t), dir = path.join(root, "example");
    invoke(runtime, root, [runtime === "go" ? "new" : "create-project", "example", "--db", "sqlite"]);
    for (const name of ["supplier", "product", "location"])
      invoke(runtime, dir, ["add-module", name, "--fields", "label:string"]);
    const go = runtime === "go";
    const folder = path.join(dir, go ? "internal/modules" : "src/modules");
    const pathFor = (name) => path.join(folder, name, go ? "module_gen.go" : "_generated/schema.js");
    const spec = path.join(folder, "product", "product.spec." + (go ? "json" : "js"));
    const oldValues = fs.readFileSync(spec, "utf8");
    const old = JSON.parse(go ? oldValues : oldValues.split("module.exports = ")[1].trim().replace(/;$/, ""));
    const added = go ? { type: "ref", to: "supplier" } : { type: "ref", to: "supplier" };
    old.fields.owner = added;
    fs.writeFileSync(spec, (go ? "" : "module.exports = ") + JSON.stringify(old) + (go ? "" : ";"));
    const untouched = pathFor("location");
    fs.utimesSync(untouched, new Date(0), new Date(0));
    const before = fs.statSync(untouched, { bigint: true }).mtimeNs;
    invoke(runtime, dir, ["generate", "product"]);
    assert.match(fs.readFileSync(pathFor("product"), "utf8"), /owner/);
    if (!go)
      assert.match(fs.readFileSync(path.join(folder, "supplier/_generated/referencedBy.js"), "utf8"), /product/);
    assert.equal(fs.statSync(untouched, { bigint: true }).mtimeNs, before);
  });
}

async function server(t) {
  const app = await host({ port: "0", chooseFolder: null });
  t.after(() => app.close());
  const origin = "http://127.0.0.1:" + app.address().port;
  const post = (route, payload, opts = {}) => fetch(origin + route, {
    method: "POST",
    headers: { Origin: opts.from || origin, "Content-Type": "application/json", ...(opts.id ? { "X-Kimepop-Generation": opts.id } : {}) },
    body: JSON.stringify(payload),
    signal: opts.signal,
  });
  return {
    poll: (id, from) => post("/generation/status", { id }, { from }),
    generate: (d, id, signal) => post("/generate", d, { id, signal }),
  };
}
const several = (runtime) => ({
  ...owner(runtime),
  modules: [
    { name: "item", domain: "", statuses: "", fields: "name:string" },
    { name: "site", domain: "", statuses: "", fields: "code:string", service: "dispatch" },
  ],
});

test("progress reads stay local, cancellation removes private work and a retry needs a new id", async (t) => {
  const { poll, generate } = await server(t);
  const id = randomUUID();
  assert.equal((await poll(id, "https://example.invalid")).status, 403);
  assert.equal((await poll(id)).status, 404);
  assert.equal((await poll("bad")).status, 400);
  assert.equal((await generate(several("node"), "bad")).status, 400);
  const abort = new AbortController();
  t.after(() => abort.abort());
  const result = generate(several("node"), id, abort.signal).catch((error) => error.name);
  async function pollFor(stage) {
    for (let i = 0; i < 150; i++) {
      const data = await poll(id);
      if (data.ok) {
        const progress = await data.json();
        if (progress.stage === stage) return progress;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.fail("Missing generation stage " + stage);
  }
  const during = await pollFor("generating");
  assert.equal(during.total, 2);
  assert.equal(during.completed, 0);
  assert.equal((await generate(several("node"), randomUUID())).status, 409);
  abort.abort();
  assert.equal(await result, "AbortError");
  const stopped = await pollFor("cancelled");
  assert.ok(!stopped.service && stopped.completed < stopped.total);
  assert.equal((await generate(several("node"), id)).status, 409);
});

for (const runtime of runtimes) {
  test(runtime + " deterministic generation reuses only matching services and invalidates IAM when grants change", async (t) => {
    const { poll, generate } = await server(t);
    const d = { ...several(runtime), iam: "standalone" };
    async function archive(n) {
      const id = randomUUID(), response = await generate(d, id);
      assert.equal(response.status, 200);
      const progress = await (await poll(id)).json();
      assert.equal(progress.stage, "ready");
      assert.equal(progress.total, 3);
      assert.equal(progress.completed, 3);
      assert.equal(progress.reused, n);
      return Buffer.from(await response.arrayBuffer());
    }
    const initial = await archive(0);
    assert.ok(initial.equals(await archive(3)));
    d.modules[0].fields += ",count:integer";
    const changed = await archive(2);
    assert.ok(!initial.equals(changed));
    d.modules[0].behavior = { permissions: { update: "item:amend" } };
    const next = unzipSync(await archive(1));
    const json = Object.keys(next).find((name) => name.includes("/identity/") && name.endsWith("consumer-permissions.json"));
    assert.ok(JSON.parse(Buffer.from(next[json]).toString()).includes("item:amend"));
    assert.equal(Object.keys(next).filter((file) => /\/services\.json$/.test(file)).length, 1);
  });
}


test("consumer catalogs accept enterprise registries without relaxing the grant grammar or file safety", (t) => {
  const permissions = require("../../utils/consumerPermissions");
  const root = temporary(t);
  const file = path.join(root, ".kimepop", "consumer-permissions.json");
  fs.mkdirSync(path.dirname(file));
  const entries = Array.from({ length: 12000 }, (_, i) => "dispatchService" + i + ":read");
  fs.writeFileSync(file, JSON.stringify(entries));
  assert.deepEqual(permissions(root), entries.slice().sort());
  for (const grant of ["item:*", "user:read", "auth:write", "item:read,write", "constructor:read", "ToStRiNg:read"]) {
    fs.writeFileSync(file, JSON.stringify([...entries, grant]));
    assert.throws(() => permissions(root));
  }
  fs.writeFileSync(file, "[]".padEnd((1 << 20) + 1));
  assert.throws(() => permissions(root));
  fs.renameSync(file, file + ".real");
  fs.writeFileSync(file + ".real", "[]");
  fs.symlinkSync(file + ".real", file);
  assert.throws(() => permissions(root));
});


test("a fresh batch builds its reverse index once and commits authored hashes as a group", (t) => {
  const root = temporary(t), observe = path.join(root, "observer.cjs"), metrics = path.join(root, "result.json");
  // Count calls in the isolated worker. Leave every read, write and
  // reverse-reference calculation on its real path.
  fs.writeFileSync(observe, [
    "const fs = require('node:fs'), write=fs.writeFileSync;",
    "const refs = require(" + JSON.stringify(require.resolve("../../utils/references")) + "), build=refs.buildReverseIndex;",
    "let indexes=0, states=0;",
    "fs.writeFileSync = function(file,...args) { if (String(file).endsWith('state.json')) states++; return write(file,...args) };",
    "refs.buildReverseIndex = function(...args) { indexes++; return build(...args) };",
    "process.on('exit',()=>write(" + JSON.stringify(metrics) + ",JSON.stringify({indexes,states})))",
  ].join("\n"));
  execFileSync(process.execPath, ["--require", observe, cli, "build-service"], {
    input: JSON.stringify(owner("node")), cwd: root, stdio: "pipe", timeout: 60000,
  });
  const calls = JSON.parse(fs.readFileSync(metrics));
  assert.deepEqual(calls, { indexes: 1, states: 2 }); // initial scaffold + complete batch
});

test("an upgraded generator cannot mix CLI versions inside one archive", { skip: !process.env.KIMEPOP_GO }, async (t) => {
  const generate = require("../../gui/generate");
  const original = process.env.KIMEPOP_GO;
  t.after(() => { process.env.KIMEPOP_GO = original; });
  const dir = temporary(t);
  await assert.rejects(generate(several("go"), new AbortController().signal, undefined, undefined, (report) => {
    if (report.stage === "generating" && report.completed === report.total)
      process.env.KIMEPOP_GO = path.join(dir, "removed");
  }), /changed during generation/i);
});

test("older installed Go binaries remain usable without retrying invalid service plans",
  { skip: !process.env.KIMEPOP_PREVIOUS_GO }, async (t) => {
    const original = process.env.KIMEPOP_GO;
    t.after(() => { process.env.KIMEPOP_GO = original; });
    process.env.KIMEPOP_GO = process.env.KIMEPOP_PREVIOUS_GO;
    const { generate } = await server(t);
    const response = await generate(several("go"), randomUUID());
    assert.equal(response.status, 200);
    const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
    assert.ok(files["inventory/services/dispatch/internal/modules/site/site.spec.json"]);
  });


test("workspace lists reuse verified owner summaries, but selection always rechecks content and rejects stale paths", (t) => {
  const root = temporary(t);
  const entries = ["inventory", "dispatch"].map((name, i) => ({
    name, runtime: "node", database: "sqlite", port: 3100 + i, identity: false, owns: ["item" + i],
  }));
  fs.writeFileSync(path.join(root, "services.json"), JSON.stringify({ services: entries }));
  for (const entry of entries) {
    const dir = path.join(root, "services", entry.name), mod = entry.owns[0];
    fs.mkdirSync(path.join(dir, ".kimepop"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".kimepop/state.json"), "{}");
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: entry.name, kimepop: { database: "sqlite" } }));
    const folder = path.join(dir, "src/modules", mod);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, mod + ".spec.js"), "module.exports = {\"fields\":{\"label\":{\"type\":\"string\"}}};");
    fs.writeFileSync(path.join(dir, "policy.js"), "approve");
  }
  let reads = 0;
  const real = fs.readFileSync;
  const ws = require("../../gui/service-workspace")(root);
  t.mock.method(fs, "readFileSync", function (file, ...args) {
    if (String(file).endsWith("policy.js")) reads++;
    return real.call(fs, file, ...args);
  });
  const first = ws.read();
  assert.deepEqual(first.services, entries);
  assert.equal(reads, 2);
  reads = 0;
  assert.deepEqual(ws.read(), first);
  assert.equal(reads, 0);
  const chosen = { revision: first.revision, name: "dispatch" };
  assert.equal(ws.service(chosen), fs.realpathSync(path.join(root, "services/dispatch")));
  assert.equal(reads, 2);
  const policy = path.join(root, "services/inventory/policy.js");
  const dates = fs.statSync(policy);
  fs.writeFileSync(policy, "pending");
  fs.utimesSync(policy, dates.atime, dates.mtime);
  assert.throws(() => ws.service(chosen), /changed/);
  assert.notEqual(ws.read().revision, first.revision);
  fs.renameSync(policy, policy + ".other");
  fs.symlinkSync(policy + ".other", policy);
  assert.throws(() => ws.read(), /symbolic links/);
});

test("source summaries are isolated by session and never bypass full access or change checks", (t) => {
  const root = temporary(t);
  fs.mkdirSync(path.join(root, ".kimepop"));
  fs.writeFileSync(path.join(root, ".kimepop/state.json"), "{}");
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "sample", kimepop: { database: "sqlite" } }));
  fs.mkdirSync(path.join(root, "src/modules/document"), { recursive: true });
  const file = path.join(root, "src/modules/document/document.spec.js");
  fs.writeFileSync(file, 'module.exports={"fields":{"label":{"type":"string"}}};');
  let reads = 0;
  const real = fs.readFileSync;
  const session = () => require("../../gui/project")(root, [process.execPath, cli]);
  const source = session();
  t.mock.method(fs, "readFileSync", function (name, ...args) {
    if (String(name).endsWith("document.spec.js")) reads++;
    return real.call(fs, name, ...args);
  });
  const initial = source.read();
  initial.design.modules[0].fields[0].name = "mutated";
  assert.equal(source.read().design.modules[0].fields[0].name, "label");
  assert.equal(reads, 1);
  assert.equal(source.read({ recordAccess: true }).revision, initial.revision);
  assert.equal(reads, 2);
  assert.equal(session().read().revision, initial.revision);
  assert.equal(reads, 3);
  const dates = fs.statSync(file);
  fs.writeFileSync(file, 'module.exports={"fields":{"title":{"type":"string"}}};');
  fs.utimesSync(file, dates.atime, dates.mtime);
  const updated = source.read();
  assert.notEqual(updated.revision, initial.revision);
  assert.equal(updated.design.modules[0].fields[0].name, "title");
  fs.renameSync(file, file + ".old");
  fs.symlinkSync(file + ".old", file);
  assert.throws(() => source.read(), /symbolic links/);
});

