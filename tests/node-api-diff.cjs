const test = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const cli = require.resolve("../bin/cli");
const shared = () => import("../gui/web/api-diff.mjs");
const empty = { openapi: "3.0.3", paths: {} };
const foldedNames = { ...empty, extra: { id: 0, "\u0130D": 1 } };
const distinctNames = { ...empty, extra: { ss: 0, "\u00df": 1 } };
function sample() {
  return {
    ...empty,
    paths: {
      "/shops": {
        get: {
          operationId: "listShops",
          "x-permission": "shop:read",
          security: [{ bearerAuth: [] }],
          parameters: [{ name: "limit", in: "query" }],
          responses: {
            200: {
              description: "Success",
              content: { "application/json": { schema: { $ref: "#/components/schemas/Shop" } } },
            },
          },
        },
        post: { operationId: "createShop", requestBody: { required: true } },
      },
    },
    components: {
      schemas: {
        Shop: {
          type: "object",
          required: ["name"],
          properties: {
            name: { type: "string", description: "Title", example: "Fixture", maxLength: 25 },
            count: { type: "integer" },
          },
        },
      },
    },
  };
}

test("API diff compares Go wire keys before additions without mutating either document", async () => {
  const { compareOpenAPI, validateOpenAPI } = await shared();
  const before = sample();
  const after = sample();
  after.paths["/shops"].get.description = "Narrative only";
  after.components.schemas.Shop.properties.name.example = "Another example";
  after.components.schemas.Shop.properties.name.description = "Another description";
  after.components.schemas.Shop.properties.count = { type: "integer", example: 0 };
  after.paths["/shops"].get.parameters = [{ in: "query", name: "limit" }];
  const left = JSON.stringify(before);
  const right = JSON.stringify(after);
  assert.equal(validateOpenAPI(before), undefined);
  assert.deepEqual(compareOpenAPI(before, right), []);
  assert.equal(JSON.stringify(before), left);
  assert.equal(JSON.stringify(after), right);
  delete after.paths["/shops"].post;
  after.paths["/shops"].get["x-permission"] = "shop:changed";
  after.paths["/accounts"] = { get: {} };
  after.components.schemas.Shop.properties.name.maxLength++;
  delete after.components.schemas.Shop.properties.count;
  after.components.schemas.Shop.required = [];
  after.components.schemas.Shop.properties.status = { type: "string" };
  assert.deepEqual(compareOpenAPI(left, after), [
    { key: "GET /shops", change: "changed" },
    { key: "POST /shops", change: "removed" },
    { key: "Shop.count", change: "removed" },
    { key: "Shop.name", change: "changed" },
    { key: "schema Shop", change: "changed" },
    { key: "GET /accounts", change: "added" },
    { key: "Shop.status", change: "added" },
  ]);
});

test("API diff respects method scope, array order, UTF-8 ordering and inert reference strings", async () => {
  const { compareOpenAPI } = await shared();
  const left = sample();
  const after = sample();
  after.paths["/shops"].get.responses["200"].description = "A changed nested response";
  after.paths["/shops"].post.requestBody = { $ref: "https://invalid.example/ignored" };
  after.paths["/shops"].trace = {};
  after.paths["/unrelated"] = { head: {}, options: {}, delete: {}, patch: {}, put: {} };
  after.paths["/\u{10000}"] = { get: {} };
  after.paths["/\uE000"] = { get: {} };
  assert.deepEqual(
    compareOpenAPI(left, after).map(({ key }) => key),
    [
      "GET /shops",
      "POST /shops",
      "DELETE /unrelated",
      "GET /\uE000",
      "GET /\u{10000}",
      "HEAD /unrelated",
      "OPTIONS /unrelated",
      "PATCH /unrelated",
      "PUT /unrelated",
    ],
  );
  for (const [k, v] of Object.entries({
    operationId: "renamed",
    security: [],
    parameters: [],
    responses: {},
  })) {
    const changed = sample();
    changed.paths["/shops"].get[k] = v;
    assert.deepEqual(compareOpenAPI(left, changed), [{ key: "GET /shops", change: "changed" }]);
  }
  left.components.schemas.Shop.enum = ["a", "b"];
  const changed = structuredClone(left);
  changed.components.schemas.Shop.enum.reverse();
  assert.deepEqual(compareOpenAPI(left, changed), [{ key: "schema Shop", change: "changed" }]);
});

test("API diff checks duplicate keys with the same single-character case folding as Go", async () => {
  const { validateOpenAPI } = await shared();
  for (const raw of [false, true]) {
    assert.throws(() => validateOpenAPI(raw ? JSON.stringify(foldedNames) : foldedNames), /duplicate/i);
    assert.doesNotThrow(() => validateOpenAPI(raw ? JSON.stringify(distinctNames) : distinctNames));
  }
});

