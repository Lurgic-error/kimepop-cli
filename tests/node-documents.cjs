const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { generate } = require("./fixtures/workflow-service.cjs");
const service = require("./fixtures/related-rules.cjs");
const { normalizeSpec, specFileBody } = require("../utils/spec");
const { readStaticNodeSpec } = require("../gui/source-inspector");
const flags = ["--export", "evidence,quantity", "--files", "--unarchive", "--publication"];
const behavior = () => ({
  files: true,
  publication: true,
  unarchive: true,
  exportFields: ["evidence", "quantity"],
});
const empty = (m) => {
  m.statuses = [];
  delete m.behavior;
};
const configured = (m) => {
  m.statuses = ["draft", "published", "archived"];
  m.behavior = { basePath: "claims", ...behavior() };
};
const api = process.env.KP_OPERATIONS_LIVE === "1";

test("Node document CLI flags and nested operations survive generation, route inspection and permission checks", async (t) => {
  const { root, workspace, run } = await generate(t, "node", empty);
  t.after(() => workspace.console.close());
  const fields = ["-f", "evidence:string,quantity:integer"];
  for (const wrong of [
    ["--export", "absent"],
    ["--export", "evidence,evidence"],
    ["--export", "evidence,"],
    ["--files", "--files"],
    ["--publication", "-s", "active,inactive"],
    ["--publication", "--module-options", '{"bulk":false}'],
    ["--export", "quantity", "--export", "evidence"],
    ["--files", "--module-options", '{"files":true}'],
    ["--publication", "--junction", "claim,missing"],
  ]) {
    assert.throws(() => run("m", "bad", ...fields, ...wrong));
    assert.ok(!fs.existsSync(path.join(root, "src/modules/bad")));
  }
  run("m", "letter", ...fields, ...flags);
  run("add-sub-module", "claim", "memo", ...fields, ...flags);
  run("generate");
  const routes = JSON.parse(run("routes"));
  for (const key of ["letter", "claim/memo"]) {
    const name = path.basename(key);
    const source = path.join(root, "src/modules", key, name + ".spec.js");
    const { spec } = readStaticNodeSpec(key, fs.readFileSync(source, "utf8"));
    assert.ok(spec.files && spec.lockPublished && spec.unarchive);
    assert.deepEqual(spec.exportFields, behavior().exportFields);
    assert.equal(spec.customActions.publish.event, "PUBLISHED");
    const saved = workspace.read().design.modules.find((m) => m.name === key);
    assert.deepEqual(saved.behavior, { basePath: spec.basePath, ...behavior() });
    for (const action of [
      "uploadFile",
      "listFiles",
      "downloadFile",
      "deleteFile",
      "export",
      "publish",
      "unpublish",
      "unarchive",
    ]) {
      const entries = routes.filter((route) => route.module === key && route.action === action);
      assert.equal(entries.length, 1, action);
      assert.equal(entries[0].permission, name + ":" + (action === "unarchive" ? "restore" : action));
    }
    const explain = (grants) =>
      run(
        "permissions",
        "explain",
        "--module",
        key,
        "--actor",
        "reader",
        "--action",
        "listFiles",
        "--grants",
        grants,
      ).toString();
    assert.match(explain(name + ":listFiles"), /^deny /);
    assert.match(explain(name + ":listFiles," + name + ":read"), /^allow /);
    const docs = fs.readFileSync(path.join(path.dirname(source), "docs/API.md"), "utf8");
    assert.match(docs, /files\/\{attachmentKey\}/);
    assert.match(docs, /export/);
  }
});

