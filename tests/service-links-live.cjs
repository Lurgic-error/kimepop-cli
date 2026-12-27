// Live generated service comparison. All credentials are random, process-only
// values. The two independent databases and project trees are disposable.
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { randomBytes, randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { execFileSync, spawn } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const jwt = require("jsonwebtoken");
const { integrationFiles } = require("../gui/integrations");
const { env: linkEnv, principal } = require("../templates/core/service-links/contract");
const sample = require("./fixtures/service-links.json");
const commits = process.env.KIMEPOP_LINKS_COMMIT === "1" ? require("./fixtures/service-link-commit.cjs") : null;
const documentDriver = process.env.KIMEPOP_LINKS_DOCUMENT;
if (documentDriver) {
  assert.ok(["mysql", "mongodb"].includes(documentDriver), "Choose mysql or mongodb for the private queue test.");
  assert.ok(process.env.KIMEPOP_LINKS_POSTGRES !== "1" && !commits, "Select one isolated queue fixture.");
}

const secret = () => randomBytes(36).toString("hex");
const cli = require.resolve("../bin/cli.js");

async function waitFor(label, read, attempts = 120) {
  for (let i = 0; i < attempts; i++) {
    const value = await read();
    if (value) return value;
    await delay(100);
  }
  throw Error("Timed out waiting for " + label);
}
async function unusedPort() {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
function run(cwd, env, cmd, ...args) {
  try {
    execFileSync(cmd, args, { cwd, env, stdio: "pipe", timeout: 180000 });
  } catch (error) {
    // No child argv, environment or response bodies in test logs.
    const diagnostic = error.stderr
      ?.toString()
      .split("\n")
      .find((s) =>
        /\.go:\d+:|Cannot find module|unknown command|unknown flag|Error: (invalid|Missing)/.test(s),
      );
    throw Error(
      [path.basename(cmd), args[0], "failed", error.status, diagnostic?.slice(0, 160)]
        .filter(Boolean)
        .join(" "),
    );
  }
}

async function isolatedDatabases(t) {
  if (documentDriver) {
    if (documentDriver === "mysql") {
      const endpoint = execFileSync(
        "docker", ["context", "inspect", "--format", '{{(index .Endpoints "docker").Host}}'],
        { encoding: "utf8", stdio: "pipe", timeout: 5000 },
      ).trim();
      assert.ok(
        endpoint.startsWith("unix:///") && (!process.env.DOCKER_HOST || process.env.DOCKER_HOST.startsWith("unix:///")),
        "Use the local Docker socket for the private MySQL test.",
      );
    }
    const provision = require("./fixtures/workflow-database.cjs");
    // A separate replica set or InnoDB container per service. The helper
    // accepts neither an existing connection nor a database name.
    const swapped = process.env.KIMEPOP_LINKS_SWAP === "1";
    return {
      orders: await provision(t, documentDriver, swapped ? "node" : "go"),
      invoicing: await provision(t, documentDriver, swapped ? "go" : "node"),
    };
  }
  if (process.env.KIMEPOP_LINKS_POSTGRES !== "1") return {};
  const db = await require("./fixtures/private-postgres.cjs")(t);
  t.diagnostic(db.version + " · two isolated service databases and separate owners");
  const owners = { orders: "kp_reader", invoicing: "kp_denied" };
  const connection = {};
  for (const [name, role] of Object.entries(owners)) {
    const database = "kp_" + name;
    await db.sql("CREATE DATABASE " + database + " OWNER " + role);
    await db.sql("REVOKE CONNECT ON DATABASE " + database + " FROM PUBLIC");
    const other = name === "orders" ? owners.invoicing : owners.orders;
    const check = new (require("pg").Client)({ connectionString: db.uri(database, other) });
    try {
      await assert.rejects(check.connect(), { code: "42501" });
    } finally {
      await check.end();
    }
    connection[name] = db.uri(database, role) + "?sslmode=disable";
  }
  return connection;
}

function makeService(dir, name, runtime, source, target, port, databaseUrl) {
  const root = path.join(dir, name);
  const go = runtime === "go";
  const document = documentDriver ? databaseUrl : null;
  const origin = "http://127.0.0.1:" + port;
  const env = Object.fromEntries(
    [
      "PATH",
      "HOME",
      "TMPDIR",
      "GOMAXPROCS",
      "GOPROXY",
      "GOCACHE",
      "GOPATH",
      "GOMODCACHE",
      "NODE_PATH",
    ].flatMap((key) => (process.env[key] ? [[key, process.env[key]]] : [])),
  );
  Object.assign(env, {
    PORT: String(port),
    HOST: "127.0.0.1",
    NODE_ENV: "test",
    APP_ENV: "test",
    LOG_LEVEL: "silent",
    AUTH_MODE: "jwt",
    DB_DRIVER: document?.driver || (databaseUrl ? "postgres" : "sqlite"),
    DATABASE_URL: document?.uri() || databaseUrl || path.join(dir, name + ".db"),
    ...document?.settings,
    JWT_SECRET: secret(),
    JWT_ISSUER: "synthetic",
    JWT_AUDIENCE: name,
    KIMEPOP_INTEGRATION_MONITOR_TOKEN: secret(),
    KIMEPOP_INTEGRATION_OPERATOR_TOKEN: secret(),
  });
  const isolate = process.env.KIMEPOP_LINKS_SWAP === "1";
  if (isolate)
    Object.assign(env, {
      KIMEPOP_TENANT_MODE: "isolated",
      TENANT_ID: "east",
      SERVICE_PURPOSE: name,
    });
  const scope = isolate ? { tenant: "east", purpose: name, organizationId: "studio" } : {};
  const token = (claims, expiresIn = "10m") =>
    jwt.sign({ ...scope, ...claims }, env.JWT_SECRET, {
      algorithm: "HS256",
      issuer: "synthetic",
      audience: name,
      expiresIn,
    });
  const user = token({
    userId: "synthetic-human",
    permissions: [source + ":create", source + ":read", source + ":update", target + ":read"],
  });
  let proc;
  const goCli = process.env.KIMEPOP_GO;
  async function prepare(services, links, sourcePolicy, extra = [], snapshot = false) {
    const invoke = (cwd, ...args) =>
      go ? run(cwd, env, goCli, ...args) : run(cwd, env, process.execPath, cli, ...args);
    invoke(dir, "new", name, "--db", env.DB_DRIVER);
    for (const [module, fields] of [
      [source, "code:string,count:integer,privateNote:string"],
      [target, "reference:string!,quantity:integer"+(snapshot?",sourceStream:string!,sourceSequence:integer!":"")],
      ...extra,
    ]) {
      const options = module === source ? sourcePolicy || commits?.sourceOptions() || [] : [];
      if(module.includes("/")){
        const leaf=module.split("/").at(-1);
        invoke(root,"add-sub-module",module.slice(0,-leaf.length-1),leaf,"--fields",fields,...options);
      }else invoke(root, "add-module", module, "--fields", fields, ...options);
    }
    const files = integrationFiles(services, links, name);
    fs.mkdirSync(path.join(root, "integrations"));
    for (const [rel, contents] of Object.entries(files)) fs.writeFileSync(path.join(root, rel), contents);
    const own = path.join(root, "integrations/author-note.md");
    fs.writeFileSync(own, "Owned by the service");
    invoke(root, "upgrade", "--allow-dirty");
    invoke(root, "generate");
    for (const [rel, contents] of Object.entries(files))
      assert.ok(fs.readFileSync(path.join(root, rel)).equals(contents));
    assert.equal(fs.readFileSync(own, "utf8"), "Owned by the service");
    if (go) {
      run(root, env, "go", "test", "-mod=readonly", "./integrations");
      run(root, env, "go", "build", "-mod=readonly", "-o", "local-service", ".");
    } else {
      const schema = fs.readFileSync(path.join(root, "src/modules", source, "_generated/schema.js"), "utf8");
      assert.ok(
        schema.includes("schema.$kimepopIntegration"),
        "Only schema-approved public fields can be sent",
      );
      run(root, env, process.execPath, "--test", "integrations/client.test.cjs");
    }
    if (go && document) {
      invoke(root, "migrate", "apply");
      invoke(root, "migrate", "verify");
    } else if (!go || databaseUrl) {
      invoke(root, "migrate", "create", "baseline");
      invoke(root, "migrate", "apply");
    }
  }
  async function advancePolicy() {
    await stop();
    const generator = go ? [goCli] : [process.execPath, cli];
    const workspace = require("../gui/project")(root, generator);
    const saved = workspace.read();
    const policy = saved.design.modules.find((m) => m.name === source).behavior.workflowPolicy;
    assert.equal(policy.version, 1);
    policy.version = 2;
    policy.migrateFrom = 1;
    const proposal = await workspace.review(saved.revision, saved.design);
    assert.ok(proposal.files.length > 0);
    assert.equal(workspace.read().revision, saved.revision);
    workspace.apply(proposal.id);
    run(root, env, ...generator, "generate");
    assert.equal(fs.readFileSync(path.join(root, "integrations/author-note.md"), "utf8"), "Owned by the service");
    if (go) {
      run(root, env, "go", "build", "-mod=readonly", "-o", "local-service", ".");
    } else {
      // The embedded policy changes the generated schema fingerprint. An
      // existing ledger must approve the new revision before serving it.
      run(root, env, ...generator, "migrate", "create", "review");
      run(root, env, ...generator, "migrate", "apply");
      run(root, env, ...generator, "migrate", "verify");
    }
    await start();
  }
  async function start() {
    assert.ok(!proc || proc.exitCode !== null || proc.signalCode, "stop the previous service before starting another");
    // Capture only a short error category and generated source locations.
    // Database connection errors and generated module values can be private.
    const diagnostics = new Set();
    proc = go
      ? spawn("./local-service", [], { cwd: root, env, stdio: "ignore" })
      : spawn(
          process.execPath,
          [
            "-e",
            `(async()=>{const db=require("./src/db");await db.connectDatabase();require("./src/app").createApp().listen(+process.env.PORT,"127.0.0.1")})()`,
          ],
          { cwd: root, env, stdio: ["ignore", "ignore", "pipe"] },
        );
    proc.stderr?.on("data", (bytes) => {
      const text = bytes.toString();
      for (const pattern of [
        /\b(?:[A-Za-z]*Error|MODULE_NOT_FOUND|ERR_[A-Z_]+|EADDRINUSE|SQLITE_[A-Z_]+)\b/g,
        /\bsrc\/[\w./-]+\.(?:js|cjs|mjs):\d+(?::\d+)?/g,
        /Unknown integration trigger|Integration target does not match|Unknown integration module/g,
      ]) {
        for (const match of text.matchAll(pattern)) if (diagnostics.size < 8) diagnostics.add(match[0]);
      }
    });
    // Allow the driver and generated modules to cold-start under parallel
    // builds. Do not extend delivery, retry or authorization deadlines.
    try {
      await waitFor(runtime + " service readiness", async () => {
        if (proc.exitCode !== null || proc.signalCode)
          throw Error([runtime + " failed to start", ...diagnostics].join(" "));
        return fetch(origin + "/health", { signal: AbortSignal.timeout(500) }).then(
          async (r) => {
            if (!r.ok) return false;
            const health = await r.json();
            return go ? health.success === true : health.name === name;
          },
          () => false,
        );
      }, 450);
    } catch (error) {
      await stop();
      throw error;
    }
  }
  async function stop() {
    if (!proc || proc.exitCode !== null || proc.signalCode) return;
    const close = once(proc, "exit");
    proc.kill("SIGTERM");
    await close;
  }
  async function request(route, bearer, body, headers = {}, method = body ? "POST" : "GET") {
    const result = await fetch(origin + route, {
      method,
      headers: {
        ...(bearer ? { authorization: "Bearer " + bearer } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    return {
      status: result.status,
      correlation: result.headers.get("x-correlation-id"),
      data: await result.json(),
      receipt: result.headers.get("x-kimepop-receipt"),
      delivery: result.headers.get("x-kimepop-delivery"),
    };
  }
  async function monitor() {
    const response = await request("/_kimepop/integrations", env.KIMEPOP_INTEGRATION_MONITOR_TOKEN);
    assert.equal(response.status, 200);
    assert.equal(response.data.service, name);
    assert.ok(!JSON.stringify(response.data).includes("never-export"));
    assert.ok(!JSON.stringify(response.data).includes("Bearer "));
    return response.data;
  }
  const route = (module) => "/api/v1/" + module + "s";
  async function records(module) {
    const response = await request(route(module), user);
    assert.equal(response.status, 200);
    const rows = response.data.data;
    assert.ok(Array.isArray(rows), runtime + " list envelope");
    return rows;
  }
  return {
    name,
    runtime,
    source,
    target,
    port,
    origin,
    env,
    user,
    token,
    route,
    records,
    request,
    prepare,
    advancePolicy,
    start,
    stop,
    monitor,
    owns: [source, target],
  };
}

if (process.env.KIMEPOP_LINKS_RECEIPT === "1") {
  test("typed REST receipts confirm one write across Node, Go and mixed service pairs", async t => {
    assert.ok(!documentDriver && !commits && process.env.KIMEPOP_LINKS_POSTGRES !== "1" &&
      process.env.KIMEPOP_LINKS_SWAP !== "1", "Use the independent SQLite delivery profile.");
    await require("./fixtures/service-link-receipts.cjs")(t, { makeService, unusedPort, linkEnv, principal, sample, run });
  });
}

if (process.env.KIMEPOP_LINKS_FAN === "1") {
  test("two publishers independently deliver one event to each of two differently authorized subscribers", async t => {
    assert.ok(!documentDriver && !commits && process.env.KIMEPOP_LINKS_POSTGRES !== "1" &&
      process.env.KIMEPOP_LINKS_SWAP !== "1", "Use the independent SQLite delivery profile.");
    const check = require("./fixtures/service-link-fan.cjs");
    await check(t, { makeService, unusedPort, waitFor, linkEnv, principal, sample });
  });
}

test("Go and Node commit authorized deliveries exactly once across retries, concurrency and restart", async (t) => {
  assert.ok(process.env.KIMEPOP_GO, "Set KIMEPOP_GO to a locally built generator");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-generated-links-"));
  const reverse = process.env.KIMEPOP_LINKS_SWAP === "1";
  const started = [];
  t.after(async () => {
    for (const service of started) await service.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const db = await isolatedDatabases(t);
  const a = makeService(
    dir,
    "orders",
    reverse ? "node" : "go",
    "order",
    "receipt",
    await unusedPort(),
    db.orders,
  );
  const b = makeService(
    dir,
    "invoicing",
    reverse ? "go" : "node",
    "shipment",
    "invoice",
    await unusedPort(),
    db.invoicing,
  );
  if (documentDriver) {
    assert.ok(a.env.DB_DRIVER === documentDriver && b.env.DB_DRIVER === documentDriver, "Both services must use the selected document driver.");
    assert.ok(a.env.DATABASE_URL !== b.env.DATABASE_URL, "The two service stores must use separate temporary endpoints.");
  }
  started.push(a, b);
  const spans = process.env.KIMEPOP_LINKS_OTLP === "1"
    ? await require("./fixtures/trace-receiver.cjs")(t, dir, started) : null;
  const queued = process.env.KIMEPOP_LINKS_QUEUE === "1";
  const invoice = {
    ...sample.integrations[0],
    ...(process.env.KIMEPOP_LINKS_AUDIT==="1" && {auditReceipts:true}),
    ...(reverse && { tenant: "east", organization: "studio" }),
    protocol: queued ? "queue" : "rest",
    topic: queued ? "invoice.work" : "",
    breakerThreshold: 1,
    cooldownMs: 1000,
    retries: 4,
    backoffMs: 800,
  };
  const receipt = {
    ...invoice,
    id: "issue-receipt",
    source: b.name,
    sourceModule: b.source,
    target: a.name,
    targetModule: a.target,
    permission: "receipt:create",
    protocol: queued ? "queue" : "event",
    topic: "shipment.created",
    path: a.route(a.target),
  };
  const oauth = process.env.KIMEPOP_LINKS_OAUTH==="1" ?
    await require("./fixtures/link-oauth.cjs")(t,dir) : null;
  const scheduled = process.env.KIMEPOP_LINKS_SCHEDULE === "1";
  const webhook = (link) => ({
    ...link,
    id: "notify-" + link.id,
    ...(oauth && {clientCredentials:true}),
    protocol: "webhook",
    trigger: "update",
    ...(scheduled && { deliverAt: "minute" }),
    topic: "",
    // Keep the document fixture's first failed webhook and subsequent
    // queued deliveries stable across both application restarts.
    ...(documentDriver && { retries: 0, breakerThreshold: 1, cooldownMs: 600000 }),
  });
  const links = [invoice, receipt, webhook(invoice), webhook(receipt)];
  if (commits) links.push(commits.statusLink(invoice), commits.statusLink(receipt));
  const services = [a, b].map(({ name, runtime, owns, port, env }) => ({
    name,
    runtime,
    owns,
    port,
    database: env.DB_DRIVER,
  }));
  for (const service of [a, b]) await service.prepare(services, links);
  const pairs = [
    [a, b, invoice],
    [b, a, receipt],
  ];
  const queuePath = (link, queue) => "/_kimepop/integrations?link=" + link.id + "&version=" + link.version + "&queue=" + queue;
  const page = async (source, link, queue) => {
    const result = await source.request(queuePath(link, queue), source.env.KIMEPOP_INTEGRATION_MONITOR_TOKEN);
    assert.equal(result.status, 200);
    assert.equal(result.data.service, source.name);
    assert.equal(result.data.link, link.id);
    assert.equal(result.data.queue, queue);
    assert.equal(result.data.version, link.version);
    assert.doesNotMatch(JSON.stringify(result.data), /never-export|Bearer |"payload"|"lease"|"binding"/i);
    return result.data.rows;
  };
  for (const [source, target] of pairs) {
    for (const outgoing of links.filter((item) => item.source === source.name)) {
      source.env[linkEnv(outgoing) + "_TOKEN"] = target.token({
        userId: principal(outgoing),
        permissions: [outgoing.permission],
      });
      source.env[linkEnv(outgoing) + "_ORIGIN"] = target.origin;
      if(outgoing.clientCredentials) oauth.register(source.env,linkEnv(outgoing),outgoing.permission);
    }
  }
  await a.start();
  await b.start();

  for (const [source, target, link] of pairs) {
    await t.test(
      source.runtime + " → " + target.runtime + " sends only mapped fields and protects receipts",
      async () => {
        assert.equal((await source.request("/_kimepop/integrations", source.user)).status, 401);
        assert.equal((await source.request("/_kimepop/integrations")).status, 401);
        const bad = await source.request(source.route(source.source), source.user, { count: 2 });
        assert.ok(bad.status >= 400, "A failed required mapping must roll back the business write");
        assert.equal((await source.records(source.source)).length, 0);
        const trace = randomBytes(16).toString("hex");
        const parent = randomBytes(8).toString("hex");
        const created = await source.request(source.route(source.source), source.user, {
          code: "café",
          count: 0,
          privateNote: "never-export",
        }, spans ? { traceparent: "00-" + trace + "-" + parent + "-01" } : {});
        assert.equal(created.status, 201);
        assert.equal(created.delivery, link.protocol === "rest" ? "confirmed" : "queued");
        const state = await waitFor("mapped " + link.id, async () => {
          const result = await source.monitor();
          if (result.integrations.some((v) => v.id === link.id && v.dead > 0))
            throw Error(
              "Unexpected dead delivery " +
                link.id +
                " status " +
                result.integrations.find((v) => v.id === link.id).lastStatus,
            );
          return result.integrations.some((v) => v.id === link.id && v.succeeded === 1) && result;
        });
        assert.ok(
          state.traces.some(
            (span) => span.id === link.id && span.traceId.length === 32 && span.spanId.length === 16,
          ),
        );
        const targetState = await target.monitor();
        const receipt = targetState.traces.find(span => span.id === link.id && span.operation === "receive");
        assert.ok(receipt, "the receiver recorded its commit");
        const attempt = state.traces.find(span => span.id === link.id && span.traceId === receipt.traceId);
        assert.ok(attempt, "the services report the same trace");
        assert.match(attempt.eventGroup, /^[0-9a-f]{32}$/);
        assert.notEqual(attempt.eventGroup, attempt.traceId);
        if(link.auditReceipts){
          const audit=await page(source,link,"confirmed");
          assert.equal(audit.length,1);
          assert.equal(audit[0].traceId,attempt.traceId);
          assert.equal(audit[0].eventGroup,attempt.eventGroup);
          assert.equal(audit[0].state,"confirmed");
          assert.equal(audit[0].status,201);
          assert.equal((await source.request(queuePath(link,"confirmed"),source.user)).status,401);
          await source.stop();
          await source.start();
          assert.deepEqual(await page(source,link,"confirmed"),audit);
        }
        assert.equal(Object.hasOwn(receipt, "eventGroup"), false, "the change group belongs only to the sender");
        assert.equal(receipt.parentSpanId, attempt.spanId, "the receipt belongs to this exact delivery attempt");
        assert.notEqual(receipt.spanId, attempt.spanId);
        if (spans) {
          assert.equal(receipt.traceId, trace);
          for (const [owner, parentSpanId] of [[source, parent], [target, attempt.spanId]]) {
            const match = span => span.owner === owner.name && span.traceId === trace &&
              span.parentSpanId === parentSpanId && span.kind === 2;
            await waitFor(owner.runtime + " HTTPS trace receipt", () => spans.some(match));
            assert.equal(spans.filter(match).length, 1);
          }
          t.diagnostic(source.runtime + " → " + target.runtime + " · matched both HTTPS receipts and delivery parent");
        }
        const rows = await target.records(target.target);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].reference, "CAFÉ");
        assert.equal(rows[0].quantity, 0);
        assert.ok(!Object.hasOwn(rows[0], "privateNote"));

        const id = secret(),
          machine = source.env[linkEnv(link) + "_TOKEN"];
        const headers = {
          "Idempotency-Key": id,
          "X-Kimepop-Integration": link.id,
          "X-Kimepop-Source": source.name,
          "X-Kimepop-Version": "1",
          "X-Kimepop-Tenant": link.tenant,
          ...(link.organization && { "X-Kimepop-Organization": link.organization }),
          ...(link.topic ? { [queued ? "X-Kimepop-Queue" : "X-Kimepop-Topic"]: link.topic } : {}),
        };
        const body = { reference: "second" };
        const post = (token, changes = {}, data = body) =>
          target.request(link.path, token, data, { ...headers, ...changes });
        if (queued) {
          assert.equal((await post(machine, {"X-Kimepop-Queue":"other.work"})).status, 403);
          assert.equal((await post(machine, {"X-Kimepop-Queue":""})).status, 403);
          assert.equal((await post(machine, {"X-Kimepop-Topic":link.topic})).status, 403);
        }
        assert.equal((await post()).status, 401);
        assert.equal((await post(target.user)).status, 403);
        for (const claims of [
          { userId: "other" },
          { permissions: ["*"] },
          { permissions: [link.permission, "admin:read"] },
          { organizationId: "other" },
          { sub: "other" },
          { principalType: "human" },
        ]) {
          const wrong = target.token({ userId: principal(link), permissions: [link.permission], ...claims });
          assert.equal((await post(wrong)).status, 403, "Reject wrong " + Object.keys(claims)[0]);
        }
        const identity = {
          userId: principal(link),
          principalType: "service",
          permissions: [link.permission],
        };
        assert.equal((await post(target.token(identity, "-1m"))).status, 401);
        assert.equal((await post(machine, { "X-Kimepop-Tenant": "other" })).status, 403);
        assert.equal((await post(machine, { "X-Kimepop-Organization": "other" })).status, 403);
        const rejected = [];
        for (const key of [
          "tenant",
          "tenantId",
          "tenant_id",
          "kpTenant",
          "purpose",
          "servicePurpose",
          "service_purpose",
          "kpPurpose",
          "organization",
          "orgId",
          "organization_id",
          "org_id",
        ]) {
          const status = (await post(target.token({ ...identity, [key]: "other" }))).status;
          const isolated = reverse && !key.startsWith("org");
          if (status !== (isolated ? 401 : 403)) rejected.push({ key, status });
        }
        assert.deepEqual(rejected, [], "Every scope alias must match the deployment and approved contract");
        assert.equal((await post(machine, { "X-Kimepop-Version": "2" })).status, 403);
        assert.equal((await post(machine, {}, { reference: "second", extra: true })).status, 400);
        assert.equal((await target.request(link.path, machine, body)).status, 403);
        if (commits && target.runtime === "node") {
          for (const alias of [link.path.toUpperCase(), link.path + "/", link.path + "?extra=1"]) {
            const rejected = await target.request(alias, machine, body, headers);
            assert.equal(rejected.status, 403, "Signed receiver paths must stay exact");
            assert.equal(rejected.receipt, null);
          }
        }
        const attempts = await Promise.all([post(machine), post(machine), post(machine)]);
        assert.deepEqual(attempts.map((x) => x.status).sort(), [200, 200, 201]);
        assert.ok(attempts.every((r) => r.receipt === id));
        assert.equal((await post(machine, {}, { reference: "third" })).status, 409);
        await target.stop();
        await target.start();
        const replay = await post(machine);
        assert.equal(replay.status, 200);
        assert.equal(replay.data.duplicate, true);
        assert.equal((await target.records(target.target)).length, 2);
      },
    );
    await t.test(source.runtime + " delivers an update webhook with the committed values", async () => {
      const [row] = await source.records(source.source);
      const url = source.route(source.source) + "/" + row[source.source + "Id"];
      // Leave enough time before the boundary to inspect and restart the sender.
      const remaining = 60000 - Date.now() % 60000;
      if (scheduled && remaining < 18000) await delay(remaining + 100);
      const issued = Date.now();
      const update = await source.request(
        url,
        source.user,
        { code: "changed", version: row.version },
        {},
        "PATCH",
      );
      assert.equal(update.status, 200);
      assert.equal(update.delivery, "queued");
      let due;
      if (scheduled) {
        const pending = await page(source, webhook(link), "pending");
        assert.equal(pending.length, 1);
        assert.equal(pending[0].state, "queued");
        due = Date.parse(pending[0].at);
        assert.equal(due, issued - issued % 60000 + 60000);
        await source.stop();
        assert.equal((await target.records(target.target)).filter(x => x.reference === "CHANGED").length, 0);
        await source.start();
        if (Date.now() + 2000 < due) {
          const resumed = await page(source, webhook(link), "pending");
          assert.deepEqual(resumed, pending);
          await delay(Math.max(0, due - Date.now() - 1000));
        }
      }
      await waitFor("update webhook", async () =>
        (await source.monitor()).integrations.some(
          (value) => value.id === webhook(link).id && value.succeeded === 1,
        ), scheduled ? 800 : 120,
      );
      if (oauth) assert.ok(oauth.issued(linkEnv(webhook(link))), "scoped machine token");
      if (scheduled) {
        const sent = (await source.monitor()).traces.find(span => span.id === webhook(link).id);
        assert.ok(Date.parse(sent.at) >= due);
        t.diagnostic(source.runtime + " webhook after restart, " + (Date.parse(sent.at)-due) + " ms after UTC slot");
      }
      if (spans) {
        const attempt = (await source.monitor()).traces.find(span => span.id === webhook(link).id);
        assert.ok(attempt);
        const root = await waitFor("server-issued trace", () => spans.find(span =>
          span.owner === source.name && span.traceId === attempt.traceId && !span.parentSpanId && span.kind === 2));
        await waitFor("matching webhook trace", () => spans.find(span =>
          span.owner === target.name && span.traceId === attempt.traceId &&
          span.parentSpanId === attempt.spanId && span.kind === 2));
        if (source.runtime === "node") {
          assert.ok(update.correlation);
          assert.equal(root.attributes.find(a => a.key === "correlation.id").value.stringValue, update.correlation);
        }
      }
      assert.equal(
        (await target.records(target.target)).filter((item) => item.reference === "CHANGED").length,
        1,
      );
    });
  }
  await t.test("worker restart recovers committed pending events after an unavailable receiver", async () => {
    await a.stop();
    const result = await b.request(b.route(b.source), b.user, { code: "offline" });
    assert.equal(result.status, 201);
    await waitFor("first transport failure", async () =>
      (await b.monitor()).integrations.some(
        (x) => x.id === receipt.id && x.failed >= 1 && x.pending === 1 && x.breaker === "open",
      ),
    );
    const retry = await page(b, receipt, "pending");
    assert.equal(retry.length, 1);
    assert.ok(["leased", "retry"].includes(retry[0].state));
    assert.match(retry[0].traceId, /^[a-f0-9]{32}$/);
    assert.ok(Date.parse(retry[0].at));
    await b.stop();
    await a.start();
    await b.start();
    await waitFor("post-restart retry", async () =>
      (await b.monitor()).integrations.some(
        (x) => x.id === receipt.id && x.pending === 0 && x.retried >= 1 && x.succeeded === 2,
      ),
    );
    assert.equal((await a.records(a.target)).filter((row) => row.reference === "OFFLINE").length, 1);
    assert.deepEqual(await page(b, receipt, "pending"), []);
  });
  for (const [source, target, link] of pairs) {
    await t.test(
      source.runtime + " dead letters need independent operator access and preserve the original delivery ID",
      async () => {
        const key = linkEnv(link) + "_TOKEN",
          original = source.env[key];
        await source.stop();
        const retired = commits && source.runtime === "node"
          ? await commits.seedRetired(path.join(dir, source.name), source.env, link)
          : null;
        source.env[key] = target.token({ userId: "synthetic-other", permissions: [link.permission] });
        await source.start();
        const created = await source.request(source.route(source.source), source.user, {
          code: "redrive",
          privateNote: "never-export",
        });
        assert.equal(created.status, 201);
        if (link.protocol === "rest") assert.equal(created.delivery, "failed");
        const item = await waitFor("dead letter", async () =>
          (await source.monitor()).deadLetters.find((value) => value.id === link.id),
        );
        assert.equal(item.status, 403);
        assert.equal(item.attempts, 1);
        const request = {
          id: link.id,
          deliveryId: item.deliveryId,
          attempts: item.attempts,
          requestId: randomUUID(),
        };
        const redrivePath = "/_kimepop/integrations/redrive";
        const operator = source.env.KIMEPOP_INTEGRATION_OPERATOR_TOKEN;
        const reader = source.env.KIMEPOP_INTEGRATION_MONITOR_TOKEN;
        const failed = await page(source, link, "failed");
        assert.equal(failed.length, 1);
        assert.equal(failed[0].deliveryId, item.deliveryId);
        assert.equal(failed[0].state, "failed");
        assert.equal(failed[0].status, 403);
        assert.equal((await source.request(queuePath(link, "failed"), operator)).status, 401);
        assert.equal((await target.request(queuePath(link, "failed"), target.env.KIMEPOP_INTEGRATION_MONITOR_TOKEN)).status, 409);
        assert.equal((await source.request(redrivePath, reader, request)).status, 401);
        assert.equal((await source.request(redrivePath, source.user, request)).status, 401);
        assert.equal((await source.request(redrivePath, operator, { ...request, attempts: 9 })).status, 409);
        if (retired) {
          assert.equal((await source.request(redrivePath, operator, { ...request, deliveryId: retired })).status, 409);
          assert.deepEqual((await source.monitor()).deadLetters.map((row) => row.deliveryId), [item.deliveryId]);
        }
        assert.equal(
          (await source.request(redrivePath, operator, { ...request, payload: { reference: "unauthorized" } }))
            .status,
          400,
        );
        await source.stop();
        source.env[key] = original;
        await source.start();
        const queued = await source.request(redrivePath, operator, request);
        assert.equal(queued.status, 202);
        assert.equal(queued.data.status, "queued");
        assert.equal(queued.data.requestId, request.requestId);
        const again = await source.request(redrivePath, operator, request);
        assert.deepEqual(again.data, queued.data);
        assert.equal(
          (await source.request(redrivePath, operator, { ...request, requestId: randomUUID() })).status,
          409,
        );
        assert.equal((await source.request(redrivePath + "/" + request.requestId, reader)).status, 401);
        assert.deepEqual((await source.request(redrivePath + "/" + request.requestId, operator)).data, queued.data);
        await waitFor("successful redrive", async () =>
          (await source.monitor()).integrations.some(
            (v) => v.id === link.id && v.dead === 0 && v.pending === 0,
          ),
        );
        const current = await source.monitor();
        assert.equal(current.deadLetters.length, 0);
        assert.ok(current.traces.some((span) => span.id === link.id && span.status === 403));
        const recovered = current.traces.find(span => span.id === link.id && span.status === 201 && span.attempt === 2);
        assert.match(recovered?.eventGroup, /^[0-9a-f]{32}$/);
        assert.ok(current.traces.some(span => span.id === link.id && span.status === 403 &&
          span.eventGroup === recovered.eventGroup), "replay must keep the original change group");
        assert.ok(
          current.traces.some((span) => span.id === link.id && span.status === 201 && span.attempt === 2),
        );
        assert.equal(
          (await target.records(target.target)).filter((row) => row.reference === "REDRIVE").length,
          1,
        );
      },
    );
  }
  if (commits) {
    for (const [source, target, link] of pairs) {
      await commits.exercise(t, source, target, link, waitFor);
    }
  }
  if (documentDriver) {
    for (const [source, target, link] of pairs) {
      await t.test(source.runtime + " persists 66 individually scoped pending deliveries across restart", async () => {
        const hook = webhook(link);
        const credential = linkEnv(hook) + (oauth ? "_CLIENT_SECRET" : "_TOKEN");
        const original = source.env[credential];
        const reader = source.env.KIMEPOP_INTEGRATION_MONITOR_TOKEN;
        const destinationCount = (await target.records(target.target)).length;
        await source.stop();
        delete source.env[credential];
        await source.start();
        const [record] = await source.records(source.source);
        const route = source.route(source.source) + "/" + record[source.source + "Id"];
        assert.ok(Number.isSafeInteger(record.version));
        // All deliveries come from real authorized updates. Omit the webhook
        // credential for the first attempt so no private data can leave.
        for (let i = 0; i < 67; i++) {
          const update = await source.request(route, source.user, {
            code: "queue-" + i, version: record.version + i,
          }, {}, "PATCH");
          assert.equal(update.status, 200, "Authorized update " + i);
          assert.equal(update.delivery, "queued");
          if (i === 0) await waitFor("webhook circuit", async () =>
            (await source.monitor()).integrations.some((v) => v.id === hook.id && v.dead === 1 && v.breaker === "open"),
          );
        }
        const read = async () => {
          const state = (await source.monitor()).integrations.find((v) => v.id === hook.id);
          assert.equal(state.pending, 66);
          assert.equal(state.dead, 1);
          assert.equal(state.breaker, "open");
          const failed = await page(source, hook, "failed");
          assert.equal(failed.length, 1);
          assert.equal(failed[0].status, 0);
          assert.deepEqual(await page(source, link, "pending"), []);
          const rows = [];
          let after = "";
          for (const size of [32, 32, 2]) {
            const suffix = after ? "&after=" + after : "";
            const result = await source.request(queuePath(hook, "pending") + suffix, reader);
            assert.equal(result.status, 200);
            const value = result.data;
            assert.equal(value.service, source.name);
            assert.equal(value.link, hook.id);
            assert.equal(value.version, hook.version);
            assert.equal(value.queue, "pending");
            assert.equal(value.after, after);
            assert.equal(value.rows.length, size);
            assert.equal(value.next, size === 32 ? value.rows.at(-1).deliveryId : "");
            assert.doesNotMatch(JSON.stringify(value), /queue-[0-9]|never-export|Bearer |"payload"|"lease"|"binding"/i);
            for (const r of value.rows) {
              assert.match(r.deliveryId, /^[a-f0-9]{64}$/);
              assert.match(r.traceId, /^[a-f0-9]{32}$/);
              assert.equal(r.state, "queued");
              assert.equal(r.attempts, 0);
              assert.equal(r.status, null);
              assert.equal(r.at, null);
            }
            rows.push(...value.rows);
            after = value.next;
          }
          const ids = rows.map((row) => row.deliveryId);
          assert.deepEqual(ids, [...new Set(ids)].sort());
          assert.ok(!ids.includes(failed[0].deliveryId));
          const cursor = "&after=" + ids[31];
          assert.equal((await source.request(queuePath(link, "pending") + cursor, reader)).status, 409);
          assert.equal((await source.request(queuePath(hook, "failed") + cursor, reader)).status, 409);
          return { rows, failed };
        };
        const first = await read();
        await source.stop();
        source.env[credential] = original;
        await source.start();
        assert.deepEqual(await read(), first);
        assert.equal((await target.records(target.target)).length, destinationCount);
      });
    }
  }
  for (const [source, target, link] of pairs) {
    await t.test(
      target.runtime + " rejects retired integration identities after removing the final contract",
      async () => {
        const file = path.join(dir, target.name, "integrations/contracts.json");
        const machine = source.env[linkEnv(link) + "_TOKEN"];
        const count = (await target.records(target.target)).length;
        await target.stop();
        fs.renameSync(file, file + ".disabled");
        try {
          await target.start();
          const record = { reference: "retired" };
          assert.equal(
            (await target.request(link.path, machine, record, { "X-Kimepop-Integration": link.id })).status,
            403,
          );
          assert.equal((await target.request(link.path, machine, record)).status, 403);
          assert.equal((await target.records(target.target)).length, count);
        } finally {
          await target.stop();
          fs.renameSync(file + ".disabled", file);
          await target.start();
        }
      },
    );
  }
});

if (process.env.KIMEPOP_LINKS_RECOVERY === "1") {
  for (const engine of ["go", "node"]) test(engine + " dispatches a compensating ledger entry only after an independent recovery decision", async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),"kp-links-recovery-"));
    const db = await isolatedDatabases(t);
    const a = makeService(dir,"orders",engine,"order","receipt",await unusedPort(),db.orders);
    const b = makeService(dir,"invoicing",engine === "go" ? "node" : "go","shipment","invoice",await unusedPort(),db.invoicing);
    t.after(async()=>{
      await a.stop();
      await b.stop();
      fs.rmSync(dir,{recursive:true,force:true});
    });
    b.owns.push("reversal");
    const services = [a,b].map(({name,runtime,owns,port,env})=>({name,runtime,owns,port,database:env.DB_DRIVER}));
    const source = {behavior:{workflowPolicy:{version:1}}};
    require("./fixtures/workflow-compensation.cjs")(source);
    source.behavior.initialStatus = source.statuses[0];
    const options = ["--statuses",source.statuses.join(","),"--module-options",JSON.stringify(source.behavior)];
    const perform = {...sample.integrations[0],retries:6,backoffMs:500,tenant:"review",trigger:"changeStatus",transition:["available","reserved"],topic:"reservation.held"};
    const compensate = {...perform,id:"reverse-invoice",retries:2,backoffMs:100,compensates:perform.id+"@1",transition:["failed","available"],topic:"reservation.restored",
      targetModule:"reversal",permission:"reversal:create",path:b.route("reversal")};
    const links = [perform,compensate];
    await a.prepare(services,links,options);
    await b.prepare(services,links,[],[["reversal","reference:string!,quantity:integer"]]);
    const issue = await require("./fixtures/reviewer-issuer.cjs").reviewerIssuer(t,a.env);
    for(const link of links){
      a.env[linkEnv(link)+"_TOKEN"]=b.token({userId:principal(link),tenant:"review",permissions:[link.permission]});
      a.env[linkEnv(link)+"_ORIGIN"]=b.origin;
    }
    await b.start();
    await a.start();
    const maker=issue("maker",["order:create","order:read"]);
    const made=await a.request(a.route("order"),maker,{code:"r-01",count:3});
    assert.equal(made.status,201);
    const record=a.route("order")+"/"+made.data.data.orderId;
    const step=(actor,decision,status,version)=>a.request(record+"/status",
      issue(actor,["order:read","order:changeStatus","workflow:human","claims:"+decision,"role:operations"]),
      {status,version,reason:"Case-"+version},{},"PATCH");
    const reader=b.token({userId:"auditor",permissions:["invoice:read","reversal:read"]});
    const entries=async name=>{
      const response=await b.request(b.route(name),reader);
      assert.equal(response.status,200);
      return response.data.data;
    };
    // No reversal can leave the owner until the charge is acknowledged.
    await b.stop();
    const first=await step("performer","perform","reserved",1);
    assert.equal(first.status,200);
    assert.equal(first.delivery,"queued");
    const failure=await step("reporter","reportFailure","failed",2);
    assert.equal(failure.status,200);
    assert.equal(failure.delivery,null);
    assert.equal((await step("resolver","compensate","available",3)).status,409);
    assert.equal((await a.request(record,maker)).data.data.status,"failed");
    await b.start();
    await waitFor("confirmed charge",async()=> (await a.monitor()).integrations.find(item=>item.id===perform.id).succeeded===1);
    assert.equal((await entries("invoice")).length,1);
    assert.equal((await entries("reversal")).length,0);
    await a.stop();
    await a.start();
    assert.equal((await step("performer","compensate","available",3)).status,403);
    assert.equal((await step("reporter","compensate","available",3)).status,403);
    assert.equal((await entries("reversal")).length,0);
    const interrupted=process.env.KIMEPOP_LINKS_RESUME==="1";
    if(interrupted)await b.stop();
    const recover=()=>step("resolver","compensate","available",3);
    const race=await Promise.all([recover(),recover()]);
    assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
    if(interrupted){
      const dead=await waitFor("failed compensation",async()=>
        (await a.monitor()).deadLetters.find(row=>row.id===compensate.id),600);
      assert.equal(dead.attempts,compensate.retries+1);
      const replay={id:dead.id,deliveryId:dead.deliveryId,attempts:dead.attempts,requestId:randomUUID()};
      const path="/_kimepop/integrations/redrive";
      const auditor=a.env.KIMEPOP_INTEGRATION_MONITOR_TOKEN;
      const operator=a.env.KIMEPOP_INTEGRATION_OPERATOR_TOKEN;
      await a.stop();await b.start();await a.start();
      assert.equal((await entries("reversal")).length,0);
      assert.equal((await a.request(record,maker)).data.data.metadata.workflow.receipt.decision,"compensate");
      assert.equal((await a.request(path,auditor,replay)).status,401);
      assert.equal((await a.request(path,operator,{...replay,attempts:dead.attempts+1})).status,409);
      const accepted=await a.request(path,operator,replay);
      assert.equal(accepted.status,202);
      await a.stop();await a.start();
      assert.deepEqual((await a.request(path+"/"+replay.requestId,operator)).data,accepted.data);
      assert.deepEqual((await a.request(path,operator,replay)).data,accepted.data);
      assert.equal((await a.request(path,operator,{...replay,requestId:randomUUID()})).status,409);
    }
    await waitFor("one compensating entry",async()=> (await entries("reversal")).length===1);
    assert.equal((await recover()).status,409);
    const saved=await a.request(record,maker);
    assert.equal(saved.data.data.status,"available");
    assert.equal(saved.data.data.metadata.workflow.receipt.decision,"compensate");
    await b.stop();
    await b.start();
    const originals=await entries("invoice"), reversals=await entries("reversal");
    assert.equal(originals.length,1);
    assert.equal(reversals.length,1);
    assert.equal(originals[0].quantity,3);
    assert.equal(originals[0].reference,"R-01");
    assert.equal(reversals[0].reference,originals[0].reference);
    assert.equal(originals[0].quantity-reversals[0].quantity,0);
    for(const item of (await b.monitor()).integrations)assert.equal(item.received,1);
  });
}

if (process.env.KIMEPOP_LINKS_NESTED==="1") for(const runtime of ["node","go"]) {
  test(runtime+" sends authenticated REST requests to a separately owned child collection",async t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"kp-child-"));
    const db=await isolatedDatabases(t);
    const a=makeService(dir,"orders",runtime,"order","receipt",await unusedPort(),db.orders);
    const b=makeService(dir,"invoicing",runtime==="node"?"go":"node","shipment","invoice",await unusedPort(),db.invoicing);
    t.after(async()=>{await a.stop();await b.stop();fs.rmSync(dir,{recursive:true,force:true})});
    a.owns.push("dispatch");
    b.owns.push("invoice/entry");
    const services=[a,b].map(({name,owns,runtime,port,env})=>({name,owns,runtime,port,database:env.DB_DRIVER}));
    const sampleLink=sample.integrations[0];
    const link={...sampleLink,trigger:"create",protocol:"rest",topic:"",path:"/api/v1/invoices/entries",
      targetModule:"invoice/entry",permission:"entry:create",sourceModule:"dispatch",retries:0,mappings:[
        sampleLink.mappings[0],{from:"invoiceKey",to:"invoice",type:"string",required:true,transform:"copy"}]};
    await a.prepare(services,[link],[],[["dispatch","code:string!,invoiceKey:string!"]]);
    await b.prepare(services,[link],[],[["invoice/entry","reference:string!"]]);
    a.env[linkEnv(link)+"_TOKEN"]=b.token({userId:principal(link),permissions:[link.permission]});
    a.env[linkEnv(link)+"_ORIGIN"]=b.origin;
    await b.start();await a.start();
    const clerk=b.token({userId:"clerk",permissions:["invoice:create","invoice:read","invoice:archive","entry:read"]});
    const made=await b.request("/api/v1/invoices",clerk,{reference:"record-1"});
    assert.equal(made.status,201);
    const parent=made.data.data.invoiceId;
    assert.ok(parent);
    const submit=invoiceKey=>a.request("/api/v1/dispatches",a.token({userId:"sender",permissions:["dispatch:create"]}),{code:"line",invoiceKey});
    const inspect=async()=>{
      const response=await b.request(link.path,clerk);
      assert.equal(response.status,200);
      return response.data.data;
    };
    const valid=await submit(parent);
    assert.equal(valid.status,201);
    assert.equal(valid.delivery,"confirmed");
    assert.equal((await submit(randomUUID())).delivery,"failed");
    const archived=await b.request("/api/v1/invoices/"+parent+"/archive",clerk,{reason:"Fixture",version:1},{},"PATCH");
    assert.equal(archived.status,200);
    assert.equal((await submit(parent)).delivery,"failed");
    await b.stop();await b.start();
    const entries=await inspect();
    assert.equal(entries.length,1);
    assert.equal(entries[0].invoice,parent);
    assert.equal(entries[0].reference,"LINE");
    assert.equal((await b.monitor()).integrations[0].received,1);
  });
}

