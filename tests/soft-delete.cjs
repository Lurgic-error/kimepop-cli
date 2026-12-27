// Private, freshly generated services. No supplied connection or login.
// KP_SOFT_DELETE_DB opts in to one isolated network engine at a time.
const assert = require("node:assert/strict");
const test = require("node:test");
const { service, sample } = require("./fixtures/workflow-service.cjs");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const { normalizeSpec, specFileBody } = require("../utils/spec");
const driver = process.env.KP_SOFT_DELETE_DB || "sqlite";
assert.ok(["sqlite", "postgres", "mysql", "mongodb"].includes(driver));
function resources(t) {
  const closes = [];
  t.after(async () => {
    let failure;
    for (const close of closes)
      try {
        await close();
      } catch (error) {
        failure ??= error;
      }
    if (failure) throw failure;
  });
  return { after: (fn) => closes.unshift(fn), diagnostic: (value) => t.diagnostic(value) };
}
async function database(t, runtime) {
  if (driver === "sqlite") return;
  if (driver === "postgres") {
    const db = await require("./fixtures/private-postgres.cjs")(t);
    t.diagnostic(db.version);
    await db.sql("CREATE DATABASE kp_workflow");
    return db;
  }
  return require("./fixtures/workflow-database.cjs")(t, driver, runtime);
}
const configure = (mod, enabled = false) => {
  mod.fields = [{ name: "title", type: "string", required: true, array: false, arg: "" }];
  mod.statuses = [];
  if (enabled) mod.behavior = { softDelete: true };
  else delete mod.behavior;
};
async function audits(api, runtime, id, fixture) {
  if (fixture?.audit) {
    let rows;
    await fixture.audit(id, (events) => {
      rows = events;
    });
    return rows;
  }
  if (driver === "postgres") {
    const sql =
      runtime === "go"
        ? "SELECT event FROM kp_audit WHERE id=$1"
        : "SELECT payload AS event FROM kp_documents WHERE payload::jsonb->>'entityId'=$1";
    return (await fixture.sql(sql, [id], "kp_workflow")).map(({ event }) =>
      typeof event === "string" ? JSON.parse(event) : event,
    );
  }
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(api.env.DATABASE_URL, { readOnly: true });
  try {
    const sql =
      runtime === "go"
        ? "SELECT event FROM kp_audit WHERE id=?"
        : "SELECT payload AS event FROM kp_documents WHERE json_extract(payload,'$.entityId')=?";
    return db
      .prepare(sql)
      .all(id)
      .map(({ event }) => JSON.parse(event));
  } finally {
    db.close();
  }
}
async function recoveryCopy(api) {
  // The same two-phase operations used by Backups & restore. Authorize
  // only the fixture's stopped SQLite database, never an external path.
  const root = api.root;
  const stateDir = path.join(path.dirname(root), "reviewed-copy");
  fs.mkdirSync(stateDir, { mode: 0o700 });
  const read = () => api.workspace.read();
  const ctx = { root, stateDir, read, busy: () => false };
  const settings = require("../gui/settings")(ctx);
  const database = require("../gui/database")({
    ...ctx,
    settings,
    env: () => ({ ...settings.env(), DATABASE_URL: api.env.DATABASE_URL }),
  });
  const send = (action, extra) => database.handle({ action, revision: settings.snapshot().revision, ...extra });
  const commit = (plan) => send("commit", { id: plan.id, confirmed: true });
  const saved = await commit(await send("prepare", { operation: "backup" }));
  const restored = await commit(
    await send("prepare", { operation: "restore", backup: saved.id, target: "rehearsal" }),
  );
  const checked = await send("verify-copy", { id: restored.id, source: read().revision });
  assert.equal(checked.bytes, "match");
  return path.join(stateDir, restored.id + ".db");
}
async function archiveContract(api, enabled) {
  const response = await fetch(api.server.origin() + "/openapi.json", { redirect: "error" });
  assert.equal(response.status, 200);
  const doc = await response.json();
  const route = doc.paths["/api/v1/claims/{claimId}/archive"].patch;
  const body = route.requestBody.content["application/json"].schema;
  const content = body.$ref ? doc.components.schemas[body.$ref.split("/").at(-1)] : body;
  const cases = content.oneOf || [content];
  assert.ok(cases.some((s) => s.properties?.reason));
  const removal = cases.filter((s) => s.properties?.trashReason);
  assert.equal(removal.length, enabled ? 1 : 0);
  if (enabled) {
    assert.deepEqual(removal[0].required.sort(), ["trashReason", "version"]);
    assert.equal(removal[0].additionalProperties, false);
  }
}
test("node raw softDelete declarations normalize and keep the opt-in during serialization", () => {
  const raw = { name: "claim", fields: { title: "string" }, softDelete: true };
  const spec = normalizeSpec(raw);
  assert.equal(spec.softDelete, true);
  assert.equal(specFileBody(spec).softDelete, true);
  assert.equal(normalizeSpec(specFileBody(spec)).softDelete, true);
  for (const patch of [
    { statuses: ["active", "archived"] },
    { softDelete: "true" },
    { actions: ["find", "list", "archive"] },
    { fields: { number: { type: "sequence" } } },
    { domain: "iam" },
  ])
    assert.throws(() => normalizeSpec({ ...raw, ...patch }));
});