test("Node document module settings persist only safe, non-overlapping declarations", () => {
  const raw = {
    name: "letter",
    fields: { title: { type: "string" } },
    files: true,
    unarchive: true,
    exportFields: ["title"],
  };
  const spec = normalizeSpec(raw);
  assert.equal(spec.permissions.uploadFile, "letter:uploadFile");
  assert.equal(spec.permissions.export, "letter:export");
  assert.deepEqual(specFileBody(spec).exportFields, ["title"]);
  assert.equal(specFileBody(spec).files, true);
  assert.equal(specFileBody(spec).unarchive, true);
  for (const bad of [
    { files: false },
    { unarchive: "true" },
    { lockPublished: true },
    { domain: "iam" },
    { exportFields: [] },
    { exportFields: ["missing"] },
    { exportFields: ["title", "title"] },
    { actions: ["create"] },
    { fields: { title: { type: "string", inList: false } } },
    { fields: { title: { type: "secret" } } },
    { fields: { title: { type: "string", readPermission: "staff:read" } } },
    { fields: { title: { type: "string", array: true } } },
    { fields: { title: { type: "string" }, linked: { type: "file" } } },
    { customActions: { listFiles: { event: "LISTED" } } },
    { customActions: { elsewhere: { event: "FILE", path: "files", method: "POST" } } },
  ])
    assert.throws(() => normalizeSpec({ ...raw, ...bad }));
});

test("Node existing documents require installed runtime, preserve source and reject removal of installed locks", async (t) => {
  const { root, run, workspace } = await generate(t, "node", empty);
  t.after(() => workspace.console.close());
  const policy = path.join(root, "src/modules/claim/policies/claim.policy.js");
  fs.appendFileSync(policy, "\n// Retain the business rule.\n");
  const original = fs.readFileSync(policy);
  fs.rmSync(path.join(root, "src/core/db/documentFiles.js"), { force: true });
  const before = workspace.read(),
    proposed = structuredClone(before.design);
  configured(proposed.modules[0]);
  await assert.rejects(workspace.review(before.revision, proposed), /upgrade.*document/i);
  assert.throws(() => run("m", "memo", "-f", "title:string", "--files"), /upgrade.*document/i);
  assert.equal(workspace.read().revision, before.revision);
  const upgrade = await workspace.review(before.revision, before.design, "upgrade");
  workspace.apply(upgrade.id);
  const changes = await workspace.review(workspace.read().revision, proposed);
  workspace.apply(changes.id);
  const after = workspace.read();
  assert.deepEqual(after.design.modules[0].behavior, proposed.modules[0].behavior);
  for (const key of ["files", "publication"]) {
    const edit = structuredClone(after.design);
    delete edit.modules[0].behavior[key];
    await assert.rejects(workspace.review(after.revision, edit), /file|publication/);
  }
  assert.equal(after.revision, workspace.read().revision);
  run("generate", "claim");
  assert.deepEqual(fs.readFileSync(policy), original);
});

