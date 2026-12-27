const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { randomUUID, generateKeyPairSync, sign } = require("node:crypto");
const { execFileSync } = require("node:child_process");
function setup(t, go) {
  const old = { ...process.env };
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-extensions-")));
  t.after(() => {
    process.env = old;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const stateDir = path.join(dir, "state"),
    root = path.join(dir, "demo");
  fs.mkdirSync(stateDir, { mode: 0o700 });
  const keys = {};
  const trust = {};
  for (const name of ["publisher", "retired"]) {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    keys[name] = privateKey;
    trust[name] = publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("base64");
  }
  process.env.KIMEPOP_EXTENSION_KEYS = JSON.stringify(trust);
  process.env.KIMEPOP_GUI_HOME = stateDir;
  const cli = go ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../bin/cli")];
  const run = (cwd, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe" });
  run(dir, "new", "demo", "--db", "sqlite");
  run(root, "m", "ticket", "-f", "name:string!");
  const signBundle = (changes = {}, key = "publisher") => {
    const raw = Buffer.from(
      JSON.stringify({
        name: "places",
        version: "v1.0.0",
        description: "Reusable locations",
        minimum: go ? "v0.4.0" : "v3.0.0",
        maximum: go ? "v1.0.0" : "v4.0.0",
        fragment: { fields: { region: "string", zone: "integer!" } },
        ...changes,
      }),
    );
    return {
      key,
      manifest: raw.toString("base64"),
      signature: sign(null, Buffer.concat([Buffer.from("kimepop-extension-v1\0"), raw]), keys[key]).toString(
        "base64",
      ),
    };
  };
  const removeKey = () => {
    delete trust.retired;
    process.env.KIMEPOP_EXTENSION_KEYS = JSON.stringify(trust);
  };
  const { read } = require("../gui/project")(root, cli);
  const host = require("../gui/operations")({ root, cli, stateDir, read, env: () => ({ ...process.env }) });
  t.after(() => host.close());
  const send = (action, input = {}) =>
    host.handle({ action, revision: read().revision, id: randomUUID(), ...input });
  const status = () => send("status", { catalog: true });
  const apply = async (action, body) => {
    const id = randomUUID();
    await send(action, { id, confirmed: true, ...body });
    for (let i = 0; i < 250; i++) {
      const run = (await send("status")).runs.find((x) => x.id === id);
      if (run?.finished) {
        assert.equal(run.status, "Passed", run.message);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw Error("Extension operation timed out.");
  };
  const install = async (bundle) => {
    const review = await send("inspectBundle", { bundle });
    await apply("addBundle", { review: review.id });
    return review;
  };
  return {
    send,
    install,
    apply,
    removeKey,
    status,
    signBundle,
    root,
    lock: path.join(root, ".kimepop/extensions.lock.json"),
  };
}
const templates = {
  commands: { summary: "{{.Project}} {{range .Modules}}{{.}} {{end}}<img>" },
  tests: [{ command: "summary", project: "example", modules: ["one"], expected: "example one <img>" }],
};
test("Go extension catalogue exposes only verified fields and CLI template output", async (t) => {
  const { install, send, status, signBundle, lock, removeKey } = setup(t, true);
  const review = await install(signBundle(templates, "retired"));
  assert.deepEqual(review.commands, ["summary"]);
  assert.equal(review.fields[1].required, true);
  const pkg = (await status()).signed[0];
  assert.equal(pkg.publisher, "retired");
  assert.deepEqual(pkg.fields, review.fields);
  const options = { name: "places", sha256: pkg.sha256 };
  assert.deepEqual((await send("extensionFields", options)).fields, review.fields);
  assert.equal(
    (await send("extensionRender", { ...options, command: "summary" })).output,
    "demo ticket <img>",
  );
  for (const command of ["invalid", "--help", "../examples", ["summary"]])
    await assert.rejects(send("extensionRender", { ...options, command }));
  await assert.rejects(send("extensionFields", { ...options, sha256: "0".repeat(64) }));
  removeKey();
  await assert.rejects(send("extensionRender", { ...options, command: "summary" }));
  await assert.rejects(send("extensionFields", options));
  assert.ok((await status()).signed[0].untrusted);
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(lock))).length, 1);
});
test("Go signed fields with extra constraints are never silently narrowed into an unsafe draft", async (t) => {
  const { install, status, signBundle, send } = setup(t, true);
  const reviewed = await install(
    signBundle({ fragment: { fields: { secret: { type: "string", internal: true }, safe: "text" } } }),
  );
  assert.deepEqual(reviewed.fields, []);
  assert.equal(reviewed.fieldCount, 2);
  assert.equal((await status()).signed[0].fieldCount, 2);
  await assert.rejects(send("extensionFields", { name: "places", sha256: reviewed.sha256 }));
});
for (const go of [true, false])
  test(
    (go ? "Go" : "Node") + " removal previews reject dependencies and bind changes to the exact lock",
    async (t) => {
      const { install, send, apply, signBundle, lock } = setup(t, go);
      const source = await install(signBundle());
      const dependent = await install(signBundle({ name: "sites", requires: { places: "v1.0.0" } }));
      const current = fs.readFileSync(lock);
      await assert.rejects(send("removeBundle", { name: "sites", confirmed: true }), /review/i);
      assert.deepEqual(fs.readFileSync(lock), current);
      await assert.rejects(
        send("reviewRemoval", { name: "places", sha256: source.sha256 }),
        /depend|reference/i,
      );
      const request = { name: "sites", sha256: dependent.sha256 };
      const review = await send("reviewRemoval", request);
      await assert.rejects(send("removeBundle", { name: "sites", confirmed: true }), /review/i);
      assert.deepEqual(
        review.remove.map((p) => p.name),
        ["sites"],
      );
      const prior = fs.readFileSync(lock);
      fs.appendFileSync(lock, "\n");
      await assert.rejects(send("removeBundle", { confirmed: true, review: review.id, name: "sites" }));
      assert.equal(Object.keys(JSON.parse(fs.readFileSync(lock))).length, 2);
      fs.writeFileSync(lock, prior);
      const fresh = await send("reviewRemoval", request);
      await assert.rejects(send("removeBundle", { confirmed: true, review: fresh.id, name: "places" }));
      await apply("removeBundle", { name: "sites", review: fresh.id });
      assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(lock))), ["places"]);
    },
  );
