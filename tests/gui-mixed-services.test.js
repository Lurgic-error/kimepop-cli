const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { spawn, execFileSync } = require("node:child_process");
const { unzipSync, strFromU8 } = require("fflate");
const cli = require.resolve("../bin/cli");
const binary = process.env.KIMEPOP_GO;
const enabled = { skip: binary ? false : "Set KIMEPOP_GO to a rebuilt CLI" };
const env = { ...process.env, KIMEPOP_NODE_CLI: cli };

async function mixed(db = "sqlite") {
  const { starter } = await import("../gui/web/design.mjs");
  const d = { ...starter(), runtime: "node", iam: "standalone", iamRuntime: "go", nodeDatabase: db };
  d.modules.splice(1, 1);
  d.modules[1].service = "vendors";
  d.modules[1].behavior = {
    permissions: { update: "directory:edit" },
    customActions: {
      requestReview: {
        builtin: "publish",
        target: "collection",
        from: [],
        to: [],
        event: "REVIEW_REQUESTED",
        path: "request-review",
        method: "POST",
        permission: "directory:submit",
      },
    },
  };
  return d;
}
test("only a standalone Node workspace accepts an explicit Go issuer", async () => {
  const { readDesign, plan, servicePlans, commands } = await import("../gui/web/design.mjs");
  for (const database of ["mongodb", "postgres", "mysql", "sqlite"]) {
    const draft = await mixed(database);
    const data = plan(readDesign(JSON.stringify(draft)));
    assert.equal(data.iamRuntime, "go");
    const [primary, secondary, issuer] = servicePlans(data);
    assert.equal(primary.runtime, "node");
    assert.equal(secondary.runtime, "node");
    assert.equal(primary.database, database);
    assert.equal(secondary.database, database);
    assert.equal(issuer.runtime, "go");
    assert.equal(issuer.database, database === "sqlite" ? "sqlite" : "postgres");
    assert.deepEqual(commands(issuer), [["new", "identity", "--db", issuer.database], ["add-iam"]]);
    assert.ok(![primary, secondary, issuer].some((s) => Object.hasOwn(s, "iamRuntime")));
    delete draft.iamRuntime;
    const regular = plan(draft);
    assert.ok(!Object.hasOwn(regular, "iamRuntime"));
    const nodeIAM = servicePlans(regular).at(-1);
    assert.equal(nodeIAM.runtime, "node");
    assert.equal(nodeIAM.database, "mongodb");
    draft.runtime = "go";
    draft.database = database;
    assert.equal(servicePlans(plan(draft)).at(-1).runtime, "go");
  }
  const draft = await mixed();
  for (const change of [
    { runtime: "go" },
    { enterprise: true },
    { iam: "embedded" },
    { iam: "none" },
    { iam: undefined },
    ...[false, null, [], {}, "", "node", "other"].map((iamRuntime) => ({ iamRuntime })),
  ]) {
    const invalid = { ...draft, ...change };
    assert.throws(() => plan(invalid), /identity|issuer/i);
    assert.throws(() => readDesign(JSON.stringify(invalid)), /identity|issuer/i);
    assert.throws(() => servicePlans({ ...plan(draft), ...change }), /identity|issuer/i);
  }
});

