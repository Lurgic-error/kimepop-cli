// Opt-in generated-service tests. Each case provisions its own database and
// project. No connection strings, customer paths or supplied secrets are used.
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { randomBytes, randomUUID, createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { testEnvironment } = require("../verify-gui.cjs");
const postgres = require("../../tests/fixtures/private-postgres.cjs");
const documentDB = require("../../tests/fixtures/workflow-database.cjs");
const vectors = require("../../tests/field-values.json");
const driver = process.env.KP_CATALOG_DB;
const enabled = process.env.KP_OPERATIONS_LIVE === "1" && !!driver;
const binary = process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO;
if (enabled && !["sqlite", "postgres", "mysql", "mongodb"].includes(driver))
  throw Error("Unsupported private fixture");
const actor = "catalog-owner";
const managed = ["file", "image", "document"];
const hidden = ["secret", "encrypted"];
const id = (type, prefix = "test") => prefix + type[0].toUpperCase() + type.slice(1);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Avoid assertion diffs containing the response body, credentials or IDs.
class Failure extends Error {}
function check(ok, message) {
  if (!ok) throw new Failure(message);
}

async function database(t, dir, runtime) {
  if (driver === "sqlite") return { uri: () => path.join(dir, "catalog.db") };
  if (driver !== "postgres") return documentDB(t, driver, runtime);
  const pg = await postgres(t);
  t.diagnostic(pg.version);
  await pg.sql("CREATE DATABASE kp_workflow");
  return { ...pg, uri: () => pg.uri("kp_workflow") };
}

function catalog(editor, runtime) {
  const { field, moduleSpec, blank, types, scalarOnly, available } = editor;
  const design = { ...blank(), runtime, database: driver, nodeDatabase: driver, name: "field-catalog" };
  for (const name of ["category", "supplier"])
    design.modules.push({ ...moduleSpec(name), fields: [field("title", "string", true)] });
  const parcel = moduleSpec("parcel");
  const declarations = Object.fromEntries(
    vectors.map(([definition]) => {
      const [, type, arg = ""] = definition.match(/^([A-Za-z]+)(?:\((.*)\))?$/);
      return [type, arg];
    }),
  );
  const definition = (type, prefix, array = false) => {
    const f = { ...field(id(type, prefix), type), array };
    if (declarations[type]) f.arg = declarations[type];
    if (type === "object") f.properties = [field("active", "boolean", true)];
    if (type === "polymorphicRef") f.arg = "category,supplier";
    if (type === "ref") f.arg = "category";
    if (type === "enum") f.arg = "listed,local";
    return f;
  };
  const top = available(design, 0),
    nested = available(design, 1);
  const lists = top.filter((type) => !scalarOnly.includes(type));
  check(
    top.length === 42 && types.length === 42 && lists.length === 35 && nested.length === 34,
    "Field catalog dimensions changed",
  );
  parcel.fields = [
    field("title", "string", true),
    ...top.map((type) => definition(type, "test")),
    ...lists.map((type) => definition(type, "items", true)),
    { ...field("profile", "object"), properties: nested.map((type) => definition(type, "entry")) },
    { ...field("lines", "object"), array: true, properties: nested.map((type) => definition(type, "entry", true)) },
  ];
  design.modules.push(parcel);
  return { design, top, lists, nested };
}

function samples(category, supplier) {
  const native = {
    string: ["Catalog", false],
    text: ["A short description", false],
    email: ["owner@example.org", "invalid"],
    number: [2.5, false],
    integer: [21, 0.25],
    boolean: [false, "other"],
    date: ["2024-02-29T12:00:00.000Z", "2025-02-29"],
    enum: ["local", "unknown"],
    object: [{ active: true }, { missing: true }],
    json: [{ tags: ["one", "two"] }, 42],
    ref: [category, 42],
    objectId: ["507f1f77bcf86cd799439011", "bad"],
    actor: [{ userId: "example-actor" }, { userId: "" }],
    attachment: [
      {
        attachmentId: "sample",
        storedName: "file.txt",
        originalName: "file.txt",
        size: 17,
        mimeType: "text/plain",
        url: "/files/sample",
      },
      { size: -1 },
    ],
  };
  for (const [declaration, good, bad] of vectors) native[declaration.split("(")[0]] = [good, bad[0]];
  for (const type of hidden) native[type][0] = randomBytes(22).toString("hex");
  native.polymorphicRef[0] = { module: "supplier", id: supplier };
  return native;
}

function payload({ top, lists, nested }, values) {
  const pairs = (types, prefix, array = false) =>
    Object.fromEntries(types.map((type) => [id(type, prefix), array ? [values[type][0]] : values[type][0]]));
  return {
    title: "Entry",
    ...pairs(
      top.filter((type) => !managed.includes(type) && type !== "sequence"),
      "test",
    ),
    ...pairs(lists, "items", true),
    profile: pairs(nested, "entry"),
    lines: [pairs(nested, "entry", true)],
  };
}

function verify(expected, actual, label = "record") {
  if (Array.isArray(expected)) {
    check(Array.isArray(actual) && actual.length === expected.length, label + " list changed");
    expected.forEach((v, i) => verify(v, actual[i], label + "[]"));
  } else if (expected && typeof expected === "object") {
    check(actual && typeof actual === "object" && !Array.isArray(actual), label + " object missing");
    for (const [key, value] of Object.entries(expected)) {
      if (key === id("secret") || key === id("encrypted")) {
        check(!Object.hasOwn(actual, key), label + " exposed a private field");
        continue;
      }
      verify(value, actual[key], label + "." + key);
    }
  } else check(actual === expected, label + " value changed");
}

// Only the two private connection helpers above can provide the source.
// Inspect generated data directly to distinguish protected storage from
// silently dropped fields. No stored values are printed or exported.
async function storage(db, runtime, record, values) {
  const go = runtime === "go";
  const json = (v) => (typeof v === "string" ? JSON.parse(v) : v);
  const sql =
    go && !["mysql", "mongodb"].includes(driver)
      ? "SELECT data FROM kp_records"
      : "SELECT payload FROM kp_documents";
  let rows;
  if (driver === "sqlite") {
    const file = new (require("node:sqlite").DatabaseSync)(db.uri(), { readOnly: true });
    try {
      rows = file.prepare(sql).all();
    } finally {
      file.close();
    }
  } else if (driver === "postgres") rows = await db.sql(sql, [], "kp_workflow");
  else if (driver === "mongodb") {
    const { MongoClient } = require("mongoose").mongo;
    const client = new MongoClient(db.uri(), { serverSelectionTimeoutMS: 5000 });
    try {
      await client.connect();
      rows = await client
        .db("kp_workflow")
        .collection(go ? "kp_documents" : "parcels")
        .find({})
        .toArray();
    } finally {
      await client.close();
    }
  } else {
    const config = new URL(db.uri().replace(/^([^@]+)@tcp\(([^)]+)\)/, "mysql://$1@$2"));
    check(
      config.hostname === "127.0.0.1" && config.pathname === "/kp_workflow",
      "Unexpected private MySQL fixture",
    );
    const client = await require("mysql2/promise").createConnection({
      host: config.hostname,
      port: Number(config.port),
      database: "kp_workflow",
      user: config.username,
      password: config.password,
      serverPublicKey: fs.readFileSync(db.settings.MYSQL_SERVER_PUBLIC_KEY_FILE, "utf8"),
    });
    try {
      rows = (await client.query(sql))[0];
    } finally {
      await client.end();
    }
  }
  const raw = JSON.stringify(rows);
  for (const key of hidden) check(!raw.includes(values[key][0]), "Private value found in raw rows");
  const saved = rows
    .map((row) => {
      if (go && (driver === "mysql" || driver === "mongodb")) {
        // The number register also stores bare IDs and counters in this
        // collection. Inspect every row above, but decode records only.
        const data = driver === "mysql" ? json(row.payload) : row.data;
        const payload = data?.Payload ?? data?.payload;
        return typeof payload === "string" && payload.startsWith("{") ? json(payload) : undefined;
      }
      if (driver === "mongodb") return row;
      return json(row.payload ?? row.data);
    })
    .find((row) => row?.parcelId === record);
  check(saved?.[id("secret")]?.startsWith("scrypt$"), "Missing protected secret");
  check(saved?.[id("encrypted")]?.startsWith(go ? "kp-v1." : "aes-gcm:1:"), "Missing protected value envelope");
}