test("Node lock recovery removes the exact untrusted and dependent set while keeping valid policies", async (t) => {
  const { install, send, apply, signBundle, removeKey, status, lock } = setup(t, false);
  await install(signBundle({ name: "always", fragment: { response: ["requestId"] } }));
  await install(signBundle({ name: "legacy" }, "retired"));
  await install(signBundle({ name: "other" }, "retired"));
  await install(signBundle({ name: "dependent", requires: { legacy: "v1.0.0" } }));
  const prior = fs.readFileSync(lock),
    keys = process.env.KIMEPOP_EXTENSION_KEYS;
  await assert.rejects(send("reviewRemoval", { recovery: true }));
  removeKey();
  const review = await send("reviewRemoval", { recovery: true });
  assert.deepEqual(review.remove.map((p) => p.name).sort(), ["dependent", "legacy", "other"]);
  assert.deepEqual(review.keep, ["always"]);
  assert.equal(review.remove.find((p) => p.name === "dependent").dependent, true);
  assert.deepEqual(prior, fs.readFileSync(lock));
  await assert.rejects(send("removeBundle", { confirmed: true, recovery: true }));
  await assert.rejects(
    send("removeBundle", { confirmed: true, recovery: true, review: review.id, name: "always" }),
  );
  process.env.KIMEPOP_EXTENSION_KEYS = keys;
  await assert.rejects(send("removeBundle", { confirmed: true, recovery: true, review: review.id }));
  assert.deepEqual(prior, fs.readFileSync(lock));
  removeKey();
  await apply("removeBundle", { recovery: true, review: review.id });
  const remaining = JSON.parse(fs.readFileSync(lock));
  assert.deepEqual(remaining.always, JSON.parse(prior).always);
  assert.deepEqual(
    (await status()).signed.map((p) => p.name),
    ["always"],
  );
  await assert.rejects(send("removeBundle", { confirmed: true, recovery: true, review: review.id }));
});
test("Go adapter installs require an exact review of project dependencies and source", async (t) => {
  const { root, send, apply } = setup(t, true);
  const name = "adapters";
  const mod = path.join(root, "go.mod");
  const before = fs.readFileSync(mod, "utf8");
  const plan = await send("reviewPackage", { name });
  assert.ok(plan.paths.includes("go.mod") && plan.paths.includes("go.sum"));
  assert.ok(plan.paths.includes("internal/addons/adapters/mongo.go"));
  assert.equal(fs.readFileSync(mod, "utf8"), before);
  await assert.rejects(send("extension", { name, confirmed: true }), /review/i);
  fs.appendFileSync(mod, "\n// Local policy\n");
  await assert.rejects(send("extension", { name, confirmed: true, review: plan.id }));
  assert.ok(!fs.existsSync(path.join(root, "internal/addons/adapters")));
  fs.writeFileSync(mod, before);
  const fresh = await send("reviewPackage", { name });
  await apply("extension", { name, review: fresh.id });
  const installed = fs.readFileSync(mod, "utf8");
  assert.match(installed, /github\.com\/go-sql-driver\/mysql /);
  assert.match(installed, /go\.mongodb\.org\/mongo-driver\/v2 /);
  assert.deepEqual((await send("reviewPackage", { name })).paths, []);
});
test("Go packages preview missing files, repair only that set and preserve authored changes", async (t) => {
  const { root, apply, send } = setup(t, true);
  const name = "ledger",
    review = () => send("reviewPackage", { name });
  await assert.rejects(send("reviewPackage", { name: "../private" }));
  const fresh = await review();
  assert.ok(fresh.paths.length > 0);
  assert.ok(fresh.paths.every((p) => p.startsWith("internal/addons/ledger/")));
  const target = path.join(root, fresh.paths[0]);
  assert.ok(!fs.existsSync(target));
  await apply("extension", { name, review: fresh.id });
  assert.deepEqual((await review()).paths, []);
  const original = fs.readFileSync(target);
  fs.unlinkSync(target);
  const repair = await review();
  assert.deepEqual(repair.paths, [fresh.paths[0]]);
  fs.writeFileSync(target, "// authored\n");
  await assert.rejects(send("extension", { name, review: repair.id, confirmed: true }));
  await assert.rejects(review(), /custom|authored|modified/i);
  assert.equal(fs.readFileSync(target, "utf8"), "// authored\n");
  fs.unlinkSync(target);
  const final = await review();
  await apply("extension", { name, review: final.id });
  assert.deepEqual(fs.readFileSync(target), original);
});

