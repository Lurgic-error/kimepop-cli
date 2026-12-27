const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const { createHash, randomBytes, randomUUID } = require("node:crypto");
const cli = require.resolve("../bin/cli");
const go = process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO;
const pair = ["membership", "--junction", "member,group"];
const runtimeDb = process.env.KP_PRIVATE_RELATIONS_DB || "sqlite";
const live = process.env.KP_OPERATIONS_LIVE === "1";

function files(root) {
  const digest = createHash("sha256");
  for (const name of fs.readdirSync(root, { recursive: true }).sort()) {
    const file = path.join(root, name);
    digest.update(name);
    if (fs.lstatSync(file).isFile()) digest.update(fs.readFileSync(file));
  }
  return digest.digest("hex");
}

function fixture(t, runtime = "node", db) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-junction-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "directory"),
    command = runtime === "go" ? [go] : [process.execPath, cli];
  const env = require("../scripts/verify-gui.cjs").testEnvironment(process.env, dir);
  const driver = db?.driver || (db ? "postgres" : "sqlite");
  Object.assign(env, {
    DB_DRIVER: driver,
    DATABASE_URL: db ? db.uri("kp_workflow") : path.join(dir, "pairs.db"),
    AUTH_MODE: "jwt",
    JWT_SECRET: randomBytes(48).toString("hex"),
    APP_ENV: "development",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    ...db?.settings,
  });
  const execute = (...args) =>
    spawnSync(command[0], [...command.slice(1), ...args], {
      cwd: args[0] === "new" ? dir : root,
      env,
      encoding: "utf8",
      timeout: 90000,
    });
  const run = (...args) => {
    const result = execute(...args);
    assert.equal(result.status, 0, runtime + " " + args[0] + " failed: " + result.stderr.slice(0, 250));
    return result.stdout;
  };
  const refuse = (args, pattern) => {
    const before = files(root);
    const result = execute(...args);
    assert.equal(result.status, 1, args[0]);
    assert.match(result.stderr, pattern);
    assert.equal(files(root), before, "a refused command must not touch source");
  };
  run("new", "directory", "--db", driver);
  for (const key of ["member", "group"]) run("m", key, "-f", "name:string!");
  const moduleFile = (name, filename) =>
    path.join(root, runtime === "go" ? "internal/modules" : "src/modules", name, filename);
  const spec = (name) => {
    const file = moduleFile(name, name + (runtime === "go" ? ".spec.json" : ".spec.js"));
    if (runtime === "go") return JSON.parse(fs.readFileSync(file, "utf8"));
    delete require.cache[file];
    return require(file);
  };
  return {
    dir,
    root,
    env,
    command,
    driver,
    runtime,
    run,
    refuse,
    spec,
    moduleFile,
    source: require("../gui/project")(root, command),
  };
}

function contract(spec, runtime, names = ["member", "group"]) {
  for (const name of names) {
    const f = spec.fields[name];
    assert.equal(f.type, "ref");
    assert.equal(f.required, true);
    assert.equal(f.authorizeLink, true);
    assert.ok(runtime === "go" ? f.immutable : f.updatable === false);
    assert.equal(f.onArchive, "restrict");
    assert.equal(f.onDelete ?? "restrict", "restrict");
    assert.ok(!f.array && f.check !== false);
  }
  const unique = spec.indexes.filter((i) => i.options?.unique);
  assert.equal(unique.length, 1);
  assert.deepEqual(unique[0].fields, Object.fromEntries(names.map((name) => [name, 1])));
}

test("Node junction creation uses target singulars, keeps extra fields and indexes and never overwrites an existing module", (t) => {
  const p = fixture(t);
  assert.match(p.run("m", "--help"), /--junction/);
  const before = files(p.root);
  p.run("m", ...pair, "--dry-run");
  assert.equal(files(p.root), before);
  p.run(
    "add-module",
    ...pair,
    "-f",
    "notes:string",
    "--module-options",
    JSON.stringify({ indexes: [{ fields: { notes: 1 } }, { fields: { member: 1, notes: 1 } }] }),
  );
  const spec = p.spec("membership");
  contract(spec, "node");
  assert.equal(spec.fields.member.to, "member");
  assert.equal(spec.fields.group.to, "group");
  assert.equal(spec.fields.notes.type, "string");
  assert.equal(spec.indexes.length, 3);
  p.refuse(["m", ...pair, "--force"], /existing|already|new module/i);

  p.run("m", "partners", "--singular", "supplier", "--plural", "suppliers", "-f", "name:string!");
  p.run("m", "enrollment", "--junction", "partners, group");
  const other = p.spec("enrollment");
  contract(other, "node", ["supplier", "group"]);
  assert.equal(other.fields.supplier.to, "partners");
  p.run("generate");
  assert.deepEqual(p.spec("membership"), spec);
  assert.deepEqual(p.spec("enrollment"), other);
});

