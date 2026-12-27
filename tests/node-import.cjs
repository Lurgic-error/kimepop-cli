const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { fixture } = require("./fixtures/node-import.cjs");
const task = "import-node";
test("review public Node declarations, apply to an empty Go service and reopen", async (t) => {
  const { source, target, digest, launch, run, marker } = fixture(t);
  const before = digest(target),
    original = digest(source);
  const { open, post } = await launch();
  const { revision } = await open();
  const review = await post("/review", { task, revision });
  assert.deepEqual(review.importNode, { source: "catalogue", modules: ["product", "product/note"] });
  assert.ok(review.copyAvailable && review.files.length > 1);
  assert.equal(digest(target), before);
  assert.equal(digest(source), original);
  const receipt = await post("/apply", { id: review.id });
  assert.ok(receipt.backup);
  assert.equal((await post("/apply/status", { id: review.id })).state, "saved");
  assert.equal((await post("/apply", { id: review.id })).state, "saved");
  const { items } = await post("/source/history");
  assert.equal(items.length, 1);
  assert.equal(items[0].id, review.id);
  assert.equal(items[0].kind, task);
  assert.equal(items[0].add + items[0].update, review.files.length);
  assert.equal(items[0].remove, 0);
  const { design } = await open();
  assert.deepEqual(design.modules.map((m) => m.name).sort(), ["product", "product/note"]);
  assert.deepEqual(design.modules.find((m) => m.name === "product").statuses, ["draft", "active"]);
  assert.ok(
    design.modules.find((m) => m.name === "product").fields.find((f) => f.name === "name" && f.required),
  );
  assert.equal(digest(source), original);
  for (const rel of fs.readdirSync(target, { recursive: true })) {
    const file = path.join(target, rel);
    if (fs.statSync(file).isFile()) assert.ok(!fs.readFileSync(file).includes(marker), "No Node value copied");
  }
  run(true, "doctor");
});