for (const runtime of ["node", "go"]) {
  const skip = process.env.KP_OPERATIONS_LIVE !== "1" || (runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO);
  test(
    runtime + " ordinary archive rejects trash-only intent and restoration stays reversible",
    { skip, timeout: 300000 },
    async (t) => {
      const owned = resources(t);
      const api = await service(owned, runtime, (mod) => configure(mod));
      owned.after(() => api.workspace.console.close());
      await archiveContract(api, false);
      const call = (method, suffix = "", body) => api.request("owner", method, suffix, body);
      const created = await call("POST", "", { title: "Example" });
      assert.equal(created.code, 201);
      const id = "/" + created.data.claimId;
      const reason = "Move to trash";
      const invalid = await call("PATCH", id + "/archive", { version: 1, trashReason: reason });
      assert.ok([400, 422].includes(invalid.code), "Unsupported removal must return a client error");
      assert.equal((await call("GET", id)).data.version, 1);
      const archived = await call("PATCH", id + "/archive", { version: 1, reason });
      assert.equal(archived.code, 200);
      assert.equal(archived.data.isArchived, true);
      assert.equal(archived.data.archiveReason, reason);
      assert.ok(!archived.data.metadata?.kimepopTrash);
      const restored = await call("PATCH", id + "/restore", { version: 2 });
      assert.equal(restored.code, 200);
      assert.equal(restored.data.isArchived, false);
      assert.equal(restored.data.title, "Example");
      assert.ok(!restored.data.metadata?.kimepopTrash);
    },
  );

  test(runtime + " stateless business module saves softDelete and rejects unsupported combinations", async () => {
    const { plan } = await import("../gui/web/design.mjs");
    const design = await sample(runtime);
    const module = design.modules[0];
    configure(module, true);
    const model = plan(design);
    assert.equal(model.modules[0].behavior.softDelete, true);
    module.statuses = ["draft", "active"];
    assert.equal(plan(design).modules[0].behavior.softDelete, true);
    module.behavior.transitions = { draft:["active"], active:[] };
    assert.throws(() => plan(design), /trash|softDelete|recoverable removal/i);
    delete module.behavior.transitions;
    module.statuses.push("archived");
    assert.throws(() => plan(design), /trash|softDelete|recoverable removal/i);
    module.statuses = [];
    module.behavior.actions = ["list", "find", "archive"];
    assert.throws(() => plan(design), /trash|softDelete|recoverable removal/i);
    delete module.behavior.actions;
    module.behavior.softDelete = "true";
    assert.throws(() => plan(design), /trash|softDelete|recoverable removal/i);
  });
  test(
    runtime + " batched service generation keeps trash opt-in local to one business module",
    { skip, timeout: 180000 },
    async (t) => {
      const { plan } = await import("../gui/web/design.mjs");
      const design = await sample(runtime);
      configure(design.modules[0], true);
      const model = plan(design);
      model.modules.push({ name: "neighbor", domain: "", statuses: "", fields: "label:string!" });
      const cwd = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-removal-"));
      t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
      const env = require("../scripts/verify-gui.cjs").testEnvironment(process.env, cwd);
      const cli =
        runtime === "go" ? [process.env.KIMEPOP_GUI_TEST_GO] : [process.execPath, require.resolve("../bin/cli")];
      execFileSync(cli[0], [...cli.slice(1), "build-service"], {
        cwd,
        env,
        stdio: "pipe",
        input: JSON.stringify(model),
      });
      const project = require("../gui/project")(path.join(cwd, design.name), cli);
      t.after(() => project.console.close());
      const modules = project.read().design.modules;
      assert.equal(modules.find((m) => m.name === "claim").behavior.softDelete, true);
      assert.ok(!modules.find((m) => m.name === "neighbor").behavior?.softDelete);
    },
  );
  test(
    runtime + " reviewed removal upgrade keeps authored files and refuses stale handlers",
    { skip, timeout: 400000 },
    async (t) => {
      const owned = resources(t);
      const api = await service(owned, runtime, (mod) => configure(mod));
      const { root, workspace, run } = api;
      owned.after(() => workspace.console.close());
      const call = (method, suffix = "", body) => api.request("owner", method, suffix, body);
      const active = (await call("POST", "", { title: "Original active" })).data.claimId;
      const historical = (await call("POST", "", { title: "Original archived" })).data.claimId;
      assert.equal(
        (await call("PATCH", "/" + historical + "/archive", { version: 1, reason: "Move to trash" })).code,
        200,
      );
      await api.server.stop();
      const go = runtime === "go";
      const dir = path.join(root, go ? "internal/modules/claim" : "src/modules/claim");
      const file = path.join(dir, go ? "claim.spec.json" : "claim.spec.js");
      const core = path.join(
        root,
        go ? "internal/application/write.go" : "src/core/builders/buildMakeRepository.js",
      );
      const authored = path.join(dir, go ? "hooks.go" : "use-cases/findClaim.js");
      const text = fs.readFileSync(authored, "utf8") + "\n// Reviewed local note.\n";
      fs.writeFileSync(authored, text);
      const actual = fs.readFileSync(core, "utf8");
      const stale = actual.replaceAll("kimepopTrash", "priorMarker");
      fs.writeFileSync(core, stale);
      const desired = () => {
        const state = workspace.read();
        state.design.modules[0].behavior = { ...state.design.modules[0].behavior, softDelete: true };
        return state;
      };
      const changes = () => {
        const s = desired();
        return workspace.review(s.revision, s.design);
      };
      const original = fs.readFileSync(file);
      await assert.rejects(changes, /Upgrade framework/);
      assert.ok(fs.readFileSync(file).equals(original));
      const s = workspace.read();
      const review = await workspace.review(s.revision, s.design, "upgrade");
      assert.ok(review.files.some((f) => f.path === path.relative(root, core)));
      workspace.apply(review.id);
      assert.equal(fs.readFileSync(core, "utf8"), actual);
      const proposed = await changes();
      assert.ok(proposed.files.some((f) => f.path === path.relative(root, file)));
      workspace.apply(proposed.id);
      assert.equal(workspace.read().design.modules[0].behavior.softDelete, true);
      const altered = workspace.read();
      delete altered.design.modules[0].behavior.softDelete;
      await assert.rejects(() => workspace.review(altered.revision, altered.design), /Restore records in trash/);
      const saved = fs.readFileSync(file);
      fs.writeFileSync(core, stale);
      for (const args of [["generate"], ["generate", "claim"], ["m", "neighbor", "-f", "name:string!"]]) {
        assert.throws(
          () => run(...args),
          (err) => /kimepop(?:-go)? upgrade/.test(String(err.stderr)),
        );
        assert.ok(fs.readFileSync(file).equals(saved));
        assert.ok(!fs.existsSync(path.join(dir, "../neighbor")));
      }
      fs.writeFileSync(core, actual);
      run("generate");
      assert.equal(fs.readFileSync(authored, "utf8"), text);
      await api.server.start(workspace.read().design, "test", new AbortController().signal, []);
      await archiveContract(api, true);
      const rows = (await call("GET", "?includeArchived=true")).data;
      assert.equal(rows.length, 2);
      const ordinary = rows.find((r) => r.claimId === historical);
      assert.equal(ordinary.isArchived, true);
      assert.equal(ordinary.archiveReason, "Move to trash");
      assert.ok(!ordinary.metadata?.kimepopTrash);
      const removed = await call("PATCH", "/" + active + "/archive", {
        version: 1,
        trashReason: "Upgraded module",
      });
      assert.equal(removed.code, 200);
      assert.equal(removed.data.metadata.kimepopTrash, 2);
      for (const [id, title] of [
        [active, "Original active"],
        [historical, "Original archived"],
      ]) {
        const restored = await call("PATCH", "/" + id + "/restore", { version: 2 });
        assert.equal(restored.code, 200);
        assert.equal(restored.data.claimId, id);
        assert.equal(restored.data.title, title);
        assert.ok(!restored.data.metadata?.kimepopTrash);
      }
      await api.server.stop();
      if (!go) {
        const handler = path.join(dir, "controllers/archiveClaim.js");
        const note = fs.readFileSync(handler, "utf8") + "\n// Custom archive policy.\n";
        fs.writeFileSync(handler, note);
        assert.throws(
          () => run("generate", "claim"),
          (err) => /authored/i.test(String(err.stderr)),
        );
        assert.equal(fs.readFileSync(handler, "utf8"), note);
      }
    },
  );
  test(runtime + " trash preserves simple status and ordinary archives retain reset semantics",
    {skip, timeout:400000}, async t => {
      const owned = resources(t);
      const db = await database(owned, runtime);
      const api = await service(owned, runtime, mod => {
        configure(mod, true);
        mod.statuses = ["draft","active"];
      }, db);
      owned.after(() => api.workspace.console.close());
      const request = (method, path, body) => api.request("owner",method,path,body);
      const start = await request("POST","",{title:"Reviewed"});
      assert.equal(start.code,201);
      const id = "/" + start.data.claimId;
      const patch = (action,body) => request("PATCH",id + "/" + action,body);
      const active = await patch("status",{version:1,status:"active",reason:"Ready"});
      assert.equal(active.code,200);
      assert.equal(active.data.status,"active");
      const trashed = await patch("archive",{version:2,trashReason:"Correction"});
      assert.equal(trashed.code,200);
      assert.equal(trashed.data.metadata.kimepopTrash,3);
      await api.server.stop();
      await api.server.start(api.design,"test",new AbortController().signal,[]);
      assert.ok([409,422].includes((await patch("restore",{version:2})).code));
      const restored = await patch("restore",{version:3});
      assert.equal(restored.code,200);
      assert.equal(restored.data.status,"active");
      assert.equal(restored.data.version,4);
      assert.equal((await request("GET",id)).data.status,"active");
      const archived = await patch("archive",{version:4,reason:"Ordinary archive"});
      assert.equal(archived.code,200);
      assert.ok(!archived.data.metadata?.kimepopTrash);
      const ordinary = await patch("restore",{version:5});
      assert.equal(ordinary.code,200);
      assert.equal(ordinary.data.status,"draft");
    });
  test(
    runtime + " protected removal survives restart, enforces grants and restores one identity",
    { skip, timeout: 400000 },
    async (t) => {
      const owned = resources(t);
      const db = await database(owned, runtime);
      const api = await service(owned, runtime, (mod) => configure(mod, true), db);
      owned.after(() => api.workspace.console.close());
      const saved = () => api.workspace.read({ recordAccess: true }).design.modules[0];
      assert.equal(saved().behavior.softDelete, true);
      const owner = (method, suffix = "", body) => api.request("owner", method, suffix, body);
      const created = await owner("POST", "", { title: "Active" });
      assert.equal(created.code, 201);
      const row = created.data.claimId,
        id = "/" + row;
      const body = { version: 1, trashReason: "Superseded" };
      const archive = (patch = {}) => owner("PATCH", id + "/archive", { ...body, ...patch });
      const bulk = await owner("PATCH", "/bulk/archive", { ids: [row], trashReason: "Invalid bulk removal" });
      assert.ok([400, 404, 422].includes(bulk.code), "Do not reinterpret bulk actions");
      assert.equal((await api.request("reader", "PATCH", id + "/archive", body, ["claim:read"])).code, 403);
      for (const patch of [
        { trashReason: " " },
        { trashReason: 3 },
        { reason: "ambiguous" },
        { version: undefined },
      ]) {
        const res = await archive(patch);
        assert.ok([400, 422].includes(res.code), "Invalid trash input returned " + res.code);
      }
      assert.equal((await archive({ version: 3 })).code, 409);
      assert.equal((await owner("GET", id)).data.version, 1);
      const [a, b] = await Promise.all([archive(), archive()]);
      assert.equal([a, b].filter((r) => r.code === 200).length, 1);
      const removed = [a, b].find((r) => r.code === 200).data;
      assert.equal(removed.isArchived, true);
      assert.equal(removed.metadata.kimepopTrash, 2);
      assert.equal(removed.archiveReason, "Superseded");
      assert.equal((await owner("GET")).data.length, 0);
      const all = async () => (await owner("GET", "?includeArchived=true")).data;
      assert.equal((await all())[0].metadata.kimepopTrash, 2);
      await api.server.stop();
      api.run("generate");
      const copy = !db && (await recoveryCopy(api));
      assert.equal(saved().behavior.softDelete, true);
      await api.server.start(api.design, "test", new AbortController().signal, []);
      const [reopened] = await all();
      assert.equal(reopened.claimId, row);
      assert.equal(reopened.metadata.kimepopTrash, 2);
      assert.equal(reopened.version, 2);
      assert.equal(
        (await api.request("reader", "PATCH", id + "/restore", { version: 2 }, ["claim:read"])).code,
        403,
      );
      const res = await owner("PATCH", id + "/restore", { version: 2 });
      assert.equal(res.code, 200);
      assert.equal(res.data.version, 3);
      assert.equal(res.data.claimId, row);
      assert.equal(res.data.isArchived, false);
      assert.ok(!res.data.metadata?.kimepopTrash);
      const active = await owner("GET", id);
      assert.equal(active.data.title, "Active");
      const events = await audits(api, runtime, row, db);
      assert.equal(
        events.filter((e) => (runtime === "go" ? e.metadata?.trash === "removed" : e.action.endsWith("_TRASHED")))
          .length,
        1,
      );
      assert.equal(
        events.filter((e) =>
          runtime === "go" ? e.metadata?.trash === "restored" : e.action.endsWith("_TRASH_RESTORED"),
        ).length,
        1,
      );
      const ordinary = await owner("PATCH", id + "/archive", { version: 3, reason: "Move to trash" });
      assert.equal(ordinary.code, 200);
      assert.ok(!ordinary.data.metadata?.kimepopTrash);
      assert.equal((await owner("DELETE", id, { version: 4, reason: "Permanent" })).code, 200);
      assert.deepEqual(await all(), []);
      if (!copy) return;
      await api.server.stop();
      api.env.DATABASE_URL = copy;
      await api.server.start(api.design, "test", new AbortController().signal, []);
      assert.equal((await all())[0].metadata.kimepopTrash, 2);
      assert.equal((await owner("PATCH", id + "/restore", { version: 2 })).code, 200);
      const recovered = await owner("GET", id);
      assert.equal(recovered.data.title, "Active");
      assert.equal(recovered.data.claimId, row);
      assert.equal(recovered.data.version, 3);
      assert.ok(!recovered.data.metadata?.kimepopTrash);
      t.diagnostic(
        "Verified stopped backup and independent restored copy, including trash marker and same-ID recovery.",
      );
    },
  );
  test(
    runtime + " trash respects archive reference restrictions and a failed removal writes no event",
    { skip, timeout: 300000 },
    async (t) => {
      const owned = resources(t);
      const db = await database(owned, runtime);
      const api = await service(
        owned,
        runtime,
        (m) => {
          configure(m, true);
          m.fields.push({
            name: "related",
            type: "ref",
            required: false,
            array: false,
            arg: "claim",
            options: { onArchive: "restrict" },
          });
        },
        db,
      );
      owned.after(() => api.workspace.console.close());
      const call = (method, suffix = "", body) => api.request("owner", method, suffix, body);
      const target = await call("POST", "", { title: "Target" });
      assert.equal(target.code, 201);
      const id = target.data.claimId;
      const inbound = await call("POST", "", { title: "Related", related: id });
      assert.equal(inbound.code, 201);
      const before = (await audits(api, runtime, id, db)).length;
      const rejected = await call("PATCH", "/" + id + "/archive", { trashReason: "Invalid", version: 1 });
      assert.ok([400, 409, 422].includes(rejected.code), "Expected an archive restriction");
      assert.equal((await call("GET", "/" + id)).data.version, 1);
      assert.equal((await audits(api, runtime, id, db)).length, before);
    },
  );
}

