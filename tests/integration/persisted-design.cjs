// Generate from one portable design with all three entry points. Reading the
// source back through the GUI catches shared serialization omissions that
// comparing three identical archives alone cannot detect.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { unzipSync } = require("fflate");
const { host, privateHome } = require("../fixtures/source-history.cjs");
const serve = require("../../gui/server");
const go = process.env.KIMEPOP_GO;
const cli = require.resolve("../../bin/cli");
const on = !!go && process.env.KP_PERSISTED_DESIGN === "1";

async function design(runtime) {
  const { blank, field, moduleSpec, types, exact } = await import("../../gui/web/design.mjs");
  assert.equal(types.length, 42);
  const category = moduleSpec("category");
  category.statuses = ["current", "retired"];
  category.fields.push({
    ...field("code", "string", true),
    options: { unique: true, minLength: 2, maxLength: 20, pattern: "^[A-Z0-9_-]+$" },
  });
  const supplier = moduleSpec("supplier");
  supplier.fields.push(field("name", "string", true));
  const item = moduleSpec("item");
  item.statuses = ["draft", "issued", "voided"];
  for (const type of types) {
    const f = field("sample" + type[0].toUpperCase() + type.slice(1), type);
    if (exact.includes(type)) f.arg = "12,2";
    if (type === "integer") f.options = { default: 0, min: 0, max: 500 };
    if (type === "boolean") f.options = { default: false };
    if (type === "enum") Object.assign(f, { arg: "blue,green", options: { default: "blue" } });
    if (type === "dateOnly") f.options = { dynamicDefault: "today" };
    if (type === "timestamp") f.options = { dynamicDefault: "now" };
    if (type === "uuid") f.options = { dynamicDefault: "uuid", unique: true };
    if (type === "money") f.options = { default: { amount: "25.00", currency: "USD" } };
    if (type === "ref")
      Object.assign(f, {
        arg: "category",
        options: { onArchive: "restrict", onDelete: "restrict", status: ["current"] },
      });
    if (type === "polymorphicRef") f.arg = "category,supplier";
    if (type === "object")
      Object.assign(f, {
        array: true,
        properties: [
          { ...field("label", "string", true), options: { maxLength: 25 } },
          { ...field("notes", "text"), array: true },
        ],
      });
    if (type === "sequence")
      Object.assign(f, {
        numbering: { gapless: true, reserveUntil: "issued", voidOn: "voided" },
        options: { format: "INV-{fiscalYear}-{number}", width: 7, fiscalMonth: 7, start: 100 },
      });
    item.fields.push(f);
  }
  item.behavior = {
    bulk: false,
    permissions: { read: "inventory:read" },
    // The order is deliberately different from a sorted JSON object.
    indexes: [{ fields: { sampleInteger: -1, sampleEnum: 1 }, options: { unique: true } }],
    transitions: { draft: ["issued", "voided"], issued: ["voided"], voided: [] },
  };
  const line = moduleSpec("item/line");
  line.fields = [
    field("label", "string", true),
    {
      ...field("supplierId", "ref"),
      arg: "supplier",
      options: { onDelete: "allow", onArchive: "restrict" },
    },
  ];
  return {
    ...blank(),
    name: "warehouse",
    runtime,
    database: "sqlite",
    nodeDatabase: "sqlite",
    modules: [item, category, supplier, line],
  };
}

// Order in JSON objects is immaterial except for composite index keys.
function compare(expected, actual) {
  const list = (values) => values.map((f) => f.name).sort();
  // Both compilers use these reference defaults. Node omits them in
  // serialized declarations. Also check both non-default choices below.
  const settings = (f) =>
    f.type === "ref" ? { onDelete: "restrict", onArchive: "allow", ...f.options } : f.options;
  function fields(want, got, prefix) {
    assert.deepEqual(list(got), list(want), prefix + " field names");
    for (const field of want) {
      const saved = got.find((f) => f.name === field.name);
      const label = prefix + "." + field.name;
      assert.deepEqual(settings(saved), settings(field), label + " settings");
      for (const key of ["type", "arg", "array", "required", "numbering"]) {
        assert.deepEqual(saved[key], field[key], label + " " + key);
      }
      if (field.properties) fields(field.properties, saved.properties, label);
    }
  }
  assert.equal(actual.name, expected.name);
  assert.equal(actual.runtime, expected.runtime);
  assert.equal(actual.runtime === "go" ? actual.database : actual.nodeDatabase, "sqlite");
  assert.deepEqual(list(actual.modules), list(expected.modules));
  for (const mod of expected.modules) {
    const saved = actual.modules.find((m) => m.name === mod.name);
    fields(mod.fields, saved.fields, mod.name);
    assert.deepEqual(saved.statuses, mod.statuses);
    for (const [key, value] of Object.entries(mod.behavior || {})) {
      assert.deepEqual(saved.behavior?.[key], value, mod.name + " " + key);
      if (key === "indexes")
        assert.deepEqual(
          Object.entries(saved.behavior.indexes[0].fields),
          Object.entries(value[0].fields),
          "composite index key order",
        );
    }
  }
}

