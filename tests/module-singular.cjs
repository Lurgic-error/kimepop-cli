const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { fixture } = require("./fixtures/source-graph.cjs");

async function draft(runtime = "go") {
  const { starter, moduleSpec, field } = await import("../gui/web/design.mjs");
  function entry(name, singular, plural) {
    return {
      ...moduleSpec(name),
      singular,
      ...(plural ? { plural } : {}),
      fields: [field("subject", "string", true)],
    };
  }
  const parent = entry("crmFeedback", "customerNote", "replies");
  const child = entry("crmFeedback/equipment", "device");
  const design = {
    ...starter(),
    runtime,
    database: "sqlite",
    nodeDatabase: "sqlite",
    modules: [parent, child],
  };
  return { design, parent, child, entry };
}

test("explicit singular hints drive IDs, access grants, child mappings and both CLI previews", async () => {
  const { plan, moduleNaming, commands, readDesign } = await import("../gui/web/design.mjs");
  const { moduleGrant, routeFor } = await import("../gui/web/project-model.mjs");
  const { destination, fieldsFor } = await import("../gui/web/project-links.mjs");
  for (const runtime of ["go", "node"]) {
    const { design, parent, child } = await draft(runtime);
    assert.equal(moduleNaming(parent).key, "customerNoteId");
    assert.equal(moduleNaming(child).key, "deviceId");
    assert.equal(moduleNaming(child).override, undefined);
    assert.equal(moduleNaming({ name: "crmFeedback" }).override, "crmFeedbackEntries");
    assert.equal(moduleGrant(parent, "read"), "customerNote:read");
    assert.equal(moduleGrant(child, "create"), "device:create");
    assert.equal(
      moduleGrant({ ...child, behavior: { permissions: { create: "case:open" } } }, "create"),
      "case:open",
    );
    assert.equal(routeFor(child).path, "devices");
    const ctx = {
      modules: design.modules,
      services: [{ name: design.name }],
      a: { resources: [], services: [] },
    };
    assert.deepEqual(destination(child, ctx), { path: "/api/v1/replies/devices", permission: "device:create" });
    assert.equal(
      fieldsFor(ctx, { target: design.name, targetModule: child.name }, "target")[0].name,
      "customerNote",
    );
    const checked = plan(design);
    assert.equal(checked.modules[0].singular, "customerNote");
    assert.equal(checked.modules[1].singular, "device");
    assert.deepEqual(commands(checked).slice(1), [
      [
        "add-module",
        "crmFeedback",
        "--singular",
        "customerNote",
        "--plural",
        "replies",
        "--fields",
        "subject:string!",
      ],
      ["add-sub-module", "crmFeedback", "equipment", "--singular", "device", "--fields", "subject:string!"],
    ]);
    assert.deepEqual(plan(readDesign(JSON.stringify(design))), checked);
  }
});

test("explicit singular hints reject ambiguous, privileged and conflicting generated names", async () => {
  const { plan, moduleNaming, readDesign } = await import("../gui/web/design.mjs");
  const { design, parent, child, entry } = await draft("node");
  for (const bad of [
    null,
    false,
    [],
    {},
    12,
    "",
    " one",
    "person/name",
    "--files",
    "in-valid",
    "a".repeat(64),
    "constructor",
    "prototype",
  ]) {
    const value = { ...parent, singular: bad };
    assert.throws(() => moduleNaming(value), /singular/i);
    assert.throws(() => readDesign(JSON.stringify({ ...design, modules: [value] })), /singular/i);
  }
  for (const m of [
    { name: "crmFeedback", singular: "crmFeedback" },
    { name: "staff", singular: "crmFeedback", plural: "CrmFeedback" },
  ])
    assert.throws(() => moduleNaming(m), /plural/i);
  assert.throws(() => plan({ ...design, iam: "embedded", modules: [{ ...parent, singular: "user" }] }), /IAM/);
  for (const singular of ["account", "customerAccessToken", "privateKey", "authorization", "userRole"]) {
    assert.throws(
      () => plan({ ...design, modules: [{ ...parent, singular }] }),
      /singular.*IAM|IAM.*singular/i,
    );
  }
  assert.throws(
    () => plan({ ...design, modules: [parent, entry("other", "customerNote", "alternates")] }),
    /customerNote/,
  );
  assert.throws(() => plan({ ...design, modules: [parent, entry("other", "reply")] }), /replies/);
  assert.throws(
    () =>
      plan({
        ...design,
        modules: [parent, { ...child, fields: [{ ...child.fields[0], name: "customerNote" }] }],
      }),
    /parent/i,
  );
  assert.throws(
    () =>
      plan({ ...design, modules: [{ ...parent, fields: [{ ...parent.fields[0], name: "customerNoteId" }] }] }),
    /customerNoteId/,
  );
  assert.doesNotThrow(() => plan({ ...design, modules: [parent, entry("other", "customerAccount")] }));
});

