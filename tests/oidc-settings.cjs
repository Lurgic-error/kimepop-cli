const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { generate } = require("./fixtures/workflow-service.cjs");
const provision = require("./fixtures/oidc-profile.cjs");
const { issuer } = require("./fixtures/oidc-issuer.cjs");

async function setup(t, adjust) {
  const { root, design, env } = await generate(t, "node", adjust);
  const parent = path.dirname(root);
  const stateDir = path.join(parent, "private");
  fs.mkdirSync(stateDir, { mode: 0o700 });
  const original = process.env;
  process.env = { ...env, KIMEPOP_GUI_OIDC_DIR: path.join(parent, "providers") };
  t.after(() => {
    process.env = original;
  });
  delete process.env.AUTH_MODE;
  delete process.env.JWT_SECRET;
  const authority = await issuer(t, parent);
  const { NODE_EXTRA_CA_CERTS, ...privateValues } = authority.env;
  process.env.NODE_EXTRA_CA_CERTS = NODE_EXTRA_CA_CERTS;
  const { file, save, profile } = provision(root, design, process.env.KIMEPOP_GUI_OIDC_DIR, privateValues);
  let active = false;
  const read = () => ({ design });
  const open = () => require("../gui/settings")({ root, stateDir, read, busy: () => active });
  const view = () => open().snapshot();
  const update = (oidcPermissions, revision = view().revision, more = {}) =>
    open().handle({
      action: "update",
      revision,
      values: {},
      confirmed: true,
      oidcPermissions,
      ...more,
    });
  const privateOnly = (obj) => {
    const encoded = JSON.stringify(obj);
    for (const key of ["KIMEPOP_OIDC_CLIENT_SECRET", "KIMEPOP_OIDC_CLIENT_ID", "JWT_ISSUER", "JWT_AUDIENCE"])
      assert.ok(!encoded.includes(privateValues[key]), "Provider credentials and identity stay private");
  };
  return {
    root,
    design,
    stateDir,
    authority,
    open,
    view,
    update,
    file,
    save,
    profile,
    privateValues,
    privateOnly,
    busy: (v) => {
      active = v;
    },
  };
}

test("Node OIDC settings only narrow an operator profile after explicit review", async (t) => {
  const { view, open, update, busy, privateOnly, file, save, profile, privateValues } = await setup(t);
  const before = view();
  const permissions = ["claim:read", "claim:create", "@human-only"];
  assert.deepEqual(before.oidcAccess, { source: "available", permissions, selected: [], machines: 1 });
  privateOnly(before);
  assert.throws(() => open().serverEnvironment(), /review/i);
  for (const bad of [
    null,
    {},
    [],
    true,
    [null],
    ["*"],
    ["claim:*"],
    ["claim:read", "claim:read"],
    ["admin:read"],
    ["claim:delete"],
  ])
    assert.throws(() => update(bad), /OIDC/);
  assert.throws(() => update(permissions, before.revision, { confirmed: false }), /confirm/i);
  busy(true);
  assert.throws(() => update(permissions), /stop/i);
  busy(false);
  for (const values of [
    { AUTH_MODE: "jwt" },
    { JWT_ISSUER: "https://wrong.invalid" },
    { JWT_AUDIENCE: "aud" },
    { SERVICE_SUBJECTS: "another" },
    { TENANT_ID: "elsewhere" },
    { SERVICE_PURPOSE: "different" },
    { JWT_SECRET: randomBytes(32).toString("hex") },
    { KIMEPOP_OIDC_PERMISSIONS: "claim:delete" },
  ])
    assert.throws(() => update(permissions, before.revision, { values }), /OIDC|setting/i);
  assert.equal(view().revision, before.revision);
  update(["claim:read"]);
  const saved = view();
  assert.deepEqual(saved.oidcAccess, { source: "local", permissions, selected: ["claim:read"], machines: 1 });
  assert.throws(() => update(permissions, before.revision), /reload/i);
  for (const item of [saved, open().config(), open().env(), open().base()]) privateOnly(item);
  assert.equal(open().env().KIMEPOP_GUI_OIDC_DIR, undefined);
  assert.equal(open().serverEnvironment().KIMEPOP_OIDC_PERMISSIONS, "claim:read");
  assert.equal(open().serverEnvironment().JWT_SECRET, undefined);
  assert.ok(
    open().serverEnvironment().KIMEPOP_OIDC_CLIENT_SECRET === privateValues.KIMEPOP_OIDC_CLIENT_SECRET,
  );
  save({ ...profile, environment: { ...privateValues, KIMEPOP_OIDC_PERMISSIONS: "claim:create" } });
  assert.equal(view().oidcAccess.source, "changed");
  assert.deepEqual(view().oidcAccess.selected, []);
  assert.throws(() => open().serverEnvironment(), /review/i);
  assert.throws(() => update(["claim:create"], saved.revision), /reload/i);
  update(["claim:create"]);
  assert.equal(open().serverEnvironment().KIMEPOP_OIDC_PERMISSIONS, "claim:create");
  fs.unlinkSync(file);
  assert.equal(view().oidcAccess.source, "missing");
  assert.throws(() => open().serverEnvironment(), /OIDC/);
  delete process.env.KIMEPOP_GUI_OIDC_DIR;
  assert.throws(() => open().serverEnvironment(), /OIDC/);
});