function verify(zip, design) {
  const data = unzipSync(zip);
  const text = (file) => strFromU8(data[design.name + "/" + file]);
  const services = JSON.parse(text("services.json")).services;
  const db = design.nodeDatabase === "sqlite" ? "sqlite" : "postgres";
  assert.deepEqual(
    services.map(({ name, runtime, database, identity }) => [name, runtime, database, identity]),
    [
      [design.name, "node", design.nodeDatabase, false],
      ["vendors", "node", design.nodeDatabase, false],
      ["identity", "go", db, true],
    ],
  );
  const issuer = "services/identity/";
  assert.equal(JSON.parse(text(issuer + "kimepop.json")).database, db);
  assert.ok(text(issuer + "go.mod").includes("module "));
  assert.ok(text(issuer + "internal/modules/users/user.spec.json"));
  const consumer = JSON.parse(text(issuer + ".kimepop/consumer-permissions.json"));
  const registry = JSON.parse(text(issuer + "internal/modules/roles/permissions.json"));
  const expected = new Set();
  for (const [service, item] of [
    [design.name, "product"],
    ["vendors", "supplier"],
  ]) {
    const source = "services/" + service + "/src/modules/" + item + "/";
    assert.ok(text(source + item + ".spec.js"));
    for (const row of text(source + "docs/API.md").split("\n")) {
      if (!/^\| (GET|POST|DELETE|PUT|PATCH) \|/.test(row)) continue;
      const grant = row.split("|")[3].replaceAll("`", "").trim();
      expected.add(grant);
    }
  }
  for (const grant of [
    "product:create",
    "product:read",
    "supplier:read",
    "directory:edit",
    "directory:submit",
  ])
    assert.ok(expected.has(grant), grant);
  assert.deepEqual(consumer, [...expected].sort());
  for (const grant of consumer) assert.ok(registry.includes(grant), grant);
  assert.ok(!consumer.some((grant) => grant.includes("*")));
}

for (const runtime of ["node", "go"])
  test(
    runtime + " build-design exports two Node consumers and a Go identity service with exact grants",
    enabled,
    async (t) => {
      const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "kp-mixed-"));
      t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
      const design = await mixed(runtime === "go" ? "mysql" : "sqlite");
      const invoke = () =>
        execFileSync(
          runtime === "go" ? binary : process.execPath,
          [...(runtime === "go" ? [] : [cli]), "build-design", "input.json", "-o", "out.zip"],
          { cwd, env, stdio: "pipe", timeout: 60000 },
        );
      fs.writeFileSync(path.join(cwd, "input.json"), JSON.stringify({ ...design, iam: "embedded" }));
      assert.throws(invoke);
      assert.ok(!fs.existsSync(path.join(cwd, "out.zip")));
      fs.writeFileSync(path.join(cwd, "input.json"), JSON.stringify(design));
      invoke();
      verify(fs.readFileSync(path.join(cwd, "out.zip")), design);
    },
  );

