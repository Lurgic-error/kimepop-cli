const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomBytes, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

function service(t, runtime, db, priorGo) {
  const go = runtime === "go",
    name = "directory";
  const engine = db ? db.driver || "postgres" : "sqlite";
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "kp-self-ref-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const root = path.join(cwd, name);
  const cli = go ? [process.env.KIMEPOP_GUI_TEST_GO] : [process.execPath, require.resolve("../bin/cli")];
  const env = require("../scripts/verify-gui.cjs").testEnvironment(process.env, cwd);
  Object.assign(env, {
    DATABASE_URL: db ? db.uri("kp_workflow") : path.join(cwd, "self.db"),
    DB_DRIVER: engine,
    AUTH_MODE: "jwt",
    JWT_SECRET: randomBytes(48).toString("hex"),
    NODE_ENV: "test",
    APP_ENV: "development",
    LOG_LEVEL: "silent",
    ...db?.settings,
  });
  const run = (dir, ...args) => {
    const binary = go && priorGo && args[0] !== "migrate" ? priorGo : cli[0];
    return execFileSync(binary, [...cli.slice(1), ...args], { cwd: dir, env, stdio: "pipe" });
  };
  run(cwd, go ? "new" : "create-project", name, "--db", engine);
  return {
    go,
    root,
    env,
    cwd,
    run: (...args) => run(root, ...args),
    source: require("../gui/project")(root, cli),
  };
}

// Each selected live case owns its database. No caller-supplied connection
// string is accepted, including for the pre-upgrade project fixture.
const relationshipEngine = process.env.KP_PRIVATE_RELATIONS_DB || "sqlite";
if (process.env.KP_OPERATIONS_LIVE === "1")
  assert.ok(["sqlite", "postgres", "mysql", "mongodb"].includes(relationshipEngine));

async function relationshipService(t, runtime, priorGo) {
  const engine = relationshipEngine;
  const db =
    engine === "sqlite"
      ? null
      : engine === "postgres"
        ? await require("./fixtures/private-postgres.cjs")(t)
        : await require("./fixtures/workflow-database.cjs")(t, engine, runtime);
  if (engine === "postgres") {
    t.diagnostic(db.version);
    await db.sql("CREATE DATABASE kp_workflow");
  }
  const svc = service(t, runtime, db, priorGo);
  assert.equal(svc.env.DB_DRIVER, engine);
  if (db) {
    svc.audit = async (id) =>
      engine === "postgres"
        ? (
            await db.sql(
              svc.go
                ? "SELECT event->>'eventName' AS action FROM kp_audit WHERE id=$1 ORDER BY action"
                : "SELECT payload::jsonb->>'action' AS action FROM kp_documents WHERE payload::jsonb->>'entityId'=$1 ORDER BY action",
              [id],
              "kp_workflow",
            )
          ).map((row) => row.action)
        : db.audit(id);
  }
  return svc;
}

test("self references resolve only in their own module and never conceal cross-service or multi-module cycles", async () => {
  const { starter, field, checkDraftField, plan, commands, readDesign, projectModel, relatedModules } =
    await import("../gui/web/design.mjs");
  for (const runtime of ["go", "node"]) {
    const d = starter();
    d.runtime = runtime;
    d.database = d.nodeDatabase = "sqlite";
    const [product, category] = d.modules;
    assert.equal(relatedModules(d, category).at(-1), category);
    const f = { ...field("parentCategoryId", "ref"), arg: "category" };
    checkDraftField(d, category, [...category.fields, f], f);
    category.fields.push(f);
    const sibling = field("codeName");
    checkDraftField(d, category, [...category.fields, sibling], sibling);
    d.architecture = projectModel.architectureFor(d);
    const source = commands(plan(readDesign(JSON.stringify(d)))).find((cmd) => cmd[1] === "category");
    assert.ok(source.some((x) => x.includes("parentCategoryId:ref(category)")));
    category.fields.push({ ...field("productId", "ref"), arg: "product" });
    product.fields.push({ ...field("categoryId", "ref"), arg: "category" });
    d.architecture = projectModel.architectureFor(d);
    assert.throws(() => plan(d), /circular/i);
    product.service = "catalog";
    d.architecture = projectModel.architectureFor(d);
    assert.throws(() => plan(d), /service boundaries/i);
  }
});

test("a new Node module cannot evade internal reference checks using objectId", (t) => {
  const { root, run } = service(t, "node");
  assert.throws(() => run("add-module", "category", "--fields", "parent:objectId(category)"), /use ref/i);
  assert.equal(fs.existsSync(path.join(root, "src/modules/category/category.spec.js")), false);
});

test("bounded hierarchy only accepts an optional local scalar parent with lookup and restricted deletion", async () => {
  const { starter, field, checkDraftField, plan, commands, projectModel } = await import(
    "../gui/web/design.mjs"
  );
  for (const runtime of ["go", "node"]) {
    const d = starter();
    d.runtime = runtime;
    d.database = d.nodeDatabase = "sqlite";
    const category = d.modules[1];
    const self = { ...field("parentCategoryId", "ref"), arg: "category", options: { hierarchyDepth: 2 } };
    function check(change) {
      const f = { ...self, ...change };
      checkDraftField(d, category, [...category.fields, f], f);
    }
    check({});
    for (const depth of [0, 1, 64]) check({ options: { hierarchyDepth: depth } });
    for (const depth of [-1, 1.5, 65, "2", true, null])
      assert.throws(() => check({ options: { hierarchyDepth: depth } }), /depth/i);
    for (const change of [
      { array: true },
      { required: true },
      { arg: "product" },
      { options: { onDelete: "allow", hierarchyDepth: 2 } },
    ])
      assert.throws(() => check(change), /hierarch|parent/i);
    category.fields.push(self);
    d.architecture = projectModel.architectureFor(d);
    assert.ok(
      commands(plan(d))
        .find((c) => c[1] === "category")
        .some((x) => x.includes('"hierarchyDepth":2')),
    );
    category.behavior = { actions: ["create", "update"] };
    assert.throws(() => plan(d), /find|lookup/i);
  }
});