function extract(bytes, dir, name) {
  let count = 0;
  for (const [rel, buffer] of Object.entries(unzipSync(bytes))) {
    assert.ok(rel.startsWith(name + "/") && !rel.includes("\\") && !rel.split("/").includes(".."));
    if (rel.endsWith("/")) continue;
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, buffer, { flag: "wx", mode: 0o600 });
    count++;
  }
  assert.ok(count > 20);
  return path.join(dir, name);
}

async function generate(entry, dir, input) {
  const { readDesign, plan } = await import("../../gui/web/design.mjs");
  const normalized = plan(readDesign(input));
  if (entry === "gui") {
    const server = await serve({ port: 0, chooseFolder: null });
    try {
      const origin = "http://127.0.0.1:" + server.address().port;
      const res = await fetch(origin + "/generate", {
        method: "POST",
        headers: { origin, connection: "close", "content-type": "application/json" },
        body: JSON.stringify(normalized),
      });
      assert.equal(res.status, 200, "GUI generation");
      return new Uint8Array(await res.arrayBuffer());
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }
  const out = entry + ".zip";
  const [exe, ...args] = entry === "go" ? [go] : [process.execPath, cli];
  execFileSync(exe, [...args, "build-design", "input.json", "-o", out], {
    cwd: dir,
    timeout: 240000,
    stdio: "pipe",
    env: { ...process.env, KIMEPOP_NODE_CLI: cli },
  });
  return fs.readFileSync(path.join(dir, out));
}

for (const runtime of ["go", "node"]) {
  test(
    runtime + " persisted design survives three entry points and a reviewed edit",
    {
      skip: !on && "Set KP_PERSISTED_DESIGN=1 and KIMEPOP_GO to a local Go CLI.",
      timeout: 720000,
    },
    async (t) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-persisted-"));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      privateHome(t, dir);
      const expected = await design(runtime);
      const input = JSON.stringify(expected);
      const source = path.join(dir, "input.json");
      fs.writeFileSync(source, input, { flag: "wx", mode: 0o600 });
      const note = {
        name: "handlingNote",
        type: "text",
        required: false,
        array: false,
        arg: "",
        options: { maxLength: 120 },
      };
      const edit = (d) => {
        const item = d.modules.find((m) => m.name === "item");
        const byType = (type) => item.fields.find((f) => f.type === type);
        byType("boolean").options.default = true;
        byType("integer").options.default = 10;
        byType("object").properties.find((f) => f.name === "label").options.maxLength = 32;
        // Changing only the key order must still change the index.
        item.behavior.indexes[0].fields = { sampleEnum: 1, sampleInteger: -1 };
        item.fields.push(structuredClone(note));
      };
      for (const entry of ["gui", "go", "node"]) {
        const root = extract(await generate(entry, dir, input), path.join(dir, entry), expected.name);
        assert.equal(fs.readFileSync(source, "utf8"), input);
        const session = await host(root);
        try {
          const { design: current, revision } = await session.request("/project");
          compare(expected, current);
          edit(current);
          const review = await session.request("/review", { design: current, revision, task: "generate" });
          assert.ok(review.files.length > 0);
          const before = await session.request("/project");
          assert.equal(before.revision, revision);
          compare(expected, before.design);
          const saved = await session.request("/apply", { id: review.id });
          assert.equal(saved.state, "saved");
          assert.notEqual(saved.revision, revision);
          await session.open();
          const reopened = await session.request("/project");
          const after = structuredClone(expected);
          edit(after);
          assert.equal(reopened.revision, saved.revision);
          compare(after, reopened.design);
          t.diagnostic(
            entry +
              " built " +
              runtime +
              " and reopened all 42 field types, two edited defaults, a nested constraint, the reordered index and an added field",
          );
        } finally {
          await session.close();
        }
      }
    },
  );
}

