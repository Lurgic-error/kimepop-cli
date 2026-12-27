// Generated, loopback-only services with independent signed request actors.
// Assertion messages name the failed boundary, never a value or credential.
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { generate } = require("./fixtures/workflow-service.cjs");
const signed = require("jsonwebtoken");
const read = "claim:viewPrivate";
const write = "claim:changePrivate";
const grant = { classification: "restricted", readPermission: read, writePermission: write };
const classified = {
  account: { type: "string", ...grant, mask: "last4" },
  shortCode: { type: "string", ...grant, mask: "last4" },
  memo: { type: "string", ...grant, mask: "redact", inList: false },
  withheld: { type: "string", ...grant },
};
const routes = [
  "claim:read",
  "claim:create",
  "claim:update",
  "claim:archive",
  "claim:restore",
  "claim:delete",
  "claim:export",
  "note:read",
  "note:update",
  "note:create",
  "claimNote:create",
  "claimNote:read",
  "console:audit",
  "console:auditExport",
];
const authorized = [...routes, read, write];
test("node retains explicit grants through normalization, registry and authored declaration round trips", () => {
  const { normalizeSpec, specFileBody } = require("../utils/spec");
  const spec = normalizeSpec({
    name: "claim",
    fields: {
      ...classified,
      account: { ...classified.account, required: true, example: "existing-example" },
      title: { type: "string", required: true },
    },
  });
  assert.equal(spec.fields[0].classification, grant.classification);
  const body = specFileBody(spec);
  for (const [name, field] of Object.entries(classified)) {
    const saved = body.fields[name];
    for (const [key, value] of Object.entries(field)) assert.equal(saved[key], value, name + "." + key);
    assert.ok(!Object.hasOwn(saved, "example"));
    assert.equal(spec.fields.find((f) => f.name === name).example, undefined);
    assert.ok(!spec.queryableFields.some((f) => f.name === name));
    assert.ok(!spec.sortableFields.includes(name));
  }
  assert.deepEqual(spec.display, ["title"]);
  assert.deepEqual(specFileBody(normalizeSpec(body)), body);
  const registry = require("../generators/permissionRegistry").generatePermissionRegistry([spec]);
  for (const permission of [read, write]) assert.ok(registry.includes(JSON.stringify(permission)));
});
test("node rejects incomplete, derived or queryable classifications before writing generated source", () => {
  const { normalizeSpec } = require("../utils/spec");
  const check = (field, extra) => normalizeSpec({ name: "claim", fields: { account: field }, ...extra });
  const base = classified.account;
  for (const invalid of [
    { classification: undefined },
    { classification: "private" },
    { readPermission: "*" },
    { writePermission: "" },
    { writePermission: "*" },
    { mask: "raw" },
    { type: "number" },
    { searchable: true },
    { filterable: true },
    { unique: true },
    { index: true },
    { array: true },
    { default: "placeholder" },
    { inputOnly: true },
    { internal: true },
    { computed: { op: "add" } },
  ])
    assert.throws(() => check({ ...base, ...invalid }), /restricted|protected|classified/i);
  assert.throws(() => check(base, { display: "account" }), /display/);
  assert.throws(() => check(base, { indexes: [{ fields: { account: 1 } }] }), /protected/);
  assert.throws(
    () => check({ type: "object", properties: { detail: base } }),
    /restricted|protected|classified/i,
  );
  for (const type of ["string", "email", "phone"])
    assert.doesNotThrow(() => check({ ...base, type, readPermission: undefined }));
});
test("node request-only actions cannot receive unprotected classified input", () => {
  const { normalizeSpec } = require("../utils/spec");
  const customActions = { preview: { target: "query", input: { code: classified.account } } };
  assert.throws(
    () => normalizeSpec({ name: "claim", fields: { title: "string" }, customActions }),
    /restricted/,
  );
});
test("node required protected phones have synthetic generated validation samples", () => {
  const { normalizeSpec } = require("../utils/spec");
  const spec = normalizeSpec({
    name: "claim",
    fields: { contact: { ...grant, type: "phone", required: true } },
  });
  const source = require("../generators/tests").generateEntityTest(spec);
  assert.ok(!source.includes("contact: undefined"));
});
function docFile(root, go, key) {
  const dir = path.join(root, go ? "internal" : "src", "modules", key);
  return path.join(
    dir,
    fs.readdirSync(dir).find((name) => name.endsWith(go ? ".spec.json" : ".spec.js")),
  );
}
function change(root, go, key, edit) {
  const file = docFile(root, go, key);
  if (!go) delete require.cache[require.resolve(file)];
  const raw = go ? JSON.parse(fs.readFileSync(file, "utf8")) : require(file);
  edit(raw);
  fs.writeFileSync(
    file,
    (go ? "" : "module.exports = ") + JSON.stringify(raw, null, 2) + (go ? "\n" : ";\n"),
  );
}
// Never take a URL or an existing database. Only the cross-engine request
// case opts into additional engines. Unit and console fixtures stay local.
const driver = process.env.KP_PRIVATE_FIELD_DB || "sqlite";
assert.ok(["sqlite", "postgres", "mysql", "mongodb"].includes(driver), "Choose a private field database.");
async function fixture(t, runtime, { required = false, engine = "sqlite" } = {}) {
  const go = runtime === "go";
  const { field } = await import("../gui/web/design.mjs");
  const cleanups = [];
  const after = (fn) => cleanups.unshift(fn);
  t.after(async () => {
    let first;
    for (const close of cleanups) {
      try {
        await close();
      } catch (error) {
        first ??= error;
      }
    }
    if (first) throw first;
  });
  const owned = { after, diagnostic: (value) => t.diagnostic(value) };
  const database =
    engine === "sqlite"
      ? null
      : engine === "postgres"
        ? await require("./fixtures/private-postgres.cjs")(owned)
        : await require("./fixtures/workflow-database.cjs")(owned, engine, runtime);
  if (engine === "postgres") {
    t.diagnostic(database.version);
    await database.sql("CREATE DATABASE kp_workflow");
  }
  const svc = await generate(
    owned,
    runtime,
    (m) => {
      delete m.behavior;
      m.statuses = [];
      m.fields = [field("title", "string", true)];
    },
    database,
  );
  const { root, run, workspace, env } = svc;
  assert.equal(env.DB_DRIVER, engine);
  const cwd = path.dirname(root);
  after(() => workspace.console.close());
  run("add-sub-module", "claim", "note", "--fields", "title:string!");
  for (const name of ["claim", "claim/note"])
    change(root, go, name, (raw) => {
      Object.assign(raw.fields, structuredClone(classified));
      if (required) raw.fields.account.required = true;
      if (go && name === "claim") raw.exportFields = ["title"];
    });
  run("generate");
  const stateDir = path.join(cwd, "runtime");
  fs.mkdirSync(stateDir);
  const server = require("../gui/operation-runtime").runtime(
    { root, stateDir, env: () => env },
    () => {},
    () => {},
  );
  after(() => server.stop());
  const start = () => server.start(workspace.read().design, "test", new AbortController().signal, []);
  const request = async (permissions, method, suffix = "", body) => {
    const token = signed.sign(
      { userId: permissions.includes(read) ? "authorized" : "limited", permissions },
      env.JWT_SECRET,
      { expiresIn: "2m" },
    );
    const response = await fetch(server.origin() + "/api/v1/claims" + suffix, {
      method,
      redirect: "error",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000),
    });
    const text = await response.text();
    const data = response.headers.get("content-type")?.includes("application/json")
      ? JSON.parse(text).data
      : undefined;
    return { status: response.status, data, text };
  };
  return { ...svc, go, server, request, start, after, database };
}