test("API diff rejects ambiguous, unsafe, malformed and out-of-budget input without echoing values or evaluating code", async () => {
  const { compareOpenAPI, validateOpenAPI, apiDiffLimit } = await shared();
  assert.equal(apiDiffLimit, 8 << 20);
  const sensitive = "private-fixture";
  let touched = false;
  const object = {
    ...empty,
    get title() {
      touched = true;
      throw Error(sensitive);
    },
  };
  const cycle = { ...empty };
  cycle.loop = cycle;
  for (const value of [
    "",
    "null",
    "{",
    "[]",
    JSON.stringify(empty) + " " + sensitive,
    '{"openapi":"3.0.3","paths":{},"p\\u0061ths":{}}',
    '{"openapi":"3.0.3","paths":{},"extra":{"auth":0,"AUTH":1}}',
    { ...empty, paths: { "/x": { get: true } } },
    { ...empty, paths: [] },
    { ...empty, components: { schemas: { Invalid: { properties: [] } } } },
    { ...empty, components: { schemas: { "bad\nname": {} } } },
    { ...empty, paths: { ["/bad\n" + sensitive]: {} } },
    { ...empty, openapi: "2.0.0" },
    { ...empty, openapi: "3.x" },
    { ...empty, x: Infinity },
    { ...empty, bad: undefined },
    cycle,
    object,
    { ...empty, x: "é".repeat(apiDiffLimit / 2) },
    " ".repeat(apiDiffLimit + 1),
    '{"openapi":"3.0.3","paths":{},"x":' + "[".repeat(105) + "]".repeat(105) + "}",
    {
      ...empty,
      components: { schemas: { A: { properties: { "B.C": {} } }, "A.B": { properties: { C: {} } } } },
    },
  ]) {
    for (const run of [
      () => validateOpenAPI(value),
      () => compareOpenAPI(empty, value),
      () => compareOpenAPI(value, empty),
    ]) {
      assert.throws(run, (error) => error instanceof Error && !error.message.includes(sensitive));
    }
  }
  assert.equal(touched, false);
});

function setup(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp diff ")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "catalog");
  const env = { HOME: dir, PATH: process.env.PATH, TMPDIR: dir, NODE_ENV: "test", API_PREFIX: "/audit/v2" };
  const exec = (args, cwd = root, extra = {}) =>
    spawnSync(process.execPath, args, {
      cwd,
      encoding: "utf8",
      env: { ...env, ...extra },
      timeout: 60000,
      maxBuffer: 8 << 20,
    });
  const call = (...args) => exec([cli, ...args], args[0] === "new" ? dir : root);
  const ok = (...args) => {
    const run = call(...args);
    assert.equal(run.status, 0, args[0] + " failed");
    return run.stdout;
  };
  return { dir, root, exec, call, ok };
}

test("Node api-diff validates the baseline privately before a project or parser can load", (t) => {
  const { dir, exec } = setup(t);
  const name = path.join(dir, "private-fixture.json");
  const reject = () => {
    const run = exec([cli, "api-diff", name], dir);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /OpenAPI|baseline|JSON|8 MiB/i);
    assert.doesNotMatch(run.stderr, /private-fixture|node:internal|\n\s+at /);
    assert.equal(run.stdout, "");
  };
  reject();
  fs.writeFileSync(name, '{"openapi":"3.0.3","paths":{},"paths":{"private-fixture":{}}}');
  reject();
  fs.writeFileSync(name, Buffer.from([0xff, 0xfe]));
  reject();
  fs.truncateSync(name, (8 << 20) + 1);
  reject();
  fs.unlinkSync(name);
  fs.symlinkSync(dir, name);
  reject();
  const help = exec([cli, "api-diff", "--help"], dir);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /baseline/i);
});