test("the OIDC operator and service reviewer both opt into named assignment checks", async (t) => {
  const { root, view, open, update, save, profile, privateOnly, design } = await setup(t, m => m.behavior.recordScope = "assigned");
  const option = "@assigned:claim";
  const permissions = ["claim:read", "claim:create", "case:read"];
  const before = view();
  assert.throws(() => update(["claim:read", option]), /permission/i);
  assert.equal(view().revision, before.revision);
  profile.environment.KIMEPOP_OIDC_PERMISSIONS = permissions.join(" ");
  profile.environment.KIMEPOP_OIDC_ASSIGNED_MODULES = "case";
  save();
  assert.equal(view().oidcAccess.source, "invalid", "Only named, scoped modules can be approved.");
  profile.environment.KIMEPOP_OIDC_ASSIGNED_MODULES = "claim";
  save();
  const stored = view();
  privateOnly(stored);
  assert.deepEqual(stored.oidcAccess, { source: "available", permissions: [...permissions, option, "@human-only"], selected: [], machines: 1 });
  const inspect = () => execFileSync(process.execPath,
    [require.resolve("../bin/cli"), "oidc-profile", "--check"], { cwd: root, stdio: "pipe" });
  privateOnly(String(inspect()));
  for (const grant of [[option], [option, "case:read"], ["claim:read", option, option]])
    assert.throws(() => update(grant), /permission/i);
  assert.equal(view().revision, stored.revision);
  update(["claim:read"]);
  assert.equal(open().serverEnvironment().KIMEPOP_OIDC_ASSIGNED_MODULES, undefined);
  update([option, "claim:read"]);
  assert.deepEqual(view().oidcAccess.selected, ["claim:read", option]);
  assert.equal(open().env().KIMEPOP_OIDC_ASSIGNED_MODULES, undefined);
  assert.equal(open().serverEnvironment().KIMEPOP_OIDC_PERMISSIONS, "claim:read");
  assert.equal(open().serverEnvironment().KIMEPOP_OIDC_ASSIGNED_MODULES, "claim");
  privateOnly(view());
  for (const file of ["db/recordScope.js", "utils/controllerCallback.js"]) {
    const helper = path.join(root, "src/core", file);
    const original = fs.readFileSync(helper);
    fs.appendFileSync(helper, "\n// Operator must review changes.\n");
    assert.equal(view().oidcAccess.source, "upgrade");
    assert.throws(inspect, e => /upgrade/i.test(String(e.stderr)));
    assert.throws(() => open().serverEnvironment(), /review/i);
    fs.writeFileSync(helper, original);
    assert.equal(view().oidcAccess.source, "local");
  }
  delete design.modules[0].behavior.recordScope;
  assert.equal(view().oidcAccess.source, "invalid");
  assert.throws(() => open().serverEnvironment(), /review/i);
  design.modules[0].behavior.recordScope = "assigned";
  delete profile.environment.KIMEPOP_OIDC_ASSIGNED_MODULES;
  save();
  assert.equal(view().oidcAccess.source, "changed");
  assert.throws(() => open().serverEnvironment(), /review/i);
  assert.throws(() => update(["claim:read", option]), /permission/i);
});

