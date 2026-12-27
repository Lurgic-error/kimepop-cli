const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { describeBehavior, patchBehavior } = require("../gui/domain-project");
const { validateBehavior } = require("../gui/web/domain.mjs");
const { sample, generate } = require("./fixtures/workflow-service.cjs");
const disposableService = require("./fixtures/related-rules.cjs");
const skip = process.env.KP_OPERATIONS_LIVE !== "1" || !process.env.KIMEPOP_GUI_TEST_GO;
const features = () => ({
  exportFields: ["evidence", "quantity"],
  files: true,
  unarchive: true,
  publication: true,
});
const configure = (m) => {
  m.statuses = ["draft", "published", "archived"];
  m.behavior = features();
};
const publication = {
  publish: { method: "", path: "", from: ["draft"], to: ["published"], event: "PUBLISHED" },
  unpublish: { method: "", path: "", from: ["published"], to: ["draft"], event: "UNPUBLISHED" },
};

for (const runtime of ["go", "node"]) test((runtime === "go" ? "Go" : "Node.js") + " module designs expose the CLI document options and enumerate the protected routes", async () => {
  const { commands, plan } = await import("../gui/web/design.mjs");
  const { optionsFor } = await import("../gui/web/project-report.mjs");
  const design = await sample(runtime);
  const [m] = design.modules;
  configure(m);
  for (const db of ["sqlite", "mysql", "postgres", "mongodb"]) {
    design.database = design.nodeDatabase = db;
    validateBehavior(m, runtime + ":" + db);
    const argv = commands(plan(design)).find((a) => a.includes("--module-options"));
    assert.deepEqual(JSON.parse(argv[argv.indexOf("--module-options") + 1]), features());
  }
  const ops = optionsFor(m).operations;
  for (const name of [
    "export",
    "uploadFile",
    "listFiles",
    "downloadFile",
    "deleteFile",
    "publish",
    "unpublish",
    "unarchive",
  ])
    assert.equal(ops.filter((op) => op === name).length, 1, name);
});

test("reject unsupported, empty, conditional or private document options before generation", async () => {
  const [m] = (await sample("go")).modules;
  configure(m);
  const validate = (p) => validateBehavior({ ...m, ...p }, "go:sqlite");
  assert.throws(() => validateBehavior(m, "unknown:sqlite"), /service/);
  assert.throws(() => validate({ domain: "iam" }), /identity|IAM/);
  for (const key of ["files", "unarchive", "publication"])
    for (const value of [false, null, 1, "yes"])
      assert.throws(() => validate({ behavior: { [key]: value } }));
  for (const exportFields of [[], ["missing"], ["quantity", "quantity"], "evidence", null])
    assert.throws(() => validate({ behavior: { exportFields } }), /column|export/i);
  for (const f of [
    { array: true },
    { type: "json" },
    { type: "actor" },
    { type: "object" },
    { type: "secret" },
    { type: "money" },
    { inputOnly: true },
    { options: { inList: false } },
    { options: { visibleWhen: {} } },
    { classification: "restricted" },
    { options: { readPermission: "claim:private" } },
  ])
    assert.throws(
      () => validate({ fields: m.fields.map((x) => (x.name === "quantity" ? { ...x, ...f } : x)) }),
      /column|export/i,
    );
  for (const locks of ["lockedColumns", "lockedIndexes"])
    assert.throws(() => validate({ [locks]: ["quantity"] }), /column|export/i);
  for (const [key, dependency] of [
    ["files", "Find"],
    ["unarchive", "Restore"],
    ["exportFields", "List"],
  ])
    assert.throws(
      () => validate({ behavior: { [key]: features()[key], actions: ["create"] } }),
      new RegExp(dependency, "i"),
    );
  for (const statuses of [[], ["draft", "active"], ["published", "draft"]])
    assert.throws(() => validate({ statuses }), /draft|published/);
  assert.throws(() => validate({ behavior: { publication: true, initialStatus: "published" } }), /draft/);
  assert.throws(
    () => validate({ behavior: { publication: true, customActions: { publish: {} } } }),
    /publish/,
  );
  assert.throws(
    () =>
      validate({
        behavior: { publication: true, transitions: { draft: [], published: ["draft"], archived: [] } },
      }),
    /transition|publish/,
  );
});