for (const go of [false, true]) {
  const runtime = go ? "go" : "node";
  test(
    runtime +
      " existing service stages singular names for new modules and preserves identities after reopening",
    { timeout: 360000 },
    async (t) => {
      const open = require("../gui/project");
      const { catalogue } = require("../gui/admin");
      const { moduleNaming, field } = await import("../gui/web/design.mjs");
      const { moduleGrant } = await import("../gui/web/project-model.mjs");
      const { parent, child, entry } = await draft(runtime);
      const f = fixture(t, go);
      f.run("m", "journal", "-f", "title:string!");
      const base = path.join(f.root, go ? "internal/modules" : "src/modules");
      const authored = path.join(base, "journal", go ? "hooks.go" : "use-cases/listJournals.js");
      const original = fs.readFileSync(authored, "utf8") + "\n// Preserve this authored rule.\n";
      fs.writeFileSync(authored, original);
      const pathOf = (mod, entity) => path.join(base, mod, entity + ".spec." + (go ? "json" : "js"));
      const load = (name, entity) => {
        const raw = fs.readFileSync(pathOf(name, entity), "utf8");
        return JSON.parse(go ? raw : require("../gui/source-inspector").staticNodeSpec(raw).json);
      };
      const project = open(f.root, f.cli);
      const initial = project.read();
      initial.design.modules.push(parent, child);
      const review = await project.review(initial.revision, initial.design);
      assert.ok(review.files.some((item) => item.path.includes("customerNote.spec.")));
      assert.ok(review.files.some((item) => item.path.includes("device.spec.")));
      assert.ok(!fs.existsSync(path.join(base, parent.name)));
      assert.equal(fs.readFileSync(authored, "utf8"), original);
      project.apply(review.id);
      const saved = open(f.root, f.cli);
      const state = saved.read();
      const owner = state.design.modules.find((m) => m.name === parent.name);
      assert.equal(owner.singular, undefined);
      assert.equal(owner.plural, undefined);
      assert.equal(moduleNaming(owner).key, "customerNoteId");
      assert.equal(moduleGrant(owner, "read"), "customerNote:read");
      assert.equal(load(parent.name, "customerNote").singular, "customerNote");
      assert.equal(load(child.name, "device").fields.customerNote.parent, true);
      for (const modified of [
        { ...owner, singular: "replacement" },
        { ...owner, plural: "replacements" },
        { ...owner, generatedId: "replacementId" },
      ]) {
        const copy = {
          ...state.design,
          modules: state.design.modules.map((m) => (m === owner ? modified : m)),
        };
        await assert.rejects(saved.review(state.revision, copy), /naming|identity/i);
      }
      const conflict = {
        ...state.design,
        modules: [...state.design.modules, entry("people", "customerNote", "otherIds")],
      };
      await assert.rejects(saved.review(state.revision, conflict), /different singular name/);
      const implicit = entry("customerNote");
      delete implicit.singular;
      await assert.rejects(
        saved.review(state.revision, { ...state.design, modules: [...state.design.modules, implicit] }),
        /different singular name/,
      );
      owner.fields.push(field("priority", "integer"));
      const nextChild = entry("crmFeedback/staff", "agent");
      state.design.modules.push(nextChild);
      const update = await saved.review(state.revision, state.design);
      saved.apply(update.id);
      f.run("generate");
      assert.equal(fs.readFileSync(authored, "utf8"), original);
      const changed = load(parent.name, "customerNote");
      assert.equal(changed.singular, "customerNote");
      assert.equal(changed.plural, "replies");
      assert.equal(changed.fields.priority.type, "integer");
      assert.equal(load(nextChild.name, "agent").fields.customerNote.parent, true);
      const { modules } = catalogue(f.root, saved.read({ recordAccess: true }).design, "/api/v1");
      const routes = JSON.parse(f.run("routes"));
      for (const [name, entity, route] of [
        [parent.name, "customerNote", "replies"],
        [child.name, "device", "replies/devices"],
        [nextChild.name, "agent", "replies/agents"],
      ]) {
        const m = modules.find((row) => row.name === name);
        assert.equal(m.idField, entity + "Id");
        assert.equal(m.base, "/api/v1/" + route);
        assert.ok(
          routes.some((r) => r.module === name && r.path === m.base && r.permission === entity + ":create"),
          name + " create permission and route",
        );
      }
    },
  );
}