test("node refuses stale field protection and a reviewed upgrade preserves authored work", async (t) => {
  const { root, workspace, run, start, request } = await fixture(t, "node");
  const core = path.join(root, "src/core/db/fieldPersistence.js");
  const auth = path.join(root, "src/modules/claim/use-cases/findClaim.js");
  const generated = path.join(root, "src/modules/claim/_generated/schema.js");
  const previous = fs.readFileSync(generated);
  const keep = fs.readFileSync(auth, "utf8") + "\n// keep this authored policy\n";
  fs.writeFileSync(auth, keep);
  const repository = path.join(root, "src/core/builders/buildMakeRepository.js");
  const original = fs.readFileSync(repository,"utf8");
  fs.writeFileSync(repository,original.replace("fields.bindFields(model)","null"));
  assert.throws(()=>run("generate"),e=>/kimepop upgrade/.test(String(e.stderr)), "reject stale repository");
  fs.writeFileSync(repository,original);
  fs.writeFileSync(core, fs.readFileSync(core, "utf8").replaceAll("createFieldView", "previousFieldView"));
  for (const args of [
    ["generate"],
    ["generate", "claim"],
    ["add-module", "batch", "--fields", "label:string!"],
  ]) {
    assert.throws(
      () => run(...args),
      (e) => /kimepop upgrade/.test(String(e.stderr)),
      "reject stale runtime",
    );
    assert.ok(previous.equals(fs.readFileSync(generated)));
    assert.ok(!fs.existsSync(path.join(root, "src/modules/batch")));
  }
  const stale = workspace.read();
  const review = await workspace.review(stale.revision, stale.design, "upgrade");
  assert.ok(review.files.some((f) => f.path === path.relative(root, core)));
  workspace.apply(review.id);
  run("generate");
  assert.equal(fs.readFileSync(auth, "utf8"), keep);
  assert.match(fs.readFileSync(core, "utf8"), /function createFieldView/);
  run("migrate", "create", "baseline");
  run("migrate", "apply");
  await start();
  const created = await request(authorized, "POST", "", { title: "Upgraded", account: "fixture-9876" });
  assert.equal(created.status, 201);
  const item = "/" + created.data.claimId;
  assert.equal((await request(routes, "GET", item)).data?.account, "****9876");
  assert.equal((await request(routes, "PATCH", item, { account: "altered" })).status, 403);
  assert.ok((await request(authorized, "GET", item)).data?.account === "fixture-9876");
});

