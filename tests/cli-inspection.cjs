const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");

const cli = path.join(__dirname, "../bin/cli.js");
const go = process.env.KIMEPOP_GO || process.env.KIMEPOP_GUI_TEST_GO;
const node = [process.execPath, cli];
const options = {
  transitions: { draft: ["published"], published: ["retired"], retired: [] },
  permissions: { read: "inventory:read" },
};
function run(cwd, command, args, expected = 0) {
  const [exe, ...prefix] = command;
  const result = spawnSync(exe, [...prefix, ...args], { cwd, encoding: "utf8", timeout: 60000 });
  assert.ifError(result.error);
  assert.equal(result.status, expected, args[0] + " failed. " + result.stderr.slice(-450));
  if (expected) {
    assert.equal(result.stdout, "", "invalid source must never produce partial results");
    return result.stderr;
  }
  return result.stdout;
}
function fixture(t, command = node) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-cli-inspect-"));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  run(dir, command, ["new", "warehouse", "--db", "sqlite"]);
  const root = path.join(dir, "warehouse");
  const call = (...args) => run(root, command, args);
  call("m", "category", "--fields", "title:string!");
  call(
    "m",
    "product",
    "--fields",
    "name:string!,categoryId:ref(category)!",
    "--statuses",
    "draft,published,retired",
    "--module-options",
    JSON.stringify(options),
  );
  call("add-sub-module", "product", "line", "--fields", "note:string!");
  return {
    root,
    call,
    json: (...args) => JSON.parse(call(...args)),
    bad: (...args) => run(root, command, args, 1),
  };
}
function tree(root) {
  const hash = createHash("sha256");
  for (const file of fs.readdirSync(root, { recursive: true }).sort()) {
    const full = path.join(root, file);
    hash.update(file);
    if (fs.statSync(full).isFile()) hash.update(fs.readFileSync(full));
  }
  return hash.digest("hex");
}
const names = ["category", "product", "product/line"];
test("inspection rejects a broken status graph before normalization can omit states", () => {
  const { normalizeSpec } = require("../utils/spec");
  const spec = { name: "application", fields: { title: "string" }, statuses: ["created", "sent"] };
  for (const override of [
    { statuses: ["created", "created"] },
    { statuses: ["created", ""] },
    { statuses: "created,sent" },
    { transitions: { cretaed: ["sent"] } },
    { transitions: { created: false } },
    { transitions: { created: ["sent", "sent"] } },
    { transitions: [] },
    { statuses: [], transitions: { created: ["sent"] } },
    { initialStatus: "sent", statuses: [] },
  ])
    assert.throws(
      () => normalizeSpec({ ...spec, ...override }),
      /status|transitions/i,
      JSON.stringify(override),
    );
  assert.equal(normalizeSpec({ ...spec, transitions: {} }).transitions, null);
  assert.deepEqual(normalizeSpec({ ...spec, transitions: { created: ["sent"] } }).transitions, {
    created: ["sent"],
    sent: [],
  });
});