test("record files cannot bypass incompatible lifecycle settings or repeat the managed file flag", async () => {
  const { field, commands, plan } = await import("../gui/web/design.mjs");
  const d = await sample("go");
  const [m] = d.modules;
  m.statuses = [];
  m.behavior = { softDelete: true, files: true };
  assert.throws(() => plan(d), /Trash/);
  m.behavior = { files: true, recordScope: "register", actions: ["find", "list", "create"] };
  assert.throws(() => plan(d), /register/i);
  m.behavior = { files: true };
  m.fields.push(field("documentCopy", "document"));
  const command = commands(plan(d)).find((a) => a.includes("--module-options"));
  assert.equal(command.includes("--files"), false);
  assert.equal(JSON.parse(command[command.indexOf("--module-options") + 1]).files, true);
});

test("existing Go document settings round-trip without owning authored actions or weakening file and publication locks", async () => {
  const design = await sample("go"),
    [mod] = design.modules;
  configure(mod);
  delete mod.behavior;
  const spec = {
    name: "claim",
    statuses: mod.statuses,
    initialStatus: "draft",
    fields: { evidence: { type: "string" }, quantity: { type: "integer" } },
    lockPublished: true,
    customActions: structuredClone(publication),
    files: true,
    exportFields: ["evidence", "quantity"],
    unarchive: true,
  };
  describeBehavior(spec, mod, design);
  assert.deepEqual(mod.behavior, features());
  const next = structuredClone(mod);
  const original = structuredClone(spec);
  assert.equal(patchBehavior({ mod, spec }, next, spec.fields), false);
  assert.deepEqual(spec, original);
  for (const key of ["files", "publication"]) {
    const edit = structuredClone(next);
    delete edit.behavior[key];
    assert.throws(() => patchBehavior({ mod, spec }, edit, spec.fields), /publication|file/i);
  }
  next.behavior.exportFields.reverse();
  delete next.behavior.unarchive;
  patchBehavior({ mod, spec }, next, spec.fields);
  assert.deepEqual(spec.exportFields, ["quantity", "evidence"]);
  assert.equal(spec.unarchive, undefined);
  assert.deepEqual(spec.customActions, publication);
  const custom = structuredClone(original);
  custom.customActions.publish.permission = "claim:approve";
  const protectedModule = { ...mod, behavior: undefined };
  describeBehavior(custom, protectedModule, design);
  assert.equal(protectedModule.behavior?.publication, undefined);
  assert.ok(protectedModule.lockedViews.includes("workflow"));
  assert.throws(
    () =>
      patchBehavior(
        { mod: protectedModule, spec: custom },
        { ...protectedModule, behavior: features() },
        custom.fields,
      ),
    /source|publish|workflow/,
  );
  assert.equal(custom.customActions.publish.permission, "claim:approve");
});

test("document grants count during cross-service design import", async () => {
  const { stageImport, combineDesigns } = await import("../gui/web/design-import.mjs");
  const first = await sample("go");
  configure(first.modules[0]);
  const other = await sample("node");
  other.name = "warehouse";
  other.modules[0].name = "dispatch";
  other.modules[0].statuses = [];
  for (const name of ["export", "publish", "uploadFile"]) {
    other.modules[0].behavior = { permissions: { read: "claim:" + name } };
    const inputs = [first, other].map((d) => stageImport(JSON.stringify(d)));
    assert.throws(() => combineDesigns(inputs, {}), /overlaps/);
  }
});

test("document source review rejects browser lock removal before any save", async () => {
  const design = await sample("go"),
    [mod] = design.modules;
  mod.statuses = [];
  delete mod.behavior;
  for (const restrictions of [
    { inList: false },
    { readPermission: "claim:readRestricted" },
    { mask: "last4" },
    { inputOnly: true },
    { classification: "restricted" },
  ]) {
    const fields = { quantity: { type: "integer", ...restrictions }, evidence: { type: "string" } };
    const spec = { name: "claim", fields },
      original = structuredClone(spec);
    const current = structuredClone(mod);
    describeBehavior(spec, current, design);
    assert.throws(
      () =>
        patchBehavior({ mod: current, spec }, { ...mod, behavior: { exportFields: ["quantity"] } }, fields),
      /export|column/i,
    );
    assert.deepEqual(spec, original);
  }
});