for (const runtime of ["node","go"]) test(runtime+" standalone catalogues export verified field grants without protected records", {
  skip: runtime==="go"&&!process.env.KIMEPOP_GUI_TEST_GO,
}, async t=>{
  const {root, go, workspace, run}=await fixture(t,runtime);
  const transfer=()=>workspace.issuer(workspace.read().revision,"node","sqlite");
  const issued=transfer();
  assert.ok(issued.permissions.has(read)&&issued.permissions.has(write),"export both named grants");
  assert.ok(!JSON.stringify([...issued.permissions]).includes("account"));
  assert.deepEqual(issued.design.modules,[]);
  change(root,go,"claim",spec=>{spec.fields.account.writePermission="claim:replacement";});
  assert.throws(transfer,/regenerate|upgrade/i,"reject unreviewed grant");
  run("generate");
  assert.ok(transfer().permissions.has("claim:replacement"));
  change(root,go,"claim",spec=>{spec.fields.account.writePermission="role:delegate";});
  run("generate");
  assert.throws(transfer,/business|identity|IAM/,"reject reserved namespace");
});

test("node linked standalone issuer assigns verified grants without seeing business data", { timeout: 120000 }, async t=>{
  await require("./fixtures/field-issuer.cjs")(await fixture(t,"node"),{read,write});
});

