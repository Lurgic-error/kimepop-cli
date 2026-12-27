const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { fixture } = require("./fixtures/source-graph.cjs");
const route = "/source/workflow";
const encode = (s) => Buffer.from(typeof s === "string" ? s : JSON.stringify(s)).toString("base64");
const approval = {
  name: "approval",
  version: 2,
  stages: [
    { id: "review", groups: [{ id: "team", permission: "order:review", quorum: 1 }] },
    { id: "final", groups: [{ id: "manager", permission: "order:confirm", quorum: 1 }] },
  ],
};
const complex = {
  name: "review",
  version: 3,
  stages: [
    {
      id: "check",
      exclusive: true,
      groups: [
        {
          id: "board",
          permission: "order:board",
          quorum: 2,
          when: [{ Field: "region", Op: "eq", Value: "north" }],
        },
        { id: "others", permission: "order:confirm", quorum: 1 },
      ],
    },
  ],
};
test(
  "saved Go operator can validate, simulate and exchange BPMN with the exact native CLI, leaving the original project untouched",
  { timeout: 90000 },
  async (t) => {
    const f = fixture(t, true);
    f.modules();
    const store = (file, data) =>
      fs.writeFileSync(path.join(f.root, file), typeof data === "string" ? data : JSON.stringify(data));
    store("approval.json", approval);
    store("review.json", complex);
    store("facts.json", { region: "north" });
    const xml = f.run("workflow", "export-bpmn", "approval.json");
    store("approval.bpmn", xml);
    const imported = f.run("workflow", "import-bpmn", "approval.bpmn");
    const sim = f.run("workflow", "simulate", "review.json", "facts.json");
    const { request } = await f.open();
    const { revision } = await request("/project");
    const run = (kind, ...docs) => request(route, { revision, kind, documents: docs.map(encode) });
    const valid = await run("validate", approval);
    assert.deepEqual(valid, {
      kind: "validate",
      revision,
      name: "approval",
      version: 2,
      stages: 2,
      groups: 2,
    });
    const converted = async (kind, docs, filename, expected) => {
      const r = await run(kind, ...docs);
      assert.equal(r.kind, kind);
      assert.equal(r.revision, revision);
      assert.equal(r.filename, filename);
      assert.equal(r.bytes, Buffer.byteLength(expected));
      assert.equal(Buffer.from(r.bundle, "base64").toString(), expected);
      return r;
    };
    await converted(
      "editor",
      [],
      "workflow-editor.html",
      fs.readFileSync(path.join(__dirname, "../internal/scaffold/project/designer.html.tmpl"), "utf8"),
    );
    await converted("export", [approval], "workflow.bpmn", xml);
    await converted("import", [xml], "workflow.json", imported);
    const result = await converted("simulate", [complex, { region: "north" }], "review-plan.json", sim);
    assert.equal(result.groups, 1);
    assert.equal(result.stages, 1);
    assert.equal(JSON.parse(sim)[0].groups[0].id, "board");
    assert.equal((await request("/project")).revision, revision);
    assert.equal(fs.existsSync(path.join(f.root, "workflow-editor.html")), false);
    assert.equal(fs.existsSync(path.join(f.root, "workflow.bpmn")), false);
  },
);
test(
  "workflow file tools reject ambiguous, oversized, stale, unsupported and lossy requests without returning file contents",
  { timeout: 90000 },
  async (t) => {
    const f = fixture(t, true);
    f.modules();
    const { request, origin, session } = await f.open();
    const { revision } = await request("/project");
    const doc = { kind: "validate", revision, documents: [encode(approval)] };
    await request(route, doc, 403, "");
    const raw = (payload) =>
      fetch(origin + route, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin,
          connection: "close",
          "x-kimepop-session": session,
        },
        body: payload,
      });
    const duplicate = await raw(JSON.stringify(doc).replace('"kind":', '"kin\\u0064":"simulate","kind":'));
    assert.equal(duplicate.status, 400);
    await duplicate.text();
    for (const extra of [
      { revision: "old" },
      { output: "other" },
      { kind: ["validate"] },
      { kind: "apply" },
      { kind: "editor" },
      { documents: [] },
      { documents: {} },
      { documents: ["empty="] },
      { documents: [doc.documents[0], encode({})] },
      { documents: [encode('{"name":"a","NAME":"b"}')] },
      { documents: [encode({ ...approval, version: 0 })] },
      { documents: [encode({ ...approval, script: "unknown" })] },
      { documents: [encode(" ".repeat(1048577))] },
      { documents: [Buffer.from([0xff]).toString("base64")] },
      { kind: "import", documents: [encode("<!DOCTYPE item><definitions/>")] },
      { kind: "export", documents: [encode(complex)] },
      { kind: "simulate", documents: [encode(complex), encode({ region: 42 })] },
      { kind: "simulate", documents: [encode(approval)] },
    ])
      await request(route, { ...doc, ...extra }, 422);
    const error = await raw(JSON.stringify({ ...doc, documents: [encode('{"PRIVATE_MARKER": 1}')] }));
    assert.equal(error.status, 422);
    const problem = await error.text();
    assert.doesNotMatch(problem, /PRIVATE_MARKER|kp-declarations|\.json:|\/Users/);
    const changed = f.read("product");
    changed.fields.newvalue = { type: "string" };
    f.write("product", changed);
    await request(route, doc, 422);
  },
);
test(
  "Node approval tools use the same isolated compiler and reject stale source",
  { timeout: 120000 },
  async (t) => {
    const f = fixture(t, false);
    f.modules();
    const { request } = await f.open();
    const { revision } = await request("/project");
    const run = (kind, ...docs) => request(route, { revision, kind, documents: docs.map(encode) });
    const result = await run("simulate", complex, { region: "north" });
    assert.equal(JSON.parse(Buffer.from(result.bundle, "base64"))[0].groups[0].id, "board");
    assert.equal((await run("validate", approval)).groups, 2);
    const xml = await run("export", approval);
    const json = await run("import", Buffer.from(xml.bundle, "base64").toString());
    assert.deepEqual(JSON.parse(Buffer.from(json.bundle, "base64")), approval);
    assert.equal((await request("/project")).revision, revision);
    const doc = { revision, kind: "validate", documents: [encode(approval)] };
    await request(route, { ...doc, documents: [encode('{"name":"invalid","name":"again"}')] }, 422);
    const changed = f.read("product");
    changed.fields.extra = { type: "string" };
    f.write("product", changed);
    await request(route, doc, 422);
  },
);

