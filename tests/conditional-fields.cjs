// Only generated projects, private SQLite files and synthetic business records.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const test = require("node:test");
const { generate, service } = require("./fixtures/workflow-service.cjs");
const { normalizeSpec, specFileBody } = require("../utils/spec");

const rules = {
  invoice: { requiredWhen: { paid: true } },
  note: { visibleWhen: { paid: true, channel: "east" } },
  comment: { mutableWhen: { paid: false } },
};
const fields = () => ({
  title: { type: "string", required: true },
  paid: { type: "boolean", required: true },
  channel: { type: "enum", values: ["east", "west"], required: true },
  ...Object.fromEntries(Object.entries(rules).map(([name, options]) => [name, { type: "string", ...options }])),
});
const adjust = (m) => {
  delete m.behavior;
  m.statuses = [];
  m.fields = Object.entries(fields()).map(([name, f]) => ({
    name,
    type: f.type,
    required: !!f.required,
    array: false,
    arg: f.values?.join(",") || "",
    ...(rules[name] ? { options: structuredClone(rules[name]) } : {}),
  }));
};

test("reports never group records by a conditionally visible enum", async (t) => {
  const stateDir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-conditions-reports-"));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const mod = {
    name: "claim",
    base: "/api/v1/claims",
    idField: "claimId",
    statuses: [],
    fields: [
      { type: "enum", arg: "east,west", name: "channel" },
      { type: "enum", arg: "one,two", name: "decision", options: { visibleWhen: { paid: true } } },
      { type: "enum", arg: "low,high", name: "legacy", conditionalVisibility: true },
    ],
  };
  const route = { module: "claim", method: "GET", path: mod.base, permission: "claim:read" };
  const info = await require("../gui/reports")(
    {
      mod,
      route,
      stateDir,
      owner: "tester",
      check() {},
      fetch: async () => ({ status: 200, body: { data: [], meta: { page: 1, total: 0 } } }),
    },
    { operation: "list" },
  );
  assert.ok(Object.hasOwn(info.groups, "channel"));
  assert.ok(!Object.hasOwn(info.groups, "decision"));
  assert.ok(!Object.hasOwn(info.groups, "legacy"));
});

test("project links and reference exports omit conditionally visible values", async () => {
  const { sample } = require("./fixtures/workflow-service.cjs");
  const { architectureFor, ownersOf, linkable } = await import("../gui/web/project-model.mjs");
  const { projectReport } = await import("../gui/web/project-report.mjs");
  for (const runtime of ["node", "go"]) {
    const d = await sample(runtime);
    adjust(d.modules[0]);
    const a = architectureFor(d);
    a.requirements = [
      {
        id: "CASE-1",
        service: d.name,
        module: "claim",
        workflow: "",
        rule: "",
        operation: "list",
        test: "",
        owner: "Claims",
        criteria: "Show the list safely.",
      },
    ];
    const report = projectReport({ a, services: ownersOf(d), modules: d.modules });
    const body = (title) => report.sections.find((s) => s.title === title).body;
    const entry = body("Database dictionary").find((row) => row[2] === "note");
    assert.equal(entry?.[5], "Restricted");
    assert.ok(!JSON.stringify(body("API reference")).includes("note"));
    const fields = d.modules[0].fields;
    assert.ok(!linkable(fields.find((f) => f.name === "note")));
    assert.ok(linkable(fields.find((f) => f.name === "title")));
  }
});

test("Node preserves conditional policies without public search, display or examples", () => {
  const raw = fields();
  raw.note.example = "never-log-this-example";
  const spec = normalizeSpec({ name: "claim", fields: raw });
  const saved = specFileBody(spec);
  for (const [name, conditions] of Object.entries(rules))
    for (const [key, value] of Object.entries(conditions))
      assert.deepEqual(saved.fields[name][key], value, name + "." + key);
  assert.ok(!spec.sortableFields.includes("note"));
  assert.ok(!spec.queryableFields.some((f) => f.name === "note"));
  assert.ok(!spec.display.includes("note"));
  assert.equal(saved.fields.note.example, undefined);
  assert.deepEqual(specFileBody(normalizeSpec(saved)), saved);
});