test("trusted picker, scope, declarations, changed sources and stale save fail before publication", async (t) => {
  const f = fixture(t, true),
    { source, target, spec, marker } = f;
  const before = f.digest(target);
  const { open, post } = await f.launch();
  const { revision, design } = await open();
  const command = { task, revision };
  const project = require("../gui/project");
  const cli = [process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO];
  const unavailable = require("../gui/source-receipts")(project(target, cli));
  await assert.rejects(() => unavailable.review(command), /desktop folder chooser/);
  for (const invalid of [
    project(source, [process.execPath, require.resolve("../bin/cli")]),
    project(target, cli, null, true),
  ]) {
    const view = invalid.read();
    await assert.rejects(
      () => invalid.reviewNode(view.revision, () => assert.fail("must refuse before choosing")),
      /standalone Go/,
    );
  }
  for (const extra of [
    { design },
    { source },
    { receipt: "invented" },
    { confirmed: true },
    { inspect: { module: "resident" } },
  ])
    await post("/review", { ...command, ...extra }, 422);
  assert.equal(f.selected(), 1);
  f.pick(null);
  assert.equal((await post("/review", command)).cancelled, true);
  f.pick(target);
  await post("/review", command, 422);
  f.pick(source);
  const sentinel = path.join(f.parent, "executed"),
    content = fs.readFileSync(spec, "utf8");
  const definition = JSON.parse(require("../gui/source-inspector").staticNodeSpec(content).json);
  async function refuse(rel, text, why) {
    const file = path.join(source, rel),
      initial = fs.readFileSync(file);
    fs.writeFileSync(file, text);
    try {
      assert.match(await post("/review", command, 422), why);
    } finally {
      fs.writeFileSync(file, initial);
    }
  }
  await refuse(
    path.relative(source, spec),
    "require('fs').writeFileSync(" + JSON.stringify(sentinel) + ",'');\n" + content,
    /static|declaration/,
  );
  assert.ok(!fs.existsSync(sentinel));
  for (const add of [
    { recordScope: "creator" },
    { actions: [] },
    { fields: { privateCode: { type: "string", readPermission: "product:read", default: marker } } },
    { fields: { name: { type: "string", encrypted: true } } },
    { name: "resident" },
    { fields: { lookup: { type: "objectId", to: "resident" } } },
    { workflow: { approval: true } },
    { domain: "iam" },
  ])
    await refuse(
      path.relative(source, spec),
      "module.exports = " + JSON.stringify({ ...definition, ...add }) + ";",
      /public|support|protected|declaration|module|relationship/i,
    );
  await refuse(
    path.relative(source, spec),
    content.replace('"name": "product"', '"name":"resident","name":"product"'),
    /declaration/,
  );
  await refuse(
    "src/modules/product/controllers/createProduct.js",
    "throw Error('" + marker + "')",
    /custom|authored/,
  );
  await refuse("kimepop.config.js", "module.exports={actor:{title:{type:'string'}}}", /actor|custom|authored/);
  const state = JSON.parse(fs.readFileSync(path.join(source, ".kimepop/state.json"), "utf8"));
  await refuse(".kimepop/state.json", JSON.stringify({ ...state, kimepopVersion: "3.0.0" }), /standalone/);
  const placeholder = path.join(source, ".kimepop/consumer-permissions.json");
  fs.writeFileSync(placeholder, "{}");
  assert.match(await post("/review", command, 422), /standalone/);
  fs.unlinkSync(placeholder);
  const omitted = path.join(source, "src/modules/docs");
  fs.mkdirSync(omitted);
  fs.writeFileSync(path.join(omitted, "docs.spec.js"), "throw Error('" + marker + "')");
  assert.match(await post("/review", command, 422), /static|declaration/);
  fs.rmSync(omitted, { recursive: true });
  const alias = path.join(source, "src/modules/alias");
  fs.symlinkSync(target, alias, "dir");
  await post("/review", command, 422);
  fs.unlinkSync(alias);
  const prior = await post("/review", command);
  fs.appendFileSync(spec, "\n");
  await post("/apply", { id: prior.id }, 422);
  assert.equal((await post("/apply/status", { id: prior.id })).state, "rejected");
  fs.writeFileSync(spec, content);
  const copy = await post("/review", command);
  f.dest(source);
  const captured = f.digest(source);
  await post("/apply/copy", { id: copy.id }, 422);
  assert.equal(f.digest(source), captured);
  assert.equal(f.digest(target), before);
  const applying = await post("/review", command);
  fs.writeFileSync(path.join(target, "manual.txt"), "new text");
  await post("/apply", { id: applying.id }, 422);
  assert.equal(fs.readFileSync(path.join(target, "manual.txt"), "utf8"), "new text");
  assert.equal(fs.existsSync(path.join(target, "internal/modules/product")), false);
});

test("publish a separate Go source copy, keep both originals, refuse collisions", async (t) => {
  const f = fixture(t, true),
    { source, target } = f,
    original = f.digest(source),
    before = f.digest(target);
  const { open, post } = await f.launch();
  const { revision } = await open();
  const result = await post("/review", { task, revision });
  const copy = await post("/apply/copy", { id: result.id });
  assert.equal(copy.state, "copied");
  const output = path.join(f.copies, "Kimepop-" + result.id, "source");
  assert.equal(fs.readFileSync(path.join(output, "manual.txt"), "utf8"), "unchanged");
  assert.equal(f.digest(target), before);
  assert.equal(f.digest(source), original);
  const loaded = require("../gui/project").describeSource(output);
  assert.deepEqual([...loaded.sources.keys()].sort(), ["product", "product/note", "resident"]);
  assert.equal(loaded.sources.get("product/note").spec.fields.product.to, "product");
  f.run(true, "m", "product", "-f", "price:integer!");
  const clash = await open();
  assert.match(await post("/review", { task, revision: clash.revision }, 422), /already|conflict/);
  assert.equal(f.digest(source), original);
});