test(
  "Node document routes appear in the running service contract with their specific permissions and wire formats",
  { skip: !api },
  async (t) => {
    const { workspace, server, run, root } = await service(t, "node", configured);
    t.after(() => workspace.console.close());
    const response = await fetch(server.origin() + "/openapi.json", { redirect: "error" });
    assert.equal(response.status, 200);
    const { paths } = await response.json();
    const routes = JSON.parse(run("routes"));
    const catalog = require("../gui/admin").catalogue(root, workspace.read().design, "/api/v1");
    assert.equal(catalog.modules[0].upload, true);
    assert.equal(catalog.modules[0].attachmentReader, true);
    const seen = new Set();
    for (const r of routes) {
      const op = paths[r.path]?.[r.method.toLowerCase()];
      assert.ok(op, r.method + " " + r.path);
      assert.ok(op.operationId && !seen.has(op.operationId), r.action);
      seen.add(op.operationId);
      assert.deepEqual(op.security, [{ bearerAuth: [] }]);
      if (
        ["export", "uploadFile", "downloadFile", "deleteFile", "listFiles", "unarchive"].includes(r.action)
      ) {
        assert.ok(op.description.includes(r.permission), r.action);
        if (r.action !== "unarchive") {
          assert.ok(op.description.includes("claim:read"));
          const installed = catalog.routes.find((item) => item.id === r.method + " " + r.path);
          assert.equal(installed.contract?.name, r.action);
          assert.equal(installed.contract?.read, "claim:read");
        }
      }
    }
    const files = "/api/v1/claims/{claimId}/files";
    const file = paths[files + "/{attachmentKey}"];
    const upload = paths[files].post.requestBody.content["multipart/form-data"].schema;
    assert.equal(upload.properties.file.format, "binary");
    assert.deepEqual(upload.required, ["file"]);
    const expected = paths[files].post.parameters.find((p) => p.name === "X-Kimepop-Parent-Version");
    assert.equal(expected?.in, "header");
    assert.equal(expected.required, false);
    assert.equal(expected.schema.maximum, Number.MAX_SAFE_INTEGER);
    assert.ok(!paths[files].get.parameters.some((p) => p.name === expected.name));
    assert.deepEqual(file.delete.requestBody.content["application/json"].schema.required, ["reason"]);
    assert.ok(file.get.responses[200].content["application/octet-stream"]);
    assert.deepEqual(
      file.get.parameters.map((p) => p.name),
      ["claimId", "attachmentKey"],
    );
    const csv = paths["/api/v1/claims/export"].get;
    assert.ok(csv.responses[200].content["text/csv"]);
    assert.ok(csv.description.includes("claimId, evidence, quantity"));
    assert.ok(!csv.parameters.some((p) => p.name === "signedRef"));
  },
);

function documentClient(app, userId, permissions = ["claim:*"]) {
  const jwt = require("jsonwebtoken");
  const send = (suffix, options = {}) => {
    const token = jwt.sign({ userId, permissions }, app.env.JWT_SECRET, { expiresIn: "2m" });
    return fetch(app.server.origin() + "/api/v1/claims" + suffix, {
      ...options,
      redirect: "error",
      headers: { ...options.headers, authorization: "Bearer " + token },
    });
  };
  return {
    send,
    upload(id, name = "note.txt", text = "private note", type = "text/plain", extra = false) {
      const body = new FormData();
      body.append("file", new Blob([text], { type }), name);
      if (extra) body.append("extra", "second");
      return send("/" + id + "/files", { method: "POST", body });
    },
    call(method, suffix, body) {
      return app.request(userId, method, suffix, body, permissions);
    },
  };
}

const input = (quantity = 1, evidence = "file review") => ({
  quantity,
  evidence,
  cost: "12.50",
  signedRef: "private reference",
});
const create = async (client, quantity, evidence) => {
  const result = await client.call("POST", "", input(quantity, evidence));
  assert.equal(result.code, 201);
  return result.data.claimId;
};
const status = async (pending, expected) => {
  const response = await pending;
  await response.body.cancel();
  assert.equal(response.status, expected);
};

