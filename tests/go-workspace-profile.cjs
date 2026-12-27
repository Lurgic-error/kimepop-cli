const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { inventory, settings, staging, identity } = require("../gui/go-workspace-profile");
const { UserError } = require("../utils/project");
const { randomUUID, createHash } = require("node:crypto");
const fixture = require("./fixtures/go-workspace.cjs");

test("A service counts actual module directories once, distinct from its generated baseline", (t) => {
  const {
    selected: { output },
  } = paths(t);
  const files = {};
  function file(name, value, managed = true) {
    const target = path.join(output, name);
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    const body = typeof value === "string" ? value : JSON.stringify(value);
    fs.writeFileSync(target, body, { mode: 0o600 });
    if (managed) files[name] = createHash("sha256").update(body).digest("hex");
  }
  file("registry.json", { stock: {} });
  file("go.work", "go 1.26.0");
  file("services/stock/service.json", { name: "stock", runtime: "go", database: "sqlite" });
  const dir = "services/stock/internal/modules/";
  file(dir + "product/product.spec.json", { name: "product" });
  file(dir + "product/module_gen.go", "package module");
  file("release.json", { files }, false);
  file(dir + "product/old-backup.spec.json", {}, false);
  file(dir + "product/testdata/fixture.spec.json", {}, false);
  file(dir + "item/item.spec.json", { name: "item" }, false);
  file(dir + "item/module_gen.go", "package module", false);
  const state = inventory(output);
  assert.deepEqual(state.members.get("stock").modules, ["item", "product"]);
  assert.equal(state.services[0].modules, 2);
  assert.equal(state.managed[0].modules, 1);
});

function paths(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-private-scope-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = (name) => {
    const dir = path.join(root, name);
    fs.mkdirSync(dir, { mode: 0o700 });
    return dir;
  };
  const selected = {
    source: folder("source"),
    output: folder("output"),
    envDir: folder("settings"),
    locks: folder("locks"),
  };
  const data = folder("data");
  let credentials;
  const write = (name, url, extra = {}) =>
    fs.writeFileSync(
      path.join(selected.envDir, name + ".json"),
      JSON.stringify({
        ...(credentials ??= require("./fixtures/go-workspace-identity.cjs")(data)),
        JWT_AUDIENCE: name,
        SERVICE_PURPOSE: name,
        PORT: name === "stock" ? "47551" : "47552",
        DATABASE_URL: url,
        ...extra,
      }),
      {
        mode: 0o600,
      },
    );
  const review = (names, database = "sqlite") =>
    settings(
      selected,
      names.map((name) => ({ name, database, runtime: "go" })),
      names,
    );
  return { selected, write, review, data, folder };
}

test("Enterprise launches require an issuer, scoped principal, one key source and valid mutual TLS settings", (t) => {
  const { data, folder, write, review } = paths(t);
  const database = path.join(data, "stock.db");
  const other = require("./fixtures/go-workspace-identity.cjs")(folder("other"));
  const check = () => review(["stock"]);
  for (const problem of [
    { JWT_ISSUER: "" },
    { TENANT_ID: "" },
    { SERVICE_PURPOSE: " " },
    { JWT_PUBLIC_KEYS: undefined },
    { JWT_PUBLIC_KEYS: "{}" },
    { JWT_PUBLIC_KEYS: "invalid" },
    { JWT_PUBLIC_KEYS: '{"primary":"bad"}' },
    { OIDC_DISCOVERY: "true" },
    { KIMEPOP_WORKLOAD_ISSUERS: "[]" },
    { TLS_CERT_FILE: undefined },
    { TLS_KEY_FILE: other.TLS_KEY_FILE },
    { TLS_CA_FILE: other.TLS_KEY_FILE },
  ]) {
    write("stock", database, problem);
    assert.throws(check, UserError);
  }
  write("stock", database);
  assert.match(check(), /^[a-f0-9]{64}$/);
});