test("Node junction validation rejects aliases, collisions and links outside the service before writes", (t) => {
  const p = fixture(t);
  for (const list of [
    "",
    "member",
    "member,member",
    "member,,group",
    "member,group,member",
    "member,missing",
    "member,../group",
    "directory:member,group",
    "Member,group",
  ]) {
    p.refuse(["m", "membership", "--junction", list], /junction|target|module/i);
  }
  p.refuse(["m", ...pair, "--junction", "member,group"], /junction|once/i);
  p.refuse(["m", ...pair, "-f", "group:string"], /already|collision|conflict/i);
  p.refuse(
    ["m", ...pair, "--module-options", JSON.stringify({ indexes: [{ fields: { member: 1, group: 1 } }] })],
    /index|pair/i,
  );
  p.refuse(["add-sub-module", "member", "other", "--junction", "member,group"], /unknown option/i);
  p.run("m", "draft", "--module-options", JSON.stringify({ actions: ["create"] }));
  p.refuse(["m", "membership", "--junction", "member,draft"], /readable|find/i);
  const local = p.moduleFile("member", "..");
  const pointer = path.join(local, "linkedMember");
  fs.symlinkSync(path.join(local, "member"), pointer, "dir");
  p.refuse(["m", "membership", "--junction", "linkedMember,group"], /local junction target/);
  fs.unlinkSync(pointer);
  p.run("m", "team", "--singular", "member", "--plural", "participants", "-f", "title:string");
  p.refuse(["m", "membership", "--junction", "member,team"], /already|collision|conflict|same/i);
});

test("paired authorization is explicit and invalid or weakened hand-edited declarations fail closed", () => {
  const { normalizeSpec } = require("../utils/spec");
  const field = (to) => ({
    type: "ref",
    to,
    required: true,
    updatable: false,
    authorizeLink: true,
    onArchive: "restrict",
  });
  const valid = {
    name: "membership",
    fields: { member: field("member"), group: field("group") },
    indexes: [{ fields: { member: 1, group: 1 }, options: { unique: true } }],
  };
  const spec = normalizeSpec(valid);
  assert.ok(spec.refFields.every((f) => f.authorizeLink));
  for (const change of [
    (d) => delete d.fields.member.authorizeLink,
    (d) => (d.fields.member.authorizeLink = 1),
    (d) => delete d.fields.group.updatable,
    (d) => (d.fields.group.required = false),
    (d) => (d.fields.member.onArchive = "allow"),
    (d) => (d.fields.group.check = false),
    (d) => (d.fields.group.to = "member"),
    (d) => (d.fields.group.array = true),
    (d) => (d.indexes = []),
    (d) => (d.indexes[0].options.unique = false),
    (d) => (d.indexes[0].options.sparse = true),
  ]) {
    const bad = structuredClone(valid);
    change(bad);
    assert.throws(() => normalizeSpec(bad), /junction|link|authorize/i);
  }
  const normal = normalizeSpec({
    name: "profile",
    fields: { member: { type: "ref", to: "member", required: true } },
  });
  assert.equal(!!normal.refFields[0].authorizeLink, false);
});

const runtimes = go ? ["node", "go"] : ["node"];