test("no OIDC credential transfer to other services, tools or non-owned sources", async (t) => {
  const { view, update, open, profile, file, save, privateOnly, privateValues, design } = await setup(t);
  for (const change of [
    { root: profile.root + "-copy" },
    { name: "different" },
    { database: "postgres" },
    { environment: { ...privateValues, NODE_OPTIONS: "arbitrary" } },
    { environment: { ...privateValues, SERVICE_SUBJECTS: 0 } },
    { environment: { ...privateValues, JWT_ISSUER: "http://invalid.invalid" } },
    { environment: { ...privateValues, JWT_SECRET: "no" } },
    { environment: { ...privateValues, KIMEPOP_OIDC_PERMISSIONS: "claim:read role:read" } },
  ]) {
    save({ ...profile, ...change });
    assert.equal(view().oidcAccess.source, "invalid");
    privateOnly(view());
    assert.throws(() => update(["claim:read"]), /OIDC/);
    assert.throws(() => open().serverEnvironment(), /OIDC/);
  }
  save();
  if (process.platform !== "win32") {
    fs.chmodSync(file, 0o644);
    assert.equal(view().oidcAccess.source, "invalid");
    fs.chmodSync(file, 0o600);
    fs.renameSync(file, file + ".original");
    fs.symlinkSync(file + ".original", file);
    assert.equal(view().oidcAccess.source, "invalid");
    fs.unlinkSync(file);
    fs.renameSync(file + ".original", file);
  }
  design.modules.push({ name: "users", domain: "iam" });
  assert.equal(view().oidcAccess.source, "conflict");
  design.modules.pop();
  process.env.JWT_SECRET = randomBytes(32).toString("hex");
  assert.equal(view().oidcAccess.source, "conflict");
  delete process.env.JWT_SECRET;
  const dotenv = path.join(profile.root, ".env");
  fs.writeFileSync(dotenv, "KIMEPOP_ACCOUNT_POLICY={}\n");
  assert.equal(view().oidcAccess.source, "conflict");
  fs.unlinkSync(dotenv);
  update(["claim:read"]);
  const guard = path.join(profile.root, "src/middleware/authenticate.js");
  fs.appendFileSync(guard, "\n// custom verifier\n");
  assert.equal(view().oidcAccess.source, "upgrade");
  assert.throws(() => open().serverEnvironment(), /OIDC/);
});