if (process.env.KIMEPOP_LINKS_FOLLOW === "1") {
 for (const runtime of ["go","node"]) test(runtime+" commits a follow-up only once with the incoming receipt",async t=>{
   const dir=fs.mkdtempSync(path.join(os.tmpdir(),"kp-links-follow-"));
   const db=await isolatedDatabases(t);
   const a=makeService(dir,"orders",runtime==="go"?"node":"go","order","receipt",await unusedPort(),db.orders);
   const b=makeService(dir,"invoicing",runtime,"shipment","invoice",await unusedPort(),db.invoicing);
   t.after(async()=>{await a.stop();await b.stop();fs.rmSync(dir,{recursive:true,force:true})});
   const services=[a,b].map(({name,runtime,owns,port,env})=>({name,runtime,owns,port,database:env.DB_DRIVER}));
   const first={...sample.integrations[0],auditReceipts:true};
   const next={...first,id:"send-receipt",source:b.name,target:a.name,sourceModule:b.target,targetModule:a.target,
    permission:"receipt:create",path:a.route("receipt"),afterDelivery:first.id+"@1",protocol:"queue",topic:"orders.receipts",
    mappings:first.mappings.map(field=>({...field,from:field.to,transform:"copy"}))};
   for (const [sender,receiver,link] of [[a,b,first],[b,a,next]]) {
     await sender.prepare(services,[first,next]);
     sender.env[linkEnv(link)+"_TOKEN"]=receiver.token({userId:principal(link),permissions:[link.permission]});
     sender.env[linkEnv(link)+"_ORIGIN"]=receiver.origin;
   }
   await a.start();await b.start();
   const local=await b.request(first.path,b.token({userId:"author",permissions:["invoice:create"]}),{reference:"local"});
   assert.equal(local.status,201);
   assert.equal(local.delivery,null);
   const created=await a.request(a.route("order"),a.user,{code:"first",count:2});
   assert.equal(created.status,201);
   const audit=async(s,l)=>(await s.request("/_kimepop/integrations?queue=confirmed&link="+l.id+"&version=1",s.env.KIMEPOP_INTEGRATION_MONITOR_TOKEN)).data.rows;
   await waitFor("two committed receipts",async()=> (await audit(a,first)).length===1&&(await audit(b,next)).length===1);
   const [receipt]=await audit(a,first);
   assert.equal((await audit(b,next))[0].traceId,receipt.traceId);
   await b.stop();await b.start();
   const resend=()=>b.request(first.path,a.env[linkEnv(first)+"_TOKEN"],{reference:"FIRST",quantity:2},{
      "Idempotency-Key":receipt.deliveryId,"X-Kimepop-Integration":first.id,"X-Kimepop-Source":a.name,"X-Kimepop-Version":"1",
      "X-Kimepop-Tenant":"default","X-Kimepop-Topic":first.topic});
   for (const r of await Promise.all([resend(),resend()])) {
     assert.equal(r.status,200);assert.equal(r.data.duplicate,true);
   }
   assert.equal((await b.records("invoice")).length,2);
   assert.deepEqual((await a.records("receipt")).map(r=>[r.reference,r.quantity]),[["FIRST",2]]);
   assert.equal((await audit(b,next)).length,1);
   assert.equal((await b.monitor()).integrations.find(l=>l.id===next.id).pending,0);
 });
}