for (const runtime of ["node", "go"]) {
  test(
    runtime + " fresh service emits the same filenames, grants and parent IDs as explicit CLI commands",
    { timeout: 180000 },
    async (t) => {
      const { plan, commands } = await import("../gui/web/design.mjs");
      const { design, parent, child } = await draft(runtime);
      const checked = plan(design);
      const go = runtime === "go";
      const f = fixture(t, go);
      for (const args of commands(checked).slice(1)) f.run(...args);
      const collect = (root) => {
        const rel = go ? "internal/modules" : "src/modules";
        function spec(name, entity) {
          const file = path.join(root, rel, name, entity + (go ? ".spec.json" : ".spec.js"));
          assert.equal(fs.existsSync(file), true, name + " uses " + entity + " in emitted sources");
          const text = fs.readFileSync(file, "utf8");
          return JSON.parse(go ? text : require("../gui/source-inspector").staticNodeSpec(text).json);
        }
        return [spec(parent.name, "customerNote"), spec(child.name, "device")];
      };
      const expected = collect(f.root);
      assert.equal(expected[1].fields.customerNote.parent, true);
      const generate = require("../gui/generate");
      const result = await generate(checked, new AbortController().signal, undefined, collect);
      assert.deepEqual(result, expected);
      const routes = JSON.parse(f.run("routes"));
      assert.ok(routes.some((r) => r.path === "/api/v1/replies/devices" && r.permission === "device:create"));
    },
  );
}
if (process.env.KIMEPOP_GUI_PRE_SINGULAR_GO)
  test("old Go worker cannot drop a singular and return an unrelated ID", { timeout: 90000 }, async (t) => {
    const { plan } = await import("../gui/web/design.mjs");
    const { design } = await draft("go");
    const previous = process.env.KIMEPOP_GO;
    t.after(() => (process.env.KIMEPOP_GO = previous));
    process.env.KIMEPOP_GO = process.env.KIMEPOP_GUI_PRE_SINGULAR_GO;
    await assert.rejects(
      require("../gui/generate")(plan(design), new AbortController().signal),
      /singular|update the Go/i,
    );
  });