test(
  "import into established Go service, preserve authored changes through upgrade, serve generated modules",
  { skip: process.env.KP_OPERATIONS_LIVE !== "1", timeout: 360000 },
  async (t) => {
    const f = fixture(t, true);
    const { parent, source, target, env, run, digest } = f;
    Object.assign(env, {
      DATABASE_URL: path.join(parent, "fixture.sqlite"),
      DB_DRIVER: "sqlite",
      AUTH_MODE: "jwt",
      JWT_SECRET: require("node:crypto").randomBytes(48).toString("hex"),
      NODE_ENV: "test",
      APP_ENV: "development",
      LOG_LEVEL: "silent",
      GOFLAGS: "-p=1",
    });
    run(false, "m", "category", "-f", "title:string!,search:string[],productId:ref(product)!");
    const original = digest(source);
    const hook = path.join(target, "internal/modules/resident/hooks.go");
    fs.appendFileSync(hook, "\n// Preserve this authored Go policy test marker.\n");
    const authored = fs.readFileSync(hook);
    const { post, open } = await f.launch();
    const { revision } = await open();
    const review = await post("/review", { task, revision });
    assert.deepEqual(review.importNode.modules, ["category", "product", "product/note"]);
    await post("/apply", { id: review.id });
    run(true, "generate");
    run(true, "upgrade", "--allow-dirty");
    assert.ok(authored.equals(fs.readFileSync(hook)));
    const { design } = await open();
    const category = design.modules.find((m) => m.name === "category");
    assert.ok(category.fields.some((field) => field.name === "search" && field.array));
    assert.ok(
      category.fields.some((field) => field.name === "productId" && field.arg === "product" && field.required),
    );
    const generated = require("node:child_process").spawnSync(
      "go",
      ["test", "-count=1", "./internal/modules/..."],
      { env, cwd: target, timeout: 150000 },
    );
    assert.equal(generated.status, 0, "generated module contracts pass");
    run(true, "migrate", "create", "initial");
    run(true, "migrate", "apply");
    const stateDir = path.join(parent, "runtime");
    fs.mkdirSync(stateDir);
    const server = require("../gui/operation-runtime").runtime(
      { root: target, stateDir, env: () => env },
      () => {},
      () => {},
    );
    await server.start(design, "test", new AbortController().signal, []);
    try {
      const request = async (method, route, body, permissions) => {
        const signed = require("jsonwebtoken").sign({ userId: "tester", permissions }, env.JWT_SECRET, {
          expiresIn: "2m",
        });
        const response = await fetch(server.origin() + "/api/v1/" + route, {
          method,
          signal: AbortSignal.timeout(30000),
          redirect: "error",
          headers: { authorization: "Bearer " + signed, "content-type": "application/json" },
          body: body ? JSON.stringify(body) : undefined,
        });
        assert.match(
          response.headers.get("content-type") || "",
          /application\/json/,
          "generated route returns a JSON response (" + response.status + ")",
        );
        return { status: response.status, data: (await response.json()).data };
      };
      const made = await request("POST", "products", { name: "demo", quantity: 2 }, ["product:create"]);
      assert.equal(made.status, 201, "product created");
      assert.equal(made.data.status, "draft");
      const route = "products/" + made.data.productId;
      const update = { status: "active", reason: "synthetic" };
      assert.equal((await request("PATCH", route + "/status", update, ["product:read"])).status, 403);
      const read = await request("GET", route, undefined, ["product:read"]);
      assert.equal(read.data.version, made.data.version);
      assert.equal(read.data.status, "draft");
      assert.equal(
        (await request("PATCH", route + "/status", update, ["product:changeStatus", "product:read"])).status,
        200,
      );
      const category = await request(
        "POST",
        "categories",
        { title: "batch", search: ["local"], productId: made.data.productId },
        ["category:create", "product:read"],
      );
      assert.equal(category.status, 201, "reference persisted");
      assert.deepEqual(category.data.search, ["local"]);
      const child = await request("POST", "products/notes", { body: "fixture", product: made.data.productId }, [
        "note:create",
        "product:read",
      ]);
      assert.equal(child.status, 201, "nested resource created");
      assert.equal(digest(source), original);
    } finally {
      await server.stop();
    }
  },
);