test("node stops console writes on stale field policy before the service receives a change",async t=>{
  const {randomUUID}=require("node:crypto");
  const {root,workspace,run,env,server,start,request,after}=await fixture(t,"node");
  run("migrate","create","baseline");
  run("migrate","apply");
  await start();
  const handle=require("../gui/admin")({
    root,stateDir:path.join(path.dirname(root),"admin"),read:workspace.read,env:()=>env,origin:server.origin,
  });
  after(()=>handle.close());
  const post=(action,request)=>handle({action,revision:workspace.read().revision,id:randomUUID(),confirmed:true,...request});
  await post("bearer",{token:signed.sign({userId:"operator",permissions:authorized},env.JWT_SECRET,{expiresIn:"2m"})});
  change(root,false,"claim",spec=>{spec.fields.account.writePermission="claim:replacement";});
  await assert.rejects(post("call",{route:"POST /api/v1/claims",body:{title:"No write",account:"denied"}}),/regenerate|upgrade/i);
  assert.equal((await request(authorized,"GET","")).data.length,0);
});

test("node IAM grant catalogue and field inputs agree with generated permission registry", async (t) => {
  const { root, workspace, run } = await fixture(t, "node");
  run("add-iam");
  run("generate");
  const registry = require(path.join(root, "src/modules/roles/_generated/permissions.registry.js"));
  const directory = require("../gui/admin").catalogue(
    fs.realpathSync(root),
    workspace.read({ recordAccess: true }).design,
    "/api/v1",
  );
  assert.ok(directory.iam);
  for (const grant of [read, write]) {
    assert.ok(registry.ALL_PERMISSIONS.includes(grant));
    assert.ok(directory.grants.includes(grant));
    assert.ok(!JSON.stringify(workspace.read().design).includes(grant));
  }
  change(root, false, "claim", (spec) => {
    spec.fields.account.readPermission = "claim:future";
  });
  const stale = require("../gui/admin").catalogue(
    fs.realpathSync(root),
    workspace.read({ recordAccess: true }).design,
    "/api/v1",
  );
  assert.ok(!stale.grants.includes("claim:future"), "reject unregistered field grant");
});

for (const runtime of ["node", "go"])
  test(
    runtime + " preserves write-only classifications during reviewed edits",
    {
      skip: runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO,
    },
    async (t) => {
      const { root, workspace, run, go } = await fixture(t, runtime);
      const file = docFile(root, go, "claim");
      const saved = () => {
        delete require.cache[require.resolve(file)];
        return go ? JSON.parse(fs.readFileSync(file)) : require(file);
      };
      saved();
      change(root, go, "claim", (spec) => {
        delete spec.fields.withheld.readPermission;
      });
      run("generate");
      const original = saved().fields;
      const start = workspace.read();
      const module = start.design.modules.find((m) => m.name === "claim");
      const target = module.fields.find((f) => f.name === "withheld");
      assert.ok(target);
      target.name = "exposed";
      await assert.rejects(workspace.review(start.revision, start.design), /protected field/);
      assert.deepEqual(saved().fields, original);
      const current = workspace.read();
      const source = current.design.modules.find((m) => m.name === "claim");
      const { field } = await import("../gui/web/design.mjs");
      source.fields.push(field("summary", "string"));
      const review = await workspace.review(current.revision, current.design);
      workspace.apply(review.id);
      const changed = saved().fields;
      assert.ok(changed.summary);
      for (const name of Object.keys(classified)) assert.deepEqual(changed[name], original[name]);
    },
  );

test("node protected fields stay excluded from extra sorting and generated entity requirements", async (t) => {
  const { root } = await fixture(t, "node", { required: true });
  const folder = path.join(root, "src/modules/claim");
  const validators = require(path.join(folder, "_generated/validators.js"));
  const source = fs.readFileSync(path.join(folder, "tests/_generated/entity.test.js"), "utf8");
  assert.throws(
    () => validators.validateListClaims({ sort: "account" }, { extraSortable: ["account"] }),
    /unknown field/,
  );
  assert.ok(!source.includes("rejects a missing account"));
});