// Matching archives can repeat the same omission. Use private running processes to
// test the interaction of workflow, field access, ownership and document routes.
for (const runtime of ["go", "node"]) {
  test(
    runtime + " portable access, workflow and exports agree on a real service through each entry",
    {
      skip: !on && "Set KP_PERSISTED_DESIGN=1 and KIMEPOP_GO to a local Go CLI.",
      timeout: 720000,
    },
    async (t) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-entry-live-"));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      privateHome(t, dir);
      const { field } = await import("../../gui/web/design.mjs");
      const expected = await require("../fixtures/workflow-service.cjs").sample(runtime);
      const mod = expected.modules[0];
      mod.fields.push(field("memo", "string"));
      mod.behavior.exportFields = ["quantity", "evidence"];
      mod.behavior.contextPolicy = {
        version: 1,
        tenant: "north",
        organization: "records",
        fields: { memo: { read: "claim:viewMemo", write: "claim:editMemo", mask: "redact" } },
        rules: [
          { name: "enter", effect: "allow", actions: ["create"], subject: "creator", role: "maker" },
          {
            name: "own",
            effect: "allow",
            actions: ["find", "changeStatus", "export"],
            subject: "creator",
            role: "maker",
          },
          {
            name: "block",
            effect: "deny",
            actions: ["find", "changeStatus", "export"],
            subject: "any",
            role: "suspended",
          },
          { name: "onScreen", effect: "deny", actions: ["export"], subject: "any", role: "screenOnly" },
          { name: "noFind", effect: "deny", actions: ["find"], subject: "any", role: "hidden" },
        ],
      };
      const input = JSON.stringify(expected);
      const inputPath = path.join(dir, "input.json");
      fs.writeFileSync(inputPath, input, { flag: "wx", mode: 0o600 });
      let reference;
      for (const entry of ["gui", "go", "node"]) {
        await t.test(entry + " entry", async (t) => {
          const work = path.join(dir, entry);
          const root = extract(await generate(entry, dir, input), work, expected.name);
          assert.equal(fs.readFileSync(inputPath, "utf8"), input);
          const session = await host(root);
          let saved;
          try {
            const current = await session.request("/project");
            compare(expected, current.design);
            const changed = structuredClone(current.design);
            const mod = changed.modules[0];
            mod.fields.push({ ...field("batch", "integer"), options: { default: 0, min: 0 } });
            const proposal = await session.request("/review", {
              design: changed,
              revision: current.revision,
              task: "generate",
            });
            assert.ok(proposal.files.length > 0);
            const result = await session.request("/apply", { id: proposal.id });
            assert.equal(result.state, "saved");
            await session.open();
            saved = (await session.request("/project")).design;
            compare(changed, saved);
          } finally {
            await session.close();
          }
          const result = await runEntry(root, saved);
          if (reference) assert.deepEqual(result, reference);
          else reference = result;
          t.diagnostic(
            runtime + " " + entry + " verified " + result.length + " HTTP responses across a restart",
          );
        });
      }
    },
  );
}
async function runEntry(root, design) {
  const work = path.dirname(root);
  const env = {
    ...require("../../scripts/verify-gui.cjs").testEnvironment(process.env, work),
    KIMEPOP_GO: go,
    KIMEPOP_GUI_TEST_GO: go,
    DATABASE_URL: path.join(work, "entry.db"),
    DB_DRIVER: "sqlite",
    AUTH_MODE: "jwt",
    JWT_SECRET: require("node:crypto").randomBytes(48).toString("hex"),
    NODE_ENV: "test",
    APP_ENV: "development",
    LOG_LEVEL: "silent",
  };
  const run = (exe, ...args) => execFileSync(exe, args, { cwd: root, env, stdio: "pipe", timeout: 120000 });
  if (design.runtime === "go") {
    run(go, "migrate", "create", "initial");
    run(go, "migrate", "apply");
  } else run(process.execPath, "src/db.js", "migrate");
  const stateDir = path.join(work, "runtime");
  fs.mkdirSync(stateDir, { mode: 0o700 });
  const server = require("../../gui/operation-runtime").runtime(
    { root, stateDir, env: () => env },
    () => {},
    () => {},
  );
  const start = () => server.start(design, "test", new AbortController().signal, []);
  const results = [];
  const base = [
    "role:maker",
    "tenant:north",
    "organization:records",
    "claim:create",
    "claim:read",
    "claim:editMemo",
    "claim:changeStatus",
    "claim:export",
    "workflow:human",
  ];
  async function call(status, userId, method, suffix = "", body, permissions = base) {
    const headers = { "content-type": "application/json" };
    if (userId)
      headers.authorization =
        "Bearer " +
        require("jsonwebtoken").sign({ userId, permissions }, env.JWT_SECRET, { expiresIn: "2m" });
    const res = await fetch(server.origin() + "/api/v1/claims" + suffix, {
      method,
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify(body),
    });
    results.push(res.status);
    const raw = await res.text();
    assert.equal(res.status, status, "HTTP response " + results.length);
    if (status >= 400) {
      assert.ok(!raw.includes("internal-note") && !raw.includes("hidden-row"));
      return;
    }
    if (suffix === "/export") {
      assert.match(res.headers.get("content-type"), /text\/csv/);
      return raw;
    }
    return JSON.parse(raw).data;
  }
  try {
    await start();
    const input = { quantity: 3, cost: "12.50", verified: true, evidence: "own-row", memo: "internal-note" };
    await call(401, null, "GET");
    await call(
      403,
      "maker",
      "POST",
      "",
      input,
      base.filter((p) => !p.startsWith("tenant:")),
    );
    await call(
      403,
      "maker",
      "POST",
      "",
      input,
      base.filter((p) => p !== "claim:editMemo"),
    );
    const item = await call(201, "maker", "POST", "", input);
    assert.ok(item.claimId);
    const row = "/" + item.claimId;
    await call(201, "other", "POST", "", { ...input, evidence: "hidden-row" });
    await call(403, "other", "GET", row);
    await call(403, "maker", "GET", row, undefined, [...base, "role:suspended"]);
    const own = await call(200, "maker", "GET", row);
    assert.equal(own.memo, "****");
    assert.equal(own.batch, 0);
    assert.equal(own.status, "draft");
    assert.equal(
      (await call(200, "maker", "GET", row, undefined, [...base, "claim:viewMemo"])).memo,
      "internal-note",
    );
    const next = { status: "submitted", version: 1 };
    await call(403, "other", "PATCH", row + "/status", next);
    const submitted = await call(200, "maker", "PATCH", row + "/status", next);
    assert.equal(submitted.status, "submitted");
    await server.stop();
    await start();
    const reopened = await call(200, "maker", "GET", row);
    assert.equal(reopened.status, "submitted");
    assert.equal(reopened.memo, "****");
    assert.equal((await call(200, "maker", "GET")).length, 1);
    await call(
      403,
      "maker",
      "GET",
      "/export",
      undefined,
      base.filter((p) => p !== "claim:export"),
    );
    // Route-level denial is 403. Row-level denials happen before paging, so
    // actors with route access and zero visible records get just the public header.
    await call(
      403,
      "maker",
      "GET",
      "/export",
      undefined,
      base.filter((p) => p !== "claim:read"),
    );
    const readScreen = [...base, "role:screenOnly"];
    assert.equal((await call(200, "maker", "GET", row, undefined, readScreen)).claimId, item.claimId);
    for (const grants of [[...base, "role:suspended"], readScreen, [...base, "role:hidden"]]) {
      const filtered = await call(200, "maker", "GET", "/export", undefined, grants);
      assert.ok(
        !filtered.includes("own-row") && !filtered.includes("hidden-row"),
        "no data from excluded scopes",
      );
      assert.equal(
        filtered.trim().split(/\r?\n/).length,
        1,
        "excluded records must not affect export counts",
      );
      assert.match(filtered.trim(), /^"?claimId"?,"?quantity"?,"?evidence"?$/);
    }
    const csv = await call(200, "maker", "GET", "/export");
    assert.ok(csv.includes("own-row") && csv.includes("quantity") && csv.includes("evidence"));
    assert.ok(!csv.includes("hidden-row") && !csv.includes("internal-note") && !csv.includes("memo"));
    assert.equal(csv.trim().split(/\r?\n/).length, 2);
    return results;
  } finally {
    await server.stop();
  }
}