test(
  "Node document visibility intersects Find, action, issuer assignment and purpose scopes for every file and export",
  { skip: !api },
  async (t) => {
    const configure = (m) => {
      empty(m);
      m.behavior = {
        files: true,
        exportFields: ["quantity"],
        contextPolicy: {
          version: 1,
          tenant: "north",
          organization: "records",
          rules: [
            { name: "enter", effect: "allow", actions: ["create"], subject: "creator", role: "applicant" },
            {
              name: "see",
              effect: "allow",
              actions: ["find"],
              subject: "assigned",
              role: "reviewer",
              purpose: "review",
            },
            {
              name: "work",
              effect: "allow",
              actions: ["export", "listFiles", "downloadFile", "uploadFile", "deleteFile"],
              subject: "any",
              role: "documents",
            },
            { name: "suspend", effect: "deny", actions: ["find"], subject: "any", role: "suspended" },
            {
              name: "lock",
              effect: "deny",
              actions: ["export", "listFiles", "downloadFile", "uploadFile", "deleteFile"],
              subject: "any",
              role: "blocked",
            },
          ],
        },
      };
    };
    const app = await service(t, "node", configure);
    t.after(() => app.workspace.console.close());
    const scope = ["claim:*", "tenant:north", "organization:records"];
    const owner = documentClient(app, "applicant", [...scope, "role:applicant"]);
    const key = await create(owner, 1),
      other = await create(owner, 2);
    const path = "/" + key + "/files";
    const grants = [...scope, "role:documents", "role:reviewer", "purpose:review", "claim:assigned:" + key];
    const clerk = (p) => documentClient(app, "clerk", p);
    const user = clerk(grants);
    const saved = await user.upload(key);
    assert.equal(saved.status, 201);
    const { fileId } = (await saved.json()).data;
    assert.ok(fileId);
    const uri = path + "/" + fileId;
    assert.equal(await (await user.send(uri)).text(), "private note");
    assert.equal((await user.call("GET", path)).data.length, 1);
    const download = await user.send("/export");
    assert.equal(download.status, 200);
    const content = await download.text();
    assert.ok(content.includes(key) && !content.includes(other));
    for (const denied of [
      [...grants, "role:suspended"],
      [...grants, "role:blocked"],
      [...grants, "tenant:west"],
      ...grants.slice(1).map((v) => grants.filter((g) => g !== v)),
    ]) {
      const hidden = clerk(denied);
      await status(hidden.send(uri), 403);
      await status(hidden.upload(key), 403);
      assert.equal((await hidden.call("GET", path)).code, 403);
      assert.equal((await hidden.call("DELETE", uri, { reason: "superseded" })).code, 403);
      const result = await hidden.send("/export");
      assert.equal(result.status, 200);
      assert.equal((await result.text()).trim(), "claimId,quantity");
    }
    await status(user.send("/" + other + "/files/" + fileId), 403);
    assert.equal((await user.call("DELETE", uri, { reason: "reviewed replacement" })).code, 200);
  },
);

const sqlite = { skip: !api || (process.env.KP_RELATED_DB && process.env.KP_RELATED_DB !== "sqlite") };
function inspect(t, app) {
  const db = new DatabaseSync(app.env.DATABASE_URL);
  t.after(() => db.close());
  const rows = (collection) =>
    db
      .prepare("SELECT payload FROM kp_documents WHERE collection=?")
      .all(collection)
      .map(({ payload }) => JSON.parse(payload));
  return {
    db,
    counts: () => [rows("_kp_attachment_index").length, rows("_kp_attachment_bytes").length],
    journal: (action) => rows("auditLog").filter((row) => row.action === "CLAIM_" + action),
    guard: async (collection, callback) => {
      assert.ok(["auditLog", "_kp_attachment_bytes"].includes(collection));
      db.exec(
        "CREATE TRIGGER simulate_doc_error BEFORE INSERT ON kp_documents " +
          "WHEN NEW.collection='" +
          collection +
          "' BEGIN SELECT RAISE(ABORT,'private database detail'); END",
      );
      try {
        await callback();
      } finally {
        db.exec("DROP TRIGGER simulate_doc_error");
      }
    },
  };
}
test("Node upload checks the reviewed parent version before storing bytes", { skip: !api }, async (t) => {
  const app = await service(t, "node", (m) => {
    empty(m);
    m.behavior = { files: true, recordScope: "creator" };
  });
  t.after(() => app.workspace.console.close());
  const owner = documentClient(app, "owner");
  const record = "/" + await create(owner);
  const stored = sqlite.skip ? null : inspect(t, app);
  const version = async () => (await owner.call("GET", record)).data.version;
  const initial = await version();
  const upload = (expected, client = owner) => {
    const body = new FormData();
    body.set("file", new Blob(["reviewed"], { type: "text/plain" }), "reviewed.txt");
    const headers = { "X-Kimepop-Parent-Version": expected };
    return client.send(record + "/files", { method: "POST", headers, body });
  };
  await status(upload(initial + 1), 409);
  await status(upload(Number.MAX_SAFE_INTEGER), 409);
  await status(upload(initial + 1, documentClient(app, "other")), 403);
  for (const invalid of ["", "0", "-1", "+1", "01", "1.0", "1e0", "9007199254740992", [initial, initial]])
    await status(upload(invalid), 400);
  assert.equal(await version(), initial);
  assert.deepEqual((await owner.call("GET", record + "/files")).data, []);
  if (stored) {
    assert.deepEqual(stored.counts(), [0, 0]);
    assert.equal(stored.journal("FILE_UPLOADED").length, 0);
  }
  const attempts = await Promise.all([upload(initial), upload(initial)]);
  assert.deepEqual(attempts.map((r) => r.status).sort(), [201, 409]);
  for (const result of attempts) await result.body.cancel();
  assert.equal(await version(), initial + 1);
  assert.equal((await owner.call("GET", record + "/files")).data.length, 1);
  if (stored) {
    assert.deepEqual(stored.counts(), [1, 1]);
    assert.equal(stored.journal("FILE_UPLOADED").length, 1);
  }
  await status(upload(initial + 1), 201);
  assert.equal(await version(), initial + 2);
});