if (process.env.KIMEPOP_LINKS_SYNC==="1") test("Go services synchronize owned changes in both directions across restarts",async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"kp-snapshots-"));
 const db=await isolatedDatabases(t);
 const a=makeService(dir,"orders","go","order","receipt",await unusedPort(),db.orders);
 const b=makeService(dir,"invoicing","go","shipment","invoice",await unusedPort(),db.invoicing);
 t.after(async()=>{await a.stop();await b.stop();fs.rmSync(dir,{recursive:true,force:true})});
 const services=[a,b].map(({name,runtime,owns,port,env})=>({name,runtime,owns,port,database:env.DB_DRIVER}));
 const invoice={...sample.integrations[0],ordered:true,synchronize:true,retries:8,backoffMs:300};
 const receipt={...invoice,id:"send-receipt",source:b.name,target:a.name,sourceModule:b.source,targetModule:a.target,
   permission:"receipt:create",path:a.route("receipt"),topic:"shipment.state"};
 const pairs=[[a,b,invoice],[b,a,receipt]];
 for (const [sender,receiver,link] of pairs) {
   await sender.prepare(services,[invoice,receipt],[],[],true);
   sender.env[linkEnv(link)+"_TOKEN"]=receiver.token({userId:principal(link),permissions:[link.permission]});
   sender.env[linkEnv(link)+"_ORIGIN"]=receiver.origin;
 }
 await a.start();await b.start();
 for (const [sender,receiver,link] of pairs) {
   const route=sender.route(sender.source);
   const create=await sender.request(route,sender.user,{code:"first",count:2,privateNote:"never-export"});
   assert.equal(create.status,201);
   await waitFor("initial snapshot",async()=> (await receiver.records(receiver.target)).length===1);
   const id=create.data.data[sender.source+"Id"];
   await receiver.stop();
   const update=async(version,code)=>sender.request(route+"/"+id,sender.user,{code,version},{},"PATCH");
   assert.equal((await update(1,"second")).status,200);
   assert.equal((await update(1,"stale")).status,409);
   assert.equal((await update(2,"third")).status,200);
   await sender.stop();await receiver.start();await sender.start();
   await waitFor("catch up",async()=> (await receiver.records(receiver.target)).length===3,300);
   const rows=(await receiver.records(receiver.target)).sort((a,b)=>a.sourceSequence-b.sourceSequence);
   assert.deepEqual(rows.map(r=>[r.sourceSequence,r.reference]),[[1,"FIRST"],[2,"SECOND"],[3,"THIRD"]]);
   assert.match(rows[0].sourceStream,/^[0-9a-f]{64}$/);
   assert.ok(rows.every(r=>r.sourceStream===rows[0].sourceStream&&!Object.hasOwn(r,"privateNote")));
   const replay=await receiver.request(link.path,sender.env[linkEnv(link)+"_TOKEN"],{reference:"OLD"},{
      "Idempotency-Key":secret(),"X-Kimepop-Integration":link.id,"X-Kimepop-Source":sender.name,
      "X-Kimepop-Version":"1","X-Kimepop-Tenant":"default","X-Kimepop-Topic":link.topic,
      "X-Kimepop-Stream":rows[0].sourceStream,"X-Kimepop-Sequence":"2"});
   assert.equal(replay.status,409);
   assert.equal((await receiver.records(receiver.target)).length,3);
 }
});