async function serve(t, p) {
  const { root, env, source } = p;
  if (p.runtime === "go") {
    if (["postgres", "sqlite"].includes(p.driver)) p.run("migrate", "create", "initial");
    p.run("migrate", "apply");
  } else {
    const db = spawnSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, env, encoding: "utf8" });
    assert.equal(db.status, 0, "Migrate the isolated database");
  }
  const stateDir = path.join(p.dir, "runtime");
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
    route,
    payload,
    permissions = ["membership:*", "member:*", "group:*"],
    userId = "operator",
  ) {
    const token = require("jsonwebtoken").sign({ userId, permissions }, env.JWT_SECRET, { expiresIn: "2m" });
    const response = await fetch(server.origin() + "/api/v1/" + route, {
      method,
      redirect: "error",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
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

for (const runtime of runtimes)
  test(
    runtime +
      " " +
      runtimeDb +
      " enforces read grants, immutable targets, live uniqueness and restricted removal",
    { skip: !live, timeout: 260000 },
    async (t) => {
      assert.ok(["postgres", "sqlite", "mysql", "mongodb"].includes(runtimeDb));
      const db =
        runtimeDb === "sqlite"
          ? null
          : runtimeDb === "postgres"
            ? await require("./fixtures/private-postgres.cjs")(t)
            : await require("./fixtures/workflow-database.cjs")(t, runtimeDb, runtime);
      if (runtimeDb === "postgres") {
        t.diagnostic(db.version);
        await db.sql("CREATE DATABASE kp_workflow");
      }
      const p = fixture(t, runtime, db);
      p.run("m", ...pair, "-f", "notes:string");
      contract(p.spec("membership"), runtime);
      const policy = p.moduleFile("member", runtime === "go" ? "hooks.go" : "policies/member.policy.js");
      const before = fs.readFileSync(policy, "utf8");
      const authored = before.replace(
        "return true",
        runtime === "go"
          ? 'return actor["userId"] != "limited" || record["name"] != "Synthetic"'
          : 'return actor?.userId !== "limited" || member?.name !== "Synthetic"',
      );
      assert.notEqual(authored, before);
      fs.writeFileSync(policy, authored);
      p.run("generate");
      assert.equal(fs.readFileSync(policy, "utf8"), authored);
      if (process.env.KP_RELATIONSHIP_GENERATED_TESTS === "1") {
        const args =
          runtime === "go"
            ? ["go", "test", "./internal/modules/..."]
            : [process.execPath, require.resolve("jest/bin/jest"), "--runInBand", "--silent", "src/modules"];
        const tests = spawnSync(args[0], args.slice(1), {
          cwd: p.root,
          env: p.env,
          encoding: "utf8",
          timeout: 120000,
        });
        assert.equal(tests.status, 0, (tests.stderr || tests.stdout).slice(0, 760));
        t.diagnostic("Generated " + runtime + " module tests passed after regeneration.");
      }
      const call = await serve(t, p);
      const create = async (name) => {
        const result = await call("POST", name + "s", { name: "Synthetic" });
        assert.equal(result.status, 201);
        return result.record[name + "Id"];
      };
      const member = await create("member"),
        group = await create("group"),
        alternative = await create("group");
      const body = { member, group };
      const add = (data, permissions, user) => call("POST", "memberships", data, permissions, user);
      for (const permissions of [
        ["membership:create"],
        ["membership:create", "group:read"],
        ["membership:create", "member:read"],
        ["member:read", "group:read"],
      ]) {
        const denied = await add(body, permissions);
        assert.equal(denied.status, 403, "need the base grant and both read grants");
        assert.ok(!denied.error.includes(member) && !denied.error.includes(group));
      }
      assert.equal(
        (await add({ member: randomUUID(), group })).status,
        403,
        "do not disclose a missing linked record",
      );
      const grants = ["membership:create", "member:read", "group:read"];
      const hidden = await add(body, grants, "limited");
      assert.equal(hidden.status, 403, "the target's authored policy must be enforced");
      assert.ok(!hidden.error.includes(member) && !hidden.error.includes("Synthetic"));
      const sent = await Promise.all([add(body, grants), add(body, grants)]);
      assert.deepEqual(sent.map((r) => r.status).sort(), [201, 409]);
      assert.equal((await add(body)).status, 409);
      const id = sent.find((r) => r.status === 201).record.membershipId;
      const route = "memberships/" + id;
      const updated = await call("PATCH", route, { notes: "Reviewed" });
      assert.equal(updated.status, 200, "non-link fields stay editable");
      const moved = await call("PATCH", route, { group: alternative });
      assert.ok([400, 403, 409, 422].includes(moved.status), "do not reassign links (" + moved.status + ")");
      const after = await call("GET", route);
      assert.equal(after.record.member, member);
      assert.equal(after.record.group, group);
      assert.equal(after.record.notes, "Reviewed");
      assert.equal((await add({ member, group: alternative })).status, 201);
      for (const [verb, suffix] of [
        ["DELETE", ""],
        ["PATCH", "/archive"],
      ]) {
        const result = await call(verb, "groups/" + group + suffix, { reason: "fixture" });
        assert.ok(
          [409, 422].includes(result.status),
          "block " + verb + " of linked target (" + result.status + ")",
        );
        if (runtime === "node")
          assert.doesNotMatch(result.error, /\b\d+ memberships?\b/i, "omit private link counts");
        assert.equal((await call("GET", "groups/" + group)).status, 200);
      }
      const archived = await create("group");
      assert.equal((await call("PATCH", "groups/" + archived + "/archive", { reason: "fixture" })).status, 200);
      assert.equal((await add({ member, group: archived })).status, 403);
    },
  );

const fieldOptions = { authorizeLink: true, updatable: false, onArchive: "restrict", onDelete: "restrict" };
function savedJunction(snapshot) {
  const mod = snapshot.design.modules.find((m) => m.name === "membership");
  const unique = mod.behavior?.indexes?.filter((i) => i.options?.unique);
  assert.deepEqual(
    unique,
    [{ fields: { member: 1, group: 1 }, options: { unique: true } }],
    "the designer must keep the unique pair index",
  );
  for (const name of ["member", "group"]) {
    const f = mod.fields.find((f) => f.name === name);
    assert.equal(f.arg, name);
    assert.ok(!f.immutable);
    assert.equal(f.required, true);
    assert.deepEqual(f.options, fieldOptions);
  }
  return mod;
}

for (const runtime of runtimes)
  test(runtime + " reopens a saved junction in the project editor without weakening either link", async (t) => {
    const p = fixture(t, runtime);
    p.run("m", ...pair);
    const saved = p.spec("membership");
    const current = p.source.read();
    const m = savedJunction(current);
    for (const change of [
      (m) => m.fields.forEach((f) => delete f.options.authorizeLink),
      (m) => (m.fields.find((f) => f.name === "member").arg = "group"),
      (m) => m.fields.pop(),
      (m) => (m.behavior.indexes = []),
    ]) {
      const changed = structuredClone(current);
      change(savedJunction(changed));
      await assert.rejects(
        () => p.source.review(current.revision, changed.design),
        /link|junction|ref|index|relationship/i,
        String(change),
      );
      assert.equal(p.source.read().revision, current.revision);
    }
    m.fields.push({ name: "notes", type: "string", array: false, required: false, arg: "" });
    const review = await p.source.review(current.revision, current.design);
    assert.ok(review.files.some((f) => f.path.includes("membership.spec.")));
    assert.equal(p.source.read().revision, current.revision);
    const applied = p.source.apply(review.id);
    assert.ok(savedJunction(applied).fields.some((f) => f.name === "notes"));
    p.run("generate");
    const after = p.spec("membership");
    assert.deepEqual(after.fields.member, saved.fields.member);
    assert.deepEqual(after.fields.group, saved.fields.group);
    contract(after, runtime);
    assert.equal(p.source.read().revision, applied.revision);
  });

test("Node stale junction core blocks source writes until reviewed upgrade and preserves authored policies", async (t) => {
  const p = fixture(t);
  const core = path.join(p.root, "src/core/db/fieldPersistence.js");
  const policy = p.moduleFile("member", "policies/member.policy.js");
  fs.appendFileSync(policy, "\n// Preserve the directory policy.\n");
  const authored = fs.readFileSync(policy);
  const current = fs.readFileSync(core, "utf8");
  const legacy = current.replaceAll("supportsJunctions", "previousLinkChecks");
  fs.writeFileSync(core, legacy);
  p.refuse(["m", ...pair], /kimepop upgrade/);
  fs.writeFileSync(core, current);
  p.run("m", ...pair);
  const saved = p.spec("membership");
  fs.writeFileSync(core, legacy);
  p.refuse(["generate"], /kimepop upgrade/);
  p.refuse(["generate", "member"], /kimepop upgrade/);
  p.refuse(["m", "another", "-f", "title:string"], /kimepop upgrade/);
  const load = spawnSync(process.execPath, ["-e", "require('./src/modules/membership/_generated/schema')"], {
    cwd: p.root,
    env: p.env,
    encoding: "utf8",
    timeout: 30000,
  });
  assert.notEqual(load.status, 0);
  assert.match(load.stderr, /kimepop upgrade before using junctions/i);
  const stale = p.source.read();
  const changed = structuredClone(stale.design);
  changed.modules.find((m) => m.name === "member").fields[0].required = false;
  await assert.rejects(() => p.source.review(stale.revision, changed), /Upgrade framework.*junction/i);
  const preview = await p.source.review(stale.revision, stale.design, "upgrade");
  assert.ok(preview.files.some((f) => f.path === path.relative(p.root, core)));
  assert.equal(p.source.read().revision, stale.revision);
  p.source.apply(preview.id);
  p.run("generate");
  assert.deepEqual(fs.readFileSync(policy), authored);
  assert.equal(fs.readFileSync(core, "utf8"), current);
  assert.deepEqual(p.spec("membership"), saved);
  savedJunction(p.source.read());
});

test(
  "Go keeps an independent authorized one-to-one source definition while editing unrelated fields",
  { skip: !go },
  async (t) => {
    const p = fixture(t, "go");
    p.run("m", "profile", "-f", "title:string");
    const file = p.moduleFile("profile", "profile.spec.json");
    const raw = p.spec("profile");
    raw.fields.holder = { type: "ref", to: "member", authorizeLink: true, oneToOne: true, required: true };
    fs.writeFileSync(file, JSON.stringify(raw, null, 2) + "\n");
    p.run("generate");
    const current = p.source.read();
    const profile = current.design.modules.find((m) => m.name === "profile");
    const holder = profile.fields.find((f) => f.name === "holder");
    assert.ok(!holder.options?.authorizeLink);
    const unsafe = structuredClone(current.design);
    unsafe.modules.find((m) => m.name === "profile").fields.find((f) => f.name === "holder").arg = "group";
    await assert.rejects(() => p.source.review(current.revision, unsafe), /authorized link/i);
    profile.fields.push({ name: "notes", type: "string", array: false, required: false, arg: "" });
    const review = await p.source.review(current.revision, current.design);
    p.source.apply(review.id);
    p.run("generate");
    assert.deepEqual(p.spec("profile").fields.holder, raw.fields.holder);
  },
);

test("Node related status stays available on ordinary fields and refuses transactional junction links", () => {
  const { normalizeSpec } = require("../utils/spec");
  const make = (name) => {
    const pair = Object.fromEntries(
      ["member", "group"].map((to) => [to, { type: "ref", required: true, to, ...fieldOptions }]),
    );
    return {
      name: "membership",
      fields: { ...pair, prior: { type: "ref", to: "application" } },
      indexes: [{ fields: { member: 1, group: 1 }, options: { unique: true } }],
      workflowPolicy: {
        version: 1,
        rules: [
          {
            id: "parentDraft",
            condition: { field: "@related." + name + ".status", op: "eq", value: "draft" },
            onWrite: true,
          },
        ],
      },
    };
  };
  assert.doesNotThrow(() => normalizeSpec(make("prior")));
  assert.throws(
    () => normalizeSpec(make("member")),
    /For related status, choose an ordinary reference\. Junction links are checked during the write\./,
  );
});

test(
  "Go and Node emit the same editable contract from --junction and explicit designer flags",
  { skip: !go },
  (t) => {
    let expected;
    const extra = { fields: { member: 1, notes: 1 } };
    const unique = { fields: { member: 1, group: 1 }, options: { unique: true } };
    for (const runtime of ["go", "node"]) {
      const p = fixture(t, runtime);
      p.run("m", ...pair, "-f", "notes:string", "--module-options", JSON.stringify({ indexes: [extra] }));
      p.run(
        "m",
        "enrollment",
        "-f",
        "member:ref(member)!,group:ref(group)!,notes:string",
        "--field-options",
        JSON.stringify({ member: fieldOptions, group: fieldOptions }),
        "--module-options",
        JSON.stringify({ indexes: [unique, extra] }),
      );
      p.run("generate");
      const { design } = p.source.read();
      for (const name of ["membership", "enrollment"]) {
        contract(p.spec(name), runtime);
        const m = design.modules.find((m) => m.name === name);
        const fields = Object.fromEntries(m.fields.map((f) => [f.name, f]));
        const indexes = m.behavior.indexes
          .map((i) => ({ fields: i.fields, unique: i.options?.unique === true }))
          .sort((a, b) => Number(b.unique) - Number(a.unique));
        assert.deepEqual(indexes, [
          { fields: unique.fields, unique: true },
          { fields: extra.fields, unique: false },
        ]);
        assert.deepEqual(fields.member.options, fieldOptions);
        assert.deepEqual(fields.group.options, fieldOptions);
        assert.equal(fields.notes.type, "string");
        expected ??= { fields, indexes };
        assert.deepEqual({ fields, indexes }, expected, runtime + " " + name);
      }
    }
  },
);