test("An older OIDC consumer cannot accept a restriction until its stock guards are upgraded", async t => {
  const { view, open, update, root } = await setup(t);
  const file = name => path.join(root, "src/core/iam", name + ".js");
  const guards = ["oidc","oidcProfile"].map(file);
  const current = guards.map(file => fs.readFileSync(file,"utf8"));
  const previous = [
    current[0].replace("profile.requireHuman || ", "")
      .replace(/    \/\/ Keep machine names reserved.*\n    requireHuman: .*\n/, ""),
    current[1].replace(/  if \(env\.KIMEPOP_OIDC_REQUIRE_HUMAN .*\n    throw Error\(.*\n/, ""),
  ];
  const restore = versions => guards.forEach((file,i) => fs.writeFileSync(file,versions[i]));
  const upgrade = (...args) => execFileSync(process.execPath,
    [require.resolve("../bin/cli"),"upgrade-iam",...args],{cwd:root,stdio:"pipe"});
  update(["claim:read"]);
  restore(previous);
  assert.equal(view().oidcAccess.source,"local");
  assert.equal(view().oidcAccess.machines,1);
  assert.equal(view().oidcAccess.permissions.includes("@human-only"),false);
  assert.throws(()=>update(["claim:read","@human-only"]),/OIDC/);
  fs.appendFileSync(guards[0],"\n// Preserve this local hook.\n");
  assert.throws(()=>upgrade());
  assert.match(fs.readFileSync(guards[0],"utf8"),/Preserve this local hook/);
  restore(previous);
  assert.match(String(upgrade("--dry-run")),/oidcProfile\.js/);
  assert.equal(fs.readFileSync(guards[0],"utf8"),previous[0]);
  upgrade();
  assert.equal(open().serverEnvironment().KIMEPOP_OIDC_REQUIRE_HUMAN,undefined);
  update(["claim:read","@human-only"]);
  restore(previous);
  assert.equal(view().oidcAccess.source,"upgrade");
  assert.throws(()=>open().serverEnvironment(), /review/i);
  upgrade();
  assert.equal(open().serverEnvironment().KIMEPOP_OIDC_REQUIRE_HUMAN,"true");
});

test("An empty subject list cannot imply a machine or accept an unrelated policy", async t => {
  const { view, update, save, profile } = await setup(t);
  profile.environment.SERVICE_SUBJECTS = "";
  save();
  assert.equal(view().oidcAccess.machines,undefined);
  assert.ok(!view().oidcAccess.permissions.includes("@human-only"));
  assert.throws(()=>update(["claim:read", "@human-only"]), /OIDC/);
  profile.environment.KIMEPOP_OIDC_REQUIRE_HUMAN = "true";
  save();
  assert.equal(view().oidcAccess.source,"invalid");
});

test("An OIDC service reviewer can require human sign-in without reclassifying reserved machines", async t => {
  const { view, open, update, privateValues, privateOnly } = await setup(t);
  assert.ok(privateValues.SERVICE_SUBJECTS);
  const approved = view().oidcAccess;
  assert.equal(approved.machines,1);
  assert.ok(!JSON.stringify(approved).includes(privateValues.SERVICE_SUBJECTS));
  assert.throws(() => update(["@human-only"]), /OIDC/);
  assert.throws(() => update(["claim:read","@human-only","@human-only"]), /OIDC/);
  update(["claim:read"]);
  assert.equal(open().serverEnvironment().KIMEPOP_OIDC_REQUIRE_HUMAN,undefined,"Preserve reviewed legacy access.");
  update(["claim:read","@human-only"]);
  const saved = view();
  privateOnly(saved);
  assert.ok(!JSON.stringify(saved).includes(privateValues.SERVICE_SUBJECTS));
  assert.deepEqual(saved.oidcAccess.selected,["claim:read","@human-only"]);
  const env = open().serverEnvironment();
  assert.equal(env.KIMEPOP_OIDC_PERMISSIONS,"claim:read");
  assert.equal(env.KIMEPOP_OIDC_REQUIRE_HUMAN,"true");
  assert.equal(env.SERVICE_SUBJECTS,privateValues.SERVICE_SUBJECTS);
  assert.equal(open().env().KIMEPOP_OIDC_REQUIRE_HUMAN,undefined);
  update(["claim:read"]);
  assert.equal(open().serverEnvironment().KIMEPOP_OIDC_REQUIRE_HUMAN,undefined);
});

test("a GUI-managed Node API enforces the saved permission ceiling across restarts and revocation", async (t) => {
  const { authority, root, stateDir, design, open, update, privateOnly } = await setup(t);
  const settings = open();
  const server = require("../gui/operation-runtime").runtime(
    { root, stateDir, env: settings.env, settings },
    () => {},
    () => {},
  );
  t.after(() => server.stop());
  const start = () => server.start(design, "oidc", new AbortController().signal, []);
  await assert.rejects(start(), /review/i);
  update(["claim:read", "claim:create"]);
  execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, env: settings.env(), stdio: "pipe" });
  await start();
  const scope = require("../gui/service-archive").sourceScope({
    root,
    design,
    settings,
    environment: settings.env(),
  });
  assert.ok(scope && scope === server.archiveSource(), "Reports must use the active OIDC service identity");
  const request = async (method, claims = {}) => {
    const response = await fetch(server.origin() + "/api/v1/claims", {
      method,
      redirect: "error",
      headers: {
        authorization: "Bearer " + authority.issue({ permissions: ["claim:read", "claim:create"], ...claims }),
        "content-type": "application/json",
      },
      body: method === "POST" ? JSON.stringify({ quantity: 3, cost: "10.00" }) : undefined,
    });
    const body = await response.text();
    privateOnly(body);
    return response.status;
  };
  assert.equal(await request("GET"), 200);
  assert.equal(await request("POST"), 201);
  const service = {sub:"reader-service", principalType:"service", permissions:["claim:read"], amr:[]};
  assert.equal(await request("GET", service), 200);
  assert.equal(await request("GET", {sub:service.sub}), 401);
  await server.stop();
  update(["claim:read"]);
  await start();
  const machineScope = server.archiveSource();
  assert.notEqual(scope, machineScope);
  assert.equal(await request("GET"), 200);
  assert.equal(await request("POST"), 403);
  assert.equal(await request("GET",service), 200);
  await server.stop();
  update(["claim:read","@human-only"]);
  await start();
  assert.notEqual(machineScope, server.archiveSource());
  assert.notEqual(scope, server.archiveSource());
  assert.equal(await request("GET"), 200);
  assert.equal(await request("GET", service), 401);
  assert.equal(await request("GET", {sub:service.sub}), 401);
  assert.equal(await request("POST"), 403);
  authority.state.active = false;
  assert.equal(await request("GET"), 401);
});