test("Node manual specifications reject hierarchy bypasses and preserve zero as an ordinary reference", () => {
  const { normalizeSpec } = require("../utils/spec");
  const compile = (changes, options = {}) =>
    normalizeSpec(
      {
        name: "category",
        fields: { parent: { type: "ref", to: "category", hierarchyDepth: 2, ...changes } },
        ...options,
      },
      { modulePath: "category" },
    );
  assert.equal(compile({}).fields[0].hierarchyDepth, 2);
  assert.deepEqual(compile({ hierarchyDepth: 0 }).fields, compile({ hierarchyDepth: undefined }).fields);
  for (const change of [
    { hierarchyDepth: -1 },
    { hierarchyDepth: "2" },
    { hierarchyDepth: 65 },
    { hierarchyDepth: 0.5 },
    { hierarchyDepth: null },
    { array: true },
    { required: true },
    { check: false },
    { inputOnly: true },
    { to: "person" },
    { onDelete: "allow" },
  ])
    assert.throws(() => compile(change), /hierarch|depth|ref/i);
  assert.throws(() => compile({}, { actions: ["create"] }), /find|lookup/i);
});

test("Node generated lookup tests distinguish bounded parent checks from modules with no refs", () => {
  const { normalizeSpec } = require("../utils/spec");
  const { generateReferences } = require("../generators/references");
  const { generateReferencesTest } = require("../generators/tests");
  const spec = normalizeSpec(
    {
      name: "category",
      fields: { parent: { type: "ref", to: "category", hierarchyDepth: 2 } },
    },
    { modulePath: "category" },
  );
  assert.match(generateReferences(spec), /audited write transaction/i);
  const checks = generateReferencesTest(spec);
  assert.match(checks, /parent.*transaction/i);
  assert.doesNotMatch(checks, /declares no reference fields/);
});