test("Node inspection includes embedded IAM and reflects reviewed actions before regeneration", (t) => {
  const { root, json, call, bad } = fixture(t);
  call("add-iam");
  const info = json("inspect");
  assert.equal(info.iam, true);
  assert.deepEqual(info.modules, [...names, "roles", "sessions", "users"]);
  const product = path.join(root, "src/modules/product/product.spec.js");
  const definition = JSON.parse(
    require("../gui/source-inspector").staticNodeSpec(fs.readFileSync(product, "utf8")).json,
  );
  definition.basePath = "stock-items";
  definition.actions = ["list", "find"];
  definition.customActions = {
    requestReview: {
      builtin: "publish",
      target: "collection",
      event: "REVIEW_REQUESTED",
      path: "request-review",
      method: "POST",
      permission: "inventory:submit",
    },
  };
  fs.writeFileSync(product, "// local change\nmodule.exports = " + JSON.stringify(definition));
  const before = tree(root);
  const routes = json("routes");
  assert.ok(
    routes.some(
      (r) =>
        r.module === "product" &&
        r.action === "requestReview" &&
        r.method === "POST" &&
        r.path === "/api/v1/stock-items/request-review" &&
        r.permission === "inventory:submit",
    ),
  );
  assert.ok(!routes.some((r) => r.module === "product" && r.action === "delete"));
  assert.ok(routes.some((r) => r.module === "product/line" && r.path === "/api/v1/stock-items/lines"));
  assert.equal(tree(root), before);
  const preset = path.join(root, "src/modules/users/user.spec.js");
  assert.ok(fs.existsSync(preset));
  fs.appendFileSync(preset, "\n// changed\n");
  assert.match(bad("inspect"), /static/i);
});
test("Node inspection resolves a parent and a reference without writing, requiring a database or evaluating source", (t) => {
  const { root, json, call, bad } = fixture(t);
  const before = tree(root);
  assert.deepEqual(json("inspect"), {
    project: "warehouse",
    database: "sqlite",
    enterprise: false,
    iam: false,
    modules: names,
    generator: require("../package.json").version,
  });
  assert.deepEqual(json("validate", "--json"), { modules: names, valid: true });
  assert.deepEqual(json("graph"), {
    nodes: names,
    edges: [
      { from: "product", field: "categoryId", to: "category" },
      { from: "product/line", field: "product", to: "product" },
    ],
  });
  assert.match(call("graph", "--dot"), /"product\/line" -> "product" \[label="product"\];/);
  const routes = json("routes");
  assert.ok(
    routes.some(
      (r) =>
        r.module === "product" &&
        r.path === "/api/v1/products" &&
        r.action === "list" &&
        r.method === "GET" &&
        r.permission === "inventory:read",
    ),
  );
  assert.ok(
    routes.some(
      (r) =>
        r.module === "product/line" && r.path === "/api/v1/products/lines/{lineId}" && r.action === "find",
    ),
  );
  assert.deepEqual(json("workflow", "show", "product"), {
    initial: "draft",
    managed: null,
    statuses: Object.keys(options.transitions),
    transitions: options.transitions,
  });
  assert.match(call("workflow", "check", "product", "draft", "published"), /transition exists in graph/);
  assert.match(call("workflow", "check", "product", "retired", "retired"), /transition exists in graph/);
  assert.match(bad("workflow", "check", "product", "published", "draft"), /transition absent/i);
  assert.match(bad("workflow", "check", "product", "unknown", "unknown"), /transition absent/i);
  assert.match(bad("workflow", "show", "category"), /module with statuses/i);
  assert.match(bad("workflow", "show", "notHere"), /module with statuses/i);
  assert.equal(tree(root), before);
  const nested = path.join(root, "src/modules/product/line");
  assert.deepEqual(JSON.parse(run(nested, node, ["validate"])).modules, names);
});
test("Node inspection never silently omits broken, ambiguous or executable specs", (t) => {
  const { root, bad } = fixture(t);
  const file = path.join(root, "src/modules/category/category.spec.js");
  const text = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, "require('fs').writeFileSync('should-not-run','executed');\n" + text);
  for (const command of ["inspect", "graph", "routes", "validate"]) {
    const error = bad(command);
    assert.match(error, /static/i);
    assert.doesNotMatch(error, /should-not-run/);
  }
  assert.equal(fs.existsSync(path.join(root, "should-not-run")), false);
  fs.writeFileSync(file, text);
  const product = path.join(root, "src/modules/product/product.spec.js");
  const item = fs.readFileSync(product, "utf8");
  fs.writeFileSync(product, item.replace('"to": "category"', '"to": "unknown"'));
  assert.match(bad("validate"), /unknown.*no module spec/i);
  fs.writeFileSync(product, item);
  const second = path.join(path.dirname(file), "copy.spec.js");
  fs.writeFileSync(second, text);
  assert.match(bad("routes"), /ambiguous|multiple/i);
  fs.unlinkSync(second);
  const definition = JSON.parse(require("../gui/source-inspector").staticNodeSpec(text).json);
  definition.basePath = "Products";
  fs.writeFileSync(file, "module.exports = " + JSON.stringify(definition));
  assert.match(bad("routes"), /route|mount/i);
});
test(
  "Go and Node inspection agree for the same generated project",
  { skip: !go && "Set KIMEPOP_GO for cross-runtime comparisons." },
  (t) => {
    const left = fixture(t, [go]),
      right = fixture(t);
    for (const args of [["validate"], ["graph"], ["workflow", "show", "product"]])
      assert.deepEqual(right.json(...args), left.json(...args));
    assert.equal(left.call("graph", "--dot"), right.call("graph", "--dot"));
    const { generator: a, ...infoA } = left.json("inspect"),
      { generator: b, ...infoB } = right.json("inspect");
    assert.ok(a && b);
    assert.deepEqual(infoB, infoA);
    const ordered = (routes) =>
      routes.sort((a, b) => (a.method + " " + a.path).localeCompare(b.method + " " + b.path));
    assert.deepEqual(ordered(right.json("routes")), ordered(left.json("routes")));
  },
);