test("Build staging rejects a copy beneath the selected source without leaving a partial copy", (t) => {
  const { selected } = paths(t);
  // Encounter a link before a folder copy could recurse. Neither case should create the target.
  fs.symlinkSync(selected.source, path.join(selected.output, "a-link"));
  const target = path.join(selected.output, "z-copy");
  assert.throws(() => inventory(selected.output, target), UserError);
  assert.equal(fs.existsSync(target), false);
  const previous = process.env.TMPDIR;
  try {
    for (const dir of Object.values(selected)) {
      process.env.TMPDIR = dir;
      assert.throws(() => staging(selected), UserError);
    }
  } finally {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
  }
});

test("SQLite launch accepts a private database, refuses non-database files and keeps all settings separate", (t) => {
  const { selected, write, review, data, folder } = paths(t);
  const result = () => review(["stock"]);
  const file = path.join(data, "stock.db");
  write("stock", file);
  assert.match(result(), /^[a-f0-9]{64}$/);
  const db = new (require("node:sqlite").DatabaseSync)(file);
  try {
    db.exec("create table item (id integer)");
  } finally {
    db.close();
  }
  assert.match(result(), /^[a-f0-9]{64}$/);
  fs.writeFileSync(file, "Keep this private file unchanged");
  assert.throws(result, UserError);
  assert.equal(fs.readFileSync(file, "utf8"), "Keep this private file unchanged");
  for (const directory of Object.values(selected)) {
    write("stock", path.join(directory, "new.db"));
    assert.throws(result, UserError);
  }
  const shared = folder("shared");
  fs.chmodSync(shared, 0o755);
  write("stock", path.join(shared, "new.db"));
  assert.throws(result, UserError);
});

test("Local Postgres launch requires separate databases regardless of username, schema or default port spelling", (t) => {
  const { write, review } = paths(t);
  write("stock", "postgres://stock@127.0.0.1/orders");
  const check = () => review(["stock", "billing"], "postgres");
  write("billing", "postgresql://billing@127.0.0.1:5432/orders?search_path=invoices");
  assert.throws(check, UserError);
  write("billing", "postgresql://billing@127.0.0.1/payments?host=other");
  assert.throws(check, UserError);
  write("billing", "postgresql://billing@127.0.0.1/payments");
  assert.match(check(), /^[a-f0-9]{64}$/);
});

const installed = { skip: !process.env.KIMEPOP_GUI_TEST_GO };

test("Explicit folder selection never silently targets a second manifest in that folder", installed, (t) => {
  const f = fixture(t);
  const other = path.join(f.source, "other.json");
  f.save(other, f.definition);
  f.save(f.profile, { ...f.selection, manifest: other });
  assert.throws(() => identity(f.source, f.profile), UserError);
});

test(
  "Workspace status fails closed on corrupt history and preserves an unresolved claim",
  installed,
  async (t) => {
    const f = fixture(t);
    const gui = require("../gui/go-workspace")(f.source, true);
    t.after(() => gui.operations.close());
    const { locks, scope } = identity(f.source, f.profile);
    const id = randomUUID(),
      status = () => gui.commands({ action: "status", id });
    const history = path.join(locks, "outcomes.json");
    const valid = { id, task: "create", state: "complete", scope, targets: ["stock"] };
    f.save(history, [valid]);
    const result = await status();
    assert.deepEqual(result, { id, task: "create", state: "complete", targets: ["stock"] });
    for (const bad of [
      { extra: f.hidden },
      { task: "invalid" },
      { targets: [f.source] },
      { message: f.hidden },
      { previous: f.output },
      { state: "sent" },
    ]) {
      f.save(history, [{ ...valid, ...bad }]);
      await assert.rejects(status, UserError);
      f.publicOnly(gui.read());
    }
    f.save(history, []);
    const current = path.join(locks, "pending.json");
    f.save(current, { ...valid, state: "running" });
    assert.equal((await status()).state, "unknown");
    await assert.rejects(gui.commands({ action: "apply", id, confirmed: true }), UserError);
    assert.equal((await status()).state, "unknown");
    assert.ok(fs.existsSync(current));
    assert.ok(!fs.existsSync(f.output));
  },
);
