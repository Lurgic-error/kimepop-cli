// Local checks exercise races against real private receipt files. The verifier
// fixture coordinates deterministic HEAD outcomes. TLS coverage is in operations-audit.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { sourceScope } = require("../gui/service-archive");
const archive = require("../gui/receipt-archive");
const dirFor = (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-lock-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
test("Archive identity survives key and password rotation, refuses a profile switch or a missing source", (t) => {
  const root = dirFor(t),
    target = { module: "product", recordId: "sample", tenant: "north" };
  let active = "order-hub";
  const settings = { config: () => ({ active }) };
  const driver = "postgres";
  const deployment = { id: "one", service: "api", schema: "alpha" };
  const identity = (settings, environment, over = {}) =>
    sourceScope({
      root,
      target,
      settings,
      environment,
      design: { runtime: "node", nodeDatabase: driver },
      deployment,
      ...over,
    });
  const env = {
    DATABASE_URL: "postgres://kp:first@localhost:5432/demo",
    JWT_ISSUER: "local-iam",
    JWT_AUDIENCE: "dev",
    JWT_SECRET: "first",
    SERVICE_PURPOSE: "operator",
  };
  const before = identity(settings, env);
  assert.match(before, /^[a-f0-9]{64}$/);
  assert.equal(
    before,
    identity(settings, {
      ...env,
      DATABASE_URL: env.DATABASE_URL.replace("first", "changed"),
      JWT_SECRET: "changed",
    }),
  );
  for (const altered of [
    { DATABASE_URL: env.DATABASE_URL.replace("/demo", "/copy") },
    { DATABASE_URL: env.DATABASE_URL.replace("5432", "5433") },
    { JWT_ISSUER: "foreign" },
    { JWT_AUDIENCE: "other" },
    { SERVICE_PURPOSE: "other" },
  ])
    assert.notEqual(before, identity(settings, { ...env, ...altered }));
  for (const altered of [{ id: "two" }, { schema: "beta" }, { service: "other" }])
    assert.notEqual(before, identity(settings, env, { deployment: { ...deployment, ...altered } }));
  active = "copy";
  assert.notEqual(before, identity(settings, env));
  active = "";
  assert.notEqual(before, identity(settings, env));
  const file = path.join(root, "app.db");
  fs.writeFileSync(file, "fixture");
  const local = () =>
    identity(settings, { DATABASE_URL: file }, { design: { runtime: "go", database: "sqlite" } });
  const prior = local();
  fs.renameSync(file, file + ".old");
  assert.throws(local, /database|source/);
  fs.writeFileSync(file, "replacement");
  assert.notEqual(local(), prior);
});
test("Two archive checks cannot overwrite the first confirmed object version", async (t) => {
  const root = dirFor(t);
  const origin = "https://storage.invalid";
  const config = {
    kms: "fixture",
    origin,
    head: origin + "/audit?token=read",
    put: origin + "/audit?token=write",
    until: "2080-02-01T01:02:03Z",
  };
  const file = path.join(root, "archive.json");
  fs.writeFileSync(file, JSON.stringify(config), { mode: 0o600 });
  const saved = process.env.KIMEPOP_GO;
  t.after(() => {
    if (saved) process.env.KIMEPOP_GO = saved;
    else delete process.env.KIMEPOP_GO;
  });
  const binary = path.join(root, "approval");
  fs.writeFileSync(
    binary,
    `#!/usr/bin/env node
const fs=require('node:fs');
const [, , , action, source, sha256]=process.argv;
const print=(version)=>console.log(JSON.stringify({version,sha256,bytes:fs.statSync(source).size,retainUntil:process.env.KIMEPOP_ARCHIVE_UNTIL,mode:"COMPLIANCE"}));
if(action==="put")process.exit(1);
try{fs.writeFileSync("first","held",{flag:"wx"});}catch{print("v2");process.exit(0);}
let count=0;
const timer=setInterval(()=>{if(fs.existsSync("release")){clearInterval(timer);print("v1");}else if(++count>1200)process.exit(2);},10);
`,
    { mode: 0o700 },
  );
  process.env.KIMEPOP_GO = binary;
  const connect = () => archive(root, { entries: () => ({ list: [{ id: "sample" }] }) });
  const input = { approval: connect().review().approval, confirmed: true };
  assert.equal((await connect().submit(input)).state, "unknown");
  const first = connect().verify(input);
  for (let i = 0; i < 120 && !fs.existsSync(path.join(root, "first")); i++)
    await new Promise((resolve) => setTimeout(resolve, 25));
  assert.ok(fs.existsSync(path.join(root, "first")));
  assert.equal((await connect().verify(input)).version, "v2");
  fs.writeFileSync(path.join(root, "release"), "released");
  await assert.rejects(first, /version|changed/);
  assert.equal(connect().review().version, "v2");
  fs.writeFileSync(
    file,
    JSON.stringify({ ...config, put: origin + "/audit?new", head: origin + "/audit?new" }),
  );
  assert.equal((await connect().verify(input)).version, "v2");
  fs.writeFileSync(file, JSON.stringify({ ...config, kms: "unrelated" }));
  assert.throws(() => connect().review(), /changed/);
  fs.writeFileSync(file, JSON.stringify(config));
  assert.equal(connect().review().version, "v2");
  await assert.rejects(connect().submit(input), /submitted/);
});

test("The managed event bridge drops replayed, unregistered and mismatched Node notices", async (t) => {
  const dir = dirFor(t);
  const root = path.join(dir, "demo"),
    stateDir = path.join(dir, "state");
  fs.mkdirSync(stateDir, { mode: 0o700 });
  const cli = [process.execPath, require.resolve("../bin/cli")];
  const env = {
    ...process.env,
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    AUTH_MODE: "dev",
    DB_DRIVER: "sqlite",
    DATABASE_URL: path.join(root, "app.db"),
  };
  for (const key of ["KIMEPOP_ACCOUNT_POLICY", "KIMEPOP_TENANT_MODE", "TENANT_ID"]) delete env[key];
  const run = (cwd, command, args) =>
    require("node:child_process").execFileSync(process.execPath, [command, ...args], {
      cwd,
      env,
      stdio: "pipe",
    });
  run(dir, cli[1], ["new", "demo", "--db", "sqlite"]);
  run(root, cli[1], ["m", "ticket", "-f", "name:string!"]);
  run(root, "src/db.js", ["migrate"]);
  fs.appendFileSync(
    path.join(root, "src/app.js"),
    `
{
  const {eventsHandler}=require("./core/events");
  const fire=(name,payload)=>eventsHandler.publish(name,payload);
  const good={eventId:require("node:crypto").randomUUID(),eventName:"TICKET_CREATED",entity:{name:"private-value"}};
  const clock=setInterval(()=>{
    if (!require("node:fs").existsSync(${JSON.stringify(path.join(dir, "emit"))})) return;
    clearInterval(clock);
    fire(good.eventName,good);
    fire(good.eventName,good);
    fire("PRIVATE_UNDECLARED_TOKEN",{...good,eventName:"PRIVATE_UNDECLARED_TOKEN",eventId:require("node:crypto").randomUUID()});
    fire("TICKET_UPDATED",{...good,eventId:require("node:crypto").randomUUID()});
    fire("TICKET_CREATED",{eventName:"TICKET_CREATED"});
  },100);
}
`,
  );
  const { read } = require("../gui/project")(root, cli);
  const host = require("../gui/operations")({ root, cli, stateDir, read, env: () => env });
  t.after(() => host.close());
  const call = (action, data = {}) =>
    host.handle({
      action,
      id: require("node:crypto").randomUUID(),
      revision: read().revision,
      confirmed: true,
      ...data,
    });
  await call("notify", { events: ["domain"] });
  const { setTimeout: delay } = require("node:timers/promises");
  let seen = await call("start");
  // The host allows 30s for the listener plus readiness and documentation
  // checks. A slow startup must not consume the event delivery window.
  for (let i = 0; i < 450 && seen.server.status === "Starting"; i++) {
    await delay(100);
    seen = await call("status");
  }
  assert.equal(seen.server.status, "Running");
  assert.equal(seen.inbox.length, 0);
  fs.writeFileSync(path.join(dir, "emit"), "go");
  for (let i = 0; i < 100 && !seen.inbox.length; i++) {
    await delay(100);
    seen = await call("status");
  }
  await delay(200);
  const { inbox, server } = await call("status");
  assert.equal(server.status, "Running");
  assert.deepEqual(
    inbox.map((v) => [v.module, v.message]),
    [["ticket", "TICKET_CREATED"]],
  );
  assert.doesNotMatch(
    fs.readFileSync(path.join(stateDir, "operations.json"), "utf8"),
    /private-value|PRIVATE_UNDECLARED_TOKEN/,
  );
  await host.close();
});