test(
  "Node api-diff compares a live generated service, rejects breaking changes and never writes docs",
  { skip: process.env.KP_OPERATIONS_LIVE !== "1", timeout: 180000 },
  async (t) => {
    const { root, dir, exec, call, ok } = setup(t);
    ok("new", "catalog", "--db", "sqlite");
    ok("m", "shop", "-f", "name:string!");
    const sharedDeps = path.resolve(require.resolve("swagger-jsdoc"), "../..");
    fs.mkdirSync(path.join(root, "node_modules"));
    for (const name of fs.readdirSync(sharedDeps)) {
      if (name.startsWith(".")) continue;
      const from = path.join(sharedDeps, name);
      const to = path.join(root, "node_modules", name);
      if (name === "swagger-jsdoc") fs.cpSync(from, to, { recursive: true });
      else fs.symlinkSync(from, to, "junction");
    }
    const live = () => {
      const http = exec(
        [
          "-e",
          [
            'const app = require("./src/app").createApp();',
            'const server = app.listen(0, "127.0.0.1", async () => {',
            ' const response = await fetch("http://127.0.0.1:" + server.address().port + "/openapi.json");',
            " if (!response.ok) process.exit(1); process.stdout.write(await response.text());",
            " server.close(() => process.exit(0));",
            "});",
          ].join("\n"),
        ],
        root,
        {
          NODE_PATH: process.env.NODE_PATH,
          DATABASE_URL: path.join(dir, "synthetic.db"),
          DB_DRIVER: "sqlite",
          LOG_LEVEL: "silent",
          AUTH_MODE: "jwt",
          JWT_SECRET: randomBytes(48).toString("hex"),
        },
      );
      assert.equal(http.status, 0, "Loopback service should return the OpenAPI document");
      return JSON.parse(http.stdout);
    };
    const before = live();
    const baseline = path.join(dir, "baseline.json");
    fs.writeFileSync(baseline, JSON.stringify(before));
    assert.equal(ok("api-diff", baseline), "# API changes\n");
    ok("m", "company", "-f", "name:string!");
    assert.match(ok("api-diff", baseline), /^\+ GET \/audit\/v2\/companies$/m);
    const file = path.join(root, "src/modules/shop/shop.spec.js");
    fs.writeFileSync(
      file,
      'module.exports = {"name":"shop","actions":["list"],"fields":{"title":"string!"}};',
    );
    assert.equal(call("api-diff", baseline).status, 1, "Stale generated annotations must be rejected");
    ok("generate", "shop");
    const changed = call("api-diff", baseline);
    assert.equal(changed.status, 1);
    assert.match(changed.stdout, /^- POST \/audit\/v2\/shops$/m);
    assert.match(changed.stdout, /^- Shop\.name$/m);
    assert.match(changed.stderr, /compatibility review/i);
    const { compareOpenAPI } = await shared();
    const expected = compareOpenAPI(before, live()).map(
      ({ key, change }) => ({ added: "+", changed: "~", removed: "-" })[change] + " " + key,
    );
    assert.equal(changed.stdout, ["# API changes", ...expected, ""].join("\n"));
    assert.equal(fs.existsSync(path.join(root, "docs/_generated/openapi.json")), false);
    assert.equal(fs.existsSync(path.join(root, "docs/_generated/API.md")), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(baseline, "utf8")), before);
    const old = path.join(root, "docs/_generated/openapi.json");
    fs.copyFileSync(baseline, old);
    const repeat = call("api-diff", "docs/_generated/openapi.json");
    assert.equal(repeat.status, 1);
    assert.equal(repeat.stdout, changed.stdout);
    assert.equal(fs.readFileSync(old, "utf8"), JSON.stringify(before));
    assert.equal(fs.existsSync(path.join(root, "docs/_generated/API.md")), false);
    t.diagnostic("Compared real loopback contracts at two revisions and all " + expected.length + " rows");
  },
);

const go = process.env.KIMEPOP_GO || process.env.KIMEPOP_GUI_TEST_GO;
test(
  "API diff matches the Go CLI report byte for byte on a generated contract",
  { skip: !go, timeout: 90000 },
  async (t) => {
    const { dir, root } = setup(t);
    const { compareOpenAPI } = await shared();
    const run = (args, status = 0) => {
      const result = spawnSync(go, args, {
        cwd: args[0] === "new" ? dir : root,
        encoding: "utf8",
        timeout: 40000,
        env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, GOPROXY: "off", GOMAXPROCS: "2" },
      });
      assert.equal(result.status, status, "Go command " + args[0]);
      return result.stdout;
    };
    run(["new", "catalog", "--db", "sqlite"]);
    run(["m", "shop", "-f", "name:string!"]);
    const current = fs.readFileSync(path.join(root, "internal/modules/openapi.json"), "utf8");
    const prior = JSON.parse(current);
    const target = prior.paths["/api/v1/shops"];
    const field = Object.values(prior.components.schemas).find((item) => item.properties?.name).properties
      .name;
    const report = (status) => {
      const raw = JSON.stringify(prior);
      fs.writeFileSync(path.join(root, "baseline.json"), raw);
      const rows = compareOpenAPI(raw, current);
      const printed = rows.map(
        ({ key, change }) => ({ added: "+", changed: "~", removed: "-" })[change] + " " + key,
      );
      assert.equal(run(["api-diff", "baseline.json"], status), ["# API changes", ...printed, ""].join("\n"));
      return rows;
    };
    target.get.description = "Documentation only";
    field.description = "New field guidance";
    field.example = "A different example";
    assert.deepEqual(report(0), []);
    delete target.post;
    assert.deepEqual(report(0), [{ key: "POST /api/v1/shops", change: "added" }]);
    target.get["x-permission"] = "legacy:read";
    prior.paths["/legacy"] = { delete: { operationId: "obsolete" } };
    field.maxLength = 120;
    const mixed = report(1);
    assert.deepEqual([...new Set(mixed.map((row) => row.change))].sort(), ["added", "changed", "removed"]);
    for (const [baseline, status] of [
      [foldedNames, 1],
      [distinctNames, 0],
    ]) {
      fs.writeFileSync(path.join(root, "baseline.json"), JSON.stringify(baseline));
      run(["api-diff", "baseline.json"], status);
    }
    t.diagnostic("Native Go and shared inventory matched metadata-only, additive and mixed changes");
  },
);