async function start(t, svc) {
  const { go, run, source, root, env, cwd } = svc;
  if (go) {
    if (["sqlite", "postgres"].includes(env.DB_DRIVER)) run("migrate", "create", "initial");
    run("migrate", "apply");
  } else execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, env, stdio: "pipe" });
  const stateDir = path.join(cwd, "runtime");
  fs.mkdirSync(stateDir);
  const server = require("../gui/operation-runtime").runtime(
    { root, stateDir, env: () => env },
    () => {},
    () => {},
  );
  t.after(() => server.stop());
  await server.start(source.read().design, "test", new AbortController().signal, []);
  return async function request(
    method,
    suffix,
    payload,
    permissions = ["category:*"],
    userId = "operator",
    resource = "categories",
  ) {
    const auth = require("jsonwebtoken").sign({ userId, permissions }, env.JWT_SECRET, { expiresIn: "2m" });
    const response = await fetch(server.origin() + "/api/v1/" + resource + suffix, {
      method,
      redirect: "error",
      headers: { authorization: "Bearer " + auth, "content-type": "application/json" },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    const body = response.status === 204 ? {} : await response.json();
    return {
      status: response.status,
      record: body.data,
      error: response.status >= 400 ? JSON.stringify(body) : "",
    };
  };
}

function tree({ run }) {
  run(
    "add-module",
    "category",
    "--fields",
    "title:string!,parentCategoryId:ref(category)",
    "--field-options",
    JSON.stringify({ parentCategoryId: { hierarchyDepth: 2, onArchive: "restrict" } }),
  );
}

for (const runtime of process.env.KIMEPOP_GUI_TEST_GO ? ["go", "node"] : ["node"]) {
  test(
    runtime +
      " CLI creates same-module references, preserves authored lookup policies and rejects unrelated targets",
    async (t) => {
      const { go, run, source, root } = service(t, runtime);
      assert.throws(() => run("add-module", "wrong", "--fields", "itemId:ref(absent)"));
      assert.equal(
        fs.existsSync(
          path.join(root, go ? "internal/modules/wrong/wrong.spec.json" : "src/modules/wrong/wrong.spec.js"),
        ),
        false,
      );
      run("add-module", "category", "--fields", "title:string!,parentCategoryId:ref(category)");
      run(
        "add-sub-module",
        "category",
        "label",
        "--fields",
        "caption:string!,parentLabelId:ref(category/label)",
      );
      run("generate");
      const policy = path.join(
        root,
        go ? "internal/modules/category/hooks.go" : "src/modules/category/policies/category.policy.js",
      );
      fs.appendFileSync(policy, "\n// Keep the reviewer's local lookup policy.\n");
      const before = fs.readFileSync(policy);
      const { revision, design } = source.read();
      const category = design.modules.find((m) => m.name === "category");
      assert.equal(category.fields.find((f) => f.name === "parentCategoryId").arg, "category");
      assert.equal(
        design.modules.find((m) => m.name === "category/label").fields.find((f) => f.name === "parentLabelId")
          .arg,
        "category/label",
      );
      category.fields.push({ name: "rank", type: "integer", arg: "", required: false, array: false });
      const review = await source.review(revision, design);
      assert.ok(review.files.some((f) => f.path.includes("category.spec.")));
      assert.equal(source.read().revision, revision);
      const saved = source.apply(review.id);
      run("generate");
      assert.equal(source.read().revision, saved.revision);
      assert.deepEqual(fs.readFileSync(policy), before);
      assert.equal((await source.review(saved.revision, saved.design)).files.length, 0);
    },
  );
  test(
    runtime + " CLI and source review preserve hierarchy depth, prior hooks and block unsafe stale runtimes",
    async (t) => {
      const svc = service(t, runtime),
        { go, source, run, root } = svc;
      for (const depth of [-1, 65, 1.5]) {
        assert.throws(() =>
          run(
            "add-module",
            "category",
            "--fields",
            "parentCategoryId:ref(category)",
            "--field-options",
            JSON.stringify({ parentCategoryId: { hierarchyDepth: depth } }),
          ),
        );
        assert.equal(
          fs.existsSync(
            path.join(
              root,
              go ? "internal/modules/category/category.spec.json" : "src/modules/category/category.spec.js",
            ),
          ),
          false,
        );
      }
      run(
        "add-module",
        "topic",
        "--fields",
        "topicParent:ref(topic)",
        "--field-options",
        JSON.stringify({ topicParent: { hierarchyDepth: 0 } }),
      );
      tree(svc);
      run("generate");
      const hooks = path.join(
        root,
        go ? "internal/modules/category/hooks.go" : "src/modules/category/policies/category.policy.js",
      );
      fs.appendFileSync(hooks, "\n// Application-owned scope check.\n");
      const before = fs.readFileSync(hooks);
      const { design, revision } = source.read();
      const field = (d) =>
        d.modules.find((m) => m.name === "category").fields.find((f) => f.name === "parentCategoryId");
      assert.equal(field(design).options.hierarchyDepth, 2);
      assert.equal(
        design.modules.find((m) => m.name === "topic").fields.find((f) => f.name === "topicParent").options
          ?.hierarchyDepth,
        undefined,
      );
      field(design).options.hierarchyDepth = 3;
      const review = await source.review(revision, design);
      assert.ok(review.files.some((f) => f.path.includes("category.spec.")));
      assert.equal(source.read().revision, revision);
      const saved = source.apply(review.id);
      run("generate");
      assert.equal(source.read().revision, saved.revision);
      assert.equal(field(source.read().design).options.hierarchyDepth, 3);
      assert.deepEqual(fs.readFileSync(hooks), before);
      const replace = (rel, pattern, next) => {
        const file = path.join(root, rel);
        const original = fs.readFileSync(file, "utf8");
        const text = original.replace(pattern, next);
        assert.notEqual(text, original);
        fs.writeFileSync(file, text);
        return () => fs.writeFileSync(file, original);
      };
      const execute = (cmd, ...args) => execFileSync(cmd, args, { cwd: root, env: svc.env, stdio: "pipe" });
      if (go) {
        const schema = replace("internal/schema/schema.go", /HierarchyDepth/g, "LegacyDepth");
        const application = replace("internal/application/hierarchy.go", /HierarchyDepth/g, "LegacyDepth");
        const compile = (name) => execute("go", "test", "-run", "^$", "./internal/modules/" + name);
        compile("topic");
        assert.throws(
          () => compile("category"),
          (e) => String(e.stderr).includes("HierarchyDepth"),
        );
        await assert.rejects(() => {
          const stale = source.read();
          return source.review(stale.revision, stale.design);
        }, /upgrade.*hierarch|hierarch.*upgrade/i);
        schema();
        application();
        compile("category");
      } else {
        const current = replace(
          "src/core/builders/buildMakeRepository.js",
          "module.exports.supportsHierarchy = true",
          "module.exports.supportsHierarchy = false",
        );
        const load = (name) =>
          execute(process.execPath, "-e", 'require("./src/modules/' + name + "/models/" + name + 'Model")');
        load("topic");
        assert.throws(
          () => load("category"),
          (e) => String(e.stderr).includes("kimepop upgrade"),
        );
        const stale = source.read();
        await assert.rejects(
          () => source.review(stale.revision, stale.design),
          /upgrade.*hierarch|hierarch.*upgrade/i,
        );
        current();
        load("category");
      }
      const support = path.join(root, go ? "internal/application/hierarchy.go" : "src/core/db/hierarchy.js");
      fs.renameSync(support, path.join(svc.cwd, "stale"));
      const stale = source.read();
      await assert.rejects(
        () => source.review(stale.revision, stale.design),
        /upgrade.*hierarch|hierarch.*upgrade/i,
      );
      assert.equal(source.read().revision, stale.revision);
      assert.deepEqual(fs.readFileSync(hooks), before);
      const upgrade = await source.review(stale.revision, stale.design, "upgrade");
      assert.ok(upgrade.files.some((f) => f.path === path.relative(root, support)));
      assert.equal(source.read().revision, stale.revision);
      const upgraded = source.apply(upgrade.id);
      assert.equal(field(upgraded.design).options.hierarchyDepth, 3);
      assert.ok(fs.existsSync(support));
      assert.deepEqual(fs.readFileSync(hooks), before);
      const after = source.read();
      assert.equal((await source.review(after.revision, after.design)).files.length, 0);
      const explicit = path.join(
        root,
        go ? "internal/modules/topic/topic.spec.json" : "src/modules/topic/topic.spec.js",
      );
      const text = fs.readFileSync(explicit, "utf8");
      fs.writeFileSync(explicit, text.replace(/"topicParent"\s*:\s*\{/, '$&"hierarchyDepth":0,'));
      const zero = source.read(),
        topic = (d) => d.modules.find((m) => m.name === "topic").fields.find((f) => f.name === "topicParent");
      assert.equal(topic(zero.design).options?.hierarchyDepth, undefined);
      topic(zero.design).options = { hierarchyDepth: 2 };
      const enable = await source.review(zero.revision, zero.design);
      const active = source.apply(enable.id);
      assert.equal(topic(active.design).options.hierarchyDepth, 2);
      delete topic(active.design).options;
      const disable = await source.review(active.revision, active.design);
      const ordinary = source.apply(disable.id);
      assert.equal(topic(ordinary.design).options?.hierarchyDepth, undefined);
      assert.deepEqual(fs.readFileSync(hooks), before);
    },
  );
  if (process.env.KP_OPERATIONS_LIVE !== "1") continue;
  test(
    runtime + " SQLite enforces same-module parent existence, access and deletion restrictions",
    { timeout: 180000 },
    async (t) => {
      const svc = service(t, runtime);
      svc.run("add-module", "category", "--fields", "title:string!,parentCategoryId:ref(category)");
      const request = await start(t, svc);
      const rootRow = await request("POST", "", { title: "Main" });
      assert.equal(rootRow.status, 201);
      const id = rootRow.record.categoryId;
      assert.ok(id);
      const missing = await request("POST", "", { title: "Unknown", parentCategoryId: randomUUID() });
      assert.ok(
        [400, 404, 409, 422].includes(missing.status),
        "Dangling reference response " + missing.status,
      );
      const denied = await request("POST", "", { title: "Denied", parentCategoryId: id }, []);
      assert.equal(denied.status, 403);
      const child = await request("POST", "", { title: "Child", parentCategoryId: id });
      assert.equal(child.status, 201);
      const detail = await request("GET", "/" + child.record.categoryId);
      assert.equal(detail.record.parentCategoryId, id);
      const blocked = await request("DELETE", "/" + id, { reason: "fixture" });
      assert.ok(
        [409, 422].includes(blocked.status),
        "In-use parent deletion response " + blocked.status,
      );
      assert.equal((await request("GET", "/" + id)).status, 200);
    },
  );
  test(
    runtime +
      " " +
      relationshipEngine +
      " bounds hierarchy moves, prevents concurrent cycles, denies unseen ancestors and enforces unique and multi-target relationships",
    { timeout: 240000 },
    async (t) => {
      const svc = await relationshipService(t, runtime);
      tree(svc);
      svc.run("add-module", "group", "--fields", "title:string!");
      svc.run(
        "add-module",
        "profile",
        "--fields",
        "title:string!,holder:ref(category)!,links:ref(category)[],subject:polymorphicRef(category,group)",
        "--field-options",
        JSON.stringify({ holder: { unique: true } }),
      );
      const file = path.join(
        svc.root,
        svc.go ? "internal/modules/category/hooks.go" : "src/modules/category/policies/category.policy.js",
      );
      const old = fs.readFileSync(file, "utf8");
      const authored = old.replace(
        "return true",
        svc.go
          ? 'return actor["userId"] != "limited" || record["title"] != "Restricted"'
          : 'return actor?.userId !== "limited" || category?.title !== "Restricted"',
      );
      assert.notEqual(authored, old);
      fs.writeFileSync(file, authored);
      svc.run("generate");
      assert.equal(fs.readFileSync(file, "utf8"), authored);
      if (process.env.KP_RELATIONSHIP_GENERATED_TESTS === "1") {
        const cmd = svc.go ? "go" : process.execPath;
        const args = svc.go
          ? ["test", "./internal/modules/..."]
          : [require.resolve("jest/bin/jest"), "--runInBand", "--silent", "src/modules"];
        execFileSync(cmd, args, { cwd: svc.root, env: svc.env, stdio: "pipe", timeout: 120000 });
        t.diagnostic("Generated " + runtime + " module tests passed after regeneration.");
      }
      const request = await start(t, svc);
      async function create(title) {
        const r = await request("POST", "", { title });
        assert.equal(r.status, 201);
        assert.ok(r.record.categoryId);
        return r.record.categoryId;
      }
      const a = await create("Restricted"),
        b = await create("B"),
        c = await create("C"),
        d = await create("D");
      const link = (id, parentCategoryId, version = 1, permissions, actor) =>
        request("PATCH", "/" + id, { version, parentCategoryId }, permissions, actor);
      assert.equal((await link(b, a)).status, 200);
      const lowRead = await link(c, b, 1, ["category:update"]);
      assert.equal(lowRead.status, 403);
      for (const parent of [a, b, randomUUID()]) {
        const denied = await link(c, parent, 1, ["category:*"], "limited");
        assert.equal(denied.status, 403);
        assert.ok(
          !denied.error.includes(a) &&
            !denied.error.includes(b) &&
            !denied.error.includes(parent) &&
            !denied.error.includes("Restricted"),
        );
      }
      assert.equal((await link(c, b)).status, 200);
      for (const [id, parent] of [
        [a, a],
        [a, c],
        [d, c],
        [a, d],
      ]) {
        const fail = await link(id, parent);
        assert.ok([400, 409, 422].includes(fail.status), "Unexpected hierarchy result " + fail.status);
      }
      for (const op of ["archive", "delete"]) {
        const blocked =
          op === "archive"
            ? await request("PATCH", "/" + a + "/archive", { reason: "fixture" })
            : await request("DELETE", "/" + a, { reason: "fixture" });
        assert.ok([409, 422].includes(blocked.status), "Unexpected " + op + " result " + blocked.status);
      }
      assert.ok(!(await request("GET", "/" + a)).record.parentCategoryId);
      assert.equal((await link(b, null, 2)).status, 200);
      assert.equal((await link(d, c)).status, 200);
      const x = await create("X"),
        y = await create("Y");
      const pair = await Promise.all([link(x, y), link(y, x)]);
      assert.equal(pair.filter((r) => r.status === 200).length, 1);
      assert.ok(pair.some((r) => [400, 409, 422].includes(r.status)));
      const records = await Promise.all([x, y].map((id) => request("GET", "/" + id)));
      assert.equal(records.filter((r) => r.record?.parentCategoryId).length, 1);
      const claims = ["profile:*", "category:read", "group:*"];
      const subject = { module: "category", id: a };
      const profile = (payload, user, grants = claims) =>
        request("POST", "", payload, grants, user, "profiles");
      const payload = { title: "One", holder: b, subject, links: [c, d] };
      for (const hidden of [
        await profile(payload, "limited"),
        await profile(payload, "operator", ["profile:*"]),
      ]) {
        assert.equal(hidden.status, 403);
        assert.ok(!hidden.error.includes(a) && !hidden.error.includes("Restricted"));
      }
      const duplicate = await Promise.all([profile(payload), profile({ ...payload, title: "Two" })]);
      assert.deepEqual(duplicate.map((r) => r.status).sort(), [201, 409]);
      const retained = duplicate.find((r) => r.status === 201).record;
      const persisted = await request("GET", "/" + retained.profileId, null, claims, "operator", "profiles");
      assert.equal(persisted.status, 200);
      assert.equal(persisted.record.holder, b);
      assert.deepEqual(persisted.record.links, [c, d]);
      assert.deepEqual(persisted.record.subject, subject);
      const group = await request("POST", "", { title: "Team" }, claims, "operator", "groups");
      assert.equal(group.status, 201);
      const alternate = { module: "group", id: group.record.groupId };
      const second = await profile({ ...payload, holder: x, subject: alternate });
      assert.equal(second.status, 201);
      assert.deepEqual(second.record.subject, alternate);
      assert.deepEqual(second.record.links, [c, d]);
      const dangling = await profile({ ...payload, holder: y, links: [c, randomUUID()] });
      assert.ok([400, 403, 404, 409, 422].includes(dangling.status));
      const absent = await profile({ ...payload, holder: y, subject: { module: "group", id: randomUUID() } });
      assert.equal(absent.status, 403);
      const deniedArray = await request("DELETE", "/" + d, { reason: "fixture" });
      assert.ok([409, 422].includes(deniedArray.status));
      if (svc.audit) {
        const events = [...(await svc.audit(x)), ...(await svc.audit(y))].sort();
        assert.deepEqual(events, ["CATEGORY_CREATED", "CATEGORY_CREATED", "CATEGORY_UPDATED"]);
        assert.deepEqual(await svc.audit(retained.profileId), ["PROFILE_CREATED"]);
      }
    },
  );
}

test("node stale polymorphic core needs a reviewed upgrade and preserves authored access checks", async (t) => {
  const svc = service(t, "node", { driver: "mongodb", uri: () => "" });
  const { root, source, run } = svc;
  for (const name of ["category", "group"]) run("add-module", name, "--fields", "title:string!");
  const definition = ["add-module", "profile", "--fields", "title:string!,subject:polymorphicRef(category,group)"];
  const core = path.join(root, "src/core/db/fieldPersistence.js");
  const hooks = path.join(root, "src/modules/category/policies/category.policy.js");
  fs.appendFileSync(hooks, "\n// Local record visibility policy.\n");
  const authored = fs.readFileSync(hooks);
  const current = fs.readFileSync(core);
  const legacy = process.env.KP_POLY_PREVIOUS_CORE
    ? fs.readFileSync(process.env.KP_POLY_PREVIOUS_CORE)
    : Buffer.from(current.toString().replaceAll("supportsPolymorphicTransactions", "previousPolymorphicChecks"));
  const needsUpgrade = (e) => /kimepop upgrade/.test(String(e.stderr));
  fs.writeFileSync(core, legacy);
  const original = source.read().revision;
  assert.throws(() => run(...definition), needsUpgrade, "Refuse a new link on an old runtime");
  assert.equal(source.read().revision, original);
  assert.ok(!fs.existsSync(path.join(root, "src/modules/profile")));
  fs.writeFileSync(core, current);
  run(...definition);
  const generated = path.join(root, "src/modules/profile/_generated/schema.js");
  const schema = fs.readFileSync(generated);
  fs.writeFileSync(core, legacy);
  const stale = source.read();
  for (const args of [["generate"], ["generate", "category"], ["add-module", "batch", "--fields", "label:string!"]]) {
    assert.throws(() => run(...args), needsUpgrade);
    assert.equal(source.read().revision, stale.revision);
    assert.deepEqual(fs.readFileSync(generated), schema);
  }
  assert.throws(
    () => execFileSync(process.execPath, ["-e", "require('./src/modules/profile/_generated/schema')"], {
      cwd: root, env: svc.env, stdio: "pipe",
    }),
    needsUpgrade,
  );
  const changed = structuredClone(stale.design);
  changed.modules.find((m) => m.name === "profile").fields[0].required = false;
  await assert.rejects(() => source.review(stale.revision, changed), /Upgrade framework in Project tools.*polymorphic/);
  const preview = await source.review(stale.revision, stale.design, "upgrade");
  assert.ok(preview.files.some((f) => f.path === path.relative(root, core)));
  assert.equal(source.read().revision, stale.revision);
  source.apply(preview.id);
  run("generate");
  assert.deepEqual(fs.readFileSync(hooks), authored);
  assert.deepEqual(fs.readFileSync(generated), schema);
  assert.deepEqual(fs.readFileSync(core), current);
});

test(
  "node " + relationshipEngine + " serializes polymorphic attachment with target removal",
  { skip: process.env.KP_OPERATIONS_LIVE !== "1", timeout: 300000 },
  async (t) => {
    const svc = await relationshipService(t, "node");
    for (const name of ["category", "group"]) svc.run("add-module", name, "--fields", "title:string!");
    svc.run("add-module", "profile", "--fields", "title:string!,subject:polymorphicRef(category,group)");

    // Hold a real authorized target read immediately before it returns. This
    // allows an opposing request to finish unless the two writes serialize.
    const file = path.join(svc.root, "src/modules/category/use-cases/findCategory.js");
    const before = fs.readFileSync(file, "utf8");
    const authored = before.replace(
      "return record;",
      `if (actor?.userId === "delayed-reference") {
        const fs = require("node:fs");
        const end = Date.now() + 20000;
        fs.writeFileSync(".entered", "1");
        while (!fs.existsSync(".release")) {
          if (Date.now() > end) throw Error("fixture timed out");
          await new Promise(resolve => setTimeout(resolve, 20));
        }
      }
      return record;`,
    );
    assert.notEqual(before, authored);
    fs.writeFileSync(file, authored);
    if (process.env.KP_POLY_PREVIOUS_CORE) {
      const core = path.join(svc.root, "src/core/db/fieldPersistence.js");
      const current = fs.readFileSync(core);
      fs.copyFileSync(process.env.KP_POLY_PREVIOUS_CORE, core);
      const stale = svc.source.read();
      const preview = await svc.source.review(stale.revision, stale.design, "upgrade");
      assert.ok(preview.files.some((f) => f.path === path.relative(svc.root, core)));
      assert.equal(svc.source.read().revision, stale.revision);
      svc.source.apply(preview.id);
      assert.deepEqual(fs.readFileSync(core), current);
      t.diagnostic("Reviewed upgrade applied to the preceding runtime before service start.");
    }
    svc.run("generate");
    assert.equal(fs.readFileSync(file, "utf8"), authored);
    const request = await start(t, svc);
    const create = async (title) => {
      const result = await request("POST", "", { title });
      assert.equal(result.status, 201);
      return result.record.categoryId;
    };
    const attach = (id, user = "operator", grants = ["profile:*", "category:read"]) =>
      request("POST", "", { title: "Internal", subject: { module: "category", id } }, grants, user, "profiles");
    const inspect = (id) => request("GET", "/" + id);
    const linked = await create("Linked");
    const free = await create("Free");
    const denied = await attach(linked, "operator", ["profile:*"]);
    assert.equal(denied.status, 403);
    assert.ok(!denied.error.includes(linked));
    const ref = await attach(linked);
    assert.equal(ref.status, 201);
    for (const [verb, suffix, payload] of [
      ["DELETE", "/" + linked, { reason: "fixture" }],
      ["PATCH", "/" + linked + "/archive", { reason: "fixture" }],
      ["PATCH", "/bulk/archive", { ids: [linked, free], reason: "fixture" }],
      ["DELETE", "/bulk", { ids: [linked, free], reason: "fixture" }],
    ]) {
      const blocked = await request(verb, suffix, payload);
      assert.ok([409, 422].includes(blocked.status), "Dependent target response " + blocked.status);
      assert.ok(!blocked.error.includes(ref.record.profileId) && !blocked.error.includes("Internal"));
      for (const id of [linked, free]) assert.equal((await inspect(id)).record.version, 1);
    }
    const alt = await request("POST", "", { title: "Group" }, ["group:*"], "operator", "groups");
    assert.equal(alt.status, 201);
    const moved = await request(
      "PATCH",
      "/" + ref.record.profileId,
      { version: 1, subject: { module: "group", id: alt.record.groupId } },
      ["profile:*", "group:read"],
      "operator",
      "profiles",
    );
    assert.equal(moved.status, 200);
    assert.ok([200, 204].includes((await request("DELETE", "/" + linked, { reason: "fixture" })).status));
    assert.equal((await attach(linked)).status, 403);
    const blocked = await request(
      "DELETE",
      "/" + alt.record.groupId,
      { reason: "fixture" },
      ["group:*"],
      "operator",
      "groups",
    );
    assert.ok([409, 422].includes(blocked.status));
    t.diagnostic("Target read grant, single and bulk guards, reassignment and missing target checks passed.");

    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    for (const operation of ["delete", "archive"]) {
      const id = operation === "delete" ? free : await create("Another");
      const entered = path.join(svc.root, ".entered");
      const release = path.join(svc.root, ".release");
      fs.rmSync(entered, { force: true });
      fs.rmSync(release, { force: true });
      const pending = attach(id, "delayed-reference");
      const end = Date.now() + 15000;
      while (!fs.existsSync(entered) && Date.now() < end) await pause(25);
      assert.ok(fs.existsSync(entered), "Authorized target read entered");
      const removal = operation === "delete"
        ? request("DELETE", "/" + id, { reason: "fixture" })
        : request("PATCH", "/" + id + "/archive", { reason: "fixture" });
      try {
        await Promise.race([removal, pause(800)]);
      } finally {
        fs.writeFileSync(release, "1");
      }
      const [result, removed] = await Promise.all([pending, removal]);
      t.diagnostic("Concurrent attachment HTTP " + result.status + " and " + operation + " HTTP " + removed.status);
      assert.equal(result.status, 201);
      const profile = await request(
        "GET", "/" + result.record.profileId, null, ["profile:*", "category:read"], "operator", "profiles",
      );
      const target = await inspect(id);
      t.diagnostic("Independent source GET " + profile.status + " and target GET " + target.status);
      assert.equal(profile.status, 200);
      assert.deepEqual(profile.record?.subject, { module: "category", id });
      if (svc.audit) {
        const actions = await svc.audit(id);
        t.diagnostic("Target history entries " + actions.length);
        assert.deepEqual(await svc.audit(result.record.profileId), ["PROFILE_CREATED"]);
        assert.deepEqual(actions, ["CATEGORY_CREATED"]);
      }
      assert.equal(target.status, 200);
      assert.ok([409, 422].includes(removed.status), "A committed link must keep the target");
    }
  },
);

function restrictedReferences(svc) {
  const { root, run, go } = svc;
  run("add-module", "region", "--fields", "title:string!");
  run(
    "add-module",
    "department",
    "--fields",
    "title:string!,region:ref(region)!",
    "--statuses",
    "withheld,active",
  );
  run(
    "add-module",
    "assignment",
    "--fields",
    "title:string!,region:ref(region)!,department:ref(department)!",
  );
  function amend(name, patch) {
    const file = path.join(
      root,
      go
        ? "internal/modules/" + name + "/" + name + ".spec.json"
        : "src/modules/" + name + "/" + name + ".spec.js",
    );
    const text = fs.readFileSync(file, "utf8");
    const { prefix, json } = go
      ? { prefix: "", json: text }
      : require("../gui/source-inspector").staticNodeSpec(text);
    const fields = JSON.parse(json);
    patch(fields);
    fs.writeFileSync(file, prefix + JSON.stringify(fields, null, 2) + (go ? "\n" : ";\n"));
    return file;
  }
  const target = amend("department", (spec) => {
    spec.permissions = { ...spec.permissions, read: "directory:view" };
  });
  const source = amend("assignment", (spec) => {
    Object.assign(spec.fields.department, { status: ["active"], within: "region" });
  });
  const hook = path.join(
    root,
    go ? "internal/modules/department/hooks.go" : "src/modules/department/policies/department.policy.js",
  );
  const original = fs.readFileSync(hook, "utf8");
  const authored = original.replace(
    "return true",
    go
      ? 'return actor["userId"] != "limited" || record["title"] != "Restricted"'
      : 'return actor?.userId !== "limited" || department?.title !== "Restricted"',
  );
  assert.notEqual(original, authored);
  fs.writeFileSync(hook, authored);
  run("generate");
  return [hook, source, target].map((file) => [file, fs.readFileSync(file)]);
}

for (const runtime of process.env.KIMEPOP_GUI_TEST_GO ? ["go", "node"] : ["node"]) {
  if (process.env.KP_OPERATIONS_LIVE !== "1") continue;
  for (const revision of ["fresh", "upgrade"])
    test(
      runtime +
        " filters failed reference details through the target read grant and authored policy without denying allowed links (" +
        revision +
        ")" +
        (relationshipEngine === "sqlite" ? "" : " " + relationshipEngine),
      { timeout: 240000 },
      async (t) => {
        const upgrade = revision === "upgrade";
        const prior =
          upgrade &&
          (runtime === "go"
            ? process.env.KP_REFERENCE_PREVIOUS_GO
            : process.env.KP_REFERENCE_PREVIOUS_NODE_HELPER);
        const svc = await relationshipService(t, runtime, prior);
        const files = restrictedReferences(svc);
        if (upgrade) {
          const relative = svc.go
            ? "internal/application/references.go"
            : "src/modules/assignment/_generated/references.js";
          const support = path.join(svc.root, relative);
          // A local verification run may supply the genuine older CLI and
          // derived helper. The regular suite repairs a missing generated file.
          if (!prior) fs.renameSync(support, path.join(svc.cwd, "previous"));
          else if (!svc.go) fs.copyFileSync(prior, support);
          const gate = svc.go ? "func (a Service) referenceDetail(" : "async function mayExplain(";
          assert.ok(!fs.existsSync(support) || !fs.readFileSync(support, "utf8").includes(gate));
          const snapshot = svc.source.read();
          const review = await svc.source.review(snapshot.revision, snapshot.design, "upgrade");
          assert.ok(review.files.some((f) => f.path === relative));
          assert.equal(svc.source.read().revision, snapshot.revision);
          svc.source.apply(review.id);
          assert.ok(fs.readFileSync(support, "utf8").includes(gate));
          for (const [file, authored] of files) assert.deepEqual(fs.readFileSync(file), authored);
          const current = svc.source.read();
          assert.equal((await svc.source.review(current.revision, current.design)).files.length, 0);
        }
        const request = await start(t, svc);
        const setup = (resource, body) => request("POST", "", body, ["*"], "builder", resource);
        const region = async (title) => {
          const row = await setup("regions", { title });
          assert.equal(row.status, 201);
          return row.record.regionId;
        };
        const a = await region("North"),
          b = await region("South");
        const row = await setup("departments", { title: "Restricted", region: a });
        assert.equal(row.status, 201);
        const department = row.record.departmentId;
        assert.ok(a && b && department);
        assert.equal(row.record.status, "withheld");
        const sourceOnly = ["assignment:create", "assignment:update"];
        const wrong = [...sourceOnly, "department:read"];
        const allowed = [...sourceOnly, "directory:view"];
        const create = (region, permissions = sourceOnly, actor = "editor", ref = department) =>
          request("POST", "", { title: "Item", region, department: ref }, permissions, actor, "assignments");
        const lookup = (permissions, actor) =>
          request("GET", "/" + department, undefined, permissions, actor, "departments");
        assert.equal((await lookup(allowed, "editor")).status, 200);
        assert.ok([403, 404].includes((await lookup(allowed, "limited")).status));
        assert.ok([403, 404].includes((await lookup(wrong, "editor")).status));
        const privateFailure = (response) => {
          assert.equal(response.status, 422);
          assert.match(response.error, /department reference is unavailable/);
          for (const value of ["withheld", "Restricted", department, a, b])
            assert.ok(!response.error.includes(value));
        };
        privateFailure(await create(a));
        privateFailure(await create(a, wrong));
        privateFailure(await create(a, allowed, "limited"));
        privateFailure(await create(a, allowed, "editor", randomUUID()));
        assert.match((await create(a, allowed)).error, /must be active \(is withheld\)/);
        const activated = await request(
          "PATCH",
          "/" + department + "/status",
          { status: "active", reason: "authorised" },
          ["*"],
          "builder",
          "departments",
        );
        assert.equal(activated.status, 200);
        privateFailure(await create(b));
        privateFailure(await create(b, wrong));
        privateFailure(await create(b, allowed, "limited"));
        assert.ok((await create(b, allowed)).error.includes("belongs to region " + a));
        const bulk = await request(
          "POST",
          "/bulk",
          {
            items: [
              { title: "Valid", region: a, department },
              { title: "Unavailable", region: b, department },
            ],
          },
          sourceOnly,
          "editor",
          "assignments",
        );
        privateFailure(bulk);
        assert.match(bulk.error, /item 1/);
        const empty = await request("GET", "", undefined, ["assignment:read"], "editor", "assignments");
        assert.equal(empty.status, 200);
        assert.deepEqual(empty.record, []);
        const missing = await setup("departments", { title: "No region", region: randomUUID() });
        assert.match(missing.error, /does not exist/);
        const linked = await create(a);
        assert.equal(linked.status, 201);
        const id = "/" + linked.record.assignmentId;
        privateFailure(
          await request("PATCH", id, { version: 1, region: b }, sourceOnly, "editor", "assignments"),
        );
        const current = await request("GET", id, undefined, ["assignment:read"], "editor", "assignments");
        assert.equal(current.record.region, a);
        assert.equal(current.record.version, 1);
        if (svc.audit) assert.deepEqual(await svc.audit(linked.record.assignmentId), ["ASSIGNMENT_CREATED"]);
        const archived = await request(
          "PATCH",
          "/" + department + "/archive",
          { reason: "retired" },
          ["*"],
          "builder",
          "departments",
        );
        assert.equal(archived.status, 200);
        privateFailure(await create(a, allowed));
        for (const [file, authored] of files) assert.deepEqual(fs.readFileSync(file), authored);
      },
    );
}

test("advanced reference options require statuses and a matching scalar parent on the same owner", async () => {
  const {
    starter,
    field,
    projectModel,
    plan,
    commands,
    checkDraftField,
    readDesign,
    checkFieldChange,
    statusUse,
  } = await import("../gui/web/design.mjs");
  for (const runtime of ["go", "node"]) {
    const d = starter();
    d.runtime = runtime;
    d.database = d.nodeDatabase = "sqlite";
    const ref = (name, arg, options) => ({ ...field(name, "ref"), arg, ...(options ? { options } : {}) });
    const module = (name, fields = [], statuses = []) => ({
      name,
      domain: "",
      statuses,
      fields: [field("title"), ...fields],
    });
    const department = ref("department", "department", { status: ["active", "review"], within: "region" });
    const assignment = module("assignment", [ref("region", "region"), department]);
    const target = module("department", [ref("region", "region")], ["draft", "active", "review"]);
    d.modules = [assignment, target, module("region")];
    d.architecture = projectModel.architectureFor(d);
    const check = (changes) => {
      const candidate = { ...department, ...changes };
      checkDraftField(d, assignment, [assignment.fields[0], assignment.fields[1], candidate], candidate);
    };
    check({});
    check({ array: true });
    const cmd = commands(plan(readDesign(JSON.stringify(d)))).find((c) => c[1] === "assignment");
    assert.deepEqual(JSON.parse(cmd[cmd.indexOf("--field-options") + 1]).department, department.options);
    for (const owner of [assignment, target]) {
      const partner = owner.fields[1];
      assert.throws(() => checkFieldChange(owner, partner, null, d), /assignment\.department/);
      assert.throws(
        () => checkFieldChange(owner, partner, { ...partner, name: "other" }, d),
        /assignment\.department/,
      );
      checkFieldChange(owner, partner, { ...partner, required: true }, d);
    }
    assert.equal(statusUse(d, target, "active"), "assignment.department");
    assert.equal(statusUse(d, target, "draft"), undefined);
    assert.equal(statusUse(d, { ...target, service: "elsewhere" }, "active"), undefined);
    for (const status of ["active", [], ["active", "active"], [3], ["closed"], ["\n"]])
      assert.throws(() => check({ options: { status } }), /status/i);
    for (const within of ["", "department", "missing", "title", ["region"]])
      assert.throws(() => check({ options: { within } }), /shared|same|match|partner/i);
    assert.throws(
      () => check({ arg: "assignment", options: { status: ["active"], hierarchyDepth: 3 } }),
      /hierarchy/i,
    );
    for (const change of [
      { array: true },
      { arg: "assignment" },
      { type: "string", arg: "" },
      { name: "changed" },
    ]) {
      const original = target.fields[1];
      target.fields[1] = { ...original, ...change };
      assert.throws(() => check({}), /shared|same|match|partner/i);
      target.fields[1] = original;
    }
    target.statuses = ["draft", "active"];
    assert.throws(() => plan(d), /review/i);
    target.statuses.push("review");
    target.service = "elsewhere";
    assert.throws(() => check({}), /service|owner/i);
  }
});

for (const runtime of process.env.KIMEPOP_GUI_TEST_GO ? ["go", "node"] : ["node"]) {
  test(
    runtime +
      " CLI and project review preserve advanced reference options and block stale framework activation",
    async (t) => {
      const svc = service(t, runtime),
        { run, go, root, source } = svc;
      run("add-module", "region", "--fields", "title:string!");
      run(
        "add-module",
        "department",
        "--fields",
        "title:string!,region:ref(region)!",
        "--statuses",
        "draft,active,review",
      );
      const add = (name, options) =>
        run(
          "add-module",
          name,
          "--fields",
          "title:string!,region:ref(region)!,department:ref(department)!",
          "--field-options",
          JSON.stringify({ department: options }),
        );
      const options = { status: ["active", "review"], within: "region", onArchive: "restrict" };
      add("assignment", options);
      for (const wrong of [
        { status: ["missing"] },
        { status: ["active", "active"] },
        { status: [""] },
        { status: [] },
        { within: "department" },
        { within: "title" },
        { within: "missing" },
      ])
        assert.throws(() => add("invalid", wrong), /status|within|match|shared|partner/i);
      const dir = path.join(root, go ? "internal/modules/assignment" : "src/modules/assignment");
      const hook = path.join(dir, go ? "hooks.go" : "policies/assignment.policy.js");
      fs.appendFileSync(hook, "\n// private application rule\n");
      const keep = fs.readFileSync(hook);
      const config = path.join(dir, go ? "assignment.spec.json" : "assignment.spec.js");
      const field = (d) =>
        d.modules.find((m) => m.name === "assignment").fields.find((f) => f.name === "department");
      const before = source.read();
      assert.deepEqual(field(before.design).options, options);
      field(before.design).options.status = ["active"];
      const review = await source.review(before.revision, before.design);
      assert.ok(review.files.some((f) => f.path === path.relative(root, config)));
      assert.equal(source.read().revision, before.revision);
      source.apply(review.id);
      const updated = source.read();
      assert.deepEqual(field(updated.design).options, { ...options, status: ["active"] });
      const support = path.join(
        root,
        go ? "internal/application/references.go" : "src/core/utils/controllerCallback.js",
      );
      fs.renameSync(support, path.join(svc.cwd, "stale-advanced"));
      const stale = source.read();
      await assert.rejects(
        () => source.review(stale.revision, stale.design),
        /upgrade.*relationship|relationship.*upgrade/i,
      );
      assert.equal(source.read().revision, stale.revision);
      const upgrade = await source.review(stale.revision, stale.design, "upgrade");
      assert.ok(upgrade.files.some((f) => f.path === path.relative(root, support)));
      source.apply(upgrade.id);
      const restored = source.read();
      assert.deepEqual(field(restored.design).options, { ...options, status: ["active"] });
      field(restored.design).options = { onArchive: "restrict" };
      const remove = await source.review(restored.revision, restored.design);
      source.apply(remove.id);
      assert.deepEqual(field(source.read().design).options, { onArchive: "restrict" });
      assert.deepEqual(fs.readFileSync(hook), keep);
    },
  );
}

for (const runtime of process.env.KIMEPOP_GUI_TEST_GO ? ["go", "node"] : ["node"]) {
  test(
    runtime + " source review preserves a matching generator-managed parent while editing allowed statuses",
    async (t) => {
      const { go, run, source, root } = service(t, runtime);
      run("add-module", "region", "--fields", "title:string!");
      run(
        "add-sub-module",
        "region",
        "office",
        "--fields",
        "title:string!",
        "--statuses",
        "draft,active,review",
      );
      run(
        "add-module",
        "roster",
        "--fields",
        "title:string!,region:ref(region)!,office:ref(region/office)!",
        "--field-options",
        JSON.stringify({ office: { within: "region", status: ["active", "review"] } }),
      );
      const file = path.join(
        root,
        go ? "internal/modules/roster/roster.spec.json" : "src/modules/roster/roster.spec.js",
      );
      const spec = () => {
        const raw = fs.readFileSync(file, "utf8");
        return JSON.parse(go ? raw : require("../gui/source-inspector").staticNodeSpec(raw).json).fields
          .office;
      };
      const original = spec();
      assert.equal(original.within, "region");
      const before = source.read();
      const office = (d) =>
        d.modules.find((m) => m.name === "roster").fields.find((f) => f.name === "office");
      assert.equal((await source.review(before.revision, before.design)).files.length, 0);
      assert.deepEqual(office(before.design).options.status, ["active", "review"]);
      assert.equal(office(before.design).options.within, undefined);
      office(before.design).options.status = ["active"];
      const change = await source.review(before.revision, before.design);
      assert.deepEqual(spec(), original);
      source.apply(change.id);
      assert.deepEqual(spec(), { ...original, status: ["active"] });
      const again = source.read();
      assert.equal((await source.review(again.revision, again.design)).files.length, 0);
    },
  );
}