test("native Go GUI archive endpoint uses the Node CLI for consumers only", enabled, async (t) => {
  const { plan } = await import("../gui/web/design.mjs");
  const design = await mixed("sqlite");
  const processServer = spawn(binary, ["gui", "--designer", "--port", "0"], { env, stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => processServer.kill());
  const [line] = await once(processServer.stdout, "data", { signal: AbortSignal.timeout(10000) });
  const origin = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const generate = (body) =>
    fetch(origin + "/generate", {
      method: "POST",
      headers: { origin, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });
  for (const iamRuntime of ["", "node", null, 123])
    assert.equal((await generate({ ...plan(design), iamRuntime })).status, 400);
  const response = await generate(plan(design));
  if (!response.ok) assert.fail(await response.text());
  verify(new Uint8Array(await response.arrayBuffer()), design);
});

test("Node GUI archive uses the same split as both workspace CLIs", enabled, async (t) => {
  const { plan } = await import("../gui/web/design.mjs");
  const design = await mixed("mongodb");
  const server = await require("../gui/server")({ port: "0", chooseFolder: null });
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const generate = (body) =>
    fetch(origin + "/generate", {
      method: "POST",
      headers: { origin, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });
  const bad = await generate({ ...plan(design), iam: "embedded" });
  assert.equal(bad.status, 422);
  const response = await generate(plan(design));
  if (!response.ok) assert.fail(await response.text());
  verify(new Uint8Array(await response.arrayBuffer()), design);
});

for (const explicit of [false, true])
  test(
    "existing Node exports " +
      (explicit ? "declared audit grants" : "only reviewed grants") +
      " to a separate Go issuer",
    enabled,
    async (t) => {
      const { plan, servicePlans, commands } = await import("../gui/web/design.mjs");
      const draft = await mixed("sqlite");
      if (explicit) draft.modules[1].behavior.permissions.create = "console:audit";
      const service = servicePlans(plan(draft))[1];
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-issuer-"));
      t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
      const root = path.join(tmp, service.name);
      for (const [i, args] of commands(service).entries())
        execFileSync(process.execPath, [cli, ...args], {
          cwd: i ? root : tmp,
          env,
          stdio: "pipe",
          timeout: 60000,
        });

      const server = await require("../gui/server")({ port: "0", chooseFolder: async () => root });
      t.after(() => server.close());
      const origin = "http://127.0.0.1:" + server.address().port;
      const headers = { origin, "Content-Type": "application/json" };
      const post = (route, body = {}) =>
        fetch(origin + route, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(60000),
        });
      assert.equal((await post("/identity", { runtime: "go" })).status, 403);
      const choice = await post("/choose");
      if (!choice.ok) assert.fail(await choice.text());
      headers["X-Kimepop-Session"] = (await choice.json()).session;
      const { revision, design } = await (await post("/project")).json();
      assert.ok(revision);
      assert.equal((await post("/identity", { revision: "stale", runtime: "go" })).status, 422);
      assert.equal((await post("/identity", { revision, runtime: "other" })).status, 422);
      const response = await post("/identity", { revision, runtime: "go" });
      if (!response.ok) assert.fail(await response.text());
      const data = unzipSync(new Uint8Array(await response.arrayBuffer()));
      const json = (file) => JSON.parse(strFromU8(data["identity/" + file]));
      assert.equal(json("kimepop.json").database, "sqlite");
      const grants = json(".kimepop/consumer-permissions.json");
      const registry = json("internal/modules/roles/permissions.json");
      for (const permission of ["directory:edit", "directory:submit", "supplier:read"])
        assert.ok(grants.includes(permission), permission);
      assert.equal(grants.includes("console:audit"), explicit);
      for (const grant of grants) {
        if (grant !== "console:audit") assert.match(grant, /^(supplier|directory):\w+$/);
        assert.ok(registry.includes(grant), grant);
      }
      assert.equal((await (await post("/project")).json()).revision, revision);
      await checkCandidates(t, root, design, tmp, grants, registry, explicit);
    },
  );

// Exercise candidate discovery against real generated catalogs. The origins
// are placeholders. No HTTP login or database access occurs in this check.
async function checkCandidates(t, root, design, tmp, grants, registry, explicit) {
  const admin = require("../gui/admin");
  const dir = path.join(tmp, "identity");
  const previous = process.env.KIMEPOP_IAM_ORIGIN;
  delete process.env.KIMEPOP_IAM_ORIGIN;
  t.after(() => {
    if (previous !== undefined) process.env.KIMEPOP_IAM_ORIGIN = previous;
  });
  const secret = require("node:crypto").randomBytes(32).toString("hex");
  function instance(folder, spec, port) {
    fs.mkdirSync(folder, { recursive: true });
    const db = path.join(folder, "candidate.sqlite");
    fs.writeFileSync(db, "");
    const handler = admin({
      root: folder,
      stateDir: path.join(folder, "test-state"),
      env: () => ({
        AUTH_MODE: "jwt",
        JWT_SECRET: secret,
        JWT_ISSUER: "issuer",
        JWT_AUDIENCE: "test",
        DATABASE_URL: db,
      }),
      read: () => ({ design: spec }),
      origin: () => "http://127.0.0.1:" + port,
    });
    t.after(handler.close);
    return handler;
  }
  instance(
    dir,
    {
      name: "identity",
      runtime: "go",
      database: "sqlite",
      modules: ["users", "roles", "sessions"].map((name) => ({ name, domain: "iam", fields: [] })),
    },
    3101,
  );
  const consumer = instance(root, design, 3102);
  async function matches(manifest, catalog) {
    for (const [file, values] of [
      [".kimepop/consumer-permissions.json", manifest],
      ["internal/modules/roles/permissions.json", catalog],
    ]) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), JSON.stringify(values));
    }
    return (await consumer({ action: "describe" })).issuers.length;
  }
  assert.equal(await matches(grants, registry), 1);
  if (explicit) {
    assert.equal(
      await matches(
        grants.filter((g) => g !== "console:audit"),
        registry,
      ),
      0,
    );
    assert.equal(
      await matches(
        grants,
        registry.filter((g) => g !== "console:audit"),
      ),
      0,
    );
  }
}

