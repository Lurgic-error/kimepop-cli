const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { fixture } = require("./fixtures/node-docs-export.cjs");
const project = require("../gui/project");

function admin(f) {
  const service = project(f.root, [process.execPath, f.cli]);
  f.cleanup.push(() => service.console.close());
  const invoke = (data) => service.console.handle("admin", data);
  const request = async () => {
    const { archiveScope, revision, documentationPrefix, documentationScope } = await invoke({
      action: "describe",
    });
    assert.equal(
      documentationPrefix,
      f.prefix,
      "API documentation must offer the actual saved Node API prefix",
    );
    return {
      action: "exportDocs",
      archiveScope,
      revision,
      prefix: documentationPrefix,
      ...(documentationScope && { documentationScope }),
    };
  };
  return { invoke, request, read: service.read };
}

async function denied(job, pattern) {
  // Never print a leaked bundle or service diagnostic into test logs.
  const ok = await job.then(
    () => false,
    (e) =>
      pattern.test(e.message) &&
      !/private-fixture|doNotExpose|unexpected|node:internal|\.spec\.js/.test(e.message),
  );
  assert.ok(ok, "Expected a safe refusal matching " + pattern);
}

test("Node documentation ZIP matches both CLI outputs and preserves authored service files", async (t) => {
  const f = fixture(t);
  f.oracle();
  const { invoke, request, read } = admin(f);
  const args = await request();
  const result = await invoke(args);
  assert.equal(result.filename, "store-docs.zip");
  assert.equal(result.kind, "docs");
  assert.equal(result.files, 2);
  assert.equal(result.prefix, args.prefix);
  assert.equal(result.revision, args.revision);
  const bytes = Buffer.from(result.bundle, "base64");
  assert.equal(result.bytes, bytes.length);
  f.verify(bytes);
  assert.equal(read().revision, args.revision);
});

test("Node documentation ZIP requires the exact session, source and prefix and rejects cancellation", async (t) => {
  const f = fixture(t);
  const { invoke, request } = admin(f);
  const args = await request();
  await denied(admin(f).invoke(args), /session/i);
  for (const bad of [
    { archiveScope: undefined },
    { archiveScope: "other" },
    { revision: "older" },
    { prefix: "/other" },
    { prefix: [f.prefix] },
    { output: "docs" },
    { module: "shelf" },
  ]) {
    await denied(invoke({ ...args, ...bad }), /documentation|session|project|service/i);
  }
  await denied(
    invoke({ ...args, [require("../gui/client-export").taskSignal]: AbortSignal.abort() }),
    /cancel|prepare/i,
  );
  f.write(".env", "API_PREFIX=/warehouse/v3\n");
  await denied(invoke(args), /documentation|session|project|service/i);
  f.write(".env", "API_PREFIX=" + f.prefix + "\n");
  f.write("saved-note.txt", "new version\n");
  await denied(invoke(args), /documentation|session|project|service/i);
  f.write("src/docs/oversized.swagger.js", Buffer.alloc(8 << 20, 32));
  await denied(invoke(await request()), /8 MiB/i);
  assert.ok(!fs.existsSync(f.file("docs/_generated/openapi.json")));
});

test("Node documentation ZIP follows a reviewed loader upgrade and includes mounted children", async (t) => {
  const f = fixture(t);
  f.run(f.root, "add-sub-module", "item", "line", "-f", "pieces:integer!,article:url");
  const { invoke, request } = admin(f);
  for (const name of ["index.js", "swagger.config.js"]) {
    const old = path.join(__dirname, "fixtures/project-3.1.0/src/docs", name);
    f.write("src/docs/" + name, fs.readFileSync(old, "utf8").replace("project-3.1.0 API", "store API"));
  }
  const legacy = await request();
  await denied(invoke(legacy), /regenerate|upgrade/i);
  f.run(f.root, "upgrade", "--dry-run", "--allow-dirty");
  await denied(invoke(legacy), /regenerate|upgrade/i);
  f.run(f.root, "upgrade", "--allow-dirty");
  const hook = "src/modules/item/index.js";
  const authored = f.read(hook) + "\n// Developer-owned service hook.\n";
  f.write(hook, authored);
  f.oracle();
  await denied(invoke(legacy), /documentation|service|changed/i);
  const docs = await invoke(await request());
  const bytes = Buffer.from(docs.bundle, "base64");
  f.verify(bytes);
  for (const data of Object.values(require("fflate").unzipSync(bytes)))
    assert.ok(Buffer.from(data).includes(f.prefix + "/items/lines"));
  assert.equal(f.read(hook), authored);
});

test("Node documentation ZIP honors installed input-only flags even when declared as truthy numbers", async (t) => {
  const f = fixture(t);
  const rel = "src/modules/item/item.spec.js";
  const source = f.read(rel);
  const spec = JSON.parse(source.split("module.exports = ")[1].trim().slice(0, -1));
  spec.fields.doNotExpose = { type: "string", inputOnly: 1 };
  f.write(rel, "module.exports = " + JSON.stringify(spec) + ";\n");
  f.run(f.root, "g", "item");
  const { invoke, request } = admin(f);
  await denied(invoke(await request()), /public|protected|regenerate/i);
});

test("Node documentation ZIP rechecks workspace service selection and module ownership", async (t) => {
  const f = fixture(t, true);
  const manifest = (port, owns = ["item", "shelf"]) =>
    fs.writeFileSync(
      path.join(f.dir, "services.json"),
      JSON.stringify({
        services: [{ name: "store", runtime: "node", port, database: "sqlite", owns, identity: false }],
      }),
    );
  manifest(3101);
  const { invoke, request } = admin(f);
  const first = await request();
  assert.equal((await invoke(first)).files, 2);
  manifest(3201);
  await denied(invoke(first), /service|session|documentation/i);
  const changed = await request();
  assert.equal((await invoke(changed)).files, 2);
  manifest(3201, ["item"]);
  await denied(invoke(changed), /service|session|documentation/i);
  assert.equal((await invoke({ action: "describe" })).documentationPrefix, undefined);
});

test("Node documentation ZIP refuses stale, protected and customized declarations without disclosing values", async (t) => {
  const f = fixture(t);
  const { invoke, request } = admin(f);
  const held = /public|protected|regenerate|generated|standard|declaration/i;
  for (const rel of [
    "src/docs/_generated/actor.swagger.js",
    "src/docs/index.js",
    "src/modules/item/_generated/schema.js",
    "src/modules/item/_generated/item.swagger.js",
    "src/modules/item/_generated/permissions.js",
  ]) {
    const before = f.read(rel);
    f.write(rel, before + "\n// private-fixture\n");
    await denied(invoke(await request()), held);
    f.write(rel, before);
  }
  const rel = "src/modules/item/item.spec.js";
  const before = f.read(rel);
  for (const change of [
    { doNotExpose: { type: "string", inputOnly: true } },
    { doNotExpose: { type: "string", internal: true } },
    { doNotExpose: { type: "secret" } },
    { title: { type: "string", example: "private-fixture" } },
    { title: { type: "string", description: "private-fixture" } },
  ]) {
    const spec = JSON.parse(before.split("module.exports = ")[1].trim().slice(0, -1));
    Object.assign(spec.fields, change);
    f.write(rel, "module.exports = " + JSON.stringify(spec) + ";\n");
    f.run(f.root, "g", "item");
    await denied(invoke(await request()), held);
  }
  assert.ok(!fs.existsSync(f.file("docs/_generated/API.md")));
});