test(
  "Node attachment bytes and access audits commit together, survive restart and stay bound to their record",
  sqlite,
  async (t) => {
    const app = await service(t, "node", configured);
    t.after(() => app.workspace.console.close());
    const user = documentClient(app, "reviewer");
    const key = await create(user),
      other = await create(user, 2);
    const record = "/" + key,
      root = record + "/files";
    const { db, counts, journal, guard } = inspect(t, app);
    const version = async () => (await user.call("GET", record)).data.version;
    const initial = await version();
    for (const args of [
      ["unsafe.txt", ""],
      ["wrong.pdf", "not a PDF", "application/pdf"],
      ["wrong.png", "plain text", "image/jpeg"],
      ["bad name?.txt"],
      ["note.txt", "a", "text/plain", true],
    ])
      await status(user.upload(key, ...args), 400);
    await guard("auditLog", async () => status(user.upload(key), 500));
    assert.deepEqual(counts(), [0, 0]);
    assert.equal(await version(), initial);
    assert.equal(journal("FILE_UPLOADED").length, 0);
    const saved = await user.upload(key);
    assert.equal(saved.status, 201);
    const { fileId } = (await saved.json()).data;
    assert.ok(fileId);
    const uri = root + "/" + fileId;
    assert.deepEqual(counts(), [1, 1]);
    assert.equal(await version(), initial + 1);
    assert.deepEqual(
      journal("FILE_UPLOADED").map((x) => x.newValue),
      [{ fileId }],
    );
    assert.equal(journal("FILE_UPLOADED")[0].entityId, key);
    assert.equal(journal("FILE_UPLOADED")[0].actor.userId, "reviewer");
    assert.ok(!JSON.stringify(journal("FILE_UPLOADED")).includes("note.txt"));
    await app.server.stop();
    await app.server.start(app.design, "test", new AbortController().signal, []);
    const list = await user.call("GET", root);
    assert.equal(list.code, 200);
    assert.equal(list.data[0].fileId, fileId);
    assert.equal(list.data[0].name, "note.txt");
    assert.equal(list.data[0].size, 12);
    assert.deepEqual(
      journal("FILES_LISTED").map((x) => x.newValue),
      [{ count: 1 }],
    );
    await status(user.send("/" + other + "/files/" + fileId), 404);
    const query = "UPDATE kp_documents SET payload=? WHERE collection='_kp_attachment_bytes' AND record=?";
    const { payload } = db
      .prepare("SELECT payload FROM kp_documents WHERE collection='_kp_attachment_bytes' AND record=?")
      .get(fileId);
    db.prepare(query).run(
      JSON.stringify({ ...JSON.parse(payload), data: Buffer.from("altered text").toString("base64") }),
      fileId,
    );
    await status(user.send(uri), 500);
    db.prepare(query).run(payload, fileId);
    await guard("auditLog", async () => status(user.send(uri), 500));
    assert.equal(journal("FILE_DOWNLOADED").length, 0);
    const download = await user.send(uri);
    assert.equal(download.headers.get("cache-control"), "no-store");
    assert.match(download.headers.get("content-disposition"), /^attachment/);
    assert.equal(await download.text(), "private note");
    assert.deepEqual(
      journal("FILE_DOWNLOADED").map((x) => x.newValue),
      [{ fileId }],
    );
    assert.equal((await user.call("PATCH", record + "/status", { status: "published" })).code, 422);
    assert.equal((await user.call("PATCH", record + "/publish", {})).code, 200);
    assert.equal(journal("PUBLISHED").length, 1);
    const reason = { reason: "replaced" };
    assert.equal((await user.call("DELETE", uri, reason)).code, 422);
    assert.equal((await user.call("PATCH", record + "/unpublish", {})).code, 200);
    assert.equal(journal("UNPUBLISHED").length, 1);
    const before = await version();
    assert.equal((await user.call("DELETE", uri, {})).code, 400);
    await guard("auditLog", async () => assert.equal((await user.call("DELETE", uri, reason)).code, 500));
    assert.deepEqual(counts(), [1, 1]);
    assert.equal(await version(), before);
    assert.equal(journal("FILE_DELETED").length, 0);
    const results = await Promise.all([user.call("DELETE", uri, reason), user.call("DELETE", uri, reason)]);
    assert.deepEqual(results.map((x) => x.code).sort(), [200, 404]);
    assert.equal(await version(), before + 1);
    assert.deepEqual(
      journal("FILE_DELETED").map((x) => x.reason),
      ["replaced"],
    );
    assert.deepEqual(counts(), [0, 0]);
  },
);
test("Node attachment storage errors never echo bytes, paths or database diagnostics", sqlite, async (t) => {
  const app = await service(t, "node", configured);
  t.after(() => app.workspace.console.close());
  const user = documentClient(app, "reviewer");
  const key = await create(user);
  const { guard, counts } = inspect(t, app);
  await guard("_kp_attachment_bytes", async () => {
    const failed = await user.upload(key);
    assert.equal(failed.status, 500);
    const body = await failed.text();
    assert.ok(
      !body.includes("private database detail") &&
        !body.includes("kp_documents") &&
        !body.includes(Buffer.from("private note").toString("base64")),
    );
  });
  assert.deepEqual(counts(), [0, 0]);
});