test("node checks every field grant before any mixed bulk write and preserves required private values", async (t) => {
  const { run, start, request } = await fixture(t, "node", { required: true });
  run("migrate", "create", "baseline");
  run("migrate", "apply");
  await start();
  const value = "fixture-account";
  const items = ["First", "Second"].map((title) => ({ title, account: value }));
  assert.equal((await request(routes, "POST", "/bulk", { items })).status, 403);
  assert.equal((await request(authorized, "GET", "")).data.length, 0);
  assert.ok((await request(authorized, "POST", "", { title: "Missing" })).status >= 400);
  const batch = await request(authorized, "POST", "/bulk", { items });
  assert.equal(batch.status, 201);
  assert.ok(!batch.text.includes(value));
  const [first, second] = batch.data.map((r) => r.claimId);
  const update = await request(routes, "PATCH", "/bulk", {
    items: [
      { claimId: first, title: "Uncommitted" },
      { claimId: second, account: "invalid" },
    ],
  });
  assert.equal(update.status, 403);
  assert.equal((await request(routes, "GET", "/" + first)).data.title, "First", "reject partial batch");
  const single = await request(routes, "PATCH", "/" + first, { title: "Published" });
  assert.equal(single.status, 200);
  assert.ok(!single.text.includes(value));
  assert.ok((await request(authorized, "GET", "/" + first)).data.account === value);
});