for (const runtime of ["go", "node"]) test(
  (runtime === "go" ? "Go " : "Node.js ") +
    (process.env.KP_RELATED_DB || "sqlite") +
    " service enforces publication, unarchive, file and ordered CSV permissions",
  { skip: runtime === "go" ? skip : process.env.KP_OPERATIONS_LIVE !== "1", timeout: 420000 },
  async (t) => {
    const { request, env, server, workspace } = await disposableService(t, runtime, configure);
    t.after(() => workspace.console.close());
    const actor = "editor";
    const created = await request(actor, "POST", "", {
      quantity: 2,
      cost: "18.00",
      evidence: "Listed",
      signedRef: "internal only",
    });
    assert.equal(created.code, 201);
    const suffix = "/" + created.data.claimId;
    const send = (path, permissions, options) => {
      const token = require("jsonwebtoken").sign({ userId: actor, permissions }, env.JWT_SECRET, {
        expiresIn: "1m",
      });
      return fetch(server.origin() + "/api/v1/claims" + path, {
        ...options,
        headers: { authorization: "Bearer " + token },
        redirect: "error",
      });
    };
    const files = suffix + "/files";
    const upload = (permissions) => {
      const body = new FormData();
      body.set("file", new Blob(["controlled content"], { type: "text/plain" }), "example.txt");
      return send(files, permissions, { method: "POST", body });
    };
    const deniedUpload = await upload(["claim:uploadFile"]);
    assert.equal(deniedUpload.status, 403);
    await deniedUpload.body.cancel();
    const saved = await upload(["claim:read", "claim:uploadFile"]);
    assert.equal(saved.status, 201);
    const { fileId } = (await saved.json()).data;
    assert.ok(fileId);
    const uri = files + "/" + fileId;
    const granted = ["claim:read", "claim:downloadFile"];
    const download = await send(uri, granted);
    assert.equal(download.status, 200);
    assert.equal(await download.text(), "controlled content");
    const call = (method, path, body, perms) => request(actor, method, suffix + path, body, perms);
    assert.equal((await call("PATCH", "/publish", {}, ["claim:read"])).code, 403);
    assert.equal((await call("PATCH", "/publish", {})).data.status, "published");
    assert.equal((await call("PATCH", "", { quantity: 3 })).code, 422);
    const blocked = await upload(["claim:read", "claim:uploadFile"]);
    assert.equal(blocked.status, 422);
    await blocked.body.cancel();
    assert.equal((await call("PATCH", "/unpublish", {})).data.status, "draft");
    assert.equal((await call("GET", "/files", undefined, ["claim:read"])).code, 403);
    assert.equal((await call("GET", "/files")).code, 200);
    assert.equal((await call("PATCH", "/archive", { reason: "finished" })).code, 200);
    const archived = await send(uri, granted);
    assert.equal(archived.status, 404);
    await archived.body.cancel();
    assert.equal((await call("PATCH", "/unarchive", {}, ["claim:read"])).code, 403);
    assert.equal((await call("PATCH", "/unarchive", {})).data.isArchived, false);
    assert.equal(await (await send(uri, granted)).text(), "controlled content");
    assert.equal((await call("DELETE", "/files/" + fileId, { reason: "superseded" })).code, 200);
    const removed = await send(uri, granted);
    assert.equal(removed.status, 404);
    await removed.body.cancel();
    const csv = (permissions) => send("/export", permissions);
    for (const grant of [["claim:read"], ["claim:export"]]) {
      const denied = await csv(grant);
      assert.equal(denied.status, 403);
      await denied.body.cancel();
    }
    const response = await csv(["claim:read", "claim:export"]);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /text\/csv/);
    const content = await response.text();
    assert.equal(content.trim().split(/\r?\n/)[0], "claimId,evidence,quantity");
    assert.ok(content.includes("Listed,2"));
    assert.ok(!content.includes("internal only"));
  },
);

test(
  "an existing Go project needs the real document handlers and retains custom hooks on upgrade",
  { skip, timeout: 330000 },
  async (t) => {
    const { root, workspace, run } = await generate(t, "go", (m) => {
      m.statuses = [];
      delete m.behavior;
    });
    t.after(() => workspace.console.close());
    const hook = path.join(root, "internal/modules/claim/hooks.go");
    fs.appendFileSync(hook, "\n// Approved local policy retained.\n");
    const policy = fs.readFileSync(hook);
    fs.unlinkSync(path.join(root, "internal/application/files.go"));
    const before = workspace.read(),
      proposed = structuredClone(before.design);
    configure(proposed.modules[0]);
    await assert.rejects(workspace.review(before.revision, proposed), /upgrade.*(file|document|export)/i);
    assert.equal(workspace.read().revision, before.revision);
    const upgrade = await workspace.review(before.revision, before.design, "upgrade");
    workspace.apply(upgrade.id);
    const upgraded = workspace.read();
    const approval = await workspace.review(upgraded.revision, proposed);
    workspace.apply(approval.id);
    assert.deepEqual(workspace.read().design.modules[0].behavior, features());
    run("generate");
    assert.deepEqual(fs.readFileSync(hook), policy);
  },
);