if (process.env.KP_OPERATIONS_LIVE === "1")
  for (const runtime of ["node", "go"]) {
    test(
      runtime + " generated SQLite service enforces the reviewed singular grants and child reference",
      { timeout: 420000 },
      async (t) => {
        const { design } = await draft(runtime);
        const { plan } = await import("../gui/web/design.mjs");
        const { execFileSync } = require("node:child_process");
        const cwd = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-singular-"));
        t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
        const root = path.join(cwd, design.name);
        await require("../gui/generate")(plan(design), new AbortController().signal, undefined, (dir) =>
          fs.cpSync(dir, root, { recursive: true }),
        );
        const env = {
          ...require("../scripts/verify-gui.cjs").testEnvironment(process.env, cwd),
          GOPROXY: "off",
          GOFLAGS: "-p=1",
          DATABASE_URL: path.join(cwd, "events.db"),
          DB_DRIVER: "sqlite",
          AUTH_MODE: "jwt",
          JWT_SECRET: require("node:crypto").randomBytes(48).toString("hex"),
          NODE_ENV: "test",
          APP_ENV: "development",
          LOG_LEVEL: "silent",
        };
        const run = (file, ...args) => {
          try {
            execFileSync(file, args, { cwd: root, env, stdio: "pipe", timeout: 120000 });
          } catch {
            throw Error("Failed to migrate the generated " + runtime + " service.");
          }
        };
        if (runtime === "go") {
          run(process.env.KIMEPOP_GUI_TEST_GO, "migrate", "create", "initial");
          run(process.env.KIMEPOP_GUI_TEST_GO, "migrate", "apply");
        } else run(process.execPath, "src/db.js", "migrate");
        const stateDir = path.join(cwd, "runtime");
        fs.mkdirSync(stateDir);
        const server = require("../gui/operation-runtime").runtime(
          { root, stateDir, env: () => env },
          () => {},
          () => {},
        );
        t.after(() => server.stop());
        await server.start(design, "test", new AbortController().signal, []);
        const request = async (permissions, method, suffix, body) => {
          const token = require("jsonwebtoken").sign({ userId: "reviewer", permissions }, env.JWT_SECRET, {
            expiresIn: "2m",
          });
          const response = await fetch(server.origin() + "/api/v1/replies" + suffix, {
            method,
            redirect: "error",
            signal: AbortSignal.timeout(10000),
            headers: { authorization: "Bearer " + token, "content-type": "application/json" },
            body: body && JSON.stringify(body),
          });
          return { code: response.status, record: (await response.json()).data };
        };
        const sample = { subject: "test" };
        assert.equal((await request(["crmFeedback:create"], "POST", "", sample)).code, 403);
        const parent = await request(["customerNote:create"], "POST", "", sample);
        assert.equal(parent.code, 201);
        const id = parent.record.customerNoteId;
        assert.ok(id);
        assert.equal((await request(["crmFeedback:read"], "GET", "/" + id)).code, 403);
        assert.equal((await request(["customerNote:read"], "GET", "/" + id)).record.customerNoteId, id);
        const payload = { ...sample, customerNote: id };
        assert.equal(
          (await request(["customerNote:read", "equipment:create"], "POST", "/devices", payload)).code,
          403,
        );
        const child = await request(["customerNote:read", "device:create"], "POST", "/devices", payload);
        assert.equal(child.code, 201);
        assert.ok(child.record.deviceId);
        assert.equal(child.record.customerNote, id);
        assert.equal(
          (await request(["device:read", "customerNote:read"], "GET", "/devices/" + child.record.deviceId))
            .record.customerNote,
          id,
        );
      },
    );
  }

test("name override collision with a saved entity never inherits the same grants", async () => {
  const { design, parent } = await draft();
  const { checkModule, readDesign, plan, moduleSpec } = await import("../gui/web/design.mjs");
  const saved = {
    ...parent,
    generatedId: "customerNoteId",
    behavior: { basePath: "replies", permissions: { read: "customerNote:read" } },
  };
  delete saved.singular;
  delete saved.plural;
  design.modules = [saved];
  assert.throws(() => checkModule(design, moduleSpec("customerNote")), /singular|customerNote/);
  const imported = readDesign(JSON.stringify(design));
  assert.equal(imported.modules[0].generatedId, undefined);
  assert.equal(imported.modules[0].singular, "customerNote");
  assert.equal(plan(imported).modules[0].singular, "customerNote");
  assert.equal(saved.generatedId, "customerNoteId");
});