test("Node refuses malformed and unsupported conditional fields before generation", () => {
  const invalid = (title, edit, extra = {}) => {
    const decl = fields();
    edit(decl);
    assert.throws(() => normalizeSpec({ name: "claim", fields: decl, ...extra }), Error, title);
  };
  for (const value of [
    null,
    true,
    [],
    {},
    { missing: true },
    { note: true },
    { paid: "true" },
    { channel: "south" },
    { title: "Draft" },
  ])
    invalid("unsupported condition", (f) => (f.note.visibleWhen = value));
  for (const key of ["index", "unique", "filterable", "searchable", "array", "internal", "inputOnly"])
    invalid(key, (f) => (f.note[key] = true));
  invalid("default", (f) => (f.note.default = "sensitive"));
  invalid("self dependency", (f) => (f.paid.requiredWhen = { paid: true }));
  invalid("hidden source", (f) => {
    f.paid.visibleWhen = { channel: "west" };
  });
  invalid("nested", (f) => (f.payload = { type: "object", properties: { key: f.note } }));
  invalid("display", () => {}, { display: ["note"] });
  invalid("composite", () => {}, { indexes: [{ fields: { note: 1, title: 1 } }] });
});

test("designer validates condition drafts and emits both CLI plans", async () => {
  const { sample } = require("./fixtures/workflow-service.cjs");
  const { commands, plan } = await import("../gui/web/design.mjs");
  for (const runtime of ["node", "go"]) {
    const design = await sample(runtime);
    const m = design.modules[0];
    adjust(m);
    const add = commands(plan(design)).find((argv) => argv.includes("--field-options"));
    assert.ok(add);
    assert.deepEqual(JSON.parse(add[add.indexOf("--field-options") + 1]), rules);
    for (const change of [
      (x) => (x.fields.find((f) => f.name === "channel").arg = "north,south"),
      (x) => (x.fields.find((f) => f.name === "paid").type = "integer"),
      (x) => (x.fields.find((f) => f.name === "note").options.visibleWhen = { paid: "false" }),
      (x) => (x.fields.find((f) => f.name === "invoice").options.requiredWhen = {}),
      (x) => (x.fields.find((f) => f.name === "comment").options.mutableWhen = { gone: true }),
      (x) => (x.fields.find((f) => f.name === "note").options.index = true),
    ]) {
      const copy = structuredClone(design);
      change(copy.modules[0]);
      assert.throws(() => plan(copy), /condition|when|public|index/i);
    }
  }
});

