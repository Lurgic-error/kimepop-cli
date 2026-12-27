const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");

for (const runtime of ["go", "node"])
  test(runtime + " nested owners use their immediate parent at each level", async () => {
    const { starter, plan, moduleSpec, commands, readDesign } = await import("../gui/web/design.mjs");
    const valid = require("../gui/generation-input");
    const d = starter();
    d.runtime = runtime;
    const keys = ["order", "order/line", "order/line/piece", "order/line/piece/label"];
    d.modules = keys.map((name) => moduleSpec(name)).reverse();
    const input = plan(readDesign(JSON.stringify(d)));
    assert.deepEqual(
      input.modules.map((m) => m.name),
      keys,
    );
    assert.deepEqual(commands(input)[4].slice(0, 3), ["add-sub-module", "order/line/piece", "label"]);
    assert.ok(await valid(input));
    for (const name of [
      "order/line/piece/label/extra",
      "order/line/routes",
      "order//line",
      "order/../piece",
      "order/unknown/label",
    ]) {
      const copy = structuredClone(input);
      copy.modules[3].name = name;
      assert.equal(await valid(copy), false, name);
    }
    d.modules[0].service = "shipping";
    assert.throws(() => plan(d), /same service/);
    const cross = structuredClone(input);
    cross.modules[3].service = "shipping";
    assert.equal(await valid(cross), false);
  });

test("nested paths use the existing 127-character portable budget, without a level cutoff", async () => {
  const { starter, moduleSpec, readDesign, plan } = await import("../gui/web/design.mjs");
  const d = starter();
  const parts = ["invoice", "line", "piece", "label", "print", "a".repeat(45)];
  parts.push("z".repeat(126 - parts.join("/").length));
  d.modules = parts.map((_, i) => moduleSpec(parts.slice(0, i + 1).join("/")));
  const portable = () => plan(readDesign(JSON.stringify(d)));
  assert.equal(portable().modules.at(-1).name.length, 127);
  const valid = require("../gui/generation-input");
  const body = portable();
  assert.ok(await valid(body));
  body.modules.at(-1).name += "z";
  d.modules.at(-1).name += "z";
  assert.equal(await valid(body), false);
  assert.throws(() => plan(d), /127/);
  assert.throws(portable);
});

test("owner benchmarks require every distinct owner and exactly its own modules", () => {
  const { owners } = require("../scripts/benchmark-owners.cjs");
  const { fixture } = require("../scripts/benchmark-generation.cjs");
  for (const runtime of ["go", "node"]) {
    const modules = fixture("medium", runtime).modules;
    const members = [...new Set(modules.map((m) => m.service || "inventory"))].map((name) => ({
      name,
      runtime,
      database: "sqlite",
      owns: modules.filter((m) => (m.service || "inventory") === name).map((m) => m.name),
    }));
    const valid = () => owners("medium", runtime, members);
    assert.equal(valid().length, 10);
    const last = members.pop();
    assert.throws(valid);
    members.push(members[0]);
    assert.throws(valid);
    members[9] = last;
    last.owns[0] = members[0].owns[0];
    assert.throws(valid);
  }
});

test("Node batch records the immediate parent on every nested declaration", async (t) => {
  const { starter, moduleSpec, plan } = await import("../gui/web/design.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-nested-"));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const d = starter();
  d.runtime = "node";
  d.nodeDatabase = "sqlite";
  const keys = ["order", "line", "piece", "label"];
  d.modules = keys.map((_, i) => moduleSpec(keys.slice(0, i + 1).join("/")));
  const run = spawnSync(process.execPath, [require.resolve("../bin/cli"), "build-service"], {
    cwd: dir,
    input: JSON.stringify(plan(d)),
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  for (let i = 1; i < keys.length; i++) {
    const raw = require(path.join(dir, d.name, "src/modules", ...keys.slice(0, i + 1), keys[i] + ".spec.js"));
    assert.deepEqual(
      Object.keys(raw.fields).filter((name) => raw.fields[name].parent),
      [keys[i - 1]],
    );
  }
});