test(
  "Node workflow CLI and console agree on plan, BPMN and offline editor bytes",
  { timeout: 180000 },
  async (t) => {
    const f = fixture(t, false);
    f.modules();
    const { request } = await f.open();
    const write = (name, value) => fs.writeFileSync(path.join(f.root, name), value);
    write("plan.json", JSON.stringify(approval));
    write("facts.json", "{}");
    const { revision } = await request("/project");
    const env = { ...process.env, GOPROXY: "off" };
    const cmd = (...args) =>
      require("node:child_process").spawnSync(f.cli[0], [...f.cli.slice(1), "workflow", ...args], {
        cwd: f.root,
        encoding: "utf8",
        env,
        timeout: 30000,
      });
    const run = (...args) => {
      const result = cmd(...args);
      assert.equal(result.status, 0, "Workflow command " + args[0]);
      return result.stdout;
    };
    assert.equal(run("validate", "plan.json").trim(), "valid workflow approval 2");
    const simulate = run("simulate", "plan.json", "facts.json");
    const doc = await request(route, {
      revision,
      kind: "simulate",
      documents: [encode(approval), encode({})],
    });
    assert.equal(encode(simulate), doc.bundle);
    write("plan.bpmn", run("export-bpmn", "plan.json"));
    assert.deepEqual(JSON.parse(run("import-bpmn", "plan.bpmn")), approval);
    run("design", "editor.html");
    await request(route, { revision, kind: "editor", documents: [] }, 422);
    const refreshed = await request("/project");
    const editor = await request(route, { revision: refreshed.revision, kind: "editor", documents: [] });
    const read = () => fs.readFileSync(path.join(f.root, "editor.html")).toString("base64");
    assert.equal(read(), editor.bundle);
    assert.equal((await request("/project")).revision, refreshed.revision);
    write("invalid.json", '{"PRIVATE_MARKER": true}');
    for (const args of [
      ["design", "editor.html"],
      ["design", "../other.html"],
      ["validate", "invalid.json"],
      ["simulate", "facts.json"],
      ["validate", "plan.json", "facts.json"],
    ]) {
      const result = cmd(...args);
      assert.equal(result.status, 1);
      assert.doesNotMatch(result.stderr + result.stdout, /PRIVATE_MARKER|kp-declarations/);
    }
    assert.equal(read(), editor.bundle);
    assert.equal(fs.existsSync(path.join(f.home, "other.html")), false);
    fs.symlinkSync("plan.json", path.join(f.root, "linked.json"));
    assert.equal(cmd("validate", "linked.json").status, 1);
  },
);