test("named child and parent retain exact permissions in a service contract and reject stale mappings", async (t) => {
  t.mock.method(require("node:os"), "availableParallelism", () => 1);
  const { field, moduleSpec, plan } = await import("../gui/web/design.mjs");
  const { checkedProject, destination } = await import("../gui/web/project-links.mjs");
  const { architectureFor, ownersOf, validateArchitecture } = await import("../gui/web/project-model.mjs");
  const example = require("./fixtures/service-links.json").integrations[0];
  for (const runtime of ["go", "node"]) {
    const { design, parent, child } = await draft(runtime);
    design.name = "orders";
    parent.service = child.service = "invoicing";
    design.modules.unshift({
      ...moduleSpec("order"),
      fields: [field("code", "string", true), field("parentKey", "string", true)],
    });
    const ctx = { services: ownersOf(design), modules: design.modules, a: architectureFor(design) };
    const link = {
      ...example,
      protocol: "rest",
      topic: "",
      targetModule: child.name,
      ...destination(child, ctx),
      mappings: [
        { from: "code", to: "subject", type: "string", transform: "copy", required: true },
        { from: "parentKey", to: "customerNote", type: "string", transform: "copy", required: true },
      ],
    };
    const approved = checkedProject(ctx, link);
    assert.equal(link.permission, "device:create");
    assert.equal(link.path, "/api/v1/replies/devices");
    design.architecture = approved;
    assert.doesNotThrow(() => plan(design));
    if (process.env.KP_OPERATIONS_LIVE === "1") {
      const archive = await require("../gui/generate")(plan(design), new AbortController().signal);
      const files = require("fflate").unzipSync(archive);
      const expected =
        runtime === "go"
          ? "internal/modules/crmFeedback/equipment/device.spec.json"
          : "src/modules/crmFeedback/equipment/device.spec.js";
      assert.ok(files["orders/services/invoicing/" + expected]);
      for (const owner of ["orders", "invoicing"]) {
        const file = files["orders/services/" + owner + "/integrations/contracts.json"];
        const [receipt] = JSON.parse(Buffer.from(file).toString()).integrations;
        assert.equal(receipt.permission, "device:create");
        assert.equal(receipt.path, "/api/v1/replies/devices");
        assert.deepEqual(
          receipt.mappings.map((m) => m.to),
          ["subject", "customerNote"],
        );
      }
      const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-named-links-"));
      t.after(() => fs.rmSync(root, { recursive: true, force: true }));
      for (const [rel, data] of Object.entries(files)) {
        assert.ok(rel.startsWith("orders/") && !rel.includes("..") && !rel.includes("\\"));
        const file = path.join(root, rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, data);
      }
      const app = require("../gui/service-workspace")(path.join(root, "orders"));
      const { revision } = app.read();
      const reopened = app.graph({ revision });
      assert.equal(reopened.drift, false);
      assert.equal(reopened.modules.find((m) => m.name === parent.name).generatedId, "customerNoteId");
      const proposal = structuredClone(reopened.architecture);
      proposal.project.description = "Reviewed named entities";
      const review = () =>
        app.review(revision, { operation: "architecture", architecture: proposal }, "workspace");
      assert.deepEqual((await review()).files, [{ path: "project.kimepop.json", action: "Update" }]);
      proposal.integrations[0].version++;
      proposal.integrations[0].mappings[1].to = "crmFeedback";
      await assert.rejects(review, /ownership|project record/);
    }
    for (const change of [
      (l) => (l.permission = "equipment:create"),
      (l) => (l.path = "/api/v1/replies/equipment-entries"),
      (l) => (l.mappings[1].to = "crmFeedback"),
    ]) {
      const invalid = structuredClone(approved);
      change(invalid.integrations[0]);
      assert.throws(() => validateArchitecture(invalid, ctx.services, ctx.modules));
    }
  }
});

test("an external Node object ID cannot target a newly declared singular alias, including nested fields", async () => {
  const { design, parent } = await draft("node");
  const { field, moduleSpec, checkPlacement, plan } = await import("../gui/web/design.mjs");
  const other = moduleSpec("observer");
  other.fields = [
    { ...field("detail", "object"), properties: [{ ...field("external", "objectId"), arg: "CustomerNote" }] },
  ];
  design.modules = [other];
  assert.throws(() => checkPlacement(design, null, parent), /external model/);
  design.modules.push(parent);
  assert.throws(() => plan(design), /external model/);
  other.fields[0].properties[0].arg = "ExternalNote";
  assert.doesNotThrow(() => plan(design));
});