async function exercise(t, runtime, dir, db, stage) {
  const go = runtime === "go";
  const editor = await import("../../gui/web/design.mjs");
  const data = catalog(editor, runtime);
  const { design, top, lists, nested } = data;
  const root = path.join(dir, design.name);
  const cli = go ? [binary] : [process.execPath, require.resolve("../../bin/cli")];
  // Optional paired builds for the generated-field input fix. The first
  // binary creates the project. All reviews and upgrades use the candidate.
  const previous = go && process.env.KP_CATALOG_GO_FROM;
  if (previous) check(path.isAbsolute(previous) && previous !== binary, "Use a distinct baseline binary");
  const initial = previous ? [previous] : cli;
  const env = {
    ...testEnvironment(process.env, dir),
    KIMEPOP_GO: binary,
    KIMEPOP_GUI_TEST_GO: binary,
    GOMAXPROCS: "2",
    GOFLAGS: "-p=1",
    GOPROXY: "off",
    NODE_ENV: "test",
    APP_ENV: "development",
    LOG_LEVEL: "silent",
    DATABASE_URL: db.uri(),
    DB_DRIVER: driver,
    ...db.settings,
    AUTH_MODE: "jwt",
    JWT_SECRET: randomBytes(48).toString("hex"),
    KIMEPOP_FIELD_KEY: randomBytes(32).toString("base64"),
  };
  function invoke(cwd, argv, label) {
    stage(label);
    const result = spawnSync(argv[0], argv.slice(1), {
      cwd,
      env,
      encoding: "utf8",
      stdio: "pipe",
      timeout: 120000,
      maxBuffer: 8 << 20,
    });
    check(result.status === 0, "command failed");
  }
  const run = (...args) => invoke(root, [...cli, ...args], args.slice(0, 2).join(" "));
  for (const [i, argv] of editor.commands(editor.plan(design)).entries())
    invoke(i === 0 ? dir : root, [...initial, ...argv], "generate module " + i);
  if (go) {
    if (["sqlite", "postgres"].includes(driver)) run("migrate", "create", "initial");
    run("migrate", "apply");
  } else if (driver !== "mongodb") invoke(root, [process.execPath, "src/db.js", "migrate"], "Node migration");
  const workspace = require("../../gui/project")(root, cli);
  const stateDir = path.join(dir, "runtime");
  fs.mkdirSync(stateDir, { mode: 0o700 });
  const ops = require("../../gui/operations")({
    root,
    stateDir,
    cli,
    read: workspace.read,
    env: () => ({ ...env }),
  });
  const operate = (action, params = {}) =>
    ops.handle({ id: randomUUID(), action, revision: workspace.read().revision, confirmed: true, ...params });
  async function lifecycle(action) {
    stage("service " + action);
    await operate(action);
    for (let i = 0; i < 1200; i++) {
      const state = ops.managedServer().status;
      // A running server correctly keeps the project busy. Wait only for
      // the start/stop request, not for all project activity to stop.
      if ((state === "Running" || !ops.busy()) && !(await ops.handle({ action: "status" })).current) {
        check(state === (action === "stop" ? "Stopped" : "Running"), "unexpected service outcome");
        return;
      }
      await delay(125);
    }
    throw new Failure("service timed out");
  }
  const permissions = ["parcel:*", "category:*", "supplier:*", "console:listFiles", "console:downloadFile"];
  const denied = [400, 403, 404, 422];
  async function api(method, route, body, want, grants = permissions) {
    const token = require("jsonwebtoken").sign({ userId: actor, permissions: grants }, env.JWT_SECRET, {
      expiresIn: "2m",
    });
    const form = body instanceof FormData;
    const res = await fetch(ops.origin() + "/api/v1/" + route, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: {
        Authorization: "Bearer " + token,
        ...(body !== undefined && !form ? { "Content-Type": "application/json" } : {}),
      },
      body: body === undefined ? undefined : form ? body : JSON.stringify(body),
    });
    const bytes = Buffer.from(await res.arrayBuffer());
    check([want].flat().includes(res.status), "HTTP " + res.status + " expected " + want);
    if (res.status >= 400) return;
    if (res.headers.has("Content-Disposition")) return bytes;
    return JSON.parse(bytes.toString()).data;
  }
  try {
    stage("source reopening");
    const module = () => workspace.read().design.modules.find((m) => m.name === "parcel");
    const covered = () => new Set(module().fields.map((f) => f.type));
    check(covered().size === 42, "some types missing on disk");
    const hook = path.join(root, go ? "internal/modules/parcel/hooks.go" : "src/modules/parcel/entities/parcel.js");
    fs.appendFileSync(hook, "\n// Local domain hook retained.\n");
    const authored = fs.readFileSync(hook, "utf8");
    await lifecycle("start");
    stage("create reference targets");
    const category = (await api("POST", "categories", { title: "Category" }, 201)).categoryId;
    const supplier = (await api("POST", "suppliers", { title: "Supplier" }, 201)).supplierId;
    check(!!category && !!supplier, "missing target identity");
    const values = samples(category, supplier);
    const body = payload(data, values);
    stage("initial valid create");
    const first = await api("POST", "parcels", body, 201);
    check(!!first.parcelId, "missing record identity");
    const route = "parcels/" + first.parcelId;
    const get = () => api("GET", route, undefined, 200);
    stage("read scalar, array and nested values");
    verify(body, await get());
    check(first[id("sequence")] === "1", "expected first generated sequence");
    await api("GET", route, undefined, 403, ["parcel:create"]);
    stage("verify protected persistence");
    await storage(db, runtime, first.parcelId, values);
    t.diagnostic("All ordinary fields saved, server numbering and two private values verified");
    if (previous) {
      await lifecycle("stop");
      stage("review previous Go runtime");
      const write = "internal/core/write.go";
      const before = digest(fs.readFileSync(path.join(root, write)));
      const saved = workspace.read();
      const plan = await workspace.review(saved.revision, saved.design, "upgrade");
      const code = plan.files.filter((entry) => entry.path.endsWith(".go"));
      check(code.length === 1 && code[0].path === write && code[0].action === "Update", "Unexpected Go code drift");
      workspace.apply(plan.id);
      check(before !== digest(fs.readFileSync(path.join(root, write))), "Upgrade did not refresh request input");
      check(fs.readFileSync(hook, "utf8") === authored, "Authored Go file changed during upgrade");
      await lifecycle("start");
      stage("read existing data from previous Go runtime");
      verify({ ...body, [id("sequence")]: "1", version: 1 }, await get());
      t.diagnostic("Only internal/core/write.go changed among Go files. First record and authored hook survived.");
    }
    const bad = (type) => values[type][1];
    let failures = 0;
    const refuse = async (label, content, codes = [400, 422]) => {
      stage("invalid " + label);
      await api("POST", "parcels", { title: "Rejected", ...content }, codes);
      failures++;
    };
    for (const type of top)
      await refuse(
        type,
        { [id(type)]: bad(type) },
        managed.includes(type) || type === "polymorphicRef" ? denied : [400, 422],
      );
    for (const type of lists) await refuse(type + " list", { [id(type, "items")]: [values[type][0], bad(type)] });
    for (const type of nested) {
      await refuse(type + " property", { profile: { [id(type, "entry")]: bad(type) } });
      await refuse(type + " nested list", { lines: [{ [id(type, "entry")]: [values[type][0], bad(type)] }] });
    }
    stage("verify rollback and access");
    await api("POST", "parcels", { title: "Forbidden", [id("polymorphicRef")]: values.polymorphicRef[0] }, 403, [
      "parcel:create",
    ]);
    await api("PATCH", route, { version: 1, lines: [{ entryActor: [{}] }] }, [400, 422]);
    stage("reject an explicit number alongside a valid edit");
    await api("PATCH", route, { version: 1, title: "Rejected", [id("sequence")]: "9" }, [400, 422]);
    check((await get()).version === 1, "invalid request altered version");
    check((await api("GET", "parcels", undefined, 200)).length === 1, "invalid writes persisted");
    const second = await api("POST", "parcels", { title: "Second" }, 201);
    check(second[id("sequence")] === "2", "invalid writes consumed a number");
    t.diagnostic(failures + " rejected create cases, unchanged version, denied grants and consecutive numbering");

    const uploads = [
      ["file", "notes.txt", "text/plain", Buffer.from("Synthetic notes")],
      [
        "image",
        "sample.png",
        "image/png",
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          "base64",
        ),
      ],
      ["document", "policy.txt", "text/plain", Buffer.from("Synthetic policy")],
    ];
    const attachments = [];
    const authorize = async (file) =>
      operate("link", {
        file: file.fileId,
        sha256: file.sha256,
        module: "parcel",
        recordId: first.parcelId,
        actor,
      });
    for (const [type, name, mime, bytes] of uploads) {
      stage("upload " + type);
      const sha256 = digest(bytes);
      let fileId;
      if (go) {
        const form = new FormData();
        form.set("file", new Blob([bytes], { type: mime }), name);
        fileId = (await api("POST", route + "/files", form, 201)).fileId;
      } else {
        await operate("upload", { name, type: mime, data: bytes.toString("base64") });
        fileId = (await operate("status")).files.find((item) => item.name === name)?.id;
        await authorize({ fileId, sha256 });
      }
      check(!!fileId, "file identity missing");
      attachments.push({ type, bytes, fileId, sha256 });
    }
    const refs = Object.fromEntries(
      attachments.map((item) => [
        id(item.type),
        item.type === "document" ? { fileId: item.fileId, sha256: item.sha256 } : item.fileId,
      ]),
    );
    // Go attaches each upload directly. Node stores it separately until
    // the authorized owner links the three references in a single write.
    const version = go ? 1 + uploads.length : 1;
    check((await get()).version === version, "unexpected version after uploads");
    stage("incorrect image and document metadata");
    await api("PATCH", route, { version, [id("image")]: attachments[0].fileId }, denied);
    await api(
      "PATCH",
      route,
      { version, [id("document")]: { ...refs[id("document")], sha256: "0".repeat(64) } },
      denied,
    );
    stage("link files");
    await api("PATCH", route, { version, ...refs }, 200);
    const assertFiles = async () => {
      const files = await api("GET", route + "/files", undefined, 200);
      check(files.length === 3, "expected three file references");
      for (const file of attachments) {
        const bytes = await api("GET", route + "/files/" + file.fileId, undefined, 200);
        check(Buffer.isBuffer(bytes) && bytes.equals(file.bytes), "file content changed");
      }
    };
    stage("public read and verified file downloads");
    verify({ ...body, ...refs, version: version + 1 }, await get());
    await assertFiles();
    t.diagnostic("Managed file, image and document verified by content, wrong MIME and checksum refused");
    await lifecycle("stop");
    stage("review framework upgrade");
    const original = workspace.read();
    workspace.apply((await workspace.review(original.revision, original.design, "upgrade")).id);
    stage("existing project edit");
    const current = workspace.read();
    const changed = current.design.modules.find((m) => m.name === "parcel").fields.find((f) => f.name === "title");
    changed.options = { ...changed.options, description: "Shipment title" };
    workspace.apply((await workspace.review(current.revision, current.design)).id);
    run("generate");
    stage("source preservation");
    check(fs.readFileSync(hook, "utf8") === authored, "authored file changed");
    check(
      covered().size === 42 &&
        module().fields.find((f) => f.name === "title").options.description === "Shipment title",
      "field edit not retained",
    );
    await lifecycle("start");
    stage("reopen after upgrade");
    verify({ ...body, ...refs, version: version + 1 }, await get());
    if (!go) {
      check(
        (await api("GET", route + "/files", undefined, 200)).length === 0,
        "an expired file grant survived restart",
      );
      for (const file of attachments) await authorize(file);
    }
    await assertFiles();
    await api("PATCH", route, { version: version + 1, [id("actor")]: {} }, [400, 422]);
    stage("reject a null number after regeneration");
    await api("PATCH", route, { version: version + 1, title: "Rejected", [id("sequence")]: null }, [400, 422]);
    stage("confirm an ordinary edit after regeneration");
    await api("PATCH", route, { version: version + 1, title: "Revised" }, 200);
    verify({ ...body, ...refs, title: "Revised", [id("sequence")]: "1", version: version + 2 }, await get());
    await storage(db, runtime, first.parcelId, values);
    t.diagnostic(
      "Reviewed upgrade, authored hook, existing project edit, regeneration, restart and version " +
        (version + 2) +
        " verified",
    );
  } finally {
    await ops.close();
    await workspace.console.close();
  }
}

for (const runtime of ["node", "go"])
  test(
    runtime + " " + driver + " all 42 generated field types",
    {
      skip: !enabled,
      timeout: 750000,
    },
    async (t) => {
      check(!!binary && path.isAbsolute(binary), "Set KIMEPOP_GO to the matching CLI binary");
      const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-fields-live-")));
      const oldHome = process.env.KIMEPOP_GUI_HOME;
      process.env.KIMEPOP_GUI_HOME = path.join(dir, "state");
      let step = "setup";
      try {
        const db = await database(t, dir, runtime);
        await exercise(t, runtime, dir, db, (s) => (step = s));
      } catch (error) {
        // In particular, never surface third-party driver errors or command output.
        throw Error(step + " · " + (error instanceof Failure ? error.message : "Local fixture failed"));
      } finally {
        if (oldHome === undefined) delete process.env.KIMEPOP_GUI_HOME;
        else process.env.KIMEPOP_GUI_HOME = oldHome;
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      }
    },
  );