for (const runtime of ["node", "go"])
  test(
    runtime + " condition generation blocks stale writes and a reviewed upgrade preserves authored work",
    {
      skip: runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO,
      timeout: 300000,
    },
    async (t) => {
      const go = runtime === "go";
      const { root, workspace, run, env } = await generate(t, runtime, adjust);
      t.after(() => workspace.console.close());
      const folder = path.join(root, go ? "internal/modules/claim" : "src/modules/claim");
      const schema = path.join(folder, go ? "module_gen.go" : "_generated/schema.js");
      if (go) {
        const spec = path.join(folder, "claim.spec.json");
        const original = JSON.parse(fs.readFileSync(spec, "utf8"));
        fs.writeFileSync(spec, JSON.stringify({ ...original, exportFields: ["title", "note"] }));
        assert.throws(
          () => run("generate"),
          (err) => String(err.stderr).includes("export field"),
        );
        fs.writeFileSync(spec, JSON.stringify({ ...original, exportFields: ["title"] }));
        run("generate");
      }
      const saved = fs.readFileSync(schema);
      const authored = path.join(folder, go ? "hooks.go" : "use-cases/findClaim.js");
      const content = fs.readFileSync(authored, "utf8") + "\n// An application-owned read policy\n";
      fs.writeFileSync(authored, content);
      const core = path.join(root, go ? "internal/application/fields.go" : "src/core/db/fieldPersistence.js");
      const installed = fs.readFileSync(core, "utf8");
      fs.writeFileSync(
        core,
        go
          ? installed.replace(" || !f.Visible(r)", "")
          : installed.replaceAll("supportsFieldConditions", "legacyFieldContract"),
      );
      for (const args of [["generate"], ["generate", "claim"], ["m", "receipt", "-f", "name:string!"]]) {
        assert.throws(
          () => run(...args),
          (err) => /kimepop(?:-go)? upgrade/.test(String(err.stderr)),
          "expected an upgrade prompt",
        );
        assert.ok(fs.readFileSync(schema).equals(saved));
        assert.ok(!fs.existsSync(path.join(folder, "../receipt")));
      }
      const current = workspace.read();
      await assert.rejects(() => workspace.review(current.revision, current.design), /Upgrade framework/);
      const review = await workspace.review(current.revision, current.design, "upgrade");
      assert.ok(review.files.some((f) => f.path === path.relative(root, core)));
      workspace.apply(review.id);
      run("generate");
      assert.equal(fs.readFileSync(authored, "utf8"), content);
      assert.ok(fs.readFileSync(schema).equals(saved));
      assert.equal(fs.readFileSync(core, "utf8"), installed);
      if (!process.env.KP_OPERATIONS_LIVE) return;
      if (go) {
        run("migrate", "create", "initial");
        run("migrate", "apply");
      } else
        require("node:child_process").execFileSync(process.execPath, ["src/db.js", "migrate"], {
          cwd: root,
          env,
          stdio: "pipe",
        });
      const stateDir = path.join(path.dirname(root), "restored");
      fs.mkdirSync(stateDir);
      const server = require("../gui/operation-runtime").runtime(
        { root, stateDir, env: () => env },
        () => {},
        () => {},
      );
      t.after(() => server.stop());
      await server.start(workspace.read().design, "test", new AbortController().signal, []);
      const token = require("jsonwebtoken").sign(
        { userId: "operator", permissions: ["claim:read", "claim:create", "claim:export"] },
        env.JWT_SECRET,
        { expiresIn: "2m" },
      );
      const request = (method, suffix, body) =>
        fetch(server.origin() + "/api/v1/claims" + suffix, {
          method,
          redirect: "error",
          signal: AbortSignal.timeout(10000),
          headers: { authorization: "Bearer " + token, "content-type": "application/json" },
          body: body && JSON.stringify(body),
        });
      const sample = { title: "Restored", channel: "east", paid: true, note: "unpublished" };
      assert.ok([400, 422].includes((await request("POST", "", sample)).status));
      const created = await request("POST", "", { ...sample, paid: false });
      assert.equal(created.status, 201);
      assert.ok(!(await created.text()).includes(sample.note));
      const output = await request("GET", go ? "/export" : "");
      assert.equal(output.status, 200);
      const text = await output.text();
      assert.ok(
        text.includes(sample.title) && !text.includes(sample.note),
        "Reviewed runtime serves the allowed fields.",
      );
    },
  );

test(
  "go preserves wider authored conditions while editing unrelated fields and rejects replacement",
  { skip: !process.env.KIMEPOP_GUI_TEST_GO, timeout: 150000 },
  async (t) => {
    const { root, workspace, run } = await generate(t, "go", adjust);
    t.after(() => workspace.console.close());
    const file = path.join(root, "internal/modules/claim/claim.spec.json");
    const source = () => JSON.parse(fs.readFileSync(file, "utf8"));
    const authored = source();
    for (const [name, rule] of Object.entries(rules))
      authored.fields[name][Object.keys(rule)[0]] = { title: "Application-specific qualifier" };
    fs.writeFileSync(file, JSON.stringify(authored));
    run("generate");
    const current = workspace.read();
    const module = current.design.modules.find((m) => m.name === "claim");
    assert.ok(!JSON.stringify(current.design).includes("Application-specific qualifier"));
    const installed = workspace.read({ recordAccess: true }).design.modules.find((m) => m.name === "claim");
    assert.ok(!installed.staleConditions);
    assert.ok(installed.fields.find((f) => f.name === "note").conditionalVisibility);
    for (const [name, changes] of Object.entries(rules)) {
      const next = structuredClone(current.design);
      next.modules.find((m) => m.name === "claim").fields.find((f) => f.name === name).options = changes;
      await assert.rejects(workspace.review(current.revision, next), /source spec|conditional|visibility/i);
    }
    assert.deepEqual(source().fields, authored.fields);
    const { field } = await import("../gui/web/design.mjs");
    module.fields.push(field("city", "string"));
    const review = await workspace.review(current.revision, current.design);
    workspace.apply(review.id);
    run("generate");
    const saved = source();
    assert.ok(saved.fields.city);
    for (const name of Object.keys(rules)) assert.deepEqual(saved.fields[name], authored.fields[name]);
  },
);