test("Go catalogue previews compatible upgrades and rejects publisher, scope and version changes",async t=>{
 const {install,send,status,signBundle,lock}=setup(t,true);
 const initial=await install(signBundle());
 const before=fs.readFileSync(lock);
 for(const bundle of [signBundle(),signBundle({version:"v1.0.2"},"retired"),
 signBundle({version:"v1.0.1",fragment:{fields:{secret:"string"}}})]){
   await assert.rejects(()=>send("inspectBundle",{bundle}));
   assert.deepEqual(before,fs.readFileSync(lock));
 }
 const next=await install(signBundle({version:"v1.1.0",...templates}));
 assert.equal(next.previousVersion,"v1.0.0");
 assert.equal(next.previousHash,initial.sha256);
 assert.equal(next.tests,1);
 assert.equal(next.minimum,"v0.4.0");
 const saved=await status();
 assert.equal(saved.signed[0].version,"v1.1.0");
 await assert.rejects(()=>send("inspectBundle",{bundle:signBundle()}));
});

test("Go binding previews retain the selected module, trusted publisher and saved revision", async t=>{
  const {install,apply,removeKey,signBundle,root,send,status} = setup(t,true);
  const pkg=await install(signBundle());
  const request={name:"places",module:"ward",sha256:pkg.sha256};
  const destination=path.join(root,"internal/modules/ward/ward.spec.json");
  for(const module of ["ticket","../../x","-dry",["ward"]]) await assert.rejects(send("reviewBinding",{...request,module}));
  const review=await send("reviewBinding",request);
  assert.ok(review.paths.some(p=>p.file==="internal/modules/ward/ward.spec.json" && p.change==="create"));
  assert.ok(!fs.existsSync(destination));
  const commit={name:request.name,module:request.module,review:review.id,confirmed:true};
  await assert.rejects(send("bindBundle",{...commit,module:"unreviewed"}),/review/i);
  await assert.rejects(send("removeBundle",commit),/review/i);
  removeKey();
  await assert.rejects(send("bindBundle",commit),/review/i);
  const changed=await send("reviewBinding",request);
  const hooks=path.join(root,"internal/modules/ticket/hooks.go");
  fs.appendFileSync(hooks,"\n// Authored after preview.\n");
  await assert.rejects(send("bindBundle",{...commit,review:changed.id}),/review|revision|changed/i);
  assert.ok(!fs.existsSync(destination));
  const fresh=await send("reviewBinding",request);
  await apply("bindBundle",{...commit,review:fresh.id});
  assert.deepEqual(JSON.parse(fs.readFileSync(destination)).imports,["extension:places"]);
  assert.match(fs.readFileSync(hooks,"utf8"),/Authored after preview/);
  assert.deepEqual((await status()).signed[0].consumers,["ward"]);
  await assert.rejects(send("reviewRemoval",request),/references/);
});