const explain = (actor, action, ...options) => [
  "permissions",
  "explain",
  "--actor",
  actor,
  "--module",
  "product",
  "--action",
  action,
  ...options,
];

test("Only the permission snapshot retains the exact role seed", (t) => {
  const { inspectionFiles } = require("../gui/project");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-cli-seed-"));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const seed = "src/modules/roles/seed/roles.json";
  for (const file of [
    seed,
    "src/modules/roles/seed/people.json",
    "src/modules/orders/seed/roles.json",
    ".env",
  ]) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), "[]");
  }
  assert.deepEqual([...inspectionFiles(root).keys()], []);
  assert.deepEqual([...inspectionFiles(root, { roleSeed: true }).keys()], [seed]);
});

test("Node permission checks use seed roles and the generated matcher without executing the project", (t) => {
  const { root, call } = fixture(t);
  call("add-iam");
  const seed = path.join(root, "src/modules/roles/seed/roles.json");
  const roles = JSON.parse(fs.readFileSync(seed));
  roles.push({ name: "viewer", permissions: ["inventory:read"], description: "private-role-note" });
  fs.writeFileSync(seed, JSON.stringify(roles));
  const matcher = path.join(root, "src/core/utils/authorize.js");
  const { hasPermission } = require(matcher);
  fs.appendFileSync(matcher, "\nrequire('fs').writeFileSync('evaluated', 'unexpected');\n");
  const before = tree(root);
  const lines = call("permissions", "matrix").trimEnd().split("\n");
  assert.equal(lines.shift(), "role\tmodule\taction\tpermission\troute grant");
  assert.ok(lines.includes('"viewer"\tproduct\tfind\tinventory:read\tallow'));
  assert.ok(lines.includes('"viewer"\tproduct\tcreate\tproduct:create\tdeny'));
  assert.ok(lines.includes('"administrator"\tproduct/line\tlist\tline:read\tallow'));
  assert.ok(lines.every((line) => !line.includes("private-role-note")));
  for (const line of lines) {
    const [label, , , grant, verdict] = line.split("\t");
    const grants = roles.find((r) => r.name === JSON.parse(label)).permissions;
    assert.equal(verdict, hasPermission(grants, grant) ? "allow" : "deny");
  }
  assert.match(
    call(...explain("viewer", "list")),
    /^allow inventory:read \(route grant\)\nSynthetic declaration check only\./,
  );
  assert.match(
    call(...explain("administrator", "find", "--grants", "product:create")),
    /^deny inventory:read \(missing grant\)/,
  );
  assert.match(call(...explain("unknown", "list")), /^deny inventory:read \(missing grant\)/);
  assert.match(
    call(...explain("unknown", "list", "--grants", "product:create,inventory:*")),
    /^allow inventory:read/,
  );
  assert.equal(tree(root), before);
  assert.equal(fs.existsSync(path.join(root, "evaluated")), false);
});