if (process.env.KIMEPOP_LINKS_EXTERNAL==="1") test("external webhook receivers recover a lost reply without a second write",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"kp-links-external-"));
  const db=await isolatedDatabases(t);
  const a=makeService(dir,"orders","go","order","receipt",await unusedPort(),db.orders);
  const b=makeService(dir,"invoicing","node","shipment","invoice",await unusedPort(),db.invoicing);
  const services=[a,b].map(({name,runtime,owns,port,env})=>({name,runtime,owns,port,database:env.DB_DRIVER}));
  const first={...sample.integrations[0],externalWebhook:true,protocol:"webhook",topic:"",auditReceipts:true};
  const second={...first,id:"send-receipt",source:b.name,target:a.name,sourceModule:b.source,targetModule:a.target,
    permission:"receipt:create",path:a.route("receipt")};
  const pairs=[[a,b,first],[b,a,second]];
  const bindings=new Map();
  const ledger=new (require("node:sqlite").DatabaseSync)(path.join(dir,"external.db"));
  ledger.exec("CREATE TABLE receipts(id TEXT PRIMARY KEY, owner TEXT, reference TEXT, copies INTEGER)");
  const external=require("node:http").createServer(async(req,res)=>{
    const id=req.headers["idempotency-key"];
    const binding=bindings.get(req.headers["x-kimepop-integration"]);
    if(!binding || req.method!=="POST" || req.url!==binding.path ||
       req.headers.authorization!=="Bearer "+binding.token || req.headers["x-kimepop-source"]!==binding.source ||
       req.headers["x-kimepop-version"]!=="1" || !/^[0-9a-f]{64}$/.test(id))return res.writeHead(403).end();
    let raw="";
    for await(const chunk of req)raw+=chunk;
    const data=JSON.parse(raw);
    if(Object.keys(data).sort().join(",")!=="quantity,reference"||data.quantity!==2||data.reference!==binding.source.toUpperCase())
      return res.writeHead(422).end();
    const result=ledger.prepare("INSERT OR IGNORE INTO receipts VALUES(?,?,?,?)").run(id,binding.source,data.reference,data.quantity);
    if(result.changes===1){req.socket.destroy();return}
    res.writeHead(200,{"x-kimepop-receipt":id,"content-type":"application/json"}).end(JSON.stringify({success:true,duplicate:true}));
  });
  external.listen(0,"127.0.0.1");await once(external,"listening");
  t.after(async()=>{await a.stop();await b.stop();external.closeAllConnections();external.close();ledger.close();fs.rmSync(dir,{recursive:true,force:true})});
  for(const [sender,receiver,link] of pairs){
    await sender.prepare(services,[first,second]);
    const key=linkEnv(link);
    assert.ok(key.startsWith("KIMEPOP_EXTERNAL_"));
    const token=secret();
    bindings.set(link.id,{token,source:link.source,path:link.path});
    sender.env[key+"_ORIGIN"]="http://127.0.0.1:"+external.address().port;
    sender.env[key+"_TOKEN"]=token;
  }
  await a.start();await b.start();
  for(const [sender,receiver,link] of pairs){
    const result=await sender.request(sender.route(sender.source),sender.user,{code:sender.name,count:2,privateNote:"never-export"});
    assert.equal(result.status,201);
    const status=await waitFor("external acknowledgement",async()=>{
      const state=(await sender.monitor()).integrations.find(l=>l.id===link.id);
      return state.succeeded===1 && state;
    });
    assert.equal(status.retried,1);
    assert.equal(ledger.prepare("SELECT count(*) AS n FROM receipts WHERE owner=?").get(sender.name).n,1);
    const local=await receiver.request(link.path,receiver.token({userId:principal(link),permissions:[link.permission]}),
      {reference:"local"},{"Idempotency-Key":secret(),"X-Kimepop-Integration":link.id,"X-Kimepop-Source":sender.name,
        "X-Kimepop-Version":"1","X-Kimepop-Tenant":"default"});
    assert.equal(local.status,403);
    assert.equal((await receiver.records(receiver.target)).length,0);
  }
});