for (const runtime of ["node", "go"])
  test(
    runtime +
      " field permissions cover generated reads, writes, lists, nested records and exports on " +
      driver,
    {
      skip: runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO,
      timeout: 180000,
    },
    async (t) => {
      const { go, run, request, start, env, root, workspace, server, database } = await fixture(t, runtime, {
        engine: driver,
      });
      const directory = require("../gui/admin").catalogue(
        fs.realpathSync(root),
        workspace.read({ recordAccess: true }).design,
        "/api/v1",
      );
      const child = directory.modules.find((group) => group.name === "claim/note");
      assert.ok(child?.idField && child.recordParent?.field && child.base.startsWith("/api/v1/claims/"));
      if (go || driver === "sqlite") {
        if (["sqlite", "postgres"].includes(driver)) run("migrate", "create", "baseline");
        run("migrate", "apply");
      } else {
        require("node:child_process").execFileSync(process.execPath, ["src/db.js", "migrate"], {
          cwd: root,
          env,
          stdio: "pipe",
        });
      }
      await start();
      const problems = [];
      const expect = (ok, reason) => {
        if (!ok) problems.push(reason);
      };
      for (const module of directory.modules) {
        expect(
          module.fields.every((f) => !Object.hasOwn(classified, f.name)),
          "reject public editor fields",
        );
        expect(
          module.writeOnly.length === Object.keys(classified).length,
          "preserve protected editor inputs",
        );
      }
      if (!go) {
        const spec = await (await fetch(server.origin() + "/docs.json")).json();
        const schemas = spec.components.schemas;
        for (const name of ["Claim", "Note"])
          for (const key of Object.keys(classified)) {
            expect(
              !Object.hasOwn(schemas[name]?.properties || {}, key),
              "reject " + name + " read projection",
            );
            for (const action of ["Create", "Update"]) {
              const input = schemas[action + name + "Request"]?.properties?.[key];
              expect(
                input?.writeOnly && !Object.hasOwn(input, "example"),
                "reject " + name + " public examples",
              );
            }
          }
      }
      const record = {
        account: randomBytes(14).toString("hex") + "A987",
        shortCode: "Q5XT",
        memo: randomBytes(18).toString("hex"),
        withheld: randomBytes(20).toString("hex"),
      };
      const safe = (text) => !Object.values(record).some((value) => text.includes(value));
      const masked = (data, list) =>
        data?.account === "****A987" &&
        data.shortCode === "****" &&
        !Object.hasOwn(data, "withheld") &&
        (list ? !Object.hasOwn(data, "memo") : data.memo === "****");
      const visible = (data, list) =>
        Object.keys(record).every((k) =>
          list && k === "memo" ? !Object.hasOwn(data, k) : data[k] === record[k],
        );
      const check = async (path, idField, label, parent) => {
        const input = { title: label, ...record, ...(parent && { [child.recordParent.field]: parent }) };
        const created = await request(authorized, "POST", path, input);
        assert.equal(created.status, 201, "authorized create " + label);
        expect(safe(created.text), label + " create response");
        const id = created.data[idField];
        assert.ok(id, "missing " + idField);
        const item = path + "/" + id;
        const full = await request(authorized, "GET", item);
        assert.equal(full.status, 200, "authorized detail " + label);
        expect(visible(full.data, false), label + " authorized detail");
        const limited = await request(routes, "GET", item);
        assert.equal(limited.status, 200, "limited detail " + label);
        expect(
          limited.data.title === label && masked(limited.data, false) && safe(limited.text),
          label + " masked detail",
        );
        const writer = await request([...routes, write], "GET", item);
        expect(
          writer.status === 200 && masked(writer.data, false) && safe(writer.text),
          label + " write grant alone",
        );
        const wildcard = await request([...routes, "*"], "GET", item);
        expect(
          wildcard.status === 200 && masked(wildcard.data, false) && safe(wildcard.text),
          label + " wildcard read",
        );
        for (const permissions of [routes, authorized]) {
          const list = await request(permissions, "GET", path);
          assert.equal(list.status, 200, "list " + label);
          const found = list.data.find((row) => row[idField] === id);
          expect(
            found?.title === label &&
              (permissions === routes ? masked(found, true) && safe(list.text) : visible(found, true)),
            label + " " + (permissions === routes ? "masked" : "authorized") + " list",
          );
        }
        const sort = await request(routes, "GET", path + "?sort=account");
        expect(sort.status >= 400 && safe(sort.text), label + " disallow protected sorting");
        const denied = await request([...routes, read], "POST", path, input);
        expect(
          denied.status === 403 && safe(denied.text),
          label + " reject restricted create without write grant",
        );
        return item;
      };
      const item = await check("", "claimId", "Parent");
      await check(child.base.slice("/api/v1/claims".length), child.idField, "Child", item.slice(1));
      const invalid = await request(routes, "PATCH", item, { account: "other" });
      expect(invalid.status === 403 && safe(invalid.text), "reject unauthorized restricted change");
      const broad = await request([...routes, "*"], "PATCH", item, { account: "other" });
      expect(broad.status === 403 && safe(broad.text), "reject wildcard restricted change");
      const changed = await request(routes, "PATCH", item, { title: "Published" });
      expect(changed.status === 200 && safe(changed.text), "limited public-only update");
      const final = await request(authorized, "GET", item);
      expect(
        final.data?.title === "Published" && visible(final.data, false),
        "preserve protected values on partial patch",
      );
      const replacement = await request([...routes, write], "PATCH", item, { account: "replacement-A987" });
      expect(
        replacement.status === 200 &&
          safe(replacement.text) &&
          !replacement.text.includes("replacement-A987"),
        "authorized write response",
      );
      expect(
        (await request(authorized, "GET", item)).data?.account === "replacement-A987",
        "saved authorized change",
      );
      const output = await request(authorized, "GET", go ? "/export" : item + "/audit/export");
      expect(
        output.status === 200 && safe(output.text) && !output.text.includes("replacement-A987"),
        "export redaction",
      );
      const inspect = (logs) => {
        expect(
          logs.length > 0 && safe(JSON.stringify(logs)) && !JSON.stringify(logs).includes("replacement-A987"),
          "audit protection",
        );
      };
      if (database?.audit) {
        const events = await database.audit(item.slice(1), inspect);
        assert.ok(events.length > 0, "saved event");
      } else {
        const query = go
          ? "SELECT event FROM kp_audit"
          : "SELECT payload FROM kp_documents WHERE collection='auditLog'";
        if (driver === "postgres") inspect(await database.sql(query, [], "kp_workflow"));
        else {
          const db = new (require("node:sqlite").DatabaseSync)(env.DATABASE_URL, { readOnly: true });
          try {
            inspect(db.prepare(query).all());
          } finally {
            db.close();
          }
        }
      }
      assert.deepEqual(problems, []);
    },
  );