test("Node permission explanations require both grants on a record query and follow the reviewed source", (t) => {
  const { root, call, bad } = fixture(t);
  const file = path.join(root, "src/modules/product/product.spec.js");
  const spec = JSON.parse(
    require("../gui/source-inspector").staticNodeSpec(fs.readFileSync(file, "utf8")).json,
  );
  spec.actions = ["list", "find"];
  spec.customActions = {
    byName: {
      builtin: "records",
      target: "query",
      method: "GET",
      path: "by-name",
      permission: "stock:query",
      projection: { filters: { needle: "name" }, columns: { title: "name" }, limit: 4 },
    },
  };
  fs.writeFileSync(file, "module.exports = " + JSON.stringify(spec));
  const before = tree(root);
  const matrix = call("permissions", "matrix");
  assert.ok(matrix.includes("-\tproduct\tbyName\tstock:query + inventory:read\tunassigned"));
  assert.doesNotMatch(matrix, /\tproduct\tcreate\t/);
  for (const partial of ["stock:query", "inventory:read"]) {
    assert.match(
      call(...explain("synthetic", "byName", "--grants", partial)),
      /^deny stock:query \+ inventory:read \(missing grant\)/,
    );
  }
  assert.match(
    call(...explain("synthetic", "byName", "--grants", "stock:query,inventory:read")),
    /^allow stock:query \+ inventory:read/,
  );
  assert.match(bad(...explain("administrator", "create")), /unknown action/i);
  assert.equal(tree(root), before);
  // Invalid source diagnostics should never print strings from the source.
  spec.actions = ["private-route-note"];
  fs.writeFileSync(file, "module.exports = " + JSON.stringify(spec));
  const failure = bad("permissions", "matrix");
  assert.doesNotMatch(failure, /private-route-note/);
  assert.match(failure, /static module/i);
  spec.actions = ["list", "find"];
  spec.permissions = { read: false };
  fs.writeFileSync(file, "module.exports = " + JSON.stringify(spec));
  assert.match(bad("permissions", "matrix"), /permission/i);
});

test("Node permission inspection rejects ambiguous actors, corrupt seeds and dynamic specs without partial output", (t) => {
  const { root, call, bad } = fixture(t);
  call("add-iam");
  const seed = path.join(root, "src/modules/roles/seed/roles.json");
  const admin = JSON.parse(fs.readFileSync(seed))[0];
  const reader = { name: "viewer", permissions: ["inventory:read"] };
  for (const args of [
    ["--grants", ""],
    ["--grants", "stock:create,*,"],
  ]) {
    assert.match(bad(...explain("administrator", "find", ...args)), /grant/i);
  }
  for (const args of [
    ["--actor", "other"],
    ["--module", "category"],
    ["--action", "list"],
    ["--grants", "*", "--grants", "inventory:read"],
    ["--record", "{}", "--record", "{}"],
    ["--claims", "{}", "--claims", "{}"],
  ]) {
    assert.match(bad(...explain("administrator", "find", ...args)), /only once/i);
  }
  for (const raw of [
    "broken-private-role-note",
    JSON.stringify([admin, reader, reader]),
    '[{"name":"viewer","permissions":[],"permissions":["*"]}]',
    JSON.stringify([admin, { name: "viewer", permissions: ["bad\tprivate-role-note"] }]),
    JSON.stringify([admin, { name: "viewer", permissions: "*" }]),
  ]) {
    fs.writeFileSync(seed, raw);
    const error = bad("permissions", "matrix");
    assert.match(error, /role seed/i);
    assert.doesNotMatch(error, /private-role-note/i);
  }
  fs.unlinkSync(seed);
  assert.match(bad(...explain("administrator", "list")), /role seed/i);
  fs.writeFileSync(seed, JSON.stringify([admin]));
  const file = path.join(root, "src/modules/product/product.spec.js");
  fs.appendFileSync(file, "\nrequire('fs').writeFileSync('executed', 'unexpected');\n");
  assert.match(bad("permissions", "matrix"), /static/i);
  assert.equal(fs.existsSync(path.join(root, "executed")), false);
});

test(
  "Go and Node permission inspection agree on declared routes and explicit grants",
  { skip: !go && "Set KIMEPOP_GO for cross-runtime comparisons." },
  (t) => {
    const left = fixture(t, [go]),
      right = fixture(t);
    const rows = (project) => project.call("permissions", "matrix").trimEnd().split("\n").sort();
    assert.deepEqual(rows(right), rows(left));
    for (const grants of ["inventory:read", "product:create", "inventory:*", "*"]) {
      const args = explain("operator", "find", "--grants", grants);
      assert.equal(right.call(...args).split("\n")[0], left.call(...args).split("\n")[0]);
    }
  },
);