for (const runtime of ["node", "go"]) {
  const skip = runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO;
  test(runtime + " fresh conditional rules survive reviewed edits and regeneration", { skip }, async (t) => {
    const { root, workspace, run } = await generate(t, runtime, adjust);
    t.after(() => workspace.console.close());
    const folder = path.join(root, runtime === "go" ? "internal" : "src", "modules/claim");
    const file = path.join(
      folder,
      fs.readdirSync(folder).find((f) => /\.spec\.(json|js)$/.test(f)),
    );
    const saved = () => {
      delete require.cache[require.resolve(file)];
      return require(file).fields;
    };
    const current = workspace.read();
    const m = current.design.modules.find((m) => m.name === "claim");
    const installed = () => workspace.read({ recordAccess: true }).design.modules.find((m) => m.name === "claim");
    assert.ok(!installed().staleConditions);
    for (const [name, options] of Object.entries(rules)) {
      assert.deepEqual(m.fields.find((f) => f.name === name).options, options);
      for (const [key, value] of Object.entries(options)) assert.deepEqual(saved()[name][key], value);
    }
    const projected = structuredClone(current.design);
    delete projected.modules.find((m) => m.name === "claim").fields.find((f) => f.name === "note").options;
    await assert.rejects(() => workspace.review(current.revision, projected), /visibility|conditional/i);
    const { field } = await import("../gui/web/design.mjs");
    m.fields.push(field("city", "string"));
    m.fields.find((f) => f.name === "invoice").options.requiredWhen.channel = "east";
    const review = await workspace.review(current.revision, current.design);
    workspace.apply(review.id);
    run("generate");
    const after = saved();
    assert.ok(after.city);
    assert.deepEqual(after.invoice.requiredWhen, { paid: true, channel: "east" });
    assert.deepEqual(after.note.visibleWhen, rules.note.visibleWhen);
    assert.deepEqual(after.comment.mutableWhen, rules.comment.mutableWhen);
    assert.ok(!installed().staleConditions);
    const modified = require(file);
    modified.fields.note.visibleWhen.paid = false;
    fs.writeFileSync(
      file,
      (runtime === "go" ? "" : "module.exports = ") +
        JSON.stringify(modified) +
        (runtime === "go" ? "\n" : ";\n"),
    );
    delete require.cache[require.resolve(file)];
    assert.equal(installed().staleConditions, true);
  });
  test(
    runtime + " enforces conditional visibility, required facts and old plus new update values on SQLite",
    {
      skip: skip || !process.env.KP_OPERATIONS_LIVE,
      timeout: 300000,
    },
    async (t) => {
      const api = await service(t, runtime, adjust);
      t.after(() => api.workspace.console.close());
      const read = (path = "") => api.request("actor", "GET", path);
      const create = (body) => api.request("actor", "POST", "", body);
      const core = { title: "Synthetic", paid: false, channel: "east", note: "local-fixture", comment: "draft" };
      const denied = (reply) => assert.ok([400, 422].includes(reply.code), "Denied write returned " + reply.code);
      denied(await create({ ...core, paid: true }));
      const created = await create(core);
      assert.equal(created.code, 201);
      assert.ok(!Object.hasOwn(created.data, "note"));
      const id = "/" + created.data.claimId;
      const update = (body) => api.request("actor", "PATCH", id, body);
      assert.ok(!Object.hasOwn((await read(id)).data, "note"));
      assert.ok(!Object.hasOwn((await read()).data[0], "note"));
      denied(await update({ paid: true }));
      denied(await update({ paid: true, invoice: "bill", comment: "immutable" }));
      assert.equal((await read(id)).data.paid, false);
      assert.equal((await update({ comment: "corrected" })).code, 200);
      assert.equal((await update({ paid: true, invoice: "bill" })).code, 200);
      assert.equal((await read(id)).data.note, core.note);
      assert.equal((await read()).data[0].note, core.note);
      denied(await update({ comment: "sealed" }));
      denied(await update({ paid: false, comment: "edited while releasing" }));
      assert.equal((await read(id)).data.comment, "corrected");
      assert.equal((await update({ channel: "west" })).code, 200);
      assert.ok(!Object.hasOwn((await read(id)).data, "note"));
      assert.ok(!Object.hasOwn((await read()).data[0], "note"));
      assert.ok([400, 422].includes((await read("?sort=note")).code));
      assert.equal((await update({ channel: "east" })).code, 200);
      assert.equal((await read(id)).data.note, core.note);
      const { root, env, server, workspace } = api;
      const token = require("jsonwebtoken").sign(
        {
          userId: "operator",
          permissions: ["claim:read", "claim:export", "console:audit", "console:auditExport"],
        },
        env.JWT_SECRET,
        { expiresIn: "2m" },
      );
      if (runtime === "node") {
        const spec = await (await fetch(server.origin() + "/docs.json")).json();
        const schemas = spec.components.schemas;
        assert.ok(schemas.Claim.properties.title);
        assert.ok(!Object.hasOwn(schemas.Claim.properties, "note"));
        for (const action of ["Create", "Update"]) {
          const f = schemas[action + "ClaimRequest"].properties.note;
          assert.ok(f && !Object.hasOwn(f, "example"));
        }
        const output = await fetch(server.origin() + "/api/v1/claims" + id + "/audit/export", {
          headers: { authorization: "Bearer " + token },
        });
        assert.equal(output.status, 200);
        assert.ok(!(await output.text()).includes(core.note), "Export contains only public changes.");
      }
      const handle = require("../gui/admin")({
        root,
        stateDir: path.join(path.dirname(root), "admin"),
        read: workspace.read,
        env: () => env,
        origin: server.origin,
      });
      t.after(() => handle.close());
      const post = (action, request = {}) =>
        handle({ action, revision: workspace.read().revision, id: randomUUID(), confirmed: true, ...request });
      await post("bearer", { token });
      const { archiveScope } = await post("describe");
      const route = "GET /api/v1/claims";
      const probe = () => post("studio", { route, profile: "session", operation: "probe", archiveScope });
      const interactive = await post("call", { route, archiveScope });
      assert.equal(interactive.body.data[0].note, core.note);
      const study = await probe();
      assert.equal(study.status, 200);
      assert.ok(!JSON.stringify(study).includes(core.note), "Omit conditional samples in automated API checks.");
      const folder = path.join(root, runtime === "go" ? "internal" : "src", "modules/claim");
      const file = path.join(
        folder,
        fs.readdirSync(folder).find((f) => /\.spec\.(json|js)$/.test(f)),
      );
      const source = require(file);
      source.fields.note.visibleWhen.paid = false;
      fs.writeFileSync(
        file,
        (runtime === "go" ? "" : "module.exports = ") +
          JSON.stringify(source) +
          (runtime === "go" ? "\n" : ";\n"),
      );
      delete require.cache[require.resolve(file)];
      await assert.rejects(post("call", { route, archiveScope }), /Field conditions differ/);
      await assert.rejects(probe(), /Field conditions differ/);
      await assert.rejects(
        post("report", { module: "claim", archiveScope, operation: "list" }),
        /Field conditions differ/,
      );
    },
  );
}