test("the GUI refuses ambiguous single-service OIDC launch secrets", async (t) => {
  const original = process.env;
  process.env = { ...original, KIMEPOP_OIDC_CLIENT_SECRET: randomBytes(32).toString("hex") };
  t.after(() => {
    process.env = original;
  });
  const run = async () => {
    const server = await require("../gui/server")({ port: "0" });
    await server.close();
  };
  await assert.rejects(run(), /OIDC/);
  delete process.env.KIMEPOP_OIDC_CLIENT_SECRET;
  // Go enterprise discovery without the private client extension remains valid.
  process.env.OIDC_DISCOVERY = "true";
  await run();
});

for (const go of [false, true])
  test(
    (go ? "Go enterprise" : "Node") +
      " operators can install one profile from standard input without changing permissions",
    {
      skip: go && !process.env.KIMEPOP_GUI_TEST_GO,
      timeout: 90000,
    },
    async (t) => {
      const goCLI = process.env.KIMEPOP_GUI_TEST_GO;
      const { root, raw, file, read } = await (async () => {
        if (go) {
          const { root, config, profileEnv, workspace } = await require("./fixtures/enterprise-oidc.cjs")(t);
          return {
            root,
            file: config.file,
            raw: profileEnv,
            read: () => workspace.console.handle("settings", { action: "read" }),
          };
        }
        const { root, file, privateValues, view } = await setup(t);
        return { root, file, raw: privateValues, read: view };
      })();
      const cli = require.resolve("../bin/cli");
      const run = (mode, input = "", pass = true, extras = {}, viaGo = false) => {
        const { spawnSync } = require("node:child_process");
        const argv = [...(viaGo ? [] : [cli]), "oidc-profile", mode];
        const result = spawnSync(viaGo ? goCLI : process.execPath, argv, {
          cwd: root,
          env: { ...process.env, KIMEPOP_NODE_CLI: cli, ...extras },
          input,
          encoding: "utf8",
          timeout: 18000,
        });
        const text = result.stdout + result.stderr;
        for (const value of [
          raw.JWT_ISSUER,
          raw.KIMEPOP_OIDC_CLIENT_SECRET,
          raw.KIMEPOP_OIDC_CLIENT_ID,
          root,
        ])
          assert.ok(!text.includes(value), "Operator output must remain private");
        assert.equal(result.status, pass ? 0 : 1, text.slice(0, 220));
        return text;
      };
      fs.unlinkSync(file);
      const example = JSON.parse(run("--template"));
      assert.equal(example.KIMEPOP_OIDC_CLIENT_SECRET, "");
      assert.equal(example.AUTH_MODE, "jwt");
      run("--check", "", false);
      const input = JSON.stringify(raw);
      for (const invalid of [
        input.slice(0, -2),
        JSON.stringify({ ...raw, API_PREFIX: "/extra" }),
        JSON.stringify({ ...raw, KIMEPOP_OIDC_PERMISSIONS: "" }),
        input + " ".repeat(66000),
      ])
        run("--install", invalid, false);
      run("--install", input, false, { KIMEPOP_GUI_OIDC_DIR: root });
      assert.equal(fs.existsSync(file), false);
      assert.match(run("--install", input), /review/i);
      assert.equal((await read()).oidcAccess.source, "available");
      if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
      const installed = fs.readFileSync(file);
      assert.match(run("--check"), /valid/i);
      run("--install", JSON.stringify({ ...raw, KIMEPOP_OIDC_PERMISSIONS: "claim:create" }), false);
      assert.ok(fs.readFileSync(file).equals(installed));
      assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)]);
      if (goCLI) {
        const companion = (mode, input = "", ok = true, extras = {}) => run(mode, input, ok, extras, true);
        assert.deepEqual(JSON.parse(companion("--template")), example);
        assert.match(companion("--check"), /valid/i);
        companion("--install", input, false);
        assert.ok(fs.readFileSync(file).equals(installed));
        fs.unlinkSync(file);
        companion("--check", "", false);
        companion("--install", input.slice(0, -2), false);
        companion("--install", input + " ".repeat(66000), false);
        companion("--install", JSON.stringify({ ...raw, KIMEPOP_OIDC_PERMISSIONS: "claim:*" }), false);
        companion("--install", input, false, { KIMEPOP_GUI_OIDC_DIR: root });
        assert.ok(!fs.existsSync(file));
        assert.match(companion("--install", input), /review/i);
        assert.ok(fs.readFileSync(file).equals(installed));
        if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
        const available = (await read()).oidcAccess;
        assert.equal(available.source, "available");
        assert.deepEqual(available.selected, []);
        assert.match(run("--check"), /valid/i);
        assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)]);
      }
    },
  );