test(
  "browser protects classified create, partial edit and replacement in the signed-in console",
  {
    skip: process.env.KP_FIELD_BROWSER !== "1",
    timeout: 120000,
  },
  async (t) => {
    const { browserType } = require("./browser/fixture-engine.cjs");
    const { randomUUID } = require("node:crypto");
    const delay = require("node:timers/promises").setTimeout;
    const { root, env, run, after } = await fixture(t, "node", { required: true });
    run("migrate", "create", "baseline");
    run("migrate", "apply");
    const prior = process.env;
    process.env = { ...env };
    let browser, session, host, revision, running;
    const output = t.mock.method(console, "log", (message) => {
      const id = String(message).match(/#project=([a-f0-9-]+)/);
      if (id) session = id[1];
    });
    after(async () => {
      try {
        await browser?.close();
        if (running) {
          const id = randomUUID();
          await action("operations", "stop", { id, confirmed: true });
          for (let i = 0; i < 100; i++) {
            const job = (await action("operations", "status")).runs.find((r) => r.id === id);
            if (job?.finished) {
              assert.equal(job.status, "Passed", "stop fixture");
              break;
            }
            await delay(100);
          }
        }
      } finally {
        if (host) await new Promise((resolve) => host.close(resolve));
        process.env = prior;
      }
    });
    host = await require("../gui/server")({ port: 0, project: fs.realpathSync(root) });
    output.mock.restore();
    assert.ok(session);
    const origin = "http://127.0.0.1:" + host.address().port;
    async function action(route, verb, body = {}) {
      const request = () => fetch(origin + "/" + route, {
        method: "POST",
        headers: { origin, "content-type": "application/json", "x-kimepop-session": session },
        body: JSON.stringify({ action: verb, revision, ...body }),
      });
      // Closing the editor can leave a refresh in flight. Only retry the
      // host's explicit pre-dispatch rejection, preserving the same stop ID.
      let res = await request();
      const deadline = Date.now() + 10000;
      while (res.status === 409 && ["activity", "stop", "status"].includes(verb) && Date.now() < deadline) {
        assert.equal(await res.text(), "The console is busy. Wait for the current task to finish before trying again.");
        await delay(100);
        res = await request();
      }
      assert.equal(res.status, 200, route + " " + verb);
      return res.json();
    }
    revision = (await action("project")).revision;
    const id = randomUUID();
    await action("operations", "start", { id, confirmed: true });
    running = true;
    let address;
    for (let i = 0; i < 180; i++) {
      const state = await action("operations", "status");
      const job = state.runs.find((r) => r.id === id);
      if (job?.finished) {
        assert.equal(job.status, "Passed", job.message);
        assert.equal(state.server.status, "Running");
        address = state.server.origin;
        break;
      }
      await delay(250);
    }
    assert.ok(address);
    const token = signed.sign({ userId: "browser", permissions: authorized }, env.JWT_SECRET, {
      expiresIn: "5m",
    });
    await action("admin", "bearer", { token });
    const verify = async (title, expected) => {
      const res = await fetch(address + "/api/v1/claims", { headers: { authorization: "Bearer " + token } });
      assert.equal(res.status, 200);
      const rows = (await res.json()).data;
      assert.equal(rows.length, 1);
      assert.ok(rows[0].title === title && rows[0].account === expected, "saved field values");
    };
    browser = await browserType.launch();
    const page = await browser.newPage({
      viewport: { width: 1440, height: 920 },
      colorScheme: "light",
      reducedMotion: "reduce",
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.name));
    page.setDefaultTimeout(10000);
    const click = (name, owner = page) => owner.getByRole("button", { name, exact: true }).first().click();
    const dialog = page.locator("dialog[open]").last();
    const field = (name) => dialog.getByLabel(name, { exact: true });
    const first = randomBytes(12).toString("hex"),
      next = randomBytes(12).toString("hex");
    const privateValues = [first, next, token];
    const check = async () => {
      const source = await page.evaluate(
        () => document.body.innerText + JSON.stringify(localStorage) + JSON.stringify(sessionStorage),
      );
      for (const value of privateValues) assert.ok(!source.includes(value), "private echo");
    };
    const fill = async (value) =>
      field("account").evaluate((el, v) => {
        el.value = v;
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }, value);
    await page.goto(origin + "/?view=records&module=claim#project=" + session).catch(() => {
      throw Error("open test console");
    });
    await click("Add record");
    assert.equal(await dialog.locator("input[type=password]").count(), 4);
    assert.ok(await field("account").evaluate((e) => e.required && e.autocomplete === "off"));
    await dialog.getByText(/Restricted fields need separate permission/).waitFor();
    await field("title").fill("Local claim");
    for (const [width, height, mode, forced] of [
      [1440, 920, "light", false],
      [768, 810, "dark", false],
      [320, 500, "dark", false],
      [320, 500, "light", true],
    ]) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: mode, forcedColors: forced ? "active" : "none" });
      await page.evaluate(
        (on) => (document.documentElement.style.fontSize = on ? "200%" : ""),
        width === 320,
      );
      await field("account").focus();
      await field("account").scrollIntoViewIfNeeded();
      const layout = await dialog.evaluate((box) => {
        const issues = [];
        if (document.documentElement.scrollWidth > innerWidth + 1 || box.scrollWidth > box.clientWidth + 1)
          issues.push("width");
        const active = document.activeElement;
        if (active.type !== "password") issues.push("focus");
        const r = active.getBoundingClientRect();
        if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1)
          issues.push("viewport");
        for (const el of box.querySelectorAll("button,header,footer,p,label,input")) {
          if (!el.clientWidth) continue;
          const s = getComputedStyle(el);
          if (
            new Set([s.borderTopWidth, s.borderLeftWidth, s.borderBottomWidth, s.borderRightWidth]).size !== 1
          )
            issues.push("outline " + el.tagName);
          if (el.tagName !== "INPUT" && el.scrollWidth > el.clientWidth + 1)
            issues.push("clip " + el.tagName);
        }
        const buttons = [...box.querySelectorAll("footer button")].map((el) => el.getBoundingClientRect());
        if (
          buttons.length === 2 &&
          buttons[0].top === buttons[1].top &&
          buttons[0].height !== buttons[1].height
        )
          issues.push("peers");
        return [...new Set(issues)];
      });
      if (env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(env.KP_EVIDENCE, "classified-" + width + "-" + (forced ? "forced" : mode) + ".png"),
        });
      assert.deepEqual(layout, [], "editor layout " + width + " " + mode + " " + layout.join(","));
      await page.keyboard.press("Tab");
      assert.ok(await dialog.evaluate((e) => e.contains(document.activeElement)));
    }
    await page.evaluate(() => (document.documentElement.style.fontSize = ""));
    await page.setViewportSize({ width: 1300, height: 800 });
    await page.emulateMedia({ forcedColors: "none" });
    await fill(first);
    await check();
    await click("Create record", dialog);
    await page.getByText("Local claim", { exact: true }).first().waitFor();
    await verify("Local claim", first);
    await check();
    await click("Edit record");
    assert.ok(!(await field("account").inputValue()));
    await field("title").fill("Updated claim");
    await click("Save record", dialog);
    await page.getByText("Updated claim", { exact: true }).first().waitFor();
    await verify("Updated claim", first);
    await click("Edit record");
    await fill(next);
    await click("Save record", dialog);
    await page.getByRole("dialog", { name: "Replace protected values" }).waitFor();
    await check();
    await page.keyboard.press("Escape");
    assert.ok((await field("account").inputValue()) === next);
    await verify("Updated claim", first);
    await click("Save record", dialog);
    await click("Replace values", dialog);
    await dialog.waitFor({ state: "hidden" });
    await verify("Updated claim", next);
    await check();
    const log = JSON.stringify(await action("admin", "activity"));
    for (const value of privateValues) assert.ok(!log.includes(value), "private audit echo");
    assert.deepEqual(errors, []);
  },
);