test("Node record names and lengths obey the generated GUI attachment reader", sqlite, async (t) => {
  const app = await service(t, "node", configured);
  t.after(() => app.workspace.console.close());
  const user = documentClient(app, "reader");
  const id = await create(user);
  for (const name of [" note.txt", "合".repeat(59) + ".txt"]) await status(user.upload(id, name), 400);
  assert.equal((await user.call("GET", "/" + id + "/files")).data.length, 0);
});

test(
  "Node CSV pages honour public filters, scope, order, limits and safe text while auditing only confirmed pages",
  sqlite,
  async (t) => {
    const app = await service(t, "node", configured);
    t.after(() => app.workspace.console.close());
    const user = documentClient(app, "editor");
    const first = await create(user, 1, '=item,"A"');
    const second = await create(user, 2, "listed");
    const archived = await create(user, 3, "obsolete");
    assert.equal((await user.call("PATCH", "/" + archived + "/archive", { reason: "superseded" })).code, 200);
    const { journal, guard } = inspect(t, app);
    const csv = (query) => user.send("/export?" + query);
    for (const invalid of [
      "limit=101",
      "page=-1",
      "status=noSuchValue",
      "sort=signedRef",
      "signedRef=hidden",
      "includeArchived=true",
      "limit=1&limit=2",
      "quantity=1",
    ])
      await status(csv(invalid), 400);
    await guard("auditLog", () => status(csv("sort=quantity"), 500));
    assert.equal(journal("EXPORTED").length, 0);
    const firstPage = await csv("sort=quantity&limit=1");
    assert.equal(firstPage.headers.get("X-Kimepop-Page"), "1");
    assert.equal(firstPage.headers.get("X-Kimepop-Has-Next"), "true");
    assert.equal(firstPage.headers.get("Cache-Control"), "no-store");
    const content = await firstPage.text();
    assert.ok(content === "claimId,evidence,quantity\r\n" + first + ',"\'=item,""A""",1\r\n');
    const nextPage = await csv("sort=quantity&limit=1&page=2");
    assert.equal(nextPage.headers.get("X-Kimepop-Has-Next"), "false");
    assert.ok((await nextPage.text()) === "claimId,evidence,quantity\r\n" + second + ",listed,2\r\n");
    assert.ok(
      (await (await csv("evidence=listed")).text()) ===
        "claimId,evidence,quantity\r\n" + second + ",listed,2\r\n",
    );
    assert.equal((await (await csv("evidence=missing")).text()).trim(), "claimId,evidence,quantity");
    const rows = journal("EXPORTED");
    assert.deepEqual(
      rows.map((r) => r.newValue),
      [
        { count: 1, page: 1 },
        { count: 1, page: 2 },
        { count: 1, page: 1 },
        { count: 0, page: 1 },
      ],
    );
    assert.ok(!JSON.stringify(rows).includes("listed"));
  },
);