test("IAM storage follows the embedded database or an explicit standalone choice", async() => {
  const {starter,plan,readDesign,servicePlans}=await import("../gui/web/design.mjs");
  const supported=["sqlite","postgres","mysql","mongodb"];
  for(const runtime of ["go","node"]){
    for(const database of supported){
      const draft={...starter(),runtime,database,nodeDatabase:database,iam:"embedded"};
      assert.equal(servicePlans(plan(draft))[0].database,database);
      for(const iamDatabase of supported){
        const issuer={...draft,iam:"standalone",iamDatabase};
        const saved=plan(readDesign(JSON.stringify(issuer)));
        assert.equal(saved.iamDatabase,iamDatabase);
        const [consumer,idp]=servicePlans(saved);
        assert.equal(consumer.database,database);
        assert.equal(idp.database,iamDatabase);
        assert.ok(!(Object.hasOwn(consumer,"iamDatabase") || Object.hasOwn(idp,"iamDatabase")));
      }
    }
    for (const change of [{iamDatabase:null},{iamDatabase:""},{iamDatabase:"oracle"},{iamDatabase:{}},{iamDatabase:"mysql",iam:"embedded"},{iamDatabase:"mysql",iam:"none"}]){
      assert.throws(()=>plan({...starter(),runtime,iam:"standalone",...change}));
    }
  }
});

test("a Go service can delegate identity to Node without changing the consumer database",enabled,async (t)=>{
  const {starter,plan,readDesign,servicePlans}=await import("../gui/web/design.mjs");
  const draft={...starter(),runtime:"go",database:"sqlite",iam:"standalone",iamRuntime:"node",iamDatabase:"mysql"};
  draft.modules[2].service="vendors";
  const plans=servicePlans(plan(readDesign(JSON.stringify(draft))));
  assert.deepEqual(plans.map(s=>[s.runtime,s.database,s.iam||""]),[
    ["go","sqlite",""],["go","sqlite",""],["node","mysql","embedded"]
  ]);
  for(const iam of ["none","embedded"])assert.throws(()=>plan({...draft,iam}));
  assert.throws(()=>plan({...draft,iamRuntime:"go"}));
  assert.throws(()=>plan({...draft,iamRuntime:"node",enterprise:true}));
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),"kp-node-issuer-"));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  fs.writeFileSync(path.join(cwd,"design.json"),JSON.stringify(draft));
  for(const runtime of ["go","node"]){
    execFileSync(runtime==="go"?binary:process.execPath,[...(runtime==="go"?[]:[cli]),"build-design","design.json","-o",runtime+".zip"],{cwd,env,stdio:"pipe",timeout:90000});
    const data=unzipSync(fs.readFileSync(path.join(cwd,runtime+".zip")));
    const text=name=>strFromU8(data[draft.name+"/"+name]);
    const services=JSON.parse(text("services.json")).services;
    assert.deepEqual(services.map(s=>[s.name,s.runtime,s.database,s.identity]),[
      [draft.name,"go","sqlite",false],["vendors","go","sqlite",false],["identity","node","mysql",true]
    ]);
    for(const s of [draft.name,"vendors"]){
      assert.ok(text("services/"+s+"/go.mod").includes("module "));
      assert.ok(!data[draft.name+"/services/"+s+"/internal/modules/users/user.spec.json"]);
    }
    const own="services/identity/";
    assert.equal(JSON.parse(text(own+"package.json")).kimepop.database,"mysql");
    const granted=JSON.parse(text(own+".kimepop/consumer-permissions.json"));
    const registry=text(own+"src/modules/roles/_generated/permissions.registry.js");
    assert.ok(granted.includes("product:read")&&granted.includes("supplier:create"));
    assert.equal(new Set(granted).size,granted.length);
    for(const grant of granted){
      assert.match(grant,/^(product|supplier|category):[a-zA-Z]+$/);
      assert.ok(registry.includes(JSON.stringify(grant)));
    }
  }
});