test("Node CLI rejects a new status-aware trash module before writing to a prior runtime", {
  skip: process.env.KP_OPERATIONS_LIVE !== "1", timeout: 180000,
}, async t => {
  const owned = resources(t);
  const { root, workspace, run, server } = await service(owned, "node", mod => configure(mod));
  owned.after(() => workspace.console.close());
  await server.stop();
  const lifecycle = path.join(root, "src/core/utils/removal.js");
  const original = fs.readFileSync(lifecycle, "utf8");
  fs.writeFileSync(lifecycle, original.replace("preservesStatus: true", "preservesStatus: false"));
  const add = () => run("m", "parcel", "-f", "label:string!", "-s", "draft,active",
    "--module-options", JSON.stringify({ softDelete: true }));
  const before = workspace.read().revision;
  assert.throws(add, err => /kimepop upgrade/.test(String(err.stderr)));
  assert.ok(!fs.existsSync(path.join(root, "src/modules/parcel")), "no orphaned module specification");
  assert.equal(workspace.read().revision, before);
  fs.writeFileSync(lifecycle, original);
  add();
  const parcel = workspace.read().design.modules.find(m => m.name === "parcel");
  assert.equal(parcel.behavior.softDelete, true);
  assert.deepEqual(parcel.statuses, ["draft", "active"]);
});