test(
  "Node reviewed document enablement protects existing data, hooks and generation across a restart",
  { skip: !api },
  async (t) => {
    const app = await service(t, "node", (m) => {
      m.statuses = ["draft", "published", "archived"];
      delete m.behavior;
    });
    t.after(() => app.workspace.console.close());
    const user = documentClient(app, "editor");
    const id = await create(user, 9, "retained");
    const item = "/" + id;
    await status(user.send(item + "/files"), 404);
    await app.server.stop();
    const policy = path.join(app.root, "src/modules/claim/policies/claim.policy.js");
    const authored = fs
      .readFileSync(policy, "utf8")
      .replace("return true; // kimepop:policy-stub", "return actor?.userId !== 'excluded'; // local policy");
    assert.match(authored, /local policy/);
    fs.writeFileSync(policy, authored);
    const before = app.workspace.read();
    const proposed = structuredClone(before.design);
    proposed.modules[0].behavior = { ...proposed.modules[0].behavior, ...behavior() };
    const review = await app.workspace.review(before.revision, proposed);
    assert.equal(app.workspace.read().revision, before.revision);
    app.workspace.apply(review.id);
    app.run("generate");
    assert.equal(fs.readFileSync(policy, "utf8"), authored);
    const saved = app.workspace.read().design;
    await app.server.start(saved, "test", new AbortController().signal, []);
    const excluded = documentClient(app, "excluded");
    await status(excluded.upload(id), 403);
    assert.equal((await (await excluded.send("/export")).text()).trim(), "claimId,evidence,quantity");
    const created = await user.upload(id);
    assert.equal(created.status, 201);
    const { fileId } = (await created.json()).data;
    const uri = item + "/files/" + fileId;
    await status(excluded.send(uri), 403);
    assert.equal(await (await user.send(uri)).text(), "private note");
    assert.ok((await (await user.send("/export")).text()).includes(id + ",retained,9"));
    assert.equal((await user.call("PATCH", item + "/publish", {})).data.status, "published");
    assert.equal((await user.call("PATCH", item, { evidence: "changed" })).code, 422);
    assert.equal((await user.call("GET", item)).data.evidence, "retained");
  },
);
