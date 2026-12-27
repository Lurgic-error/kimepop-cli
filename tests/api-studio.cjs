// The server doubles here exercise error shapes and leakage. The companion
// browser gate runs the same studio against actual generated services.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID, randomBytes } = require("node:crypto");
const { once } = require("node:events");
const admin = require("../gui/admin");
const key = () => randomBytes(28).toString("hex");
const list = "GET /api/v1/assets";
const title = "Inventory";
const get = {
  collection: title,
  name: "Quantity",
  route: list,
  profile: "session",
  query: { limit: "size" },
  headers: { "accept-language": "language" },
  expect: { status: 200, kind: "equals", path: "data.0.count", variable: "wanted" },
};
async function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-studio-")));
  const docs = path.join(root, "docs");
  fs.mkdirSync(docs);
  fs.writeFileSync(
    path.join(docs, "API.md"),
    [
      "",
      "## asset",
      "ID field `assetId`. Display fields title.",
      "| GET | `/api/v1/assets` | asset:read | List |",
      "| GET | `/api/v1/assets/{assetId}` | asset:read | Read |",
      "| GET | `/api/v1/assets/{assetId}/files` | asset:listFiles | List files |",
      "| POST | `/api/v1/assets` | asset:create | Create |",
      "",
    ].join("\n"),
  );
  const design = {
    runtime: "go",
    modules: [
      {
        name: "asset",
        fields: [
          { name: "title", type: "string" },
          { name: "count", type: "integer" },
          { name: "pin", type: "secret" },
        ],
      },
    ],
  };
  const saved = key(),
    alt = key(),
    privateValue = key();
  const opts = { tenant: "north", mode: "normal", hits: [] };
  const server = require("node:http").createServer((req, res) => {
    req.resume();
    const actor =
      req.headers.authorization === "Bearer " + saved
        ? "session"
        : req.headers.authorization === "Bearer " + alt
          ? "alternate"
          : "anonymous";
    opts.hits.push({ actor, url: req.url, method: req.method, language: req.headers["accept-language"] });
    opts.accept = req.headers.accept;
    if (opts.problem && actor === "anonymous") {
      res.statusCode = 401;
      res.setHeader("content-type", opts.type || "application/problem+json; charset=utf-8");
      return res.end(JSON.stringify(opts.problem));
    }
    res.setHeader("content-type", "application/json");
    if (actor !== "session") {
      res.statusCode = actor === "anonymous" ? 401 : 403;
      return res.end(
        opts.mode === "empty" ? "" : JSON.stringify({ success: false, error: { code: "DENIED" } }),
      );
    }
    if (req.url === "/api/v1/assets/check/files") return res.end(JSON.stringify({ success: true, data: [] }));
    if (req.url === "/api/v1/assets/check")
      return res.end(
        JSON.stringify({ success: true, data: { assetId: opts.mode === "wrong" ? "other" : "check" } }),
      );
    if (req.url.startsWith("/api/v1/assets/")) {
      res.statusCode = 404;
      return res.end(JSON.stringify({ success: false, error: { code: "MISSING" } }));
    }
    res.end(
      JSON.stringify({
        success: true,
        data: [{ count: 0, title: privateValue, ...(opts.mode === "leak" && { pin: privateValue }) }],
      }),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  let handle;
  let scope;
  async function reopen() {
    handle?.close();
    handle = admin({
      root,
      stateDir: root,
      env: () => ({ AUTH_MODE: "jwt", TENANT_ID: opts.tenant }),
      read: () => ({ revision: "one", design }),
      origin: () => "http://127.0.0.1:" + server.address().port,
    });
    await handle({ action: "bearer", revision: "one", token: saved });
    scope = (await handle({ action: "describe" })).archiveScope;
  }
  await reopen();
  t.after(() => {
    handle.close();
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const call = (operation, args = {}) =>
    handle({ action: "studio", revision: "one", archiveScope: scope, operation, ...args });
  const commit = (operation, version, args = {}) =>
    call(operation, { version, confirmed: true, id: randomUUID(), ...args });
  return { root, opts, call, commit, reopen, alt, saved, privateValue };
}
test("studio saves only parameterized requests, verifies outcomes, and persists payload-free evidence per tenant", async (t) => {
  const { root, opts, call, commit, reopen, alt, saved, privateValue } = await fixture(t);
  const empty = await call("library");
  assert.deepEqual(empty.requests, []);
  const operationId = randomUUID();
  const first = await commit("save", empty.version, { request: get, id: operationId });
  assert.equal(first.requests.length, 1);
  assert.equal((await call("receipt", { id: operationId })).state, "complete");
  await assert.rejects(commit("save", empty.version, { request: get }), /changed|refresh/i);
  await assert.rejects(
    commit("save", first.version, { request: get, id: operationId }),
    /receipt|submitted|status/i,
  );
  const second = await commit("save", first.version, {
    request: {
      ...get,
      profile: "temporary",
      name: "Wrong role",
      expect: { kind: "denied", status: 403 },
    },
  });
  const vars = { size: "5", language: "en", wanted: 0 };
  await assert.rejects(commit("run", second.version, { collection: title, variables: vars }), /bearer/i);
  await assert.rejects(
    commit("run", second.version, {
      collection: title,
      bearer: alt,
      variables: { ...vars, size: undefined },
    }),
    /variable/i,
  );
  assert.equal(opts.hits.length, 0);
  const result = await commit("run", second.version, { collection: title, variables: vars, bearer: alt });
  assert.deepEqual(
    result.history[0].results.map((x) => [x.status, x.passed]),
    [
      [200, true],
      [403, true],
    ],
  );
  assert.deepEqual(
    opts.hits.map((h) => h.actor),
    ["session", "alternate"],
  );
  assert.ok(
    opts.hits.every((h) => h.method === "GET" && h.language === "en" && h.url === "/api/v1/assets?limit=5"),
  );
  const wrong = await commit("run", result.version, {
    collection: title,
    variables: { ...vars, wanted: 1 },
    bearer: alt,
  });
  assert.equal(wrong.history[0].results[0].passed, false);
  await reopen();
  const loaded = await call("library");
  assert.deepEqual(loaded.history, wrong.history);
  const files = fs.readdirSync(root).filter((file) => file.startsWith("api-studio-"));
  assert.equal(files.length, 1);
  const file = path.join(root, files[0]);
  assert.equal(fs.statSync(file).mode & 0o077, 0);
  for (const value of [saved, alt, privateValue]) assert.ok(!fs.readFileSync(file, "utf8").includes(value));
  opts.tenant = "south";
  await reopen();
  assert.deepEqual((await call("library")).requests, []);
});
test("studio generates read-only cases, evaluates the real denial envelope and flags protected fields before redaction", async (t) => {
  const { opts, call, commit } = await fixture(t);
  const initial = await call("library");
  const created = await commit("generate", initial.version, { module: "asset", collection: title });
  assert.deepEqual(
    created.requests.map((r) => r.expect.status),
    [200, 401, 404],
  );
  const run = async (version) => commit("run", version, { collection: title });
  const first = await run(created.version);
  assert.ok(first.history[0].results.every((x) => x.passed));
  opts.mode = "empty";
  const second = await run(first.version);
  assert.equal(second.history[0].results[1].passed, false);
  opts.mode = "leak";
  const third = await run(second.version);
  const leaky = third.history[0].results[0];
  assert.equal(leaky.passed, false);
  assert.equal(leaky.reason, "protected");
  assert.ok(opts.hits.every((h) => h.method === "GET"));
});
test("studio binds strict route IDs, paths, headers and variable names, and requires review to remove one request", async (t) => {
  const { opts, call, commit, alt } = await fixture(t);
  const { version } = await call("library");
  const save = (values) => commit("save", version, { request: { ...get, ...values } });
  await assert.rejects(call("library", { archiveScope: "other" }), /session changed/);
  for (const edit of [
    { route: "GET /api/v1/asset" },
    { route: "http://127.0.0.1:1" },
    { query: { pin: "field" } },
    { query: { token: "value" } },
    { headers: { Authorization: "grant" } },
    { headers: { "x-correlation-id": "id" } },
    { headers: { host: "name" } },
    { expect: { status: 200, kind: "exists", path: "data.0.pin" } },
    { expect: { status: 200, kind: "exists", path: "__proto__" } },
    { profile: "owner" },
    { params: { assetId: "id" } },
    { query: { limit: "not a variable" } },
    { bearer: alt },
    { variables: { value: alt } },
  ])
    await assert.rejects(save(edit));
  const created = await save({});
  const info = created.requests[0];
  await assert.rejects(
    commit("run", created.version, {
      collection: title,
      variables: { size: "1", language: "en\r\nwrong", wanted: 0 },
    }),
  );
  assert.equal(opts.hits.length, 0);
  await assert.rejects(commit("remove", created.version, { requestId: info.id, confirmed: false }));
  await assert.rejects(commit("remove", created.version, { requestId: randomUUID() }));
  const removed = await commit("remove", created.version, { requestId: info.id });
  assert.deepEqual(removed.requests, []);
});
test("optional generated checks validate record identity, attachment listing and denials without retaining the record ID", async (t) => {
  const { call, commit, opts } = await fixture(t);
  const { version } = await call("library");
  const created = await commit("generate", version, {
    module: "asset",
    collection: title,
    includeRecord: true,
  });
  assert.equal(created.requests.length, 6);
  await assert.rejects(commit("run", created.version, { collection: title }), /recordId/);
  assert.equal(opts.hits.length, 0);
  const run = (version) => commit("run", version, { collection: title, variables: { recordId: "check" } });
  const normal = await run(created.version);
  assert.deepEqual(
    normal.history[0].results.map((x) => x.status),
    [200, 401, 404, 200, 200, 401],
  );
  assert.ok(normal.history[0].results.every((x) => x.passed));
  assert.ok(!JSON.stringify(normal).includes("/assets/check"));
  opts.mode = "wrong";
  const mismatch = await run(normal.version);
  assert.equal(mismatch.history[0].results.find((r) => r.name === "Record identity").reason, "assertion");
});
test("generated negative cases require a distinct temporary access token and the expected rejection", async (t) => {
  const { call, commit, opts, saved, alt } = await fixture(t);
  const { version } = await call("library");
  const build = (extra) => commit("generate", version, { module: "asset", collection: title, extra });
  await assert.rejects(build("unreviewed"));
  const created = await build("forbidden");
  const negative = created.requests.at(-1);
  assert.equal(negative.profile, "temporary");
  assert.deepEqual(negative.expect, { kind: "denied", status: 403 });
  await assert.rejects(
    commit("run", created.version, { collection: title, bearer: saved }),
    /different|distinct/i,
  );
  assert.equal(opts.hits.length, 0);
  const run = await commit("run", created.version, { collection: title, bearer: alt });
  assert.equal(run.history[0].results.at(-1).passed, true);
  const invalid = await commit("generate", run.version, {
    module: "asset",
    collection: "Revoked",
    extra: "unauthenticated",
  });
  const wrong = await commit("run", invalid.version, { collection: "Revoked", bearer: alt });
  assert.equal(wrong.history[0].results.at(-1).reason, "status");
});
test("studio saved writes stay manual, and caller-supplied credentials do not replace the active account", async (t) => {
  const { call, commit, opts, alt } = await fixture(t);
  const session = await call("library");
  const created = await commit("save", session.version, {
    request: {
      route: "POST /api/v1/assets",
      profile: "session",
      name: "Create",
      collection: title,
      body: { title: "label" },
    },
  });
  await assert.rejects(commit("run", created.version, { collection: title }), /read|GET/i);
  const send = (data) => call("probe", { route: list, ...data });
  await assert.rejects(send({ headers: { Authorization: "own" } }));
  await assert.rejects(send({ profile: "session", bearer: alt }));
  await assert.rejects(send({ route: "POST /api/v1/assets" }));
  assert.equal(opts.hits.length, 0);
  assert.equal((await send({ profile: "temporary", bearer: alt })).status, 403);
  assert.equal((await send({ profile: "anonymous" })).status, 401);
  assert.equal((await send({ profile: "session" })).status, 200);
  assert.deepEqual(
    opts.hits.map((h) => h.actor),
    ["alternate", "anonymous", "session"],
  );
});
test("studio headers are case insensitive, duplicates rejected, and authorization is never editable", async (t) => {
  const { call, opts } = await fixture(t);
  const probe = (headers) => call("probe", { route: list, profile: "session", headers });
  await assert.rejects(probe({ "Accept-Language": "en", "accept-language": "fr" }));
  await assert.rejects(probe({ authorization: "temporary" }));
  assert.equal((await probe({ "Accept-Language": "fr", "If-None-Match": "*" })).status, 200);
  assert.deepEqual(
    opts.hits.map((h) => h.language),
    ["fr"],
  );
});
test("Studio only allows the fixed problem type and validates the original denial without revealing its detail", async t => {
  const { call, commit, opts, reopen, privateValue } = await fixture(t);
  const accept = "application/problem+json";
  const probe = headers => call("probe", { route: list, profile: "anonymous", headers });
  const legacy = await probe({});
  assert.equal(opts.accept, "application/json");
  assert.equal(legacy.problem, undefined);
  for (const denied of [
    { accept: "*/*" }, { accept: "application/json" }, { accept: "application/problem+json, text/html" },
    { accept: accept + "\r\nOther: example" }, { accept, Accept: accept }, { accept, cookie: "cookie" },
  ]) await assert.rejects(probe(denied));
  assert.equal(opts.hits.length, 1);
  const old = await probe({ Accept: accept });
  assert.equal(opts.accept, accept);
  assert.equal(old.status, 401);
  assert.equal(old.problem, "unsupported");
  const request = {
    name: "Denial", collection: title, route: list, profile: "anonymous",
    headers: { Accept: accept }, expect: { kind: "denied", status: 401 },
  };
  const empty = await call("library");
  await assert.rejects(commit("save", empty.version, { request: { ...request, headers: { accept: "variable" } } }));
  const saved = await commit("save", empty.version, { request });
  assert.deepEqual(saved.requests[0].headers, { accept });
  await reopen();
  const run = async reason => {
    const { version } = await call("library");
    const result = await commit("run", version, { collection: title });
    const row = result.history[0].results[0];
    assert.equal(row.reason, reason);
    assert.equal(row.passed, reason === "passed");
    assert.ok(!JSON.stringify(result).includes(privateValue));
  };
  await run("problem");
  const valid = {
    status: 401, title: "Unauthorized", type: "about:blank", detail: privateValue,
    code: "AUTHENTICATION_ERROR", fields: [],
  };
  opts.problem = valid;
  const output = await probe({ accept });
  assert.equal(output.problem, "verified");
  assert.ok(!JSON.stringify(output).includes(privateValue));
  await run("passed");
  opts.type = "application/json";
  await run("problem");
  opts.type = null;
  for (const update of [{ status: 400 }, { title: "" }, { fields: [2] }, { code: "" },
    { type: "invalid" }, { detail: {} }, { data: [] }, { other: privateValue }]) {
    opts.problem = { ...valid, ...update };
    await run("problem");
    assert.ok(!JSON.stringify(await probe({ accept })).includes(privateValue));
  }
  opts.problem = { ...valid, data: { pin: privateValue } };
  await run("protected");
});
test("a crashed test library writer is recoverable while an active writer remains exclusive", async (t) => {
  const { root, call, commit } = await fixture(t);
  const { version } = await call("library");
  const first = await commit("save", version, { request: get });
  const lock = path.join(root, fs.readdirSync(root).find((name) => name.startsWith("api-studio-")) + ".lock");
  const take = (pid) => fs.writeFileSync(lock, JSON.stringify({ pid, token: randomUUID() }), { mode: 0o600 });
  const remove = () => commit("remove", first.version, { requestId: first.requests[0].id });
  take(process.pid);
  await assert.rejects(remove(), /another console/i);
  assert.equal((await call("library")).requests.length, 1);
  take(2147483647);
  assert.deepEqual((await remove()).requests, []);
  assert.equal(fs.existsSync(lock), false);
});

test("a traceability report only sees current scoped assertions, never a stored request or its variables",async t=>{
  const {call,commit,privateValue}=await fixture(t);
  const lib=await call("library");
  const saved=await commit("save",lib.version,{request:get});
  const initial=await call("evidence");
  assert.equal(initial.revision,"one");
  assert.equal(initial.tests.length,1);
  assert.equal(initial.tests[0].result,null);
  const run=await commit("run",saved.version,{collection:title,variables:{size:"5",language:"en",wanted:"3"}});
  const proof=await call("evidence");
  const testCase=proof.tests[0];
  assert.equal(testCase.module,"asset");
  assert.equal(testCase.route,list);
  assert.equal(testCase.id,saved.requests[0].id);
  assert.equal(testCase.result.runId,run.history[0].id);
  assert.equal(testCase.result.source,"one");
  assert.equal(testCase.result.status,200);
  assert.ok(!JSON.stringify(proof).includes(privateValue));
  assert.doesNotMatch(JSON.stringify(proof),/data\.0|accept-language|wanted|variables|headers|query/);
  await assert.rejects(call("evidence",{token:"no"}),/settings|evidence/);
});
test("reports reject a changed request or assertion under the same saved identity", async (t) => {
  const { root, call, commit } = await fixture(t);
  const saved = await commit("save", (await call("library")).version, { request: get });
  await commit("run", saved.version, {
    collection: title,
    variables: { size: "5", language: "en", wanted: 0 },
  });
  const file = path.join(root, fs.readdirSync(root).find((name) => name.startsWith("api-studio-")));
  const original = fs.readFileSync(file, "utf8");
  const report = async () => (await call("evidence")).tests[0];
  assert.equal((await report()).result.passed, true);
  for (const change of [
    (plan) => (plan.expect.path = "data.0.total"),
    (plan) => (plan.query.limit = "pageSize"),
    (plan) => (plan.headers["accept-language"] = "locale"),
    (_, row) => (row.expect.variable = "different"),
    (_, row) => delete row.requestFingerprint,
  ]) {
    const data = JSON.parse(original);
    change(data.requests[0], data.history[0].results[0]);
    fs.writeFileSync(file, JSON.stringify(data));
    const testCase = await report();
    assert.equal(testCase.result, null);
    assert.equal(testCase.stale, true);
  }
  fs.writeFileSync(file, original);
  assert.equal((await report()).result.passed, true);
});

for (const kind of ["reference", "multipart"])
  test("API Studio saves a scoped manual " + kind + " template without private request data", async (t) => {
    const studio = require("../gui/api-studio").studio;
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-api-manual-"));
    t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
    const upload = kind === "multipart";
    const owner = {
      name: "product",
      domain: "",
      base: "/api/v1/products",
      idField: "productId",
      upload,
      attachmentReader: !upload,
      fields: [
        { name: "source", type: "file" },
        { name: "title", type: "string" },
        { name: "receipts", type: "document", array: true },
      ],
    };
    const target = owner.base + "/{productId}" + (upload ? "/files" : "");
    const method = upload ? "POST" : "PATCH";
    const route = { id: method + " " + target, path: target, method, module: "product" };
    const read = { ...route, id: "GET " + target, method: "GET" };
    const other = { ...route, id: method + " " + target + "/status", path: target + "/status" };
    const ctx = {
      stateDir,
      scope: "test",
      revision: "one",
      info: { modules: [owner], routes: [route, other] },
      check() {},
      hidden: () => new Set(),
    };
    const library = () => studio(ctx, { operation: "library" });
    const version = (await library()).version;
    const file = upload ? { kind } : { kind, field: "source" };
    const valid = {
      name: "Attach report",
      collection: "Inventory",
      route: route.id,
      profile: "session",
      params: { productId: "selectedRecord" },
      file,
    };
    const save = (request) =>
      studio(ctx, { operation: "save", id: randomUUID(), version, confirmed: true, request });
    const marker = randomUUID();
    for (const override of [
      { file: null },
      { file: { ...file, fileId: marker } },
      { file: { ...file, sha256: marker } },
      { file: { ...file, name: "test.txt", data: marker } },
      { file: { kind: "reference", field: "title" } },
      { file: { kind: "reference", field: "receipts" } },
      { file: { kind: "reference", field: "missing" } },
      { file: upload ? { kind, field: "source" } : { kind: "multipart" } },
      { route: other.id },
      { params: { productId: marker } },
      { body: { source: "fileId" } },
      { headers: { "if-match": "version" } },
      { query: { verbose: "expanded" } },
      { profile: "anonymous" },
      { expect: { status: 200, kind: "object", path: "data" } },
    ])
      await assert.rejects(save({ ...valid, ...override }));
    if (!upload) {
      await assert.rejects(
        save(valid),
        /managed file field/,
        "A reference needs a record read to check the empty field and version",
      );
      ctx.info.routes.push(read);
      owner.upload = true;
      await assert.rejects(
        save(valid),
        /managed file field/,
        "A multipart module cannot use a Node field reference",
      );
      owner.upload = false;
      ctx.hidden = () => new Set(["source"]);
      await assert.rejects(save(valid), /managed file field/);
      ctx.hidden = () => new Set();
    }
    assert.equal((await library()).version, version);
    const saved = await save(valid);
    const reopened = await library();
    assert.deepEqual(reopened, saved);
    assert.deepEqual(reopened.requests[0].file, file);
    assert.deepEqual(reopened.requests[0].params, valid.params);
    assert.ok(!JSON.stringify(reopened).includes(marker));
    await assert.rejects(
      studio(ctx, {
        operation: "run",
        id: randomUUID(),
        version: reopened.version,
        confirmed: true,
        collection: valid.collection,
      }),
      /Review writes individually/,
    );
    assert.equal((await library()).history.length, 0);
  });
